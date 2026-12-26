import { sweepSellerPickupSync } from './sellerPickupSync.service.js';
import { reconcileForwardTracking } from './courierTracking.service.js';
import { shiprocketEnvironment } from '../config/shiprocketEnvironment.js';

// Shiprocket tracking reconciliation (missed webhooks) runs at most this often.
const COURIER_TRACKING_INTERVAL_MS = 10 * 60 * 1000;
let lastCourierTrackingSweep = 0;
export const sweepCourierTrackingOnce = async () => {
  if (Date.now() - lastCourierTrackingSweep < COURIER_TRACKING_INTERVAL_MS) return null;
  lastCourierTrackingSweep = Date.now();
  let environment;
  try { environment = shiprocketEnvironment().mode; } catch { return null; } // Shiprocket not configured
  if (environment === 'mock') return null;
  const provider = await import('./shiprocket.service.js');
  return reconcileForwardTracking({ provider, environment });
};
import { sweepParcelsOnce } from './parcelAssignment.service.js';
import Order from '../models/Order.js';
import { cancelOrderAndRestore } from '../controllers/order.controller.js';
import { sweepScheduledBroadcastsOnce } from './broadcast.service.js';
import { ORDER_STATUS, CHANNEL } from '../constants/enums.js';

/**
 * Cancels orders no shop ever picked up.
 *
 * This replaces a `setTimeout` armed inside checkout. That worked exactly once
 * per process: restart the server — which happens constantly in development and
 * on every deploy in production — and every pending timer vanished with it. The
 * orders it was watching stayed `placed` for ever, holding stock nobody could
 * buy and a coupon nobody could reuse, with no timer left to release them.
 *
 * A sweep asks the database instead of remembering, so it does not matter how
 * many times the process dies: the next tick picks up whatever is overdue.
 *
 * Only Quick Commerce is swept. A quick order is a promise of minutes, so a shop
 * that has not answered in a few has effectively declined. A Shop All order is
 * a different bargain — a seller may reasonably take until the next morning to
 * look at it, and auto-cancelling that would destroy real business.
 */

import { sweepEligibleSellerOrders, sellerAcceptWindowMs } from './sellerOrderNotification.service.js';
import { sweepAdvertisingLifecycle } from './advertisingBilling.service.js';
import { sweepFinanceAutomation } from './financeAutomation.service.js';
const SWEEP_INTERVAL_MS = 30 * 1000;

/** How long a Quick order may sit unaccepted before it is given up on. */
const acceptWindowMs = sellerAcceptWindowMs;

let timer = null;

export const sweepUnacceptedOrdersOnce = async () => {
  const cutoff = new Date(Date.now() - acceptWindowMs());

  // Sellers cannot accept an unpaid online order. Their acceptance window
  // starts at verified payment, while COD keeps its creation-time window.
  const stale = await Order.aggregate([
    { $match: { status: ORDER_STATUS.PLACED, type: CHANNEL.GROCERY } },
    { $lookup: { from: 'payments', localField: 'paymentId', foreignField: '_id',
      pipeline: [{ $project: { status: 1, paidAt: 1 } }], as: '_acceptancePayment' } },
    { $match: { $or: [{ paymentMethod: 'cod', createdAt: { $lt: cutoff } },
      { paymentMethod: { $ne: 'cod' }, '_acceptancePayment.status': { $in: ['paid', 'partial_refund'] },
        $expr: { $lt: [{ $ifNull: [{ $arrayElemAt: ['$_acceptancePayment.paidAt', 0] }, '$createdAt'] }, cutoff] } }] } },
    { $limit: 50 }, { $project: { _id: 1, orderNo: 1 } },
  ]);

  if (stale.length === 0) return;

  console.log(`[SWEEPER] ${stale.length} Quick order(s) unaccepted past the window`);

  for (const order of stale) {
    // cancelOrderAndRestore re-checks the status itself, so an order accepted
    // between the query and this line is left alone rather than pulled back.
    const res = await cancelOrderAndRestore(order._id, {
      reason: `Auto-cancelled: the store did not accept this order within ${acceptWindowMs() / 60000} minutes`,
      allowedFrom: [ORDER_STATUS.PLACED],
      cancelledBy: 'system',
    });
    if (!res.ok) console.log(`[SWEEPER] skipped ${order.orderNo}: ${res.reason}`);
  }
};

export const startOrderSweeper = () => {
  if (timer) return;

  // The admin's "driving licence required for bikes" switch, cached for the synchronous licence check.
  const refreshLicenceRule = () => import('./vehicleCompliance.service.js').then((m) => m.refreshRiderLicenceRule()).catch((err) => console.error('[RIDER LICENCE RULE] refresh failed:', err.message));
  refreshLicenceRule();
  timer = setInterval(() => {
    refreshLicenceRule();
    sweepAdvertisingLifecycle().catch(()=>console.warn('[ADVERTISING] Service lifecycle reconciliation will retry.'));
    sweepParcelsOnce().catch(() => console.warn('[PARCEL] Durable assignment sweep will retry.'));
    // Shop orders whose rider batch lapsed while the server restarted: offered to the next batch (once a minute).
    import('./riderDispatch.service.js').then((m) => m.sweepStalledDispatchesOnce()).catch((err) => console.error('[DISPATCH SWEEPER] failed:', err.message));
    sweepEligibleSellerOrders().catch(() => console.warn('[NOTIFICATION] Eligible order reconciliation will retry.'));
    sweepSellerPickupSync().catch(() => console.warn('[PICKUP SYNC] Worker unavailable; durable jobs retained.'));
    sweepCourierTrackingOnce().catch((err) => console.warn('[COURIER TRACKING] reconciliation will retry:', err.message));
    sweepUnacceptedOrdersOnce().catch((err) => console.error('[SWEEPER] failed:', err.message));
    // Refunds of cancelled online orders that were not sent straight after the cancel (self-throttled to 2 minutes).
    import('./orderRefund.service.js').then((m) => m.sweepOrderRefundsOnce()).catch((err) => console.error('[ORDER REFUND SWEEPER] failed:', err.message));
    // Quick orders accepted but not packed in time: ring + spoken "order is delayed" reminder to the seller.
    import('./quickOrderDelay.service.js').then((m) => m.sweepDelayedQuickOrdersOnce()).catch((err) => console.error('[QUICK DELAY SWEEPER] failed:', err.message));
    // Abandoned-cart reminders, when the admin has turned automatic sending on (self-throttled to every 10 min).
    import('./cartRecovery.service.js').then((m) => m.sweepAutoCartReminders()).catch((err) => console.error('[CART REMINDER SWEEPER] failed:', err.message));
    // Admin Push Notifications Broadcaster — scheduled sends. Same sibling-
    // job pattern as the two above: its own try/catch, so a broadcast bug
    // can never block order cancellation.
    sweepScheduledBroadcastsOnce().catch((err) => console.error('[BROADCAST SWEEPER] failed:', err.message));
    // Recycle Bin entries left mid-operation by an interrupted delete/restore are settled from the record's state.
    import('./recycleBinConsistency.service.js').then((m) => m.reconcileRecycleBinOnce()).catch((err) => console.error('[RECYCLE BIN RECONCILE] failed:', err.message));
    // Finance automation throttles itself and only runs once the finance
    // release flags are on; its own catch keeps it from blocking the others.
    sweepFinanceAutomation().catch((err) => console.error('[FINANCE SWEEPER] failed:', err.message));
    // Referral & Earn: steps reached (deliveries, first orders past their return window), paused rewards on resume.
    // Self-throttled to every 5 minutes.
    import('./referral.service.js').then((m) => m.sweepReferralsOnce()).catch((err) => console.error('[REFERRAL SWEEPER] failed:', err.message));
    // Riders' vehicle documents: reminders before expiry, alerts once expired (self-throttled to hourly).
    import('./vehicleCompliance.service.js').then((m) => m.sweepRiderDocumentExpiry()).catch((err) => console.error('[RIDER DOCUMENT SWEEPER] failed:', err.message));
  }, SWEEP_INTERVAL_MS);

  // Do not hold the process open on its own account — a shutdown should not
  // have to wait for the next tick.
  timer.unref?.();

  console.log(`Order sweeper started — Quick orders unaccepted after ${acceptWindowMs() / 60000} min are cancelled`);
};

export const stopOrderSweeper = () => {
  if (timer) clearInterval(timer);
  timer = null;
};
