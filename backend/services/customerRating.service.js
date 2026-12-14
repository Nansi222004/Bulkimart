import Delivery from '../models/Delivery.js';
import '../models/DeliveryPartner.js'; // registered for populate
import Order from '../models/Order.js';
import Parcel from '../models/ParcelDelivery.js';
import User from '../models/User.js';
import { httpError } from '../utils/response.js';

/**
 * The rider rates the customer after a shop delivery or a parcel: 1–5 stars, optional quick reasons and a note.
 * Once per job, within RATE_WINDOW_MS of finishing it. The customer never sees ratings; admin does
 * (User.riderRatings, select:false). Many low ratings flag the customer for admin.
 */
export const RATE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const LOW_RATING = 2; // 1–2 stars count as low
export const FLAG_LOW_COUNT = 3; // flagged for admin at this many low ratings
export const CUSTOMER_RATING_TAGS = {
  not_ready: 'Order or parcel was not ready',
  kept_waiting: 'Kept me waiting',
  not_reachable: 'Did not answer calls',
  wrong_address: 'Wrong or unclear address',
  rude: 'Rude behaviour',
  asked_off_app: 'Asked to deal outside the app',
  polite: 'Polite and helpful',
  quick_handover: 'Quick handover',
};

const fail = (status, message) => { throw httpError(status, message); };

function cleanInput(input = {}) {
  const rating = Number(input.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) fail(400, 'Choose a rating from 1 to 5 stars');
  const tags = [...new Set(Array.isArray(input.tags) ? input.tags : [])].filter((t) => CUSTOMER_RATING_TAGS[t]).slice(0, 6);
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 300) : '';
  return { rating, tags, ...(note ? { note } : {}), ratedAt: new Date() };
}

/** Adds one rating to the customer's totals (one atomic update). */
async function addToCustomer(customerId, rating) {
  if (!customerId) return;
  const low = rating <= LOW_RATING ? 1 : 0;
  await User.updateOne({ _id: customerId }, [
    { $set: {
      riderRatings: {
        count: { $add: [{ $ifNull: ['$riderRatings.count', 0] }, 1] },
        total: { $add: [{ $ifNull: ['$riderRatings.total', 0] }, rating] },
        low: { $add: [{ $ifNull: ['$riderRatings.low', 0] }, low] },
        lastAt: '$$NOW',
      },
    } },
    { $set: { 'riderRatings.average': { $round: [{ $divide: ['$riderRatings.total', '$riderRatings.count'] }, 2] } } },
  ], { updatePipeline: true });
}

/** When a finished job can still be rated by this rider: { until } or null. */
export function customerRatingWindow(finishedAt, alreadyRated) {
  if (alreadyRated || !finishedAt) return null;
  const until = new Date(new Date(finishedAt).getTime() + RATE_WINDOW_MS);
  return until > new Date() ? { until } : null;
}

/** When a parcel job finished for its rider: delivered, or cancelled because the sender did not come. */
export function parcelFinishedAt(b) {
  if (b.status === 'delivered') return b.proof?.delivery?.verifiedAt || b.updatedAt;
  if (b.status === 'cancelled') return [...(b.history || [])].reverse().find((e) => e.action === 'customer_not_available')?.at || null;
  return null;
}

/** POST /api/delivery/customer-ratings { kind: 'order'|'parcel', id, rating, tags?, note? } */
export async function rateCustomer(partnerId, input = {}) {
  const value = cleanInput(input);
  const id = String(input.id || '');
  if (!/^[a-f\d]{24}$/i.test(id)) fail(400, 'Invalid job');
  if (input.kind === 'parcel') {
    const b = await Parcel.findOne({ _id: id, partnerId }).select('customerId status proof.delivery.verifiedAt history updatedAt riderRatingOfCustomer').lean();
    if (!b) fail(404, 'This parcel is not one of your jobs.');
    if (!customerRatingWindow(parcelFinishedAt(b), b.riderRatingOfCustomer?.rating)) fail(409, b.riderRatingOfCustomer?.rating ? 'You have already rated this customer.' : 'This parcel can no longer be rated (within 24 hours of finishing only).');
    const saved = await Parcel.updateOne({ _id: id, partnerId, 'riderRatingOfCustomer.rating': { $exists: false } }, { $set: { riderRatingOfCustomer: value } });
    if (!saved.modifiedCount) fail(409, 'You have already rated this customer.');
    await addToCustomer(b.customerId, value.rating);
    return value;
  }
  if (input.kind !== 'order') fail(400, 'Invalid job');
  // `id` is the Delivery record (history rows and the completion reply give it).
  const d = await Delivery.findOne({ _id: id, partnerId, status: 'delivered' }).select('+riderRatingOfCustomer orderId direction endTime updatedAt').lean();
  if (!d) fail(404, 'This delivery is not one of your completed jobs.');
  if (d.direction === 'return_pickup') fail(409, 'Return pickups are not rated.');
  if (!customerRatingWindow(d.endTime || d.updatedAt, d.riderRatingOfCustomer?.rating)) fail(409, d.riderRatingOfCustomer?.rating ? 'You have already rated this customer.' : 'This delivery can no longer be rated (within 24 hours of delivery only).');
  const saved = await Delivery.updateOne({ _id: id, partnerId, 'riderRatingOfCustomer.rating': { $exists: false } }, { $set: { riderRatingOfCustomer: value } });
  if (!saved.modifiedCount) fail(409, 'You have already rated this customer.');
  const order = await Order.findById(d.orderId).select('userId').lean();
  await addToCustomer(order?.userId, value.rating);
  return value;
}

// The rider's name lives on their User record.
const RIDER_NAME = { path: 'partnerId', select: 'userId', populate: { path: 'userId', select: 'name' } };

/** For admin: a customer's rider ratings with the latest ratings and reasons. */
export async function customerRiderRatings(userId, limit = 10) {
  const user = await User.findById(userId).select('+riderRatings').lean();
  const orderIds = (await Order.find({ userId }).select('_id').sort({ createdAt: -1 }).limit(200).lean()).map((o) => o._id);
  const [deliveries, parcels] = await Promise.all([
    Delivery.find({ orderId: { $in: orderIds }, 'riderRatingOfCustomer.rating': { $exists: true } }).select('+riderRatingOfCustomer orderId partnerId').populate('orderId', 'orderNo').populate(RIDER_NAME).sort({ 'riderRatingOfCustomer.ratedAt': -1 }).limit(limit).lean(),
    Parcel.find({ customerId: userId, 'riderRatingOfCustomer.rating': { $exists: true } }).select('reference riderRatingOfCustomer partnerId').populate(RIDER_NAME).sort({ 'riderRatingOfCustomer.ratedAt': -1 }).limit(limit).lean(),
  ]);
  const recent = [
    ...deliveries.map((d) => ({ kind: 'order', job: d.orderId?.orderNo || 'Order', rider: d.partnerId?.userId?.name || 'Rider', ...d.riderRatingOfCustomer })),
    ...parcels.map((b) => ({ kind: 'parcel', job: `Parcel #${String(b.reference || b._id).slice(-6).toUpperCase()}`, rider: b.partnerId?.userId?.name || 'Rider', ...b.riderRatingOfCustomer })),
  ].sort((a, b) => new Date(b.ratedAt) - new Date(a.ratedAt)).slice(0, limit)
    .map((r) => ({ ...r, tagLabels: (r.tags || []).map((t) => CUSTOMER_RATING_TAGS[t] || t) }));
  return { summary: riderRatingSummary(user?.riderRatings), recent };
}

/** Short form for lists: { count, average, low, flagged } or null. */
export function riderRatingSummary(r) {
  if (!r?.count) return null;
  return { count: r.count, average: r.average ?? Math.round((r.total / r.count) * 100) / 100, low: r.low || 0, flagged: (r.low || 0) >= FLAG_LOW_COUNT, lastAt: r.lastAt };
}
