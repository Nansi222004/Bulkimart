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
    return handled;
  } finally { sweeping = false; }
};
