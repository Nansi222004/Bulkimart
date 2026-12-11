import mongoose from 'mongoose';

const { Schema, model } = mongoose;

/**
 * A new rider's joining fee (services/riderJoiningFee.service.js). One per rider, created when they choose how to pay
 * during registration. Riders approved before the fee was switched on have none and never pay.
 *
 *   pay_now        paid online (Razorpay) before the application can be submitted
 *   from_earnings  a share of every trip earning (deductionPercent) until totalPaise is collected; the rider may
 *                  also pay what is left online at any time
 *
 * The amount and deduction are frozen at the choice, so a later admin change never alters what a rider agreed to.
 * Money collected is never part of the rider's wallet balance: it sits in its own ledger account.
 */
export const JOINING_FEE_CHOICES = ['pay_now', 'from_earnings'];
export const JOINING_FEE_STATUSES = [
  'pending_payment', // pay_now chosen, not paid yet
  'due',             // from_earnings, still owed
  'paid',            // fully collected
  'refunded',        // application rejected after paying online; refund sent through the payment's refund obligation
  'waived',          // admin cancelled what was left
  'reset',           // application rejected before any money moved: the rider chooses again on resubmission
];

const historySchema = new Schema({
  at: { type: Date, default: Date.now },
  event: { type: String, required: true },
  actorType: { type: String, enum: ['rider', 'admin', 'system'], required: true },
  actorId: Schema.Types.ObjectId,
  amountPaise: Number,
  note: { type: String, maxlength: 300 },
}, { _id: false });

const riderJoiningFeeSchema = new Schema({
  partnerId: { type: Schema.Types.ObjectId, ref: 'DeliveryPartner', required: true, unique: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  choice: { type: String, enum: JOINING_FEE_CHOICES, required: true },
  status: { type: String, enum: JOINING_FEE_STATUSES, required: true, index: true },
  // What this rider owes for their choice (pay-now price or full fee), frozen when chosen.
  totalPaise: { type: Number, required: true, min: 0 },
  deductionPercent: { type: Number, min: 0, max: 100, default: 0 },
  // Collected so far, online and from earnings.
  paidOnlinePaise: { type: Number, default: 0, min: 0 },
  paidFromEarningsPaise: { type: Number, default: 0, min: 0 },
  // The online payment being made now, if any (one at a time).
  openPaymentId: { type: Schema.Types.ObjectId, ref: 'Payment' },
  paymentIds: [{ type: Schema.Types.ObjectId, ref: 'Payment' }],
  paidAt: Date,
  waivedReason: { type: String, maxlength: 300 },
  history: { type: [historySchema], default: [] },
}, { timestamps: true, collection: 'rider_joining_fees' });

riderJoiningFeeSchema.virtual('collectedPaise').get(function collected() {
  return (this.paidOnlinePaise || 0) + (this.paidFromEarningsPaise || 0);
});

export default model('RiderJoiningFee', riderJoiningFeeSchema);
