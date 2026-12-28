import FunnelEvent from '../models/FunnelEvent.js';
import Seller from '../models/Seller.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import User from '../models/User.js';
import Order from '../models/Order.js';

export const FUNNEL_APPS = ['seller', 'rider', 'customer'];
export const FUNNEL_PLATFORMS = ['web', 'mobile', 'server'];

/** Events that public web/mobile clients are allowed to send via POST /api/tracking/event. */
export const CLIENT_ALLOWED_EVENTS = {
  seller: new Set(['signup_screen_view', 'register_tab_view', 'onboarding_screen_view']),
  rider: new Set(['signup_screen_view', 'register_tab_view', 'onboarding_screen_view']),
  customer: new Set(['signup_screen_view', 'register_tab_view', 'checkout_started']),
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

  const [eventRows, sellerStatuses, riderStatuses, customerCount, incompleteSellers, incompleteRiders, recentCustomers] = await Promise.all([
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
  ]);

  const customerIds = recentCustomers.map((u) => u._id);
  const orderedUserIds = customerIds.length
    ? new Set((await Order.distinct('userId', { userId: { $in: customerIds } })).map(String))
    : new Set();

  const leads = [
    ...incompleteSellers.map((s) => ({
      role: 'seller',
      id: String(s._id),
      name: s.storeDetails?.name || s.businessName || s.userId?.name || 'Unnamed Seller',
      phone: s.userId?.phone || s.storeDetails?.phone || '—',
      stage: s.status === 'rejected' ? 'Rejected' : `Step ${Number(s.onboardingStep || 0)} of 5`,
      status: s.status,
      updatedAt: s.updatedAt,
    })),
    ...incompleteRiders.map((r) => ({
      role: 'rider',
      id: String(r._id),
      name: r.userId?.name || 'Unnamed Rider',
      phone: r.userId?.phone || '—',
      stage: r.status === 'rejected' ? 'Rejected' : `Step ${Number(r.onboardingStep || 0)} of 4`,
      status: r.status,
      updatedAt: r.updatedAt,
    })),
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
  ].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));

  const events = { seller: {}, rider: {}, customer: {} };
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
    },
    leads,
  };
}
