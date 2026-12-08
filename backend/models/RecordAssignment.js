import mongoose from 'mongoose';

/**
 * RBAC Phase 2 — centralized record-level assignment and history.
 * Links one record in a module (e.g. orders, customers, sellers, returns, finance, delivery, support)
 * to an assigned admin staff member and/or department. Supports assignment, reassignment, unassignment,
 * bulk assignment, filtering by assignee, and immutable assignment history.
 */
const { Schema, model } = mongoose;

export const ASSIGNABLE_MODULES = [
  'orders',
  'customers',
  'sellers',
  'products',
  'inventory_fbb',
  'delivery',
  'parcels',
  'finance',
  'returns',
  'support',
  'marketing',
  'services',
  'reports',
];

const historyEntrySchema = new Schema({
  action: { type: String, enum: ['assigned', 'reassigned', 'unassigned'], required: true },
  fromAdminId: { type: Schema.Types.ObjectId, ref: 'Admin', default: null },
  toAdminId: { type: Schema.Types.ObjectId, ref: 'Admin', default: null },
  fromDepartmentId: { type: Schema.Types.ObjectId, ref: 'AdminDepartment', default: null },
  toDepartmentId: { type: Schema.Types.ObjectId, ref: 'AdminDepartment', default: null },
  by: { type: Schema.Types.ObjectId, ref: 'Admin', required: true },
  at: { type: Date, default: Date.now },
  note: { type: String, maxlength: 300, default: '' },
}, { _id: false });

const recordAssignmentSchema = new Schema({
  module: { type: String, enum: ASSIGNABLE_MODULES, required: true },
  recordId: { type: Schema.Types.ObjectId, required: true },
  assignedAdminId: { type: Schema.Types.ObjectId, ref: 'Admin', default: null },
  departmentId: { type: Schema.Types.ObjectId, ref: 'AdminDepartment', default: null },
  status: { type: String, enum: ['active', 'unassigned'], default: 'active' },
  assignedBy: { type: Schema.Types.ObjectId, ref: 'Admin', default: null },
  assignedAt: { type: Date, default: Date.now },
  unassignedAt: { type: Date, default: null },
  note: { type: String, maxlength: 300, default: '' },
  history: { type: [historyEntrySchema], default: [] },
}, { timestamps: true });

recordAssignmentSchema.index({ module: 1, recordId: 1 }, { unique: true });
recordAssignmentSchema.index({ module: 1, status: 1, assignedAdminId: 1 });
recordAssignmentSchema.index({ module: 1, status: 1, departmentId: 1 });

export default model('RecordAssignment', recordAssignmentSchema);
