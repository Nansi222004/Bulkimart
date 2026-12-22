import mongoose from 'mongoose';

const { Schema, model } = mongoose;

const approvalTeamSchema = new Schema({
  code: { type: String, required: true, unique: true, trim: true, lowercase: true, match: /^[a-z][a-z0-9_]{1,39}$/ },
  name: { type: String, required: true, trim: true, maxlength: 80 },
  description: { type: String, trim: true, maxlength: 400, default: '' },
  memberAdminIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Admin' }], default: [] },
  status: { type: String, enum: ['active', 'disabled'], default: 'active' },
  version: { type: Number, default: 1 },
  createdBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
}, { timestamps: true });

approvalTeamSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

export default model('ApprovalTeam', approvalTeamSchema);
