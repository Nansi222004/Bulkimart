import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, httpError } from '../utils/response.js';
import { requestMeta, writeAudit } from '../services/adminSecurity.service.js';
import { isSuperAdmin } from '../constants/adminPermissions.js';
import * as approval from '../services/approval.service.js';
import * as tax from '../services/taxReports.service.js';
import * as compliance from '../services/taxCompliance.service.js';
import { auditWorkbookSheets } from '../services/taxComplianceReports.service.js'; // also registers reports 10–18, 21, 22, 25–29
import { buildXlsxReport, buildXlsxWorkbook, sendXlsx, xlsxFileName } from '../utils/xlsxReport.js';
import { buildPdfReport } from '../utils/pdfReport.js';

// Tax reports. The services check finance view / export / create / approve / manage themselves; downloads by anyone
// but a Super Admin also pass the sensitive-export approval rule, and every download, settings change, rule change
// and accounts record change is written to the audit log.

const who = (req) => req.user.name || req.user.email || 'Admin';
const auditExport = (req, detail) => void writeAudit({ actorId: req.user._id, actorName: who(req), actorRole: req.user.role, category: 'request', action: 'finance.export',
  module: 'finance', outcome: 'success', status: 200, detail: detail.slice(0, 500), ...requestMeta(req) });
const auditChange = (req, action, { recordType, recordId, recordName, reason, before, after, detail }) => void writeAudit({ actorId: req.user._id, actorName: who(req), actorRole: req.user.role,
  category: 'request', action, module: 'finance', recordType, recordId: String(recordId || ''), recordName: String(recordName || '').slice(0, 200), outcome: 'success', status: 200,
  reason: reason ? String(reason).slice(0, 500) : undefined, before, after, detail: String(detail || '').slice(0, 500), ...requestMeta(req) });
const exportGate = async (req) => { if (!isSuperAdmin(req.user)) await approval.assertDirectExecutionAllowed({ operation: 'sensitive_export', amount: 0, req }); };
const assertExport = async (req) => {
  // Permission first, so a viewer without export rights is told so before any approval request is raised.
  const access = await tax.taxAccess(req.user);
  if (!access.export) throw httpError(403, 'You do not have permission to download tax reports');
  await exportGate(req);
};

export const getTaxCatalogue = asyncHandler(async (req, res) => ok(res, { ...(await tax.taxReportCatalogue(req.user)), entryTypes: compliance.entryTypes() }));

export const getTaxReport = asyncHandler(async (req, res) => ok(res, await tax.runTaxReport({ req, key: req.params.key, query: req.query })));

export const exportTaxReport = asyncHandler(async (req, res) => {
  const format = ['csv', 'pdf'].includes(req.query.format) ? req.query.format : 'xlsx';
  await assertExport(req);
  const out = await tax.runTaxReport({ req, key: req.params.key, query: req.query, exportAll: true });
  const base = `tax-report-${out.report.number}-${out.report.key}`;
  auditExport(req, `Downloaded tax report ${out.report.number} "${out.report.label}" as ${format.toUpperCase()} (${out.total} rows). ${tax.describeTaxFilters(out)}`);
  const title = `Report ${out.report.number}: ${out.report.label}`;
  const notes = out.notes.filter((n) => n !== tax.DRAFT_NOTE);
  if (format === 'csv') {
    res.set('Cache-Control', 'no-store');
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${xlsxFileName(base).replace(/\.xlsx$/, '.csv')}"`);
    res.set('Access-Control-Expose-Headers', 'Content-Disposition');
    return res.send(tax.toTaxCsv(out.columns, out.rows));
  }
  if (format === 'pdf') {
    const settings = await tax.getTaxSettings();
    const pdf = buildPdfReport({ title, subtitle: [settings.legalName, settings.gstin && `GSTIN ${settings.gstin}`].filter(Boolean).join(' · '), banner: out.draft ? tax.DRAFT_NOTE : '',
      meta: [['Filters', tax.describeTaxFilters(out)], ...notes.map((n) => ['Note', n])], columns: out.columns, rows: out.rows, generatedBy: who(req) });
    res.set('Cache-Control', 'no-store');
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `attachment; filename="${xlsxFileName(base).replace(/\.xlsx$/, '.pdf')}"`);
    res.set('Access-Control-Expose-Headers', 'Content-Disposition');
    return res.send(pdf);
  }
  const buffer = await buildXlsxReport({ title, generatedBy: who(req), columns: out.columns, rows: out.rows,
    meta: [...(out.draft ? [['Status', tax.DRAFT_NOTE]] : []), ['Filters', tax.describeTaxFilters(out)], ...notes.map((n) => ['Note', n])] });
  return sendXlsx(res, buffer, xlsxFileName(base));
});

export const exportAnnualCa = asyncHandler(async (req, res) => {
  await assertExport(req);
  const pack = await tax.annualCaExport({ req, fy: req.query.fy });
  const buffer = await buildXlsxWorkbook({ sheets: pack.sheets, generatedBy: who(req) });
  auditExport(req, `Downloaded the annual CA workbook for FY ${pack.fy} (${pack.sheets.length - 1} reports)`);
  return sendXlsx(res, buffer, xlsxFileName(`bulkimart-tax-fy-${pack.fy}`));
});

/** Report 18's workbook: every accounts register, the invoices issued and the full change history for the period. */
export const exportAuditWorkbook = asyncHandler(async (req, res) => {
  await assertExport(req);
  const f = tax.parseTaxFilters(req.query);
  const settings = await tax.getTaxSettings();
  const about = { sheet: 'About', title: 'Bulkimart audit / CA export', columns: [{ label: 'Note', width: 120 }],
    meta: [['Legal name', settings.legalName || '(not set)'], ['GSTIN', settings.gstin || '(not set)'], ['PAN', settings.pan || '(not set)'], ['TAN', settings.tan || '(not set)'],
      ['Period', `${f.from} to ${f.to}`], ['Status', settings.caApprovedForFiling ? `CA-approved for filing: ${settings.caApprovalNote}` : tax.DRAFT_NOTE]],
    rows: [['One sheet per accounts register (every status, with version and approver), Bulkimart\'s issued invoices, and the change history of every record.'],
      ['Supporting documents are listed in report 18 and open from Accounts entries.']] };
  const sheets = [about, ...(await auditWorkbookSheets(f))];
  const buffer = await buildXlsxWorkbook({ sheets, generatedBy: who(req) });
  auditExport(req, `Downloaded the audit workbook for ${f.from} to ${f.to}`);
  return sendXlsx(res, buffer, xlsxFileName(`bulkimart-tax-audit-${f.from}-${f.to}`));
});

export const getTaxSettingsAdmin = asyncHandler(async (req, res) => {
  const access = await tax.taxAccess(req.user);
  if (!access.view) throw httpError(403, 'You do not have permission to view tax reports');
  const s = await tax.getTaxSettings();
  return ok(res, { ...s, history: access.settings ? (s.history || []).slice(-20).reverse() : [], canEdit: access.settings });
});

export const saveTaxSettingsAdmin = asyncHandler(async (req, res) => {
  const result = await tax.saveTaxSettings({ input: req.body || {}, actor: req.user });
  auditChange(req, 'finance.tax_settings_changed', { recordType: 'TaxSettings', recordId: 'bulkimart', recordName: 'Bulkimart tax registration', reason: result.reason,
    before: result.before, after: result.after, detail: `Tax settings saved (version ${result.doc.version})` });
  const s = await tax.getTaxSettings();
  return ok(res, { ...s, history: (s.history || []).slice(-20).reverse(), canEdit: true }, 'Tax settings saved.');
});

/* ------------------------------------------------------------------------------------------- tax rules */

const ruleName = (r) => `${r.kind} ${r.key} from ${r.effectiveFrom}`;

export const listTaxRules = asyncHandler(async (req, res) => ok(res, await compliance.listRules({ actor: req.user, kind: req.query.kind })));

export const createTaxRule = asyncHandler(async (req, res) => {
  const rule = await compliance.createRule({ input: req.body || {}, actor: req.user });
  auditChange(req, 'finance.tax_rule_proposed', { recordType: 'TaxRule', recordId: rule._id, recordName: ruleName(rule), reason: req.body?.reason, after: rule, detail: rule.approval?.status === 'approved' ? 'Tax rule added by the Super Admin (applies at once)' : 'Tax rule proposed (waiting for approval)' });
  return ok(res, rule, rule.approval?.status === 'approved' ? 'Rule saved and approved.' : 'Rule saved. A different admin must approve it before it applies.');
});

export const updateTaxRule = asyncHandler(async (req, res) => {
  const rule = await compliance.updateRule({ id: req.params.id, input: req.body || {}, actor: req.user });
  auditChange(req, 'finance.tax_rule_edited', { recordType: 'TaxRule', recordId: rule._id, recordName: ruleName(rule), reason: req.body?.reason, after: rule, detail: rule.approval?.status === 'approved' ? 'Tax rule edited and approved by the Super Admin' : 'Tax rule edited (waiting for approval)' });
  return ok(res, rule, rule.approval?.status === 'approved' ? 'Rule updated and approved.' : 'Rule updated. It is waiting for approval.');
});

export const decideTaxRule = (decision) => asyncHandler(async (req, res) => {
  const rule = await compliance.decideRule({ id: req.params.id, decision, note: req.body?.note, actor: req.user });
  auditChange(req, `finance.tax_rule_${decision === 'approve' ? 'approved' : 'rejected'}`, { recordType: 'TaxRule', recordId: rule._id, recordName: ruleName(rule), reason: req.body?.note, detail: `Tax rule ${decision === 'approve' ? 'approved' : 'rejected'}` });
  return ok(res, rule, decision === 'approve' ? 'Rule approved.' : 'Rule rejected.');
});

export const withdrawTaxRule = asyncHandler(async (req, res) => {
  const rule = await compliance.withdrawRule({ id: req.params.id, reason: req.body?.reason, actor: req.user });
  auditChange(req, 'finance.tax_rule_withdrawn', { recordType: 'TaxRule', recordId: rule._id, recordName: ruleName(rule), reason: req.body?.reason, detail: 'Tax rule withdrawn' });
  return ok(res, rule, 'Rule withdrawn.');
});

/* ------------------------------------------------------------------------------------------- accounts entries */

export const listEntryTypes = asyncHandler(async (req, res) => {
  const access = await tax.taxAccess(req.user);
  if (!access.view) throw httpError(403, 'You do not have permission to view tax records');
  return ok(res, { types: compliance.entryTypes(), access });
});

export const listTaxEntries = asyncHandler(async (req, res) => ok(res, await compliance.listEntries({ actor: req.user, type: req.params.type, query: req.query })));

const entryAudit = (req, action, entry, extra = {}) => auditChange(req, action, { recordType: 'TaxEntry', recordId: entry._id, recordName: `${entry.type}: ${entry.summary}`, ...extra });

export const createTaxEntry = asyncHandler(async (req, res) => {
  const entry = await compliance.createEntry({ type: req.params.type, input: req.body || {}, actor: req.user });
  entryAudit(req, 'finance.tax_entry_created', entry, { after: entry.data, detail: entry.status === 'approved' ? 'Accounts record entered by the Super Admin (approved)' : 'Accounts record entered (waiting for approval)' });
  return ok(res, entry, entry.status === 'approved' ? 'Saved and approved.' : 'Saved. A different admin must approve it before it counts in the reports.');
});

export const updateTaxEntry = asyncHandler(async (req, res) => {
  const entry = await compliance.updateEntry({ type: req.params.type, id: req.params.id, input: req.body || {}, actor: req.user });
  const last = [...entry.history].reverse().find((h) => h.action === 'edited');
  entryAudit(req, 'finance.tax_entry_corrected', entry, { reason: last?.reason, before: last?.before, after: last?.after, detail: `Accounts record corrected (version ${entry.version}, ${entry.status === 'approved' ? 'approved by the Super Admin' : 'waiting for approval'})` });
  return ok(res, entry, entry.status === 'approved' ? 'Correction saved and approved.' : 'Saved. It is waiting for approval again.');
});

export const decideTaxEntry = (decision) => asyncHandler(async (req, res) => {
  const entry = await compliance.decideEntry({ type: req.params.type, id: req.params.id, decision, note: req.body?.note, actor: req.user });
  entryAudit(req, `finance.tax_entry_${decision === 'approve' ? 'approved' : 'rejected'}`, entry, { reason: req.body?.note, detail: `Accounts record ${decision === 'approve' ? 'approved' : 'rejected'}` });
  return ok(res, entry, decision === 'approve' ? 'Approved.' : 'Rejected.');
});

export const cancelTaxEntry = asyncHandler(async (req, res) => {
  const entry = await compliance.cancelEntry({ type: req.params.type, id: req.params.id, reason: req.body?.reason, actor: req.user });
  entryAudit(req, 'finance.tax_entry_cancelled', entry, { reason: req.body?.reason, detail: 'Accounts record cancelled' });
  return ok(res, entry, 'Cancelled.');
});

export const addTaxEntryAttachment = asyncHandler(async (req, res) => {
  const entry = await compliance.addAttachment({ type: req.params.type, id: req.params.id, file: req.file, actor: req.user });
  entryAudit(req, 'finance.tax_entry_document_added', entry, { detail: `Document attached: ${req.file?.originalname || ''}` });
  return ok(res, entry, 'Document attached.');
});

export const removeTaxEntryAttachment = asyncHandler(async (req, res) => {
  const entry = await compliance.removeAttachment({ type: req.params.type, id: req.params.id, attachmentId: req.params.attachmentId, reason: req.body?.reason, actor: req.user });
  entryAudit(req, 'finance.tax_entry_document_removed', entry, { reason: req.body?.reason, detail: 'Document removed' });
  return ok(res, entry, 'Document removed.');
});

/* ------------------------------------------------------------------------------------------- Bulkimart invoices */

export const getInvoiceStatus = asyncHandler(async (req, res) => ok(res, await compliance.invoiceStatus({ actor: req.user })));

export const issueBulkimartInvoices = asyncHandler(async (req, res) => {
  const result = await compliance.issueInvoices({ month: req.body?.month, actor: req.user });
  auditChange(req, 'finance.bulkimart_invoices_issued', { recordType: 'BulkimartInvoice', recordId: result.month, recordName: `Invoices for ${result.month}`,
    after: result, detail: `Issued ${result.invoices} invoice(s) and ${result.creditNotes} credit note(s) for ${result.month}` });
  return ok(res, result, result.invoices || result.creditNotes ? `Issued ${result.invoices} invoice(s) and ${result.creditNotes} credit note(s).` : 'Nothing to invoice for that month.');
});
