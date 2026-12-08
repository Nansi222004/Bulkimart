import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, paginated } from '../utils/response.js';
import { requestMeta } from '../services/adminSecurity.service.js';
import * as assignment from '../services/assignment.service.js';

export const listAssignmentsAdmin = asyncHandler(async (req, res) => {
  const result = await assignment.listAssignments({
    module: req.params.module,
    assignedAdminId: req.query.assignedAdminId,
    departmentId: req.query.departmentId,
    status: req.query.status || 'active',
    page: req.query.page,
    limit: req.query.limit,
    req,
  });
  return paginated(res, result.rows, { page: result.page, limit: result.limit, total: result.total, scope: result.scope });
});

export const listAssignableRecordsAdmin = asyncHandler(async (req, res) => {
  const result = await assignment.listAssignableRecords({
    module: req.params.module,
    filterType: req.query.filter || 'all',
    assignedAdminId: req.query.assignedAdminId,
    page: req.query.page,
    limit: req.query.limit,
    req,
  });
  return paginated(res, result.rows, { page: result.page, limit: result.limit, total: result.total, scope: result.scope });
});

export const listAssignableStaffAdmin = asyncHandler(async (req, res) => {
  const rows = await assignment.listAssignableStaff({ module: req.params.module, req });
  return ok(res, rows);
});

export const getAssignmentHistoryAdmin = asyncHandler(async (req, res) => {
  const doc = await assignment.getAssignmentHistory({ module: req.params.module, recordId: req.params.recordId, req });
  return ok(res, doc);
});

export const assignRecordAdmin = asyncHandler(async (req, res) => {
  const doc = await assignment.assignRecord({
    module: req.params.module,
    recordId: req.params.recordId,
    assignedAdminId: req.body?.assignedAdminId,
    note: req.body?.note,
    req,
    meta: requestMeta(req),
  });
  return ok(res, doc, 'Record assigned.');
});

export const bulkAssignRecordsAdmin = asyncHandler(async (req, res) => {
  const result = await assignment.bulkAssignRecords({
    module: req.params.module,
    recordIds: req.body?.recordIds,
    assignedAdminId: req.body?.assignedAdminId,
    note: req.body?.note,
    req,
    meta: requestMeta(req),
  });
  return ok(res, result, `${result.count} record(s) assigned.`);
});

export const unassignRecordAdmin = asyncHandler(async (req, res) => {
  const doc = await assignment.unassignRecord({
    module: req.params.module,
    recordId: req.params.recordId,
    note: req.body?.note,
    req,
    meta: requestMeta(req),
  });
  return ok(res, doc, 'Assignment removed.');
});
