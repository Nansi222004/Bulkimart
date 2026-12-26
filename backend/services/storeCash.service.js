import mongoose from 'mongoose';
import Seller from '../models/Seller.js';
import Order from '../models/Order.js';
import Payment from '../models/Payment.js';
import SellerLedgerEntry from '../models/SellerLedgerEntry.js';
import { postLedgerEntry, sellerBalances } from './sellerLedger.service.js';
import { financialTransaction } from './financeSafety.service.js';
import { razorpayAttempt, addRefundObligation } from './paymentObligations.service.js';
import { createRazorpayOrder } from './razorpay.service.js';
import { razorpayKeyIdFor } from './razorpayAccount.service.js';
import { getPaymentGateway } from '../config/runtime.js';
import { httpError } from '../utils/response.js';

/**
 * Store-kept COD (owner decisions 2026-12-15). When a store delivers a Quick COD order itself it keeps the cash; the
 * cash is set against its payouts (orderFinance.recordSellerCodCollection), so its balance for the order is minus
 * Bulkimart's share. That share comes out of the store's next payouts on its own. The store can also pay it now:
 * a Razorpay payment that credits its available balance by the amount paid (Razorpay verified, no admin step).
 *
 * What the store owes now = Bulkimart's share of its store-kept cash, less what it already paid online, and never
 * more than its earnings are short of covering (a store whose other earnings already cover the share owes nothing:
 * it simply comes out of the next payout).
 */

const paise = (rupees) => Math.round(Number(rupees) * 100);
const rupees = (amountPaise) => amountPaise / 100;
const VERIFY_PATH = '/api/sellers/store-cash/payments/verify';
const BLOCKING = ['initializing', 'issued', 'creation_unknown'];
const onlineAvailable = () => { try { return getPaymentGateway() === 'razorpay'; } catch { return false; } };

async function sharesPaise(sellerId, session) {
  const query = Order.aggregate([
    { $match: { paymentMethod: 'cod', isReview: { $ne: true }, 'externalShipment.kind': 'seller_self', 'codFinance.method': 'seller_offset', 'codFinance.sellerId': String(sellerId) } },
    { $group: { _id: null, share: { $sum: { $ifNull: ['$codFinance.storeSharePaise', 0] } }, cash: { $sum: { $ifNull: ['$codFinance.collectedPaise', 0] } }, orders: { $sum: 1 } } },
  ]);
  if (session) query.session(session);
  const [row] = await query;
  return { sharePaise: row?.share || 0, cashPaise: row?.cash || 0, orders: row?.orders || 0 };
}

async function paidPaise(sellerId, session) {
  const query = SellerLedgerEntry.aggregate([
    { $match: { sellerId: new mongoose.Types.ObjectId(String(sellerId)), account: 'seller_payable', type: 'store_cash_payment', direction: 'credit' } },
    { $group: { _id: null, paise: { $sum: { $toLong: { $round: [{ $multiply: ['$amount', 100] }, 0] } } } } },
  ]);
  if (session) query.session(session);
  const [row] = await query;
  return Number(row?.paise || 0);
}

/** The store's store-kept cash: totals, what it owes now and its recent orders. */
export async function storeCashSummary(sellerId, { session = null, withOrders = false } = {}) {
  const [{ sharePaise, cashPaise, orders }, paid, balances] = await Promise.all([
    sharesPaise(sellerId, session), paidPaise(sellerId, session),
    sellerBalances(new mongoose.Types.ObjectId(String(sellerId)), { session }),
  ]);
  const unpaidSharePaise = Math.max(0, sharePaise - paid);
  const shortPaise = Math.max(0, -Math.round(((balances.eligible || 0) + (balances.held || 0)) * 100));
  const owedPaise = Math.min(unpaidSharePaise, shortPaise);
  const summary = {
    orders, cashKept: rupees(cashPaise), bulkimartShare: rupees(sharePaise), paidOnline: rupees(paid),
    owed: rupees(owedPaise), owedPaise,
    // The rest of the share is covered by the store's own earnings and simply comes out of its next payout.
    coveredByEarnings: rupees(Math.max(0, unpaidSharePaise - owedPaise)),
    canPayOnline: owedPaise >= 100 && onlineAvailable(),
  };
  if (withOrders) {
    const { listSellerHeldCod } = await import('./orderFinance.service.js');
    summary.recent = (await listSellerHeldCod({ sellerId, limit: 20 })).rows
      .map(({ _id, orderNo, deliveredAt, duePaise, sharePaise: share, recorded }) => ({ _id, orderNo, deliveredAt, cash: rupees(duePaise), share: share == null ? null : rupees(share), recorded }));
  }
  return summary;
}

const checkout = async (payment) => ({ keyId: await razorpayKeyIdFor(payment.gateway.orderId), razorpayOrderId: payment.gateway.orderId, amountPaise: paise(payment.amount),
  currency: 'INR', orderId: String(payment._id), verificationPath: VERIFY_PATH, name: 'Bulkimart', description: 'Bulkimart share of COD you collected' });

/** Starts a Razorpay payment for what the store owes (or part of it). One open payment at a time. */
export async function startStoreCashPayment({ seller, userId, amount }) {
  const { owedPaise } = await storeCashSummary(seller._id);
  if (!owedPaise) throw httpError(409, 'You owe nothing right now.');
  if (!onlineAvailable()) throw httpError(409, 'Online payment is not available right now. The amount will come out of your next payout.');
  const amountPaise = amount == null || amount === '' ? owedPaise : paise(amount);
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 100) throw httpError(400, 'Enter at least ₹1');
  if (amountPaise > owedPaise) throw httpError(409, `You can pay at most ₹${rupees(owedPaise)}, what you owe now.`);
  let payment = await Payment.findOne({ storeCashSellerId: seller._id, status: 'pending', checkoutAbandonedAt: { $exists: false } });
  if (payment && paise(payment.amount) !== amountPaise) {
    // A payment for an older amount that was never finished: drop it and start one for today's amount.
    if (payment.gatewayAttempts?.some((a) => a.status === 'creation_unknown')) throw httpError(409, 'An earlier payment needs a check by Bulkimart. Nothing extra will be charged; try again later.');
    await Payment.updateOne({ _id: payment._id, status: 'pending' }, { $set: { checkoutAbandonedAt: new Date() } });
    payment = null;
  }
  if (!payment) payment = await Payment.create({ userId, storeCashSellerId: seller._id, amount: rupees(amountPaise), method: 'online', status: 'pending' });
  if (payment.gateway?.orderId) return { status: payment.status, checkout: await checkout(payment) };
  const attemptNo = (payment.gatewayAttempts?.length || 0) + 1;
  const receipt = attemptNo === 1 ? `SCP-${payment._id}` : `SCP-${payment._id}-${attemptNo}`;
  const reserved = await Payment.findOneAndUpdate(
    { _id: payment._id, gatewayAttempts: { $not: { $elemMatch: { status: { $in: BLOCKING } } } }, [`gatewayAttempts.${attemptNo - 1}`]: { $exists: false } },
    { $push: { gatewayAttempts: { attemptId: receipt, merchantOrderId: receipt, provider: 'razorpay', amountPaise, currency: 'INR', status: 'initializing', createdAt: new Date() } } }, { returnDocument: 'after' });
  if (!reserved) throw httpError(409, 'A payment is already being started. Do not start another; nothing extra will be charged.');
  try {
    const gw = await createRazorpayOrder({ merchantOrderId: receipt, amountPaise, notes: { storeCashSellerId: String(seller._id), purpose: 'STORE_CASH' }, userId: payment.userId });
    if (gw.amountPaise !== amountPaise || gw.currency !== 'INR') throw new Error('Provider amount mismatch');
    payment = await Payment.findOneAndUpdate({ _id: payment._id, 'gatewayAttempts.attemptId': receipt }, { $set: { 'gatewayAttempts.$.gatewayOrderId': gw.orderId, 'gatewayAttempts.$.status': 'issued',
      gateway: { provider: 'razorpay', orderId: gw.orderId, merchantOrderId: receipt, initiatedAt: new Date() } } }, { returnDocument: 'after' });
  } catch (error) {
    const code = Number(error?.statusCode ?? error?.status ?? error?.error?.statusCode);
    if (Number.isInteger(code) && code >= 400 && code < 500) {
      await Payment.updateOne({ _id: payment._id, 'gatewayAttempts.attemptId': receipt }, { $set: { 'gatewayAttempts.$.status': 'failed', 'gatewayAttempts.$.resolvedAt': new Date() } });
      throw httpError(503, 'The payment could not be started. Nothing was charged. Please try again in a few minutes.');
    }
    await Payment.updateOne({ _id: payment._id, 'gatewayAttempts.attemptId': receipt }, { $set: { 'gatewayAttempts.$.status': 'creation_unknown' } });
    throw httpError(503, 'The payment could not be started and needs a check by Bulkimart. Contact support if money left your account.');
  }
  return { status: payment.status, checkout: await checkout(payment) };
}

/**
 * A verified Razorpay signal for a store-cash payment (seller verify endpoint and the shared webhook, through settle()
 * in controllers/payment.controller.js). The first capture credits the store's available balance with the full amount
 * paid, once; a second capture of the same payment is refunded. A failed payment counts nothing.
 */
export async function settleStoreCashPayment({ payment, state, gatewayOrderId, gatewayPaymentId, amountPaise, currency }) {
  if (state === 'PENDING') return { changed: false, status: payment.status };
  const result = await financialTransaction(async (session) => {
    const fresh = await Payment.findById(payment._id).session(session);
    const attempt = razorpayAttempt(fresh, gatewayOrderId);
    if (!gatewayPaymentId || amountPaise !== attempt.amountPaise || amountPaise !== paise(fresh.amount) || currency !== 'INR') throw httpError(400, 'Store cash payment mismatch');
    if (fresh.captures?.some((row) => row.gatewayPaymentId === gatewayPaymentId && row.gatewayOrderId === gatewayOrderId)) return { changed: false, status: fresh.status };
    if (state !== 'COMPLETED') { if (fresh.status !== 'paid') fresh.status = 'failed'; await fresh.save({ session }); return { changed: true, status: fresh.status }; }
    const recorded = fresh.gatewayAttempts?.find((row) => row.gatewayOrderId === gatewayOrderId);
    if (recorded) recorded.status = 'captured';
    const extra = ['paid', 'partial_refund', 'refunded'].includes(fresh.status);
    fresh.captures ||= [];
    fresh.captures.push({ gatewayOrderId, gatewayPaymentId, amountPaise, currency: 'INR', disposition: extra ? 'refund_required' : 'settled', receivedAt: new Date() });
    const refundKeys = [];
    if (extra) {
      const key = `STORE_CASH_CAPTURE:${gatewayPaymentId}`;
      addRefundObligation(fresh, { key, gatewayOrderId, gatewayPaymentId, amountPaise, reason: 'Additional capture of a store cash payment' });
      refundKeys.push(key);
    } else {
      fresh.status = 'paid'; fresh.paidAt = new Date();
      fresh.set('gateway.provider', 'razorpay'); fresh.set('gateway.orderId', gatewayOrderId); fresh.set('gateway.paymentId', gatewayPaymentId);
      await Seller.updateOne({ _id: fresh.storeCashSellerId }, { $inc: { financialLedgerVersion: 1 } }, { session });
      await postLedgerEntry({ idempotencyKey: `STORE_CASH_PAYMENT:${fresh._id}`, sellerId: fresh.storeCashSellerId, paymentId: fresh._id, account: 'seller_payable',
        type: 'store_cash_payment', direction: 'credit', bucket: 'eligible', amount: fresh.amount, reference: gatewayPaymentId,
        description: 'You paid Bulkimart\'s share of COD you collected (Razorpay verified)' }, { session });
    }
    await fresh.save({ session });
    return { changed: true, status: fresh.status, refundKeys, paymentId: fresh._id };
  });
  for (const key of result.refundKeys || []) {
    import('./paymentRecovery.service.js')
      .then(({ processRefundObligation }) => processRefundObligation({ paymentId: String(result.paymentId), key, actor: 'system:store-cash' }))
      .catch((error) => console.warn(`[STORE_CASH] refund ${key} not sent automatically: ${error?.message || error}`));
  }
  return { changed: result.changed, status: result.status };
}
