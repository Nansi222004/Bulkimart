import express from 'express';
import { protect, requireAdmin } from '../middlewares/auth.middleware.js';
import { uploadSingle } from '../middlewares/upload.middleware.js';
import * as c from '../controllers/taxReports.controller.js';

// Tax reports: reports, Super-Admin tax settings, tax rules (maker-checker), the accounts team's entry screens
// (maker-checker, attachments) and Bulkimart's own invoices. Every handler checks its own permission.
const router = express.Router();

router.use(protect, requireAdmin);

router.get('/', c.getTaxCatalogue);
router.get('/settings', c.getTaxSettingsAdmin);
router.put('/settings', c.saveTaxSettingsAdmin);
router.get('/annual/export', c.exportAnnualCa);
router.get('/audit/export', c.exportAuditWorkbook);

router.get('/rules', c.listTaxRules);
router.post('/rules', c.createTaxRule);
router.patch('/rules/:id', c.updateTaxRule);
router.post('/rules/:id/approve', c.decideTaxRule('approve'));
router.post('/rules/:id/reject', c.decideTaxRule('reject'));
router.post('/rules/:id/withdraw', c.withdrawTaxRule);

router.get('/entries', c.listEntryTypes);
router.get('/entries/:type', c.listTaxEntries);
router.post('/entries/:type', c.createTaxEntry);
router.patch('/entries/:type/:id', c.updateTaxEntry);
router.post('/entries/:type/:id/approve', c.decideTaxEntry('approve'));
router.post('/entries/:type/:id/reject', c.decideTaxEntry('reject'));
router.post('/entries/:type/:id/cancel', c.cancelTaxEntry);
router.post('/entries/:type/:id/attachments', uploadSingle('file'), c.addTaxEntryAttachment);
router.delete('/entries/:type/:id/attachments/:attachmentId', c.removeTaxEntryAttachment);

router.get('/invoices/status', c.getInvoiceStatus);
router.post('/invoices/issue', c.issueBulkimartInvoices);

router.get('/:key/export', c.exportTaxReport);
router.get('/:key', c.getTaxReport);

export default router;
