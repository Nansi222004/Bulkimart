import crypto from 'node:crypto';
import mongoose from 'mongoose';
import RiderDeposit from '../models/RiderDeposit.js';
import Payment from '../models/Payment.js';
import Order from '../models/Order.js';
import User from '../models/User.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import { postLedgerEntry } from './sellerLedger.service.js';
import { financialTransaction } from './financeSafety.service.js';
import { riderCodCashBalances, riderDepositCreditBalances } from './riderCashEligibility.service.js';
import { razorpayAttempt, addRefundObligation } from './paymentObligations.service.js';
import { createRazorpayOrder } from './razorpay.service.js';
import { razorpayKeyIdFor } from './razorpayAccount.service.js';
import { getPaymentGateway } from '../config/runtime.js';
import { getFinancePolicy } from './financePolicy.service.js';
import { RIDER_COD_CASH_LIMIT } from '../shared/deliveryCash.mjs';
import { codCashDuePaise } from '../utils/financeMoney.js';
import { httpError } from '../utils/response.js';

/**
 * Rider deposit to Bulkimart (owner decisions 2026-12-15). One place where a rider pays back what they hold for
 * Bulkimart: shop-order COD cash and the parcel wallet debt, by UPI online, in cash, or both.
 *
 *   - UPI online (Razorpay): counts as soon as the server has verified the capture with Razorpay (webhook or the
 *     app's verify call, both through settleRiderDepositPayment). No admin step. Failed/cancelled payments count nothing.
 *   - Cash: the rider adds a receipt photo and where/to whom it was given. It counts only after an admin confirms the
 *     amount received (who and when are recorded). A pending cash deposit never lowers the debt or unblocks the rider.
 *   - Razorpay charges are Bulkimart's: the rider's debt goes down by the full amount they paid.
 *
 * Money that counts goes into the rider's deposit credit (ledger account rider_deposit_credit). The credit lowers the
 * COD cash the rider is counted as holding at once (riderCodCashBalances), so a deposit that brings shop COD below the
 * ₹2,000 limit unblocks the rider immediately. The credit is then applied (applyRiderDepositCredit):
 *   1. shop-order COD first: whole orders, oldest first, each through the normal COD settlement record
 *      (orderFinance.settleCodFromRiderDeposit), so every rupee is traceable to an order and no order is left part-paid;
 *   2. then the parcel wallet debt (a rider_cash_payment credit on the rider's wallet).
 * Whatever does not cover a whole next order stays as credit and is used first next time. Each order can be settled
 * only once and each capture counted once, so the same money is never applied twice.
 */

const paiseOf = (rupees) => Math.round(Number(rupees) * 100);
const rupees = (paise) => paise / 100;
const inr = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const hist = (event, actorType, actorId, extra = {}) => ({ at: new Date(), event, actorType, actorId: actorId || undefined, ...extra });
const LIMIT_PAISE = RIDER_COD_CASH_LIMIT * 100;
const COUNTED = ['paid', 'confirmed'];

async function parcelDebtPaise(partnerId, session) {
  const { riderWalletPaise } = await import('./riderWallet.service.js');
  return Math.max(0, -(await riderWalletPaise(partnerId, { session })));
}

/** What the rider owes right now (pending cash deposits are not subtracted: they have not counted yet). */
export async function riderOwed(partnerId, { session = null } = {}) {
  const id = new mongoose.Types.ObjectId(String(partnerId));
  const [raw, credit, parcel] = await Promise.all([
    riderCodCashBalances([id], { session, raw: true }), riderDepositCreditBalances([id], { session }), parcelDebtPaise(id, session),
  ]);
  const shopRaw = raw.get(String(id)) || 0;
  const creditPaise = credit.get(String(id)) || 0;
  const shopCodPaise = Math.max(0, shopRaw - creditPaise);
  // Credit left over after shop COD is covered (only until it is applied) also stands against the parcel debt.
  const parcelDebt = Math.max(0, parcel - Math.max(0, creditPaise - shopRaw));
  return { shopCodPaise, parcelDebtPaise: parcelDebt, creditPaise, totalPaise: shopCodPaise + parcelDebt };
}

const depositView = (d) => d && ({
  _id: d._id, method: d.method, status: d.status, groupRef: d.groupRef, amountPaise: d.amountPaise, receivedPaise: d.receivedPaise || 0,
  cash: d.method === 'cash' ? { location: d.cash?.location, receiverName: d.cash?.receiverName, note: d.cash?.note, receiptPhotoUrl: d.cash?.receiptPhotoUrl } : undefined,
  gatewayPaymentId: d.gatewayPaymentId, rejectReason: d.rejectReason, reviewedAt: d.reviewedAt, createdAt: d.createdAt,
  allocations: (d.allocations || []).map((a) => ({ kind: a.kind, orderId: a.orderId, orderNo: a.orderNo, amountPaise: a.amountPaise, at: a.at })),
});

/** Duty screen / Deposit screen: what is owed, the limit, and recent deposits. */
export async function riderDepositSummary(partner) {
  const [owed, pendingCash, recent, policy, walletDebt] = await Promise.all([
    riderOwed(partner._id),
    RiderDeposit.findOne({ partnerId: partner._id, status: 'pending_confirmation' }).lean(),
    RiderDeposit.find({ partnerId: partner._id, status: { $nin: ['abandoned'] } }).sort({ createdAt: -1 }).limit(10).lean(),
    getFinancePolicy(), parcelDebtPaise(partner._id, null),
  ]);
  const parcelDebtLimitPaise = paiseOf(policy.riderParcelDebtLimit ?? 500);
  return {
    ...owed,
    codLimitPaise: LIMIT_PAISE,
    codBlocked: owed.shopCodPaise >= LIMIT_PAISE,
    // Same rule as the wallet (riderWalletView): the parcel debt itself, before any deposit credit is applied to it.
    parcelDebtLimitPaise, cashParcelsBlocked: walletDebt >= parcelDebtLimitPaise,
    // The least that brings shop COD under the limit (₹1 below it).
    unblockPaise: owed.shopCodPaise >= LIMIT_PAISE ? owed.shopCodPaise - LIMIT_PAISE + 100 : 0,
    pendingCashPaise: pendingCash?.amountPaise || 0,
    // Most that can be deposited now: what is owed, less cash already waiting for confirmation.
    maxDepositPaise: Math.max(0, owed.totalPaise - (pendingCash?.amountPaise || 0)),
    onlineAvailable: getPaymentGateway() === 'razorpay',
    pendingCash: depositView(pendingCash),
    deposits: recent.map(depositView),
  };
}

const checkAmount = async (partner, amountPaise) => {
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 100) throw httpError(400, 'Enter an amount of at least ₹1');
  const summary = await riderDepositSummary(partner);
  if (!summary.totalPaise) throw httpError(409, 'You do not owe Bulkimart anything right now.');
  if (amountPaise > summary.maxDepositPaise) {
    throw httpError(400, summary.pendingCashPaise
      ? `You can deposit up to ${inr(summary.maxDepositPaise)} now (${inr(summary.pendingCashPaise)} cash is waiting for confirmation).`
      : `You owe ${inr(summary.totalPaise)}. Enter that amount or less.`);
  }
  return summary;
};

/* ------------------------------------------------------------------ cash ------------------------------------ */

/** Cash handed over in person: needs a receipt photo and where/to whom it was given; waits for an admin. */
export async function createCashDeposit({ partner, userId, input = {}, receiptPhotoUrl, groupRef }) {
  const amountPaise = paiseOf(input.amount);
  const location = String(input.location || '').trim();
  const receiverName = String(input.receiverName || '').trim();
  const note = String(input.note || '').trim().slice(0, 300);
  if (location.length < 3 || location.length > 200) throw httpError(400, 'Enter where you deposited the cash (hub, office or address)');
  if (receiverName.length < 2 || receiverName.length > 100) throw httpError(400, 'Enter the name of the person who received the cash');
  if (!receiptPhotoUrl) throw httpError(400, 'Add a photo of the deposit receipt');
  const summary = await checkAmount(partner, amountPaise);
  try {
    const deposit = await RiderDeposit.create({
      partnerId: partner._id, userId, method: 'cash', status: 'pending_confirmation', amountPaise, groupRef: groupRef ? String(groupRef).slice(0, 60) : undefined,
      owedAtStart: { shopCodPaise: summary.shopCodPaise, parcelDebtPaise: summary.parcelDebtPaise, creditPaise: summary.creditPaise },
      cash: { location, receiverName, receiptPhotoUrl, note },
      history: [hist('cash_reported', 'rider', userId, { amountPaise, note: `${location} · ${receiverName}`.slice(0, 300) })],
    });
    notifyAdmins(deposit, partner).catch(() => {});
    return depositView(deposit);
  } catch (error) {
    if (error?.code === 11000) throw httpError(409, 'You already have a cash deposit waiting for confirmation.');
    throw error;
  }
}

async function notifyAdmins(deposit, partner) {
  const { notifyAllAdmins } = await import('./notification.service.js');
  const user = await User.findById(partner.userId).select('name').lean();
  await notifyAllAdmins({
    event: 'SYSTEM', title: 'Rider cash deposit to confirm',
    message: `${user?.name || 'A rider'} deposited ${inr(deposit.amountPaise)} cash at ${deposit.cash.location} (received by ${deposit.cash.receiverName}). Confirm when it is received.`,
    metadata: { riderDepositId: String(deposit._id) }, route: '/admin/rider-wallets',
  });
}

/** Admin confirms the cash actually received (up to what the rider reported). It counts from now. */
export async function confirmCashDeposit(depositId, adminId, input = {}) {
  if (!mongoose.isValidObjectId(depositId)) throw httpError(400, 'Invalid deposit');
  const deposit = await financialTransaction(async (session) => {
    const d = await RiderDeposit.findOne({ _id: depositId, method: 'cash', status: 'pending_confirmation' }).session(session);
    if (!d) throw httpError(409, 'This deposit is no longer waiting for confirmation.');
    if (String(d.userId) === String(adminId)) throw httpError(403, 'You cannot confirm your own deposit.');
    const received = input.amount === undefined || input.amount === null || input.amount === '' ? d.amountPaise : paiseOf(input.amount);
    if (!Number.isSafeInteger(received) || received < 100 || received > d.amountPaise) throw httpError(400, `Confirm an amount between ₹1 and ${inr(d.amountPaise)} (what the rider reported).`);
    d.status = 'confirmed'; d.receivedPaise = received; d.reviewedBy = adminId; d.reviewedAt = new Date();
    d.history.push(hist('cash_confirmed', 'admin', adminId, { amountPaise: received, note: String(input.note || '').trim().slice(0, 300) || undefined }));
    await d.save({ session });
    await postLedgerEntry({ idempotencyKey: `RIDER_DEPOSIT:${d._id}:RECEIVED`, partnerId: d.partnerId, account: 'rider_deposit_credit', type: 'rider_deposit',
      direction: 'credit', bucket: 'held', amount: rupees(received), reference: `CASH:${d._id}`, postedBy: adminId, postedByRole: 'admin',
      description: `Cash deposit received at ${d.cash.location} (confirmed)`, metadata: { riderDepositId: String(d._id), method: 'cash' } }, { session });
    return d;
  });
  await applyAfterCount(deposit);
  notifyRider(deposit).catch(() => {});
  return depositView(await RiderDeposit.findById(deposit._id).lean());
}

export async function rejectCashDeposit(depositId, adminId, input = {}) {
  if (!mongoose.isValidObjectId(depositId)) throw httpError(400, 'Invalid deposit');
  const reason = String(input.reason || '').trim();
  if (reason.length < 3 || reason.length > 300) throw httpError(400, 'Give the rider a reason (3–300 characters)');
  const d = await RiderDeposit.findOneAndUpdate({ _id: depositId, method: 'cash', status: 'pending_confirmation' },
    { $set: { status: 'rejected', rejectReason: reason, reviewedBy: adminId, reviewedAt: new Date() }, $push: { history: hist('cash_rejected', 'admin', adminId, { note: reason }) } },
    { returnDocument: 'after' });
  if (!d) throw httpError(409, 'This deposit is no longer waiting for confirmation.');
  notifyRider(d).catch(() => {});
  return depositView(d);
}

/* ------------------------------------------------------------------ UPI online ------------------------------ */

const VERIFY_PATH = '/api/delivery/deposits/verify';
const BLOCKING = ['initializing', 'issued', 'creation_unknown'];
const providerRefused = (error) => {
  const code = Number(error?.statusCode ?? error?.status ?? error?.error?.statusCode);
  return Number.isInteger(code) && code >= 400 && code < 500;
};

/** Starts a UPI deposit: a new deposit + Razorpay order for exactly this amount. Older unpaid ones are abandoned. */
export async function startOnlineDeposit({ partner, userId, amount, groupRef }) {
  if (getPaymentGateway() !== 'razorpay') throw httpError(409, 'Online payment is not available right now. Deposit cash or try later.');
  const amountPaise = paiseOf(amount);
  const summary = await checkAmount(partner, amountPaise);
  const stale = await RiderDeposit.find({ partnerId: partner._id, method: 'upi_online', status: 'pending_payment' }).select('_id paymentId').lean();
  for (const s of stale) {
    await RiderDeposit.updateOne({ _id: s._id, status: 'pending_payment' }, { $set: { status: 'abandoned' }, $push: { history: hist('abandoned', 'system', null, { note: 'A new deposit was started' }) } });
    if (s.paymentId) await Payment.updateOne({ _id: s.paymentId, status: { $in: ['pending', 'failed'] }, checkoutAbandonedAt: { $exists: false } }, { $set: { checkoutAbandonedAt: new Date() } });
  }
  const deposit = await RiderDeposit.create({
    partnerId: partner._id, userId, method: 'upi_online', status: 'pending_payment', amountPaise, groupRef: groupRef ? String(groupRef).slice(0, 60) : undefined,
    owedAtStart: { shopCodPaise: summary.shopCodPaise, parcelDebtPaise: summary.parcelDebtPaise, creditPaise: summary.creditPaise },
    history: [hist('checkout_started', 'rider', userId, { amountPaise })],
  });
  const payment = await Payment.create({ userId, riderDepositId: deposit._id, amount: rupees(amountPaise), method: 'online', status: 'pending' });
  await RiderDeposit.updateOne({ _id: deposit._id }, { $set: { paymentId: payment._id } });
  const receipt = `RDP-${payment._id}`;
  await Payment.updateOne({ _id: payment._id, gatewayAttempts: { $not: { $elemMatch: { status: { $in: BLOCKING } } } } },
    { $push: { gatewayAttempts: { attemptId: receipt, merchantOrderId: receipt, provider: 'razorpay', amountPaise, currency: 'INR', status: 'initializing', createdAt: new Date() } } });
  let gw;
  try {
    gw = await createRazorpayOrder({ merchantOrderId: receipt, amountPaise, notes: { riderDepositId: String(deposit._id), purpose: 'RIDER_DEPOSIT' }, userId });
    if (gw.amountPaise !== amountPaise || gw.currency !== 'INR') throw new Error('Provider amount mismatch');
  } catch (error) {
    const refused = providerRefused(error);
    await Payment.updateOne({ _id: payment._id, 'gatewayAttempts.attemptId': receipt }, { $set: { 'gatewayAttempts.$.status': refused ? 'failed' : 'creation_unknown', ...(refused ? { 'gatewayAttempts.$.resolvedAt': new Date() } : {}) } });
    await RiderDeposit.updateOne({ _id: deposit._id }, { $set: { status: 'failed' }, $push: { history: hist('checkout_failed', 'system', null) } });
    throw httpError(503, refused ? 'The payment could not be started. Nothing was charged. Please try again in a few minutes.'
      : 'The payment could not be started and needs a check by Bulkimart. Contact support if money left your account.', { code: 'DEPOSIT_PAYMENT_START_FAILED' });
  }
  const fresh = await Payment.findOneAndUpdate({ _id: payment._id, 'gatewayAttempts.attemptId': receipt }, { $set: { 'gatewayAttempts.$.gatewayOrderId': gw.orderId, 'gatewayAttempts.$.status': 'issued',
    gateway: { provider: 'razorpay', orderId: gw.orderId, merchantOrderId: receipt, initiatedAt: new Date() } } }, { returnDocument: 'after' });
  return {
    deposit: depositView(await RiderDeposit.findById(deposit._id).lean()),
    checkout: { keyId: await razorpayKeyIdFor(fresh.gateway.orderId), razorpayOrderId: fresh.gateway.orderId, amountPaise, currency: 'INR', orderId: String(payment._id),
      verificationPath: VERIFY_PATH, name: 'Bulkimart', description: 'Deposit to Bulkimart (COD cash)' },
  };
}

/**
 * A verified Razorpay signal for a deposit payment (rider verify endpoint and the shared webhook, through settle() in
 * controllers/payment.controller.js). Exactly once per capture. The captured amount counts up to what the rider owes at
 * that moment (an abandoned checkout that is still paid counts too: it is the rider's money for their debt); anything
 * more is refunded automatically. A failed payment counts nothing.
 */
export async function settleRiderDepositPayment({ payment, state, gatewayOrderId, gatewayPaymentId, amountPaise, currency }) {
  if (state === 'PENDING') return { changed: false, status: payment.status };
  const result = await financialTransaction(async (session) => {
    const fresh = await Payment.findById(payment._id).session(session);
    const attempt = razorpayAttempt(fresh, gatewayOrderId);
    if (!gatewayPaymentId || amountPaise !== attempt.amountPaise || amountPaise !== paiseOf(fresh.amount) || currency !== 'INR') throw httpError(400, 'Deposit payment mismatch');
    if (fresh.captures?.some((row) => row.gatewayPaymentId === gatewayPaymentId)) return { changed: false, status: fresh.status };
    const d = await RiderDeposit.findById(fresh.riderDepositId).session(session);
    if (!d) throw httpError(409, 'Deposit for this payment was not found');
    if (state !== 'COMPLETED') {
      if (fresh.status === 'pending') { fresh.status = 'failed'; await fresh.save({ session }); }
      if (d.status === 'pending_payment') d.status = 'failed';
      d.history.push(hist('payment_failed', 'system', null, { amountPaise, note: gatewayPaymentId }));
      await d.save({ session });
      return { changed: true, status: fresh.status };
    }
    const recorded = fresh.gatewayAttempts?.find((row) => row.gatewayOrderId === gatewayOrderId);
    if (recorded) recorded.status = 'captured';
    const owed = await riderOwed(d.partnerId, { session });
    const applied = COUNTED.includes(d.status) ? 0 : Math.min(amountPaise, owed.totalPaise);
    const excess = amountPaise - applied;
    fresh.captures ||= [];
    fresh.captures.push({ gatewayOrderId, gatewayPaymentId, amountPaise, currency: 'INR', disposition: applied ? 'settled' : 'refund_required', receivedAt: new Date() });
    const refundKeys = [];
    if (excess > 0) {
      const key = `RIDER_DEPOSIT_EXCESS:${gatewayPaymentId}`;
      addRefundObligation(fresh, { key, gatewayOrderId, gatewayPaymentId, amountPaise: excess, reason: 'Rider deposit was more than the rider owed when it was paid' });
      refundKeys.push(key);
      d.history.push(hist('refund_started', 'system', null, { amountPaise: excess, note: `Payment ${gatewayPaymentId}` }));
    }
    if (applied) {
      fresh.status = 'paid'; fresh.paidAt = new Date();
      fresh.set('gateway.provider', 'razorpay'); fresh.set('gateway.orderId', gatewayOrderId); fresh.set('gateway.paymentId', gatewayPaymentId);
      d.status = 'paid'; d.receivedPaise = applied; d.gatewayPaymentId = gatewayPaymentId;
      d.history.push(hist('paid_online', 'system', null, { amountPaise: applied, note: gatewayPaymentId }));
      await postLedgerEntry({ idempotencyKey: `RIDER_DEPOSIT:${d._id}:RECEIVED`, partnerId: d.partnerId, paymentId: fresh._id, account: 'rider_deposit_credit', type: 'rider_deposit',
        direction: 'credit', bucket: 'held', amount: rupees(applied), reference: gatewayPaymentId,
        description: 'UPI deposit received (Razorpay verified)', metadata: { riderDepositId: String(d._id), method: 'upi_online' } }, { session });
    }
    await d.save({ session });
    await fresh.save({ session });
    return { changed: true, status: applied ? 'paid' : fresh.status, refundKeys, paymentId: fresh._id, deposit: d.toObject(), counted: applied > 0 };
  });
  for (const key of result.refundKeys || []) sendRefund(result.paymentId, key);
  if (result.counted) {
    await applyAfterCount(result.deposit);
    notifyRider(result.deposit).catch(() => {});
  }
  return { changed: result.changed, status: result.status, deposit: result.deposit ? depositView(await RiderDeposit.findById(result.deposit._id).lean()) : undefined };
}

function sendRefund(paymentId, key) {
  import('./paymentRecovery.service.js')
    .then(({ processRefundObligation }) => processRefundObligation({ paymentId: String(paymentId), key, actor: 'system:rider-deposit' }))
    .catch((error) => console.warn(`[RIDER_DEPOSIT] refund ${key} not sent automatically: ${error?.message || error}`));
}

/* ------------------------------------------------------------------ applying the credit --------------------- */

/** After money counted: apply it. A failure here loses nothing (the credit stays and is applied next time). */
async function applyAfterCount(deposit) {
  try { await applyRiderDepositCredit({ partnerId: deposit.partnerId, depositId: deposit._id, actorId: deposit.reviewedBy }); }
  catch (error) { console.error(`[RIDER_DEPOSIT] applying deposit ${deposit._id} failed; the credit stays for the next run:`, error?.message || error); }
}

/**
 * Applies the rider's deposit credit: whole shop COD orders oldest first, then (once no settleable shop COD is left)
 * the parcel debt. The applications are recorded on `depositId` (the deposit that triggered the run). Idempotent: an
 * order is settled once, and each run spends only the credit that is there.
 */
export async function applyRiderDepositCredit({ partnerId, depositId, actorId = null }) {
  const { settleCodFromRiderDeposit, DEPOSIT_SETTLEABLE_COD } = await import('./orderFinance.service.js');
  const { postRiderWallet } = await import('./riderWallet.service.js');
  const partner = new mongoose.Types.ObjectId(String(partnerId));
  return financialTransaction(async (session) => {
    // Serialise runs for one rider (a second run waits / retries instead of spending the same credit).
    await DeliveryPartner.updateOne({ _id: partner }, { $inc: { __v: 1 } }, { session });
    let credit = (await riderDepositCreditBalances([partner], { session })).get(String(partner)) || 0;
    const allocations = [];
    if (credit <= 0) return allocations;
    const runId = crypto.randomUUID();
    const spend = async (paise, extra) => {
      await postLedgerEntry({ idempotencyKey: `RIDER_DEPOSIT:APPLY:${extra.key}`, partnerId: partner, account: 'rider_deposit_credit', type: 'rider_deposit_applied',
        direction: 'debit', bucket: 'held', amount: rupees(paise), reference: extra.reference, postedBy: actorId, postedByRole: actorId ? 'admin' : 'system',
        description: extra.description, metadata: { riderDepositId: String(depositId), runId, ...extra.metadata } }, { session });
      credit -= paise;
    };

    const orders = await Order.find({
      deliveryPartnerId: partner, paymentMethod: 'cod', isReview: { $ne: true }, status: 'delivered', 'financialSnapshot.version': 2, 'financialSnapshot.expectedPaise': { $gt: 0 },
      $or: [{ codFinance: { $exists: false } }, { 'codFinance.status': { $in: DEPOSIT_SETTLEABLE_COD } }],
    }).sort({ createdAt: 1 }).select('_id orderNo financialSnapshot.expectedPaise codFinance.collectedPaise').session(session).lean();
    let shopLeft = false;
    for (const order of orders) {
      const due = codCashDuePaise(order.financialSnapshot.expectedPaise);
      if ((order.codFinance?.collectedPaise || 0) > 0 && order.codFinance.collectedPaise !== due) continue; // needs the admin
      if (credit < due) { shopLeft = true; break; } // oldest first: keep the credit for this order
      const applied = await settleCodFromRiderDeposit({ orderId: order._id, partnerId: partner, depositId, actorId, session });
      if (!applied) continue;
      await spend(applied, { key: `ORDER:${order._id}`, reference: order.orderNo, description: `Deposit applied to COD order ${order.orderNo}`,
        metadata: { orderRef: String(order._id), orderNo: order.orderNo } });
      allocations.push({ kind: 'shop_cod', orderId: order._id, orderNo: order.orderNo, amountPaise: applied, at: new Date() });
    }
    if (!shopLeft && credit > 0) {
      const debt = await parcelDebtPaise(partner, session);
      const take = Math.min(credit, debt);
      if (take > 0) {
        await postRiderWallet({ partnerId: partner, key: `DEPOSIT:${runId}`, type: 'rider_cash_payment', direction: 'credit', paise: take,
          description: 'Paid to Bulkimart (deposit)', reference: `DEPOSIT:${depositId}`, metadata: { riderDepositId: String(depositId), runId }, session });
        await spend(take, { key: `PARCEL:${runId}`, reference: `DEPOSIT:${depositId}`, description: 'Deposit applied to the parcel wallet debt', metadata: { kind: 'parcel_debt' } });
        allocations.push({ kind: 'parcel_debt', amountPaise: take, at: new Date() });
      }
    }
    if (allocations.length && mongoose.isValidObjectId(depositId)) {
      await RiderDeposit.updateOne({ _id: depositId }, { $push: { allocations: { $each: allocations }, history: hist('applied', actorId ? 'admin' : 'system', actorId,
        { amountPaise: allocations.reduce((n, a) => n + a.amountPaise, 0), note: allocations.map((a) => (a.kind === 'shop_cod' ? a.orderNo : 'parcel debt')).join(', ').slice(0, 300) }) },
        $set: { allocatedAt: new Date() } }, { session });
    }
    return allocations;
  });
}

async function notifyRider(d) {
  const { notifyRider: send } = await import('./notification.service.js');
  const counted = COUNTED.includes(d.status);
  await send(String(d.partnerId), {
    event: counted ? 'COD_CASH_SETTLED' : 'PAYOUT_REJECTED',
    title: counted ? 'Deposit received' : 'Cash deposit not confirmed',
    message: counted ? `${inr(d.receivedPaise)} you deposited to Bulkimart is received and applied to what you owe.`
      : `Your cash deposit of ${inr(d.amountPaise)} was not confirmed: ${d.rejectReason}`,
    metadata: { riderDepositId: String(d._id) }, route: '/delivery/earnings',
  });
}

/* ------------------------------------------------------------------ admin ----------------------------------- */

/** Admin list: deposits by status (default: cash waiting for confirmation), newest first, with rider names. */
export async function listRiderDepositsAdmin({ status = 'pending_confirmation', method, q, page = 1, limit = 20 } = {}) {
  page = Math.max(1, Number(page) || 1); limit = Math.min(100, Math.max(1, Number(limit) || 20));
  const filter = { status: status === 'all' ? { $ne: 'abandoned' } : String(status) };
  if (method) filter.method = String(method);
  const text = String(q || '').trim().slice(0, 60);
  if (text) {
    const rx = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.userId = { $in: (await User.find({ $or: [{ name: rx }, { phone: rx }] }).select('_id').limit(200).lean()).map((u) => u._id) };
  }
  const [rows, total] = await Promise.all([
    RiderDeposit.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    RiderDeposit.countDocuments(filter),
  ]);
  const users = await User.find({ _id: { $in: rows.map((r) => r.userId) } }).select('name phone').lean();
  const map = new Map(users.map((u) => [String(u._id), u]));
  const owedNow = new Map(await Promise.all([...new Set(rows.map((r) => String(r.partnerId)))].map(async (id) => [id, await riderOwed(id)])));
  return {
    rows: rows.map((r) => ({ ...depositView(r), partnerId: r.partnerId, riderName: map.get(String(r.userId))?.name || 'Rider', riderPhone: map.get(String(r.userId))?.phone,
      owedAtStart: r.owedAtStart, owedNow: owedNow.get(String(r.partnerId)), reviewedBy: r.reviewedBy, history: (r.history || []).slice(-10).reverse() })),
    page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}
