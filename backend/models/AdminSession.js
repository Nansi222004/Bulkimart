import mongoose from 'mongoose';

/**
 * One admin sign-in (RBAC Phase 0). The token's random id (jti) is the session id, so a single session can be
 * ended without touching the others; Admin.sessionEpoch ends all of an account's sessions at once. Also serves
 * as login history (successful sign-ins; failed attempts are in AdminAuditLog). Never stores the token itself.
 */
const { Schema, model } = mongoose;

const adminSessionSchema = new Schema({
  _id: { type: String },                       // the token's jti
  adminId: { type: Schema.Types.ObjectId, ref: 'Admin', required: true, index: true },
  createdAt: { type: Date, default: Date.now, immutable: true },
  lastSeenAt: Date,
  expiresAt: { type: Date, required: true },
  ip: { type: String, maxlength: 64 },
  userAgent: { type: String, maxlength: 300 },
  device: { type: String, maxlength: 80 },
  revokedAt: Date,
  revokedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
  revokeReason: { type: String, enum: ['logout', 'revoked_by_admin', 'revoked_by_self', 'other_sessions_ended', 'all_sessions_ended', 'idle_timeout', 'max_lifetime', 'password_reset', 'account_disabled'] },
}, { versionKey: false });

adminSessionSchema.index({ adminId: 1, createdAt: -1 });
// Expired sessions are no longer useful for access; keep them 180 days for login history, then drop.
adminSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 180 * 24 * 60 * 60 });

export default model('AdminSession', adminSessionSchema);
