import FunnelEvent from '../models/FunnelEvent.js';
import Seller from '../models/Seller.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import User from '../models/User.js';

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

  const [eventRows, sellerStatuses, riderStatuses, customerCount] = await Promise.all([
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
  ]);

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
  };
}
