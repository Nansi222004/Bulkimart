import { api } from './apiClient';
import { UPLOAD_TIMEOUT_MS } from '../config/env';
import { formatDate } from '../utils/dateFormat';

// Fulfilled by Bulkimart. Contracts: backend/routes/seller.routes.js (/api/sellers/fbb…) and
// backend/routes/product.routes.js (/api/products/seller/fbb-charges, /api/products/:id/fbb-conversion).

const isObjectId = (id) => /^[a-f\d]{24}$/i.test(String(id));

// Warehouse stock and receipts (read only), charges, what is owed, current rates; `active` decides whether the menu shows it.
export const getSellerFbb = () => api.get('/api/sellers/fbb').then((body) => body?.data || null);

// Rates in force (+ any scheduled change) and whether FBB is ready, shown before choosing FBB.
export const getFbbChargePreview = () => api.get('/api/products/seller/fbb-charges').then((body) => body?.data || null);

// One-way conversion of an existing listing; the server refuses a stale charge version or open seller-fulfilled orders.
export const convertToFbb = async (productId, acceptedChargeVersion) => {
  if (!isObjectId(productId)) throw new Error('Invalid product reference');
  const body = await api.post(`/api/products/${encodeURIComponent(productId)}/fbb-conversion`, { confirm: true, acceptedChargeVersion });
  return body?.data;
};

// Pay (part of) what is owed in advance; returns { status, checkout } for Razorpay.
export const startFbbPayment = (amount) => api.post('/api/sellers/fbb/payments', { amount }).then((body) => body?.data);

const BASIS = { per_unit: 'per unit', per_order: 'per order' };
const rupee = (n) => `₹${Number(n || 0).toFixed(2)}`;

/** The FBB rates as readable lines, for alerts and cards. */
export const describeFbbRates = (preview) => {
  const r = preview?.current;
  if (!r) return 'No FBB charges are set at the moment.';
  return [
    `Storage: ${rupee(r.storage.amount)} ${BASIS[r.storage.basis]} (once, when the warehouse accepts each unit)`,
    `Packaging: ${rupee(r.packaging.amount)} ${BASIS[r.packaging.basis]} (when the order is packed)`,
    `Fulfilment: ${rupee(r.fulfillment.amount)} ${BASIS[r.fulfillment.basis]} (when the order leaves the warehouse)`,
    preview.upcoming ? `New rates (version ${preview.upcoming.version}) apply from ${formatDate(preview.upcoming.effectiveFrom)}.` : null,
    'Charges are taken from your earnings before payout.',
    preview.taxNote,
  ].filter(Boolean).join('\n');
};

// ---- Bulkimart Pickup (packages + stock pickups). Seller self-dispatch ("I've sent stock") is retired for new stock.

// Packages on sale, the active / upcoming / pending subscription and history.
export const getFbbSubscriptions = () => api.get('/api/sellers/fbb/subscriptions').then((body) => body?.data || null);

// Starts (or resumes) a package payment; returns { status, checkout } for Razorpay. Activation happens only after the
// server verifies the payment. Reuse the same idempotencyKey when retrying one tap.
export const startFbbSubscriptionCheckout = (planId, idempotencyKey) => {
  if (!isObjectId(planId)) return Promise.reject(new Error('Invalid package reference'));
  return api.post('/api/sellers/fbb/subscriptions/checkout', { planId, idempotencyKey }).then((body) => body?.data);
};

export const PICKUP_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
const whole = (v) => /^\d+$/.test(String(v ?? '')) && Number(v) > 0;
const positive = (v) => String(v ?? '').trim() !== '' && Number(v) > 0;

/** The first thing missing from the pickup form, in screen order, or null when it can be sent. */
export const pickupFormIssue = (form, { maxWeightKg } = {}) => {
  const dims = [form.lengthCm, form.widthCm, form.heightCm].map((d) => String(d ?? '').trim());
  if (!form.warehouseId) return 'Choose the warehouse.';
  if (!form.lines?.length || form.lines.some((l) => !l.productId)) return 'Choose the product.';
  if (form.lines.some((l) => !l.variantId)) return 'Choose the variant.';
  if (form.lines.some((l) => !whole(l.qty))) return 'Enter the quantity (1 or more).';
  if (!whole(form.boxes)) return 'Enter the number of boxes.';
  if (!positive(form.totalWeightKg)) return 'Enter the approximate total weight.';
  if (maxWeightKg && Number(form.totalWeightKg) > maxWeightKg) return `Your package allows up to ${maxWeightKg} kg per pickup.`;
  if (dims.some(Boolean) && !dims.every((d) => Number(d) > 0)) return 'Enter all three box sizes, or none.';
  if (!form.preferredPickupDate) return 'Choose a pickup date.';
  if (!form.preferredSlot) return 'Choose a time slot.';
  if (!String(form.invoiceNo || '').trim()) return 'Enter the invoice or challan number.';
  if (!form.invoice) return 'Attach the invoice or challan.';
  if (!PICKUP_FILE_TYPES.includes(form.invoice.type)) return 'Attach the invoice as a PDF, JPG or PNG.';
  return null;
};

/** The multipart body for POST /api/sellers/fbb/pickups: a JSON `payload` field and the `invoice` file. */
export const buildPickupFormData = (form) => {
  const dims = [form.lengthCm, form.widthCm, form.heightCm].map((d) => String(d ?? '').trim());
  const payload = {
    idempotencyKey: form.key, warehouseId: form.warehouseId,
    lines: form.lines.map((l) => ({ productId: l.productId, variantId: l.variantId, qty: Number(l.qty) })),
    boxes: Number(form.boxes), totalWeightKg: Number(form.totalWeightKg),
    ...(dims.every(Boolean) ? { lengthCm: Number(dims[0]), widthCm: Number(dims[1]), heightCm: Number(dims[2]) } : {}),
    preferredPickupDate: form.preferredPickupDate, preferredSlot: form.preferredSlot, invoiceNo: String(form.invoiceNo).trim(), note: form.note || '',
  };
  const fd = new FormData();
  fd.append('payload', JSON.stringify(payload));
  fd.append('invoice', { uri: form.invoice.uri, name: form.invoice.name, type: form.invoice.type });
  return fd;
};

// Request a stock pickup. Uses one pickup from the active package; the server checks everything again.
export const requestFbbPickup = (form) => api.post('/api/sellers/fbb/pickups', buildPickupFormData(form), {
  timeout: UPLOAD_TIMEOUT_MS, headers: { 'Content-Type': 'multipart/form-data' }, transformRequest: (data) => data,
});

// Cancel a pickup before it is collected; the pickup is added back to the package.
export const cancelFbbPickup = (shipmentId, reason = '') => {
  if (!isObjectId(shipmentId)) return Promise.reject(new Error('Invalid pickup reference'));
  return api.post(`/api/sellers/fbb/pickups/${encodeURIComponent(shipmentId)}/cancel`, { reason }).then((body) => body);
};

// Withdraw an old self-sent shipment notice (only before the warehouse counts it). Kept for shipments sent earlier.
export const cancelFbbShipment = (shipmentId) => {
  if (!isObjectId(shipmentId)) return Promise.reject(new Error('Invalid shipment reference'));
  return api.post(`/api/sellers/fbb/shipments/${encodeURIComponent(shipmentId)}/cancel`, {}).then((body) => body?.data);
};
