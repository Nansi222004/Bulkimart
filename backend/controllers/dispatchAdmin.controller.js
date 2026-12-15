// Admin: rider assignment & cancellation rules (DispatchPolicy) and the rider / seller cancellations list.
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok } from '../utils/response.js';
import { dispatchPolicyForAdmin, saveDispatchPolicy } from '../services/dispatchPolicy.service.js';
import { listCancellationCharges, decideCancellationCharge } from '../services/cancellationCharges.service.js';
import { listSellerHeldCod, recordSellerCodForAdmin } from '../services/orderFinance.service.js';

export const getDispatchPolicyForAdmin = asyncHandler(async (_req, res) => ok(res, await dispatchPolicyForAdmin()));

export const setDispatchPolicyForAdmin = asyncHandler(async (req, res) =>
  ok(res, await saveDispatchPolicy(req.body || {}, req.user?._id), 'Assignment and cancellation rules saved'));

export const listCancellationsForAdmin = asyncHandler(async (req, res) =>
  ok(res, await listCancellationCharges({ party: req.query.party, status: req.query.status, page: req.query.page, limit: req.query.limit })));

export const decideCancellationForAdmin = asyncHandler(async (req, res) => {
  const updated = await decideCancellationCharge(req.params.id, req.user?._id, req.body || {});
  return ok(res, updated, updated.status === 'reversed' ? 'Charge reversed' : updated.status === 'excused' ? 'Cancellation excused' : 'Cancellation counted');
});

export const listSellerCodForAdmin = asyncHandler(async (req, res) =>
  ok(res, await listSellerHeldCod({ status: req.query.status, page: req.query.page, limit: req.query.limit })));

// Retry when recording the store's cash at delivery failed (the order's earnings wait for it).
export const recordSellerCodForAdminCtrl = asyncHandler(async (req, res) => {
  const cash = await recordSellerCodForAdmin({ orderId: req.params.id });
  return ok(res, { status: cash.status, sharePaise: cash.storeSharePaise }, 'Recorded: the cash is set against the store\'s payouts');
});
