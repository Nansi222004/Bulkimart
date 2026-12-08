import express from 'express';
import { requireSuperAdmin } from '../controllers/adminAccess.controller.js';
import {
  getApprovalPolicyAdmin,
  updateApprovalPolicyAdmin,
  listMyRequestsAdmin,
  listPendingApprovalsAdmin,
  listApprovalHistoryAdmin,
  createApprovalRequestAdmin,
  submitApprovalRequestAdmin,
  approveApprovalRequestAdmin,
  rejectApprovalRequestAdmin,
  executeApprovalRequestAdmin,
  downloadApprovedExportAdmin,
} from '../controllers/adminApproval.controller.js';

const router = express.Router();

router.get('/policy', getApprovalPolicyAdmin);
router.get('/config', requireSuperAdmin, getApprovalPolicyAdmin);
router.put('/config', requireSuperAdmin, updateApprovalPolicyAdmin);

router.get('/my-requests', listMyRequestsAdmin);
router.get('/pending', listPendingApprovalsAdmin);
router.get('/history', listApprovalHistoryAdmin);
router.post('/', createApprovalRequestAdmin);
router.post('/:id/submit', submitApprovalRequestAdmin);
router.post('/:id/approve', approveApprovalRequestAdmin);
router.post('/:id/reject', rejectApprovalRequestAdmin);
router.post('/:id/execute', executeApprovalRequestAdmin);
router.get('/:id/export', downloadApprovedExportAdmin);

export default router;
