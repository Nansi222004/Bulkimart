import mongoose from 'mongoose';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, httpError } from '../utils/response.js';
import Seller from '../models/Seller.js';
import Payment from '../models/Payment.js';
import {
  getSellerJoiningFee, chooseSellerJoiningFee, startSellerJoiningFeeCheckout, settleSellerJoiningFeePayment,
  listSellerJoiningFeesAdmin, waiveSellerJoiningFee, sellerJoiningFeeTerms, sellerJoiningFeeForAdmin,
} from '../services/sellerJoiningFee.service.js';
import { getFinancePolicy, saveSellerJoiningFeeSettings } from '../services/financePolicy.service.js';
import { assertRecordAccess } from '../services/recordAccess.service.js';

/** The signed-in user's seller profile (registration or approved). */
const mySeller = async (req) => {
  const seller = await Seller.findOne({ userId: req.user._id });
  if (!seller) throw httpError(404, 'Start your seller registration first');
  return seller;
};

// ---------------------------------------------------------------- seller (/api/sellers/joining-fee)
// GET → { registered, required, terms: { feePaise, payNowPaise, deductionPercent } | null, canChange, fee }
// Before the seller record exists (the website saves every registration step at Submit), it returns the terms only,
// so the review page can show the fee; the choice is made once the details are saved.
export const getMySellerJoiningFee = asyncHandler(async (req, res) => {
  const seller = await Seller.findOne({ userId: req.user._id });
  if (!seller) {
    const terms = await sellerJoiningFeeTerms();
    return ok(res, { registered: false, required: terms.enabled, terms: terms.enabled ? terms : null, canChange: false, fee: null });
  }
  return ok(res, { registered: true, ...(await getSellerJoiningFee(seller)) });
});

// POST /choice { choice: 'pay_now' | 'from_earnings' }
export const chooseMySellerJoiningFee = asyncHandler(async (req, res) => {
  const seller = await mySeller(req);
  await chooseSellerJoiningFee({ seller, userId: req.user._id, choice: req.body?.choice });
  return ok(res, { registered: true, ...(await getSellerJoiningFee(seller)) }, 'Saved');
});

// POST /checkout → { fee, checkout } for Razorpay Checkout (the whole pay-now price, or what is left)
export const startMySellerJoiningFeeCheckout = asyncHandler(async (req, res) =>
  ok(res, await startSellerJoiningFeeCheckout({ seller: await mySeller(req), userId: req.user._id })));

// POST /verify — Razorpay Checkout result; checked with Razorpay before anything counts as paid
export const verifyMySellerJoiningFeePayment = asyncHandler(async (req, res) => {
  const { orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  const payment = mongoose.isValidObjectId(orderId) && await Payment.findOne({ _id: orderId, userId: req.user._id, sellerJoiningFeeId: { $exists: true } });
  if (!payment || payment.gateway?.orderId !== razorpay_order_id) throw httpError(404, 'Joining fee payment not found');
  const { verifyRazorpayPaymentSignature, getRazorpayPaymentStatus } = await import('../services/razorpay.service.js');
  if (!verifyRazorpayPaymentSignature({ orderId: razorpay_order_id, paymentId: razorpay_payment_id, signature: razorpay_signature })) throw httpError(401, 'Payment verification failed');
  const live = await getRazorpayPaymentStatus({ orderId: razorpay_order_id, paymentId: razorpay_payment_id });
  if (live.orderId !== razorpay_order_id || live.paymentId !== razorpay_payment_id) throw httpError(400, 'Payment association mismatch');
  const result = await settleSellerJoiningFeePayment({ payment, state: live.state, gatewayOrderId: live.orderId, gatewayPaymentId: live.paymentId, amountPaise: live.amountPaise, currency: live.currency });
  res.status(200).json({ success: true, message: result.status === 'paid' ? 'Payment received. Thank you!' : 'Payment not confirmed yet.', data: result });
});

// ---------------------------------------------------------------- admin (/api/admin/finance/seller-joining-fees, finance permission)
const settingsView = async (policy) => ({
  sellerJoiningFeeEnabled: Boolean(policy.sellerJoiningFeeEnabled), sellerJoiningFee: policy.sellerJoiningFee || 0,
  sellerJoiningFeePayNow: policy.sellerJoiningFeePayNow ?? null, sellerJoiningFeeDeductionPercent: policy.sellerJoiningFeeDeductionPercent ?? 20,
  revision: policy.revision, terms: await sellerJoiningFeeTerms(),
});

export const listSellerJoiningFeesAdminCtrl = asyncHandler(async (req, res) => ok(res, await listSellerJoiningFeesAdmin(req.query)));

export const getSellerJoiningFeeSettingsAdmin = asyncHandler(async (req, res) => ok(res, await settingsView(await getFinancePolicy())));

export const saveSellerJoiningFeeSettingsAdmin = asyncHandler(async (req, res) =>
  ok(res, await settingsView(await saveSellerJoiningFeeSettings(req.body || {}, req.user._id)), 'Seller joining fee settings saved'));

// GET /:sellerId → the seller's fee with its history and payments (null when they have none)
export const getSellerJoiningFeeAdmin = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'sellers', req.params.sellerId);
  return ok(res, await sellerJoiningFeeForAdmin(req.params.sellerId));
});

// POST /:sellerId/waive { reason }
export const waiveSellerJoiningFeeAdmin = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'sellers', req.params.sellerId);
  return ok(res, await waiveSellerJoiningFee({ sellerId: req.params.sellerId, adminId: req.user._id, reason: req.body?.reason }), 'Joining fee waived');
});
