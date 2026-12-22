import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, created } from '../utils/response.js';
import { requestMeta, writeAudit } from '../services/adminSecurity.service.js';
import { isSuperAdmin } from '../constants/adminPermissions.js';
import { getTaskMonitor, taskMonitorSheet } from '../services/approvalMonitor.service.js';
import { buildXlsxReport, sendXlsx, xlsxFileName } from '../utils/xlsxReport.js';
import * as approval from '../services/approval.service.js';

export const getApprovalPolicyAdmin = asyncHandler(async (req, res) => {
  return ok(res, await approval.getApprovalPolicy({ fresh: true, actor: req.user }));
});

export const updateApprovalPolicyAdmin = asyncHandler(async (req, res) => {
  const updated = await approval.updateApprovalPolicy({ input: req.body, actor: req.user, meta: requestMeta(req) });
  return ok(res, updated, 'Approval policy updated.');
});

export const listApprovalTeamsAdmin = asyncHandler(async (req, res) => ok(res, await approval.listApprovalTeams()));
export const saveApprovalTeamAdmin = asyncHandler(async (req, res) => ok(res, await approval.updateApprovalTeam({ input: req.body, actor: req.user, meta: requestMeta(req) }), 'Approval team saved.'));
export const updateApprovalTeamAdmin = asyncHandler(async (req, res) => ok(res, await approval.updateApprovalTeam({ teamId: req.params.teamId, input: req.body, actor: req.user, meta: requestMeta(req) }), 'Approval team saved.'));

export const listMyRequestsAdmin = asyncHandler(async (req, res) => {
  const rows = await approval.listMyApprovalRequests({ req, status: req.query.status });
  return ok(res, rows);
});

export const listPendingApprovalsAdmin = asyncHandler(async (req, res) => {
  const rows = await approval.listPendingForMyApproval({ req });
  return ok(res, rows);
});

export const listApprovalHistoryAdmin = asyncHandler(async (req, res) => {
  const rows = await approval.listApprovalHistory({ req, status: req.query.status, operation: req.query.operation, module: req.query.module });
  return ok(res, rows);
});

export const listPendingRecordDeletesAdmin = asyncHandler(async (req, res) => {
  const rows = await approval.listPendingRecordDeletes({
    module: typeof req.query.module === 'string' ? req.query.module : undefined,
    recordType: typeof req.query.recordType === 'string' ? req.query.recordType : undefined,
  });
  return ok(res, rows);
});

export const createApprovalRequestAdmin = asyncHandler(async (req, res) => {
  const doc = await approval.createApprovalRequest({ input: req.body, req, meta: requestMeta(req) });
  return created(res, doc, doc.status === 'pending_approval' ? 'Request submitted for approval.' : 'Draft saved.');
});

export const submitApprovalRequestAdmin = asyncHandler(async (req, res) => {
  const doc = await approval.submitApprovalRequest({ requestId: req.params.id, reason: req.body?.reason, req, meta: requestMeta(req) });
  return ok(res, doc, 'Request submitted for approval.');
});

export const approveApprovalRequestAdmin = asyncHandler(async (req, res) => {
  const doc = await approval.approveApprovalRequest({
    requestId: req.params.id,
    reason: req.body?.reason,
    executeNow: req.body?.executeNow !== false,
    req,
    meta: requestMeta(req),
  });
  const next = doc.status === 'pending_approval' && doc.levels?.[doc.currentLevel];
  return ok(res, doc, doc.status === 'executed' ? 'Approved and executed.' : next ? `Step approved. Sent to ${next.name} (step ${doc.currentLevel + 1} of ${doc.levels.length}).` : 'Request approved.');
});

export const rejectApprovalRequestAdmin = asyncHandler(async (req, res) => {
  const doc = await approval.rejectApprovalRequest({ requestId: req.params.id, reason: req.body?.reason, req, meta: requestMeta(req) });
  return ok(res, doc, 'Request rejected.');
});

export const overrideApprovalRequestAdmin = asyncHandler(async (req, res) => ok(res, await approval.overrideApprovalRequest({ requestId: req.params.id, reason: req.body?.reason, req, meta: requestMeta(req) }), 'Approval request overridden and executed.'));
export const getTaskMonitorAdmin = asyncHandler(async (req, res) => ok(res, await getTaskMonitor({ req, query: req.query })));

/** GET /api/admin/approvals/monitor/export — the monitor's current view as Excel (same filters and visibility). */
export const exportTaskMonitorAdmin = asyncHandler(async (req, res) => {
  if (!isSuperAdmin(req.user)) await approval.assertDirectExecutionAllowed({ operation: 'sensitive_export', amount: 0, req });
  const monitor = await getTaskMonitor({ req, query: req.query });
  const sheet = taskMonitorSheet(monitor, req.query);
  const buffer = await buildXlsxReport({ ...sheet, meta: [...sheet.meta, ...(monitor.truncated ? [['Note', 'Only the newest 2000 requests were checked. Narrow the dates to get the rest.']] : [])], generatedBy: req.user.name || req.user.email || 'Admin' });
  void writeAudit({ actorId: req.user._id, actorRole: req.user.role, category: 'request', action: 'reports.export', module: 'reports', outcome: 'success', status: 200,
    detail: `Downloaded the approval task monitor (${monitor.view}) as Excel (${sheet.rows.length} rows)`, ...requestMeta(req) });
  return sendXlsx(res, buffer, xlsxFileName(`approval-tasks-${monitor.view}`));
});

export const getApprovalRequestDetailAdmin = asyncHandler(async (req, res) => ok(res, await approval.getApprovalRequestDetail({ requestId: req.params.id, req })));
export const addApprovalCommentAdmin = asyncHandler(async (req, res) => ok(res, await approval.addApprovalComment({ requestId: req.params.id, text: req.body?.text, req, meta: requestMeta(req) }), 'Comment added.'));
export const resolveApprovalNeedsReviewAdmin = asyncHandler(async (req, res) => ok(res, await approval.resolveNeedsReview({ requestId: req.params.id, action: req.body?.action, reason: req.body?.reason, req, meta: requestMeta(req) }), 'Execution review resolved.'));

export const cancelApprovalRequestAdmin = asyncHandler(async (req, res) => {
  const doc = await approval.cancelApprovalRequest({ requestId: req.params.id, reason: req.body?.reason, req, meta: requestMeta(req) });
  return ok(res, doc, 'Request cancelled.');
});

export const executeApprovalRequestAdmin = asyncHandler(async (req, res) => {
  const doc = await approval.executeApprovalRequest({ requestId: req.params.id, req, meta: requestMeta(req) });
  return ok(res, doc, 'Approved request executed.');
});

export const downloadApprovedExportAdmin = asyncHandler(async (req, res) => {
  const artifact = await approval.downloadApprovedExport({ requestId: req.params.id, req, meta: requestMeta(req) });
  res.set('Cache-Control', 'private, no-store');
  res.set('Content-Type', artifact.contentType || 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${artifact.filename || 'export.csv'}"`);
  return res.send(artifact.csvContent);
});
