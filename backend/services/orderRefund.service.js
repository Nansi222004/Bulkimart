import Payment from '../models/Payment.js';
import Order from '../models/Order.js';
import { razorpayModeAllowed } from '../config/paymentMode.js';

/**
 * Sends the money back when an order paid online is cancelled (owner decision 2026-12-26).
 *
 * Cancelling only records the debt on the payment (`CANCEL:<orderId>`), inside its transaction. This service sends it
 * right after the commit, and a sweep picks up anything a restart or a Razorpay outage left behind. `CAPTURE:<paymentId>`
 * debts (paid twice, or paid after the checkout was cancelled) are sent by the same sweep.
 *
 * Every rule that stops a second refund lives in processRefundObligation: one claim per payment, the provider's own
 * refund history read before each request, and an unclear answer never re-sent. A refund Razorpay refuses is not
 * retried here; admins are told and use "Try again" in Finance Center > Orders & COD > Refunds.
 */
export const ORDER_REFUND_KEY = /^(CANCEL|CAPTURE):/;
const SWEEP_EVERY_MS = 2 * 60 * 1000;
const STUCK_CLAIM_MS = 5 * 60 * 1000;
const FIRST_RETRY_MS = 10 * 60 * 1000;
const MAX_RETRY_MS = 24 * 60 * 60 * 1000;
const MAX_AUTOMATIC_HISTORY = 20;
// Second looks at a refund Razorpay already called processed: a test refund vanished from Razorpay minutes later (2026-12-26).
const RECHECK_KEY = /^(CANCEL|CAPTURE|RETURN):/;
const RECHECK_AFTER_MS = [10 * 60 * 1000, 24 * 60 * 60 * 1000];
const RECHECK_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const RECHECK_RETRY_MS = 10 * 60 * 1000;

const alertAdmins = async (payment, debt, status) => {
  if (payment.isReview) return;
  const order = debt.orderId ? await Order.findById(debt.orderId).select('orderNo').lean() : null;
  const { notifyAllAdmins, NOTIFICATION_EVENT } = await import('./notification.service.js');
  const amount = `₹${(debt.amountPaise / 100).toLocaleString('en-IN')}`;
  await notifyAllAdmins({
    event: NOTIFICATION_EVENT.REFUND_FAILED,
    title: 'Refund needs you',
    message: `${amount} for ${order?.orderNo ? `order ${order.orderNo}` : 'an online payment'} ${status === 'failed' ? 'was refused by Razorpay' : 'could not be confirmed with Razorpay'}. Open Finance Center > Orders & COD > Refunds.`,
    metadata: { paymentId: payment._id, ...(debt.orderId ? { orderId: debt.orderId } : {}) },
    route: '/admin/finance-center?area=orders&view=refunds',
    dedupeKey: `ORDER_REFUND:${payment._id}:${debt.key}:${status}:${debt.attemptCount || 0}`,
  });
};

/** Sends (or, with `reconcile`, only checks) one refund. Returns its status, or null when there is nothing to do. */
export const sendOrderRefund = async (paymentId, key, { reconcile = false } = {}) => {
  if (!razorpayModeAllowed() || !ORDER_REFUND_KEY.test(key)) return null;
  const payment = await Payment.findById(paymentId).select('amount method gateway.provider refundObligations isReview').lean();
  const debt = payment?.refundObligations?.find((row) => row.key === key);
  if (!debt || payment.method !== 'online' || payment.gateway?.provider !== 'razorpay') return null;
  if (!reconcile && debt.status !== 'pending') return debt.status;
  // When the owner requires two-person approval for refunds, nothing is sent on its own.
  const { isApprovalRequired } = await import('./approval.service.js');
  if (!reconcile && await isApprovalRequired('refund_recovery', payment.amount)) return 'pending';

  const { processRefundObligation } = await import('./paymentRecovery.service.js');
  let failure = null;
  try { await processRefundObligation({ paymentId: String(paymentId), key, reconcile }); }
  catch (error) { failure = error; }
  const after = (await Payment.findById(paymentId).select('refundObligations').lean())?.refundObligations?.find((row) => row.key === key);
  if (after && after.status !== debt.status && ['failed', 'reconciliation_required'].includes(after.status)) {
    await alertAdmins(payment, after, after.status).catch((error) => console.error('[ORDER REFUND] admin alert failed:', error.message));
  }
  if (failure) console.warn(`[ORDER REFUND] ${key} is ${after?.status || 'unknown'}: ${failure.message}`);
  return after?.status || null;
};

/** After a cancellation has committed. Never throws and never delays the cancel itself. */
export const refundCancelledOrder = (order) => {
  if (order?.paymentMethod !== 'online' || !order.paymentId) return;
  sendOrderRefund(order.paymentId?._id || order.paymentId, `CANCEL:${order._id}`)
    .catch((error) => console.warn(`[ORDER REFUND] ${order.orderNo} will be retried: ${error.message}`));
};

/** What the sweep should do with one debt now: 'send', 'check' or null. */
export const nextRefundStep = (debt, claim, now = Date.now()) => {
  const history = debt.history || [];
  if (history.length >= MAX_AUTOMATIC_HISTORY) return null;
  if (claim?.token) return now - new Date(claim.startedAt || 0).getTime() > STUCK_CLAIM_MS && claim.key === debt.key ? 'check' : null;
  const last = history.length ? new Date(history[history.length - 1].at || 0).getTime() : 0;
  const wait = history.length ? Math.min(FIRST_RETRY_MS * 2 ** (history.length - 1), MAX_RETRY_MS) : 0;
  if (now - last < wait) return null;
  if (debt.status === 'pending') return 'send';
  return ['processing', 'reconciliation_required'].includes(debt.status) ? 'check' : null;
};

const alertMissing = async (payment, debt, reason) => {
  if (payment.isReview) return;
  const order = debt.orderId ? await Order.findById(debt.orderId).select('orderNo').lean() : null;
  const { notifyAllAdmins, NOTIFICATION_EVENT } = await import('./notification.service.js');
  const amount = `₹${(debt.amountPaise / 100).toLocaleString('en-IN')}`;
  await notifyAllAdmins({
    event: NOTIFICATION_EVENT.REFUND_FAILED,
    title: reason === 'failed' ? 'A sent refund has failed' : 'A refund is missing at Razorpay',
    message: `${amount} for ${order?.orderNo ? `order ${order.orderNo}` : 'an online payment'} was sent, but Razorpay ${reason === 'failed' ? 'now says it failed' : 'no longer shows it'}. Ask Razorpay before paying again. Open Finance Center > Orders & COD > Refunds.`,
    metadata: { paymentId: payment._id, ...(debt.orderId ? { orderId: debt.orderId } : {}) },
    route: '/admin/finance-center?area=orders&view=refunds',
    dedupeKey: `REFUND_MISSING:${payment._id}:${debt.key}:${reason}`,
  });
};

/**
 * Looks at a completed refund again. Only reads from Razorpay and never sends money: a missing refund can still turn
 * up, so a person asks Razorpay first. Returns { status: 'ok' | 'missing' | 'failed' }; throws when Razorpay gave no
 * clear answer (down, rate limited, or the payment itself is not visible with this key), which flags nothing.
 */
export const recheckProcessedRefund = async (paymentId, key, { scheduled = false } = {}) => {
  const payment = await Payment.findById(paymentId).lean();
  const debt = payment?.refundObligations?.find((row) => row.key === key);
  if (!debt || debt.status !== 'processed' || !debt.providerRefundId || !RECHECK_KEY.test(key)) return null;
  const mine = { _id: payment._id, refundObligations: { $elemMatch: { key, status: 'processed' } } };
  // Written first, so an unclear answer waits before the next try.
  await Payment.updateOne(mine, { $set: { 'refundObligations.$.recheckedAt': new Date() } });
  const { recoveryClient, providerRows } = await import('./paymentRecovery.service.js');
  const client = await recoveryClient(payment);
  // A payment this key cannot see (made with an older key) proves nothing about its refund.
  const capture = await client.payments.fetch(debt.gatewayPaymentId);
  if (capture?.id !== debt.gatewayPaymentId) throw new Error('Razorpay did not return the original payment');
  const rows = await providerRows((page) => client.refunds.all({ ...page, payment_id: debt.gatewayPaymentId }));
  let refund = rows.find((row) => row.id === debt.providerRefundId);
  if (!refund) {
    try { refund = await client.refunds.fetch(debt.providerRefundId); }
    catch (error) { if (error?.statusCode !== 400) throw error; }
    if (refund?.id !== debt.providerRefundId) refund = null;
  }
  let reason = !refund ? 'missing' : refund.status === 'failed' ? 'failed' : null, replacedBy;
  if (reason) {
    // Paid again by hand in the Razorpay dashboard: same amount, and not the refund of another debt.
    const known = new Set(payment.refundObligations.flatMap((row) => [row.providerRefundId, ...(row.key === key ? [] : [row.replacedBy])]).filter(Boolean));
    replacedBy = rows.find((row) => row.status === 'processed' && row.amount === debt.amountPaise && !known.has(row.id))?.id;
    if (replacedBy) reason = null;
  }
  const result = reason === 'missing' ? 'Razorpay no longer has this refund' : reason === 'failed' ? 'Razorpay now says this refund failed'
    : replacedBy ? 'Refunded by hand in the Razorpay dashboard' : 'Refund found at Razorpay again';
  const changed = (debt.missingReason || null) !== reason || Boolean(replacedBy && replacedBy !== debt.replacedBy);
  await Payment.updateOne(mine, {
    ...(reason ? { $set: { 'refundObligations.$.missingReason': reason, 'refundObligations.$.missingAt': debt.missingAt || new Date(), 'refundObligations.$.lastResult': result } }
      : { $unset: { 'refundObligations.$.missingReason': 1, 'refundObligations.$.missingAt': 1 }, ...(changed ? { $set: { 'refundObligations.$.lastResult': result, ...(replacedBy ? { 'refundObligations.$.replacedBy': replacedBy } : {}) } } : {}) }),
    ...(scheduled ? { $inc: { 'refundObligations.$.recheckCount': 1 } } : {}),
    ...(changed ? { $push: { 'refundObligations.$.history': { status: 'processed', at: new Date(), result, providerId: replacedBy || debt.providerRefundId } } } : {}),
  });
  if (reason && changed) {
    console.warn(`[ORDER REFUND] ${key}: ${result} (${debt.providerRefundId})`);
    await alertMissing(payment, debt, reason).catch((error) => console.error('[ORDER REFUND] admin alert failed:', error.message));
  }
  return { status: reason || 'ok' };
};

/** Is a completed refund due for its next look? Twice: about 10 minutes and a day after it was sent. */
export const recheckDue = (debt, now = Date.now()) => {
  const wait = RECHECK_AFTER_MS[debt.recheckCount || 0];
  if (wait === undefined || debt.status !== 'processed' || !debt.providerRefundId || !debt.processedAt || !RECHECK_KEY.test(debt.key)) return false;
  const age = now - new Date(debt.processedAt).getTime();
  return age >= wait && age <= RECHECK_WINDOW_MS && now - new Date(debt.recheckedAt || 0).getTime() >= RECHECK_RETRY_MS;
};

const recheckRefundsOnce = async (now) => {
  const payments = await Payment.find({ 'gateway.provider': 'razorpay', refundObligations: { $elemMatch: { key: RECHECK_KEY, status: 'processed',
    processedAt: { $gte: new Date(now - RECHECK_WINDOW_MS), $lte: new Date(now - RECHECK_AFTER_MS[0]) }, recheckCount: { $not: { $gte: RECHECK_AFTER_MS.length } },
    recheckedAt: { $not: { $gt: new Date(now - RECHECK_RETRY_MS) } } } } }).select('refundObligations').sort({ updatedAt: 1 }).limit(100).lean();
  let handled = 0;
  for (const payment of payments) for (const debt of payment.refundObligations) {
    // Razorpay limits how often it can be asked: a few per sweep, the rest two minutes later.
    if (handled >= 20 || !recheckDue(debt, now)) continue;
    handled += 1;
    await recheckProcessedRefund(payment._id, debt.key, { scheduled: true }).catch((error) => console.warn(`[ORDER REFUND] ${debt.key} will be looked at again: ${error?.message || error?.error?.description || 'no clear answer'}`));
  }
  return handled;
};

let lastSweep = 0;
let sweeping = false;
export const sweepOrderRefundsOnce = async ({ now = Date.now(), force = false } = {}) => {
  if (sweeping || (!force && now - lastSweep < SWEEP_EVERY_MS) || !razorpayModeAllowed()) return 0;
  sweeping = true; lastSweep = now;
  try {
    const open = { key: ORDER_REFUND_KEY, status: { $in: ['pending', 'processing', 'reconciliation_required'] }, [`history.${MAX_AUTOMATIC_HISTORY - 1}`]: { $exists: false } };
    const payments = await Payment.find({ method: 'online', 'gateway.provider': 'razorpay', refundObligations: { $elemMatch: open } })
      .select('refundObligations refundOperation').sort({ updatedAt: 1 }).limit(100).lean();
    let handled = 0;
    for (const payment of payments) {
      for (const debt of payment.refundObligations) {
        if (!ORDER_REFUND_KEY.test(debt.key)) continue;
        const step = nextRefundStep(debt, payment.refundOperation, now);
        if (!step) continue;
        await sendOrderRefund(payment._id, debt.key, { reconcile: step === 'check' })
          .catch((error) => console.warn(`[ORDER REFUND] ${debt.key} will be retried: ${error.message}`));
        handled += 1;
      }
    }
    return handled + await recheckRefundsOnce(now);
  } finally { sweeping = false; }
};
