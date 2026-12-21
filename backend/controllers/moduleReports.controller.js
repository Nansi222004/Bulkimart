import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok } from '../utils/response.js';
import { isSuperAdmin, ADMIN_MODULES } from '../constants/adminPermissions.js';
import { assertDirectExecutionAllowed } from '../services/approval.service.js';
import { writeAudit, requestMeta } from '../services/adminSecurity.service.js';
import { listReportCatalogue, runModuleReport, describeFilters } from '../services/moduleReports.service.js';
import { queryAuditLogs } from '../services/adminAuditQuery.service.js';
import { listRecycleBinItems } from '../services/recycleBin.service.js';
import { buildXlsxReport, sendXlsx, xlsxFileName, istDateTime } from '../utils/xlsxReport.js';

const noStore = (res) => res.set('Cache-Control', 'no-store');
/** Field names that differ between an entry's before and after values (both are already redacted and masked). */
const changedFieldNames = (r) => {
  const before = r.before && typeof r.before === 'object' ? r.before : {};
  const after = r.after && typeof r.after === 'object' ? r.after : {};
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).join(', ');
};
const MAX_SIDE_EXPORT_ROWS = 20000;

// Exports leave the system, so they follow the existing "sensitive export" approval switch for staff. The Super
// Admin is the approver of last resort and downloads directly.
const assertExportAllowed = async (req) => {
  if (!isSuperAdmin(req.user)) await assertDirectExecutionAllowed({ operation: 'sensitive_export', amount: 0, req });
};

const auditExport = (req, { module, detail, rows }) => void writeAudit({
  actorId: req.user._id,
  actorRole: req.user.role,
  category: 'request',
  action: `${module}.export`,
  module,
  outcome: 'success',
  status: 200,
  detail: `${detail} (${rows} rows)`.slice(0, 500),
  ...requestMeta(req),
});

/** GET /api/admin/module-reports — the modules and reports this admin may open. */
export const getReportCatalogue = asyncHandler(async (req, res) => {
  noStore(res);
  return ok(res, await listReportCatalogue(req.user));
});

/** GET /api/admin/module-reports/:module/:report — one page of a report. */
export const getModuleReport = asyncHandler(async (req, res) => {
  noStore(res);
  return ok(res, await runModuleReport({ req, module: req.params.module, key: req.params.report, query: req.query }));
});

/** GET /api/admin/module-reports/:module/:report/export — the whole report as Excel. */
export const exportModuleReport = asyncHandler(async (req, res) => {
  await assertExportAllowed(req);
  const out = await runModuleReport({ req, module: req.params.module, key: req.params.report, query: req.query, exportAll: true });
  const buffer = await buildXlsxReport({
    title: `${out.moduleLabel} — ${out.report.label}`,
    meta: [['Module', out.moduleLabel], ['Filters', describeFilters(out)]],
    generatedBy: req.user.name || req.user.email || 'Admin',
    columns: out.columns,
    rows: out.rows,
  });
  auditExport(req, { module: out.module, detail: `Downloaded "${out.report.label}" report as Excel`, rows: out.rows.length });
  return sendXlsx(res, buffer, xlsxFileName(`${out.module}-${out.report.key}`));
});

/** GET /api/admin/audit-logs/export — the filtered audit log as Excel (same filters and masking as the screen). */
export const exportAuditLogs = asyncHandler(async (req, res) => {
  await assertExportAllowed(req);
  const result = await queryAuditLogs({ req, query: { ...req.query, page: 1, limit: MAX_SIDE_EXPORT_ROWS }, maxLimit: MAX_SIDE_EXPORT_ROWS });
  const filters = ['module', 'action', 'outcome', 'from', 'to', 'search'].filter((k) => req.query[k] && req.query[k] !== 'all').map((k) => `${k}: ${req.query[k]}`).join(' · ') || 'none';
  const buffer = await buildXlsxReport({
    title: 'Admin audit log',
    meta: [['Filters', filters], ...(result.total > result.rows.length ? [['Note', `Only the newest ${result.rows.length} of ${result.total} entries. Narrow the filters to get the rest.`]] : [])],
    generatedBy: req.user.name || req.user.email || 'Admin',
    columns: [
      { label: 'When', width: 22 }, { label: 'Staff' }, { label: 'Role' }, { label: 'Action', width: 28 }, { label: 'Module', width: 24 },
      { label: 'Item', width: 30 }, { label: 'Result' }, { label: 'Changed fields', width: 30 }, { label: 'Detail', width: 48 }, { label: 'Reason', width: 32 },
    ],
    rows: result.rows.map((r) => [
      istDateTime(r.at), r.actorName || r.actorId?.name || '', r.actorRole || '', r.action || '', ADMIN_MODULES[r.module]?.label || r.module || '',
      r.recordName || r.recordId || '', r.outcome || '', changedFieldNames(r), r.detail || '', r.reason || '',
    ]),
  });
  auditExport(req, { module: 'self', detail: 'Downloaded the audit log as Excel', rows: result.rows.length });
  return sendXlsx(res, buffer, xlsxFileName('audit-log'));
});

/** GET /api/admin/recycle-bin/export — the filtered Recycle Bin as Excel (only modules the admin may view). */
export const exportRecycleBin = asyncHandler(async (req, res) => {
  await assertExportAllowed(req);
  const { module, status = 'deleted', search, from, to } = req.query;
  const result = await listRecycleBinItems({ req, module, status, search, from, to, page: 1, limit: MAX_SIDE_EXPORT_ROWS, maxLimit: MAX_SIDE_EXPORT_ROWS });
  const filters = [module && module !== 'all' ? `Module: ${ADMIN_MODULES[module]?.label || module}` : 'Module: all', `Status: ${status}`, from ? `From: ${from}` : '', to ? `To: ${to}` : '', search ? `Search: "${search}"` : '']
    .filter(Boolean).join(' · ');
  const buffer = await buildXlsxReport({
    title: 'Recycle Bin',
    meta: [['Filters', filters], ...(result.total > result.rows.length ? [['Note', `Only the newest ${result.rows.length} of ${result.total} items. Narrow the filters to get the rest.`]] : [])],
    generatedBy: req.user.name || req.user.email || 'Admin',
    columns: [
      { label: 'Item', width: 32 }, { label: 'Type' }, { label: 'Module', width: 24 }, { label: 'Deleted on', width: 22 }, { label: 'Deleted by' },
      { label: 'Reason', width: 36 }, { label: 'Approved by' }, { label: 'Status' }, { label: 'Restored by' }, { label: 'Restored on', width: 22 },
    ],
    rows: result.rows.map((r) => [
      r.recordName || '', r.recordType || '', ADMIN_MODULES[r.module]?.label || r.module || '', istDateTime(r.deletedAt), r.deletedBy?.name || '',
      r.deleteReason || '', r.soleSuperAdmin ? 'Sole Super Admin' : (r.approvedBy?.name || ''), r.status || '', r.restoredBy?.name || '', istDateTime(r.restoredAt),
    ]),
  });
  auditExport(req, { module: 'self', detail: 'Downloaded the Recycle Bin as Excel', rows: result.rows.length });
  return sendXlsx(res, buffer, xlsxFileName('recycle-bin'));
});
