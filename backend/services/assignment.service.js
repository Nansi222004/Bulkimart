import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import AdminDepartment from '../models/AdminDepartment.js';
import RecordAssignment, { ASSIGNABLE_MODULES } from '../models/RecordAssignment.js';
import Order from '../models/Order.js';
import User from '../models/User.js';
import Seller from '../models/Seller.js';
import Product from '../models/Product.js';
import FbbShipment from '../models/FbbShipment.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import ParcelDelivery from '../models/ParcelDelivery.js';
import SellerPayout from '../models/SellerPayout.js';
import Return from '../models/Return.js';
import Ticket from '../models/Ticket.js';
import ChatConversation from '../models/ChatConversation.js';
import Campaign from '../models/Campaign.js';
import ServiceApplication from '../models/ServiceApplication.js';
import { isSuperAdmin } from '../constants/adminPermissions.js';
import { canDo, effectiveAccess, isRoleAccount } from './adminRbac.service.js';
import { assertRecordAccess, buildScopedMongoFilter, getRecordScopeContext, resolveActorDepartmentId } from './recordAccess.service.js';
import { writeAudit } from './adminSecurity.service.js';
import { httpError } from '../utils/response.js';
import { campaignLifecycle } from './campaign.service.js';

/**
 * RBAC Phase 2 — Centralized Record Assignment & Assignment History service.
 * Works across all assignable modules using actual existing database records.
 */

const MODULE_MODELS = {
  orders: { model: Order, select: 'orderNo status type pricing.totalAmount createdAt userId', label: (d) => d.orderNo || String(d._id) },
  customers: { model: User, select: 'name phone email isActive createdAt', label: (d) => d.name || d.phone || String(d._id) },
  sellers: { model: Seller, select: 'businessName storeDetails.name status createdAt', label: (d) => d.storeDetails?.name || d.businessName || String(d._id) },
  products: { model: Product, select: 'name status price createdAt', label: (d) => d.name || String(d._id) },
  inventory_fbb: { model: FbbShipment, select: 'shipmentNo status createdAt', label: (d) => d.shipmentNo || String(d._id) },
  delivery: { model: DeliveryPartner, select: 'vehicleType vehicleNo status createdAt', label: (d) => d.vehicleNo || String(d._id) },
  parcels: { model: ParcelDelivery, select: 'reference status createdAt', label: (d) => d.reference || String(d._id) },
  finance: { model: SellerPayout, select: 'payoutNo amount status createdAt', label: (d) => d.payoutNo || String(d._id) },
  returns: { model: Return, select: 'returnNumber status refundAmount createdAt', label: (d) => d.returnNumber || String(d._id) },
  support: { model: Ticket, select: 'ticketNumber subject status createdAt assignedAdmin', label: (d) => d.ticketNumber || d.subject || String(d._id) },
  marketing: { model: Campaign, select: 'name isDraft isEnabled startAt endAt createdAt', label: (d) => d.name || String(d._id), status: (d) => campaignLifecycle(d) },
  services: { model: ServiceApplication, select: 'snapshot.name status createdAt', label: (d) => d.snapshot?.name || String(d._id) },
};

const assertAssignableModule = (module) => {
  if (!ASSIGNABLE_MODULES.includes(module)) {
    throw httpError(400, `Unsupported assignment module: ${module}`);
  }
  return module;
};

const oid = (value, label = 'id') => {
  if (!mongoose.isValidObjectId(value)) throw httpError(400, `Invalid ${label}`);
  return new mongoose.Types.ObjectId(String(value));
};

const assertCanAssignModule = async (req, module, action = 'assign') => {
  const admin = req.user;
  if (isSuperAdmin(admin) || !isRoleAccount(admin)) return;
  const access = req.adminPermissions || (await effectiveAccess(admin));
  if (!canDo(access, `${module}.${action}`)) {
    throw httpError(403, `Forbidden — missing ${module}.${action} permission`);
  }
};

const verifyRecordExists = async (module, recordId) => {
  const cfg = MODULE_MODELS[module];
  if (!cfg) return null;
  let doc = await cfg.model.findById(recordId).select(cfg.select).lean();
  if (!doc && module === 'support') {
    doc = await ChatConversation.findById(recordId).select('conversationNumber status supportCategory').lean();
  }
  if (!doc) throw httpError(404, `Record not found in ${module}`);
  return doc;
};

const verifyAssignee = async ({ assignedAdminId, actor, req }) => {
  const target = await Admin.findById(oid(assignedAdminId, 'staff account')).select('name email role isActive accessModel rbac').lean();
  if (!target) throw httpError(404, 'Staff account not found');
  if (!target.isActive) throw httpError(409, 'Cannot assign records to a disabled account');
  if (!isSuperAdmin(actor) && isRoleAccount(actor)) {
    const actorDept = resolveActorDepartmentId(actor);
    const scope = (await getRecordScopeContext(req, req.params?.module || 'orders')).scope;
    if (scope === 'department' && actorDept && String(target.rbac?.departmentId || '') !== String(actorDept)) {
      throw httpError(403, 'You can only assign records to staff within your own department');
    }
  }
  return target;
};

const syncNativeSupportAssignment = async (module, recordId, adminId) => {
  if (module !== 'support') return;
  await Promise.all([
    Ticket.updateOne({ _id: recordId }, { $set: { assignedAdmin: adminId || null } }).catch(() => {}),
    ChatConversation.updateOne({ _id: recordId }, { $set: { assignedAdminId: adminId || null } }).catch(() => {}),
  ]);
};

export const assignRecord = async ({ module, recordId, assignedAdminId, note = '', req, meta }) => {
  assertAssignableModule(module);
  await assertCanAssignModule(req, module, 'assign');
  const recId = oid(recordId, 'recordId');
  await verifyRecordExists(module, recId);
  const existing = await RecordAssignment.findOne({ module, recordId: recId });
  if (existing && existing.status === 'active') {
    await assertRecordAccess(req, module, recId);
  } else {
    const ctx = await getRecordScopeContext(req, module);
    if (!['all', 'department'].includes(ctx.scope)) {
      throw httpError(403, `Forbidden — your scope (${ctx.scope}) cannot assign unassigned ${module} records`);
    }
  }
  const assignee = await verifyAssignee({ assignedAdminId, actor: req.user, req });
  const deptId = assignee.rbac?.departmentId || null;
  const cleanNote = String(note || '').trim().slice(0, 300);

  const isReassign = Boolean(existing && existing.status === 'active' && existing.assignedAdminId);
  const action = isReassign ? 'reassigned' : 'assigned';
  const before = existing
    ? { assignedAdminId: existing.assignedAdminId, departmentId: existing.departmentId, status: existing.status }
    : { assignedAdminId: null, departmentId: null, status: 'unassigned' };

  const historyEntry = {
    action,
    fromAdminId: existing?.assignedAdminId || null,
    toAdminId: assignee._id,
    fromDepartmentId: existing?.departmentId || null,
    toDepartmentId: deptId,
    by: req.user._id,
    at: new Date(),
    note: cleanNote,
  };

  const doc = await RecordAssignment.findOneAndUpdate(
    { module, recordId: recId },
    {
      $set: {
        assignedAdminId: assignee._id,
        departmentId: deptId,
        status: 'active',
        assignedBy: req.user._id,
        assignedAt: new Date(),
        unassignedAt: null,
        note: cleanNote,
      },
      $push: { history: historyEntry },
    },
    { upsert: true, returnDocument: 'after', runValidators: true },
  ).populate('assignedAdminId', 'name email employeeId').populate('departmentId', 'name').populate('assignedBy', 'name email').lean();

  await syncNativeSupportAssignment(module, recId, assignee._id);

  void writeAudit({
    actorId: req.user._id,
    actorRole: req.user.role,
    category: 'assignment',
    action: `assignment.${action}`,
    module,
    recordId: String(recId),
    targetAdminId: assignee._id,
    outcome: 'success',
    status: 200,
    detail: `${module} record ${recId} ${action} to ${assignee.name} (${assignee.email})`,
    reason: cleanNote || undefined,
    before,
    after: { assignedAdminId: assignee._id, departmentId: deptId, status: 'active' },
    ...(meta || {}),
  });

  return doc;
};

export const bulkAssignRecords = async ({ module, recordIds, assignedAdminId, note = '', req, meta }) => {
  assertAssignableModule(module);
  await assertCanAssignModule(req, module, 'assign');
  if (!Array.isArray(recordIds) || recordIds.length === 0 || recordIds.length > 100) {
    throw httpError(400, 'Provide between 1 and 100 record IDs');
  }
  const results = [];
  for (const rawId of recordIds) {
    const doc = await assignRecord({ module, recordId: rawId, assignedAdminId, note, req, meta });
    results.push(doc);
  }
  return { count: results.length, assignments: results };
};

export const unassignRecord = async ({ module, recordId, note = '', req, meta }) => {
  assertAssignableModule(module);
  await assertCanAssignModule(req, module, 'assign');
  const recId = oid(recordId, 'recordId');
  await assertRecordAccess(req, module, recId);
  const existing = await RecordAssignment.findOne({ module, recordId: recId });
  if (!existing || existing.status === 'unassigned') {
    throw httpError(404, 'Active assignment not found for this record');
  }
  const cleanNote = String(note || '').trim().slice(0, 300);
  const before = { assignedAdminId: existing.assignedAdminId, departmentId: existing.departmentId, status: existing.status };
  const prevAdminId = existing.assignedAdminId;
  existing.history.push({
    action: 'unassigned',
    fromAdminId: existing.assignedAdminId,
    toAdminId: null,
    fromDepartmentId: existing.departmentId,
    toDepartmentId: null,
    by: req.user._id,
    at: new Date(),
    note: cleanNote,
  });
  existing.assignedAdminId = null;
  existing.departmentId = null;
  existing.status = 'unassigned';
  existing.unassignedAt = new Date();
  existing.note = cleanNote;
  await existing.save();

  await syncNativeSupportAssignment(module, recId, null);

  void writeAudit({
    actorId: req.user._id,
    actorRole: req.user.role,
    category: 'assignment',
    action: 'assignment.unassigned',
    module,
    recordId: String(recId),
    targetAdminId: prevAdminId || undefined,
    outcome: 'success',
    status: 200,
    detail: `${module} record ${recId} unassigned`,
    reason: cleanNote || undefined,
    before,
    after: { assignedAdminId: null, departmentId: null, status: 'unassigned' },
    ...(meta || {}),
  });

  return existing.toObject();
};

export const listAssignments = async ({ module, assignedAdminId, departmentId, status = 'active', page = 1, limit = 50, req }) => {
  assertAssignableModule(module);
  await assertCanAssignModule(req, module, 'view');
  const ctx = await getRecordScopeContext(req, module);
  const filter = { module };
  if (status && ['active', 'unassigned'].includes(status)) filter.status = status;

  if (ctx.scope === 'none') {
    return { rows: [], total: 0, page, limit, scope: ctx.scope };
  }
  if (ctx.scope === 'assigned' || ctx.scope === 'created_by') {
    filter.assignedAdminId = req.user._id;
  } else if (ctx.scope === 'department') {
    filter.$or = [{ departmentId: ctx.departmentId }, { assignedAdminId: { $in: ctx.adminIds } }];
  }

  if (assignedAdminId) {
    const targetAdmin = oid(assignedAdminId, 'assignedAdminId');
    if (ctx.scope === 'assigned' && String(targetAdmin) !== String(req.user._id)) {
      return { rows: [], total: 0, page, limit, scope: ctx.scope };
    }
    if (ctx.scope === 'department' && !ctx.adminIds.some((id) => String(id) === String(targetAdmin))) {
      return { rows: [], total: 0, page, limit, scope: ctx.scope };
    }
    filter.assignedAdminId = targetAdmin;
  }
  if (departmentId && ctx.scope === 'all') {
    filter.departmentId = oid(departmentId, 'departmentId');
  }

  const skip = (Math.max(1, Number(page) || 1) - 1) * Math.min(100, Math.max(1, Number(limit) || 50));
  const lim = Math.min(100, Math.max(1, Number(limit) || 50));

  const [rows, total] = await Promise.all([
    RecordAssignment.find(filter)
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(lim)
      .populate('assignedAdminId', 'name email employeeId')
      .populate('departmentId', 'name')
      .populate('assignedBy', 'name email')
      .lean(),
    RecordAssignment.countDocuments(filter),
  ]);

  return { rows, total, page: Number(page) || 1, limit: lim, scope: ctx.scope };
};

export const getAssignmentHistory = async ({ module, recordId, req }) => {
  assertAssignableModule(module);
  await assertCanAssignModule(req, module, 'view');
  const recId = oid(recordId, 'recordId');
  await assertRecordAccess(req, module, recId);
  const doc = await RecordAssignment.findOne({ module, recordId: recId })
    .populate('assignedAdminId', 'name email employeeId')
    .populate('departmentId', 'name')
    .populate('history.fromAdminId', 'name email')
    .populate('history.toAdminId', 'name email')
    .populate('history.by', 'name email')
    .lean();
  return doc || { module, recordId: recId, status: 'unassigned', history: [] };
};

export const listAssignableRecords = async ({ module, filterType = 'all', assignedAdminId, page = 1, limit = 25, req }) => {
  assertAssignableModule(module);
  await assertCanAssignModule(req, module, 'view');
  const cfg = MODULE_MODELS[module];
  if (!cfg) return { rows: [], total: 0, page, limit, scope: 'all' };

  const lim = Math.min(100, Math.max(1, Number(limit) || 25));
  const p = Math.max(1, Number(page) || 1);
  const skip = (p - 1) * lim;

  let baseFilter = {};
  if (filterType === 'unassigned') {
    const activeAssignedIds = await RecordAssignment.find({ module, status: 'active' }).distinct('recordId');
    baseFilter = { _id: { $nin: activeAssignedIds } };
  } else if (filterType === 'assigned' || assignedAdminId) {
    const q = { module, status: 'active' };
    if (assignedAdminId) q.assignedAdminId = oid(assignedAdminId, 'assignedAdminId');
    const assignedIds = await RecordAssignment.find(q).distinct('recordId');
    baseFilter = { _id: { $in: assignedIds } };
  }

  const scoped = await buildScopedMongoFilter(req, module, baseFilter);
  const ctx = scoped.ctx;
  let finalFilter = scoped.filter;
  if (filterType === 'unassigned' && ctx.scope === 'department') {
    const canAssign = isSuperAdmin(req.user) || !isRoleAccount(req.user) || canDo(req.adminPermissions || (await effectiveAccess(req.user)), `${module}.assign`);
    if (canAssign) finalFilter = baseFilter;
  }
  const [docs, total] = await Promise.all([
    cfg.model.find(finalFilter).select(cfg.select).sort({ createdAt: -1 }).skip(skip).limit(lim).lean(),
    cfg.model.countDocuments(finalFilter),
  ]);

  const assignmentMap = new Map(
    (await RecordAssignment.find({ module, recordId: { $in: docs.map((d) => d._id) } })
      .populate('assignedAdminId', 'name email employeeId')
      .populate('departmentId', 'name')
      .lean()).map((a) => [String(a.recordId), a]),
  );

  const rows = docs.map((d) => {
    const a = assignmentMap.get(String(d._id));
    return {
      _id: d._id,
      label: cfg.label(d),
      status: cfg.status ? cfg.status(d) : (d.status || null),
      createdAt: d.createdAt || null,
      assignment: a && a.status === 'active'
        ? { assignedAdmin: a.assignedAdminId, department: a.departmentId, assignedAt: a.assignedAt, note: a.note }
        : null,
    };
  });

  return { rows, total, page: p, limit: lim, scope: ctx.scope };
};

export const listAssignableStaff = async ({ module, req }) => {
  assertAssignableModule(module);
  await assertCanAssignModule(req, module, 'view');
  const ctx = await getRecordScopeContext(req, module);
  const filter = { isActive: true };
  if (ctx.scope === 'department' && ctx.departmentId) {
    filter.accessModel = 'rbac';
    filter['rbac.departmentId'] = ctx.departmentId;
  } else if (ctx.scope === 'assigned') {
    filter._id = req.user._id;
  }
  const admins = await Admin.find(filter).select('name email role employeeId rbac').sort({ name: 1 }).lean();
  const deptIds = admins.map((a) => a.rbac?.departmentId).filter(Boolean);
  const depts = new Map((await AdminDepartment.find({ _id: { $in: deptIds } }).select('name').lean()).map((d) => [String(d._id), d.name]));
  return admins.map((a) => ({
    _id: a._id,
    name: a.name,
    email: a.email,
    employeeId: a.employeeId || '',
    role: a.role,
    departmentName: a.rbac?.departmentId ? depts.get(String(a.rbac.departmentId)) || '' : '',
  }));
};
