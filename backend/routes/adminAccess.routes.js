import express from 'express';
import {
  requireSuperAdmin, listAccounts, reviewAccount, endAccountSessions, listSessions, revokeSession, loginHistory, activityLog, permissionCatalogue,
} from '../controllers/adminAccess.controller.js';

// Access & Security (RBAC Phase 0). Mounted under /api/admin (protect + requireAdmin already applied); Super Admin only.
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
export default router;
