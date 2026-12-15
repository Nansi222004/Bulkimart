import mongoose from "mongoose";

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * Rider assignment and cancellation rules, managed from the Admin Panel (Delivery → Assignment & cancellations).
 *
 * - Assignment: an order is offered to `batchSize` riders at a time, fewest orders today first, searching
 *   outward in `stepKm` rings up to `maxRadiusKm` from the store. Beyond that an admin assigns by hand.
 * - Rider cancellations: `riderFreeCancelsPerDay` a day (India time) are free; each one after that costs
 *   `riderCancelChargePaise`, taken from the rider's next earnings, while `riderChargesEnabled` is on.
 * - Seller cancellations after accepting: `sellerFreeCancels` within `sellerWindowDays` are warnings; each one
 *   after that costs `sellerPenaltyPaise`, but only while an admin has turned `sellerPenaltyEnabled` on.
 *
 * Same immutable versioning as GoToSetting: a save supersedes the active row, history is kept.
 */
const dispatchPolicySchema = new Schema(
  {
    maxRadiusKm: { type: Number, default: 30, min: 1, max: 100 },
    stepKm: { type: Number, default: 5, min: 1, max: 50 },
    batchSize: { type: Number, default: 3, min: 1, max: 10 },

    // Off until an admin switches it on (owner decision 2026-12-15): no surprise deductions after release.
    riderChargesEnabled: { type: Boolean, default: false },
    riderFreeCancelsPerDay: { type: Number, default: 3, min: 0, max: 50 },
    riderCancelChargePaise: { type: Number, default: 5000, min: 0, max: 1000000 },

    sellerPenaltyEnabled: { type: Boolean, default: false },
    sellerFreeCancels: { type: Number, default: 3, min: 0, max: 100 },
    sellerWindowDays: { type: Number, default: 30, min: 1, max: 365 },
    sellerPenaltyPaise: { type: Number, default: 10000, min: 0, max: 10000000 },

    isActive: { type: Boolean, default: true },
    updatedBy: { type: ObjectId, ref: "Admin" },
  },
  { timestamps: true }
);

dispatchPolicySchema.index({ isActive: 1, createdAt: -1 });

const DispatchPolicy = model("DispatchPolicy", dispatchPolicySchema);
export default DispatchPolicy;
