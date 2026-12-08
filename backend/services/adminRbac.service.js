import AdminRole from '../models/AdminRole.js';
import AdminDepartment from '../models/AdminDepartment.js';
import { ADMIN_MODULES, LEGACY_PERMISSION_MODULES, isSuperAdmin } from '../constants/adminPermissions.js';
import { isGrantablePermission } from '../constants/adminRoleTemplates.js';

/**
 * RBAC Phase 1 — what an admin account may do.
 *
 *   Super Admin (role 'superAdmin')   everything, always (the owner account; never changed by Access & Security).
 *   Legacy account (no accessModel)   today's access, unchanged, until the Super Admin moves it to a role.
 *   Role account (accessModel 'rbac') its role's permissions + its unexpired extra permissions, nothing else.
 *                                     Deny by default; `self` (own sign-in, notifications) is always allowed.
 *
 * Role accounts still pass the older permission checks spread through the code (manage_finance, manage_warehouse…)
 * through `derivedLegacyTags`: a tag is held when the account holds the matching module. Those checks only ever
 * run after the route check in adminSecurity.service.js has allowed the exact module.action, so a tag can never
 * open anything the role does not grant; it only stops the old checks from refusing what the role does grant.
 */

/** Old permission tag → the role permissions that imply it. Advertising tags are finer-grained than modules. */
const TAG_SOURCES = {
  ...Object.fromEntries(Object.entries(LEGACY_PERMISSION_MODULES).filter(([tag]) => !tag.startsWith('advertising_')).map(([tag, modules]) => [tag, (key) => modules.includes(key.split('.')[0])])),
  advertising_review: (key) => key === 'advertising.view' || key === 'advertising.approve',
  advertising_configure: (key) => key === 'advertising.manage',
  advertising_finance: (key) => key === 'advertising.approve',
  advertising_reconcile: (key) => key === 'advertising.approve',
  advertising_refund: (key) => key === 'advertising.approve',
};

export const derivedLegacyTags = (permissions) => {
  const keys = [...permissions];
  return Object.keys(TAG_SOURCES).filter((tag) => keys.some(TAG_SOURCES[tag])).sort();
};

export const isRoleAccount = (admin) => admin?.accessModel === 'rbac' && !isSuperAdmin(admin);

/** Extra permissions that are still in force (expired ones are ignored at once; the sweeper removes them later). */
export const activeExtraGrants = (admin, now = new Date()) => (admin?.rbac?.extraGrants || [])
  .filter((g) => g?.expiresAt && new Date(g.expiresAt) > now && isGrantablePermission(g.permission));

/** The permission set of a role account, from a role document (or null when it has none / it is disabled). */
export const permissionSetFor = (admin, role, now = new Date()) => {
  const set = new Set();
  if (role && role.status === 'active') for (const p of role.permissions || []) if (isGrantablePermission(p)) set.add(p);
  for (const g of activeExtraGrants(admin, now)) set.add(g.permission);
  return set;
};

/**
 * Effective access of any admin account: { model: 'owner' | 'legacy' | 'rbac', permissions?: Set, role?: {...} }.
 * Pass `role` to skip the lookup.
 */
export const effectiveAccess = async (admin, { now = new Date(), role } = {}) => {
  if (isSuperAdmin(admin)) return { model: 'owner' };
  if (!isRoleAccount(admin)) return { model: 'legacy' };
  const roleDoc = role !== undefined ? role
    : admin.rbac?.roleId ? await AdminRole.findById(admin.rbac.roleId).select('name level status permissions departmentId recordScopes unmaskedFields').lean() : null;
  return { model: 'rbac', role: roleDoc, permissions: permissionSetFor(admin, roleDoc, now) };
};

export const canDo = (access, key) => {
  if (!access || access.model === 'owner' || access.model === 'legacy') return true; // legacy keeps today's checks
  const [module] = String(key).split('.');
  return module === 'self' || access.permissions.has(key);
};

const label = (key) => {
  const [module, action] = String(key).split('.');
  return `${ADMIN_MODULES[module]?.label || module} · ${action ? action[0].toUpperCase() + action.slice(1) : ''}`;
};
export const permissionLabel = label;

/** What the admin panel needs to know about the signed-in account (GET /api/auth/me and the sign-in response). */
export const accessSummary = async (admin) => {
  const access = await effectiveAccess(admin);
  if (access.model !== 'rbac') return { model: access.model, permissions: ['*'] };
  const department = admin.rbac?.departmentId ? await AdminDepartment.findById(admin.rbac.departmentId).select('name').lean() : null;
  const roleScopes = access.role?.recordScopes instanceof Map
    ? Object.fromEntries(access.role.recordScopes.entries())
    : (access.role?.recordScopes || {});
  const staffScopes = admin.rbac?.recordScopes instanceof Map
    ? Object.fromEntries(admin.rbac.recordScopes.entries())
    : (admin.rbac?.recordScopes || {});
  const unmaskedFields = [...new Set([...(access.role?.unmaskedFields || []), ...(admin.rbac?.unmaskedFields || [])])].sort();
  return {
    model: 'rbac',
    permissions: [...access.permissions].sort(),
    role: access.role ? { name: access.role.name, level: access.role.level, active: access.role.status === 'active' } : null,
    department: department ? { name: department.name } : null,
    recordScopes: { ...roleScopes, ...staffScopes },
    unmaskedFields,
    extraGrants: activeExtraGrants(admin).map((g) => ({ permission: g.permission, expiresAt: g.expiresAt })),
  };
};
