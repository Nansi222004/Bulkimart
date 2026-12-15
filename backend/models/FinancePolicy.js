import mongoose from 'mongoose';

const { Schema, model } = mongoose;

/**
 * Admin-set payout and marketplace tax policy. One current document
 * (_id 'current'); every save bumps `revision` and appends the previous
 * values to `history`, so the audit trail survives edits.
 *
 * Rates are captured into each order's frozen financial snapshot at checkout,
 * so a later change never rewrites an existing order.
 */
const values = {
  tcsRatePercent: { type: Number, min: 0, max: 5, default: 0 },
  tdsRatePercent: { type: Number, min: 0, max: 5, default: 0 },
  sellerMinPayout: { type: Number, min: 0, default: 0 },
  riderMinPayout: { type: Number, min: 0 },
  // Most a rider may owe Bulkimart from COD parcels (₹). At this debt they get no new cash parcels.
  riderParcelDebtLimit: { type: Number, min: 0 },
  // New riders' joining fee (₹). Off until switched on; riders approved before that never pay it.
  // joiningFeePayNow: lower price for paying online at registration (empty = same as joiningFee).
  // joiningFeeDeductionPercent: share of each trip earning taken while a "pay from earnings" rider still owes.
  joiningFeeEnabled: { type: Boolean },
  joiningFee: { type: Number, min: 0 },
  joiningFeePayNow: { type: Number, min: 0 },
  joiningFeeDeductionPercent: { type: Number, min: 0, max: 100 },
  // New sellers' joining fee (₹), the same three choices as riders'. Off until switched on; sellers approved before
  // that never pay it. The deduction is taken from order earnings when they are released after the return window.
  sellerJoiningFeeEnabled: { type: Boolean },
  sellerJoiningFee: { type: Number, min: 0 },
  sellerJoiningFeePayNow: { type: Number, min: 0 },
  sellerJoiningFeeDeductionPercent: { type: Number, min: 0, max: 100 },
  payoutSchedule: { type: String, enum: ['on_request', 'weekly'], default: 'on_request' },
  payoutWeekday: { type: Number, min: 0, max: 6, default: 1 },
  requireIndependentPayoutReviewer: { type: Boolean, default: true },
  bankVerificationMethod: { type: String, trim: true, maxlength: 500, default: '' },
  /**
   * QA #31 (owner decision 2026-12-09): TCS/TDS are deducted only after Bulkimart's Chartered Accountant confirms
   * the rates. A non-zero rate cannot be saved without this, and a saved rate without it is never applied
   * (services/financePolicy.service.js). Kept per revision in history.
   */
  withholdingConfirmation: {
    type: new Schema({
      caName: { type: String, trim: true, maxlength: 100 },
      caMembershipNumber: { type: String, trim: true, maxlength: 6 },
      reference: { type: String, trim: true, maxlength: 200 },
      confirmedOn: Date,
    }, { _id: false }),
    default: undefined,
  },
};

const financePolicySchema = new Schema({
  _id: { type: String, default: 'current' },
  ...values,
  revision: { type: Number, default: 0 },
  note: { type: String, trim: true, maxlength: 500 },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
  history: [{ _id: false, revision: Number, changedAt: Date, changedBy: Schema.Types.ObjectId, note: String, values: Schema.Types.Mixed }],
}, { timestamps: true, collection: 'finance_policies' });

export const FINANCE_POLICY_FIELDS = Object.keys(values);
const FinancePolicy = model('FinancePolicy', financePolicySchema);
export default FinancePolicy;
