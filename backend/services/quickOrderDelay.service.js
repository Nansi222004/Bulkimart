import Order from '../models/Order.js';
import { CHANNEL, ORDER_STATUS } from '../constants/enums.js';
import { notifySeller, NOTIFICATION_EVENT } from './notification.service.js';
import { emitToSeller } from '../socket/rooms.js';

/**
 * "Order is delayed" reminders for Quick Commerce (client request 2026-12-13).
 *
 * A Quick order the seller accepted but has not marked Ready for pickup within the packing target is late. The
 * seller's phone then rings and says "Order … is delayed" aloud (seller app: QuickOrderMessagingService / PushManager),
 * again every few minutes, a limited number of times. Marking it Ready for pickup (fulfillment.readyAt), cancelling
 * it or handing it on ends the reminders, because the query below no longer matches.
 *
 * Defaults, changeable without a release:
 *   QUICK_PACK_TARGET_MINUTES   minutes after acceptance before the order counts as delayed (10)
 *   QUICK_DELAY_REPEAT_MINUTES  minutes between reminders (3)
 *   QUICK_DELAY_MAX_REMINDERS   reminders per order (3); 0 turns the reminders off
 */
const minutes = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
};
export const quickDelaySettings = () => ({
  targetMs: minutes('QUICK_PACK_TARGET_MINUTES', 10) * 60 * 1000,
  repeatMs: minutes('QUICK_DELAY_REPEAT_MINUTES', 3) * 60 * 1000,
  maxReminders: minutes('QUICK_DELAY_MAX_REMINDERS', 3),
});

/** Accepted Quick orders the seller has not packed although the target passed (the dashboard's "Delayed" list). */
export const lateQuickOrderFilter = (now = Date.now()) => ({
  type: CHANNEL.GROCERY,
  status: { $in: [ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING] },
  'vendorDecision.status': 'accepted',
  'vendorDecision.decidedAt': { $lte: new Date(now - quickDelaySettings().targetMs) },
  'fulfillment.readyAt': null,
  fulfillmentOwner: { $ne: 'bulkimart' }, // FBB: the warehouse packs it, not the seller
});

/** One seller's delayed Quick orders, oldest first: { _id, orderNo, acceptedAt, minutesLate } (at most 20). */
export async function sellerDelayedQuickOrders(sellerId, now = Date.now()) {
  const rows = await Order.find({ ...lateQuickOrderFilter(now), 'items.sellerId': sellerId })
    .sort({ 'vendorDecision.decidedAt': 1 }).limit(20).select('orderNo vendorDecision.decidedAt').lean();
  const { targetMs } = quickDelaySettings();
  return rows.map(o => ({ _id: o._id, orderNo: o.orderNo, acceptedAt: o.vendorDecision.decidedAt,
    minutesLate: Math.max(1, Math.round((now - new Date(o.vendorDecision.decidedAt).getTime() - targetMs) / 60000)) }));
}

/** Late Quick orders whose next reminder is due. */
export const delayedQuickOrderFilter = (now = Date.now()) => {
  const { repeatMs, maxReminders } = quickDelaySettings();
  return {
    ...lateQuickOrderFilter(now),
    $and: [
      { $or: [{ 'quickDelay.reminders': { $exists: false } }, { 'quickDelay.reminders': { $lt: maxReminders } }] },
      { $or: [{ 'quickDelay.lastAt': { $exists: false } }, { 'quickDelay.lastAt': null }, { 'quickDelay.lastAt': { $lte: new Date(now - repeatMs) } }] },
    ],
  };
};

/** The words the seller hears (and reads). The order number is spelled out by its last characters. */
export const delaySpeech = (order) => {
  const ref = String(order.orderNo || '').split('-').pop();
  return `Order ${ref.split('').join(' ')} is delayed. Please pack it and mark it ready for pickup.`;
};

export async function sweepDelayedQuickOrdersOnce(now = Date.now()) {
  if (!quickDelaySettings().maxReminders) return 0;
  const due = await Order.find(delayedQuickOrderFilter(now)).select('_id orderNo items.sellerId quickDelay vendorDecision').limit(50).lean();
  let sent = 0;
  for (const row of due) {
    // Claim this reminder first: two server processes, or a slow tick, never remind twice for the same slot.
    const claimed = await Order.findOneAndUpdate({ _id: row._id, ...delayedQuickOrderFilter(now) },
      { $inc: { 'quickDelay.reminders': 1 }, $set: { 'quickDelay.lastAt': new Date(now) } }, { returnDocument: 'after' }).lean();
    if (!claimed) continue;
    const late = Math.max(1, Math.round((now - new Date(claimed.vendorDecision.decidedAt).getTime()) / 60000));
    const sellerIds = [...new Set((claimed.items || []).map(i => i.sellerId && String(i.sellerId)).filter(Boolean))];
    for (const sellerId of sellerIds) {
      await notifySeller(sellerId, {
        event: NOTIFICATION_EVENT.QUICK_ORDER_DELAYED,
        title: `Order ${claimed.orderNo} is delayed`,
        message: `Accepted ${late} min ago and still not ready for pickup. Pack it and mark it Ready for pickup.`,
        metadata: { orderId: claimed._id, orderType: CHANNEL.GROCERY, speak: delaySpeech(claimed), reminder: String(claimed.quickDelay.reminders) },
        route: `/seller/orders/${claimed._id}`,
      }).catch(e => console.error('[QUICK DELAY] notifySeller failed:', e.message));
      emitToSeller(sellerId, 'quick_order_delayed', { orderId: claimed._id, orderNo: claimed.orderNo, minutesSinceAccepted: late });
    }
    sent += 1;
  }
  return sent;
}
