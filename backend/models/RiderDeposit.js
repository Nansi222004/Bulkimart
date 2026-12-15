import mongoose from 'mongoose';

const { Schema, model } = mongoose;

/**
 * A rider's deposit to Bulkimart (services/riderDeposit.service.js; owner decisions 2026-12-15).
 *
 *   upi_online  paid through Razorpay; counts only once the server has verified the capture with Razorpay
 *               (pending_payment → paid | failed | abandoned)
 *   cash        handed over in person with a receipt photo and where it was given; counts only after an admin
 *               confirms the amount received (pending_confirmation → confirmed | rejected)
 *
 * "Both" is one cash deposit and one UPI deposit created together (same groupRef).
 *
 * Money that counts goes first into the rider's deposit credit (ledger account rider_deposit_credit) and is then
 * applied: shop-order COD first (whole orders, oldest first, through the normal COD settlement record), then the
 * parcel wallet debt. `allocations` lists exactly where each rupee of this deposit's run went, so every deposit can
 * be reconciled against individual COD orders. Credit not yet applied stays with the rider and is used first next time.
 */
export const DEPOSIT_METHODS = ['upi_online', 'cash'];
export const DEPOSIT_STATUSES = ['pending_payment', 'paid', 'failed', 'abandoned', 'pending_confirmation', 'confirmed', 'rejected'];

const allocationSchema = new Schema({
  kind: { type: String, enum: ['shop_cod', 'parcel_debt'], required: true },
  orderId: { type: Schema.Types.ObjectId, ref: 'Order' },
  orderNo: String,
  amountPaise: { type: Number, required: true, min: 1 },
  at: { type: Date, default: Date.now },
}, { _id: false });

const historySchema = new Schema({
  at: { type: Date, default: Date.now },
  event: { type: String, required: true },
  actorType: { type: String, enum: ['rider', 'admin', 'system'], required: true },
  actorId: Schema.Types.ObjectId,
  amountPaise: Number,
  note: { type: String, maxlength: 300 },
}, { _id: false });

const riderDepositSchema = new Schema({
  partnerId: { type: Schema.Types.ObjectId, ref: 'DeliveryPartner', required: true, index: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  method: { type: String, enum: DEPOSIT_METHODS, required: true },
  status: { type: String, enum: DEPOSIT_STATUSES, required: true, index: true },
  groupRef: { type: String, maxlength: 60 },
  // What the rider said they are paying, and what counted (captured online / confirmed by the admin).
  amountPaise: { type: Number, required: true, min: 100 },
  receivedPaise: { type: Number, default: 0, min: 0 },
  // What the rider owed when they made it (for the admin's reference).
  owedAtStart: { shopCodPaise: Number, parcelDebtPaise: Number, creditPaise: Number },
  cash: {
    location: { type: String, maxlength: 200 },
    receiverName: { type: String, maxlength: 100 },
    receiptPhotoUrl: String,
    note: { type: String, maxlength: 300 },
  },
  paymentId: { type: Schema.Types.ObjectId, ref: 'Payment' },
  gatewayPaymentId: String,
  reviewedBy: { type: Schema.Types.ObjectId },
  reviewedAt: Date,
  rejectReason: { type: String, maxlength: 300 },
  allocations: { type: [allocationSchema], default: [] },
  allocatedAt: Date,
  history: { type: [historySchema], default: [] },
}, { timestamps: true, collection: 'rider_deposits' });

riderDepositSchema.index({ partnerId: 1, createdAt: -1 });
// One cash deposit waiting for confirmation per rider at a time.
riderDepositSchema.index({ partnerId: 1 }, { unique: true, name: 'one_pending_cash_deposit', partialFilterExpression: { status: 'pending_confirmation' } });

export default model('RiderDeposit', riderDepositSchema);
