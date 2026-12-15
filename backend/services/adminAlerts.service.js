// Highly urgent admin alerts (owner decision 2026-12-15): push + admin inbox + live dashboard ping, so the team
// can call the seller and resolve the problem. Fire-and-forget: an alert failure never blocks the order flow.
import { notifyAllAdmins, NOTIFICATION_EVENT } from './notification.service.js';

const phoneOf = (seller) => seller?.storeDetails?.phone || seller?.phone || seller?.userId?.phone || null;
const storeOf = (seller) => seller?.storeDetails?.name || seller?.businessName || 'the store';

/** A ready order that no rider took (none within reach, or every one offered said no). */
export function notifyStuckOrderToAdmins(order, seller, { offeredThisRound = 0, maxKm } = {}) {
  const phone = phoneOf(seller);
  const why = offeredThisRound ? `${offeredThisRound} rider${offeredThisRound === 1 ? '' : 's'} offered, none accepted` : `no rider within ${maxKm} km`;
  notifyAllAdmins({
    event: NOTIFICATION_EVENT.ORDER_STUCK_NO_RIDER,
    title: `URGENT: order ${order.orderNo} has no rider`,
    message: `${storeOf(seller)}: ${why}. Call the seller${phone ? ` (${phone})` : ''}, assign a rider, or help them deliver or cancel.`,
    metadata: { orderId: order._id, sellerId: seller?._id, urgent: true, round: Number(order.dispatchRound) || 0 },
    route: '/admin/delivery-assignment',
    dedupeKey: `order-stuck:${order._id}:${Number(order.dispatchRound) || 0}`,
  }).catch((e) => console.error('[ADMIN ALERT] stuck order failed:', e.message));
}

/** A seller cancelled an order after accepting it. */
export function notifySellerCancelToAdmins(order, seller, { reason, count, windowDays, penaltyPaise = 0 } = {}) {
  const phone = phoneOf(seller);
  notifyAllAdmins({
    event: NOTIFICATION_EVENT.SELLER_CANCELLED_AFTER_ACCEPT,
    title: `URGENT: ${storeOf(seller)} cancelled accepted order ${order.orderNo}`,
    message: `Reason: ${reason || 'not given'}. Cancellation ${count} in ${windowDays} days${penaltyPaise ? ` · ₹${penaltyPaise / 100} penalty charged` : ''}.${phone ? ` Seller phone ${phone}.` : ''}`,
    metadata: { orderId: order._id, sellerId: seller?._id, urgent: true },
    route: '/admin/seller-cancellations',
    dedupeKey: `seller-cancel:${order._id}`,
  }).catch((e) => console.error('[ADMIN ALERT] seller cancel failed:', e.message));
}
