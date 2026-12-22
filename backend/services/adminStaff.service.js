import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import AdminRole from '../models/AdminRole.js';
import AdminDepartment from '../models/AdminDepartment.js';
import { httpError } from '../utils/response.js';
import { ADMIN_ACTIONS, ADMIN_MODULES, LEGACY_BROAD_MODULES, explicitModulesFor, isSuperAdmin } from '../constants/adminPermissions.js';
import { DEFAULT_DEPARTMENTS, GRANTABLE_MODULES, MASKING_FIELD_LABELS, RECORD_SCOPES, ROLE_LEVELS, ROLE_TEMPLATES, isGrantablePermission, isSensitivePermission } from '../constants/adminRoleTemplates.js';
import { MASKING_FIELDS } from '../models/AdminMaskingPolicy.js';
import { ASSIGNABLE_MODULES } from '../models/RecordAssignment.js';
import { activeExtraGrants, derivedLegacyTags, permissionSetFor } from './adminRbac.service.js';
import { endAllAdminSessions, writeAudit } from './adminSecurity.service.js';
import { sendAdminPasswordEmail } from './adminAccessEmail.service.js';
import { getSecurityConfig, sendAdminSecurityAlert } from './adminSecurityAlert.service.js';
import { storeUpload, removeByReference } from './media.service.js';

/**
 * RBAC Phase 1 — departments, roles and staff accounts. Every function here is reached only through
 * /api/admin/access (Super Admin only). Every change is written to the append-only admin audit log with a summary
 * of what it was before and after. Nothing is deleted: departments and roles are disabled, staff accounts are
 * disabled (which also ends all their sessions at once).
 *
 * Guards that hold whatever the screen sends:
 *   - Super Admin accounts are never created, changed or disabled here, and nobody changes their own account;
 *   - Access & Security permissions cannot be put in a role or granted (Super Admin only in this phase);
 *   - an existing (legacy) account keeps its access until the Super Admin moves it to a role, and any permission
 *     the move would add beyond what it reaches today must be confirmed explicitly — never granted silently.
 */

const DAY = 24 * 60 * 60 * 1000;
const MAX_EXTRA_GRANTS = 30;
const MAX_GRANT_DAYS = 366;
const inviteHours = () => Math.min(Math.max(Number(process.env.ADMIN_INVITE_TTL_HOURS) || 48, 1), 168);
const resetHours = () => Math.min(Math.max(Number(process.env.ADMIN_RESET_TTL_HOURS) || 2, 1), 48);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

const oid = (value, label) => {
  if (!mongoose.isValidObjectId(value)) throw httpError(400, `Invalid ${label}`);
  return new mongoose.Types.ObjectId(String(value));
};
const text = (value, { label, min = 0, max }) => {
  const out = String(value ?? '').trim();
  if (out.length < min) throw httpError(400, min > 1 ? `${label} must be at least ${min} characters` : `${label} is required`);
  if (max && out.length > max) throw httpError(400, `${label} must be ${max} characters or fewer`);
  return out;
};
const slug = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'r_$1').slice(0, 32) || 'item';
const uniqueCode = async (Model, name) => {
  const base = slug(name);
  for (let i = 0; i < 50; i += 1) {
    const code = i ? `${base}_${i + 1}` : base;
    if (!(await Model.exists({ code }))) return code;
  }
  return `${base}_${crypto.randomBytes(3).toString('hex')}`;
};
const duplicateName = (error, what) => {
  if (error?.code === 11000) throw httpError(409, `A ${what} with this name already exists`);
  throw error;
};

/** One audit entry for an Access & Security change. */
const audit = (actor, meta, action, { target, detail, before, after, recordId } = {}) => writeAudit({
  actorId: actor?._id, actorRole: actor?.role || 'system', category: 'access', action, outcome: 'success', status: 200,
  ...(target ? { targetAdminId: target } : {}), ...(recordId ? { recordId: String(recordId) } : {}),
  ...(detail ? { detail: String(detail).slice(0, 500) } : {}), ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}),
  ...(meta || {}),
});

/* ------------------------------------------------------------------ defaults (the guide) ---------------------- */

/**
 * Writes the guide's 8 departments and 17 role templates (16 + Reporting Manager) once. Insert-only: an edited or disabled record is never
 * touched again, and a name the Super Admin already used is skipped.
 */
export const ensureDefaults = async () => {
  const [departments, templates] = await Promise.all([
    AdminDepartment.countDocuments({ isDefault: true }), AdminRole.countDocuments({ templateCode: { $ne: null } }),
  ]);
  if (departments >= DEFAULT_DEPARTMENTS.length && templates >= ROLE_TEMPLATES.length) return;
  for (const d of DEFAULT_DEPARTMENTS) {
    await AdminDepartment.updateOne({ code: d.code }, { $setOnInsert: { ...d, isDefault: true, status: 'active' } }, { upsert: true }).catch((e) => { if (e.code !== 11000) throw e; });
  }
  const byCode = new Map((await AdminDepartment.find({ code: { $in: DEFAULT_DEPARTMENTS.map((d) => d.code) } }).select('code').lean()).map((d) => [d.code, d._id]));
  for (const t of ROLE_TEMPLATES) {
    await AdminRole.updateOne({ code: t.code }, {
      $setOnInsert: { code: t.code, name: t.name, description: t.description, level: t.level, permissions: t.permissions,
        recordScopes: t.recordScopes || {}, unmaskedFields: t.unmaskedFields || [],
        departmentId: t.department ? byCode.get(t.department) || null : null,
        status: 'active', templateCode: t.code, version: 1 },
    }, { upsert: true }).catch((e) => { if (e.code !== 11000) throw e; });
  }
};

/* ------------------------------------------------------------------ departments ------------------------------- */

const departmentView = (d, counts = {}) => ({
  _id: d._id, code: d.code, name: d.name, description: d.description, parentId: d.parentId || null, status: d.status, isDefault: Boolean(d.isDefault),
  roles: counts.roles?.get(String(d._id)) || 0, staff: counts.staff?.get(String(d._id)) || 0,
  roleList: counts.roleList?.get(String(d._id)) || [],
  staffList: counts.staffList?.get(String(d._id)) || [],
  updatedAt: d.updatedAt,
});

const countBy = async (Model, field, match = {}) => new Map((await Model.aggregate([{ $match: { [field]: { $ne: null }, ...match } }, { $group: { _id: `$${field}`, n: { $sum: 1 } } }]))
  .map((r) => [String(r._id), r.n]));

export const listDepartments = async () => {
  await ensureDefaults();
  const [rows, roles, staff, allRoles, allStaff] = await Promise.all([
    AdminDepartment.find().sort({ status: 1, name: 1 }).lean(),
    countBy(AdminRole, 'departmentId', { status: 'active' }),
    countBy(Admin, 'rbac.departmentId', { accessModel: 'rbac', isActive: true }),
    AdminRole.find({ departmentId: { $ne: null } }).select('_id name level status departmentId').sort({ name: 1 }).lean(),
    Admin.find({ accessModel: 'rbac', 'rbac.departmentId': { $ne: null } }).select('_id name email employeeId isActive rbac').sort({ name: 1 }).lean(),
  ]);
  const roleById = new Map(allRoles.map((r) => [String(r._id), r]));
  const roleList = new Map();
  for (const r of allRoles) {
    const k = String(r.departmentId);
    if (!roleList.has(k)) roleList.set(k, []);
    roleList.get(k).push({ _id: r._id, name: r.name, level: r.level, status: r.status });
  }
  const staffList = new Map();
  for (const s of allStaff) {
    const k = String(s.rbac.departmentId);
    if (!staffList.has(k)) staffList.set(k, []);
    const r = s.rbac?.roleId ? roleById.get(String(s.rbac.roleId)) : null;
    staffList.get(k).push({ _id: s._id, name: s.name, email: s.email, employeeId: s.employeeId || '', isActive: s.isActive, roleName: r?.name || null });
  }
  return rows.map((d) => departmentView(d, { roles, staff, roleList, staffList }));
};

const parseParent = async (value, selfId) => {
  if (value === null || value === undefined || value === '') return null;
  const parentId = oid(value, 'reporting department');
  if (selfId && String(parentId) === String(selfId)) throw httpError(400, 'A department cannot report to itself');
  // Walk up from the new parent: reaching this department again would be a loop.
  let cursor = parentId;
  for (let depth = 0; cursor && depth < 20; depth += 1) {
    const node = await AdminDepartment.findById(cursor).select('parentId status').lean();
    if (!node) throw httpError(400, 'Reporting department not found');
    if (depth === 0 && node.status !== 'active') throw httpError(400, 'The reporting department is disabled');
    if (selfId && node.parentId && String(node.parentId) === String(selfId)) throw httpError(400, 'That would make the reporting lines go in a circle');
    cursor = node.parentId;
  }
  return parentId;
};

export const createDepartment = async ({ input, actor, meta }) => {
  const name = text(input?.name, { label: 'Department name', min: 2, max: 60 });
  const description = text(input?.description, { label: 'Description', max: 300 });
  const parentId = await parseParent(input?.parentId);
  const doc = await AdminDepartment.create({ code: await uniqueCode(AdminDepartment, name), name, description, parentId, createdBy: actor._id, updatedBy: actor._id }).catch((e) => duplicateName(e, 'department'));
  void audit(actor, meta, 'access.department_created', { recordId: doc._id, detail: `Department "${name}" created`, after: { name, description, parentId } });
  return departmentView(doc.toObject());
};

export const updateDepartment = async ({ departmentId, input, actor, meta }) => {
  const id = oid(departmentId, 'department');
  const current = await AdminDepartment.findById(id).lean();
  if (!current) throw httpError(404, 'Department not found');
  const set = { updatedBy: actor._id };
  if (input?.name !== undefined) set.name = text(input.name, { label: 'Department name', min: 2, max: 60 });
  if (input?.description !== undefined) set.description = text(input.description, { label: 'Description', max: 300 });
  if (input?.parentId !== undefined) set.parentId = await parseParent(input.parentId, id);
  if (input?.status !== undefined) {
    if (!['active', 'disabled'].includes(input.status)) throw httpError(400, 'Status must be active or disabled');
    if (input.status === 'disabled' && current.status !== 'disabled') {
      const [staff, roles] = await Promise.all([
        Admin.countDocuments({ accessModel: 'rbac', isActive: true, 'rbac.departmentId': id }),
        AdminRole.countDocuments({ status: 'active', departmentId: id }),
      ]);
      if (staff || roles) throw httpError(409, `Move its ${staff} active staff account(s) and disable or move its ${roles} active role(s) first`);
    }
    set.status = input.status;
  }
  const updated = await AdminDepartment.findByIdAndUpdate(id, { $set: set }, { returnDocument: 'after', runValidators: true }).lean().catch((e) => duplicateName(e, 'department'));
  const pick = (d) => ({ name: d.name, description: d.description, parentId: d.parentId || null, status: d.status });
  void audit(actor, meta, set.status === 'disabled' && current.status !== 'disabled' ? 'access.department_disabled' : 'access.department_updated',
    { recordId: id, detail: `Department "${updated.name}" updated`, before: pick(current), after: pick(updated) });
  return departmentView(updated);
};

/* ------------------------------------------------------------------ roles ------------------------------------- */

const toPlainMap = (val) => (val instanceof Map ? Object.fromEntries(val.entries()) : (val && typeof val === 'object' ? val : {}));
const roleView = (r, holders = new Map(), departments = new Map()) => ({
  _id: r._id, code: r.code, name: r.name, description: r.description, level: r.level, levelLabel: ROLE_LEVELS[r.level] || r.level,
  departmentId: r.departmentId || null, department: r.departmentId ? departments.get(String(r.departmentId)) || null : null,
  permissions: [...(r.permissions || [])].sort(), sensitive: (r.permissions || []).filter(isSensitivePermission).sort(),
  recordScopes: toPlainMap(r.recordScopes),
  unmaskedFields: [...(r.unmaskedFields || [])].sort(),
  status: r.status, templateCode: r.templateCode || null, version: r.version, holders: holders.get(String(r._id)) || 0, updatedAt: r.updatedAt,
});

/** Modules, actions, levels and the guide's templates, for the permission grid. */
export const roleCatalogue = () => ({
  actions: ADMIN_ACTIONS,
  modules: GRANTABLE_MODULES.map((key) => ({ key, label: ADMIN_MODULES[key].label })),
  levels: Object.entries(ROLE_LEVELS).map(([value, label]) => ({ value, label })),
  recordScopes: Object.entries(RECORD_SCOPES).map(([value, label]) => ({ value, label })),
  assignableModules: ASSIGNABLE_MODULES,
  maskingFields: MASKING_FIELDS.map((key) => ({ key, label: MASKING_FIELD_LABELS[key] || key })),
  sensitive: GRANTABLE_MODULES.flatMap((m) => ADMIN_ACTIONS.map((a) => `${m}.${a}`)).filter(isSensitivePermission),
  templates: ROLE_TEMPLATES.map((t) => ({ code: t.code, name: t.name, level: t.level, department: t.department, permissions: t.permissions, recordScopes: t.recordScopes || {}, unmaskedFields: t.unmaskedFields || [] })),
  notGrantable: [{ module: 'access', reason: 'Access & Security stays with the Super Admin in this phase' }],
});

export const listRoles = async () => {
  await ensureDefaults();
  const [roles, holders, departments] = await Promise.all([
    AdminRole.find().sort({ status: 1, name: 1 }).lean(),
    countBy(Admin, 'rbac.roleId', { accessModel: 'rbac', isActive: true }),
    AdminDepartment.find().select('name status').lean(),
  ]);
  const deptMap = new Map(departments.map((d) => [String(d._id), { _id: d._id, name: d.name, status: d.status }]));
  return { rows: roles.map((r) => roleView(r, holders, deptMap)), catalogue: roleCatalogue() };
};

const parsePermissions = (value) => {
  if (!Array.isArray(value)) throw httpError(400, 'Permissions must be a list');
  const list = [...new Set(value.map((p) => String(p).trim()).filter(Boolean))];
  if (list.some((p) => p.startsWith('access.'))) throw httpError(400, 'Access & Security permissions stay with the Super Admin in this phase');
  const bad = list.filter((p) => !isGrantablePermission(p));
  if (bad.length) throw httpError(400, `Unknown permission(s): ${bad.slice(0, 5).join(', ')}`);
  return list.sort();
};
const parseRecordScopes = (value) => {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw httpError(400, 'Record scopes must be an object');
  const out = {};
  for (const [mod, scope] of Object.entries(value)) {
    if (!ASSIGNABLE_MODULES.includes(mod)) throw httpError(400, `Unsupported record scope module: ${mod}`);
    if (!RECORD_SCOPES[scope]) throw httpError(400, `Invalid record scope "${scope}" for ${mod}`);
    out[mod] = scope;
  }
  return out;
};
const parseUnmaskedFields = (value) => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw httpError(400, 'Unmasked fields must be a list');
  const out = [...new Set(value.map((f) => String(f).trim()).filter(Boolean))];
  const bad = out.filter((f) => !MASKING_FIELDS.includes(f));
  if (bad.length) throw httpError(400, `Unknown masking field(s): ${bad.join(', ')}`);
  return out.sort();
};
const activeDepartment = async (value, { required = false } = {}) => {
  if (value === null || value === undefined || value === '') {
    if (required) throw httpError(400, 'Choose a department');
    return null;
  }
  const id = oid(value, 'department');
  const d = await AdminDepartment.findById(id).select('status name').lean();
  if (!d) throw httpError(400, 'Department not found');
  if (d.status !== 'active') throw httpError(400, `The ${d.name} department is disabled`);
  return id;
};

/** After a role's permissions change, refresh the stored old permission tags of everyone holding it. */
const refreshHolders = async (roleId) => {
  const [role, holders] = await Promise.all([
    AdminRole.findById(roleId).lean(),
    Admin.find({ accessModel: 'rbac', 'rbac.roleId': roleId }).select('rbac permissions').lean(),
  ]);
  for (const h of holders) await Admin.updateOne({ _id: h._id }, { $set: { permissions: derivedLegacyTags(permissionSetFor(h, role)) } });
  return holders.length;
};

export const createRole = async ({ input, actor, meta }) => {
  const name = text(input?.name, { label: 'Role name', min: 2, max: 60 });
  const description = text(input?.description, { label: 'Description', max: 400 });
  if (!ROLE_LEVELS[input?.level]) throw httpError(400, 'Choose the role level');
  const departmentId = await activeDepartment(input?.departmentId);
  const permissions = parsePermissions(input?.permissions ?? []);
  const recordScopes = parseRecordScopes(input?.recordScopes ?? {});
  const unmaskedFields = parseUnmaskedFields(input?.unmaskedFields ?? []);
  const doc = await AdminRole.create({ code: await uniqueCode(AdminRole, name), name, description, level: input.level, departmentId, permissions, recordScopes, unmaskedFields, createdBy: actor._id, updatedBy: actor._id })
    .catch((e) => duplicateName(e, 'role'));
  void audit(actor, meta, 'access.role_created', { recordId: doc._id, detail: `Role "${name}" created with ${permissions.length} permission(s)`, after: { name, level: input.level, departmentId, permissions, recordScopes, unmaskedFields } });
  return roleView(doc.toObject());
};

export const updateRole = async ({ roleId, input, actor, meta }) => {
  const id = oid(roleId, 'role');
  const current = await AdminRole.findById(id).lean();
  if (!current) throw httpError(404, 'Role not found');
  const set = { updatedBy: actor._id };
  if (input?.name !== undefined) set.name = text(input.name, { label: 'Role name', min: 2, max: 60 });
  if (input?.description !== undefined) set.description = text(input.description, { label: 'Description', max: 400 });
  if (input?.level !== undefined) { if (!ROLE_LEVELS[input.level]) throw httpError(400, 'Choose the role level'); set.level = input.level; }
  if (input?.departmentId !== undefined) set.departmentId = await activeDepartment(input.departmentId);
  if (input?.permissions !== undefined) set.permissions = parsePermissions(input.permissions);
  if (input?.recordScopes !== undefined) set.recordScopes = parseRecordScopes(input.recordScopes);
  if (input?.unmaskedFields !== undefined) set.unmaskedFields = parseUnmaskedFields(input.unmaskedFields);
  const holders = await Admin.countDocuments({ accessModel: 'rbac', isActive: true, 'rbac.roleId': id });
  if (input?.status !== undefined) {
    if (!['active', 'disabled'].includes(input.status)) throw httpError(400, 'Status must be active or disabled');
    if (input.status === 'disabled' && current.status !== 'disabled' && holders) throw httpError(409, `${holders} active staff account(s) hold this role. Give them another role first.`);
    set.status = input.status;
  }
  // A department change must not leave holders in a department the role no longer belongs to.
  if (set.departmentId && String(set.departmentId) !== String(current.departmentId || '')) {
    const outside = await Admin.countDocuments({ accessModel: 'rbac', 'rbac.roleId': id, 'rbac.departmentId': { $ne: set.departmentId } });
    if (outside) throw httpError(409, `${outside} staff account(s) holding this role are in another department. Move them first.`);
  }
  const permissionsChanged = set.permissions && set.permissions.join() !== [...(current.permissions || [])].sort().join();
  const updated = await AdminRole.findByIdAndUpdate(id, { $set: set, $inc: { version: 1 } }, { returnDocument: 'after', runValidators: true }).lean().catch((e) => duplicateName(e, 'role'));
  if (permissionsChanged || set.status) await refreshHolders(id);
  const before = new Set(current.permissions || []); const after = new Set(updated.permissions || []);
  const added = [...after].filter((p) => !before.has(p)); const removed = [...before].filter((p) => !after.has(p));
  void audit(actor, meta, set.status === 'disabled' && current.status !== 'disabled' ? 'access.role_disabled' : permissionsChanged ? 'access.role_permissions_changed' : 'access.role_updated', {
    recordId: id,
    detail: `Role "${updated.name}" v${updated.version}${permissionsChanged ? `: +${added.length} / −${removed.length} permission(s), ${holders} holder(s) affected` : ''}`,
    before: { name: current.name, level: current.level, departmentId: current.departmentId || null, status: current.status, permissions: [...before].sort() },
    after: { name: updated.name, level: updated.level, departmentId: updated.departmentId || null, status: updated.status, permissions: [...after].sort(), added, removed },
  });
  return { role: roleView(updated), affectedStaff: holders, added, removed };
};

/* ------------------------------------------------------------------ staff ------------------------------------- */

const parseExtraGrants = (value, { existing = [], actor, role }) => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw httpError(400, 'Extra permissions must be a list');
  if (value.length > MAX_EXTRA_GRANTS) throw httpError(400, `At most ${MAX_EXTRA_GRANTS} extra permissions`);
  const now = Date.now();
  const seen = new Set();
  const inRole = new Set(role?.permissions || []);
  return value.map((g) => {
    const permission = String(g?.permission || '').trim();
    if (permission.startsWith('access.')) throw httpError(400, 'Access & Security permissions stay with the Super Admin in this phase');
    if (!isGrantablePermission(permission)) throw httpError(400, `Unknown permission: ${permission || '(empty)'}`);
    if (seen.has(permission)) throw httpError(400, `${permission} is listed twice`);
    if (inRole.has(permission)) throw httpError(400, `${permission} is already part of the role`);
    seen.add(permission);
    const expiresAt = new Date(g?.expiresAt);
    if (Number.isNaN(expiresAt.getTime())) throw httpError(400, `Choose when ${permission} expires`);
    if (expiresAt.getTime() <= now) throw httpError(400, `${permission}: the expiry must be in the future`);
    if (expiresAt.getTime() > now + MAX_GRANT_DAYS * DAY) throw httpError(400, `${permission}: extra permissions can last at most one year; put lasting access in the role`);
    const note = String(g?.note ?? '').trim().slice(0, 200);
    // An unchanged grant keeps who gave it and when.
    const kept = existing.find((e) => e.permission === permission && new Date(e.expiresAt).getTime() === expiresAt.getTime());
    return kept ? { permission, expiresAt, grantedBy: kept.grantedBy, grantedAt: kept.grantedAt, note } : { permission, expiresAt, grantedBy: actor._id, grantedAt: new Date(), note };
  });
};

/** Role must be active, and (when the role belongs to a department) the staff member must be in that department. */
const resolveAssignment = async ({ roleId, departmentId, fallbackDepartmentId }) => {
  const role = await AdminRole.findById(oid(roleId, 'role')).lean();
  if (!role) throw httpError(400, 'Role not found');
  if (role.status !== 'active') throw httpError(400, `The role "${role.name}" is disabled`);
  const department = await activeDepartment(departmentId ?? role.departmentId ?? fallbackDepartmentId, { required: true });
  if (role.departmentId && String(role.departmentId) !== String(department)) throw httpError(400, `"${role.name}" belongs to another department. Choose that department or another role.`);
  return { role, departmentId: department };
};

/** A target account the Super Admin may manage here: exists, is not a Super Admin, is not the actor. */
const manageable = async (adminId, actor, select = '') => {
  const id = oid(adminId, 'account');
  if (String(id) === String(actor._id)) throw httpError(403, 'You cannot change your own account here');
  const target = await Admin.findById(id).select(`name email role isActive accessModel rbac permissions accessMigration passwordSetAt ${select}`.trim());
  if (!target) throw httpError(404, 'Account not found');
  if (isSuperAdmin(target)) throw httpError(403, 'Super Admin accounts are not managed here');
  return target;
};

const summary = (admin, role, department) => ({
  role: role ? role.name : null, department: department ? department.name : null,
  reportsTo: admin.rbac?.reportsTo || null,
  extraGrants: (admin.rbac?.extraGrants || []).map((g) => ({ permission: g.permission, expiresAt: g.expiresAt })),
  permissions: role || admin.rbac?.extraGrants?.length ? [...permissionSetFor(admin, role)].sort() : undefined,
});

/** Issue a set-password link and email it. The token is never returned. */
const issuePasswordLink = async (admin, purpose) => {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + (purpose === 'invite' ? inviteHours() : resetHours()) * 3600000);
  await Admin.updateOne({ _id: admin._id }, { $set: { passwordSetup: { tokenHash: sha256(token), purpose, expiresAt, sentAt: new Date() } } });
  const mail = await sendAdminPasswordEmail({ to: admin.email, name: admin.name, token, purpose, expiresAt });
  return { emailSent: mail.sent, emailProblem: mail.sent ? null : mail.reason, linkExpiresAt: expiresAt };
};

export const createStaff = async ({ input, actor, meta }) => {
  const name = text(input?.name, { label: 'Name', min: 2, max: 80 });
  const email = text(input?.email, { label: 'Email', min: 1, max: 120 }).toLowerCase();
  if (!EMAIL.test(email)) throw httpError(400, 'Enter a valid email address');
  const mobile = text(input?.mobile, { label: 'Mobile', max: 15 });
  if (mobile && !/^\+?\d{10,14}$/.test(mobile)) throw httpError(400, 'Enter a valid mobile number');
  const employeeId = text(input?.employeeId, { label: 'Employee ID', max: 40 });
  if (await Admin.exists({ email })) throw httpError(409, 'An admin account with this email already exists');
  const { role, departmentId } = await resolveAssignment(input || {});
  const extraGrants = parseExtraGrants(input?.extraGrants ?? [], { actor, role });
  const recordScopes = input?.recordScopes !== undefined ? parseRecordScopes(input.recordScopes) : undefined;
  const unmaskedFields = input?.unmaskedFields !== undefined ? parseUnmaskedFields(input.unmaskedFields) : undefined;
  const draft = { rbac: { extraGrants } };
  const admin = await Admin.create({
    name, email, mobile: mobile || undefined, employeeId: employeeId || undefined,
    // Nobody knows this password: the person chooses their own through the emailed link.
    password: crypto.randomBytes(48).toString('base64url'),
    role: 'admin', isActive: true, accessModel: 'rbac',
    rbac: { roleId: role._id, departmentId, extraGrants, ...(recordScopes ? { recordScopes } : {}), ...(unmaskedFields ? { unmaskedFields } : {}) },
    permissions: derivedLegacyTags(permissionSetFor(draft, role)), createdBy: actor._id,
    accessMigration: { status: 'migrated', note: 'Created on a role', migratedAt: new Date(), migratedBy: actor._id },
  }).catch((e) => { if (e.code === 11000) throw httpError(409, 'An admin account with this email already exists'); throw e; });
  const link = await issuePasswordLink(admin, 'invite');
  const department = await AdminDepartment.findById(departmentId).select('name').lean();
  void audit(actor, meta, 'access.staff_created', { target: admin._id, detail: `${name} (${email}) created as ${role.name}${link.emailSent ? '; set-password email sent' : '; set-password email NOT sent'}`,
    after: { email, ...summary(admin, role, department) } });
  return { _id: admin._id, ...link };
};

export const updateStaff = async ({ adminId, input, actor, meta }) => {
  const target = await manageable(adminId, actor, 'mobile employeeId');
  if (target.accessModel !== 'rbac') throw httpError(409, 'This account still has its old access. Move it to a role first (Staff → Move to a role).');
  const [oldRole, oldDept] = await Promise.all([
    target.rbac?.roleId ? AdminRole.findById(target.rbac.roleId).lean() : null,
    target.rbac?.departmentId ? AdminDepartment.findById(target.rbac.departmentId).select('name').lean() : null,
  ]);
  const before = summary(target, oldRole, oldDept);
  const set = {};
  const oldReportsTo = target.rbac?.reportsTo || null;
  if (input?.name !== undefined) set.name = text(input.name, { label: 'Name', min: 2, max: 80 });
  if (input?.mobile !== undefined) {
    const mobile = text(input.mobile, { label: 'Mobile', max: 15 });
    if (mobile && !/^\+?\d{10,14}$/.test(mobile)) throw httpError(400, 'Enter a valid mobile number');
    set.mobile = mobile || null;
  }
  if (input?.employeeId !== undefined) set.employeeId = text(input.employeeId, { label: 'Employee ID', max: 40 }) || null;
  if (input?.reportsTo !== undefined) {
    if (input.reportsTo === null || input.reportsTo === '') set['rbac.reportsTo'] = null;
    else {
      const managerId = oid(input.reportsTo, 'reporting manager');
      if (String(managerId) === String(target._id)) throw httpError(400, 'A staff member cannot report to themselves');
      const manager = await Admin.findOne({ _id: managerId, isActive: true }).select('_id rbac.reportsTo').lean();
      if (!manager) throw httpError(400, 'Reporting manager must be an active admin account');
      let cursor = manager; const seen = new Set([String(target._id)]);
      while (cursor) {
        const key = String(cursor._id);
        if (seen.has(key)) throw httpError(400, 'Reporting manager assignment would create a circular chain');
        seen.add(key);
        cursor = cursor.rbac?.reportsTo ? await Admin.findById(cursor.rbac.reportsTo).select('_id rbac.reportsTo').lean() : null;
      }
      set['rbac.reportsTo'] = managerId;
    }
  }
  let role = oldRole;
  let departmentId = target.rbac?.departmentId;
  if (input?.roleId !== undefined || input?.departmentId !== undefined) {
    ({ role, departmentId } = await resolveAssignment({ roleId: input.roleId ?? target.rbac?.roleId, departmentId: input.departmentId, fallbackDepartmentId: target.rbac?.departmentId }));
    set['rbac.roleId'] = role._id; set['rbac.departmentId'] = departmentId;
  }
  let extraGrants = target.rbac?.extraGrants || [];
  if (input?.extraGrants !== undefined) { extraGrants = parseExtraGrants(input.extraGrants, { existing: extraGrants, actor, role }); set['rbac.extraGrants'] = extraGrants; }
  else if (role && extraGrants.some((g) => (role.permissions || []).includes(g.permission))) {
    // The new role already includes an extra permission: drop the duplicate rather than keep a redundant grant.
    extraGrants = extraGrants.filter((g) => !(role.permissions || []).includes(g.permission)); set['rbac.extraGrants'] = extraGrants;
  }
  if (input?.recordScopes !== undefined) set['rbac.recordScopes'] = parseRecordScopes(input.recordScopes);
  if (input?.unmaskedFields !== undefined) set['rbac.unmaskedFields'] = parseUnmaskedFields(input.unmaskedFields);
  const next = { rbac: { extraGrants } };
  set.permissions = derivedLegacyTags(permissionSetFor(next, role));
  const updated = await Admin.findByIdAndUpdate(target._id, { $set: set }, { returnDocument: 'after', runValidators: true }).select('name email rbac').lean();
  if (input?.reportsTo !== undefined) {
    await writeAudit({ actorId: actor._id, actorRole: actor.role, category: 'approval', action: 'approval.reporting_manager_changed', outcome: 'success', status: 200, targetAdminId: target._id,
      detail: `${updated.name} reporting manager changed`, before: { reportsTo: oldReportsTo }, after: { reportsTo: updated.rbac?.reportsTo || null }, ...(meta || {}) }, { throwOnError: true });
  }
  const dept = await AdminDepartment.findById(departmentId).select('name').lean();
  const after = summary(updated, role, dept);
  const roleChanged = String(oldRole?._id || '') !== String(role?._id || '');
  const lost = (before.permissions || []).filter((p) => !(after.permissions || []).includes(p));
  const gained = (after.permissions || []).filter((p) => !(before.permissions || []).includes(p));
  void audit(actor, meta, roleChanged ? 'access.staff_role_changed' : gained.length || lost.length ? 'access.staff_permissions_changed' : 'access.staff_updated', {
    target: target._id, detail: `${updated.name}: ${roleChanged ? `role ${before.role || '—'} → ${after.role}; ` : ''}+${gained.length} / −${lost.length} permission(s)`,
    before, after: { ...after, gained, lost },
  });
  return { gained, lost };
};

export const disableStaff = async ({ adminId, reason, actor, meta }) => {
  const why = text(reason, { label: 'Reason', min: 5, max: 300 });
  const target = await manageable(adminId, actor);
  if (!target.isActive) throw httpError(409, 'This account is already disabled');
  await Admin.updateOne({ _id: target._id }, { $set: { isActive: false, disabled: { at: new Date(), by: actor._id, reason: why } }, $unset: { passwordSetup: 1 } });
  const ended = await endAllAdminSessions({ adminId: target._id, by: actor._id, reason: 'account_disabled' });
  const approval = await import('./approval.service.js');
  await approval.reassignUnavailableApprovers({ adminIds: [target._id], reason: 'Approver disabled' });
  void audit(actor, meta, 'access.staff_disabled', { target: target._id, detail: `${target.name} disabled: ${why}. ${ended?.ended || 0} session(s) ended; older tokens stop working too.`,
    reason: why, before: { isActive: true }, after: { isActive: false, reason: why } });
  void (async () => {
    const secCfg = await getSecurityConfig();
    if (secCfg.loginAlertsEnabled && secCfg.alertOnAccountDisable) {
      await sendAdminSecurityAlert({
        to: target.email,
        name: target.name,
        subject: 'Your Bulkimart Admin account has been disabled',
        heading: 'Account disabled',
        intro: 'Your Bulkimart Admin account was disabled by the Super Admin and all active sessions have been signed out.',
        rows: [['Reason', why], ['Time (IST)', new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })]],
      });
    }
  })();
  return { sessionsEnded: ended?.ended || 0 };
};

export const enableStaff = async ({ adminId, actor, meta }) => {
  const target = await manageable(adminId, actor);
  if (target.isActive) throw httpError(409, 'This account is already active');
  if (target.accessModel === 'rbac') {
    const role = target.rbac?.roleId ? await AdminRole.findById(target.rbac.roleId).select('status name').lean() : null;
    if (!role || role.status !== 'active') throw httpError(409, 'Give this account an active role before enabling it');
  }
  await Admin.updateOne({ _id: target._id }, { $set: { isActive: true }, $unset: { disabled: 1 } });
  void audit(actor, meta, 'access.staff_enabled', { target: target._id, detail: `${target.name} enabled`, before: { isActive: false }, after: { isActive: true } });
  return { enabled: true };
};

export const sendPasswordLink = async ({ adminId, actor, meta }) => {
  const target = await manageable(adminId, actor);
  if (!target.isActive) throw httpError(409, 'Enable the account first');
  const purpose = target.passwordSetAt || target.accessModel !== 'rbac' || target.accessMigration?.legacyPermissions ? 'reset' : 'invite';
  const link = await issuePasswordLink(target, purpose);
  void audit(actor, meta, purpose === 'invite' ? 'access.invite_resent' : 'access.password_reset_sent', { target: target._id,
    detail: `${purpose === 'invite' ? 'Set-password' : 'Password reset'} link ${link.emailSent ? 'emailed' : 'NOT emailed'} to ${target.name}` });
  return { purpose, ...link };
};

export const updateAdminAvatar = async ({ adminId, file, actor, meta, self = false }) => {
  if (!file?.buffer) throw httpError(400, 'Choose a JPEG, PNG or WebP image to upload');
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
    throw httpError(400, 'Profile picture must be a JPEG, PNG or WebP image.');
  }
  const id = oid(adminId, 'account');
  if (self && String(id) !== String(actor._id)) {
    throw httpError(403, 'You can only change your own profile picture here');
  }
  const target = await Admin.findById(id).select('name email role avatar isActive').lean();
  if (!target) throw httpError(404, 'Account not found');
  if (!self && !isSuperAdmin(actor)) {
    throw httpError(403, 'Only the Super Admin can change another staff member’s profile picture');
  }
  if (!self && isSuperAdmin(target) && String(target._id) !== String(actor._id)) {
    throw httpError(403, 'Super Admin accounts are not managed here');
  }
  const { reference } = await storeUpload({
    source: { buffer: file.buffer },
    category: 'admin.avatar',
    owner: { id: actor._id, role: 'admin' },
    originalName: file.originalname,
    declaredMime: file.mimetype,
  });
  await Admin.updateOne({ _id: target._id }, { $set: { avatar: reference } });
  if (target.avatar && target.avatar !== reference) {
    await removeByReference(target.avatar).catch(() => {});
  }
  void audit(actor, meta, 'access.staff_avatar_updated', {
    target: target._id,
    detail: `Profile picture updated for ${target.name}`,
    after: { hasAvatar: true },
  });
  return { _id: target._id, avatar: reference };
};

export const removeAdminAvatar = async ({ adminId, actor, meta, self = false }) => {
  const id = oid(adminId, 'account');
  if (self && String(id) !== String(actor._id)) {
    throw httpError(403, 'You can only remove your own profile picture here');
  }
  const target = await Admin.findById(id).select('name role avatar').lean();
  if (!target) throw httpError(404, 'Account not found');
  if (!self && !isSuperAdmin(actor)) {
    throw httpError(403, 'Only the Super Admin can remove another staff member’s profile picture');
  }
  if (!self && isSuperAdmin(target) && String(target._id) !== String(actor._id)) {
    throw httpError(403, 'Super Admin accounts are not managed here');
  }
  await Admin.updateOne({ _id: target._id }, { $unset: { avatar: 1 } });
  if (target.avatar) {
    await removeByReference(target.avatar).catch(() => {});
  }
  void audit(actor, meta, 'access.staff_avatar_removed', {
    target: target._id,
    detail: `Profile picture removed for ${target.name}`,
    after: { hasAvatar: false },
  });
  return { _id: target._id, avatar: null };
};

/* ------------------------------------------------------------------ legacy → role migration ------------------- */

/** Today's reach of a legacy account, by module (explicit permission tags + the broad Legacy Admin set). */
const legacyModules = (admin) => [...new Set([...explicitModulesFor(admin).filter((m) => m !== 'self'), ...LEGACY_BROAD_MODULES])].sort();

const migrationPlan = async (target, input, actor) => {
  const { role, departmentId } = await resolveAssignment(input || {});
  const extraGrants = parseExtraGrants(input?.extraGrants ?? [], { actor, role });
  const permissions = [...permissionSetFor({ rbac: { extraGrants } }, role)].sort();
  const today = legacyModules(target);
  const newModules = [...new Set(permissions.map((p) => p.split('.')[0]))];
  const gains = permissions.filter((p) => !today.includes(p.split('.')[0]));
  const losesModules = today.filter((m) => !newModules.includes(m));
  const oldTags = (target.permissions || []).slice().sort();
  const newTags = derivedLegacyTags(new Set(permissions));
  return {
    role, departmentId, extraGrants, permissions,
    preview: {
      role: { _id: role._id, name: role.name }, todayModules: today, permissions, gains,
      losesModules, keepsModules: today.filter((m) => newModules.includes(m)),
      oldTags, newTags, tagsLost: oldTags.filter((t) => !newTags.includes(t)), tagsGained: newTags.filter((t) => !oldTags.includes(t)),
    },
  };
};

export const previewMigration = async ({ adminId, input, actor }) => {
  const target = await manageable(adminId, actor);
  if (target.accessModel === 'rbac') throw httpError(409, 'This account is already on a role');
  return (await migrationPlan(target, input, actor)).preview;
};

export const applyMigration = async ({ adminId, input, actor, meta }) => {
  const target = await manageable(adminId, actor);
  if (target.accessModel === 'rbac') throw httpError(409, 'This account is already on a role');
  const plan = await migrationPlan(target, input, actor);
  if ((plan.preview.gains.length || plan.preview.tagsGained.length) && input?.confirmGains !== true) {
    throw httpError(409, 'This role gives the account access it does not have today. Review and confirm the new access.', { code: 'MIGRATION_GAINS_UNCONFIRMED', preview: plan.preview });
  }
  const legacyPermissions = (target.permissions || []).slice();
  await Admin.updateOne({ _id: target._id }, { $set: {
    accessModel: 'rbac', rbac: { roleId: plan.role._id, departmentId: plan.departmentId, extraGrants: plan.extraGrants },
    permissions: plan.preview.newTags,
    'accessMigration.status': 'migrated', 'accessMigration.legacyRole': target.role, 'accessMigration.legacyPermissions': legacyPermissions,
    'accessMigration.migratedAt': new Date(), 'accessMigration.migratedBy': actor._id,
  } });
  void audit(actor, meta, 'access.account_migrated', {
    target: target._id, detail: `${target.name} moved from Legacy Admin to "${plan.role.name}"${plan.preview.gains.length ? ` (confirmed ${plan.preview.gains.length} new permission(s))` : ''}`,
    before: { model: 'legacy', role: target.role, permissions: legacyPermissions, modules: plan.preview.todayModules },
    after: { model: 'rbac', role: plan.role.name, permissions: plan.permissions, gains: plan.preview.gains, losesModules: plan.preview.losesModules },
  });
  return plan.preview;
};

/** Undo a move to a role: the account gets back exactly what it held before (for mistakes; logged). */
export const revertMigration = async ({ adminId, reason, actor, meta }) => {
  const why = text(reason, { label: 'Reason', min: 5, max: 300 });
  const target = await manageable(adminId, actor);
  if (target.accessModel !== 'rbac' || !Array.isArray(target.accessMigration?.legacyPermissions)) {
    throw httpError(409, 'Only an account that was moved from its old access can be moved back');
  }
  const restored = target.accessMigration.legacyPermissions.slice();
  await Admin.updateOne({ _id: target._id }, {
    $set: { accessModel: 'legacy', permissions: restored, role: target.accessMigration.legacyRole || target.role, 'accessMigration.status': 'reviewed', 'accessMigration.note': `Moved back: ${why}`.slice(0, 500) },
    $unset: { rbac: 1, 'accessMigration.legacyPermissions': 1, 'accessMigration.legacyRole': 1, 'accessMigration.migratedAt': 1, 'accessMigration.migratedBy': 1 },
  });
  void audit(actor, meta, 'access.account_migration_reverted', { target: target._id, detail: `${target.name} moved back to its old access: ${why}`,
    before: { model: 'rbac', permissions: target.permissions }, after: { model: 'legacy', permissions: restored } });
  return { restored };
};

/* ------------------------------------------------------------------ staff list -------------------------------- */

/** Role-account fields for Access & Security → Staff. */
export const staffDetails = async (admins) => {
  const roleIds = admins.map((a) => a.rbac?.roleId).filter(Boolean);
  const deptIds = admins.map((a) => a.rbac?.departmentId).filter(Boolean);
  const [roles, departments] = await Promise.all([
    AdminRole.find({ _id: { $in: roleIds } }).lean(), AdminDepartment.find({ _id: { $in: deptIds } }).select('name status').lean(),
  ]);
  const roleMap = new Map(roles.map((r) => [String(r._id), r])); const deptMap = new Map(departments.map((d) => [String(d._id), d]));
  const now = new Date();
  return new Map(admins.map((a) => {
    const role = a.rbac?.roleId ? roleMap.get(String(a.rbac.roleId)) : null;
    const department = a.rbac?.departmentId ? deptMap.get(String(a.rbac.departmentId)) : null;
    const rbac = a.accessModel === 'rbac';
    return [String(a._id), {
      accessModel: isSuperAdmin(a) ? 'owner' : rbac ? 'rbac' : 'legacy',
      role: role ? { _id: role._id, name: role.name, level: role.level, status: role.status } : null,
      department: department ? { _id: department._id, name: department.name } : null,
      reportsTo: a.rbac?.reportsTo || null,
      extraGrants: (a.rbac?.extraGrants || []).map((g) => ({ permission: g.permission, expiresAt: g.expiresAt, note: g.note || '', expired: new Date(g.expiresAt) <= now })),
      permissions: rbac ? [...permissionSetFor(a, role, now)].sort() : null,
      recordScopes: rbac ? { ...toPlainMap(role?.recordScopes), ...toPlainMap(a.rbac?.recordScopes) } : null,
      unmaskedFields: rbac ? [...new Set([...(role?.unmaskedFields || []), ...(a.rbac?.unmaskedFields || [])])].sort() : null,
      staffRecordScopes: toPlainMap(a.rbac?.recordScopes),
      staffUnmaskedFields: a.rbac?.unmaskedFields || [],
      employeeId: a.employeeId || '', mobile: a.mobile || '',
      passwordPending: !a.passwordSetAt && Boolean(a.passwordSetup?.expiresAt) && rbac && !a.accessMigration?.legacyPermissions,
      passwordLinkExpiresAt: a.passwordSetup?.expiresAt || null, passwordLinkPurpose: a.passwordSetup?.purpose || null,
      canRevert: rbac && Array.isArray(a.accessMigration?.legacyPermissions),
      disabled: a.disabled?.at ? { at: a.disabled.at, reason: a.disabled.reason || '' } : null,
    }];
  }));
};

/* ------------------------------------------------------------------ set password (public link) ---------------- */

const findByToken = async (token) => {
  if (typeof token !== 'string' || !/^[\w-]{20,100}$/.test(token)) return null;
  const admin = await Admin.findOne({ 'passwordSetup.tokenHash': sha256(token) }).select('+passwordSetup name email role isActive');
  if (!admin || !admin.isActive || isSuperAdmin(admin) || !admin.passwordSetup?.expiresAt || new Date(admin.passwordSetup.expiresAt) <= new Date()) return null;
  return admin;
};
const maskEmail = (email) => String(email).replace(/^(.)(.*)(@.*)$/, (_, a, mid, domain) => `${a}${'•'.repeat(Math.min(Math.max(mid.length, 1), 6))}${domain}`);

export const checkPasswordLink = async (token) => {
  const admin = await findByToken(token);
  if (!admin) throw httpError(400, 'This link is invalid or has expired. Ask the Super Admin for a new one.');
  return { name: admin.name, email: maskEmail(admin.email), purpose: admin.passwordSetup.purpose };
};

export const passwordProblem = (password, email = '') => {
  if (typeof password !== 'string' || password.length < 10) return 'Use at least 10 characters';
  if (password.length > 128) return 'Use 128 characters or fewer';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'Use letters and numbers';
  const local = String(email).split('@')[0].toLowerCase();
  if (local.length >= 3 && password.toLowerCase().includes(local)) return 'Do not use your email name in the password';
  return null;
};

export const completePasswordLink = async ({ token, password, meta }) => {
  const admin = await findByToken(token);
  if (!admin) throw httpError(400, 'This link is invalid or has expired. Ask the Super Admin for a new one.');
  const problem = passwordProblem(password, admin.email);
  if (problem) throw httpError(400, problem);
  // Single use: clear the token in the same write that would fail if another request used it first.
  const claimed = await Admin.updateOne({ _id: admin._id, 'passwordSetup.tokenHash': sha256(token) }, { $unset: { passwordSetup: 1 } });
  if (!claimed.modifiedCount) throw httpError(400, 'This link has already been used. Ask the Super Admin for a new one.');
  admin.password = password; admin.passwordSetAt = new Date(); admin.passwordSetup = undefined; admin.consecutiveFailedLogins = 0;
  await admin.save();
  await endAllAdminSessions({ adminId: admin._id, by: admin._id, reason: 'password_reset' });
  void writeAudit({ actorId: admin._id, actorRole: admin.role, category: 'auth', action: 'auth.password_set', outcome: 'success', status: 200, targetAdminId: admin._id,
    detail: 'Password chosen through the emailed link; all sessions ended', ...(meta || {}) });
  void (async () => {
    const secCfg = await getSecurityConfig();
    if (secCfg.loginAlertsEnabled && secCfg.alertOnPasswordChange) {
      await sendAdminSecurityAlert({
        to: admin.email,
        name: admin.name,
        subject: 'Your Bulkimart Admin password was changed',
        heading: 'Password updated',
        intro: 'Your Bulkimart Admin password was just changed and all previous sessions were signed out.',
        rows: [['Time (IST)', new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })]],
      });
    }
  })();
  return { email: admin.email };
};

/* ------------------------------------------------------------------ expiry of extra permissions --------------- */

/** Remove expired extra permissions and refresh the old permission tags. Already ignored at request time. */
export const expireExtraGrants = async (now = new Date()) => {
  const due = await Admin.find({ accessModel: 'rbac', 'rbac.extraGrants.expiresAt': { $lte: now } }).select('name rbac role').lean();
  let removed = 0;
  for (const admin of due) {
    const expired = (admin.rbac.extraGrants || []).filter((g) => new Date(g.expiresAt) <= now);
    const role = admin.rbac.roleId ? await AdminRole.findById(admin.rbac.roleId).lean() : null;
    const remaining = activeExtraGrants(admin, now);
    await Admin.updateOne({ _id: admin._id }, { $set: { 'rbac.extraGrants': remaining, permissions: derivedLegacyTags(permissionSetFor({ rbac: { extraGrants: remaining } }, role, now)) } });
    removed += expired.length;
    void writeAudit({ actorRole: 'system', category: 'access', action: 'access.extra_permission_expired', outcome: 'success', status: 200, targetAdminId: admin._id,
      detail: `${expired.map((g) => g.permission).join(', ')} expired for ${admin.name}`.slice(0, 500), before: { extraGrants: expired.map((g) => ({ permission: g.permission, expiresAt: g.expiresAt })) } });
  }
  return { accounts: due.length, removed };
};

let sweeper = null;
export const startAdminGrantSweeper = () => {
  if (sweeper) return sweeper;
  const tick = () => expireExtraGrants().catch((e) => console.warn('[ADMIN ACCESS] expiry sweep failed:', e.message));
  void tick();
  sweeper = setInterval(tick, 15 * 60 * 1000);
  sweeper.unref();
  return sweeper;
};
export const stopAdminGrantSweeper = () => { if (sweeper) clearInterval(sweeper); sweeper = null; };
