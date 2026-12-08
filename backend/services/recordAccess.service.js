import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import RecordAssignment from '../models/RecordAssignment.js';
import Ticket from '../models/Ticket.js';
import ChatConversation from '../models/ChatConversation.js';
import { isSuperAdmin } from '../constants/adminPermissions.js';
import { effectiveAccess, isRoleAccount } from './adminRbac.service.js';
import { writeAudit, requestMeta } from './adminSecurity.service.js';
import { httpError } from '../utils/response.js';

/**
 * RBAC Phase 2 — Server-side record-level access control.
 *
 * Scopes:
 *   - all:        every record in the module (also allows unassigned records)
 *   - department: records assigned to staff in the caller's department (or tagged with that department)
 *   - assigned:   records explicitly assigned to the caller
 *   - created_by: records created by the caller (plus explicitly assigned to caller)
 *   - none:       no record access (empty lists, 403 on detail/mutation)
 *
 * Applied directly to database queries before returning results, and verified on every single-record
 * detail or mutation endpoint to prevent IDOR attacks.
 */

const VALID_SCOPES = new Set(['all', 'department', 'assigned', 'created_by', 'none']);

const readScopeMap = (scopes) => {
  if (!scopes) return {};
  if (scopes instanceof Map) return Object.fromEntries(scopes.entries());
  if (typeof scopes === 'object') return scopes;
  return {};
};

export const resolveEffectiveScope = async (reqOrAdmin, module) => {
  const admin = reqOrAdmin?.user ? reqOrAdmin.user : reqOrAdmin;
  if (!admin || isSuperAdmin(admin) || !isRoleAccount(admin)) return 'all';
  const staffMap = readScopeMap(admin.rbac?.recordScopes);
  if (VALID_SCOPES.has(staffMap[module])) return staffMap[module];
  const access = reqOrAdmin?.adminPermissions || (await effectiveAccess(admin));
  const roleMap = readScopeMap(access?.role?.recordScopes);
  if (VALID_SCOPES.has(roleMap[module])) return roleMap[module];
  return access?.role?.level === 'executive' ? 'assigned' : 'all';
};

export const resolveActorDepartmentId = (reqOrAdmin) => {
  const admin = reqOrAdmin?.user ? reqOrAdmin.user : reqOrAdmin;
  return admin?.rbac?.departmentId || null;
};

const toObjectIds = (ids) => [...new Set(ids.map((id) => String(id)).filter((id) => mongoose.isValidObjectId(id)))]
  .map((id) => new mongoose.Types.ObjectId(id));

/**
 * Resolves the exact list of recordIds (and department staff adminIds) allowed for (caller, module).
 * Never fetches all business records first.
 */
export const getRecordScopeContext = async (reqOrAdmin, module) => {
  const admin = reqOrAdmin?.user ? reqOrAdmin.user : reqOrAdmin;
  const scope = await resolveEffectiveScope(reqOrAdmin, module);
  if (scope === 'all') return { scope: 'all', adminId: admin?._id || null, departmentId: resolveActorDepartmentId(admin) };
  if (scope === 'none' || !admin?._id) return { scope: 'none', allowedIds: [], adminIds: [] };

  const deptId = resolveActorDepartmentId(admin);
  let targetAdminIds = [admin._id];
  if (scope === 'department') {
    if (!deptId) return { scope: 'department', departmentId: null, allowedIds: [], adminIds: [] };
    const deptAdmins = await Admin.find({ accessModel: 'rbac', 'rbac.departmentId': deptId }).select('_id').lean();
    targetAdminIds = deptAdmins.map((a) => a._id);
    if (!targetAdminIds.some((id) => String(id) === String(admin._id))) targetAdminIds.push(admin._id);
  }

  const assignmentMatch = scope === 'department'
    ? { module, status: 'active', $or: [{ departmentId: deptId }, { assignedAdminId: { $in: targetAdminIds } }] }
    : { module, status: 'active', assignedAdminId: admin._id };

  const assignments = await RecordAssignment.find(assignmentMatch).select('recordId').lean();
  const ids = assignments.map((a) => a.recordId);

  if (module === 'support') {
    const [tickets, chats] = await Promise.all([
      Ticket.find({ assignedAdmin: { $in: targetAdminIds } }).select('_id').lean(),
      ChatConversation.find({ assignedAdminId: { $in: targetAdminIds } }).select('_id').lean(),
    ]);
    for (const t of tickets) ids.push(t._id);
    for (const c of chats) ids.push(c._id);
  }

  return {
    scope,
    adminId: admin._id,
    departmentId: deptId,
    adminIds: targetAdminIds,
    allowedIds: toObjectIds(ids),
  };
};

/**
 * Returns a MongoDB filter constraint to combine with `baseFilter` before running `Model.find(...)`.
 * When `supportsCreatedBy` is true and scope is `created_by`, includes `{ createdBy: admin._id }`.
 */
export const buildScopedMongoFilter = async (reqOrAdmin, module, baseFilter = {}, { idField = '_id', supportsCreatedBy = false } = {}) => {
  const ctx = await getRecordScopeContext(reqOrAdmin, module);
  if (ctx.scope === 'all') return { filter: baseFilter, ctx };

  let constraint;
  if (ctx.scope === 'none') {
    constraint = { [idField]: { $in: [] } };
  } else if (ctx.scope === 'created_by') {
    constraint = supportsCreatedBy
      ? { $or: [{ createdBy: ctx.adminId }, { [idField]: { $in: ctx.allowedIds } }] }
      : { [idField]: { $in: ctx.allowedIds } };
  } else {
    constraint = { [idField]: { $in: ctx.allowedIds } };
  }

  if (!baseFilter || Object.keys(baseFilter).length === 0) {
    return { filter: constraint, ctx };
  }
  return { filter: { $and: [baseFilter, constraint] }, ctx };
};

/**
 * Verifies single-record access before returning detail or performing mutation (IDOR protection).
 * Writes a denied audit entry and throws 403 if the record is outside the caller's scope.
 */
export const assertRecordAccess = async (req, module, recordId, { recordDoc = null, supportsCreatedBy = false } = {}) => {
  const ctx = await getRecordScopeContext(req, module);
  if (ctx.scope === 'all') return ctx;

  let allowed = false;
  if (ctx.scope !== 'none') {
    const targetId = recordId ? String(recordId) : '';
    if (targetId && ctx.allowedIds.some((id) => String(id) === targetId)) {
      allowed = true;
    } else if (ctx.scope === 'created_by' && supportsCreatedBy && recordDoc?.createdBy) {
      allowed = String(recordDoc.createdBy) === String(ctx.adminId);
    }
  }

  if (!allowed) {
    const meta = requestMeta(req);
    void writeAudit({
      actorId: req.user?._id,
      actorRole: req.user?.role,
      category: 'request',
      action: `${module}.record_denied`,
      method: req.method,
      route: String(req.originalUrl || '').split('?')[0].slice(0, 300),
      module,
      recordId: recordId ? String(recordId) : undefined,
      status: 403,
      outcome: 'denied',
      coverage: 'explicit',
      detail: `Record access denied (scope: ${ctx.scope})`,
      ...meta,
    });
    throw httpError(403, `Forbidden — this ${module.replace(/_/g, ' ')} record is outside your assigned scope`);
  }
  return ctx;
};

export const canSeeUnassignedRecords = async (reqOrAdmin, module) => {
  const scope = await resolveEffectiveScope(reqOrAdmin, module);
  return scope === 'all';
};
