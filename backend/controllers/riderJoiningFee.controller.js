import mongoose from 'mongoose';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, httpError } from '../utils/response.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import Payment from '../models/Payment.js';
import {
  getRiderJoiningFee, chooseJoiningFee, startJoiningFeeCheckout, settleJoiningFeePayment,
  listJoiningFeesAdmin, waiveJoiningFee, joiningFeeTerms,
} from '../services/riderJoiningFee.service.js';
import { getFinancePolicy, saveJoiningFeeSettings } from '../services/financePolicy.service.js';
import { assertRecordAccess } from '../services/recordAccess.service.js';

/** The signed-in user's rider profile (registration or approved). */
const myPartner = async (req) => {
  const partner = await DeliveryPartner.findOne({ userId: req.user._id });
  if (!partner) throw httpError(404, 'Start your rider registration first');
  return partner;
};

// ---------------------------------------------------------------- rider (/api/delivery/joining-fee)
// GET → { required, terms: { feePaise, payNowPaise, deductionPercent } | null, canChange, fee }
export const getMyJoiningFee = asyncHandler(async (req, res) => ok(res, await getRiderJoiningFee(await myPartner(req))));

// POST /choice { choice: 'pay_now' | 'from_earnings' }
export const chooseMyJoiningFee = asyncHandler(async (req, res) => {
  const partner = await myPartner(req);
  await chooseJoiningFee({ partner, userId: req.user._id, choice: req.body?.choice });
  return ok(res, await getRiderJoiningFee(partner), 'Saved');
});

// POST /checkout → { fee, checkout } for Razorpay Checkout (the whole pay-now price, or what is left)
export const startMyJoiningFeeCheckout = asyncHandler(async (req, res) =>
  ok(res, await startJoiningFeeCheckout({ partner: await myPartner(req), userId: req.user._id })));

// POST /verify — Razorpay Checkout result; checked with Razorpay before anything counts as paid
export const verifyMyJoiningFeePayment = asyncHandler(async (req, res) => {
  const { orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  const payment = mongoose.isValidObjectId(orderId) && await Payment.findOne({ _id: orderId, userId: req.user._id, riderJoiningFeeId: { $exists: true } });
  if (!payment || payment.gateway?.orderId !== razorpay_order_id) throw httpError(404, 'Joining fee payment not found');
  const { verifyRazorpayPaymentSignature, getRazorpayPaymentStatus } = await import('../services/razorpay.service.js');
  if (!verifyRazorpayPaymentSignature({ orderId: razorpay_order_id, paymentId: razorpay_payment_id, signature: razorpay_signature })) throw httpError(401, 'Payment verification failed');
  const live = await getRazorpayPaymentStatus({ orderId: razorpay_order_id, paymentId: razorpay_payment_id });
  if (live.orderId !== razorpay_order_id || live.paymentId !== razorpay_payment_id) throw httpError(400, 'Payment association mismatch');
  const result = await settleJoiningFeePayment({ payment, state: live.state, gatewayOrderId: live.orderId, gatewayPaymentId: live.paymentId, amountPaise: live.amountPaise, currency: live.currency });
  res.status(200).json({ success: true, message: result.status === 'paid' ? 'Payment received. Thank you!' : 'Payment not confirmed yet.', data: result });
});

// ---------------------------------------------------------------- admin (/api/admin/rider-wallets/joining-fees, finance permission)
export const listJoiningFeesAdminCtrl = asyncHandler(async (req, res) => ok(res, await listJoiningFeesAdmin(req.query)));

export const getJoiningFeeSettingsAdmin = asyncHandler(async (req, res) => {
  const policy = await getFinancePolicy();
  return ok(res, {
    joiningFeeEnabled: Boolean(policy.joiningFeeEnabled), joiningFee: policy.joiningFee || 0, joiningFeePayNow: policy.joiningFeePayNow ?? null,
    joiningFeeDeductionPercent: policy.joiningFeeDeductionPercent ?? 20, revision: policy.revision, terms: await joiningFeeTerms(),
  });
});

export const saveJoiningFeeSettingsAdmin = asyncHandler(async (req, res) => {
  const policy = await saveJoiningFeeSettings(req.body || {}, req.user._id);
  return ok(res, {
    joiningFeeEnabled: Boolean(policy.joiningFeeEnabled), joiningFee: policy.joiningFee || 0, joiningFeePayNow: policy.joiningFeePayNow ?? null,
    joiningFeeDeductionPercent: policy.joiningFeeDeductionPercent ?? 20, revision: policy.revision, terms: await joiningFeeTerms(),
  }, 'Joining fee settings saved');
});

// POST /:partnerId/waive { reason }
export const waiveJoiningFeeAdmin = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'delivery', req.params.partnerId);
  return ok(res, await waiveJoiningFee({ partnerId: req.params.partnerId, adminId: req.user._id, reason: req.body?.reason }), 'Joining fee waived');
});
