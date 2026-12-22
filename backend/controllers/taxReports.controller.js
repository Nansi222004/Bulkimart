import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, httpError } from '../utils/response.js';
import { requestMeta, writeAudit } from '../services/adminSecurity.service.js';
import { isSuperAdmin } from '../constants/adminPermissions.js';
import * as approval from '../services/approval.service.js';
import * as tax from '../services/taxReports.service.js';
import { buildXlsxReport, buildXlsxWorkbook, sendXlsx, xlsxFileName } from '../utils/xlsxReport.js';

// Tax reports (Phase 1). The service checks finance.view / export itself; downloads by anyone but a Super Admin also
// pass the sensitive-export approval rule, and every download and settings change is written to the audit log.

const who = (req) => req.user.name || req.user.email || 'Admin';
const auditExport = (req, detail) => void writeAudit({ actorId: req.user._id, actorName: who(req), actorRole: req.user.role, category: 'request', action: 'finance.export',
  module: 'finance', outcome: 'success', status: 200, detail: detail.slice(0, 500), ...requestMeta(req) });
const exportGate = async (req) => { if (!isSuperAdmin(req.user)) await approval.assertDirectExecutionAllowed({ operation: 'sensitive_export', amount: 0, req }); };

export const getTaxCatalogue = asyncHandler(async (req, res) => ok(res, await tax.taxReportCatalogue(req.user)));

export const getTaxReport = asyncHandler(async (req, res) => ok(res, await tax.runTaxReport({ req, key: req.params.key, query: req.query })));

export const exportTaxReport = asyncHandler(async (req, res) => {
  const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
  // Permission first, so a viewer without export rights is told so before any approval request is raised.
  const access = await tax.taxAccess(req.user);
  if (!access.export) throw httpError(403, 'You do not have permission to download tax reports');
  await exportGate(req);
  const out = await tax.runTaxReport({ req, key: req.params.key, query: req.query, exportAll: true });
  const base = `tax-report-${out.report.number}-${out.report.key}`;
  auditExport(req, `Downloaded tax report ${out.report.number} "${out.report.label}" as ${format.toUpperCase()} (${out.total} rows). ${tax.describeTaxFilters(out)}`);
  if (format === 'csv') {
    res.set('Cache-Control', 'no-store');
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${xlsxFileName(base).replace(/\.xlsx$/, '.csv')}"`);
    res.set('Access-Control-Expose-Headers', 'Content-Disposition');
    return res.send(tax.toTaxCsv(out.columns, out.rows));
  }
  const buffer = await buildXlsxReport({ title: `Report ${out.report.number}: ${out.report.label}`, generatedBy: who(req), columns: out.columns, rows: out.rows,
    meta: [['Filters', tax.describeTaxFilters(out)], ...out.notes.map((n) => ['Note', n])] });
  return sendXlsx(res, buffer, xlsxFileName(base));
});

export const exportAnnualCa = asyncHandler(async (req, res) => {
  const access = await tax.taxAccess(req.user);
  if (!access.export) throw httpError(403, 'You do not have permission to download tax reports');
  await exportGate(req);
  const pack = await tax.annualCaExport({ req, fy: req.query.fy });
  const buffer = await buildXlsxWorkbook({ sheets: pack.sheets, generatedBy: who(req) });
  auditExport(req, `Downloaded the annual CA workbook for FY ${pack.fy} (${pack.sheets.length - 1} reports)`);
  return sendXlsx(res, buffer, xlsxFileName(`bulkimart-tax-fy-${pack.fy}`));
});

export const getTaxSettingsAdmin = asyncHandler(async (req, res) => {
  const access = await tax.taxAccess(req.user);
  if (!access.view) throw httpError(403, 'You do not have permission to view tax reports');
  const s = await tax.getTaxSettings();
  return ok(res, { ...s, history: access.settings ? (s.history || []).slice(-20).reverse() : [], canEdit: access.settings });
});

export const saveTaxSettingsAdmin = asyncHandler(async (req, res) => {
  const result = await tax.saveTaxSettings({ input: req.body || {}, actor: req.user });
  void writeAudit({ actorId: req.user._id, actorName: who(req), actorRole: req.user.role, category: 'request', action: 'finance.tax_settings_changed', module: 'finance',
    recordType: 'TaxSettings', recordId: 'bulkimart', recordName: 'Bulkimart tax registration', outcome: 'success', status: 200, reason: result.reason,
    before: result.before, after: result.after, detail: `Tax settings saved (version ${result.doc.version})`, ...requestMeta(req) });
  const s = await tax.getTaxSettings();
  return ok(res, { ...s, history: (s.history || []).slice(-20).reverse(), canEdit: true }, 'Tax settings saved.');
});
