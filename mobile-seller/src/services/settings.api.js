import { api } from './apiClient';
import { UPLOAD_TIMEOUT_MS } from '../config/env';

// Business settings that already have backend endpoints (backend/controllers/seller.controller.js).

// PATCH /api/sellers/channels { channels: ['ecommerce'|'grocery'] }. Wholesale is approved separately and kept by the server.
export const updateSalesChannels = (channels) => api.patch('/api/sellers/channels', { channels });

// POST /api/sellers/wholesale-request {} → { status, salesChannels }
export const requestWholesaleAccess = () => api.post('/api/sellers/wholesale-request', {});

// PUT /api/sellers/profile, multipart field `sameDay` (JSON), the same as SellerContext.saveSameDaySettings.
// { enabled:false } or { enabled:true, cutoffTime:'HH:MM', radiusKm, availableDays:[0..6] } (parseSellerSameDay).
export function saveShopSameDay(settings) {
  const fd = new FormData();
  fd.append('sameDay', JSON.stringify(settings));
  return api.put('/api/sellers/profile', fd, { headers: { 'Content-Type': 'multipart/form-data' }, transformRequest: (d) => d });
}

// PUT /api/sellers/profile { quickRadiusKm }: how far the store delivers Quick Commerce orders (null clears it).
// The server allows it only for stores with Quick Commerce on, up to limits.quickMaxRadiusKm.
export const saveQuickRadius = (quickRadiusKm) => api.put('/api/sellers/profile', { quickRadiusKm });

// PUT /api/sellers/profile { lat, lng }: the same call the web ProfileTab "Update Location" makes.
// The server validates the pair and stores storeDetails.lat/lng/point with locationSource 'gps'.
export const saveStoreLocation = ({ lat, lng }) => api.put('/api/sellers/profile', { lat, lng });

// GET /api/geo/reverse?lat&lng[&accuracy] → data { address, city, state, pincode, ... }. Display only.
export async function reverseGeocode({ lat, lng, accuracy }) {
  const body = await api.get('/api/geo/reverse', { params: { lat, lng, ...(Number.isFinite(accuracy) ? { accuracy: Math.round(accuracy) } : {}) } });
  return body?.data || null;
}

// GET /api/geo/forward?q → data { lat, lng, precision, matched, pincode }; 404 when the address is not found.
export async function forwardGeocode(q) {
  const body = await api.get('/api/geo/forward', { params: { q } });
  return body?.data || null;
}

// PUT /api/sellers/profile multipart `logo` and/or `banner` (images; same uploader as KYC, 5 MB).
export function uploadStoreBranding({ logo, banner }, onProgress) {
  const fd = new FormData();
  if (logo) fd.append('logo', { uri: logo.uri, name: logo.name, type: logo.type });
  if (banner) fd.append('banner', { uri: banner.uri, name: banner.name, type: banner.type });
  return api.put('/api/sellers/profile', fd, {
    timeout: UPLOAD_TIMEOUT_MS,
    headers: { 'Content-Type': 'multipart/form-data' },
    transformRequest: (d) => d,
    onUploadProgress: onProgress ? (e) => { if (e.total) onProgress(Math.min(1, e.loaded / e.total)); } : undefined,
  });
}

// DELETE /api/sellers/account (same endpoint the web profile uses). The server refuses with 409 while
// active orders, unresolved returns or pending payouts exist, and deactivates instead of deleting when
// history must be kept.
export const deleteSellerAccount = () => api.delete('/api/sellers/account');

// Self Delivery area (backend/controllers/seller.controller.js::getSelfDeliveryArea / updateSelfDeliveryArea).
// GET → data { pincodes[], states[], configured, stateOptions[] }; PUT { states[], pincodes } → same shape.
export const getSelfDeliveryArea = () => api.get('/api/sellers/self-delivery-area').then((body) => body?.data || null);
export const saveSelfDeliveryArea = (area) => api.put('/api/sellers/self-delivery-area', area).then((body) => {
  if (!body?.data) throw new Error(body?.message || 'Could not save the delivery area');
  return body.data;
});

// PUT /api/sellers/delivery-default { method, fbbChargesAccepted?, acceptedChargeVersion? } → data { changed, from, to, deliveryDefault }.
// The store's default delivery method for NEW products; existing products and orders are unchanged. Approved sellers only.
export const changeDeliveryDefault = (body) => api.put('/api/sellers/delivery-default', body).then((res) => res?.data || null);
