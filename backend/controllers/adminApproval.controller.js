import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, created } from '../utils/response.js';
import { requestMeta } from '../services/adminSecurity.service.js';
import * as approval from '../services/approval.service.js';

export const getApprovalPolicyAdmin = asyncHandler(async (req, res) => {
  return ok(res, await approval.getApprovalPolicy({ fresh: true, actor: req.user }));
});

export const updateApprovalPolicyAdmin = asyncHandler(async (req, res) => {
  const updated = await approval.updateApprovalPolicy({ input: req.body, actor: req.user, meta: requestMeta(req) });
  return ok(res, updated, 'Approval policy updated.');
});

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
  return ok(res, doc, doc.status === 'executed' ? 'Approved and executed.' : 'Request approved.');
});

export const rejectApprovalRequestAdmin = asyncHandler(async (req, res) => {
  const doc = await approval.rejectApprovalRequest({ requestId: req.params.id, reason: req.body?.reason, req, meta: requestMeta(req) });
  return ok(res, doc, 'Request rejected.');
});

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
