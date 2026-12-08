import mongoose from 'mongoose';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { httpError, ok } from '../utils/response.js';
import { parseReportQuery, overviewReport, customersReport, vendorsReport, deliveryReport, ordersReport, exportReport } from '../services/adminReports.service.js';
import { getRecordScopeContext } from '../services/recordAccess.service.js';
import { resolveMaskedFieldsForRequest } from '../services/masking.service.js';
import { assertDirectExecutionAllowed } from '../services/approval.service.js';

// Read-only admin reports. Routing applies auth, admin and manage_finance.
const handlers = { overview: overviewReport, customers: customersReport, vendors: vendorsReport, delivery: deliveryReport, orders: ordersReport };
const noStore = res => res.set('Cache-Control', 'no-store');
const SCOPE_MODULE_FOR_REPORT = { overview: 'reports', customers: 'customers', vendors: 'sellers', delivery: 'delivery', orders: 'orders' };

const attachReportScope = async (req, report, params) => {
  const reportsScope = await getRecordScopeContext(req, 'reports');
  const modScope = await getRecordScopeContext(req, SCOPE_MODULE_FOR_REPORT[report] || 'reports');
  const maskedSet = await resolveMaskedFieldsForRequest(req);
  return { ...params, _scope: { reports: reportsScope, target: modScope }, _maskedSet: maskedSet };
};

export const getReport = report => asyncHandler(async (req, res) => {
  const { report: _ignored, ...query } = req.query;
  const params = await attachReportScope(req, report, parseReportQuery(report, query));
  noStore(res);
  return ok(res, await handlers[report](params));
});

/** One order of the Order Payments report, with the same figures as its row (the report's order detail page). */
export const getReportOrder = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.orderId)) throw httpError(400, 'Invalid order');
  const params = await attachReportScope(req, 'orders', parseReportQuery('orders', {}));
  noStore(res);
  return ok(res, await ordersReport(params, { orderId: req.params.orderId }));
});

export const exportAdminReport = asyncHandler(async (req, res) => {
  await assertDirectExecutionAllowed({ operation: 'sensitive_export', amount: 0, req });
  const { report, ...query } = req.query;
  const params = await attachReportScope(req, typeof report === 'string' ? report : '', parseReportQuery(typeof report === 'string' ? report : '', query));
  const { filename, csv } = await exportReport(report, params);
  noStore(res);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  // BOM so spreadsheet apps read ₹ and names in UTF-8.
  return res.send(`﻿${csv}`);
});
