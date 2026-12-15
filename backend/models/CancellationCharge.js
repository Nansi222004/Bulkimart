import mongoose from "mongoose";

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * One cancellation by a rider (an accepted shop order or parcel, before pickup) or by a seller (an order they had
 * accepted), and what it cost (owner decisions of 2026-12-15, rules in DispatchPolicy):
 *
 * Rider  — free: within the day's free cancellations · charged: beyond them (amountPaise, collected from the next
 *          trip earnings into collectedPaise) · pending_review: an accident / breakdown / emergency claim, not counted
 *          until an admin decides · excused: admin accepted the claim · reversed: admin cancelled the charge (anything
 *          already collected is credited back).
 * Seller — warning: within the free cancellations · charged: beyond them while the penalty is switched on (debited
 *          from seller payable at once) · not_charged: beyond them while it is off · reversed: admin cancelled it.
 */
const cancellationChargeSchema = new Schema(
  {
    party: { type: String, enum: ['rider', 'seller'], required: true },
    // One record per cancelled trip (RIDER:DELIVERY:<deliveryId>, RIDER:PARCEL:<bookingId>:<n>, SELLER:ORDER:<orderId>),
    // so a retried cancel request never counts twice.
    sourceKey: { type: String, required: true, unique: true },
    deliveryId: { type: ObjectId, ref: "Delivery" },
    partnerId: { type: ObjectId, ref: "DeliveryPartner" },
    sellerId: { type: ObjectId, ref: "Seller" },
    orderId: { type: ObjectId, ref: "Order" },
    parcelDeliveryId: { type: ObjectId, ref: "ParcelDelivery" },
    reference: String,

    reasonCode: String,
    reason: String,
    // India-time calendar day of a rider cancellation (YYYY-MM-DD), for the daily free count.
    day: String,
    // Which counted cancellation this was in its period (1 = first); absent while pending review.
    countNo: Number,

    status: { type: String, enum: ['free', 'charged', 'pending_review', 'excused', 'reversed', 'warning', 'not_charged'], required: true },
    amountPaise: { type: Number, default: 0, min: 0 },
    collectedPaise: { type: Number, default: 0, min: 0 },
    // Seller penalty: posted to the ledger at once. Rider charge: posted as it is collected from earnings.
    ledgerPosted: { type: Boolean, default: false },

    review: {
      action: { type: String, enum: ['excuse', 'count', 'reverse'] },
      by: { type: ObjectId, ref: "Admin" },
      at: Date,
      note: String,
    },
  },
  { timestamps: true }
);

cancellationChargeSchema.index({ party: 1, partnerId: 1, day: 1 });
cancellationChargeSchema.index({ party: 1, sellerId: 1, createdAt: -1 });
cancellationChargeSchema.index({ status: 1, createdAt: -1 });

const CancellationCharge = model("CancellationCharge", cancellationChargeSchema);
export default CancellationCharge;
