import mongoose from 'mongoose';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { httpError } from '../utils/response.js';
import Seller from '../models/Seller.js';
import Payment from '../models/Payment.js';
import FbbShipment from '../models/FbbShipment.js';
import { sellerSubscriptionOverview, startSubscriptionCheckout, settleFbbSubscriptionPayment } from '../services/fbbSubscription.service.js';
import { createPickupRequest, cancelPickup, pickupInvoice } from '../services/fbbShipment.service.js';

/**
 * Seller side of Bulkimart Pickup: pickup packages, subscription checkout (existing Razorpay flow), and stock
 * pickup requests. Routes: /api/sellers/fbb/subscriptions… and /api/sellers/fbb/pickups… (seller.routes.js).
 * Every rule is enforced in the services; nothing here trusts the client beyond the values it validates.
 */
const sellerOf = async (req) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller) throw httpError(404, 'Seller profile not found');
  return seller;
};

// @route GET /api/sellers/fbb/subscriptions — packages on sale, the current/upcoming/pending subscription, history
export const getSellerFbbSubscriptions = asyncHandler(async (req, res) => {
  const seller = await sellerOf(req);
  res.status(200).json({ success: true, data: await sellerSubscriptionOverview(seller) });
});

// @route POST /api/sellers/fbb/subscriptions/checkout { planId, idempotencyKey } → { status, subscription, checkout? }
export const startSellerFbbSubscription = asyncHandler(async (req, res) => {
  const seller = await sellerOf(req);
  const data = await startSubscriptionCheckout({ seller, userId: req.user._id, planId: req.body?.planId, idempotencyKey: req.get('Idempotency-Key') || req.body?.idempotencyKey });
  res.status(200).json({ success: true, data });
});

// @route POST /api/sellers/fbb/subscriptions/verify — Razorpay Checkout result; checked against Razorpay before anything activates
export const verifySellerFbbSubscription = asyncHandler(async (req, res) => {
  const { orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  const payment = mongoose.isValidObjectId(orderId) && await Payment.findOne({ _id: orderId, userId: req.user._id, fbbSubscriptionId: { $exists: true } });
  if (!payment || payment.gateway?.orderId !== razorpay_order_id) throw httpError(404, 'Subscription payment not found');
  const { verifyRazorpayPaymentSignature, getRazorpayPaymentStatus } = await import('../services/razorpay.service.js');
  if (!verifyRazorpayPaymentSignature({ orderId: razorpay_order_id, paymentId: razorpay_payment_id, signature: razorpay_signature })) throw httpError(401, 'Payment verification failed');
  const live = await getRazorpayPaymentStatus({ orderId: razorpay_order_id, paymentId: razorpay_payment_id });
  if (live.orderId !== razorpay_order_id || live.paymentId !== razorpay_payment_id) throw httpError(400, 'Payment association mismatch');
  const result = await settleFbbSubscriptionPayment({ payment, state: live.state, gatewayOrderId: live.orderId, gatewayPaymentId: live.paymentId, amountPaise: live.amountPaise, currency: live.currency });
  res.status(200).json({ success: true, message: result.status === 'paid' ? 'Payment verified. Your pickup package is ready.' : 'Payment not confirmed yet.', data: result });
});

/** The request arrives as multipart: a JSON `payload` field plus the `invoice` file. Plain JSON (no file) is accepted too, and then refused for the missing invoice. */
const pickupInput = (req) => {
  if (typeof req.body?.payload !== 'string') return req.body || {};
  try { return JSON.parse(req.body.payload); } catch { throw httpError(400, 'The pickup request could not be read. Refresh and try again.'); }
};

// @route POST /api/sellers/fbb/pickups (multipart: payload, invoice)
export const createSellerFbbPickup = asyncHandler(async (req, res) => {
  const seller = await sellerOf(req);
  const input = pickupInput(req);
  const result = await createPickupRequest({ seller, input: { ...input, idempotencyKey: req.get('Idempotency-Key') || input.idempotencyKey }, file: req.file,
    contactName: req.user?.name, contactPhone: req.user?.phone });
  const { idempotencyKey: _k, ...shipment } = result.shipment;
  if (shipment.invoiceDocument) shipment.invoiceDocument = { name: shipment.invoiceDocument.name, format: shipment.invoiceDocument.format, sizeBytes: shipment.invoiceDocument.sizeBytes };
  res.status(result.alreadyRecorded ? 200 : 201).json({ success: true, message: result.alreadyRecorded ? 'Pickup already requested' : 'Pickup requested. Bulkimart will schedule the collection.', data: shipment });
});

// @route GET /api/sellers/fbb/pickups/:id — one pickup with its history and rider details
export const getSellerFbbPickup = asyncHandler(async (req, res) => {
  const seller = await sellerOf(req);
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid pickup');
  const doc = await FbbShipment.findOne({ _id: req.params.id, sellerId: seller._id })
    .select('-idempotencyKey -invoiceDocument.fileId -invoiceDocument.sha256 -pickupDispatch.assignedBy -pickedUpBy -cancellation.actorId -history.actorId')
    .populate('warehouseId', 'name code').populate('receiptId', 'receiptNo status postedAt lines').populate('subscriptionId', 'subscriptionNo planSnapshot.name').lean();
  if (!doc) throw httpError(404, 'Pickup not found');
  res.status(200).json({ success: true, data: doc });
});

// @route POST /api/sellers/fbb/pickups/:id/cancel { reason? } — only before collection
export const cancelSellerFbbPickup = asyncHandler(async (req, res) => {
  const seller = await sellerOf(req);
  const result = await cancelPickup({ shipmentId: req.params.id, actorType: 'seller', actorId: seller._id, sellerId: seller._id, reason: req.body?.reason });
  res.status(200).json({ success: true, message: result.allowanceRestored ? 'Pickup cancelled. The pickup was added back to your package.' : 'Pickup cancelled', data: { _id: result.shipment._id, status: result.shipment.status } });
});

// @route GET /api/sellers/fbb/pickups/:id/invoice — the seller's own uploaded invoice / challan
export const getSellerFbbPickupInvoice = asyncHandler(async (req, res) => {
  const seller = await sellerOf(req);
  const { buffer, document, shipmentNo } = await pickupInvoice({ shipmentId: req.params.id, sellerId: seller._id });
  res.set({ 'Content-Type': document.format === 'pdf' ? 'application/pdf' : `image/${document.format === 'jpg' ? 'jpeg' : 'png'}`, 'Content-Disposition': `inline; filename="${shipmentNo}-invoice.${document.format}"`,
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  res.send(buffer);
});
