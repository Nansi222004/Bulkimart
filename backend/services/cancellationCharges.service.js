// Rider and seller cancellation limits and charges (owner decisions of 2026-12-15; amounts and switches in
// DispatchPolicy, editable by admin).
//
// Rider: a reason is required. The first `riderFreeCancelsPerDay` cancellations of an India-time day are free;
// each one after that costs `riderCancelChargePaise`, taken from the rider's next trip earnings (never from COD
// cash owed, never mixed with the joining fee). Accident / vehicle breakdown / emergency go to admin review and are
// not counted unless the admin decides they should be. An admin can reverse a charge; anything already taken is
// credited back.
// Seller: cancelling an order after accepting it is counted over `sellerWindowDays`. The first `sellerFreeCancels`
// are warnings; after that each one costs `sellerPenaltyPaise` from seller payable — but only while an admin has
// switched the penalty on. Admin is alerted on every one and can reverse a penalty.
import mongoose from 'mongoose';
import CancellationCharge from '../models/CancellationCharge.js';
import SellerLedgerEntry from '../models/SellerLedgerEntry.js';
import { getDispatchPolicy } from './dispatchPolicy.service.js';
import { postLedgerEntry } from './sellerLedger.service.js';
import { httpError } from '../utils/response.js';

export const RIDER_CANCEL_REASONS = Object.freeze([
  { code: 'vehicle_breakdown', label: 'My vehicle broke down', review: true },
  { code: 'accident', label: 'I had an accident', review: true },
  { code: 'emergency', label: 'Medical or family emergency', review: true },
  { code: 'store_closed', label: 'Store is closed or not handing over' },
  { code: 'order_not_ready', label: 'Order not ready — waiting too long at the store' },
  { code: 'too_far', label: 'Pickup or drop is too far' },
  { code: 'wrong_location', label: 'Wrong store or customer location' },
  { code: 'personal', label: 'Personal reason' },
  { code: 'other', label: 'Other (write the reason)' },
]);
const REASON = Object.fromEntries(RIDER_CANCEL_REASONS.map((r) => [r.code, r]));

const COUNTED_RIDER = ['free', 'charged'];
const COUNTED_SELLER = ['warning', 'charged', 'not_charged'];
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const inr = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** India-time calendar day, YYYY-MM-DD. */
export const istDay = (now = new Date()) => new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

/** The reason a rider gives for cancelling: a known code, plus text for "other". Throws 400 otherwise. */
export function validateRiderCancelReason(body = {}) {
  const reasonCode = String(body.reasonCode || '').trim();
  const text = String(body.reason || '').trim().slice(0, 300);
  if (!REASON[reasonCode]) throw httpError(400, 'Choose why you are cancelling this delivery.', { code: 'CANCEL_REASON_REQUIRED' });
  if (reasonCode === 'other' && text.length < 5) throw httpError(400, 'Write the reason for cancelling (at least 5 characters).', { code: 'CANCEL_REASON_REQUIRED' });
  return { reasonCode, reason: text || REASON[reasonCode].label, review: Boolean(REASON[reasonCode].review) };
}

/** What the rider app shows before a cancellation: today's count, whether the next one costs money, and the reasons. */
export async function riderCancelStanding(partnerId, now = new Date()) {
  const policy = await getDispatchPolicy();
  const day = istDay(now);
  const [counted, outstanding] = await Promise.all([
    CancellationCharge.countDocuments({ party: 'rider', partnerId, day, status: { $in: COUNTED_RIDER } }),
    CancellationCharge.aggregate([
      { $match: { party: 'rider', partnerId: new mongoose.Types.ObjectId(String(partnerId)), status: 'charged' } },
      { $group: { _id: null, due: { $sum: { $subtract: ['$amountPaise', '$collectedPaise'] } } } },
    ]),
  ]);
  const nextCharged = policy.riderChargesEnabled && policy.riderCancelChargePaise > 0 && counted >= policy.riderFreeCancelsPerDay;
  return {
    day, cancelledToday: counted, freePerDay: policy.riderFreeCancelsPerDay,
    freeLeftToday: Math.max(0, policy.riderFreeCancelsPerDay - counted),
    chargesEnabled: policy.riderChargesEnabled, chargePaise: policy.riderCancelChargePaise,
    nextCharged, nextChargePaise: nextCharged ? policy.riderCancelChargePaise : 0,
    outstandingPaise: outstanding[0]?.due || 0,
    reasons: RIDER_CANCEL_REASONS,
  };
}

/**
 * Records a rider's cancellation after it has happened and decides its cost. Idempotent per sourceKey. Never throws
 * for a duplicate; returns the record.
 */
export async function recordRiderCancellation({ partnerId, sourceKey, reasonCode, reason, review, deliveryId, orderId, parcelDeliveryId, reference, now = new Date() }) {
  const existing = await CancellationCharge.findOne({ sourceKey });
  if (existing) return existing;
  const policy = await getDispatchPolicy();
  const day = istDay(now);
  let status = 'pending_review', countNo, amountPaise = 0;
  if (!review) {
    countNo = await CancellationCharge.countDocuments({ party: 'rider', partnerId, day, status: { $in: COUNTED_RIDER } }) + 1;
    const charged = policy.riderChargesEnabled && policy.riderCancelChargePaise > 0 && countNo > policy.riderFreeCancelsPerDay;
    status = charged ? 'charged' : 'free';
    amountPaise = charged ? policy.riderCancelChargePaise : 0;
  }
  let record;
  try {
    record = await CancellationCharge.create({ party: 'rider', sourceKey, partnerId, deliveryId, orderId, parcelDeliveryId, reference,
      reasonCode, reason, day, countNo, status, amountPaise });
  } catch (error) {
    if (error?.code === 11000) return CancellationCharge.findOne({ sourceKey });
    throw error;
  }
  notifyRiderOfCancellation(record, policy).catch((e) => console.error('[CANCEL CHARGE] rider notice failed:', e.message));
  return record;
}

async function notifyRiderOfCancellation(record, policy) {
  const { notifyRider, NOTIFICATION_EVENT } = await import('./notification.service.js');
  const ref = record.reference ? ` ${record.reference}` : '';
  const message = record.status === 'charged'
    ? `Cancellation ${record.countNo} today${ref}: ${inr(record.amountPaise)} will be taken from your next earnings. ${policy.riderFreeCancelsPerDay} cancellations a day are free.`
    : record.status === 'pending_review'
      ? `Cancellation${ref} (${record.reason}) is with our team for review and is not counted for now.`
      : record.countNo > policy.riderFreeCancelsPerDay
        ? `Cancellation ${record.countNo} today${ref}. You are over the ${policy.riderFreeCancelsPerDay} free cancellations a day; no charge for now.`
        : `Cancellation ${record.countNo} of ${policy.riderFreeCancelsPerDay} free today${ref}.${record.countNo >= policy.riderFreeCancelsPerDay && policy.riderChargesEnabled ? ` The next one costs ${inr(policy.riderCancelChargePaise)}.` : ''}`;
  await notifyRider(String(record.partnerId), {
    event: NOTIFICATION_EVENT.CANCELLATION_CHARGE, title: record.status === 'charged' ? 'Cancellation charge' : 'Delivery cancelled',
    message, metadata: { cancellationChargeId: String(record._id) }, route: '/delivery/earnings',
  });
}

/**
 * Called inside the transaction that makes a trip earning available to the rider, after the joining fee share.
 * Takes what is still owed on the rider's charges (oldest first) from what is left of this earning. Idempotent
 * per earning (sourceKey) and charge.
 */
export async function takeRiderCancelCharges({ partnerId, earningPaise, sourceKey, description, session }) {
  if (!partnerId || !Number.isSafeInteger(earningPaise) || earningPaise <= 0) return { takenPaise: 0 };
  const query = CancellationCharge.find({ party: 'rider', partnerId, status: 'charged', $expr: { $lt: ['$collectedPaise', '$amountPaise'] } }).sort({ createdAt: 1 });
  if (session) query.session(session);
  const due = await query;
  let left = earningPaise, taken = 0;
  const { postRiderWallet } = await import('./riderWallet.service.js');
  for (const charge of due) {
    if (left <= 0) break;
    const key = `CANCEL_CHARGE:${charge._id}:${sourceKey}`;
    const done = SellerLedgerEntry.exists({ idempotencyKey: `RIDER_WALLET:${key}` });
    if (session) done.session(session);
    if (await done) continue; // this earning already paid towards this charge
    const take = Math.min(left, charge.amountPaise - charge.collectedPaise);
    if (take <= 0) continue;
    const moved = await CancellationCharge.updateOne({ _id: charge._id, status: 'charged', collectedPaise: charge.collectedPaise },
      { $inc: { collectedPaise: take }, $set: { ledgerPosted: true } }, { session });
    if (!moved.matchedCount) continue; // changed meanwhile (reversed, or another earning took it)
    await postRiderWallet({ partnerId, key, type: 'rider_cancel_charge', direction: 'debit', paise: take,
      description: `Cancellation charge${charge.reference ? ` (${charge.reference})` : ''} from ${description || 'a trip'}`,
      reference: sourceKey, metadata: { cancellationChargeId: String(charge._id) }, session });
    await postLedgerEntry({ idempotencyKey: `RIDER_CANCEL_CHARGE:${charge._id}:${sourceKey}`, account: 'rider_cancel_charge_collections',
      type: 'rider_cancel_charge', direction: 'credit', bucket: 'held', amount: take / 100, reference: sourceKey,
      description: 'Rider cancellation charge collected from earnings', metadata: { cancellationChargeId: String(charge._id), partnerId: String(partnerId) } }, { session });
    left -= take; taken += take;
  }
  return { takenPaise: taken };
}

/** What the seller app shows before cancelling an accepted order. */
export async function sellerCancelStanding(sellerId, now = new Date()) {
  const policy = await getDispatchPolicy();
  const since = new Date(now.getTime() - policy.sellerWindowDays * 86400000);
  const counted = await CancellationCharge.countDocuments({ party: 'seller', sellerId, createdAt: { $gte: since }, status: { $in: COUNTED_SELLER } });
  const nextOverLimit = counted >= policy.sellerFreeCancels;
  // The seller's own record over the window (newest first), excused ones included so they can see the decision.
  const history = await CancellationCharge.find({ party: 'seller', sellerId, createdAt: { $gte: since } }).sort({ createdAt: -1 }).limit(50)
    .select('reference orderId reason status countNo amountPaise createdAt review.action review.note review.at').lean();
  return {
    history,
    cancelledInWindow: counted, windowDays: policy.sellerWindowDays, freeCancels: policy.sellerFreeCancels,
    penaltyEnabled: policy.sellerPenaltyEnabled, penaltyPaise: policy.sellerPenaltyPaise,
    nextOverLimit, nextPenaltyPaise: nextOverLimit && policy.sellerPenaltyEnabled ? policy.sellerPenaltyPaise : 0,
  };
}

/**
 * A seller cancelled an order they had accepted (called after the cancellation committed). Counts it, charges the
 * penalty when it applies and is switched on, tells the seller, and alerts admin. Idempotent per order.
 */
export async function recordSellerCancellation({ order, seller, reason, now = new Date() }) {
  if (order.isReview) return null;
  const sourceKey = `SELLER:ORDER:${order._id}`;
  const existing = await CancellationCharge.findOne({ sourceKey });
  if (existing) return existing;
  const policy = await getDispatchPolicy();
  const since = new Date(now.getTime() - policy.sellerWindowDays * 86400000);
  const countNo = await CancellationCharge.countDocuments({ party: 'seller', sellerId: seller._id, createdAt: { $gte: since }, status: { $in: COUNTED_SELLER } }) + 1;
  const over = countNo > policy.sellerFreeCancels;
  const charged = over && policy.sellerPenaltyEnabled && policy.sellerPenaltyPaise > 0;
  const status = !over ? 'warning' : charged ? 'charged' : 'not_charged';
  const amountPaise = charged ? policy.sellerPenaltyPaise : 0;
  let record;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      [record] = await CancellationCharge.create([{ party: 'seller', sourceKey, sellerId: seller._id, orderId: order._id, reference: order.orderNo,
        reason, countNo, status, amountPaise, ledgerPosted: charged }], { session });
      if (charged) await postSellerPenalty(record, seller._id, order._id, session);
    });
  } catch (error) {
    if (error?.code === 11000) return CancellationCharge.findOne({ sourceKey });
    throw error;
  } finally {
    await session.endSession();
  }
  notifySellerOfCancellation(record, policy).catch((e) => console.error('[CANCEL CHARGE] seller notice failed:', e.message));
  const { notifySellerCancelToAdmins } = await import('./adminAlerts.service.js');
  notifySellerCancelToAdmins(order, seller, { reason, count: countNo, windowDays: policy.sellerWindowDays, penaltyPaise: amountPaise });
  return record;
}

async function postSellerPenalty(record, sellerId, orderId, session) {
  const amount = record.amountPaise / 100;
  await postLedgerEntry({ idempotencyKey: `SELLER_CANCEL_PENALTY:${record._id}`, sellerId, orderId, account: 'seller_payable',
    type: 'seller_cancel_penalty', direction: 'debit', bucket: 'eligible', amount,
    description: `Penalty for cancelling accepted order ${record.reference || ''}`.trim(), metadata: { cancellationChargeId: String(record._id) } }, { session });
  await postLedgerEntry({ idempotencyKey: `SELLER_CANCEL_PENALTY:${record._id}:COLLECTION`, orderId, account: 'seller_cancel_penalty_collections',
    type: 'seller_cancel_penalty', direction: 'credit', bucket: 'held', amount,
    description: 'Seller cancellation penalty', metadata: { cancellationChargeId: String(record._id), sellerId: String(sellerId) } }, { session });
}

async function notifySellerOfCancellation(record, policy) {
  const { notifySeller, NOTIFICATION_EVENT } = await import('./notification.service.js');
  const left = policy.sellerFreeCancels - record.countNo;
  const message = record.status === 'charged'
    ? `You cancelled accepted order ${record.reference}. This is cancellation ${record.countNo} in ${policy.sellerWindowDays} days, so ${inr(record.amountPaise)} was deducted from your payable earnings.`
    : record.status === 'not_charged'
      ? `You cancelled accepted order ${record.reference}. This is cancellation ${record.countNo} in ${policy.sellerWindowDays} days — more than ${policy.sellerFreeCancels}. Our team will contact you; penalties may apply.`
      : `You cancelled accepted order ${record.reference} (warning ${record.countNo} of ${policy.sellerFreeCancels} in ${policy.sellerWindowDays} days).${left <= 0 ? ' Further cancellations may be penalised.' : ''}`;
  await notifySeller(String(record.sellerId), {
    event: NOTIFICATION_EVENT.CANCELLATION_CHARGE, title: record.status === 'charged' ? 'Cancellation penalty' : 'Order cancellation recorded',
    message, metadata: { cancellationChargeId: String(record._id), orderId: String(record.orderId) }, route: '/seller/orders',
  });
}

async function refundSellerPenalty(record, session) {
  await postLedgerEntry({ idempotencyKey: `SELLER_CANCEL_PENALTY_REFUND:${record._id}`, sellerId: record.sellerId, orderId: record.orderId, account: 'seller_payable',
    type: 'seller_cancel_penalty_refund', direction: 'credit', bucket: 'eligible', amount: record.amountPaise / 100,
    description: `Cancellation penalty refunded (${record.reference || ''})`, metadata: { cancellationChargeId: String(record._id) } }, { session });
  await postLedgerEntry({ idempotencyKey: `SELLER_CANCEL_PENALTY_REFUND:${record._id}:COLLECTION`, orderId: record.orderId, account: 'seller_cancel_penalty_collections',
    type: 'seller_cancel_penalty_refund', direction: 'debit', bucket: 'held', amount: record.amountPaise / 100,
    description: 'Seller cancellation penalty refunded by admin', metadata: { cancellationChargeId: String(record._id), sellerId: String(record.sellerId) } }, { session });
}

/* ------------------------------------------------------------------ admin ------------------------------------ */

export async function listCancellationCharges({ party, status, page = 1, limit = 20 } = {}) {
  const filter = {};
  if (['rider', 'seller'].includes(party)) filter.party = party;
  if (status) filter.status = status;
  const size = Math.min(100, Math.max(1, Number(limit) || 20));
  const skip = (Math.max(1, Number(page) || 1) - 1) * size;
  const [rows, total, pendingReview] = await Promise.all([
    CancellationCharge.find(filter).sort({ createdAt: -1 }).skip(skip).limit(size)
      .populate({ path: 'partnerId', select: 'vehicleNo userId', populate: { path: 'userId', select: 'name phone' } })
      .populate('sellerId', 'businessName storeDetails.name storeDetails.phone')
      .populate('review.by', 'name email').lean(),
    CancellationCharge.countDocuments(filter),
    CancellationCharge.countDocuments({ status: 'pending_review' }),
  ]);
  return {
    rows: rows.map((r) => ({
      ...r,
      who: r.party === 'rider'
        ? { name: r.partnerId?.userId?.name || 'Rider', phone: r.partnerId?.userId?.phone || null, vehicleNo: r.partnerId?.vehicleNo || null, id: r.partnerId?._id }
        : { name: r.sellerId?.storeDetails?.name || r.sellerId?.businessName || 'Seller', phone: r.sellerId?.storeDetails?.phone || null, id: r.sellerId?._id },
      partnerId: r.partnerId?._id || r.partnerId, sellerId: r.sellerId?._id || r.sellerId,
    })),
    total, page: Math.max(1, Number(page) || 1), limit: size, pendingReview,
  };
}

/**
 * Admin decision: 'excuse' or 'count' a rider's accident / breakdown / emergency claim; 'reverse' any charge
 * (money already taken goes back). A note is required.
 */
export async function decideCancellationCharge(id, adminId, { action, note } = {}) {
  if (!mongoose.isValidObjectId(id)) throw httpError(400, 'A valid cancellation is required');
  const text = String(note || '').trim();
  if (text.length < 3) throw httpError(400, 'Add a short note for this decision');
  const record = await CancellationCharge.findById(id);
  if (!record) throw httpError(404, 'Cancellation not found');
  const review = { action, by: adminId, at: new Date(), note: text.slice(0, 500) };

  // A seller's cancellation (a genuine emergency) can be excused at any time: it stops counting towards the limit,
  // and a penalty already taken is credited back.
  if (action === 'excuse' && record.party === 'seller') {
    if (!['warning', 'not_charged', 'charged'].includes(record.status)) throw httpError(409, 'This cancellation cannot be excused');
    const session = await mongoose.startSession();
    let updated;
    try {
      await session.withTransaction(async () => {
        updated = await CancellationCharge.findOneAndUpdate({ _id: id, status: record.status }, { $set: { status: 'excused', review } }, { returnDocument: 'after', session });
        if (!updated) throw httpError(409, 'This cancellation changed; refresh');
        if (record.status === 'charged' && updated.ledgerPosted && updated.amountPaise > 0) await refundSellerPenalty(updated, session);
      });
    } finally { await session.endSession(); }
    import('./notification.service.js').then(({ notifySeller, NOTIFICATION_EVENT }) => notifySeller(String(updated.sellerId), {
      event: NOTIFICATION_EVENT.CANCELLATION_CHARGE, title: 'Cancellation excused',
      message: `Your cancellation of ${updated.reference || 'an order'} was excused and no longer counts.${record.status === 'charged' ? ` The ${inr(updated.amountPaise)} penalty was credited back.` : ''}`,
      metadata: { cancellationChargeId: String(updated._id) }, route: '/seller/orders',
    })).catch(() => {});
    return updated;
  }

  if (action === 'excuse' || action === 'count') {
    if (record.status !== 'pending_review') throw httpError(409, 'Only a cancellation waiting for review can be excused or counted');
    if (action === 'excuse') {
      const updated = await CancellationCharge.findOneAndUpdate({ _id: id, status: 'pending_review' }, { $set: { status: 'excused', review } }, { returnDocument: 'after' });
      if (!updated) throw httpError(409, 'This cancellation changed; refresh');
      return updated;
    }
    const policy = await getDispatchPolicy();
    const countNo = await CancellationCharge.countDocuments({ party: 'rider', partnerId: record.partnerId, day: record.day, status: { $in: COUNTED_RIDER } }) + 1;
    const charged = policy.riderChargesEnabled && policy.riderCancelChargePaise > 0 && countNo > policy.riderFreeCancelsPerDay;
    const updated = await CancellationCharge.findOneAndUpdate({ _id: id, status: 'pending_review' },
      { $set: { status: charged ? 'charged' : 'free', countNo, amountPaise: charged ? policy.riderCancelChargePaise : 0, review } }, { returnDocument: 'after' });
    if (!updated) throw httpError(409, 'This cancellation changed; refresh');
    notifyRiderOfCancellation(updated, policy).catch(() => {});
    return updated;
  }

  if (action !== 'reverse') throw httpError(400, 'Unknown decision');
  if (record.status !== 'charged') throw httpError(409, 'Only a charged cancellation can be reversed');
  const session = await mongoose.startSession();
  let updated;
  try {
    await session.withTransaction(async () => {
      updated = await CancellationCharge.findOneAndUpdate({ _id: id, status: 'charged' }, { $set: { status: 'reversed', review } }, { returnDocument: 'after', session });
      if (!updated) throw httpError(409, 'This cancellation changed; refresh');
      if (updated.party === 'rider' && updated.collectedPaise > 0) {
        const { postRiderWallet } = await import('./riderWallet.service.js');
        await postRiderWallet({ partnerId: updated.partnerId, key: `CANCEL_CHARGE_REFUND:${updated._id}`, type: 'rider_cancel_charge_refund', direction: 'credit',
          paise: updated.collectedPaise, description: `Cancellation charge refunded${updated.reference ? ` (${updated.reference})` : ''}`,
          reference: String(updated._id), metadata: { cancellationChargeId: String(updated._id) }, session });
        await postLedgerEntry({ idempotencyKey: `RIDER_CANCEL_CHARGE_REFUND:${updated._id}`, account: 'rider_cancel_charge_collections',
          type: 'rider_cancel_charge_refund', direction: 'debit', bucket: 'held', amount: updated.collectedPaise / 100,
          description: 'Rider cancellation charge refunded by admin', metadata: { cancellationChargeId: String(updated._id), partnerId: String(updated.partnerId) } }, { session });
      }
      if (updated.party === 'seller' && updated.ledgerPosted && updated.amountPaise > 0) await refundSellerPenalty(updated, session);
    });
  } finally {
    await session.endSession();
  }
  // Tell the person their charge was cancelled.
  import('./notification.service.js').then(({ notifyRider, notifySeller, NOTIFICATION_EVENT }) => {
    const msg = { event: NOTIFICATION_EVENT.CANCELLATION_CHARGE, title: 'Cancellation charge reversed',
      message: `The ${inr(updated.amountPaise)} charge for cancelling ${updated.reference || 'a delivery'} was reversed.${updated.collectedPaise ? ' The amount taken has been credited back.' : ''}`,
      metadata: { cancellationChargeId: String(updated._id) } };
    return updated.party === 'rider' ? notifyRider(String(updated.partnerId), { ...msg, route: '/delivery/earnings' })
      : notifySeller(String(updated.sellerId), { ...msg, route: '/seller/orders' });
  }).catch(() => {});
  return updated;
}

