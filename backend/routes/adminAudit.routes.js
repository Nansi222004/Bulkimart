import express from 'express';
import { protect, requireAdmin } from '../middlewares/auth.middleware.js';
import {
  getAuditLogDetail,
  getAuditLogMetaCtrl,
  listAuditLogs,
} from '../controllers/adminAudit.controller.js';
import { exportAuditLogs } from '../controllers/moduleReports.controller.js';

// Strictly read-only: audit logs are append-only and cannot be edited or deleted.
const router = express.Router();

router.use(protect, requireAdmin);

router.get('/', listAuditLogs);
router.get('/meta', getAuditLogMetaCtrl);
router.get('/export', exportAuditLogs);
router.get('/:id', getAuditLogDetail);

export default router;
