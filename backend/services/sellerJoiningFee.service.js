import mongoose from 'mongoose';
import SellerJoiningFee from '../models/SellerJoiningFee.js';
import Payment from '../models/Payment.js';
import Seller from '../models/Seller.js';
import SellerLedgerEntry from '../models/SellerLedgerEntry.js';
import User from '../models/User.js';
import { VENDOR_STATUS } from '../constants/enums.js';
import { postLedgerEntry, sellerBalances } from './sellerLedger.service.js';
import { financialTransaction } from './financeSafety.service.js';
import { getFinancePolicy } from './financePolicy.service.js';
import { razorpayAttempt, addRefundObligation } from './paymentObligations.service.js';
import { createRazorpayOrder } from './razorpay.service.js';
import { razorpayKeyIdFor } from './razorpayAccount.service.js';
import { getPaymentGateway } from '../config/runtime.js';
import { httpError } from '../utils/response.js';

/**
 * New sellers' joining fee (owner decisions 2026-12-15). Admin switches it on in Finance settings (sellerJoiningFee*),
 * and a seller who registers after that chooses, before submitting the application, either:
 *   - pay_now:       pay online now (Razorpay, the same checkout as FBB pickup packages); or
 *   - from_earnings: X% of each order earning released after the return window goes to the fee until it is paid
 *                    (takeSellerJoiningFeeInstalment, called from releaseOrderFinance). What is left can be paid
 *                    online at any time.
 * Sellers approved (or already submitted) before the fee was switched on have no SellerJoiningFee and never pay.
 *
 * Money:
 *   - collections go to their own ledger account seller_joining_fee_collections (no seller balance on it);
 *   - an instalment is a seller_joining_fee_instalment debit on the seller's available (eligible) earnings, so payouts
 *     stay on and simply see the net amount. The fee still owed is never seller wallet debt, an FBB charge, commission
 *     or GST, and blocks nothing;
 *   - application rejected after paying online: the payment gets a refund obligation and the refund is sent through
 *     the shared refund executor (paymentRecovery.service). If that fails it waits on the payment recovery screen.
 */

const paiseOf = (rupees) => Math.round(Number(rupees) * 100);
const rupees = (paise) => paise / 100;
const inr = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const OPEN = ['pending_payment', 'due'];
const hist = (event, actorType, actorId, extra = {}) => ({ at: new Date(), event, actorType, actorId: actorId || undefined, ...extra });

export const collectedPaise = (fee) => (fee?.paidOnlinePaise || 0) + (fee?.paidFromEarningsPaise || 0);
export const remainingPaise = (fee) => Math.max(0, (fee?.totalPaise || 0) - collectedPaise(fee));

/**
 * The admin's current terms for a new seller. One price list ('standard') for every seller for now; the seller is
 * passed in so prices by category or delivery method can be added here later without changing any caller.
 */
export async function sellerJoiningFeeTerms({ session = null } = {}) {
  const policy = await getFinancePolicy({ session });
  const feePaise = paiseOf(policy.sellerJoiningFee || 0);
  const payNowPaise = policy.sellerJoiningFeePayNow === null || policy.sellerJoiningFeePayNow === undefined ? feePaise : Math.min(feePaise, paiseOf(policy.sellerJoiningFeePayNow));
  return {
    enabled: Boolean(policy.sellerJoiningFeeEnabled) && feePaise >= 100,
    tier: 'standard',
    feePaise, payNowPaise,
    deductionPercent: Number(policy.sellerJoiningFeeDeductionPercent) || 20,
  };
}

export const sellerJoiningFeeView = (fee) => fee && ({
  _id: fee._id, choice: fee.choice, status: fee.status, tier: fee.tier,
  totalPaise: fee.totalPaise, deductionPercent: fee.deductionPercent,
  paidOnlinePaise: fee.paidOnlinePaise || 0, paidFromEarningsPaise: fee.paidFromEarningsPaise || 0, refundedPaise: fee.refundedPaise || 0,
  collectedPaise: collectedPaise(fee), remainingPaise: OPEN.includes(fee.status) ? remainingPaise(fee) : 0,
  paidAt: fee.paidAt, waivedReason: fee.waivedReason, createdAt: fee.createdAt,
  history: (fee.history || []).slice(-30).reverse(),
});

const inRegistration = (seller) => [VENDOR_STATUS.INCOMPLETE, VENDOR_STATUS.REJECTED].includes(seller.status);

/** What the seller sees: whether a fee applies, the two options, and their own fee if chosen. */
export async function getSellerJoiningFee(seller) {
  const [terms, fee] = await Promise.all([sellerJoiningFeeTerms(), SellerJoiningFee.findOne({ sellerId: seller._id }).lean()]);
  const active = fee && !['reset', 'refunded'].includes(fee.status) ? fee : null;
  return {
    // Must a choice be made before Submit? Only while registering, with the fee on and no active choice.
    required: terms.enabled && inRegistration(seller) && (!active || active.status === 'pending_payment'),
    terms: terms.enabled && inRegistration(seller) ? terms : null,
    canChange: terms.enabled && inRegistration(seller) && (!active || (OPEN.includes(active.status) && collectedPaise(active) === 0)),
    fee: fee ? sellerJoiningFeeView(fee) : null,
  };
}

/** Registration: the seller picks pay_now or from_earnings (and may change it until money has moved). */
export async function chooseSellerJoiningFee({ seller, userId, choice }) {
  if (!['pay_now', 'from_earnings'].includes(choice)) throw httpError(400, 'Choose "Pay now" or "Pay from earnings"');
  if (seller.status === VENDOR_STATUS.PENDING || seller.status === VENDOR_STATUS.UNDER_REVIEW) throw httpError(409, 'Your application is already with our team.');
  if (!inRegistration(seller)) throw httpError(409, 'The joining fee is chosen during registration only.');
  const terms = await sellerJoiningFeeTerms();
  if (!terms.enabled) throw httpError(409, 'No joining fee is needed right now.');
  const set = {
    choice, status: choice === 'pay_now' ? 'pending_payment' : 'due', tier: terms.tier,
    totalPaise: choice === 'pay_now' ? terms.payNowPaise : terms.feePaise,
    deductionPercent: choice === 'from_earnings' ? terms.deductionPercent : 0,
  };
  const existing = await SellerJoiningFee.findOne({ sellerId: seller._id });
  if (!existing) {
    try {
      const fee = await SellerJoiningFee.create({ sellerId: seller._id, userId, ...set, history: [hist(`chose_${choice}`, 'seller', userId, { amountPaise: set.totalPaise })] });
      return sellerJoiningFeeView(fee);
    } catch (error) {
      if (error?.code !== 11000) throw error;
      return chooseSellerJoiningFee({ seller, userId, choice });
    }
  }
  const startOver = ['reset', 'refunded'].includes(existing.status);
  if (!startOver && !(OPEN.includes(existing.status) && collectedPaise(existing) === 0)) {
    throw httpError(409, existing.status === 'paid' ? 'Your joining fee is already paid.' : 'Your joining fee can no longer be changed.');
  }
  if (existing.openPaymentId) await abandonPayment(existing.openPaymentId);
  // Starting over after a refund: earlier amounts stay in history and on the payments; the new fee counts from zero.
  const updated = await SellerJoiningFee.findOneAndUpdate(
    { _id: existing._id, status: existing.status, paidOnlinePaise: existing.paidOnlinePaise, paidFromEarningsPaise: existing.paidFromEarningsPaise },
    { $set: { ...set, paidOnlinePaise: 0, paidFromEarningsPaise: 0, refundedPaise: 0 }, $unset: { openPaymentId: 1, paidAt: 1, waivedReason: 1 },
      $push: { history: hist(`chose_${choice}`, 'seller', userId, { amountPaise: set.totalPaise }) } },
    { returnDocument: 'after' });
  if (!updated) throw httpError(409, 'Your joining fee changed meanwhile. Refresh and try again.');
  return sellerJoiningFeeView(updated);
}

const abandonPayment = (paymentId) => Payment.updateOne(
  { _id: paymentId, status: { $in: ['pending', 'failed'] }, checkoutAbandonedAt: { $exists: false } },
  { $set: { checkoutAbandonedAt: new Date() } });

/* ------------------------------------------------------------------ online payment ---------------------------- */

const VERIFY_PATH = '/api/sellers/joining-fee/verify';
const checkoutFor = async (payment, fee) => ({
  keyId: await razorpayKeyIdFor(payment.gateway.orderId), razorpayOrderId: payment.gateway.orderId, amountPaise: paiseOf(payment.amount), currency: 'INR',
  orderId: String(payment._id), verificationPath: VERIFY_PATH, name: 'Bulkimart',
  description: fee.choice === 'pay_now' ? 'Seller joining fee' : 'Seller joining fee (balance)',
});

const providerRefused = (error) => {
  const code = Number(error?.statusCode ?? error?.status ?? error?.error?.statusCode);
  return Number.isInteger(code) && code >= 400 && code < 500;
};
const BLOCKING = ['initializing', 'issued', 'creation_unknown'];

/** Create (once) the Razorpay order for a pending fee payment. Same reservation pattern as the rider fee. */
async function ensureGatewayOrder(payment, fee) {
  if (payment.gateway?.orderId) return payment;
  const amountPaise = paiseOf(payment.amount);
  const attemptNo = (payment.gatewayAttempts?.length || 0) + 1;
  const receipt = attemptNo === 1 ? `SJF-${payment._id}` : `SJF-${payment._id}-${attemptNo}`;
  const reserved = await Payment.findOneAndUpdate(
    { _id: payment._id, gatewayAttempts: { $not: { $elemMatch: { status: { $in: BLOCKING } } } }, [`gatewayAttempts.${attemptNo - 1}`]: { $exists: false } },
    { $push: { gatewayAttempts: { attemptId: receipt, merchantOrderId: receipt, provider: 'razorpay', amountPaise, currency: 'INR', status: 'initializing', createdAt: new Date() } } },
    { returnDocument: 'after' });
  if (!reserved) {
    const fresh = await Payment.findById(payment._id).select('gatewayAttempts').lean();
    if ((fresh?.gatewayAttempts || []).some((a) => a.status === 'creation_unknown')) {
      throw httpError(409, 'We could not confirm whether your last payment attempt reached the bank. To avoid charging you twice, Bulkimart support must check it first.', { code: 'JOINING_FEE_PAYMENT_NEEDS_REVIEW' });
    }
    throw httpError(409, 'Your payment is already being started. Wait a moment; do not pay twice.', { code: 'JOINING_FEE_PAYMENT_IN_PROGRESS' });
  }
  try {
    const gw = await createRazorpayOrder({ merchantOrderId: receipt, amountPaise, notes: { sellerJoiningFeeId: String(fee._id), purpose: 'SELLER_JOINING_FEE' }, userId: payment.userId });
    if (gw.amountPaise !== amountPaise || gw.currency !== 'INR') throw new Error('Provider amount mismatch');
    return await Payment.findOneAndUpdate({ _id: payment._id, 'gatewayAttempts.attemptId': receipt }, { $set: { 'gatewayAttempts.$.gatewayOrderId': gw.orderId, 'gatewayAttempts.$.status': 'issued',
      gateway: { provider: 'razorpay', orderId: gw.orderId, merchantOrderId: receipt, initiatedAt: new Date() } } }, { returnDocument: 'after' });
  } catch (error) {
    if (providerRefused(error)) {
      await Payment.updateOne({ _id: payment._id, 'gatewayAttempts.attemptId': receipt }, { $set: { 'gatewayAttempts.$.status': 'failed', 'gatewayAttempts.$.resolvedAt': new Date() } });
      throw httpError(503, 'The payment could not be started. Nothing was charged. Please try again in a few minutes.', { code: 'JOINING_FEE_PAYMENT_START_FAILED' });
    }
    await Payment.updateOne({ _id: payment._id, 'gatewayAttempts.attemptId': receipt }, { $set: { 'gatewayAttempts.$.status': 'creation_unknown' } });
    throw httpError(503, 'The payment could not be started and needs a check by Bulkimart. No new charge will be created; contact support if money left your account.', { code: 'JOINING_FEE_PAYMENT_NEEDS_REVIEW' });
  }
}

/**
 * Online payment of what is still owed: the whole pay-now price, or the balance of a from-earnings fee. A repeated
 * tap returns the same open checkout; if the amount owed changed meanwhile (an instalment was taken) a new one is made.
 */
export async function startSellerJoiningFeeCheckout({ seller, userId }) {
  if (getPaymentGateway() !== 'razorpay') throw httpError(409, 'Online payment is not available right now. Choose "Pay from earnings" or try later.');
  const fee = await SellerJoiningFee.findOne({ sellerId: seller._id });
  if (!fee || !OPEN.includes(fee.status)) throw httpError(409, fee?.status === 'paid' ? 'Your joining fee is already paid.' : 'Choose how to pay the joining fee first.');
  const amountPaise = remainingPaise(fee);
  if (amountPaise < 100) throw httpError(409, 'Nothing is left to pay.');

  if (fee.openPaymentId) {
    const open = await Payment.findById(fee.openPaymentId);
    if (open && open.status === 'pending' && !open.checkoutAbandonedAt && paiseOf(open.amount) === amountPaise) {
      return { fee: sellerJoiningFeeView(fee), checkout: await checkoutFor(await ensureGatewayOrder(open, fee), fee) };
    }
    if (open) await abandonPayment(open._id);
  }
  const payment = await Payment.create({ userId, sellerJoiningFeeId: fee._id, amount: rupees(amountPaise), method: 'online', status: 'pending' });
  const claimed = await SellerJoiningFee.findOneAndUpdate(
    { _id: fee._id, status: { $in: OPEN }, ...(fee.openPaymentId ? { openPaymentId: fee.openPaymentId } : { openPaymentId: { $exists: false } }) },
    { $set: { openPaymentId: payment._id }, $push: { paymentIds: payment._id, history: hist('checkout_started', 'seller', userId, { amountPaise }) } },
    { returnDocument: 'after' });
  if (!claimed) {
    // Another tap won the race: drop this one and continue with theirs.
    await abandonPayment(payment._id);
    return startSellerJoiningFeeCheckout({ seller, userId });
  }
  return { fee: sellerJoiningFeeView(claimed), checkout: await checkoutFor(await ensureGatewayOrder(payment, claimed), claimed) };
}

/**
 * Settle a verified Razorpay signal for a fee payment (seller verify endpoint and the shared webhook, through settle()
 * in controllers/payment.controller.js). Exactly-once per capture. A capture that arrives for an abandoned checkout,
 * a fee no longer owed, or more than is owed (an instalment was taken meanwhile) is refunded in full or in part.
 */
export async function settleSellerJoiningFeePayment({ payment, state, gatewayOrderId, gatewayPaymentId, amountPaise, currency }) {
  if (state === 'PENDING') return { changed: false, status: payment.status };
  const result = await financialTransaction(async (session) => {
    const fresh = await Payment.findById(payment._id).session(session);
    const attempt = razorpayAttempt(fresh, gatewayOrderId);
    if (!gatewayPaymentId || amountPaise !== attempt.amountPaise || amountPaise !== paiseOf(fresh.amount) || currency !== 'INR') throw httpError(400, 'Joining fee payment mismatch');
    if (fresh.captures?.some((row) => row.gatewayPaymentId === gatewayPaymentId)) return { changed: false, status: fresh.status };
    const fee = await SellerJoiningFee.findById(fresh.sellerJoiningFeeId).session(session);
    if (!fee) throw httpError(409, 'Joining fee for this payment was not found');

    if (state !== 'COMPLETED') {
      if (fresh.status === 'pending') { fresh.status = 'failed'; await fresh.save({ session }); }
      fee.history.push(hist('payment_failed', 'system', null, { amountPaise, note: gatewayPaymentId }));
      await fee.save({ session });
      return { changed: true, status: fresh.status };
    }

    const recorded = fresh.gatewayAttempts?.find((row) => row.gatewayOrderId === gatewayOrderId);
    if (recorded) recorded.status = 'captured';
    const owed = remainingPaise(fee);
    const usable = !fresh.checkoutAbandonedAt && ['pending', 'failed'].includes(fresh.status) && OPEN.includes(fee.status)
      && String(fee.openPaymentId || '') === String(fresh._id) && owed > 0;
    const applied = usable ? Math.min(owed, amountPaise) : 0;
    const excess = amountPaise - applied;
    fresh.captures ||= [];
    fresh.captures.push({ gatewayOrderId, gatewayPaymentId, amountPaise, currency: 'INR', disposition: applied ? 'settled' : 'refund_required', receivedAt: new Date() });
    const refundKeys = [];
    if (excess > 0) {
      const key = `SELLER_JOINING_FEE_EXCESS:${gatewayPaymentId}`;
      addRefundObligation(fresh, { key, gatewayOrderId, gatewayPaymentId, amountPaise: excess,
        reason: applied ? 'Seller joining fee was partly paid from earnings meanwhile' : 'Seller joining fee payment for an abandoned checkout or a fee no longer owed' });
      refundKeys.push(key);
      fee.history.push(hist('refund_started', 'system', null, { amountPaise: excess, note: `Payment ${gatewayPaymentId}` }));
    }
    if (applied) {
      fresh.status = 'paid';
      fresh.paidAt = new Date();
      fresh.set('gateway.provider', 'razorpay');
      fresh.set('gateway.orderId', gatewayOrderId);
      fresh.set('gateway.paymentId', gatewayPaymentId);
      fee.paidOnlinePaise = (fee.paidOnlinePaise || 0) + applied;
      fee.openPaymentId = undefined;
      fee.history.push(hist('paid_online', 'system', null, { amountPaise: applied, note: gatewayPaymentId }));
      if (remainingPaise(fee) === 0) { fee.status = 'paid'; fee.paidAt = new Date(); }
      await postLedgerEntry({ idempotencyKey: `SELLER_JOINING_FEE:PAYMENT:${gatewayPaymentId}`, paymentId: fresh._id, account: 'seller_joining_fee_collections',
        type: 'seller_joining_fee', direction: 'credit', bucket: 'held', amount: rupees(applied), reference: gatewayPaymentId,
        description: 'Seller joining fee paid online', metadata: { sellerJoiningFeeId: String(fee._id), sellerRef: String(fee.sellerId) } }, { session });
    }
    await fee.save({ session });
    await fresh.save({ session });
    return { changed: true, status: applied ? 'paid' : fresh.status, refundKeys, paymentId: fresh._id, fee: fee.toObject(), cleared: applied > 0 && fee.status === 'paid' };
  });
  for (const key of result.refundKeys || []) sendRefund(result.paymentId, key);
  if (result.cleared) notifyFeePaid(result.fee).catch(() => {});
  return { changed: result.changed, status: result.status, fee: result.fee ? sellerJoiningFeeView(result.fee) : undefined };
}

/** Best effort: send a recorded refund now. If it cannot be sent it stays on the payment recovery screen. */
function sendRefund(paymentId, key) {
  import('./paymentRecovery.service.js')
    .then(({ processRefundObligation }) => processRefundObligation({ paymentId: String(paymentId), key, actor: 'system:seller-joining-fee' }))
    .catch((error) => console.warn(`[SELLER_JOINING_FEE] refund ${key} not sent automatically: ${error?.message || error}`));
}

/* ------------------------------------------------------------------ deductions from earnings ------------------ */

/**
 * Called inside the transaction that releases a seller's order earning after the return window (releaseOrderFinance).
 * Takes deductionPercent of it for a "pay from earnings" fee, never more than is still owed nor more than the seller's
 * available balance. Idempotent per released earning (sourceKey).
 */
export async function takeSellerJoiningFeeInstalment({ sellerId, earningPaise, sourceKey, orderId, description, session }) {
  if (!sellerId || !Number.isSafeInteger(earningPaise) || earningPaise <= 0) return { takenPaise: 0 };
  const charged = SellerLedgerEntry.exists({ idempotencyKey: `SELLER_JOINING_FEE:INSTALMENT:${sourceKey}` });
  if (session) charged.session(session);
  if (await charged) return { takenPaise: 0 }; // this earning was already charged
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const query = SellerJoiningFee.findOne({ sellerId, status: 'due' });
    if (session) query.session(session);
    const fee = await query;
    if (!fee) return { takenPaise: 0 };
    const balances = await sellerBalances(new mongoose.Types.ObjectId(String(sellerId)), { session });
    const available = Math.max(0, Math.round(balances.eligible * 100));
    const take = Math.min(remainingPaise(fee), available, Math.floor((earningPaise * (fee.deductionPercent || 0)) / 100));
    if (take <= 0) return { takenPaise: 0 };
    const left = remainingPaise(fee) - take;
    const updated = await SellerJoiningFee.updateOne(
      { _id: fee._id, status: 'due', paidOnlinePaise: fee.paidOnlinePaise, paidFromEarningsPaise: fee.paidFromEarningsPaise },
      { $inc: { paidFromEarningsPaise: take }, ...(left === 0 ? { $set: { status: 'paid', paidAt: new Date() } } : {}),
        $push: { history: hist('instalment', 'system', null, { amountPaise: take, note: description }) } },
      { session });
    if (!updated.matchedCount) continue; // changed meanwhile (another earning or a payment): read again
    // No orderId on these entries (like FBB settlements), so per-order reconciliation never sees them; the order is in metadata.
    const metadata = { sellerJoiningFeeId: String(fee._id), sourceKey, ...(orderId ? { orderRef: String(orderId) } : {}) };
    await postLedgerEntry({ idempotencyKey: `SELLER_JOINING_FEE:INSTALMENT:${sourceKey}`, sellerId: fee.sellerId, account: 'seller_payable',
      type: 'seller_joining_fee_instalment', direction: 'debit', bucket: 'eligible', amount: rupees(take), reference: sourceKey,
      description: `Joining fee from ${description || 'an order'} (${left ? `${inr(left)} left` : 'fully paid'})`, metadata }, { session });
    await postLedgerEntry({ idempotencyKey: `SELLER_JOINING_FEE:EARNING:${sourceKey}`, account: 'seller_joining_fee_collections', type: 'seller_joining_fee',
      direction: 'credit', bucket: 'held', amount: rupees(take), reference: sourceKey, description: 'Seller joining fee instalment from earnings',
      metadata: { ...metadata, sellerRef: String(fee.sellerId) } }, { session });
    if (left === 0) setTimeout(() => {
      SellerJoiningFee.findById(fee._id).lean().then((f) => f?.status === 'paid' && notifyFeePaid(f)).catch(() => {});
    }, 3000).unref?.();
    return { takenPaise: take, leftPaise: left };
  }
  throw httpError(409, 'Joining fee changed meanwhile; try again');
}

async function notifyFeePaid(fee) {
  const { notifySeller } = await import('./notification.service.js');
  await notifySeller(String(fee.sellerId), {
    event: 'SYSTEM', title: 'Joining fee fully paid',
    message: `Your ${inr(fee.totalPaise)} joining fee is fully paid. Nothing more will be taken from your earnings.`,
    metadata: { sellerJoiningFeeId: String(fee._id) }, route: '/seller/earnings',
  });
}

/* ------------------------------------------------------------------ application lifecycle ------------------- */

/** Submit is refused until the seller has paid or chosen "pay from earnings" (only while the fee is switched on). */
export async function assertSellerJoiningFeeReady(seller) {
  const terms = await sellerJoiningFeeTerms();
  if (!terms.enabled) return;
  const fee = await SellerJoiningFee.findOne({ sellerId: seller._id }).select('status').lean();
  if (fee && ['paid', 'due', 'waived'].includes(fee.status)) return;
  throw httpError(400, fee?.status === 'pending_payment'
    ? 'Pay the joining fee, or choose "Pay from earnings", before sending your application.'
    : 'Choose how to pay the joining fee before sending your application. If you do not see this step, update the app.', { code: 'JOINING_FEE_REQUIRED' });
}

/**
 * Admin rejected an application (the seller was not yet approved). Nothing paid: the seller simply chooses again on
 * resubmission. Paid online: the money is refunded to the original payment method (automatic; on failure it waits on
 * the payment recovery screen). A seller who was already approved keeps their fee as it is: nothing is reset.
 */
export async function onSellerApplicationRejected({ sellerId, previousStatus, adminId, reason }) {
  if (![VENDOR_STATUS.INCOMPLETE, VENDOR_STATUS.PENDING, VENDOR_STATUS.UNDER_REVIEW, VENDOR_STATUS.REJECTED].includes(previousStatus)) return null;
  const fee = await SellerJoiningFee.findOne({ sellerId });
  if (!fee || ['reset', 'refunded', 'waived'].includes(fee.status)) return null;
  if (fee.paidFromEarningsPaise > 0) return null; // only an approved seller has earnings; leave it to admin
  if (fee.openPaymentId) await abandonPayment(fee.openPaymentId);
  if (!fee.paidOnlinePaise) {
    await SellerJoiningFee.updateOne({ _id: fee._id, status: fee.status, paidOnlinePaise: 0 }, { $set: { status: 'reset' }, $unset: { openPaymentId: 1 },
      $push: { history: hist('application_rejected', 'admin', adminId, { note: String(reason || '').slice(0, 300) }) } });
    return { refundedPaise: 0 };
  }
  const refunds = await financialTransaction(async (session) => {
    const f = await SellerJoiningFee.findById(fee._id).session(session);
    if (!f.paidOnlinePaise || ['refunded', 'reset', 'waived'].includes(f.status)) return [];
    const payments = await Payment.find({ _id: { $in: f.paymentIds }, sellerJoiningFeeId: f._id, status: 'paid' }).session(session);
    const keys = [];
    let total = 0;
    for (const p of payments) {
      for (const capture of (p.captures || []).filter((c) => c.disposition === 'settled')) {
        const excess = (p.refundObligations || []).filter((r) => r.gatewayPaymentId === capture.gatewayPaymentId).reduce((n, r) => n + r.amountPaise, 0);
        const amountPaise = capture.amountPaise - excess;
        if (amountPaise <= 0) continue;
        const key = `SELLER_JOINING_FEE_REJECTED:${capture.gatewayPaymentId}`;
        addRefundObligation(p, { key, gatewayOrderId: capture.gatewayOrderId, gatewayPaymentId: capture.gatewayPaymentId, amountPaise, reason: 'Seller application rejected: joining fee refund' });
        await p.save({ session });
        await postLedgerEntry({ idempotencyKey: `SELLER_JOINING_FEE:REFUND:${capture.gatewayPaymentId}`, paymentId: p._id, account: 'seller_joining_fee_collections',
          type: 'seller_joining_fee_refund', direction: 'debit', bucket: 'held', amount: rupees(amountPaise), reference: capture.gatewayPaymentId,
          description: 'Seller joining fee refunded (application rejected)', metadata: { sellerJoiningFeeId: String(f._id), sellerRef: String(f.sellerId) } }, { session });
        keys.push({ paymentId: p._id, key });
        total += amountPaise;
      }
    }
    f.status = 'refunded';
    f.refundedPaise = (f.refundedPaise || 0) + total;
    f.openPaymentId = undefined;
    f.history.push(hist('refund_started', 'admin', adminId, { amountPaise: total, note: `Application rejected: ${String(reason || '').slice(0, 250)}` }));
    await f.save({ session });
    return keys;
  });
  for (const { paymentId, key } of refunds) sendRefund(paymentId, key);
  return { refundCount: refunds.length };
}

/** Admin cancels what a seller still owes (goodwill, correction). Money already collected stays collected. */
export async function waiveSellerJoiningFee({ sellerId, adminId, reason }) {
  if (!mongoose.isValidObjectId(sellerId)) throw httpError(400, 'Invalid seller');
  const note = String(reason || '').trim();
  if (note.length < 5 || note.length > 300) throw httpError(400, 'Give a reason of 5–300 characters');
  const fee = await SellerJoiningFee.findOne({ sellerId });
  if (!fee || !OPEN.includes(fee.status)) throw httpError(409, 'This seller has no joining fee to waive.');
  if (fee.openPaymentId) await abandonPayment(fee.openPaymentId);
  const updated = await SellerJoiningFee.findOneAndUpdate(
    { _id: fee._id, status: fee.status, paidOnlinePaise: fee.paidOnlinePaise, paidFromEarningsPaise: fee.paidFromEarningsPaise },
    { $set: { status: 'waived', waivedReason: note }, $unset: { openPaymentId: 1 }, $push: { history: hist('waived', 'admin', adminId, { amountPaise: remainingPaise(fee), note }) } },
    { returnDocument: 'after' });
  if (!updated) throw httpError(409, 'The joining fee changed meanwhile. Reload and try again.');
  return sellerJoiningFeeView(updated);
}

/* ------------------------------------------------------------------ admin views ------------------------------- */

export async function sellerJoiningFeeForAdmin(sellerId) {
  const fee = await SellerJoiningFee.findOne({ sellerId }).lean();
  if (!fee) return null;
  const payments = await Payment.find({ _id: { $in: fee.paymentIds || [] } })
    .select('amount status paidAt createdAt gateway.paymentId refundObligations.key refundObligations.amountPaise refundObligations.status refundObligations.reason').lean();
  return {
    ...sellerJoiningFeeView(fee),
    payments: payments.map((p) => ({ _id: p._id, amount: p.amount, status: p.status, paidAt: p.paidAt, createdAt: p.createdAt, gatewayPaymentId: p.gateway?.paymentId,
      refunds: (p.refundObligations || []).map((r) => ({ amountPaise: r.amountPaise, status: r.status, reason: r.reason })) })),
  };
}

/** Admin list: sellers' joining fees by status (default: still owed), with totals. */
export async function listSellerJoiningFeesAdmin({ status = 'due', q, page = 1, limit = 20 } = {}) {
  page = Math.max(1, Number(page) || 1); limit = Math.min(100, Math.max(1, Number(limit) || 20));
  const statuses = status === 'all' ? undefined : status === 'open' ? OPEN : [String(status)];
  const filter = statuses ? { status: { $in: statuses } } : {};
  const text = String(q || '').trim().slice(0, 60);
  if (text) {
    const rx = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const [users, sellers] = await Promise.all([
      User.find({ $or: [{ name: rx }, { phone: rx }] }).select('_id').limit(200).lean(),
      Seller.find({ $or: [{ businessName: rx }, { 'storeDetails.name': rx }] }).select('_id').limit(200).lean(),
    ]);
    filter.$or = [{ userId: { $in: users.map((u) => u._id) } }, { sellerId: { $in: sellers.map((s) => s._id) } }];
  }
  const [rows, total, sums] = await Promise.all([
    SellerJoiningFee.find(filter).sort({ updatedAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    SellerJoiningFee.countDocuments(filter),
    SellerJoiningFee.aggregate([{ $group: { _id: '$status', sellers: { $sum: 1 }, total: { $sum: '$totalPaise' },
      online: { $sum: '$paidOnlinePaise' }, earnings: { $sum: '$paidFromEarningsPaise' }, refunded: { $sum: '$refundedPaise' } } }]),
  ]);
  const [users, sellers] = await Promise.all([
    User.find({ _id: { $in: rows.map((r) => r.userId) } }).select('name phone').lean(),
    Seller.find({ _id: { $in: rows.map((r) => r.sellerId) } }).select('status businessName storeDetails.name').lean(),
  ]);
  const userMap = new Map(users.map((u) => [String(u._id), u]));
  const sellerMap = new Map(sellers.map((s) => [String(s._id), s]));
  const by = Object.fromEntries(sums.map((s) => [s._id, s]));
  const owed = OPEN.reduce((n, s) => n + ((by[s]?.total || 0) - (by[s]?.online || 0) - (by[s]?.earnings || 0)), 0);
  const collected = sums.reduce((n, s) => n + (s._id === 'refunded' ? 0 : (s.online || 0) + (s.earnings || 0)), 0);
  const refunded = sums.reduce((n, s) => n + (s.refunded || 0), 0);
  return {
    totals: { owedPaise: Math.max(0, owed), collectedPaise: collected, refundedPaise: refunded, sellers: Object.fromEntries(sums.map((s) => [s._id, s.sellers])) },
    rows: rows.map((r) => {
      const seller = sellerMap.get(String(r.sellerId));
      return { ...sellerJoiningFeeView(r), history: undefined, sellerId: r.sellerId,
        storeName: seller?.storeDetails?.name || seller?.businessName || 'Seller', ownerName: userMap.get(String(r.userId))?.name,
        phone: userMap.get(String(r.userId))?.phone, applicationStatus: seller?.status };
    }),
    page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}
