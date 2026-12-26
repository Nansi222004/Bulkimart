import mongoose from 'mongoose';
import ReviewLogin from './ReviewLogin.js';
import { httpError } from '../utils/response.js';

/**
 * Store review accounts (the numbers in ReviewLogin) kept apart from real business (owner decision 2026-12-26):
 * they pay with the Razorpay test key, order only from the review store, are served only by the review rider, are
 * never booked on Shiprocket and never reach payouts, sales reports or GST. A real customer buying from the review
 * store is an ordinary order.
 *
 * `isReview` is stamped on an order, payment, parcel, return and delivery when it is created, and is what every
 * other check reads.
 */
const connected = () => mongoose.connection.readyState === 1;

export const reviewUserIds = async (session = null) => (connected()
  ? (await ReviewLogin.find({ isActive: true }).select('userId').session(session).lean()).map((row) => row.userId)
  : []);

export const isReviewUser = async (userId, session = null) => Boolean(userId && connected()
  && await ReviewLogin.exists({ userId, isActive: true }).session(session));

/** True when this rider must not carry this order, parcel or return: review work and real work never mix. */
export const reviewRiderMismatch = async (work, riderUserId, session = null) => Boolean(work?.isReview) !== await isReviewUser(riderUserId?._id || riderUserId, session);

/** A review customer may only order from the review store. Returns true for a review customer. */
export const assertReviewCheckout = async (userId, sellerIds, session = null) => {
  if (!await isReviewUser(userId, session)) return false;
  const stores = await mongoose.model('Seller').find({ userId: { $in: await reviewUserIds(session) } })
    .select('businessName storeDetails.name').session(session).lean();
  const allowed = new Set(stores.map((store) => String(store._id)));
  const wanted = (sellerIds || []).map((id) => String(id?._id || id || ''));
  if (!wanted.length || wanted.some((id) => !allowed.has(id))) {
    const names = stores.map((store) => store.storeDetails?.name || store.businessName).filter(Boolean).join(' or ');
    throw httpError(409, names ? `This account can order only from ${names}. Please choose items from that store.` : 'This account cannot place orders right now.', { code: 'ACCOUNT_STORE_LIMIT' });
  }
  return true;
};

const flagged = async (modelName, id, session) => {
  const Model = id && mongoose.isValidObjectId(id) ? mongoose.models[modelName] : null;
  return Boolean(Model && await Model.exists({ _id: id, isReview: true }).session(session));
};

/** Is this ledger entry about a review order or parcel, or about a payment made with the test key? */
export const isReviewLedgerEntry = async (payload, session = null) => connected() && (
  await flagged('Order', payload.orderId, session)
  || await flagged('Payment', payload.paymentId, session)
  || await flagged('ParcelDelivery', payload.parcelDeliveryId || payload.metadata?.parcelDeliveryId, session));

/** Stamps `isReview` on new documents whose owner (ownerField) is a review account. */
export const stampReviewOwner = (schema, ownerField) => {
  schema.pre('validate', async function stampReview() {
    if (this.isNew && !this.isReview && await isReviewUser(this[ownerField], this.$session())) this.isReview = true;
  });
};
