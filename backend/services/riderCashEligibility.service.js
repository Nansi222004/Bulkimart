import Order from '../models/Order.js';
import SellerLedgerEntry from '../models/SellerLedgerEntry.js';
import { RIDER_COD_CASH_LIMIT } from '../shared/deliveryCash.mjs';

/**
 * COD cash each rider is holding that Bulkimart has not yet confirmed receiving.
 *
 * Counts what the rider recorded collecting, and also every COD order the rider
 * delivered without recording the cash at all — that cash is just as much in
 * their hands, so it is taken at the amount due (the order total rounded to the
 * rupee). Without the second part, skipping the cash record kept a rider's
 * payouts and COD cash limit open while they held the customer's money.
 */
/**
 * Deposit credit: money each rider has paid Bulkimart (UPI online, or cash an admin confirmed) that is not yet applied
 * to a whole COD order or the parcel debt (services/riderDeposit.service.js). Bulkimart already has it, so it lowers
 * the cash the rider is counted as holding. A pending cash deposit is never credit.
 */
export const riderDepositCreditBalances = async (partnerIds, { session = null } = {}) => {
  if (!partnerIds.length) return new Map();
  const paise = { $toLong: { $round: [{ $multiply: ['$amount', 100] }, 0] } };
  const query = SellerLedgerEntry.aggregate([
    { $match: { account: 'rider_deposit_credit', partnerId: { $in: partnerIds } } },
    { $group: { _id: '$partnerId', credit: { $sum: { $cond: [{ $eq: ['$direction', 'credit'] }, paise, { $multiply: [paise, -1] }] } } } },
  ]);
  if (session) query.session(session);
  return new Map((await query).map(row => [String(row._id), Math.max(0, Number(row.credit))]));
};

/** { raw: true } gives the cash per COD order only, before deposit credit (used to apply a deposit). */
export const riderCodCashBalances = async (partnerIds, { session = null, raw = false } = {}) => {
  if (!partnerIds.length) return new Map();
  // Half-up to the rupee, matching codCashDuePaise (MongoDB's $round would round halves to even).
  const duePaise = { $multiply: [{ $floor: { $add: [{ $divide: ['$financialSnapshot.expectedPaise', 100] }, 0.5] } }, 100] };
  const holdingPaise = { $cond: [{ $gt: [{ $ifNull: ['$codFinance.collectedPaise', 0] }, 0] }, '$codFinance.collectedPaise', duePaise] };
  const query = Order.aggregate([
    { $match: { deliveryPartnerId: { $in: partnerIds }, paymentMethod: 'cod', isReview: { $ne: true }, 'financialSnapshot.version': 2,
      $or: [{ 'codFinance.collectedPaise': { $gt: 0 } }, { status: 'delivered', 'financialSnapshot.expectedPaise': { $gt: 0 } }] } },
    { $group: { _id: '$deliveryPartnerId', outstanding: { $sum: { $max: [0, { $subtract: [
      holdingPaise, { $add: [{ $ifNull: ['$codFinance.verifiedPaise', 0] }, { $ifNull: ['$codFinance.writtenOffPaise', 0] }] },
    ] }] } } } },
  ]);
  if (session) query.session(session);
  const held = new Map((await query).map(row => [String(row._id), row.outstanding]));
  if (raw) return held;
  const credit = await riderDepositCreditBalances(partnerIds, { session });
  for (const [id, paise] of held) held.set(id, Math.max(0, paise - (credit.get(id) || 0)));
  return held;
};

export const riderCashAllowsOrder = async (partnerId, order, options) => {
  if (order.paymentMethod !== 'cod') return true;
  const balances = await riderCodCashBalances([partnerId], options);
  return (balances.get(String(partnerId)) || 0) < RIDER_COD_CASH_LIMIT * 100;
};
