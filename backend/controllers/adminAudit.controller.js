import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, paginated } from '../utils/response.js';
import {
  getAuditLogById,
  getAuditLogMeta,
  queryAuditLogs,
} from '../services/adminAuditQuery.service.js';

export const listAuditLogs = asyncHandler(async (req, res) => {
  const result = await queryAuditLogs({ req, query: req.query });
  return paginated(res, result.rows, {
    page: result.page,
    limit: result.limit,
    total: result.total,
    pages: result.pages,
  });
});

export const getAuditLogMetaCtrl = asyncHandler(async (req, res) => {
  const meta = await getAuditLogMeta({ req });
  return ok(res, meta);
});

export const getAuditLogDetail = asyncHandler(async (req, res) => {
  const row = await getAuditLogById({ req, id: req.params.id });
  return ok(res, row);
});
