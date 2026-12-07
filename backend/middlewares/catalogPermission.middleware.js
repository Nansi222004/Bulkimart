import { httpError } from '../utils/response.js';

/**
 * Category and attribute configuration changes what every seller form and customer filter shows, so it is
 * limited to super admins and anyone given the explicit `manage_catalog` permission — the same rule as finance
 * (manage_finance) and warehouse (manage_warehouse). RBAC Phase 0 removed the old exception that let every
 * account with role "admin" through without the permission; grant manage_catalog to those who need it.
 */
export const requireCatalogPermission = (req, res, next) => {
  const admin = req.userType === 'admin' ? req.user : null;
  const allowed = admin && (admin.role === 'superAdmin' || admin.permissions?.includes('manage_catalog'));
  if (!allowed) return next(httpError(403, 'Catalog configuration needs the manage_catalog permission'));
  next();
};
