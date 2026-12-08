import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok } from '../utils/response.js';
import {
  riderWalletView, submitRiderCashPayment, approveRiderCashPayment, rejectRiderCashPayment,
  ridersOwing, listRiderCashPayments, riderWalletAdminDetail,
} from '../services/riderWallet.service.js';

import RiderCashPayment from '../models/RiderCashPayment.js';
import { assertRecordAccess, getRecordScopeContext } from '../services/recordAccess.service.js';
import { maskPayloadForRequest } from '../services/masking.service.js';

// ---------------------------------------------------------------- rider (/api/delivery/wallet)
export const getMyWallet = asyncHandler(async (req, res) => ok(res, await riderWalletView(req.partner._id)));

// POST { amount (₹), method: 'upi'|'cash', reference, note? }
export const payMyWallet = asyncHandler(async (req, res) =>
  ok(res, await submitRiderCashPayment(req.partner, req.user._id, req.body || {}), 'Payment sent for approval'));

// ---------------------------------------------------------------- admin (/api/admin/rider-wallets, finance permission)
export const listRidersOwingAdmin = asyncHandler(async (req, res) => {
  const scope = await getRecordScopeContext(req, 'delivery');
  if (scope.scope === 'none') return ok(res, { debtLimitPaise: 50000, totals: { riders: 0, owedPaise: 0 }, rows: [], page: 1, limit: 20, totalPages: 1 });
  const data = await ridersOwing(req.query);
  let rows = data.rows || [];
  if (scope.scope !== 'all') {
    const allowed = new Set((scope.allowedIds || []).map(String));
    rows = rows.filter((r) => allowed.has(String(r.partnerId)));
  }
  return ok(res, { ...data, rows: await maskPayloadForRequest(req, 'delivery', rows) });
});
export const listRiderCashPaymentsAdmin = asyncHandler(async (req, res) => {
  const scope = await getRecordScopeContext(req, 'delivery');
  if (scope.scope === 'none') return ok(res, { rows: [], page: 1, limit: 20, totalPages: 1, total: 0 });
  const data = await listRiderCashPayments(req.query);
  let rows = data.rows || [];
  if (scope.scope !== 'all') {
    const allowed = new Set((scope.allowedIds || []).map(String));
    rows = rows.filter((r) => allowed.has(String(r.partnerId)));
  }
  return ok(res, { ...data, rows: await maskPayloadForRequest(req, 'delivery', rows), ...(scope.scope !== 'all' ? { total: rows.length } : {}) });
});
export const riderWalletDetailAdmin = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'delivery', req.params.partnerId);
  const data = await riderWalletAdminDetail(req.params.partnerId);
  return ok(res, { ...data, rider: await maskPayloadForRequest(req, 'delivery', data.rider) });
});
export const approveRiderCashPaymentAdmin = asyncHandler(async (req, res) => {
  const row = await RiderCashPayment.findById(req.params.id).select('partnerId').lean();
  if (row?.partnerId) await assertRecordAccess(req, 'delivery', row.partnerId);
  return ok(res, await approveRiderCashPayment(req.params.id, req.user._id, req.body || {}), 'Payment approved and added to the rider wallet');
});
export const rejectRiderCashPaymentAdmin = asyncHandler(async (req, res) => {
  const row = await RiderCashPayment.findById(req.params.id).select('partnerId').lean();
  if (row?.partnerId) await assertRecordAccess(req, 'delivery', row.partnerId);
  return ok(res, await rejectRiderCashPayment(req.params.id, req.user._id, req.body || {}), 'Payment rejected');
});
