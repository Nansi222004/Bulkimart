import mongoose from 'mongoose';

/**
 * Admin activity log (RBAC Phase 0). Append-only: who did what, through which declared permission, on which
 * record, from where, and with what result. Written for every admin change (POST/PUT/PATCH/DELETE), every export,
 * every Access & Security action, and every admin sign-in attempt. Request bodies are never stored, so passwords,
 * OTPs, payment secrets and bank details can never end up here.
 */
const { Schema, model } = mongoose;

const adminAuditLogSchema = new Schema({
  at: { type: Date, default: Date.now, immutable: true },
  actorId: { type: Schema.Types.ObjectId, ref: 'Admin', immutable: true },
  actorName: { type: String, maxlength: 160, immutable: true },
  actorRole: { type: String, immutable: true },
  source: { type: String, enum: ['domain', 'request', 'auth', 'security', 'access', 'approval', 'system'], immutable: true },
  category: { type: String, enum: ['request', 'auth', 'access', 'assignment', 'masking', 'approval', 'security'], required: true, immutable: true },
  action: { type: String, required: true, immutable: true },  // e.g. 'orders.edit', 'auth.login_failed', 'access.sessions_ended'
  method: { type: String, immutable: true },
  route: { type: String, maxlength: 300, immutable: true },    // path with ids replaced by :id
  module: { type: String, immutable: true },
  recordType: { type: String, maxlength: 80, immutable: true },
  recordId: { type: String, maxlength: 64, immutable: true },
  recordName: { type: String, maxlength: 240, immutable: true },
  targetAdminId: { type: Schema.Types.ObjectId, ref: 'Admin', immutable: true },
  requestId: { type: String, maxlength: 128, immutable: true },
  status: { type: Number, immutable: true },
  outcome: { type: String, enum: ['success', 'denied', 'failed'], immutable: true },
  coverage: { type: String, enum: ['explicit', 'legacy_broad', 'existing_check', 'none'], immutable: true },
  detail: { type: String, maxlength: 500, immutable: true },
  reason: { type: String, maxlength: 500, immutable: true },
  errorMessage: { type: String, maxlength: 500, immutable: true },
  // RBAC Phase 1 & Phase 3: allowlisted field changes (never secrets/credentials).
  before: { type: Schema.Types.Mixed, immutable: true },
  after: { type: Schema.Types.Mixed, immutable: true },
  ip: { type: String, maxlength: 64, immutable: true },
  userAgent: { type: String, maxlength: 300, immutable: true },
}, { versionKey: false });

adminAuditLogSchema.index({ at: -1 });
adminAuditLogSchema.index({ actorId: 1, at: -1 });
adminAuditLogSchema.index({ category: 1, at: -1 });
adminAuditLogSchema.index({ module: 1, at: -1 });
adminAuditLogSchema.index({ action: 1, at: -1 });
adminAuditLogSchema.index({ recordId: 1, at: -1 });
adminAuditLogSchema.index({ requestId: 1 });

const denyMutation = () => { throw new Error('Admin audit log is append-only'); };
for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
  adminAuditLogSchema.pre(op, denyMutation);
}
adminAuditLogSchema.pre('save', function () { if (!this.isNew) denyMutation(); });

export default model('AdminAuditLog', adminAuditLogSchema);
