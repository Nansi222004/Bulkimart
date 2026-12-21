import mongoose from 'mongoose';

/**
 * RBAC Phase 3 — Maker-Checker Approval Policy (singleton '_id: current').
 * Super Admin configures which sensitive operations require two-person approval
 * and optional minimum amount thresholds.
 */
const { Schema, model } = mongoose;

export const APPROVAL_OPERATIONS = [
  'customer_refund',
  'cod_settlement',
  'refund_recovery',
  'seller_payout',
  'rider_payout',
  'financial_adjustment',
  'sensitive_export',
  'record_delete',
  'record_restore',
  'record_permanent_delete',
];

export const RECORD_APPROVAL_OPERATIONS = [
  'record_delete',
  'record_restore',
  'record_permanent_delete',
];

const ruleSchema = new Schema({
  required: { type: Boolean, default: false },
  minAmount: { type: Number, default: 0, min: 0 },
}, { _id: false });

const approvalPolicySchema = new Schema({
  _id: { type: String, default: 'current' },
  enabled: { type: Boolean, default: true },
  rules: {
    customer_refund: { type: ruleSchema, default: () => ({ required: false, minAmount: 0 }) },
    cod_settlement: { type: ruleSchema, default: () => ({ required: false, minAmount: 0 }) },
    refund_recovery: { type: ruleSchema, default: () => ({ required: false, minAmount: 0 }) },
    seller_payout: { type: ruleSchema, default: () => ({ required: false, minAmount: 0 }) },
    rider_payout: { type: ruleSchema, default: () => ({ required: false, minAmount: 0 }) },
    financial_adjustment: { type: ruleSchema, default: () => ({ required: true, minAmount: 0 }) },
    sensitive_export: { type: ruleSchema, default: () => ({ required: false, minAmount: 0 }) },
    record_delete: { type: ruleSchema, default: () => ({ required: true, minAmount: 0 }) },
    record_restore: { type: ruleSchema, default: () => ({ required: false, minAmount: 0 }) },
    record_permanent_delete: { type: ruleSchema, default: () => ({ required: true, minAmount: 0 }) },
  },
  // Per-module overrides for record_delete / record_restore / record_permanent_delete.
  // Shape: { [moduleKey]: { record_delete?: boolean, record_restore?: boolean, record_permanent_delete?: boolean } }
  moduleRules: { type: Schema.Types.Mixed, default: {} },
  revision: { type: Number, default: 1 },
  note: { type: String, maxlength: 500, default: '' },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
  history: { type: [Schema.Types.Mixed], default: [] },
}, { timestamps: true });

export default model('ApprovalPolicy', approvalPolicySchema);
