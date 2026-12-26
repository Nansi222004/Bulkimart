import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Order from '../models/Order.js';
import Payment from '../models/Payment.js';
import { CANCELLABLE_STATUSES, ORDER_STATUS } from '../constants/enums.js';
import { httpError } from '../utils/response.js';
import { notifyUser, notifySeller, notifyAllAdmins, NOTIFICATION_EVENT } from './notification.service.js';
import { logCourierEvent } from './courierTracking.service.js';

/**
 * Cancelling a booked Shiprocket FORWARD shipment (seller → customer). Return-pickup cancellation is a different
 * operation (returnCourier.service.js) and is not touched here.
 *
 * Shiprocket is the source of truth. The Bulkimart order is cancelled — refund and stock through the one shared
 * path, cancelOrderAndRestore — only after Shiprocket confirms the cancellation (API + order lookup, or its
 * cancelled webhook). A timeout never counts as success or failure: the shipment is left "uncertain" and the next
 * attempt looks Shiprocket up before it calls cancel again. A customer's or store's cancel before pickup runs
 * by itself (cancelByRequester, owner decisions 2026-12-24) and reaches an admin only when Shiprocket refuses, does
 * not answer or has not confirmed.
 *
 * State lives on order.shiprocket.cancellation (see models/Order.js for the states).
 */

const OPEN_REQUEST = ['requested'];
const IN_PROGRESS = ['cancelling', 'awaiting_provider', 'uncertain', 'confirmed'];
const STALE_CLAIM_MS = 2 * 60 * 1000;
// Shiprocket's forward journey rank for "picked up" (courierTracking.service.js FORWARD_STATUS 42 → rank 2).
const PICKED_UP_RANK = 2;
const text = (value, max = 500) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const historyEntry = (state, by, note) => ({ state, at: new Date(), by, note: note ? String(note).slice(0, 300) : undefined });

/** What can be done with this order's booked shipment, and why not. `actor` is customer | seller | admin. */
export function cancellationEligibility(order, actor = 'admin') {
  const sr = order?.shiprocket || {};
  const c = sr.cancellation || {};
  const booked = order?.deliveryType === 'shiprocket' && Boolean(sr.orderId);
  if (!booked) return { eligible: false, reason: 'This order has no Shiprocket shipment.' };
  if (order.status === ORDER_STATUS.CANCELLED || c.state === 'completed') return { eligible: false, reason: 'This order is already cancelled.' };
  if (IN_PROGRESS.includes(c.state)) return { eligible: false, inProgress: true, reason: 'A cancellation is already being processed for this shipment.' };
  if (actor !== 'admin' && OPEN_REQUEST.includes(c.state)) return { eligible: false, requested: true, reason: 'A cancellation request is already waiting for Bulkimart.' };
  if (['open', 'resolving'].includes(sr.exception?.status)) {
    return { eligible: false, reason: 'Shiprocket has reported a problem with this parcel.', nextStep: 'Decide it in Shipment Exceptions.' };
  }
  const allowed = actor === 'admin' ? [ORDER_STATUS.PREPARING, ORDER_STATUS.DISPATCHED] : [ORDER_STATUS.PREPARING];
  const pickedUp = (sr.trackingRank ?? -1) >= PICKED_UP_RANK;
  if (pickedUp || !allowed.includes(order.status)) {
    return {
      eligible: false, pickedUp: true,
      reason: 'The courier has already picked up this parcel, so Shiprocket can no longer cancel it.',
      nextStep: actor === 'customer'
        ? 'You can refuse the parcel at delivery, or request a return after it arrives.'
        : 'Ask Shiprocket to return it to the seller (RTO); the order then appears in Shipment Exceptions for a refund decision.',
    };
  }
  if (order.fbb?.handedOverAt) return { eligible: false, pickedUp: true, reason: 'This parcel has already left the Bulkimart warehouse.' };
  return { eligible: true };
}

/**
 * Whether the customer may cancel right now, before any courier is booked (same rules as cancelOrder and its atomic
 * claim). A separate field from canRequestCancellation: apps up to 1.0.34 describe that one as "booked with the courier".
 */
export const customerCanCancelNow = (order) => CANCELLABLE_STATUSES.includes(order?.status)
  && !order.shiprocket?.orderId
  && !['creating', 'assigning', 'reconciliation_required'].includes(order.shiprocket?.status)
  && !order.fbb?.handedOverAt;

/** What the customer sees about a cancellation of a booked shipment (never internal ids or provider replies). */
export function customerCancellationView(order) {
  const c = order?.shiprocket?.cancellation;
  const eligibility = cancellationEligibility(order, 'customer');
  const view = { canRequestCancellation: eligibility.eligible, cancellationRequest: null };
  if (!c?.state) return view;
  const status = c.state === 'completed' ? 'cancelled' : c.state === 'request_rejected' ? 'declined'
    : ['requested', ...IN_PROGRESS, 'provider_error'].includes(c.state) ? 'pending'
      : c.state === 'provider_rejected' ? 'not_possible' : null;
  if (status) {
    view.cancellationRequest = {
      status, requestedAt: c.requestedAt, byYou: c.requestedBy?.kind === 'customer',
      message: status === 'pending' ? 'Your cancellation request is being processed. The courier booking has to be cancelled first; we will notify you.'
        : status === 'declined' ? (c.decisionNote ? `Cancellation was declined: ${c.decisionNote}` : 'Cancellation was declined.')
          : status === 'not_possible' ? 'The courier could not cancel this parcel because it is already on its way.'
            : 'This order was cancelled.',
    };
  }
  return view;
}

const isProviderCancelled = (remote) => /CANCEL/i.test(String(remote?.status || ''));
const providerMessage = (value) => {
  const message = value?.response?.data?.message ?? value?.message ?? value;
  return typeof message === 'string' ? message.slice(0, 300) : undefined;
};
/**
 * A failed call: was it refused (nothing happened), not sent (login), or unknown (it may have gone through)?
 * Never treat a timeout or a 5xx as either success or failure.
 */
const classifyFailure = (error) => {
  const status = error?.response?.status;
  if (!error?.response) return /Shiprocket Auth Failed/i.test(error?.message || '') ? 'provider_error' : 'uncertain';
  if (status === 401 || status === 403 || status === 429) return 'provider_error';
  if (status >= 500) return 'uncertain';
  return 'provider_rejected';
};

const ADMIN_MESSAGE = {
  confirmed: 'Shiprocket confirmed the cancellation.',
  awaiting_provider: 'Shiprocket accepted the cancellation but has not confirmed it yet. The order is cancelled automatically when it confirms; you can also press “Check again”.',
  uncertain: 'Shiprocket did not answer, so we do not know yet whether the shipment was cancelled. Nothing was changed. Press “Check again”: Bulkimart asks Shiprocket first and never cancels twice.',
  provider_rejected: 'Shiprocket refused to cancel this shipment. The order was not changed.',
  provider_error: 'Bulkimart could not log in to Shiprocket (or was rate-limited), so the cancel was not sent. Check the Shiprocket API user, then try again.',
};

const holdParcel = (order, reason) => `The customer asked to cancel order ${order.orderNo}. Please hold the parcel; Bulkimart is cancelling the courier booking. Reason: ${reason}`;
const tellSellers = (order, title, message) => {
  for (const sellerId of new Set((order.items || []).map((item) => item.sellerId && String(item.sellerId)).filter(Boolean))) {
    notifySeller(sellerId, { event: NOTIFICATION_EVENT.ORDER_STATUS_UPDATED, title, message: message.slice(0, 500), metadata: { orderId: String(order._id) }, route: '/seller/orders' }).catch(() => {});
  }
};

/** A customer or seller asks for the booked shipment to be cancelled. Idempotent while a request is open. */
export async function requestShipmentCancellation({ orderId, kind, actorId, reason, alert = true }) {
  if (!['customer', 'seller'].includes(kind)) throw httpError(400, 'Invalid requester');
  const note = text(reason) || (kind === 'customer' ? 'Cancelled by customer' : 'Cancelled by the store');
  const order = await Order.findById(orderId).select('orderNo status userId items.sellerId deliveryType fbb.handedOverAt shiprocket.orderId shiprocket.awb shiprocket.trackingRank shiprocket.exception.status shiprocket.cancellation');
  if (!order) throw httpError(404, 'Order not found');
  const eligibility = cancellationEligibility(order, kind);
  if (eligibility.requested || eligibility.inProgress) return { created: false, order, message: 'Your cancellation request is already with Bulkimart. We will notify you once it is processed.' };
  if (!eligibility.eligible) throw httpError(409, [eligibility.reason, eligibility.nextStep].filter(Boolean).join(' '), { code: eligibility.pickedUp ? 'SHIPMENT_PICKED_UP' : 'CANCELLATION_NOT_AVAILABLE' });
  const now = new Date();
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, status: order.status, 'shiprocket.cancellation.state': { $nin: [...OPEN_REQUEST, ...IN_PROGRESS, 'completed'] } },
    { $set: { 'shiprocket.cancellation.state': 'requested', 'shiprocket.cancellation.requestedBy': { kind, id: actorId }, 'shiprocket.cancellation.requestReason': note,
      'shiprocket.cancellation.requestedAt': now, 'shiprocket.cancellation.decisionNote': null, 'shiprocket.cancellation.providerMessage': null },
    $push: { 'shiprocket.cancellation.history': historyEntry('requested', `${kind}:${actorId}`, note),
      timeline: { status: order.status, timestamp: now, note: `Cancellation requested by the ${kind === 'customer' ? 'customer' : 'store'} (courier booking must be cancelled first): ${note}` } } },
    { returnDocument: 'after' },
  );
  if (!updated) return { created: false, order, message: 'Your cancellation request is already with Bulkimart. We will notify you once it is processed.' };
  await logCourierEvent({ kind: 'admin_action', direction: 'forward', orderId: order._id, awb: order.shiprocket?.awb, outcome: 'cancellation_requested', detail: `${kind}: ${note}`.slice(0, 1000) });
  if (alert) notifyAllAdmins({
    event: NOTIFICATION_EVENT.SYSTEM, title: 'Shipment cancellation requested',
    message: `Order ${order.orderNo}: the ${kind === 'customer' ? 'customer' : 'store'} asked to cancel. The Shiprocket booking must be cancelled first. Reason: ${note}`.slice(0, 500),
    metadata: { orderId: String(order._id) }, route: '/admin/courier-tracking',
  }).catch(() => {});
  if (alert && kind === 'customer') tellSellers(order, 'Customer asked to cancel', holdParcel(order, note));
  return { created: true, order: updated, message: kind === 'customer'
    ? 'Your order has already been booked with the courier, so we have sent your cancellation request to Bulkimart and the store. We will notify you as soon as it is cancelled.'
    : 'Cancellation request sent to Bulkimart. The Shiprocket booking has to be cancelled first; you will be notified when the order is cancelled.' };
}

const REQUESTER_MESSAGE = {
  seller: {
    completed: 'Order cancelled. The courier booking was cancelled, the customer is refunded if they paid, and the stock is back on your shelf.',
    processing: 'We are cancelling the courier booking. Do not hand over the parcel; you will be notified when the order is cancelled.',
    review: 'The courier booking could not be cancelled automatically, so Bulkimart is checking it. Do not hand over the parcel; you will be notified.',
  },
  customer: {
    completed: 'Your order is cancelled.',
    processing: 'We are cancelling your order with the courier. We will notify you as soon as it is cancelled.',
    review: 'We could not cancel the courier booking automatically, so Bulkimart is checking it. We will notify you.',
  },
};

/**
 * The customer or the store cancels a booked order before courier pickup: no admin approval (owner decisions
 * 2026-12-24). The request is recorded first, so anything that goes wrong afterwards is still waiting for an admin.
 * An admin who already declined this requester is not bypassed: asking again stays a request.
 */
export async function cancelByRequester({ orderId, kind, actorId, reason, provider }) {
  const prior = await Order.findById(orderId).select('shiprocket.cancellation.state shiprocket.cancellation.requestedBy').lean();
  const last = prior?.shiprocket?.cancellation;
  const declined = last?.state === 'request_rejected' && last.requestedBy?.kind === kind;
  const request = await requestShipmentCancellation({ orderId, kind, actorId, reason, alert: declined });
  if (!request.created || declined) return { state: 'requested', message: request.message };
  let state = 'requested', detail = '', refund = '';
  try {
    const result = await cancelShipment({ orderId, requester: { kind, id: actorId }, provider });
    state = result.state; detail = result.message; refund = result.refund || '';
  } catch (error) { detail = error.message; }
  const done = state === 'completed', who = kind === 'customer' ? 'customer' : 'store', { order } = request, why = text(reason);
  notifyAllAdmins({
    event: NOTIFICATION_EVENT.SYSTEM, title: done ? `${kind === 'customer' ? 'Customer' : 'Store'} cancelled a courier booking` : `${kind === 'customer' ? 'Customer' : 'Store'} cancellation needs a check`,
    message: `Order ${order.orderNo}: ${done ? `cancelled by the ${who} before pickup, and at Shiprocket.` : `the ${who} cancelled, but it is not finished. ${detail}`} Reason: ${why}`.slice(0, 500),
    metadata: { orderId: String(orderId) }, route: '/admin/courier-tracking',
  }).catch(() => {});
  if (kind === 'customer') {
    if (done) tellSellers(order, 'Customer cancelled the order', `Order ${order.orderNo} and its courier booking are cancelled. Do not send the parcel. Reason: ${why}`);
    else tellSellers(order, 'Customer asked to cancel', holdParcel(order, why));
  }
  const copy = REQUESTER_MESSAGE[kind];
  return { state, message: done ? [copy.completed, kind === 'customer' && refund].filter(Boolean).join(' ') : state === 'awaiting_provider' ? copy.processing : copy.review };
}

// Below the web (10 s) and app (15 s) request timeouts.
const REPLY_WITHIN_MS = 7000;
/** cancelByRequester, but Shiprocket can be slower than the app waits: then answer "in progress" and finish in the background. */
export async function cancelByRequesterPromptly(input) {
  const work = cancelByRequester(input);
  let timer;
  const slow = new Promise((resolve) => { timer = setTimeout(() => resolve({ state: 'cancelling', message: REQUESTER_MESSAGE[input.kind].processing }), REPLY_WITHIN_MS); });
  const result = await Promise.race([work, slow]).finally(() => clearTimeout(timer));
  if (result.state === 'cancelling') work.catch((error) => console.error('[SHIPMENT CANCEL] failed after the reply:', error.message));
  return result;
}

/** An admin declines a customer/seller request. The order and shipment are unchanged. */
export async function rejectCancellationRequest({ orderId, adminId, note }) {
  const decision = text(note);
  if (decision.length < 5) throw httpError(400, 'Explain why the request is declined (at least 5 characters); the requester sees this.');
  const updated = await Order.findOneAndUpdate(
    { _id: orderId, 'shiprocket.cancellation.state': 'requested' },
    { $set: { 'shiprocket.cancellation.state': 'request_rejected', 'shiprocket.cancellation.processedBy': adminId, 'shiprocket.cancellation.decisionNote': decision },
      $push: { 'shiprocket.cancellation.history': historyEntry('request_rejected', `admin:${adminId}`, decision) } },
    { returnDocument: 'after' },
  );
  if (!updated) throw httpError(409, 'There is no open cancellation request on this order.');
  const c = updated.shiprocket.cancellation;
  await logCourierEvent({ kind: 'admin_action', direction: 'forward', orderId, adminId, awb: updated.shiprocket?.awb, outcome: 'cancellation_request_rejected', detail: decision });
  const message = `Your request to cancel order ${updated.orderNo} was declined: ${decision}`.slice(0, 500);
  if (c.requestedBy?.kind === 'customer') notifyUser(updated.userId, { event: NOTIFICATION_EVENT.ORDER_STATUS_UPDATED, title: 'Cancellation declined', message, metadata: { orderId: updated._id }, route: '/orders' }).catch(() => {});
  else if (c.requestedBy?.kind === 'seller' && c.requestedBy.id) notifySeller(c.requestedBy.id, { event: NOTIFICATION_EVENT.ORDER_STATUS_UPDATED, title: 'Cancellation declined', message, metadata: { orderId: String(updated._id) }, route: '/seller/orders' }).catch(() => {});
  return updated;
}

const refundSummary = async (order) => {
  if (order.paymentMethod === 'cod') return 'No payment was taken for this cash-on-delivery order.';
  const payment = order.paymentId ? await Payment.findById(order.paymentId).select('method status refund groupRef').lean() : null;
  if (!payment) return '';
  if (payment.refund?.status === 'processed') return payment.method === 'wallet' ? 'The amount has been refunded to your Bulkimart wallet.' : 'Your refund has been processed.';
  return 'Your refund has been started. It reaches your account once the payment provider confirms it, usually within 5–7 working days.';
};

/**
 * Shiprocket has confirmed: cancel the Bulkimart order through the shared undo path (refund + stock, exactly once).
 * Safe to call repeatedly and concurrently (webhook + admin): the order's status move is the claim.
 */
export async function completeConfirmedCancellation(orderId) {
  const order = await Order.findById(orderId).select('orderNo status userId paymentMethod paymentId vendorDecision items.sellerId shiprocket.awb shiprocket.cancellation');
  if (!order) throw httpError(404, 'Order not found');
  const c = order.shiprocket?.cancellation || {};
  const markCompleted = () => Order.updateOne({ _id: order._id, 'shiprocket.cancellation.state': { $ne: 'completed' } }, {
    $set: { 'shiprocket.cancellation.state': 'completed', 'shiprocket.cancellation.completedAt': new Date() }, $unset: { 'shiprocket.cancellation.completionError': 1, 'shiprocket.lastError': 1 },
    $push: { 'shiprocket.cancellation.history': historyEntry('completed', 'system', 'Order cancelled, refund and stock handled') } });
  if (order.status === ORDER_STATUS.CANCELLED) { if (c.state !== 'completed') await markCompleted(); return { state: 'completed', alreadyDone: true }; }
  if (c.state !== 'confirmed') throw httpError(409, 'Shiprocket has not confirmed this cancellation yet.');
  const requester = c.requestedBy?.kind;
  const why = c.reason || c.requestReason || 'Courier booking cancelled';
  const { cancelOrderAndRestore } = await import('../controllers/order.controller.js');
  const result = await cancelOrderAndRestore(order._id, {
    reason: `Cancelled${requester === 'customer' ? ' at the customer’s request' : requester === 'seller' ? ' at the store’s request' : ' by Bulkimart'} (Shiprocket booking cancelled): ${why}`.slice(0, 500),
    cancelledBy: requester === 'seller' ? 'seller' : 'admin', providerCancellation: { restock: c.restock !== false }, suppressNotification: true,
  });
  if (!result.ok) {
    const fresh = await Order.findById(order._id).select('status');
    if (fresh?.status === ORDER_STATUS.CANCELLED) { await markCompleted(); return { state: 'completed', alreadyDone: true }; }
    await Order.updateOne({ _id: order._id, 'shiprocket.cancellation.state': 'confirmed' }, { $set: { 'shiprocket.cancellation.completionError': String(result.reason || 'Could not cancel the order').slice(0, 300) } });
    await logCourierEvent({ kind: 'admin_action', direction: 'forward', orderId: order._id, awb: order.shiprocket?.awb, outcome: 'cancellation_completion_failed', detail: result.reason });
    return { state: 'confirmed', error: result.reason || 'Could not cancel the order' };
  }
  await markCompleted();
  const refund = await refundSummary(order);
  await logCourierEvent({ kind: 'admin_action', direction: 'forward', orderId: order._id, awb: order.shiprocket?.awb, outcome: 'cancellation_completed', detail: `restock ${c.restock !== false}; ${refund}`.slice(0, 1000) });
  notifyUser(order.userId, {
    event: NOTIFICATION_EVENT.ORDER_CANCELLED, title: 'Order cancelled',
    message: `Order ${order.orderNo} has been cancelled. ${refund}`.trim(), metadata: { orderId: order._id }, route: '/orders',
  }).catch(() => {});
  if (requester === 'seller') {
    if (c.requestedBy?.id) notifySeller(c.requestedBy.id, { event: NOTIFICATION_EVENT.ORDER_STATUS_UPDATED, title: 'Order cancelled', message: `Order ${order.orderNo} and its Shiprocket booking are cancelled.`, metadata: { orderId: String(order._id) }, route: '/seller/orders' }).catch(() => {});
    // The store asked to cancel an order it had accepted: counted like any store cancellation (owner rules 2026-12-15).
    if (order.vendorDecision?.status === 'accepted' && c.requestedBy?.id) {
      const [{ recordSellerCancellation }, { default: Seller }] = await Promise.all([import('./cancellationCharges.service.js'), import('../models/Seller.js')]);
      const [cancelled, seller] = await Promise.all([Order.findById(order._id), Seller.findById(c.requestedBy.id)]);
      if (cancelled && seller) await recordSellerCancellation({ order: cancelled, seller, reason: why }).catch((e) => console.error('[CANCEL CHARGE] seller:', e.message));
    }
  }
  return { state: 'completed', refund };
}

/**
 * Cancel the booked shipment at Shiprocket, then (once confirmed) the order. Handles a fresh cancel, a
 * "Check again" after a timeout, and "Finish cancellation" after a confirmed-but-incomplete attempt.
 * Run by an admin (`adminId`) or for a customer's/store's own cancel (`requester`, see cancelByRequester).
 * `provider` is shiprocket.service.js (injected so tests never reach Shiprocket).
 */
export async function cancelShipment({ orderId, adminId, requester, reason, restock = true, provider }) {
  const actor = requester ? `${requester.kind}:${requester.id}` : `admin:${adminId}`;
  if (!mongoose.isValidObjectId(orderId)) throw httpError(400, 'Invalid order');
  if (typeof restock !== 'boolean') throw httpError(400, 'Restock must be yes or no');
  const order = await Order.findById(orderId).select('orderNo status deliveryType fbb.handedOverAt shiprocket.orderId shiprocket.awb shiprocket.trackingRank shiprocket.exception.status shiprocket.cancellation');
  if (!order) throw httpError(404, 'Order not found');
  const c = order.shiprocket?.cancellation || {};
  if (order.status === ORDER_STATUS.CANCELLED || c.state === 'completed') return { state: 'completed', message: 'This order is already cancelled.' };
  if (c.state === 'confirmed') return finish(order._id);

  const now = new Date();
  const staleClaim = c.state === 'cancelling' && (!c.lastAttemptAt || now - c.lastAttemptAt > STALE_CLAIM_MS);
  if (c.state === 'cancelling' && !staleClaim) throw httpError(409, 'This shipment is being cancelled right now. Wait a moment and refresh.');
  // After a timeout (or an accepted-but-unconfirmed cancel) Shiprocket is asked first; a fresh cancel is checked.
  const recheckFirst = ['uncertain', 'awaiting_provider'].includes(c.state) || staleClaim;
  const why = text(reason) || (recheckFirst ? c.reason : '') || (c.state === 'requested' ? c.requestReason : '');
  if (!recheckFirst) {
    const eligibility = cancellationEligibility(order, 'admin');
    if (!eligibility.eligible) throw httpError(409, [eligibility.reason, eligibility.nextStep].filter(Boolean).join(' '), { code: eligibility.pickedUp ? 'SHIPMENT_PICKED_UP' : 'CANCELLATION_NOT_AVAILABLE' });
    if (!requester && why.length < 5) throw httpError(400, 'Give a reason of at least 5 characters (the customer is told the order was cancelled).');
  }

  const token = crypto.randomUUID();
  const claimed = await Order.findOneAndUpdate(
    { _id: order._id, status: order.status, $or: [
      { 'shiprocket.cancellation.state': { $nin: ['cancelling', 'confirmed', 'completed'] } },
      { 'shiprocket.cancellation.state': 'cancelling', 'shiprocket.cancellation.lastAttemptAt': { $lt: new Date(now.getTime() - STALE_CLAIM_MS) } },
    ] },
    { $set: { 'shiprocket.cancellation.state': 'cancelling', 'shiprocket.cancellation.token': token, 'shiprocket.cancellation.lastAttemptAt': now,
      'shiprocket.cancellation.processedBy': adminId || null, 'shiprocket.cancellation.reason': why, 'shiprocket.cancellation.restock': recheckFirst ? c.restock !== false : restock,
      'shiprocket.cancellation.requestedBy': c.requestedBy?.kind ? c.requestedBy : { kind: 'admin', id: adminId },
      'shiprocket.cancellation.requestedAt': c.requestedAt || now },
    $inc: { 'shiprocket.cancellation.attempts': 1 },
    $push: { 'shiprocket.cancellation.history': historyEntry('cancelling', actor, recheckFirst ? 'Checking Shiprocket, then cancelling if needed' : why) } },
    { returnDocument: 'after' },
  );
  if (!claimed) throw httpError(409, 'This order changed while you were cancelling it. Refresh and try again.');

  const srOrderId = order.shiprocket.orderId;
  let outcome;
  try {
    if (recheckFirst) {
      const remote = await provider.getForwardOrder(srOrderId);
      if (isProviderCancelled(remote)) outcome = { state: 'confirmed', via: 'order_lookup' };
    }
    if (!outcome) {
      const response = await provider.cancelForwardOrder(srOrderId);
      let remote = null;
      try { remote = await provider.getForwardOrder(srOrderId); } catch { /* the cancel was accepted; confirmation follows */ }
      outcome = isProviderCancelled(remote) ? { state: 'confirmed', via: 'api' } : { state: 'awaiting_provider', message: providerMessage(response) };
    }
  } catch (error) {
    outcome = { state: classifyFailure(error), message: providerMessage(error) };
  }

  const applied = await Order.findOneAndUpdate(
    { _id: order._id, 'shiprocket.cancellation.state': 'cancelling', 'shiprocket.cancellation.token': token },
    { $set: { 'shiprocket.cancellation.state': outcome.state, 'shiprocket.cancellation.providerMessage': outcome.message || null,
      ...(outcome.state === 'confirmed' ? { 'shiprocket.cancellation.confirmedAt': new Date(), 'shiprocket.cancellation.confirmedVia': outcome.via } : {}) },
    $push: { 'shiprocket.cancellation.history': historyEntry(outcome.state, 'shiprocket', outcome.message) } },
    { returnDocument: 'after' },
  );
  await logCourierEvent({ kind: 'admin_action', direction: 'forward', orderId: order._id, adminId, awb: order.shiprocket?.awb, outcome: `cancel_${outcome.state}`, detail: [why, outcome.message].filter(Boolean).join(' · ').slice(0, 1000) });
  // A cancelled webhook can confirm while the call is in flight; it then owns the state and we just finish.
  const state = applied ? outcome.state : (await Order.findById(order._id).select('shiprocket.cancellation.state').lean())?.shiprocket?.cancellation?.state;
  if (state === 'confirmed' || state === 'completed') return finish(order._id);
  return { state, message: [ADMIN_MESSAGE[state], outcome.message && `Shiprocket said: ${outcome.message}`].filter(Boolean).join(' ') };
}

const finish = async (orderId) => {
  const result = await completeConfirmedCancellation(orderId);
  if (result.state === 'completed') return { state: 'completed', refund: result.refund, message: `Shipment cancelled at Shiprocket and the order is cancelled. ${(result.refund || '').replace('your Bulkimart wallet', 'the customer’s Bulkimart wallet').replace(/^Your refund/, 'The customer’s refund').replace('your account', 'their account')}`.trim() };
  return { state: 'confirmed', message: `Shiprocket cancelled the shipment, but finishing the Bulkimart cancellation failed (${result.error}). Nothing was refunded twice. Press “Finish cancellation” to retry.` };
};

/** Called by the tracking path after a cancelled scan confirmed a cancellation an admin had started. */
export const finishAfterWebhook = (orderId) => completeConfirmedCancellation(orderId).catch((error) => {
  console.error('[SHIPMENT CANCEL] completion after webhook failed:', error.message);
});
