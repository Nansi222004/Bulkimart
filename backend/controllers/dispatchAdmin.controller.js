// Admin: rider assignment & cancellation rules (DispatchPolicy) and the rider / seller cancellations list.
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok } from '../utils/response.js';
import { dispatchPolicyForAdmin, saveDispatchPolicy } from '../services/dispatchPolicy.service.js';
import DispatchPolicy from '../models/DispatchPolicy.js';
import { diffAuditFields, recordDomainAudit } from '../services/auditDiff.service.js';
import { listCancellationCharges, decideCancellationCharge } from '../services/cancellationCharges.service.js';
import { listSellerHeldCod, recordSellerCodForAdmin } from '../services/orderFinance.service.js';

export const getDispatchPolicyForAdmin = asyncHandler(async (_req, res) => ok(res, await dispatchPolicyForAdmin()));

export const setDispatchPolicyForAdmin = asyncHandler(async (req, res) => {
  const prevPolicy = await DispatchPolicy.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
  const saved = await saveDispatchPolicy(req.body || {}, req.user?._id);
  const policyFields = ['maxRadiusKm', 'stepKm', 'batchSize', 'riderChargesEnabled', 'riderFreeCancelsPerDay', 'riderCancelChargePaise', 'sellerPenaltyEnabled', 'sellerFreeCancels', 'sellerWindowDays', 'sellerPenaltyPaise'];
  const diff = diffAuditFields(prevPolicy, saved, policyFields);
  await recordDomainAudit({
    req, module: 'delivery', action: 'delivery.dispatch_policy_updated', recordType: 'dispatch_policy',
    recordId: saved?._id || 'dispatch-policy', recordName: 'Dispatch Policy',
    before: prevPolicy ? diff.before : null, after: prevPolicy ? diff.after : diff.after,
    detail: 'Updated rider assignment and cancellation rules',
  });
  return ok(res, saved, 'Assignment and cancellation rules saved');
});

export const listCancellationsForAdmin = asyncHandler(async (req, res) =>
  ok(res, await listCancellationCharges({ party: req.query.party, status: req.query.status, page: req.query.page, limit: req.query.limit })));

export const decideCancellationForAdmin = asyncHandler(async (req, res) => {
  const updated = await decideCancellationCharge(req.params.id, req.user?._id, req.body || {});
  await recordDomainAudit({
    req, module: 'delivery', action: `delivery.cancellation_${updated.status}`, recordType: 'cancellation_charge',
    recordId: updated._id, recordName: String(updated._id),
    before: { status: 'pending' }, after: { status: updated.status },
    reason: req.body?.reason, detail: `Cancellation charge decision: ${updated.status}`,
  });
  return ok(res, updated, updated.status === 'reversed' ? 'Charge reversed' : updated.status === 'excused' ? 'Cancellation excused' : 'Cancellation counted');
});

export const listSellerCodForAdmin = asyncHandler(async (req, res) =>
  ok(res, await listSellerHeldCod({ status: req.query.status, page: req.query.page, limit: req.query.limit })));

// Retry when recording the store's cash at delivery failed (the order's earnings wait for it).
export const recordSellerCodForAdminCtrl = asyncHandler(async (req, res) => {
  const cash = await recordSellerCodForAdmin({ orderId: req.params.id });
  return ok(res, { status: cash.status, sharePaise: cash.storeSharePaise }, 'Recorded: the cash is set against the store\'s payouts');
});
