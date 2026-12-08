import mongoose from 'mongoose';

/**
 * A seller's FBB service subscription: one purchase (or admin grant) of an FbbPickupPlan.
 *
 * Stored `status` is the money side; the time side is derived (services/fbbSubscription.service.js `stateOf`):
 *   pending_payment → paid          (verified Razorpay capture: signature + provider status, or the signed webhook)
 *   pending_payment → payment_failed (a later capture of the same Razorpay order can still activate it)
 *   pending_payment → abandoned      (the seller started a different package; a late capture becomes a refund obligation)
 *   paid            → cancelled      (by an admin; no automatic refund)
 * A paid subscription is `scheduled` before startsAt, `active` from startsAt until expiresAt, then `expired`.
 *
 * Dates: every period ends at 00:00 India time (expiresAt is exclusive), so "expires 30 Dec" means the end of
 * 30 Dec IST and a renewal bought earlier starts at 00:00 IST on 31 Dec. Renewals never overlap: each new
 * period starts when the seller's latest paid period ends (serialised per seller, see the service).
 *
 * pickupsUsed changes only by a conditional $inc when a pickup is requested (never past pickupsIncluded) and
 * a single $inc −1 when an eligible pickup is cancelled before collection.
 */
const { Schema, model } = mongoose;

export const SUBSCRIPTION_STATUSES = ['pending_payment', 'paid', 'payment_failed', 'abandoned', 'cancelled'];

const snapshotSchema = new Schema({
  planId: { type: Schema.Types.ObjectId, ref: 'FbbPickupPlan' },
  code: String,
  name: String,
  description: String,
  billingCycle: String,
  version: Number,
  durationDays: Number,
  pricePaise: Number,
  includedPickups: { type: Number, default: null },
  maxWeightKgPerPickup: { type: Number, default: null },
  benefits: [String],
  terms: String,
}, { _id: false });

const historySchema = new Schema({
  at: { type: Date, default: Date.now },
  action: { type: String, required: true },
  actorType: { type: String, enum: ['seller', 'admin', 'system'], required: true },
  actorId: Schema.Types.ObjectId,
  note: { type: String, maxlength: 300 },
}, { _id: false });

const subscriptionSchema = new Schema({
  subscriptionNo: { type: String, required: true, unique: true },
  sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true },
  planId: { type: Schema.Types.ObjectId, ref: 'FbbPickupPlan', required: true },
  planSnapshot: { type: snapshotSchema, required: true },
  status: { type: String, enum: SUBSCRIPTION_STATUSES, default: 'pending_payment' },
  source: { type: String, enum: ['purchase', 'admin_grant'], required: true },
  // A retry of the same checkout returns this subscription instead of creating a second one.
  idempotencyKey: { type: String, required: true },
  amountPaise: { type: Number, required: true, min: 0 },
  paymentId: { type: Schema.Types.ObjectId, ref: 'Payment' },
  // Copied from the snapshot when paid; null = unlimited.
  pickupsIncluded: { type: Number, default: null },
  pickupsUsed: { type: Number, default: 0, min: 0 },
  startsAt: Date,
  expiresAt: Date,
  activatedAt: Date,
  grantedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
  note: { type: String, trim: true, maxlength: 300 },
  cancelledAt: Date,
  cancelledBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
  cancelReason: { type: String, trim: true, maxlength: 300 },
  history: [historySchema],
}, { timestamps: true });

subscriptionSchema.index({ sellerId: 1, idempotencyKey: 1 }, { unique: true });
subscriptionSchema.index({ sellerId: 1, status: 1, expiresAt: -1 });
subscriptionSchema.index({ status: 1, createdAt: -1 });

for (const operation of ['deleteOne', 'deleteMany', 'findOneAndDelete', 'replaceOne', 'findOneAndReplace']) {
  subscriptionSchema.pre(operation, function () { throw new Error('Subscriptions are financial records and are never deleted or replaced'); });
}

export default model('SellerFbbSubscription', subscriptionSchema);
