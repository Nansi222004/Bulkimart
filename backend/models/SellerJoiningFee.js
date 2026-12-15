import mongoose from 'mongoose';

const { Schema, model } = mongoose;

/**
 * A new seller's joining fee (services/sellerJoiningFee.service.js). One per seller, created when they choose how to
 * pay during registration. Sellers approved before the fee was switched on have none and never pay.
 *
 *   pay_now        paid online (Razorpay) before the application can be submitted
 *   from_earnings  a share of each order earning released after the return window (deductionPercent) until
 *                  totalPaise is collected; the seller may also pay what is left online at any time
 *
 * The amount and deduction are frozen at the choice (with the tier they came from), so a later admin change never
 * alters what a seller agreed to, and fees by seller category or delivery method can be added later as new tiers.
 * Money collected is never part of the seller's earnings or any other seller balance: it sits in its own ledger
 * account (seller_joining_fee_collections).
 */
export const SELLER_JOINING_FEE_CHOICES = ['pay_now', 'from_earnings'];
export const SELLER_JOINING_FEE_STATUSES = [
  'pending_payment', // pay_now chosen, not paid yet
  'due',             // from_earnings, still owed
  'paid',            // fully collected
  'refunded',        // application rejected after paying online; refund sent through the payment's refund obligation
  'waived',          // admin cancelled what was left
  'reset',           // application rejected before any money moved: the seller chooses again on resubmission
];

const historySchema = new Schema({
  at: { type: Date, default: Date.now },
  event: { type: String, required: true },
  actorType: { type: String, enum: ['seller', 'admin', 'system'], required: true },
  actorId: Schema.Types.ObjectId,
  amountPaise: Number,
  note: { type: String, maxlength: 300 },
}, { _id: false });

const sellerJoiningFeeSchema = new Schema({
  sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true, unique: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  choice: { type: String, enum: SELLER_JOINING_FEE_CHOICES, required: true },
  status: { type: String, enum: SELLER_JOINING_FEE_STATUSES, required: true, index: true },
  // Which price list the terms came from. 'standard' (one fee for every new seller) for now.
  tier: { type: String, default: 'standard', maxlength: 60 },
  // What this seller owes for their choice (pay-now price or full fee), frozen when chosen.
  totalPaise: { type: Number, required: true, min: 0 },
  deductionPercent: { type: Number, min: 0, max: 100, default: 0 },
  // Collected so far, online and from earnings.
  paidOnlinePaise: { type: Number, default: 0, min: 0 },
  paidFromEarningsPaise: { type: Number, default: 0, min: 0 },
  // Sent back to the seller (application rejected after paying online).
  refundedPaise: { type: Number, default: 0, min: 0 },
  // The online payment being made now, if any (one at a time).
  openPaymentId: { type: Schema.Types.ObjectId, ref: 'Payment' },
  paymentIds: [{ type: Schema.Types.ObjectId, ref: 'Payment' }],
  paidAt: Date,
  waivedReason: { type: String, maxlength: 300 },
  history: { type: [historySchema], default: [] },
}, { timestamps: true, collection: 'seller_joining_fees' });

export default model('SellerJoiningFee', sellerJoiningFeeSchema);
