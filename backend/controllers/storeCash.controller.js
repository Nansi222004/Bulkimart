// Seller: COD the store collected on orders it delivered itself, Bulkimart's share and "Pay now" (storeCash.service.js).
import mongoose from 'mongoose';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, httpError } from '../utils/response.js';
import Seller from '../models/Seller.js';
import Payment from '../models/Payment.js';
import { storeCashSummary, startStoreCashPayment, settleStoreCashPayment } from '../services/storeCash.service.js';

const sellerOf = async (req) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller) throw httpError(404, 'Seller profile not found');
  return seller;
};

// GET /api/sellers/store-cash
export const getMyStoreCash = asyncHandler(async (req, res) => {
  const seller = await sellerOf(req);
  const { owedPaise, ...summary } = await storeCashSummary(seller._id, { withOrders: true });
  return ok(res, summary);
});

// POST /api/sellers/store-cash/payments { amount? } -> Razorpay checkout (amount defaults to what is owed now)
export const startMyStoreCashPayment = asyncHandler(async (req, res) =>
  ok(res, await startStoreCashPayment({ seller: await sellerOf(req), userId: req.user._id, amount: req.body?.amount })));

// POST /api/sellers/store-cash/payments/verify
export const verifyMyStoreCashPayment = asyncHandler(async (req, res) => {
  const { orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  const payment = mongoose.isValidObjectId(orderId) && await Payment.findOne({ _id: orderId, userId: req.user._id, storeCashSellerId: { $exists: true } });
  if (!payment || payment.gateway?.orderId !== razorpay_order_id) throw httpError(404, 'Payment not found');
  const { verifyRazorpayPaymentSignature, getRazorpayPaymentStatus } = await import('../services/razorpay.service.js');
  if (!verifyRazorpayPaymentSignature({ orderId: razorpay_order_id, paymentId: razorpay_payment_id, signature: razorpay_signature })) throw httpError(401, 'Payment verification failed');
  const live = await getRazorpayPaymentStatus({ orderId: razorpay_order_id, paymentId: razorpay_payment_id });
  if (live.orderId !== razorpay_order_id || live.paymentId !== razorpay_payment_id) throw httpError(400, 'Payment association mismatch');
  const result = await settleStoreCashPayment({ payment, state: live.state, gatewayOrderId: live.orderId, gatewayPaymentId: live.paymentId, amountPaise: live.amountPaise, currency: live.currency });
  res.status(200).json({ success: true, message: result.status === 'paid' ? 'Payment received. Thank you!' : 'Payment not confirmed yet.', data: result });
});
