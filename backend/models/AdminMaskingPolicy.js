import mongoose from 'mongoose';

/**
 * RBAC Phase 2 — Sensitive Data Masking Policy (singleton '_id: current').
 * Super Admin configures which sensitive PII/financial fields are masked for staff
 * who lack explicit unmasked-field access.
 */
const { Schema, model } = mongoose;

export const MASKING_FIELDS = [
  'customer_phone',
  'customer_email',
  'customer_address',
  'seller_contact',
  'seller_bank',
  'delivery_contact',
  'delivery_bank',
];

const fieldRuleSchema = new Schema({
  enabled: { type: Boolean, default: true },
  showLastDigits: { type: Number, default: 4, min: 0, max: 6 },
}, { _id: false });

const adminMaskingPolicySchema = new Schema({
  _id: { type: String, default: 'current' },
  enabled: { type: Boolean, default: true },
  rules: {
    customer_phone: { type: fieldRuleSchema, default: () => ({ enabled: true, showLastDigits: 4 }) },
    customer_email: { type: fieldRuleSchema, default: () => ({ enabled: true, showLastDigits: 0 }) },
    customer_address: { type: fieldRuleSchema, default: () => ({ enabled: true, showLastDigits: 0 }) },
    seller_contact: { type: fieldRuleSchema, default: () => ({ enabled: true, showLastDigits: 4 }) },
    seller_bank: { type: fieldRuleSchema, default: () => ({ enabled: true, showLastDigits: 4 }) },
    delivery_contact: { type: fieldRuleSchema, default: () => ({ enabled: true, showLastDigits: 4 }) },
    delivery_bank: { type: fieldRuleSchema, default: () => ({ enabled: true, showLastDigits: 4 }) },
  },
  revision: { type: Number, default: 1 },
  note: { type: String, maxlength: 500, default: '' },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
  history: { type: [Schema.Types.Mixed], default: [] },
}, { timestamps: true });

export default model('AdminMaskingPolicy', adminMaskingPolicySchema);
