import mongoose from 'mongoose';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, httpError, getPagination } from '../utils/response.js';
import Order from '../models/Order.js';
import CourierEventLog from '../models/CourierEventLog.js';
import { listCourierShipments, pollForwardShipment, COURIER_SHIPMENT_BUCKETS } from '../services/courierTracking.service.js';
import { assertRecordAccess, getRecordScopeContext } from '../services/recordAccess.service.js';
import { maskPayloadForRequest } from '../services/masking.service.js';
import { shiprocketEnvironment } from '../config/shiprocketEnvironment.js';

/** Admin tracking of every Shiprocket shipment (deliveries and return pickups). Orders permission. */

// @route GET /api/admin/shiprocket/shipments?direction=forward|return&bucket=all|not_booked|in_transit|delivered|problem&q=&page=
export const getCourierShipments = asyncHandler(async (req, res) => {
  const direction = req.query.direction === 'return' ? 'return' : 'forward';
  const bucket = COURIER_SHIPMENT_BUCKETS.includes(req.query.bucket) ? req.query.bucket : 'all';
  const { page, limit } = getPagination(req.query, 25, 100);
  const module = direction === 'return' ? 'returns' : 'orders';
  const scope = await getRecordScopeContext(req, module);
  if (scope.scope === 'none' || (scope.scope !== 'all' && !scope.allowedIds?.length)) return ok(res, { rows: [], total: 0, page, limit });
  let mode = 'unavailable';
  try { mode = shiprocketEnvironment().mode; } catch { /* not configured: shown on the screen */ }
  const data = await listCourierShipments({ direction, bucket, q: req.query.q, page, limit, allowedIds: scope.scope === 'all' ? undefined : scope.allowedIds });
  return ok(res, { ...data, mode, rows: await maskPayloadForRequest(req, module, data.rows) });
});

// @route GET /api/admin/shiprocket/shipments/:orderId/events — courier events Bulkimart received for one order
export const getCourierShipmentEvents = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.orderId)) throw httpError(400, 'Invalid order');
  await assertRecordAccess(req, 'orders', req.params.orderId);
  const events = await CourierEventLog.find({ orderId: req.params.orderId }).sort({ createdAt: -1 }).limit(100)
    .select('kind direction environment awb statusId status outcome detail createdAt').lean();
  return ok(res, events);
});

// @route POST /api/admin/shiprocket/shipments/:orderId/refresh — ask Shiprocket for the latest status now
export const refreshCourierShipment = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.orderId)) throw httpError(400, 'Invalid order');
  await assertRecordAccess(req, 'orders', req.params.orderId);
  let environment;
  try { environment = shiprocketEnvironment().mode; } catch { throw httpError(503, 'Shiprocket is not configured on this server'); }
  if (environment === 'mock') throw httpError(409, 'Shiprocket is in mock mode on this server, so there is no real tracking to fetch');
  const order = await Order.findOne({ _id: req.params.orderId, deliveryType: 'shiprocket' }).select('_id shiprocket.shipmentId shiprocket.awb shiprocket.environment');
  if (!order?.shiprocket?.shipmentId) throw httpError(409, 'This order has no Shiprocket shipment yet');
  const provider = await import('../services/shiprocket.service.js');
  let result;
  try {
    result = await pollForwardShipment({ order, provider, environment });
  } catch (err) {
    // Our own refusals (e.g. a tracking conflict) pass through; a provider/network failure never leaks its status.
    if (err.status && !err.isAxiosError) throw err;
    throw httpError(502, 'Shiprocket did not answer. Try again in a minute.');
  }
  const fresh = await Order.findById(order._id).select('status shiprocket.trackingStatus shiprocket.trackingUpdatedAt shiprocket.trackingCheckedAt').lean();
  const message = !result ? 'Shiprocket has no tracking status for this shipment yet'
    : result.applied ? 'New tracking status applied' : 'Checked: no change since the last update';
  return ok(res, { outcome: result?.outcome || 'no_status', order: fresh }, message);
});

/* ------------------------------------------------------------------ forward shipment cancellation ------------- */

const auditCancellation = async (req, { order, action, before, after, outcome = 'success', reason, detail }) => {
  const { recordDomainAudit } = await import('../services/auditDiff.service.js');
  // Never tokens, provider payloads or payment details: only states, ids and the human reason.
  return recordDomainAudit({ req, action, module: 'orders', recordType: 'order', recordId: order?._id, recordName: order?.orderNo,
    before, after, reason, detail, outcome, status: outcome === 'success' ? 200 : 409 }).catch(() => null);
};
const cancellationSnapshot = (order) => order && ({
  orderStatus: order.status, shipmentId: order.shiprocket?.shipmentId, awb: order.shiprocket?.awb,
  cancellation: order.shiprocket?.cancellation?.state || null, requestedBy: order.shiprocket?.cancellation?.requestedBy?.kind || null,
});

// @route GET /api/admin/shiprocket/shipments/:orderId/cancellation — what the admin's Cancel dialog shows
export const getShipmentCancellation = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.orderId)) throw httpError(400, 'Invalid order');
  await assertRecordAccess(req, 'orders', req.params.orderId);
  const { cancellationEligibility } = await import('../services/shipmentCancellation.service.js');
  const order = await Order.findById(req.params.orderId).select('orderNo status paymentMethod pricing.totalAmount deliveryType fbb.handedOverAt shiprocket.orderId shiprocket.shipmentId shiprocket.awb shiprocket.courier shiprocket.trackingStatus shiprocket.trackingRank shiprocket.exception.status shiprocket.cancellation').lean();
  if (!order) throw httpError(404, 'Order not found');
  const c = order.shiprocket?.cancellation || null;
  return ok(res, {
    orderNo: order.orderNo, status: order.status, paymentMethod: order.paymentMethod, amount: order.pricing?.totalAmount,
    shipment: { orderId: order.shiprocket?.orderId, shipmentId: order.shiprocket?.shipmentId, awb: order.shiprocket?.awb, courier: order.shiprocket?.courier, trackingStatus: order.shiprocket?.trackingStatus },
    eligibility: cancellationEligibility(order, 'admin'),
    cancellation: c && { state: c.state, requestedBy: c.requestedBy?.kind, requestReason: c.requestReason, requestedAt: c.requestedAt, reason: c.reason,
      decisionNote: c.decisionNote, providerMessage: c.providerMessage, attempts: c.attempts, completionError: c.completionError, history: (c.history || []).slice(-20) },
  });
});

// @route POST /api/admin/shiprocket/shipments/:orderId/cancel  body: { reason, restock }
// Also "Check again" (after a timeout) and "Finish cancellation" (confirmed but not completed): same call.
export const cancelShipmentAdmin = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.orderId)) throw httpError(400, 'Invalid order');
  await assertRecordAccess(req, 'orders', req.params.orderId);
  const before = await Order.findById(req.params.orderId).select('orderNo status shiprocket.shipmentId shiprocket.awb shiprocket.cancellation').lean();
  const { cancelShipment } = await import('../services/shipmentCancellation.service.js');
  const provider = await import('../services/shiprocket.service.js');
  let result;
  try {
    result = await cancelShipment({ orderId: req.params.orderId, adminId: req.user._id, reason: req.body?.reason, restock: req.body?.restock ?? true, provider });
  } catch (error) {
    await auditCancellation(req, { order: before, action: 'orders.shipment_cancel', before: cancellationSnapshot(before), outcome: 'failed', reason: req.body?.reason, detail: error.message });
    throw error;
  }
  const after = await Order.findById(req.params.orderId).select('orderNo status shiprocket.shipmentId shiprocket.awb shiprocket.cancellation').lean();
  await auditCancellation(req, { order: after, action: 'orders.shipment_cancel', before: cancellationSnapshot(before), after: cancellationSnapshot(after),
    reason: req.body?.reason, detail: `${result.state}: ${result.message}`.slice(0, 500), outcome: ['completed', 'confirmed', 'awaiting_provider'].includes(result.state) ? 'success' : 'failed' });
  return ok(res, { state: result.state, order: { status: after?.status, cancellation: after?.shiprocket?.cancellation?.state } }, result.message);
});

// @route POST /api/admin/shiprocket/shipments/:orderId/cancel-request/reject  body: { note }
export const rejectShipmentCancellationAdmin = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.orderId)) throw httpError(400, 'Invalid order');
  await assertRecordAccess(req, 'orders', req.params.orderId);
  const { rejectCancellationRequest } = await import('../services/shipmentCancellation.service.js');
  const order = await rejectCancellationRequest({ orderId: req.params.orderId, adminId: req.user._id, note: req.body?.note });
  await auditCancellation(req, { order, action: 'orders.shipment_cancel_request_rejected', before: { cancellation: 'requested' }, after: cancellationSnapshot(order), reason: req.body?.note });
  return ok(res, { state: order.shiprocket.cancellation.state }, 'Request declined. The requester has been told.');
});
