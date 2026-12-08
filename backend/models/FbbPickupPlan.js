import mongoose from 'mongoose';

/**
 * An FBB Service Subscription plan that Bulkimart sells to sellers (Admin → FBB → FBB Service Plans).
 *
 * A seller must hold an active subscription to begin new FBB operations. Pickup allowance is one plan entitlement
 * used when asking Bulkimart to collect stock (models/FbbShipment.js, pickupMode `bulkimart_pickup`). The fee is
 * a separate service charge: it never touches FBB
 * storage / packaging / fulfilment charges or the seller's earnings (services/fbbSubscription.service.js).
 *
 * Packages are never deleted: a purchase keeps its own snapshot (SellerFbbSubscription.planSnapshot), and an
 * edit bumps `version`, so what a seller bought never changes afterwards. `includedPickups: null` = unlimited.
 */
const { Schema, model } = mongoose;

export const BILLING_CYCLES = ['monthly', 'quarterly', 'yearly', 'custom'];
/** Standard durations an admin can pick; any other whole number of days is a custom package. */
export const STANDARD_DURATION_DAYS = { monthly: 30, quarterly: 90, yearly: 365 };

const planSchema = new Schema({
  code: { type: String, required: true, unique: true, trim: true, uppercase: true, maxlength: 40 },
  name: { type: String, required: true, trim: true, maxlength: 80 },
  description: { type: String, trim: true, maxlength: 500 },
  billingCycle: { type: String, enum: BILLING_CYCLES, required: true },
  durationDays: { type: Number, required: true, min: 1, max: 1095, validate: [Number.isSafeInteger, 'Duration must be whole days'] },
  pricePaise: { type: Number, required: true, min: 100, validate: [Number.isSafeInteger, 'Price must be whole paise'] },
  // null = unlimited pickups during the subscription.
  includedPickups: { type: Number, default: null, min: 1, max: 10000, validate: [(v) => v === null || Number.isSafeInteger(v), 'Pickups must be a whole number'] },
  // null = no weight limit per pickup.
  maxWeightKgPerPickup: { type: Number, default: null, min: 0.1, max: 100000 },
  benefits: { type: [{ type: String, trim: true, maxlength: 160 }], validate: [(v) => v.length <= 12, 'At most 12 benefits'] },
  terms: { type: String, trim: true, maxlength: 2000 },
  isActive: { type: Boolean, default: true },
  sortOrder: { type: Number, default: 0 },
  // Bumped on every change, so a subscription snapshot says which version was bought.
  version: { type: Number, default: 1 },
  createdBy: { type: Schema.Types.ObjectId, ref: 'Admin', required: true },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
}, { timestamps: true });

planSchema.index({ isActive: 1, sortOrder: 1 });

for (const operation of ['deleteOne', 'deleteMany', 'findOneAndDelete']) {
  planSchema.pre(operation, function () { throw new Error('Pickup packages are never deleted; deactivate the package instead'); });
}

export default model('FbbPickupPlan', planSchema);
