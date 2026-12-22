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
  // Dynamic vehicle management (services/vehicleCatalog.service.js): pricing / eligibility / documents changes,
  // restoring an older version, and the document-blocking switch. Super Admin approves.
  'vehicle_config_change',
  'vehicle_version_restore',
  'compliance_blocking_change',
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

const chainLevelSchema = new Schema({
  key: { type: String, required: true, trim: true, maxlength: 40 },
  name: { type: String, required: true, trim: true, maxlength: 80 },
  approverType: { type: String, enum: ['team', 'role', 'requester_manager', 'super_admin'], required: true },
  teamId: { type: Schema.Types.ObjectId, ref: 'ApprovalTeam', default: null },
  roleId: { type: Schema.Types.ObjectId, ref: 'AdminRole', default: null },
  minAmount: { type: Number, default: 0, min: 0 },
  reminderAfterHours: { type: Number, default: 24, min: 1, max: 168 },
  escalateAfterHours: { type: Number, default: 48, min: 1, max: 168 },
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
    vehicle_config_change: { type: ruleSchema, default: () => ({ required: true, minAmount: 0 }) },
    vehicle_version_restore: { type: ruleSchema, default: () => ({ required: true, minAmount: 0 }) },
    compliance_blocking_change: { type: ruleSchema, default: () => ({ required: true, minAmount: 0 }) },
  },
  // Per-module overrides for record_delete / record_restore / record_permanent_delete.
  // Shape: { [moduleKey]: { record_delete?: boolean, record_restore?: boolean, record_permanent_delete?: boolean } }
  moduleRules: { type: Schema.Types.Mixed, default: {} },
  chains: { type: Map, of: [chainLevelSchema], default: undefined },
  revision: { type: Number, default: 1 },
  note: { type: String, maxlength: 500, default: '' },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
  history: { type: [Schema.Types.Mixed], default: [] },
}, { timestamps: true });

export default model('ApprovalPolicy', approvalPolicySchema);
