import express from 'express';
import {
  listAssignmentsAdmin,
  listAssignableRecordsAdmin,
  listAssignableStaffAdmin,
  getAssignmentHistoryAdmin,
  assignRecordAdmin,
  bulkAssignRecordsAdmin,
  unassignRecordAdmin,
} from '../controllers/adminAssignment.controller.js';

// RBAC Phase 2 — Record assignment endpoints. Mounted under /api/admin/assignments (protect + requireAdmin already applied).
const router = express.Router();

router.get('/:module', listAssignmentsAdmin);
router.get('/:module/records', listAssignableRecordsAdmin);
router.get('/:module/staff', listAssignableStaffAdmin);
router.get('/:module/:recordId/history', getAssignmentHistoryAdmin);
router.post('/:module/bulk', bulkAssignRecordsAdmin);
router.post('/:module/:recordId', assignRecordAdmin);
router.delete('/:module/:recordId', unassignRecordAdmin);

export default router;
