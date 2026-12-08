import mongoose from 'mongoose';

/**
 * RBAC Phase 1 — a role: a named set of module.action permissions (constants/adminPermissions.js), with a department
 * and a level from the guide's hierarchy. Managed by the Super Admin only. Each staff account holds one role
 * (Admin.rbac.roleId) plus optional extra permissions with an expiry.
 *
 * Never deleted (staff and the audit log refer to it). A role can be disabled only while nobody holds it. Every
 * change raises `version` and is written to the admin audit log with the permissions before and after.
 */
const { Schema, model } = mongoose;

const adminRoleSchema = new Schema({
  code: { type: String, required: true, unique: true, trim: true, lowercase: true, match: /^[a-z][a-z0-9_]{1,39}$/ },
  name: { type: String, required: true, trim: true, maxlength: 60 },
  description: { type: String, trim: true, maxlength: 400, default: '' },
  departmentId: { type: Schema.Types.ObjectId, ref: 'AdminDepartment', default: null }, // null = not tied to one department
  level: { type: String, enum: ['deputy', 'department_admin', 'manager', 'team_leader', 'executive', 'viewer'], required: true },
  permissions: { type: [String], default: [] }, // 'orders.view', 'finance.approve' … (validated by the service)
  // RBAC Phase 2: per-module record-level access scopes ('all' | 'department' | 'assigned' | 'created_by' | 'none')
  recordScopes: { type: Map, of: { type: String, enum: ['all', 'department', 'assigned', 'created_by', 'none'] }, default: undefined },
  // RBAC Phase 2: sensitive data fields this role may view unmasked (e.g. 'customer_phone', 'customer_address')
  unmaskedFields: { type: [String], default: [] },
  status: { type: String, enum: ['active', 'disabled'], default: 'active' },
  templateCode: { type: String, default: null }, // set when created from one of the guide's templates
  version: { type: Number, default: 1 },
  createdBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
}, { timestamps: true });

adminRoleSchema.index({ name: 1 }, { unique: true, collation: { locale: 'en', strength: 2 } });

const refuse = () => { throw new Error('Roles are never deleted; disable it instead'); };
for (const op of ['deleteOne', 'deleteMany', 'findOneAndDelete']) adminRoleSchema.pre(op, refuse);

export default model('AdminRole', adminRoleSchema);
