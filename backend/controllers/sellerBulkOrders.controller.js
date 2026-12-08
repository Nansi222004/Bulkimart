import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import Order from '../models/Order.js';
import Seller from '../models/Seller.js';
import SellerBulkAction from '../models/SellerBulkAction.js';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { httpError, ok } from '../utils/response.js';
import { CHANNEL, ORDER_STATUS } from '../constants/enums.js';
import { JWT_SECRET, JWT_ALGORITHM } from '../config/jwt.js';
import { updateOrderStatus } from './seller.controller.js';
import { readLabelOrderIds, buildShippingLabels, labelsMessage } from '../services/shippingLabels.service.js';

/**
 * Bulk order processing for Shop All (E-Commerce) orders in the seller panel.
 *
 *   POST /api/sellers/orders/bulk-status      { orderIds, status: 'confirmed' | 'preparing' }
 *   POST /api/sellers/orders/picklist         { orderIds }  → combined pick list + packing slips (read-only)
 *   POST /api/sellers/orders/picklist/print-link { orderIds } → 10-minute printable page (web + app)
 *
 * No new order rules live here. Each order goes through the very same handler as the single "Accept order" /
 * "Start preparing" buttons (seller.controller.js::updateOrderStatus): ownership, single-store, FBB read-only,
 * verified payment, allowed transitions, race-safe save, customer notification and timeline. One order failing
 * never stops the others. Bulk actions never pack, ship or cancel anything, and stock was already taken at
 * checkout, so acceptance needs no stock check. Quick Commerce orders keep their one-by-one ringing flow.
 */

export const BULK_ORDER_LIMIT = 100;
const BULK_STATUSES = { [ORDER_STATUS.CONFIRMED]: 'accept', [ORDER_STATUS.PREPARING]: 'start_preparing' };
const PICKABLE = [ORDER_STATUS.CONFIRMED, ORDER_STATUS.PREPARING];
const PRINT_PURPOSE = 'seller-picklist';

const approvedSeller = async (req) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller || seller.status !== 'approved') throw httpError(403, 'Approved Seller account required');
  return seller;
};

const readOrderIds = (raw) => {
  if (!Array.isArray(raw) || raw.length === 0) throw httpError(400, 'Select at least one order');
  const ids = [...new Set(raw.map((value) => String(value ?? '').trim()).filter(Boolean))];
  if (ids.length > BULK_ORDER_LIMIT) throw httpError(400, `Select at most ${BULK_ORDER_LIMIT} orders at a time`);
  return ids;
};

/** Run the existing single-order status handler for one order and report how it went. */
const runSingleStatusChange = (req, seller, orderId, status) => new Promise((resolve) => {
  const innerReq = { user: req.user, seller, userType: req.userType, tokenRole: req.tokenRole, requestId: req.requestId, headers: {}, params: { id: orderId }, body: { status } };
  let code = 200;
  const res = {
    status(value) { code = value; return res; },
    set() { return res; },
    json(body) { resolve(code < 400 ? { ok: true, body } : { ok: false, message: body?.message || 'Not changed' }); return res; },
  };
  updateOrderStatus(innerReq, res, (error) => resolve({ ok: false, status: error?.status || (code >= 400 ? code : 500), message: error?.message }));
});

// One bulk run per seller at a time on this server; each order's own guarded save keeps repeats safe anyway.
const running = new Set();

// @desc    Accept or start preparing several Shop All orders. Eligible orders change; the rest are listed with reasons.
// @route   POST /api/sellers/orders/bulk-status
// @access  Private (approved seller)
export const bulkUpdateOrderStatus = asyncHandler(async (req, res) => {
  const seller = await approvedSeller(req);
  const status = String(req.body?.status || '');
  if (!BULK_STATUSES[status]) throw httpError(400, 'Bulk actions can accept orders or start preparing them');

  const allPending = req.body?.scope === 'all_pending';
  const afterId = req.body?.afterId || null;
  let ids;
  let hasMore = false;
  let lastId = null;

  if (allPending) {
    if (status !== ORDER_STATUS.CONFIRMED) throw httpError(400, 'Accept all is only available when accepting orders');
    if (afterId && !mongoose.isValidObjectId(afterId)) throw httpError(400, 'Invalid cursor');
    const pendingFilter = {
      'items.sellerId': seller._id,
      type: CHANNEL.ECOM,
      fulfillmentOwner: { $ne: 'bulkimart' },
      $or: [
        { status: ORDER_STATUS.PLACED },
        { status: ORDER_STATUS.CONFIRMED, 'vendorDecision.status': { $ne: 'accepted' } },
      ],
      ...(afterId ? { _id: { $gt: new mongoose.Types.ObjectId(String(afterId)) } } : {}),
    };
    const pending = await Order.find(pendingFilter).sort({ _id: 1 }).limit(BULK_ORDER_LIMIT + 1).select('_id').lean();
    hasMore = pending.length > BULK_ORDER_LIMIT;
    const slice = hasMore ? pending.slice(0, BULK_ORDER_LIMIT) : pending;
    ids = slice.map((o) => String(o._id));
    lastId = ids.length ? ids[ids.length - 1] : null;
    if (!ids.length) {
      return ok(res, { requested: 0, status, succeeded: [], failed: [], hasMore: false, lastId: null }, 'No pending Shop All orders to accept.');
    }
  } else {
    ids = readOrderIds(req.body?.orderIds);
  }

  const key = String(seller._id);
  if (running.has(key)) throw httpError(409, 'A bulk order action is already running for your store. Wait for it to finish.', { code: 'BULK_ORDERS_RUNNING' });
  running.add(key);
  try {
    const valid = ids.filter((id) => mongoose.isValidObjectId(id));
    // Only this seller's orders are looked at (another store's order is "not found", never described).
    const orders = await Order.find({ _id: { $in: valid }, 'items.sellerId': seller._id }).select('orderNo type status vendorDecision').lean();
    const byId = new Map(orders.map((o) => [String(o._id), o]));
    const succeeded = [], failed = [];
    for (const orderId of ids) {
      const order = byId.get(orderId);
      if (!order) { failed.push({ orderId, orderNo: null, reason: 'Order not found in your store' }); continue; }
      if (order.type !== CHANNEL.ECOM) { failed.push({ orderId, orderNo: order.orderNo, reason: 'Bulk actions are for Shop All orders; handle Quick Commerce orders one by one' }); continue; }
      // Already done: report it as skipped rather than "accepted again".
      if (status === ORDER_STATUS.CONFIRMED && order.vendorDecision?.status === 'accepted') { failed.push({ orderId, orderNo: order.orderNo, reason: 'Already accepted' }); continue; }
      if (status === ORDER_STATUS.PREPARING && order.status === ORDER_STATUS.PREPARING) { failed.push({ orderId, orderNo: order.orderNo, reason: 'Already preparing' }); continue; }
      const result = await runSingleStatusChange(req, seller, orderId, status);
      if (result.ok) succeeded.push({ orderId: order._id, orderNo: order.orderNo });
      else {
        if (!result.status || result.status >= 500) console.error('[BULK ORDERS] change failed for', orderId, result.message);
        failed.push({ orderId, orderNo: order.orderNo, reason: result.status && result.status < 500 ? result.message : 'Could not update this order. Try again.' });
      }
    }
    await SellerBulkAction.create({ sellerId: seller._id, actorId: req.user._id, action: BULK_STATUSES[status], requested: ids.length, succeeded, failed })
      .catch((error) => console.error('[BULK ORDERS] activity log write failed:', error.message));
    const verb = status === ORDER_STATUS.CONFIRMED ? 'accepted' : 'moved to preparing';
    return ok(res, { requested: ids.length, status, succeeded, failed, hasMore, lastId },
      `${succeeded.length} of ${ids.length} order${ids.length === 1 ? '' : 's'} ${verb}${failed.length ? `; ${failed.length} not changed` : ''}.`);
  } finally {
    running.delete(key);
  }
});

/**
 * The pick list (products and quantities to collect, summed across orders) and one packing slip per order.
 * Read-only. Only this seller's accepted Shop All orders it fulfils itself (not FBB) are included.
 */
const buildPicklist = async (sellerId, ids) => {
  const valid = ids.filter((id) => mongoose.isValidObjectId(id));
  const orders = await Order.find({ _id: { $in: valid }, 'items.sellerId': sellerId }).select('orderNo type status vendorDecision fulfillmentOwner paymentMethod pricing.totalAmount shippingAddress items createdAt deliveryMethod').lean();
  const byId = new Map(orders.map((o) => [String(o._id), o]));
  const included = [], skipped = [];
  for (const id of ids) {
    const order = byId.get(id);
    if (!order) skipped.push({ orderId: id, orderNo: null, reason: 'Order not found in your store' });
    else if (order.type !== CHANNEL.ECOM) skipped.push({ orderId: id, orderNo: order.orderNo, reason: 'Not a Shop All order' });
    else if (order.fulfillmentOwner === 'bulkimart') skipped.push({ orderId: id, orderNo: order.orderNo, reason: 'Fulfilled by Bulkimart from its warehouse' });
    else if (!PICKABLE.includes(order.status) || order.vendorDecision?.status !== 'accepted') skipped.push({ orderId: id, orderNo: order.orderNo, reason: 'Accept the order first (only accepted or preparing orders are picked)' });
    else if (!order.items.every((item) => String(item.sellerId) === String(sellerId))) skipped.push({ orderId: id, orderNo: order.orderNo, reason: 'Shared with another store; contact support' });
    else included.push(order);
  }
  const lines = new Map();
  for (const order of included) {
    for (const item of order.items) {
      const key = `${item.productId}:${item.variantId || ''}`;
      const line = lines.get(key) || { productId: item.productId, variantId: item.variantId || null, name: item.name, variantName: item.variantName || item.variant?.name || null, sku: item.sku || item.variantSku || null, quantity: 0, orders: [] };
      line.quantity += Number(item.qty) || 0;
      line.orders.push({ orderNo: order.orderNo, qty: Number(item.qty) || 0 });
      lines.set(key, line);
    }
  }
  const slips = included.map((order) => ({
    orderId: order._id,
    orderNo: order.orderNo,
    placedAt: order.createdAt,
    deliveryMethod: order.deliveryMethod || 'easy_ship',
    // The customer pays pricing.totalAmount at the door (COD fee included).
    payment: order.paymentMethod === 'cod' ? { cod: true, collect: order.pricing?.totalAmount ?? null } : { cod: false },
    shipTo: { name: order.shippingAddress?.name, line1: order.shippingAddress?.line1, line2: order.shippingAddress?.line2, landmark: order.shippingAddress?.landmark,
      city: order.shippingAddress?.city, state: order.shippingAddress?.state, pincode: order.shippingAddress?.pincode },
    items: order.items.map((item) => ({ name: item.name, variantName: item.variantName || item.variant?.name || null, sku: item.sku || item.variantSku || null, qty: Number(item.qty) || 0 })),
  }));
  return { lines: [...lines.values()].sort((a, b) => String(a.name).localeCompare(String(b.name))), slips, skipped, totalUnits: [...lines.values()].reduce((sum, l) => sum + l.quantity, 0) };
};

// @route   POST /api/sellers/orders/picklist   { orderIds }
export const getPicklist = asyncHandler(async (req, res) => {
  const seller = await approvedSeller(req);
  const ids = readOrderIds(req.body?.orderIds);
  const picklist = await buildPicklist(seller._id, ids);
  if (picklist.slips.length) {
    await SellerBulkAction.create({ sellerId: seller._id, actorId: req.user._id, action: 'picklist', requested: ids.length,
      succeeded: picklist.slips.map((s) => ({ orderId: s.orderId, orderNo: s.orderNo })), failed: picklist.skipped })
      .catch((error) => console.error('[BULK ORDERS] activity log write failed:', error.message));
  }
  return ok(res, picklist);
});

// @desc    One printable Shiprocket PDF with the shipping labels of several of the seller's own Shop All orders.
//          Read-only: nothing about the orders changes, so it can be printed again at any time.
// @route   POST /api/sellers/orders/labels   { orderIds } → { files: [{ url, orderNos }], included, skipped }
export const getShippingLabels = asyncHandler(async (req, res) => {
  const seller = await approvedSeller(req);
  const ids = readLabelOrderIds(req.body?.orderIds);
  const valid = ids.filter((id) => mongoose.isValidObjectId(id));
  const orders = await Order.find({ _id: { $in: valid }, 'items.sellerId': seller._id }).select('orderNo type status fulfillmentOwner items.sellerId shiprocket.shipmentId shiprocket.awb').lean();
  const byId = new Map(orders.map((o) => [String(o._id), o]));
  const mine = [];
  const skipped = [];
  for (const id of ids) {
    const order = byId.get(id);
    if (!order) skipped.push({ orderId: id, orderNo: null, reason: 'Order not found in your store' });
    else if (order.type !== CHANNEL.ECOM) skipped.push({ orderId: id, orderNo: order.orderNo, reason: 'Not a Shop All order' });
    else if (order.fulfillmentOwner === 'bulkimart') skipped.push({ orderId: id, orderNo: order.orderNo, reason: 'Bulkimart prints labels for FBB orders' });
    else if (!order.items.every((item) => String(item.sellerId) === String(seller._id))) skipped.push({ orderId: id, orderNo: order.orderNo, reason: 'Shared with another store; contact support' });
    else mine.push(order);
  }
  const result = await buildShippingLabels({ orders: mine, skipped });
  if (result.included.length) {
    await SellerBulkAction.create({ sellerId: seller._id, actorId: req.user._id, action: 'labels', requested: ids.length,
      succeeded: result.included.map((o) => ({ orderId: o.orderId, orderNo: o.orderNo })), failed: result.skipped })
      .catch((error) => console.error('[BULK ORDERS] activity log write failed:', error.message));
  }
  return ok(res, result, labelsMessage(result));
});

// @route   POST /api/sellers/orders/picklist/print-link   { orderIds } → { path, expiresInSeconds }
export const createPicklistPrintLink = asyncHandler(async (req, res) => {
  const seller = await approvedSeller(req);
  const ids = readOrderIds(req.body?.orderIds).filter((id) => mongoose.isValidObjectId(id));
  if (!ids.length) throw httpError(400, 'Select at least one order');
  const token = jwt.sign({ purpose: PRINT_PURPOSE, s: String(seller._id), o: ids }, JWT_SECRET, { algorithm: JWT_ALGORITHM, expiresIn: '10m' });
  return ok(res, { path: `/api/picklist-print/${encodeURIComponent(token)}`, expiresInSeconds: 600 });
});

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PRINT_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};
const METHOD = { easy_ship: 'Easy Ship', self_delivery: 'Self Delivery', fbb: 'Fulfilled by Bulkimart' };

export const renderPicklistHtml = ({ lines, slips, totalUnits }) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pick list &amp; packing slips</title><style>
body{font:13px system-ui,sans-serif;margin:24px;color:#0f172a}h1{font-size:18px}h2{font-size:15px;margin:0 0 6px}
table{border-collapse:collapse;width:100%;margin:8px 0 18px}th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left;vertical-align:top}
.slip{border:1.5px dashed #64748b;padding:12px;margin:0 0 16px;page-break-inside:avoid}.cod{font-weight:800}.muted{color:#64748b}
.bar button{font:inherit;padding:8px 14px;margin-bottom:12px}@media print{.bar{display:none}.slips{page-break-before:always}}
</style></head><body>
<div class="bar"><button onclick="window.print()">Print</button></div>
<h1>Pick list — ${slips.length} order${slips.length === 1 ? '' : 's'}, ${totalUnits} unit${totalUnits === 1 ? '' : 's'}</h1>
<table><thead><tr><th>Product</th><th>Variant</th><th>SKU</th><th>Qty</th><th>Orders</th><th>Picked</th></tr></thead><tbody>
${lines.map((l) => `<tr><td>${esc(l.name)}</td><td>${esc(l.variantName || '—')}</td><td>${esc(l.sku || '—')}</td><td><strong>${l.quantity}</strong></td><td>${l.orders.map((o) => `${esc(o.orderNo)} × ${o.qty}`).join('<br>')}</td><td>☐</td></tr>`).join('')}
</tbody></table>
<div class="slips">${slips.map((s) => `<div class="slip"><h2>Packing slip · Order ${esc(s.orderNo)}</h2>
<div class="muted">${esc(METHOD[s.deliveryMethod] || '')} · placed ${esc(new Date(s.placedAt).toLocaleDateString('en-IN'))}</div>
<p><strong>Ship to:</strong> ${esc(s.shipTo.name)}<br>${[s.shipTo.line1, s.shipTo.line2, s.shipTo.landmark].filter(Boolean).map(esc).join(', ')}<br>${esc(s.shipTo.city)}, ${esc(s.shipTo.state)} ${esc(s.shipTo.pincode)}</p>
<table><thead><tr><th>Item</th><th>Variant</th><th>SKU</th><th>Qty</th><th>Packed</th></tr></thead><tbody>
${s.items.map((i) => `<tr><td>${esc(i.name)}</td><td>${esc(i.variantName || '—')}</td><td>${esc(i.sku || '—')}</td><td>${i.qty}</td><td>☐</td></tr>`).join('')}
</tbody></table>
<div class="${s.payment.cod ? 'cod' : 'muted'}">${s.payment.cod ? `Cash on Delivery — collect ₹${Number(s.payment.collect || 0).toFixed(2)}` : 'Prepaid — do not collect cash'}</div>
</div>`).join('')}</div></body></html>`;

// @route   GET /api/picklist-print/:token — public, but only through a valid signed 10-minute link
export const renderPicklistPrintPage = async (req, res) => {
  try {
    let claims;
    try { claims = jwt.verify(String(req.params.token || ''), JWT_SECRET, { algorithms: [JWT_ALGORITHM] }); }
    catch { throw httpError(404, 'This pick list link has expired. Open your orders and print again.'); }
    if (claims?.purpose !== PRINT_PURPOSE || !mongoose.isValidObjectId(claims.s) || !Array.isArray(claims.o) || claims.id) throw httpError(404, 'This pick list link is not valid');
    const seller = await Seller.findById(claims.s).select('status').lean();
    if (!seller || seller.status !== 'approved') throw httpError(404, 'This pick list link is not valid');
    const picklist = await buildPicklist(claims.s, claims.o.slice(0, BULK_ORDER_LIMIT).map(String));
    if (!picklist.slips.length) throw httpError(404, 'None of these orders can be picked now.');
    res.set(PRINT_HEADERS).status(200).send(renderPicklistHtml(picklist));
  } catch (error) {
    const status = error?.status && error.status < 500 ? error.status : 500;
    const message = status === 500 ? 'The pick list could not be loaded. Please try again.' : error.message;
    res.set(PRINT_HEADERS).status(status).send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pick list</title><p style="font:15px system-ui,sans-serif;padding:24px">${esc(message)}</p>`);
  }
};
