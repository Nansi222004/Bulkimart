import express from 'express';
import { requireSuperAdmin } from '../controllers/adminAccess.controller.js';
import {
  getApprovalPolicyAdmin,
  updateApprovalPolicyAdmin,
  listMyRequestsAdmin,
  listPendingApprovalsAdmin,
  listPendingRecordDeletesAdmin,
  listApprovalHistoryAdmin,
  createApprovalRequestAdmin,
  submitApprovalRequestAdmin,
  approveApprovalRequestAdmin,
  rejectApprovalRequestAdmin,
  cancelApprovalRequestAdmin,
  executeApprovalRequestAdmin,
  downloadApprovedExportAdmin,
  listApprovalTeamsAdmin,
  saveApprovalTeamAdmin,
  updateApprovalTeamAdmin,
  overrideApprovalRequestAdmin,
  addApprovalCommentAdmin,
  getApprovalRequestDetailAdmin,
  getTaskMonitorAdmin,
  exportTaskMonitorAdmin,
  resolveApprovalNeedsReviewAdmin,
} from '../controllers/adminApproval.controller.js';

const router = express.Router();

router.get('/policy', getApprovalPolicyAdmin);
router.get('/config', requireSuperAdmin, getApprovalPolicyAdmin);
router.put('/config', requireSuperAdmin, updateApprovalPolicyAdmin);
router.get('/teams', requireSuperAdmin, listApprovalTeamsAdmin);
router.post('/teams', requireSuperAdmin, saveApprovalTeamAdmin);
router.put('/teams/:teamId', requireSuperAdmin, updateApprovalTeamAdmin);

router.get('/my-requests', listMyRequestsAdmin);
router.get('/pending', listPendingApprovalsAdmin);
router.get('/pending-records', listPendingRecordDeletesAdmin);
router.get('/history', listApprovalHistoryAdmin);
router.post('/', createApprovalRequestAdmin);
router.get('/monitor', getTaskMonitorAdmin);
router.get('/monitor/export', exportTaskMonitorAdmin);
router.get('/:id', getApprovalRequestDetailAdmin);
router.post('/:id/submit', submitApprovalRequestAdmin);
router.post('/:id/approve', approveApprovalRequestAdmin);
router.post('/:id/reject', rejectApprovalRequestAdmin);
router.post('/:id/override', overrideApprovalRequestAdmin);
router.post('/:id/comments', addApprovalCommentAdmin);
router.post('/:id/resolve-review', resolveApprovalNeedsReviewAdmin);
router.post('/:id/cancel', cancelApprovalRequestAdmin);
router.post('/:id/execute', executeApprovalRequestAdmin);
router.get('/:id/export', downloadApprovedExportAdmin);

export default router;
