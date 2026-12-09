import mongoose from 'mongoose';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, created, httpError } from '../utils/response.js';
import Order from '../models/Order.js';
import Seller from '../models/Seller.js';
import SellerFbbSubscription from '../models/SellerFbbSubscription.js';
import Product from '../models/Product.js';
import Warehouse from '../models/Warehouse.js';
import WarehouseStock from '../models/WarehouseStock.js';
import WarehouseReceipt from '../models/WarehouseReceipt.js';
import WarehouseAdjustment from '../models/WarehouseAdjustment.js';
import StockMovement from '../models/StockMovement.js';
import { alertSellerStockArrived, alertSellerStockPosted } from '../services/fbbAdminAlerts.service.js';
import FbbShipment from '../models/FbbShipment.js';
import { notifySeller, NOTIFICATION_EVENT } from '../services/notification.service.js';
import { listShipmentsAdmin, linkShipmentToReceipt, unlinkShipmentFromReceipt, listPickupsAdmin, getPickupAdmin, ridersForPickup, pickupInvoice, schedulePickup, markPickupCollected, cancelPickup } from '../services/fbbShipment.service.js';
import { listPlansAdmin, createPlan, updatePlan, listSubscriptionsAdmin, getSubscriptionAdmin, grantSubscription, cancelSubscription, subscriptionRevenue } from '../services/fbbSubscription.service.js';
import { fbbEnabled, fbbChargesEnabled, warehouseOperationsEnabled, deliveryMethodsEnabled, fbbAllSellersEnabled } from '../services/deliveryMethod.service.js';
import { fbbServiceabilityStrict } from '../services/fbbServiceability.service.js';
import { fbbReadiness, currentChargeConfig, saveWarehouse, createReceipt, postReceipt, cancelDraftReceipt, requestAdjustment, decideAdjustment, inventoryReconciliation, resyncMirror } from '../services/warehouse.service.js';
import { acceptFbbOrder, bulkAcceptFbbOrders, bulkFbbStep, startFbbPicking, markFbbPacked, confirmFbbCourierHandoff, cancelFbbOrder, listFbbOrders, inspectFbbReturnedOrder } from '../services/fbbFulfillment.service.js';
import { saveChargeConfig, listChargeConfigs, listCharges, reverseCharge, settleFbbObligations, sellersWithFbbObligations, chargeReconciliation, fbbObligationSummary } from '../services/fbbCharges.service.js';
import { originSeller } from '../services/fulfilmentOrigin.service.js';
import { getFulfillmentOptions, selectManualFulfillment, createShiprocketShipment } from './fulfillment.controller.js';
import { buildScopedMongoFilter, getRecordScopeContext, assertRecordAccess } from '../services/recordAccess.service.js';
import { maskPayloadForRequest } from '../services/masking.service.js';
import { readLabelOrderIds, buildShippingLabels, labelsMessage } from '../services/shippingLabels.service.js';
import { getPickupServiceState, setPickupServicePause } from '../services/fbbPickupService.service.js';

/** Admin FBB: warehouse, receiving, stock, FBB order fulfilment, returns and FBB charges. */

const page = (req, max = 100) => ({ page: Math.max(1, Number(req.query.page) || 1), limit: Math.min(max, Math.max(1, Number(req.query.limit) || 30)) });
const oid = (value, label = 'reference') => { if (!mongoose.isValidObjectId(value)) throw httpError(400, `Invalid ${label}`); return value; };

/* ---- overview & warehouses ---------------------------------------------------------------------------------- */
export const getFbbOverview = asyncHandler(async (_req, res) => ok(res, {
  switches: {
    deliveryMethods: deliveryMethodsEnabled(), fbb: fbbEnabled(), warehouseOperations: warehouseOperationsEnabled(), fbbCharges: fbbChargesEnabled(),
    allSellers: fbbAllSellersEnabled(), strictServiceability: fbbServiceabilityStrict()
  },
  readiness: await fbbReadiness(),
  // Receipts can be posted only with FBB charging on and a rate version in force (warehouse.service postReceipt).
  receiptPostingReady: fbbChargesEnabled() && Boolean(await currentChargeConfig()),
  counts: {
    warehouses: await Warehouse.countDocuments({ isActive: true }),
    pilotSellers: await Seller.countDocuments({ 'fbbPilot.enabled': true }),
    fbbProducts: await Product.countDocuments({ deliveryMethod: 'fbb', isDeleted: { $ne: true } }),
    openOrders: await Order.countDocuments({ deliveryMethod: 'fbb', status: { $in: ['placed', 'confirmed', 'preparing'] } }),
    draftReceipts: await WarehouseReceipt.countDocuments({ status: 'draft' }),
    shipmentsOnTheWay: await FbbShipment.countDocuments({ status: 'in_transit' }),
    pendingAdjustments: await WarehouseAdjustment.countDocuments({ status: 'pending' }),
  },
}));
export const listWarehouses = asyncHandler(async (_req, res) => ok(res, await Warehouse.find().sort({ createdAt: 1 }).lean()));
export const createWarehouse = asyncHandler(async (req, res) => created(res, await saveWarehouse({ input: req.body, adminId: req.user._id }), 'Warehouse saved'));
export const updateWarehouse = asyncHandler(async (req, res) => ok(res, await saveWarehouse({ id: oid(req.params.id, 'warehouse'), input: req.body, adminId: req.user._id }), 'Warehouse updated'));

/* ---- pilot sellers --------------------------------------------------------------------------------------------- */
const pilotView = (s) => ({
  _id: s._id, businessName: s.businessName, storeName: s.storeDetails?.name, status: s.status, fbbPilot: s.fbbPilot || { enabled: false },
  defaultDeliveryMethod: s.defaultDeliveryMethod || null, fbbRegistration: s.fbbRegistration || null,
  applicationStatus: s.fbbRegistration?.applicationStatus || (s.fbbPilot?.enabled || fbbAllSellersEnabled() ? 'approved' : (s.defaultDeliveryMethod === 'fbb' ? 'pending' : 'not_applied')),
  subscription: s.subscription || { state: 'none', status: 'none' },
});
const PILOT_FIELDS = 'businessName storeDetails.name status fbbPilot defaultDeliveryMethod fbbRegistration';
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Sellers in the FBB pilot, or (with ?q=) sellers matching a name, to add one. */
export const listFbbPilotSellers = asyncHandler(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  const match = q ? new RegExp(escapeRegex(q), 'i') : null;
  const filter = match ? { $or: [{ businessName: match }, { 'storeDetails.name': match }] }
    : fbbAllSellersEnabled() ? { status: 'approved' } : { 'fbbPilot.enabled': true };
  const rows = await Seller.find(filter).select(PILOT_FIELDS).sort({ businessName: 1 }).limit(match ? 20 : 200).lean();
  // Sellers who chose FBB as their default at registration and still wait for FBB approval (the same pilot switch).
  // A rejected application is decided: it leaves this list (the seller can be found and approved via search).
  const requested = match ? [] : await Seller.find({ defaultDeliveryMethod: 'fbb', 'fbbPilot.enabled': { $ne: true }, 'fbbRegistration.applicationStatus': { $ne: 'rejected' }, status: { $in: ['pending', 'approved'] } })
    .select(PILOT_FIELDS).sort({ 'fbbRegistration.requestedAt': 1 }).limit(200).lean();
  const all = [...rows, ...requested];
  const ids = all.map((seller) => seller._id);
  const now = new Date();
  const subscriptions = ids.length ? await SellerFbbSubscription.aggregate([
    { $match: { sellerId: { $in: ids } } },
    { $addFields: { uiState: { $cond: [{ $ne: ['$status', 'paid'] }, '$status', { $cond: [{ $gt: ['$startsAt', now] }, 'scheduled', { $cond: [{ $gt: ['$expiresAt', now] }, 'active', 'expired'] }] }] } } },
    { $addFields: { uiRank: { $switch: { branches: [
      { case: { $eq: ['$uiState', 'active'] }, then: 0 }, { case: { $eq: ['$uiState', 'scheduled'] }, then: 1 },
      { case: { $in: ['$uiState', ['pending_payment', 'payment_failed']] }, then: 2 }, { case: { $eq: ['$uiState', 'expired'] }, then: 3 },
    ], default: 4 } } } },
    { $sort: { uiRank: 1, createdAt: -1 } },
    { $group: { _id: '$sellerId', state: { $first: '$uiState' }, planName: { $first: '$planSnapshot.name' }, startsAt: { $first: '$startsAt' }, expiresAt: { $first: '$expiresAt' }, status: { $first: '$status' } } },
  ]) : [];
  const bySeller = new Map(subscriptions.map((row) => [String(row._id), { state: row.state, planName: row.planName || null, startsAt: row.startsAt || null, expiresAt: row.expiresAt || null, status: row.status }]));
  const withSubscription = (seller) => pilotView({ ...seller, subscription: bySeller.get(String(seller._id)) || { state: 'none', status: 'none' } });
  return ok(res, { allSellers: fbbAllSellersEnabled(), rows: rows.map(withSubscription), requested: requested.map(withSubscription) });
});
/**
 * Add a seller to, or remove one from, the FBB pilot. A reason is required and kept with who and when.
 * Removing stops new FBB activity for that seller (listing, conversion, new receipts, new customer orders);
 * orders already placed, their charges, returns and the seller's obligations carry on unchanged.
 */
/* ---- Bulkimart Pickup: temporary pause (admin operational control) ------------------------------------------- */
// @route GET /api/admin/fbb/pickup-service
export const getPickupService = asyncHandler(async (_req, res) => ok(res, await getPickupServiceState()));
// @route PUT /api/admin/fbb/pickup-service { paused: boolean, reason } — pausing stops new seller pickup requests and
// subscription purchases only; existing pickups, receiving, stock, orders and returns carry on.
export const setPickupService = asyncHandler(async (req, res) => {
  const state = await setPickupServicePause({ paused: req.body?.paused, reason: req.body?.reason, adminId: req.user._id });
  return ok(res, state, state.paused ? 'Bulkimart Pickup is paused for new requests' : 'Bulkimart Pickup is running');
});

export const setFbbPilotSeller = asyncHandler(async (req, res) => {
  const sellerId = oid(req.params.sellerId, 'seller');
  const { enabled } = req.body || {};
  if (typeof enabled !== 'boolean') throw httpError(400, 'Say whether FBB is enabled (true or false) for this seller');
  const note = String(req.body.note ?? '').trim();
  if (note.length < 5 || note.length > 300) throw httpError(400, 'Give a reason (5–300 characters)');
  const seller = await Seller.findById(sellerId).select('status fbbPilot defaultDeliveryMethod').lean();
  if (!seller) throw httpError(404, 'Seller not found');
  if (enabled && seller.status !== 'approved') throw httpError(409, 'Only an approved seller can join the FBB pilot');
  const now = new Date();
  const updated = await Seller.findByIdAndUpdate(sellerId, {
    $set: {
      'fbbPilot.enabled': enabled, 'fbbPilot.note': note, 'fbbPilot.changedAt': now, 'fbbPilot.changedBy': req.user._id,
      ...(enabled ? { 'fbbPilot.enabledAt': now, 'fbbPilot.enabledBy': req.user._id } : {}),
      ...(seller.defaultDeliveryMethod === 'fbb' ? {
        'fbbRegistration.applicationStatus': enabled ? 'approved' : 'rejected',
        'fbbRegistration.reviewedAt': now, 'fbbRegistration.reviewedBy': req.user._id, 'fbbRegistration.reviewNote': note,
      } : {}),
    }
  }, { returnDocument: 'after', runValidators: true }).select(PILOT_FIELDS).lean();
  // Tell the seller (best effort: the decision is already saved).
  const wasEnabled = seller.fbbPilot?.enabled === true;
  const sellerMessage = enabled
    ? 'Your Fulfilled by Bulkimart application is approved. Buy an FBB subscription in the app to add FBB products and request stock pickup.'
    : wasEnabled
      ? `Fulfilled by Bulkimart has been turned off for your store. Orders already placed are still fulfilled. Reason: ${note}`
      : `Your Fulfilled by Bulkimart application was not approved. Reason: ${note}`;
  try {
    await notifySeller(sellerId, { event: NOTIFICATION_EVENT.SYSTEM, title: enabled ? 'FBB approved' : wasEnabled ? 'FBB turned off' : 'FBB application not approved',
      message: sellerMessage, route: '/seller/fbb' });
  } catch (e) { console.error('[NOTIFICATION] FBB decision to seller:', e.message); }
  return ok(res, pilotView(updated), enabled ? 'FBB application approved; the seller has been notified'
    : wasEnabled ? 'FBB approval revoked; existing FBB orders continue' : 'FBB application rejected; the seller has been notified');
});

/* ---- stock, receiving, adjustments ---------------------------------------------------------------------------- */
export const listFbbProductsForReceiving = asyncHandler(async (req, res) => {
  const filter = { deliveryMethod: 'fbb', isDeleted: { $ne: true }, ...(req.query.sellerId ? { sellerId: oid(req.query.sellerId, 'seller') } : {}) };
  const products = await Product.find(filter).select('name sellerId sellerName images status isActive isDraft createdAt variants._id variants.name variants.stock fbb.convertedAt fbb.fromMethod')
    .populate('sellerId', 'businessName').sort({ name: 1 }).limit(500).lean();
  // Warehouse totals per product (all warehouses), so the Products list shows what has arrived.
  const totals = new Map((await WarehouseStock.aggregate([
    { $match: { productId: { $in: products.map((p) => p._id) } } },
    { $group: { _id: '$productId', sellable: { $sum: '$sellable' }, reserved: { $sum: '$reserved' }, quarantine: { $sum: { $ifNull: ['$quarantine', 0] } }, damaged: { $sum: '$damaged' } } },
  ])).map((t) => [String(t._id), t]));
  // Units sellers say are on the way (shipment notices not yet counted).
  const onTheWay = new Map((await FbbShipment.aggregate([
    { $match: { status: 'in_transit', 'lines.productId': { $in: products.map((p) => p._id) } } },
    { $unwind: '$lines' }, { $group: { _id: '$lines.productId', qty: { $sum: '$lines.qty' } } },
  ])).map((t) => [String(t._id), t.qty]));
  return ok(res, products.map((p) => {
    const t = totals.get(String(p._id));
    return { ...p, onTheWay: onTheWay.get(String(p._id)) || 0, warehouse: t ? { sellable: t.sellable, reserved: t.reserved, quarantine: t.quarantine, damaged: t.damaged } : null };
  }));
});
export const listWarehouseStock = asyncHandler(async (req, res) => {
  const filter = { ...(req.query.sellerId ? { sellerId: oid(req.query.sellerId, 'seller') } : {}), ...(req.query.warehouseId ? { warehouseId: oid(req.query.warehouseId, 'warehouse') } : {}) };
  const { page: p, limit } = page(req);
  const [rows, total] = await Promise.all([
    WarehouseStock.find(filter).sort({ updatedAt: -1 }).skip((p - 1) * limit).limit(limit).populate('productId', 'name variants._id variants.name').populate('sellerId', 'businessName').populate('warehouseId', 'code name').lean(),
    WarehouseStock.countDocuments(filter),
  ]);
  return ok(res, { rows: rows.map((r) => ({ ...r, variantName: r.productId?.variants?.find((v) => String(v._id) === String(r.variantId))?.name })), total, page: p, limit });
});
export const listWarehouseMovements = asyncHandler(async (req, res) => {
  const filter = { location: 'warehouse', ...(req.query.productId ? { productId: oid(req.query.productId, 'product') } : {}), ...(req.query.sellerId ? { sellerId: oid(req.query.sellerId, 'seller') } : {}) };
  const { page: p, limit } = page(req, 200);
  const [rows, total] = await Promise.all([StockMovement.find(filter).sort({ createdAt: -1 }).skip((p - 1) * limit).limit(limit).populate('productId', 'name').lean(), StockMovement.countDocuments(filter)]);
  return ok(res, { rows, total, page: p, limit });
});
export const listReceipts = asyncHandler(async (req, res) => {
  const baseFilter = { ...(req.query.status ? { status: req.query.status } : {}), ...(req.query.sellerId ? { sellerId: oid(req.query.sellerId, 'seller') } : {}) };
  const { filter } = await buildScopedMongoFilter(req, 'inventory_fbb', baseFilter);
  const { page: p, limit } = page(req);
  const [rows, total] = await Promise.all([
    WarehouseReceipt.find(filter).sort({ createdAt: -1 }).skip((p - 1) * limit).limit(limit).populate('sellerId', 'businessName').populate('warehouseId', 'code name').lean(),
    WarehouseReceipt.countDocuments(filter),
  ]);
  return ok(res, await maskPayloadForRequest(req, 'sellers', { rows, total, page: p, limit }));
});
export const createReceiptAdmin = asyncHandler(async (req, res) => {
  const result = await createReceipt({ ...req.body, idempotencyKey: req.get('Idempotency-Key') || req.body?.idempotencyKey, adminId: req.user._id });
  let linked = null;
  if (!result.alreadyRecorded) {
    // Link the pickup this delivery belongs to: the one it was started from, or else the matching pickup on the way
    // (same seller, warehouse and products). Posting the receipt then marks that pickup received.
    linked = await linkShipmentToReceipt({ shipmentId: req.body?.shipmentId, receipt: result.receipt })
      .catch((error) => { console.error('[FBB] shipment link failed:', error.message); return null; });
    void alertSellerStockArrived(result.receipt);
  }
  return ok(res, result.receipt, result.alreadyRecorded ? 'Receipt already recorded'
    : `Receipt counted (draft)${linked?.shipmentNo ? ` for pickup ${linked.shipmentNo}` : ''}. Verify and post it to add the stock.`);
});
export const listShipments = asyncHandler(async (req, res) => {
  const status = ['in_transit', 'received', 'cancelled'].includes(req.query.status) ? req.query.status : undefined;
  const { filter: scope } = await buildScopedMongoFilter(req, 'inventory_fbb', {});
  return ok(res, await listShipmentsAdmin({ status, scope }));
});

/* ---- Bulkimart pickups (warehouse permission) ----------------------------------------------------------------- */
// Lists follow the same record scope as opening one pickup (getPickup): "assigned" staff see only their pickups.
export const listPickups = asyncHandler(async (req, res) => {
  const { filter: scope } = await buildScopedMongoFilter(req, 'inventory_fbb', {});
  return ok(res, await listPickupsAdmin({ status: req.query.status, q: req.query.q, ...page(req), scope }));
});
export const getPickup = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'inventory_fbb', req.params.id);
  return ok(res, await maskPayloadForRequest(req, 'orders', await getPickupAdmin(req.params.id)));
});
export const listPickupRiders = asyncHandler(async (_req, res) => ok(res, await ridersForPickup()));
export const getPickupInvoice = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'inventory_fbb', req.params.id);
  const { buffer, document, shipmentNo } = await pickupInvoice({ shipmentId: req.params.id });
  res.set({
    'Content-Type': document.format === 'pdf' ? 'application/pdf' : `image/${document.format === 'jpg' ? 'jpeg' : 'png'}`, 'Content-Disposition': `inline; filename="${shipmentNo}-invoice.${document.format}"`,
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'
  });
  return res.send(buffer);
});
export const schedulePickupAdmin = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'inventory_fbb', req.params.id);
  return ok(res, await schedulePickup({ shipmentId: req.params.id, input: req.body, adminId: req.user._id }), 'Pickup scheduled. The seller has been told.');
});
export const collectPickupAdmin = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'inventory_fbb', req.params.id);
  return ok(res, await markPickupCollected({ shipmentId: req.params.id, adminId: req.user._id, note: req.body?.note }), 'Marked collected: the stock is on its way to the warehouse');
});
export const cancelPickupAdmin = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'inventory_fbb', req.params.id);
  const result = await cancelPickup({ shipmentId: req.params.id, actorType: 'admin', actorId: req.user._id, reason: req.body?.reason });
  return ok(res, result.shipment, result.allowanceRestored ? 'Pickup cancelled; the pickup was added back to the seller’s package' : 'Pickup cancelled');
});

/* ---- pickup packages & subscriptions (finance permission) ----------------------------------------------------- */
export const listPickupPlans = asyncHandler(async (_req, res) => ok(res, await listPlansAdmin()));
export const createPickupPlan = asyncHandler(async (req, res) => created(res, await createPlan({ input: req.body, adminId: req.user._id }), 'Package created'));
export const updatePickupPlan = asyncHandler(async (req, res) => ok(res, await updatePlan({ planId: req.params.id, input: req.body, adminId: req.user._id }), 'Package updated. Sellers who already bought it keep what they bought.'));
export const listSubscriptions = asyncHandler(async (req, res) => ok(res, await listSubscriptionsAdmin({ state: req.query.state, q: req.query.q, sellerId: req.query.sellerId, ...page(req) })));
export const getSubscription = asyncHandler(async (req, res) => ok(res, await getSubscriptionAdmin(req.params.id)));
export const grantSubscriptionAdmin = asyncHandler(async (req, res) => {
  const result = await grantSubscription({ sellerId: req.body?.sellerId, planId: req.body?.planId, note: req.body?.note, adminId: req.user._id, idempotencyKey: req.get('Idempotency-Key') || req.body?.idempotencyKey });
  return ok(res, result.subscription, result.alreadyRecorded ? 'Already granted' : 'Package granted (no payment taken)');
});
export const cancelSubscriptionAdmin = asyncHandler(async (req, res) => ok(res, await cancelSubscription({ subscriptionId: req.params.id, adminId: req.user._id, reason: req.body?.reason }), 'Subscription cancelled. No refund was made automatically.'));
export const getSubscriptionRevenue = asyncHandler(async (req, res) => ok(res, await subscriptionRevenue({ from: req.query.from, to: req.query.to })));
export const postReceiptAdmin = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'inventory_fbb', req.params.id);
  const result = await postReceipt({ receiptId: req.params.id, adminId: req.user._id });
  if (!result.alreadyPosted) void alertSellerStockPosted(result.receipt);
  return ok(res, result.receipt, result.alreadyPosted ? 'Receipt already posted' : 'Receipt posted: accepted units are now on sale');
});
export const cancelReceiptAdmin = asyncHandler(async (req, res) => {
  const receiptId = oid(req.params.id, 'receipt');
  await assertRecordAccess(req, 'inventory_fbb', receiptId);
  const cancelled = await cancelDraftReceipt({ receiptId });
  // Not counted after all: a linked seller shipment is "on the way" again.
  await unlinkShipmentFromReceipt(receiptId).catch((error) => console.error('[FBB] shipment unlink failed:', error.message));
  return ok(res, cancelled, 'Draft receipt cancelled');
});
export const listAdjustments = asyncHandler(async (req, res) => ok(res, await WarehouseAdjustment.find(req.query.status ? { status: req.query.status } : {}).sort({ createdAt: -1 }).limit(200).populate('productId', 'name').populate('sellerId', 'businessName').lean()));
export const requestAdjustmentAdmin = asyncHandler(async (req, res) => created(res, await requestAdjustment({ ...req.body, adminId: req.user._id }), 'Adjustment requested; a different admin must approve it'));
export const decideAdjustmentAdmin = asyncHandler(async (req, res) => ok(res, await decideAdjustment({ adjustmentId: oid(req.params.id, 'adjustment'), adminId: req.user._id, approve: req.body?.approve === true, note: req.body?.note }), req.body?.approve === true ? 'Adjustment approved and applied' : 'Adjustment rejected'));
export const getInventoryReconciliation = asyncHandler(async (_req, res) => ok(res, await inventoryReconciliation()));
export const resyncMirrorAdmin = asyncHandler(async (req, res) => ok(res, await resyncMirror(oid(req.params.productId, 'product')), 'Listing stock re-derived from the warehouse'));

/* ---- FBB orders ------------------------------------------------------------------------------------------------ */
export const listFbbOrdersAdmin = asyncHandler(async (req, res) => {
  const ctx = await getRecordScopeContext(req, 'orders');
  const data = await listFbbOrders({
    stage: req.query.stage,
    sellerId: req.query.sellerId ? oid(req.query.sellerId, 'seller') : null,
    allowedOrderIds: ctx.scope === 'all' ? null : ctx.allowedIds,
    ...page(req),
  });
  return ok(res, { ...data, rows: await maskPayloadForRequest(req, 'orders', data.rows || []) });
});
export const bulkAcceptFbbOrdersAdmin = asyncHandler(async (req, res) => {
  const ctx = await getRecordScopeContext(req, 'orders');
  let scopedIds = req.body?.orderIds;
  let allAwaiting = req.body?.allAwaiting === true;
  if (ctx.scope !== 'all') {
    const allowedSet = new Set((ctx.allowedIds || []).map(String));
    if (allAwaiting && !Array.isArray(scopedIds)) {
      scopedIds = ctx.allowedIds;
      allAwaiting = false;
    } else if (Array.isArray(scopedIds)) {
      scopedIds = scopedIds.filter((id) => allowedSet.has(String(id)));
    }
  }
  const result = await bulkAcceptFbbOrders({
    orderIds: scopedIds,
    allAwaiting,
    afterId: req.body?.afterId || null,
    sellerId: req.body?.sellerId ? oid(req.body.sellerId, 'seller') : null,
    adminId: req.user._id,
  });
  const count = result.requested;
  const message = count === 0
    ? 'No awaiting FBB orders to accept.'
    : `${result.succeeded.length} of ${count} FBB order${count === 1 ? '' : 's'} accepted${result.failed.length ? `; ${result.failed.length} not changed` : ''}.`;
  return ok(res, result, message);
});
// Only the orders this staff member may work on (record scope); the rest are listed as not visible.
const scopedOrderIds = async (req, ids) => {
  const ctx = await getRecordScopeContext(req, 'orders');
  if (ctx.scope === 'all') return { allowed: ids, hidden: [] };
  const allowedSet = new Set((ctx.allowedIds || []).map(String));
  return { allowed: ids.filter((id) => allowedSet.has(String(id))), hidden: ids.filter((id) => !allowedSet.has(String(id))) };
};

// POST /api/admin/fbb/orders/bulk-step  { action: pick | pack | handoff, orderIds }
export const bulkStepFbbOrdersAdmin = asyncHandler(async (req, res) => {
  const ids = readLabelOrderIds(req.body?.orderIds);
  const { allowed, hidden } = await scopedOrderIds(req, ids);
  const result = allowed.length
    ? await bulkFbbStep({ action: String(req.body?.action || ''), orderIds: allowed, adminId: req.user._id })
    : { action: req.body?.action, requested: 0, succeeded: [], failed: [] };
  result.failed.push(...hidden.map((orderId) => ({ orderId, orderNo: null, reason: 'Not assigned to you' })));
  result.requested += hidden.length;
  const n = result.requested;
  return ok(res, result, `${result.succeeded.length} of ${n} FBB order${n === 1 ? '' : 's'} updated${result.failed.length ? `; ${result.failed.length} not changed` : ''}.`);
});

// POST /api/admin/fbb/orders/labels  { orderIds } → one Shiprocket PDF (per 50) with every booked label. Read-only.
export const fbbShippingLabelsAdmin = asyncHandler(async (req, res) => {
  const ids = readLabelOrderIds(req.body?.orderIds);
  const { allowed, hidden } = await scopedOrderIds(req, ids);
  const valid = allowed.filter((id) => mongoose.isValidObjectId(id));
  const found = await Order.find({ _id: { $in: valid }, deliveryMethod: 'fbb', fulfillmentOwner: 'bulkimart' }).select('orderNo status shiprocket.shipmentId shiprocket.awb').lean();
  const byId = new Map(found.map((o) => [String(o._id), o]));
  const skipped = [
    ...hidden.map((orderId) => ({ orderId, orderNo: null, reason: 'Not assigned to you' })),
    ...allowed.filter((id) => !byId.has(String(id))).map((orderId) => ({ orderId, orderNo: null, reason: 'Not a Fulfilled by Bulkimart order' })),
  ];
  const result = await buildShippingLabels({ orders: allowed.map((id) => byId.get(String(id))).filter(Boolean), skipped });
  return ok(res, result, labelsMessage(result));
});

export const acceptFbbOrderAdmin =asyncHandler(async (req, res) => { await assertRecordAccess(req, 'orders', req.params.id); return ok(res, await acceptFbbOrder({ orderId: req.params.id, adminId: req.user._id }), 'Order accepted'); });
export const pickFbbOrderAdmin = asyncHandler(async (req, res) => { await assertRecordAccess(req, 'orders', req.params.id); return ok(res, await startFbbPicking({ orderId: req.params.id, adminId: req.user._id }), 'Picking started'); });
export const packFbbOrderAdmin = asyncHandler(async (req, res) => { await assertRecordAccess(req, 'orders', req.params.id); return ok(res, await markFbbPacked({ orderId: req.params.id, adminId: req.user._id }), 'Packed and ready for a delivery partner'); });
export const handoffFbbOrderAdmin = asyncHandler(async (req, res) => { await assertRecordAccess(req, 'orders', req.params.id); return ok(res, await confirmFbbCourierHandoff({ orderId: req.params.id, adminId: req.user._id }), 'Hand-off recorded'); });
export const cancelFbbOrderAdmin = asyncHandler(async (req, res) => { await assertRecordAccess(req, 'orders', req.params.id); return ok(res, await cancelFbbOrder({ orderId: req.params.id, adminId: req.user._id, reason: req.body?.reason }), 'Order cancelled'); });
export const inspectFbbOrderAdmin = asyncHandler(async (req, res) => { await assertRecordAccess(req, 'orders', req.params.id); return ok(res, await inspectFbbReturnedOrder({ orderId: req.params.id, adminId: req.user._id, lines: req.body?.lines, note: req.body?.note }), 'Inspection recorded'); });

/**
 * Provider choice for an FBB order runs the very same handlers a seller uses (rider offer or Shiprocket
 * booking, with their locks and checks), as the admin and with the warehouse as the pickup origin.
 */
const asFbbAdmin = (handler) => asyncHandler(async (req, res, next) => {
  await assertRecordAccess(req, 'orders', oid(req.params.id, 'order'));
  const order = await Order.findById(oid(req.params.id, 'order')).select('items deliveryMethod fulfillmentOwner origin');
  if (!order) throw httpError(404, 'Order not found');
  if (order.deliveryMethod !== 'fbb') throw httpError(409, 'Only Fulfilled by Bulkimart orders are handled here');
  const seller = await Seller.findById(order.items[0]?.sellerId);
  if (!seller) throw httpError(409, 'The seller of this order was not found');
  req.seller = await originSeller(order, seller);
  req.fbbAdmin = true;
  req.fulfillmentActor = 'admin';
  return handler(req, res, next);
});
export const fbbFulfillmentOptions = asFbbAdmin(getFulfillmentOptions);
export const fbbSelectRider = asFbbAdmin(selectManualFulfillment);
export const fbbBookShiprocket = asFbbAdmin(createShiprocketShipment);

/* ---- FBB charges & billing (finance) ---------------------------------------------------------------------------- */
export const getChargeConfigs = asyncHandler(async (_req, res) => ok(res, await listChargeConfigs()));
export const createChargeConfig = asyncHandler(async (req, res) => created(res, await saveChargeConfig({ input: req.body, adminId: req.user._id }), 'New FBB rates saved'));
export const listChargesAdmin = asyncHandler(async (req, res) => ok(res, await listCharges({ sellerId: req.query.sellerId && oid(req.query.sellerId, 'seller'), status: req.query.status, type: req.query.type, ...page(req) })));
export const reverseChargeAdmin = asyncHandler(async (req, res) => ok(res, await reverseCharge({ chargeId: req.params.id, adminId: req.user._id, reason: req.body?.reason }), 'Charge reversed'));
export const listFbbBilling = asyncHandler(async (_req, res) => {
  const sellers = await sellersWithFbbObligations();
  const names = new Map((await Seller.find({ _id: { $in: sellers.map((s) => s.sellerId) } }).select('businessName').lean()).map((s) => [String(s._id), s.businessName]));
  return ok(res, sellers.map((s) => ({ ...s, sellerName: names.get(String(s.sellerId)) })));
});
export const getSellerFbbBilling = asyncHandler(async (req, res) => ok(res, await fbbObligationSummary(oid(req.params.sellerId, 'seller'))));
export const settleSellerFbbAdmin = asyncHandler(async (req, res) => ok(res, await settleFbbObligations({ sellerId: oid(req.params.sellerId, 'seller'), actorId: req.user._id }), 'Deducted from eligible earnings where available'));
export const getChargeReconciliation = asyncHandler(async (_req, res) => ok(res, await chargeReconciliation()));
