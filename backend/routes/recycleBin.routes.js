import express from 'express';
import { protect, requireAdmin } from '../middlewares/auth.middleware.js';
import { listRecycleBin, restoreFromRecycleBin, permanentDeleteFromRecycleBin } from '../controllers/recycleBin.controller.js';
import { exportRecycleBin } from '../controllers/moduleReports.controller.js';

const router = express.Router();

router.use(protect, requireAdmin);

router.get('/', listRecycleBin);
router.get('/export', exportRecycleBin);
router.post('/:recordType/:recordId/restore', restoreFromRecycleBin);
router.post('/:recordType/:recordId/permanent-delete', permanentDeleteFromRecycleBin);

export default router;
