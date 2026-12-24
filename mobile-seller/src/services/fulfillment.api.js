import { api } from './apiClient';

// Contracts: backend/routes/seller.routes.js + frontend OrdersTab.jsx, PickupSyncCard.jsx, OrderInvoices.jsx.

const isObjectId = (id) => /^[a-f\d]{24}$/i.test(String(id));
const requireId = (id) => { if (!isObjectId(id)) throw new Error('Invalid order reference'); return encodeURIComponent(id); };

// GET /api/sellers/orders/:id/fulfillment-options →
// data { manual{available,reason,notice,onlineRiderCount,assignmentMode:'automatic',newRound}, selfDelivery{available,reason},
//        shiprocket{available,reason,quote{courierCharge},packageWeightKg,pickupLinked,verifiedPickup}, pickup }
export async function getFulfillmentOptions(orderId) {
  const body = await api.get(`/api/sellers/orders/${requireId(orderId)}/fulfillment-options`);
  if (!body?.data) throw new Error(body?.message || 'Could not evaluate fulfillment options');
  return body.data;
}

// POST /api/sellers/orders/:id/fulfillment/manual {}. Riders are assigned automatically; the seller cannot pick one.
export const selectManualFulfillment = (orderId) =>
  api.post(`/api/sellers/orders/${requireId(orderId)}/fulfillment/manual`, {});

// Quick orders with no rider: the store delivers. start → the customer gets a 4-digit code; complete { otp } → delivered.
export const startSelfDelivery = (orderId) => api.post(`/api/sellers/orders/${requireId(orderId)}/self-delivery/start`, {});
// COD: cashCollected must be true (the store confirms it took the cash; it is recorded against the store, not a rider).
export const completeSelfDelivery = (orderId, otp, cashCollected = false) =>
  api.post(`/api/sellers/orders/${requireId(orderId)}/self-delivery/complete`, { otp, ...(cashCollected ? { cashCollected: true } : {}) });

// GET /api/sellers/cancel-standing → { cancelledInWindow, windowDays, freeCancels, penaltyEnabled, penaltyPaise, nextOverLimit, nextPenaltyPaise, history[] }
export async function getSellerCancelStanding() {
  const body = await api.get('/api/sellers/cancel-standing');
  return body?.data || null;
}

// POST /api/sellers/orders/:id/fulfillment/shiprocket { confirm:true, package:{length,breadth,height}, quotedCourierCharge }
// Creates a REAL courier shipment. The server re-checks serviceability and the quote.
export const createShiprocketShipment = (orderId, packageSize, quotedCourierCharge) =>
  api.post(`/api/sellers/orders/${requireId(orderId)}/fulfillment/shiprocket`, { confirm: true, package: packageSize, quotedCourierCharge }, { timeout: 45000 });

// POST /api/sellers/orders/:id/fulfillment/external { courierName, awb, trackingUrl, dispatchDate }
// Self Delivery only: the seller's own courier. Every field is required; the server re-validates.
export const dispatchExternalCourier = (orderId, details) =>
  api.post(`/api/sellers/orders/${requireId(orderId)}/fulfillment/external`, details);

// PATCH /api/sellers/orders/:id/fulfillment/external { action:'correct_tracking', courierName, awb, trackingUrl, reason }
//                                                 | { action:'delivery_failed', reason }
export const updateExternalCourier = (orderId, body) =>
  api.patch(`/api/sellers/orders/${requireId(orderId)}/fulfillment/external`, body);

// POST /api/sellers/orders/labels { orderIds } → data { files: [{ url }], skipped: [{ reason }] }. Shiprocket's label PDF.
export async function getShippingLabelUrl(orderId) {
  const body = await api.post('/api/sellers/orders/labels', { orderIds: [requireId(orderId)] }, { timeout: 45000 });
  const url = body?.data?.files?.[0]?.url;
  if (typeof url !== 'string' || !url.startsWith('https://')) throw new Error(body?.data?.skipped?.[0]?.reason || body?.message || 'The shipping label is not ready yet. Try again in a minute.');
  return url;
}

// POST /api/sellers/orders/picklist/print-link { orderIds } → data { path }: a 10-minute printable packing slip.
export async function getPackingSlipLink(orderId) {
  const body = await api.post('/api/sellers/orders/picklist/print-link', { orderIds: [requireId(orderId)] });
  const path = body?.data?.path;
  if (typeof path !== 'string' || !path.startsWith('/api/picklist-print/')) throw new Error(body?.message || 'Could not prepare the packing slip. Please try again.');
  return path;
}

// GET /api/sellers/orders/:id/invoice → data (one server-built invoice)
export async function getOrderInvoice(orderId) {
  const body = await api.get(`/api/sellers/orders/${requireId(orderId)}/invoice`);
  if (body?.success === false || !body?.data) throw new Error(body?.message || 'Could not load the invoice');
  return body.data;
}

// POST /api/sellers/orders/:id/invoice/print-link → data { path, expiresInSeconds }
// A 10-minute signed link to a printable copy, opened in the phone's browser (Print → Save as PDF).
export async function getInvoicePrintLink(orderId) {
  const body = await api.post(`/api/sellers/orders/${requireId(orderId)}/invoice/print-link`, {});
  const path = body?.data?.path;
  if (body?.success === false || typeof path !== 'string' || !path.startsWith('/api/invoice-print/')) throw new Error(body?.message || 'Could not prepare the invoice for printing');
  return path;
}

// Shiprocket pickup registration for the store.
// GET → data { status:'registered'|'pending'|'syncing'|..., message, locationName, registeredAt, shippingApproved, nextAttemptAt }
export async function getPickupSync() {
  const body = await api.get('/api/sellers/pickup-sync');
  return body?.data || null;
}
export const retryPickupSync = () => api.post('/api/sellers/pickup-sync/retry', {});

// Same body the web PickupSyncCard sends: { name, email, phone, address, city, state, pincode }
export const savePickupDetails = (draft) => api.put('/api/sellers/profile', draft);

// COD your store collected on orders it delivered itself. Bulkimart's share comes out of your payouts, or pay it now.
// GET /api/sellers/store-cash → { orders, cashKept, bulkimartShare, paidOnline, owed, coveredByEarnings, canPayOnline, recent[] }
export async function getStoreCash() {
  const body = await api.get('/api/sellers/store-cash');
  return body?.data || null;
}
// POST /api/sellers/store-cash/payments → { checkout } for Razorpay (the amount is what you owe now).
export const startStoreCashPayment = () => api.post('/api/sellers/store-cash/payments', {}).then((body) => body?.data);
