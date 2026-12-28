import FunnelEvent from '../models/FunnelEvent.js';
import Seller from '../models/Seller.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import User from '../models/User.js';
import Order from '../models/Order.js';
import GstAssistanceRequest from '../models/GstAssistanceRequest.js';
import ServiceApplication from '../models/ServiceApplication.js';
import SellerFbbSubscription from '../models/SellerFbbSubscription.js';
import SellerJoiningFee from '../models/SellerJoiningFee.js';
import RiderJoiningFee from '../models/RiderJoiningFee.js';

export const FUNNEL_APPS = ['seller', 'rider', 'customer', 'legal'];
export const FUNNEL_PLATFORMS = ['web', 'mobile', 'server'];

/** Events that public web/mobile clients are allowed to send via POST /api/tracking/event. */
export const CLIENT_ALLOWED_EVENTS = {
  seller: new Set(['signup_screen_view', 'register_tab_view', 'onboarding_screen_view', 'fbb_screen_view', 'fbb_buy_clicked']),
  rider: new Set(['signup_screen_view', 'register_tab_view', 'onboarding_screen_view']),
  customer: new Set(['signup_screen_view', 'register_tab_view', 'checkout_started']),
  legal: new Set(['service_form_view', 'service_form_started', 'service_review_step']),
};

/** Fire-and-forget event recorder; never throws into the caller's request. */
export async function recordFunnelEvent({ app, platform = 'server', event, sessionId, actorId, meta } = {}) {
  try {
    if (!FUNNEL_APPS.includes(app) || !event) return;
    await FunnelEvent.create({
      app,
      platform: FUNNEL_PLATFORMS.includes(platform) ? platform : 'server',
      event: String(event).slice(0, 64),
      ...(sessionId ? { sessionId: String(sessionId).slice(0, 96) } : {}),
      ...(actorId ? { actorId } : {}),
      ...(meta && typeof meta === 'object' ? { meta } : {}),
    });
  } catch (err) {
    console.warn('[FUNNEL_TRACKING] record failed:', err?.message || err);
  }
}

const byStatusMap = (rows) => {
  const out = {};
  for (const r of rows) out[r._id || 'unknown'] = r.count;
  return out;
};

/** Aggregated funnel counts + live Seller/Rider/Customer pipeline totals for Admin. */
export async function getFunnelSummary({ days = 30 } = {}) {
  const windowDays = Math.min(365, Math.max(1, Number(days) || 30));
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);

  const [
    eventRows,
    sellerStatuses,
    riderStatuses,
    customerCount,
    incompleteSellers,
    incompleteRiders,
    recentCustomers,
    gstStatuses,
    legalStatuses,
    fbbAppStatuses,
    fbbSubStatuses,
    gstLeads,
    legalLeads,
    fbbLeads,
    legalFormStarted,
  ] = await Promise.all([
    FunnelEvent.aggregate([
      { $match: { createdAt: { $gte: since } } },
      {
        $group: {
          _id: { app: '$app', event: '$event' },
          total: { $sum: 1 },
          sessions: { $addToSet: '$sessionId' },
          web: { $sum: { $cond: [{ $eq: ['$platform', 'web'] }, 1, 0] } },
          mobile: { $sum: { $cond: [{ $eq: ['$platform', 'mobile'] }, 1, 0] } },
        },
      },
    ]),
    Seller.aggregate([
      { $match: { isDeleted: { $ne: true } } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    DeliveryPartner.aggregate([
      { $match: { isDeleted: { $ne: true } } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    User.countDocuments({ isDeleted: { $ne: true }, customerRegistered: { $ne: false } }),
    Seller.find({ isDeleted: { $ne: true }, status: { $in: ['incomplete', 'rejected'] } })
      .sort({ updatedAt: -1 })
      .limit(50)
      .select('userId businessName storeDetails.name storeDetails.phone status onboardingStep updatedAt')
      .populate('userId', 'name phone')
      .lean(),
    DeliveryPartner.find({ isDeleted: { $ne: true }, status: { $in: ['incomplete', 'rejected'] } })
      .sort({ updatedAt: -1 })
      .limit(50)
      .select('userId status onboardingStep vehicleType updatedAt')
      .populate('userId', 'name phone')
      .lean(),
    User.find({ isDeleted: { $ne: true }, customerRegistered: { $ne: false }, createdAt: { $gte: since } })
      .sort({ createdAt: -1 })
      .limit(50)
      .select('name phone createdAt')
      .lean(),
    GstAssistanceRequest.aggregate([
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    ServiceApplication.aggregate([
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    Seller.aggregate([
      { $match: { isDeleted: { $ne: true }, 'fbbRegistration.applicationStatus': { $exists: true, $ne: null } } },
      { $group: { _id: '$fbbRegistration.applicationStatus', count: { $sum: 1 } } },
    ]),
    SellerFbbSubscription.aggregate([
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    GstAssistanceRequest.find({ status: { $in: ['pending', 'additional_information_required', 'rejected'] } })
      .sort({ updatedAt: -1 })
      .limit(30)
      .select('userId status billing.status updatedAt')
      .populate('userId', 'name phone')
      .lean(),
    ServiceApplication.find({ status: { $in: ['awaiting_payment', 'information_required', 'rejected'] } })
      .sort({ updatedAt: -1 })
      .limit(30)
      .select('user snapshot.name status updatedAt')
      .populate('user', 'name phone')
      .lean(),
    SellerFbbSubscription.find({ status: { $in: ['pending_payment', 'payment_failed', 'abandoned'] } })
      .sort({ updatedAt: -1 })
      .limit(30)
      .select('sellerId snapshot.name status updatedAt')
      .populate({ path: 'sellerId', select: 'userId businessName storeDetails.name storeDetails.phone', populate: { path: 'userId', select: 'name phone' } })
      .lean(),
    FunnelEvent.find({ app: 'legal', event: 'service_form_started', actorId: { $ne: null }, createdAt: { $gte: since } })
      .sort({ createdAt: -1 })
      .limit(40)
      .lean(),
  ]);

  const sellerIds = incompleteSellers.map((s) => s._id);
  const riderIds = incompleteRiders.map((r) => r._id);
  const [sellerFees, riderFees] = await Promise.all([
    sellerIds.length ? SellerJoiningFee.find({ sellerId: { $in: sellerIds }, status: { $in: ['pending_payment', 'due'] } }).select('sellerId status').lean() : [],
    riderIds.length ? RiderJoiningFee.find({ partnerId: { $in: riderIds }, status: { $in: ['pending_payment', 'due'] } }).select('partnerId status').lean() : [],
  ]);
  const sellerFeeStatus = new Map(sellerFees.map((f) => [String(f.sellerId), f.status]));
  const riderFeeStatus = new Map(riderFees.map((f) => [String(f.partnerId), f.status]));

  const customerIds = recentCustomers.map((u) => u._id);
  const orderedUserIds = customerIds.length
    ? new Set((await Order.distinct('userId', { userId: { $in: customerIds } })).map(String))
    : new Set();

  const legalFormActorIds = [...new Set(legalFormStarted.map((e) => String(e.actorId)).filter(Boolean))];
  const [legalFormUsers, legalSubmittedApps] = legalFormActorIds.length
    ? await Promise.all([
        User.find({ _id: { $in: legalFormActorIds } }).select('name phone').lean(),
        ServiceApplication.find({ user: { $in: legalFormActorIds }, createdAt: { $gte: since } }).select('user service').lean(),
      ])
    : [[], []];
  const legalUserById = new Map(legalFormUsers.map((u) => [String(u._id), u]));
  const legalSubmittedPairs = new Set(legalSubmittedApps.map((a) => `${String(a.user)}:${String(a.service)}`));
  const seenLegalDraft = new Set();
  const legalDraftLeads = [];
  for (const ev of legalFormStarted) {
    const uid = String(ev.actorId);
    const sid = String(ev.meta?.serviceId || '');
    const pairKey = `${uid}:${sid}`;
    if (seenLegalDraft.has(pairKey) || (sid && legalSubmittedPairs.has(pairKey))) continue;
    seenLegalDraft.add(pairKey);
    const u = legalUserById.get(uid);
    legalDraftLeads.push({
      role: 'legal',
      id: `draft-${uid}-${sid || ev._id}`,
      name: u?.name || 'Customer',
      phone: u?.phone || '—',
      stage: `${ev.meta?.serviceName ? `${ev.meta.serviceName} · ` : ''}Filling details (before Continue)`,
      status: 'form_started',
      updatedAt: ev.createdAt,
    });
  }

  const leads = [
    ...incompleteSellers.map((s) => {
      const fee = sellerFeeStatus.get(String(s._id));
      const feeNote = fee === 'pending_payment' ? ' · Joining fee payment pending' : fee === 'due' ? ' · Joining fee: Pay from earnings (ready to submit)' : '';
      return {
        role: 'seller',
        id: String(s._id),
        name: s.storeDetails?.name || s.businessName || s.userId?.name || 'Unnamed Seller',
        phone: s.userId?.phone || s.storeDetails?.phone || '—',
        stage: s.status === 'rejected' ? 'Rejected' : `Step ${Number(s.onboardingStep || 0)} of 5${feeNote}`,
        status: s.status,
        updatedAt: s.updatedAt,
      };
    }),
    ...incompleteRiders.map((r) => {
      const fee = riderFeeStatus.get(String(r._id));
      const feeNote = fee === 'pending_payment' ? ' · Joining fee payment pending' : fee === 'due' ? ' · Joining fee: Pay from earnings (ready to submit)' : '';
      return {
        role: 'rider',
        id: String(r._id),
        name: r.userId?.name || 'Unnamed Rider',
        phone: r.userId?.phone || '—',
        stage: r.status === 'rejected' ? 'Rejected' : `Step ${Number(r.onboardingStep || 0)} of 4${feeNote}`,
        status: r.status,
        updatedAt: r.updatedAt,
      };
    }),
    ...recentCustomers
      .filter((u) => !orderedUserIds.has(String(u._id)))
      .map((u) => ({
        role: 'customer',
        id: String(u._id),
        name: u.name || 'Customer',
        phone: u.phone || '—',
        stage: 'Registered (no order yet)',
        status: 'no_order',
        updatedAt: u.createdAt,
      })),
    ...gstLeads.map((g) => ({
      role: 'gst',
      id: String(g._id),
      name: g.userId?.name || 'Seller (GST)',
      phone: g.userId?.phone || '—',
      stage: `${g.status.replace(/_/g, ' ')}${g.billing?.status ? ` (${g.billing.status})` : ''}`,
      status: g.status,
      updatedAt: g.updatedAt,
    })),
    ...legalLeads.map((l) => ({
      role: 'legal',
      id: String(l._id),
      name: l.user?.name || l.snapshot?.name || 'Applicant',
      phone: l.user?.phone || '—',
      stage: `${l.snapshot?.name ? `${l.snapshot.name} · ` : ''}${l.status.replace(/_/g, ' ')}`,
      status: l.status,
      updatedAt: l.updatedAt,
    })),
    ...legalDraftLeads,
    ...fbbLeads.map((f) => ({
      role: 'fbb',
      id: String(f._id),
      name: f.sellerId?.storeDetails?.name || f.sellerId?.businessName || f.sellerId?.userId?.name || 'Seller (FBB)',
      phone: f.sellerId?.userId?.phone || f.sellerId?.storeDetails?.phone || '—',
      stage: `${f.snapshot?.name ? `${f.snapshot.name} · ` : ''}${f.status.replace(/_/g, ' ')}`,
      status: f.status,
      updatedAt: f.updatedAt,
    })),
  ].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));

  const events = { seller: {}, rider: {}, customer: {}, legal: {} };
  for (const row of eventRows) {
    const { app, event } = row._id;
    if (!events[app]) continue;
    const uniqueSessions = (row.sessions || []).filter(Boolean).length;
    events[app][event] = {
      total: row.total,
      uniqueSessions,
      web: row.web,
      mobile: row.mobile,
    };
  }

  return {
    days: windowDays,
    since,
    events,
    pipeline: {
      seller: byStatusMap(sellerStatuses),
      rider: byStatusMap(riderStatuses),
      customer: { totalRegistered: customerCount },
      services: {
        gst: byStatusMap(gstStatuses),
        legal: byStatusMap(legalStatuses),
        fbbApplications: byStatusMap(fbbAppStatuses),
        fbbSubscriptions: byStatusMap(fbbSubStatuses),
      },
    },
    leads,
  };
}
