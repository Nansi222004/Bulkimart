import express from 'express';
import {
  requireSuperAdmin, listAccounts, reviewAccount, endAccountSessions, listSessions, revokeSession, loginHistory, activityLog, permissionCatalogue,
  listDepartments, createDepartment, updateDepartment, listRoles, createRole, updateRole,
  createStaff, updateStaff, uploadStaffAvatar, deleteStaffAvatar, disableStaff, enableStaff, sendStaffPasswordLink, previewMigration, applyMigration, revertMigration,
  getMaskingPolicy, updateMaskingPolicy,
  securityActivity, getSecurityConfig, updateSecurityConfig,
} from '../controllers/adminAccess.controller.js';
import { uploadAdminAvatar } from '../middlewares/upload.middleware.js';

// Access & Security (RBAC Phase 0 + Phase 1). Mounted under /api/admin (protect + requireAdmin already applied); Super Admin only.
// In Phase 1 only the Super Admin creates staff, assigns roles, changes permissions and manages departments.
const router = express.Router();
router.use(requireSuperAdmin);
router.get('/accounts', listAccounts);
router.post('/accounts/:adminId/review', reviewAccount);
router.post('/accounts/:adminId/end-sessions', endAccountSessions);
router.get('/sessions', listSessions);
router.post('/sessions/:sessionId/revoke', revokeSession);
router.get('/login-history', loginHistory);
router.get('/activity', activityLog);
router.get('/catalogue', permissionCatalogue);

router.get('/departments', listDepartments);
router.post('/departments', createDepartment);
router.put('/departments/:departmentId', updateDepartment);
router.get('/roles', listRoles);
router.post('/roles', createRole);
router.put('/roles/:roleId', updateRole);
router.post('/staff', createStaff);
router.put('/staff/:adminId', updateStaff);
router.post('/staff/:adminId/avatar', uploadAdminAvatar, uploadStaffAvatar);
router.delete('/staff/:adminId/avatar', deleteStaffAvatar);
router.post('/staff/:adminId/disable', disableStaff);
router.post('/staff/:adminId/enable', enableStaff);
router.post('/staff/:adminId/password-link', sendStaffPasswordLink);
router.post('/staff/:adminId/migration/preview', previewMigration);
router.post('/staff/:adminId/migration', applyMigration);
router.post('/staff/:adminId/migration/revert', revertMigration);
router.get('/masking-policy', getMaskingPolicy);
router.put('/masking-policy', updateMaskingPolicy);
router.get('/security-activity', securityActivity);
router.get('/security-config', getSecurityConfig);
router.put('/security-config', updateSecurityConfig);
export default router;
