import mongoose from 'mongoose';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, created, httpError } from '../utils/response.js';
import Payment from '../models/Payment.js';
import RiderDeposit from '../models/RiderDeposit.js';
import { assertRecordAccess, getRecordScopeContext } from '../services/recordAccess.service.js';
import { maskPayloadForRequest } from '../services/masking.service.js';
import {
  riderDepositSummary, createCashDeposit, startOnlineDeposit, settleRiderDepositPayment,
  confirmCashDeposit, rejectCashDeposit, listRiderDepositsAdmin, applyRiderDepositCredit,
} from '../services/riderDeposit.service.js';

// ---------------------------------------------------------------- rider (/api/delivery/deposits)
export const getMyDeposits = asyncHandler(async (req, res) => ok(res, await riderDepositSummary(req.partner)));

// POST { amount (₹), groupRef? } -> Razorpay checkout for a UPI deposit.
export const startMyOnlineDeposit = asyncHandler(async (req, res) =>
  ok(res, await startOnlineDeposit({ partner: req.partner, userId: req.user._id, amount: req.body?.amount, groupRef: req.body?.groupRef })));

export const verifyMyDepositPayment = asyncHandler(async (req, res) => {
  const { orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  const payment = mongoose.isValidObjectId(orderId) && await Payment.findOne({ _id: orderId, userId: req.user._id, riderDepositId: { $exists: true } });
  if (!payment || payment.gateway?.orderId !== razorpay_order_id) throw httpError(404, 'Deposit payment not found');
  const { verifyRazorpayPaymentSignature, getRazorpayPaymentStatus } = await import('../services/razorpay.service.js');
  if (!verifyRazorpayPaymentSignature({ orderId: razorpay_order_id, paymentId: razorpay_payment_id, signature: razorpay_signature })) throw httpError(401, 'Payment verification failed');
  const live = await getRazorpayPaymentStatus({ orderId: razorpay_order_id, paymentId: razorpay_payment_id });
  if (live.orderId !== razorpay_order_id || live.paymentId !== razorpay_payment_id) throw httpError(400, 'Payment association mismatch');
  const result = await settleRiderDepositPayment({ payment, state: live.state, gatewayOrderId: live.orderId, gatewayPaymentId: live.paymentId, amountPaise: live.amountPaise, currency: live.currency });
  res.status(200).json({ success: true, message: result.status === 'paid' ? 'Deposit received. Thank you!' : 'Payment not confirmed yet.', data: result });
});

// POST multipart { amount, location, receiverName, note?, groupRef?, receipt: photo }
export const createMyCashDeposit = asyncHandler(async (req, res) => {
  const body = req.body || {};
  if (!req.file) throw httpError(400, 'Add a photo of the deposit receipt');
  if (!/^image\/(jpeg|png|webp)$/.test(req.file.mimetype)) throw httpError(400, 'Upload a JPEG, PNG or WEBP photo of the receipt.');
  if (String(body.location || '').trim().length < 3) throw httpError(400, 'Enter where you deposited the cash (hub, office or address)');
  if (String(body.receiverName || '').trim().length < 2) throw httpError(400, 'Enter the name of the person who received the cash');
  if (await RiderDeposit.exists({ partnerId: req.partner._id, status: 'pending_confirmation' })) throw httpError(409, 'You already have a cash deposit waiting for confirmation.');
  const { uploadToCloudinary } = await import('../services/cloudinary.service.js');
  const { mediaContext } = await import('../services/media.service.js');
  const receiptPhotoUrl = await uploadToCloudinary(req.file.buffer, `rider-deposits/${req.partner._id}`, mediaContext(req, req.file));
  return created(res, await createCashDeposit({ partner: req.partner, userId: req.user._id, input: body, receiptPhotoUrl, groupRef: body.groupRef }),
    'Cash deposit sent. It counts once Bulkimart confirms it.');
});

// ---------------------------------------------------------------- admin (/api/admin/rider-wallets/deposits, finance permission)
export const listRiderDepositsAdminCtrl = asyncHandler(async (req, res) => {
  const scope = await getRecordScopeContext(req, 'delivery');
  if (scope.scope === 'none') return ok(res, { rows: [], page: 1, limit: 20, total: 0, totalPages: 1 });
  const data = await listRiderDepositsAdmin(req.query);
  let rows = data.rows || [];
  if (scope.scope !== 'all') {
    const allowed = new Set((scope.allowedIds || []).map(String));
    rows = rows.filter((r) => allowed.has(String(r.partnerId)));
  }
  return ok(res, { ...data, rows: await maskPayloadForRequest(req, 'delivery', rows), ...(scope.scope !== 'all' ? { total: rows.length } : {}) });
});

const assertDepositAccess = async (req) => {
  const row = mongoose.isValidObjectId(req.params.id) && await RiderDeposit.findById(req.params.id).select('partnerId').lean();
  if (row?.partnerId) await assertRecordAccess(req, 'delivery', row.partnerId);
};

// POST { amount? (₹ actually received, default: reported), note? }
export const confirmRiderDepositAdmin = asyncHandler(async (req, res) => {
  await assertDepositAccess(req);
  return ok(res, await confirmCashDeposit(req.params.id, req.user._id, req.body || {}), 'Cash deposit confirmed and applied');
});

// POST { reason }
export const rejectRiderDepositAdmin = asyncHandler(async (req, res) => {
  await assertDepositAccess(req);
  return ok(res, await rejectCashDeposit(req.params.id, req.user._id, req.body || {}), 'Cash deposit rejected');
});

// POST: apply any unapplied deposit credit of this rider now (e.g. after an order dispute was resolved).
export const applyRiderDepositCreditAdmin = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.partnerId)) throw httpError(400, 'Invalid rider');
  await assertRecordAccess(req, 'delivery', req.params.partnerId);
  const last = await RiderDeposit.findOne({ partnerId: req.params.partnerId, status: { $in: ['paid', 'confirmed'] } }).sort({ createdAt: -1 }).select('_id').lean();
  if (!last) throw httpError(409, 'This rider has no deposits.');
  const allocations = await applyRiderDepositCredit({ partnerId: req.params.partnerId, depositId: last._id, actorId: req.user._id });
  return ok(res, { allocations }, allocations.length ? 'Deposit credit applied' : 'Nothing could be applied right now');
});
