import express from 'express';
import { protect, requireAdmin } from '../middlewares/auth.middleware.js';
import * as c from '../controllers/taxReports.controller.js';

// Tax reports (Phase 1). Read-only reports from the financial ledger; the settings save is Super Admin only.
const router = express.Router();

router.use(protect, requireAdmin);

router.get('/', c.getTaxCatalogue);
router.get('/settings', c.getTaxSettingsAdmin);
router.put('/settings', c.saveTaxSettingsAdmin);
router.get('/annual/export', c.exportAnnualCa);
router.get('/:key/export', c.exportTaxReport);
router.get('/:key', c.getTaxReport);

export default router;
