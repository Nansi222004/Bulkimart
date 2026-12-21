import express from 'express';
import { protect, requireAdmin } from '../middlewares/auth.middleware.js';
import { getReportCatalogue, getModuleReport, exportModuleReport } from '../controllers/moduleReports.controller.js';

// Read-only module reports (Phase 4). Each handler checks <module>.view / .export itself.
const router = express.Router();

router.use(protect, requireAdmin);

router.get('/', getReportCatalogue);
router.get('/:module/:report/export', exportModuleReport);
router.get('/:module/:report', getModuleReport);

export default router;
