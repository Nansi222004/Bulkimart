import mongoose from 'mongoose';
import { APPROVAL_OPERATIONS } from './ApprovalPolicy.js';

/**
 * RBAC Phase 3 — Maker-Checker Approval Request.
 * Lifecycle: draft -> submitted -> pending_approval -> approved / rejected -> executed (or execution_failed).
 */
const { Schema, model } = mongoose;

export const APPROVAL_STATUSES = [
  'draft',
  'submitted',
  'pending_approval',
  'approved',
  'rejected',
  'executing',
  'executed',
  'execution_failed',
  'needs_review',
  'cancelled',
];

const historySchema = new Schema({
  status: { type: String, enum: APPROVAL_STATUSES, required: true },
  by: { type: Schema.Types.ObjectId, ref: 'Admin', required: true },
  at: { type: Date, default: Date.now },
  note: { type: String, maxlength: 500, default: '' },
}, { _id: false });

const stepHistorySchema = new Schema({
  action: { type: String, required: true },
  by: { type: Schema.Types.ObjectId, ref: 'Admin', default: null },
  at: { type: Date, default: Date.now },
  reason: { type: String, maxlength: 500, default: '' },
  before: { type: Schema.Types.Mixed, default: undefined },
  after: { type: Schema.Types.Mixed, default: undefined },
}, { _id: false });

const levelDecisionSchema = new Schema({
  key: { type: String, required: true },
  name: { type: String, required: true },
  approverType: { type: String, enum: ['team', 'role', 'requester_manager', 'super_admin'], required: true },
  teamId: { type: Schema.Types.ObjectId, ref: 'ApprovalTeam', default: null },
  roleId: { type: Schema.Types.ObjectId, ref: 'AdminRole', default: null },
  legacyPermission: { type: Boolean, default: false },
  eligibleAdminIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Admin' }], default: [] },
  minAmount: { type: Number, default: 0 },
  status: { type: String, enum: ['pending', 'approved', 'rejected', 'overridden', 'skipped', 'escalated'], default: 'pending' },
  decidedBy: { type: Schema.Types.ObjectId, ref: 'Admin', default: null },
  decisionReason: { type: String, maxlength: 500, default: '' },
  decidedAt: { type: Date, default: null },
  reminderAfterHours: { type: Number, default: 24, min: 1, max: 168 },
  escalateAfterHours: { type: Number, default: 48, min: 1, max: 168 },
  activeSince: { type: Date, default: Date.now },
  nextReminderAt: { type: Date, default: null },
  escalateAt: { type: Date, default: null },
  history: { type: [stepHistorySchema], default: [] },
  comments: { type: [{ by: { type: Schema.Types.ObjectId, ref: 'Admin', required: true }, at: { type: Date, default: Date.now }, text: { type: String, required: true, maxlength: 500 } }], default: [] },
}, { _id: false });

const approvalRequestSchema = new Schema({
  requestNo: { type: String, required: true, unique: true, index: true },
  operation: { type: String, enum: APPROVAL_OPERATIONS, required: true, index: true },
  module: { type: String, required: true },
  requiredPermission: { type: String, required: true },
  recordId: { type: Schema.Types.ObjectId, default: null, index: true },
  recordType: { type: String, maxlength: 60, default: '' },
  recordRef: { type: String, maxlength: 120, default: '' },
  recordName: { type: String, maxlength: 200, default: '' },
  amount: { type: Number, default: null },
  reason: { type: String, maxlength: 500, default: '' },
  payload: { type: Schema.Types.Mixed, default: {} },

  requestedBy: { type: Schema.Types.ObjectId, ref: 'Admin', required: true, index: true },
  requesterRole: { type: String, maxlength: 60, default: '' },
  status: { type: String, enum: APPROVAL_STATUSES, default: 'draft', index: true },
  submittedAt: { type: Date, default: null },
  chainSnapshot: { type: Schema.Types.Mixed, default: undefined },
  currentLevel: { type: Number, default: 0 },
  levels: { type: [levelDecisionSchema], default: [] },
  executionSafety: { type: String, enum: ['safe_to_retry', 'not_safe_to_retry'], default: undefined },
  executionClaimId: { type: String, default: '' },
  executionClaimedAt: { type: Date, default: null },
  needsReviewAt: { type: Date, default: null },
  needsReviewReason: { type: String, maxlength: 500, default: '' },

  decidedBy: { type: Schema.Types.ObjectId, ref: 'Admin', default: null },
  decisionReason: { type: String, maxlength: 500, default: '' },
  decidedAt: { type: Date, default: null },

  cancelledAt: { type: Date, default: null },
  cancelReason: { type: String, maxlength: 500, default: '' },
  soleSuperAdmin: { type: Boolean, default: false },

  executedBy: { type: Schema.Types.ObjectId, ref: 'Admin', default: null },
  executedAt: { type: Date, default: null },
  executionError: { type: String, maxlength: 500, default: '' },
  executionResult: { type: Schema.Types.Mixed, default: undefined },

  beforeSnapshot: { type: Schema.Types.Mixed, default: undefined },
  afterSnapshot: { type: Schema.Types.Mixed, default: undefined },

  exportArtifact: {
    filename: String,
    contentType: String,
    csvContent: { type: String, select: false },
    generatedAt: Date,
    recordCount: Number,
    scope: String,
  },

  history: { type: [historySchema], default: [] },
}, { timestamps: true });

approvalRequestSchema.index({ requestedBy: 1, createdAt: -1 });
approvalRequestSchema.index({ status: 1, operation: 1, createdAt: -1 });

export default model('ApprovalRequest', approvalRequestSchema);
