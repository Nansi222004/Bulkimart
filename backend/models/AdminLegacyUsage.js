import mongoose from 'mongoose';

/**
 * Migration evidence (RBAC Phase 0): how often an admin account used a module per day, and whether that use was
 * covered by its explicit permission strings or only by today's broad "any admin" access. One counter row per
 * account × module × action × day. The owner reviews this before approving each account's Phase 1 role, so no
 * employee silently keeps access they never needed.
 */
const { Schema, model } = mongoose;

const adminLegacyUsageSchema = new Schema({
  adminId: { type: Schema.Types.ObjectId, ref: 'Admin', required: true },
  module: { type: String, required: true },
  action: { type: String, required: true },
  day: { type: String, required: true },        // YYYY-MM-DD (UTC)
  coverage: { type: String, enum: ['explicit', 'legacy_broad', 'existing_check'], required: true },
  count: { type: Number, default: 0 },
  lastAt: Date,
}, { versionKey: false });

adminLegacyUsageSchema.index({ adminId: 1, module: 1, action: 1, day: 1 }, { unique: true });
export default model('AdminLegacyUsage', adminLegacyUsageSchema);
