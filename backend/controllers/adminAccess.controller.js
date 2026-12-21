import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import AdminSession from '../models/AdminSession.js';
import AdminAuditLog from '../models/AdminAuditLog.js';
import AdminLegacyUsage from '../models/AdminLegacyUsage.js';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { httpError, ok } from '../utils/response.js';
import { ADMIN_ACTIONS, ADMIN_MODULES, LEGACY_BROAD_MODULES, ROUTE_RULES, explicitModulesFor, isSuperAdmin } from '../constants/adminPermissions.js';
import { endAllAdminSessions, revokeAdminSession, writeAudit, requestMeta } from '../services/adminSecurity.service.js';
import * as staff from '../services/adminStaff.service.js';
import { getMaskingPolicy as loadMaskingPolicy, updateMaskingPolicy as saveMaskingPolicy } from '../services/masking.service.js';
import { getSecurityConfig as loadSecurityConfig, updateSecurityConfig as saveSecurityConfig } from '../services/adminSecurityAlert.service.js';

/**
 * Access & Security (RBAC Phase 0) — owner tools, Super Admin only:
 *   GET  /api/admin/access/accounts                     every admin account, its legacy access and migration status
 *   POST /api/admin/access/accounts/:adminId/review     record the owner's review of an account (role approval is Phase 1)
 *   POST /api/admin/access/accounts/:adminId/end-sessions   end every session of an account
 *   GET  /api/admin/access/sessions                     sessions (active by default)
 *   POST /api/admin/access/sessions/:sessionId/revoke   end one session
 *   GET  /api/admin/access/login-history                sign-ins and failed attempts
 *   GET  /api/admin/access/activity                     admin activity log
 *   GET  /api/admin/access/catalogue                    modules, actions and the route → permission rules
 * Nothing here changes what any account may do in the admin panel; it shows it, logs it, and ends sessions.
 */

export const requireSuperAdmin = (req, _res, next) => {
  if (req.userType !== 'admin' || !isSuperAdmin(req.user)) return next(httpError(403, 'Only the Super Admin can use Access & Security'));
  next();
};

const oid = (value, label) => {
  if (!mongoose.isValidObjectId(value)) throw httpError(400, `Invalid ${label}`);
  return new mongoose.Types.ObjectId(String(value));
};
const page = (req) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const p = Math.max(Number(req.query.page) || 1, 1);
  return { limit, skip: (p - 1) * limit, page: p };
};
const auditAccess = (req, action, extra = {}) => writeAudit({ actorId: req.user._id, actorRole: req.user.role, category: 'access', action, outcome: 'success', status: 200, ...requestMeta(req), ...extra });

const accountView = (admin, usage, activeSessions, details = {}) => {
  const owner = isSuperAdmin(admin);
  const onRole = details?.accessModel === 'rbac';
  // A role account holds exactly its role's modules; it has no Legacy Admin reach left.
  const explicit = onRole ? [...new Set((details?.permissions || []).map((p) => p.split('.')[0]))] : explicitModulesFor(admin).filter((m) => m !== 'self');
  const legacyBroad = owner || onRole ? [] : LEGACY_BROAD_MODULES.filter((m) => !explicit.includes(m));
  const legacyUses = usage.filter((u) => u.coverage === 'legacy_broad');
  return {
    _id: admin._id, name: admin.name, email: admin.email, role: admin.role, avatar: admin.avatar || null, isActive: admin.isActive, lastLogin: admin.lastLogin || null,
    permissions: admin.permissions || [],
    explicitModules: owner ? ['all'] : explicit,
    legacyBroadModules: legacyBroad,
    // Accounts with role "admin" used to change catalog settings without manage_catalog; Phase 0 removed that.
    lostCatalogAccess: !owner && !onRole && admin.role === 'admin' && !(admin.permissions || []).includes('manage_catalog'),
    usage30d: usage.map((u) => ({ module: u.module, action: u.action, coverage: u.coverage, count: u.count, lastAt: u.lastAt })),
    legacyBroadUses30d: legacyUses.reduce((sum, u) => sum + u.count, 0),
    activeSessions,
    migration: owner ? { status: 'owner' } : { status: onRole ? 'migrated' : admin.accessMigration?.status === 'migrated' ? 'reviewed' : admin.accessMigration?.status || 'pending', note: admin.accessMigration?.note || null, reviewedAt: admin.accessMigration?.reviewedAt || null },
    staff: details, // RBAC Phase 1: access model, role, department, extra permissions, invite state
  };
};

export const listAccounts = asyncHandler(async (req, res) => {
  const admins = await Admin.find().select('name email role avatar permissions isActive lastLogin accessMigration accessModel rbac employeeId mobile passwordSetAt disabled +passwordSetup').sort({ role: 1, name: 1 }).lean();
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const ids = admins.map((a) => a._id);
  const [usage, sessions] = await Promise.all([
    AdminLegacyUsage.aggregate([{ $match: { adminId: { $in: ids }, day: { $gte: since } } },
      { $group: { _id: { adminId: '$adminId', module: '$module', action: '$action', coverage: '$coverage' }, count: { $sum: '$count' }, lastAt: { $max: '$lastAt' } } }]),
    AdminSession.aggregate([{ $match: { adminId: { $in: ids }, revokedAt: null, expiresAt: { $gt: new Date() } } }, { $group: { _id: '$adminId', n: { $sum: 1 } } }]),
  ]);
  const usageBy = new Map(); for (const u of usage) { const k = String(u._id.adminId); if (!usageBy.has(k)) usageBy.set(k, []); usageBy.get(k).push({ ...u._id, count: u.count, lastAt: u.lastAt }); }
  const sessionsBy = new Map(sessions.map((s) => [String(s._id), s.n]));
  const details = await staff.staffDetails(admins);
  const rows = admins.map((a) => accountView(a, (usageBy.get(String(a._id)) || []).sort((x, y) => y.count - x.count), sessionsBy.get(String(a._id)) || 0, details.get(String(a._id))));
  return ok(res, { rows, pendingMigration: rows.filter((r) => r.migration.status === 'pending').length });
});

export const reviewAccount = asyncHandler(async (req, res) => {
  const adminId = oid(req.params.adminId, 'account');
  const note = String(req.body?.note ?? '').trim();
  if (note.length < 5 || note.length > 500) throw httpError(400, 'Write a review note (5–500 characters), e.g. which role this person should get in Phase 1');
  const target = await Admin.findById(adminId).select('role').lean();
  if (!target) throw httpError(404, 'Account not found');
  if (isSuperAdmin(target)) throw httpError(400, 'The Super Admin account is not migrated');
  const updated = await Admin.findByIdAndUpdate(adminId, { $set: { 'accessMigration.status': 'reviewed', 'accessMigration.note': note, 'accessMigration.reviewedAt': new Date(), 'accessMigration.reviewedBy': req.user._id } },
    { returnDocument: 'after', runValidators: true }).select('accessMigration').lean();
  void auditAccess(req, 'access.account_reviewed', { targetAdminId: adminId, detail: note.slice(0, 200) });
  return ok(res, updated.accessMigration, 'Review recorded. The account keeps its current access until its new role is approved (Phase 1).');
});

export const endAccountSessions = asyncHandler(async (req, res) => {
  const adminId = oid(req.params.adminId, 'account');
  const result = await endAllAdminSessions({ adminId, by: req.user._id });
  if (!result) throw httpError(404, 'Account not found');
  void auditAccess(req, 'access.sessions_ended', { targetAdminId: adminId, detail: `${result.ended} tracked session(s) ended; older untracked tokens also stop working` });
  const self = String(adminId) === String(req.user._id);
  return ok(res, { ...result, endedOwnSessions: self }, self ? 'All your sessions were ended, including this one. Sign in again.' : 'All sessions of this account were ended.');
});

export const listSessions = asyncHandler(async (req, res) => {
  const { limit, skip, page: p } = page(req);
  const filter = {};
  if (req.query.adminId) filter.adminId = oid(req.query.adminId, 'account');
  if (req.query.status !== 'all') Object.assign(filter, { revokedAt: null, expiresAt: { $gt: new Date() } });
  const [rows, total] = await Promise.all([
    AdminSession.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('adminId', 'name email role').lean(),
    AdminSession.countDocuments(filter),
  ]);
  return ok(res, rows.map((s) => ({ ...s, current: s._id === req.adminAccess?.sessionId })), '', { page: p, limit, total });
});

export const revokeSession = asyncHandler(async (req, res) => {
  const sessionId = String(req.params.sessionId || '');
  if (!/^[\w-]{8,64}$/.test(sessionId)) throw httpError(400, 'Invalid session');
  const session = await revokeAdminSession({ sessionId, by: req.user._id });
  if (!session) throw httpError(404, 'Session not found or already ended');
  void auditAccess(req, 'access.session_revoked', { targetAdminId: session.adminId, detail: `Session ${sessionId.slice(0, 8)}…` });
  return ok(res, session, 'Session ended.');
});

export const loginHistory = asyncHandler(async (req, res) => {
  const { limit, skip, page: p } = page(req);
  const filter = { category: 'auth' };
  if (req.query.adminId) filter.actorId = oid(req.query.adminId, 'account');
  if (req.query.outcome === 'failed') filter.outcome = 'failed';
  const [rows, total] = await Promise.all([
    AdminAuditLog.find(filter).sort({ at: -1 }).skip(skip).limit(limit).populate('actorId', 'name email role').lean(),
    AdminAuditLog.countDocuments(filter),
  ]);
  return ok(res, rows, '', { page: p, limit, total });
});

export const activityLog = asyncHandler(async (req, res) => {
  const { limit, skip, page: p } = page(req);
  const filter = { category: { $in: ['request', 'access'] } };
  if (req.query.adminId) filter.actorId = oid(req.query.adminId, 'account');
  if (req.query.module && ADMIN_MODULES[req.query.module]) filter.module = req.query.module;
  if (['success', 'denied', 'failed'].includes(req.query.outcome)) filter.outcome = req.query.outcome;
  if (req.query.coverage === 'legacy_broad') filter.coverage = 'legacy_broad';
  // kind=changes: leave out page views and own-account housekeeping (notification device registration, sign-out),
  // which otherwise bury the changes an owner actually wants to review.
  if (req.query.kind === 'changes') { filter.action = { $not: /\.view$/ }; filter.module = filter.module || { $ne: 'self' }; }
  const [rows, total] = await Promise.all([
    AdminAuditLog.find(filter).sort({ at: -1 }).skip(skip).limit(limit).populate('actorId', 'name email role').populate('targetAdminId', 'name email').lean(),
    AdminAuditLog.countDocuments(filter),
  ]);
  const labels = await recordLabels(rows);
  return ok(res, rows.map((r) => (r.recordId && labels.has(`${r.module}:${r.recordId}`) ? { ...r, recordLabel: labels.get(`${r.module}:${r.recordId}`) } : r)), '', { page: p, limit, total });
});

/** Readable names for the records an audit page mentions (seller store, product, order number, customer). Display only. */
const RECORD_LOOKUP = {
  sellers: ['Seller', 'businessName storeDetails.name', (d) => d.storeDetails?.name || d.businessName],
  products: ['Product', 'name', (d) => d.name],
  orders: ['Order', 'orderNo', (d) => (d.orderNo ? `Order ${d.orderNo}` : null)],
  customers: ['User', 'name phone', (d) => d.name || d.phone],
};
async function recordLabels(rows) {
  const labels = new Map();
  await Promise.all(Object.entries(RECORD_LOOKUP).map(async ([module, [model, fields, label]]) => {
    const ids = [...new Set(rows.filter((r) => r.module === module && mongoose.isValidObjectId(r.recordId)).map((r) => r.recordId))];
    if (!ids.length || !mongoose.models[model]) return;
    try {
      const docs = await mongoose.models[model].find({ _id: { $in: ids } }).select(fields).lean();
      for (const d of docs) { const text = label(d); if (text) labels.set(`${module}:${d._id}`, text); }
    } catch { /* names are a convenience; the id is still shown */ }
  }));
  return labels;
}

export const permissionCatalogue = asyncHandler(async (_req, res) => ok(res, {
  actions: ADMIN_ACTIONS,
  modules: Object.entries(ADMIN_MODULES).map(([key, m]) => ({ key, ...m })),
  rules: ROUTE_RULES.map((r) => ({ pattern: r.match.source, methods: r.methods || null, module: r.module || null, action: r.action || null, audience: r.audience || 'admin' })),
  legacyBroadModules: LEGACY_BROAD_MODULES,
}));

/* ------------------------------------------------------------------ RBAC Phase 1: departments, roles, staff --- */
// All Super Admin only (router-level requireSuperAdmin). Each service call writes its own audit entry.
const actorOf = (req) => ({ actor: req.user, meta: requestMeta(req) });

export const listDepartments = asyncHandler(async (_req, res) => ok(res, await staff.listDepartments()));
export const createDepartment = asyncHandler(async (req, res) => ok(res, await staff.createDepartment({ input: req.body, ...actorOf(req) }), 'Department created.'));
export const updateDepartment = asyncHandler(async (req, res) => ok(res, await staff.updateDepartment({ departmentId: req.params.departmentId, input: req.body, ...actorOf(req) }), 'Department saved.'));

export const listRoles = asyncHandler(async (_req, res) => ok(res, await staff.listRoles()));
export const createRole = asyncHandler(async (req, res) => ok(res, await staff.createRole({ input: req.body, ...actorOf(req) }), 'Role created.'));
export const updateRole = asyncHandler(async (req, res) => {
  const result = await staff.updateRole({ roleId: req.params.roleId, input: req.body, ...actorOf(req) });
  return ok(res, result, result.affectedStaff && (result.added.length || result.removed.length)
    ? `Role saved. ${result.affectedStaff} staff account(s) have the new permissions from their next action.` : 'Role saved.');
});

const linkMessage = (r, done) => (r.emailSent ? `${done} A set-password link was emailed; it expires ${new Date(r.linkExpiresAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}.`
  : `${done} The set-password email could not be sent: ${r.emailProblem} Use "Send password link" once email works.`);
export const createStaff = asyncHandler(async (req, res) => {
  const result = await staff.createStaff({ input: req.body, ...actorOf(req) });
  return ok(res, { _id: result._id, emailSent: result.emailSent, linkExpiresAt: result.linkExpiresAt }, linkMessage(result, 'Staff account created.'));
});
export const updateStaff = asyncHandler(async (req, res) => ok(res, await staff.updateStaff({ adminId: req.params.adminId, input: req.body, ...actorOf(req) }), 'Staff account saved. Changes apply from their next action.'));
export const uploadStaffAvatar = asyncHandler(async (req, res) => ok(res, await staff.updateAdminAvatar({ adminId: req.params.adminId, file: req.file, ...actorOf(req), self: false }), 'Profile picture updated.'));
export const deleteStaffAvatar = asyncHandler(async (req, res) => ok(res, await staff.removeAdminAvatar({ adminId: req.params.adminId, ...actorOf(req), self: false }), 'Profile picture removed.'));
export const disableStaff = asyncHandler(async (req, res) => {
  const result = await staff.disableStaff({ adminId: req.params.adminId, reason: req.body?.reason, ...actorOf(req) });
  return ok(res, result, 'Account disabled and signed out everywhere.');
});
export const enableStaff = asyncHandler(async (req, res) => ok(res, await staff.enableStaff({ adminId: req.params.adminId, ...actorOf(req) }), 'Account enabled. They can sign in again.'));
export const sendStaffPasswordLink = asyncHandler(async (req, res) => {
  const result = await staff.sendPasswordLink({ adminId: req.params.adminId, ...actorOf(req) });
  return ok(res, { purpose: result.purpose, emailSent: result.emailSent, linkExpiresAt: result.linkExpiresAt }, linkMessage(result, result.purpose === 'invite' ? 'New invite issued.' : 'Password reset issued.'));
});
export const previewMigration = asyncHandler(async (req, res) => ok(res, await staff.previewMigration({ adminId: req.params.adminId, input: req.body, actor: req.user })));
export const applyMigration = asyncHandler(async (req, res) => ok(res, await staff.applyMigration({ adminId: req.params.adminId, input: req.body, ...actorOf(req) }), 'Account moved to its role. Its access is now checked against the role.'));
export const revertMigration = asyncHandler(async (req, res) => ok(res, await staff.revertMigration({ adminId: req.params.adminId, reason: req.body?.reason, ...actorOf(req) }), 'Account moved back to its old access.'));

/* ------------------------------------------------------------------ RBAC Phase 2: data masking policy -------- */
export const getMaskingPolicy = asyncHandler(async (_req, res) => ok(res, await loadMaskingPolicy({ fresh: true })));
export const updateMaskingPolicy = asyncHandler(async (req, res) => ok(res, await saveMaskingPolicy({ input: req.body, ...actorOf(req) }), 'Data masking policy updated.'));

/* ------------------------------------------------------------------ RBAC Phase 4: security activity & config -- */
export const securityActivity = asyncHandler(async (req, res) => {
  const { limit, skip, page: p } = page(req);
  const filter = {
    $or: [
      { category: { $in: ['auth', 'security'] } },
      { action: { $in: ['access.staff_disabled', 'access.staff_enabled', 'access.session_revoked', 'access.sessions_ended', 'access.password_reset_sent', 'access.invite_resent'] } },
    ],
  };
  if (req.query.adminId) {
    const targetId = oid(req.query.adminId, 'account');
    filter.$and = [{ $or: [{ actorId: targetId }, { targetAdminId: targetId }] }];
  }
  if (['success', 'denied', 'failed'].includes(req.query.outcome)) filter.outcome = req.query.outcome;
  if (req.query.action) filter.action = String(req.query.action).trim();
  const [rows, total] = await Promise.all([
    AdminAuditLog.find(filter).sort({ at: -1 }).skip(skip).limit(limit).populate('actorId', 'name email role').populate('targetAdminId', 'name email').lean(),
    AdminAuditLog.countDocuments(filter),
  ]);
  return ok(res, rows, '', { page: p, limit, total });
});

export const getSecurityConfig = asyncHandler(async (_req, res) => ok(res, await loadSecurityConfig({ fresh: true })));
export const updateSecurityConfig = asyncHandler(async (req, res) => ok(res, await saveSecurityConfig({ input: req.body, ...actorOf(req) }), 'Session & security alert settings saved.'));
