import mongoose from 'mongoose';

/**
 * RBAC Phase 1 — an admin department (HR, Finance, Orders…). Managed by the Super Admin only. Never deleted (staff,
 * roles and the audit log refer to it); a department no longer used is disabled.
 */
const { Schema, model } = mongoose;

const adminDepartmentSchema = new Schema({
  code: { type: String, required: true, unique: true, trim: true, lowercase: true, match: /^[a-z][a-z0-9_]{1,39}$/ },
  name: { type: String, required: true, trim: true, maxlength: 60 },
  description: { type: String, trim: true, maxlength: 300, default: '' },
  parentId: { type: Schema.Types.ObjectId, ref: 'AdminDepartment', default: null }, // reporting department
  status: { type: String, enum: ['active', 'disabled'], default: 'active' },
  isDefault: { type: Boolean, default: false }, // one of the guide's starting departments
  createdBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
}, { timestamps: true });

adminDepartmentSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

const refuse = () => { throw new Error('Departments are never deleted; disable it instead'); };
for (const op of ['deleteOne', 'deleteMany', 'findOneAndDelete']) adminDepartmentSchema.pre(op, refuse);

export default model('AdminDepartment', adminDepartmentSchema);
