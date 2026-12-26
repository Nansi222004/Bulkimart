import mongoose from 'mongoose';
import { stampReviewOwner } from './_reviewAccounts.js';
export const PARCEL_STATES = ['payment_pending', 'payment_failed', 'searching_for_driver', 'needs_admin_assignment', 'driver_assigned', 'driver_arriving', 'arrived_at_pickup', 'picked_up', 'in_transit', 'arrived_at_dropoff', 'delivered', 'cancellation_review', 'cancelled', 'delivery_failed'];
// Bookings paused until an admin decides: a rider asked for help or the customer asked to cancel.
export const PARCEL_REVIEW_STATES = ['delivery_failed', 'cancellation_review'];
const schema = new mongoose.Schema({
  reference: { type: String, required: true },
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  isReview: { type: Boolean }, // booked by a store review account (models/_reviewAccounts.js)
  quoteId: { type: mongoose.Schema.Types.ObjectId, ref: 'ParcelQuote', required: true },
  requestHash: { type: String, required: true },
  details: { type: mongoose.Schema.Types.Mixed, required: true },
  pricing: { type: mongoose.Schema.Types.Mixed, required: true },
  status: { type: String, enum: PARCEL_STATES, required: true },
  paymentMethod: { type: String, enum: ['online', 'pay_driver'], required: true },
  paymentStatus: { type: String, default: 'pending' },
  paymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Payment' },
  partnerId: { type: mongoose.Schema.Types.ObjectId, ref: 'DeliveryPartner' },
  // The sender's 1–5 star rating of the rider, once, after delivery (same rule as shop orders).
  // The rider's rating of the sender, once, within a day. Never in the customer's view (parcelDTO).
  riderRatingOfCustomer: { type: new mongoose.Schema({ rating: { type: Number, min: 1, max: 5 }, tags: [String], note: String, ratedAt: Date }, { _id: false }), default: undefined },
  customerRating: { type: new mongoose.Schema({ rating: { type: Number, min: 1, max: 5 }, ratedAt: Date }, { _id: false }), default: undefined },
  assignment: { type: mongoose.Schema.Types.Mixed, default: () => ({ attempts: [], reason: '' }) },
  proof: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
  cash: { type: mongoose.Schema.Types.Mixed, default: () => ({ status: 'outstanding', amountPaise: 0 }) },
  // A cash parcel's one-time Razorpay UPI QR shown by the rider (services/parcelUpiQr.service.js). Once paid,
  // the collection itself is recorded in `cash` (method 'upi_qr', settlement 'gateway').
  upiQr: { type: mongoose.Schema.Types.Mixed, default: undefined },
  finance: { type: mongoose.Schema.Types.Mixed, default: () => ({ held: true, refundedPaise: 0 }) },
  cancellation: mongoose.Schema.Types.Mixed,
  exception: mongoose.Schema.Types.Mixed,
  // services/parcelCharges.service.js — when and how surely the rider reached each stop ({ pickup, dropoff }),
  // waiting/cancellation/parking charges, rider photos (parking receipts, cancellation proof), and the checks
  // run after a cancellation for riders and customers who cancel to deal off the app.
  arrival: { type: mongoose.Schema.Types.Mixed, default: undefined },
  charges: { type: mongoose.Schema.Types.Mixed, default: undefined },
  evidence: { type: mongoose.Schema.Types.Mixed, default: undefined },
  fraudWatches: { type: mongoose.Schema.Types.Mixed, default: undefined },
  fraud: { type: mongoose.Schema.Types.Mixed, default: undefined },
  history: [{ _id: false, status: String, action: String, actorId: mongoose.Schema.Types.ObjectId, actorType: String, at: Date, reason: String }],
}, { timestamps: true, optimisticConcurrency: true, minimize: false, autoIndex: false, autoCreate: false });
stampReviewOwner(schema, 'customerId');
schema.index({ reference: 1 }, { unique: true });
schema.index({ customerId: 1, createdAt: -1 });
// Rider lookups: the 10 s offer poll ("assigned to me"), earnings (this week's deliveries, newest first, and
// lifetime totals), referral counts and per-booking actions. Equality on rider + status, then the delivered time
// for the week range and its sort. Replaces { partnerId, status }, which is this index's prefix.
// autoIndex is off for this model: create with  node scripts/prepareParcelIndexes.mjs --apply
schema.index({ partnerId: 1, status: 1, 'proof.delivery.verifiedAt': -1 });
schema.index({ status: 1, 'assignment.offer.expiresAt': 1 });
schema.index({ customerId: 1, 'charges.duePaise': 1 });
schema.index({ 'fraudWatches.status': 1 });
schema.index({ 'fraud.status': 1 });
export default mongoose.model('ParcelDelivery', schema);
