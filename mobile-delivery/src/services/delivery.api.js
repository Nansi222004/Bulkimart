import { api } from './apiClient';
import { UPLOAD_TIMEOUT_MS } from '../config/env';
import { getAppHash } from '../utils/otpAutofill';

/**
 * Every rider endpoint the app uses. Each one exists in backend/routes/delivery.routes.js
 * (mounted at /api/delivery) or backend/routes/auth.routes.js, and is the same call the web
 * portal makes (frontend/src/modules/Delivery/context/DeliveryContext.jsx).
 * Responses use the backend envelope { success, data, message, meta }.
 * Routes marked "approved" are behind requireApprovedPartner on the server.
 */
const id = (value) => encodeURIComponent(String(value));
const data = (body) => body?.data;

const multipart = {
  timeout: UPLOAD_TIMEOUT_MS,
  headers: { 'Content-Type': 'multipart/form-data' },
  transformRequest: (d) => d,
};

// ---------------------------------------------------------------- auth (public)
// POST /api/auth/delivery/send-otp { phone, intent: 'login'|'register', appHash? }
//   -> { success, message, otpLength, expiresIn, resendAfter, otp? (mock mode only) }
// appHash lets the server end the SMS with this app's SMS Retriever hash (OTP autofill).
export const sendLoginOtp = async (phone, intent) => {
  const appHash = await getAppHash();
  return api.post('/api/auth/delivery/send-otp', { phone, intent, ...(appHash ? { appHash } : {}) }, { skipAuth: true });
};
// POST /api/auth/delivery/verify-otp { phone, otp, intent, referralCode?, deviceId? } -> { success, token, user, sessionRole, deliveryState?, referral? }
export const verifyLoginOtp = (phone, otp, intent, extra = {}) => api.post('/api/auth/delivery/verify-otp', { phone, otp, intent, ...extra }, { skipAuth: true, skipUnauthorizedHandler: true });
export const sendDeliveryEmailOtp = (payload) => api.post('/api/auth/email/send-otp', { ...payload, portal: 'delivery' }, { skipAuth: true });
export const verifyDeliveryEmailOtp = (payload) => api.post('/api/auth/email/verify-otp', { ...payload, portal: 'delivery' }, { skipAuth: true, skipUnauthorizedHandler: true });
export const registerDeliveryEmailPassword = (payload) => api.post('/api/auth/email/register', { ...payload, portal: 'delivery' }, { skipAuth: true });
export const loginDeliveryEmailPassword = (payload) => api.post('/api/auth/email/login', { ...payload, portal: 'delivery' }, { skipAuth: true, skipUnauthorizedHandler: true });
export const forgotDeliveryPassword = (payload) => api.post('/api/auth/password/forgot', payload, { skipAuth: true });
export const resetDeliveryPassword = (payload) => api.post('/api/auth/password/reset', payload, { skipAuth: true });
export const setDeliveryAccountPassword = (payload) => api.post('/api/auth/password/set', payload);
// GET /api/auth/me -> { userType, sessionRole, ... }
export const getIdentity = () => api.get('/api/auth/me');

// ---------------------------------------------------------------- profile & onboarding (any signed-in user)
// POST /api/delivery/start { name? } — idempotent, creates or returns the application.
export const startOnboarding = (name, token) => api.post('/api/delivery/start', name ? { name } : {},
  token ? { skipAuth: true, headers: { Authorization: `Bearer ${token}` } } : undefined).then(data);
// GET /api/delivery/me -> partner + { isLicenseExpired, finance, name, phone }
export const getMyProfile = () => api.get('/api/delivery/me').then(data);

/** Vehicle types the rider may register or switch to now: [{ key, label, needsLicence, parcelOnly }]. */
export const getVehicleTypes = () => api.get('/api/delivery/vehicle-types').then((b) => (Array.isArray(b?.data) ? b.data : []));

const file = (f) => ({ uri: f.uri, name: f.name || 'document.jpg', type: f.type || 'image/jpeg' });

// PUT /api/delivery/vehicle multipart (approved riders): same fields as step 1. Refused while carrying a delivery.
export function changeVehicle({ vehicleType, vehicleNo, licenseNo, licenseExpiry, licenseFile }) {
  const fd = new FormData();
  fd.append('vehicleType', vehicleType);
  fd.append('vehicleNo', vehicleNo || '');
  // Licence fields only when the screen asked for them (it sends blanks for licence-free vehicles).
  if (licenseNo || licenseExpiry || licenseFile) {
    fd.append('licenseNo', licenseNo || '');
    if (licenseExpiry) fd.append('licenseExpiry', licenseExpiry);
    if (licenseFile) fd.append('license', file(licenseFile));
  }
  return api.put('/api/delivery/vehicle', fd, multipart);
}

// PUT /api/delivery/step/1 multipart: vehicleType, vehicleNo, licenseNo, licenseExpiry?, license(file)
export function submitVehicleStep({ vehicleType, vehicleNo, licenseNo, licenseExpiry, licenseFile }) {
  const fd = new FormData();
  fd.append('vehicleType', vehicleType);
  fd.append('vehicleNo', vehicleNo || '');
  fd.append('licenseNo', licenseNo || '');
  if (licenseExpiry) fd.append('licenseExpiry', licenseExpiry);
  if (licenseFile) fd.append('license', file(licenseFile));
  return api.put('/api/delivery/step/1', fd, multipart);
}
// PUT /api/delivery/step/2 multipart: aadhaarNumber, aadhaarFront(file), aadhaarBack(file)
export function submitAadhaarStep({ aadhaarNumber, frontFile, backFile }) {
  const fd = new FormData();
  fd.append('aadhaarNumber', aadhaarNumber || '');
  if (frontFile) fd.append('aadhaarFront', file(frontFile));
  if (backFile) fd.append('aadhaarBack', file(backFile));
  return api.put('/api/delivery/step/2', fd, multipart);
}
// PUT /api/delivery/step/3 multipart: zones, deliveryRadiusKm?, bank fields, passbook(file), flattened location
export function submitServiceAreaStep({ zones, deliveryRadius, location, bank, passbookFile }) {
  const fd = new FormData();
  fd.append('zones', zones || '');
  if (deliveryRadius !== undefined && deliveryRadius !== null && deliveryRadius !== '') fd.append('deliveryRadiusKm', String(deliveryRadius));
  fd.append('accountNo', bank?.accountNo || '');
  fd.append('ifsc', bank?.ifsc || '');
  fd.append('holderName', bank?.holderName || '');
  fd.append('bankName', bank?.bankName || '');
  if (bank?.upiId) fd.append('upiId', bank.upiId);
  if (passbookFile) fd.append('passbook', file(passbookFile));
  const loc = location || {};
  for (const key of ['lat', 'lng', 'accuracy', 'source', 'address', 'landmark', 'city', 'state', 'pincode']) {
    if (loc[key] !== undefined && loc[key] !== null && loc[key] !== '') fd.append(key, String(loc[key]));
  }
  return api.put('/api/delivery/step/3', fd, multipart);
}
// POST /api/delivery/submit -> { status }
export const submitApplication = () => api.post('/api/delivery/submit').then(data);
// PUT /api/delivery/location { lat, lng, accuracy, source, address, city, state, pincode } — base location
export const saveBaseLocation = (location) => api.put('/api/delivery/location', location);
// PUT /api/delivery/service-area { zones: string[], version } -> { zones, version }; 409 when the profile changed
export const saveServiceArea = (zones, version) => api.put('/api/delivery/service-area', { zones, version }).then(data);
// PUT /api/delivery/presence { lat, lng, source:'gps' } — live dispatch position while on duty
export const sendPresence = (point) => api.put('/api/delivery/presence', point);
// GET /api/geo/reverse?lat&lng&accuracy -> address fields (server holds the paid key)
export const reverseGeocode = (lat, lng, accuracy) => api.get('/api/geo/reverse', { params: { lat, lng, ...(accuracy ? { accuracy: Math.round(accuracy) } : {}) } }).then(data);
// DELETE /api/delivery/account
export const deleteAccount = () => api.delete('/api/delivery/account');

// ---------------------------------------------------------------- duty & forward orders (approved)
// PUT /api/delivery/availability { isAvailable, lat?, lng? } -> { isAvailable }
export const setAvailability = (isAvailable, coords) => api.put('/api/delivery/availability', { isAvailable, ...(coords || {}) });
// GET /api/delivery/orders/pending -> offer[] (orderId, merchant*, customer*, payout, distance, pickupDistance, codAmount, ...)
export const getPendingOffers = () => api.get('/api/delivery/orders/pending').then((b) => (Array.isArray(b?.data) ? b.data : []));
// GET /api/delivery/orders/active -> active delivery or null
export const getActiveDelivery = () => api.get('/api/delivery/orders/active').then((b) => b?.data || null);
export const acceptOffer = (orderId) => api.post(`/api/delivery/orders/${id(orderId)}/accept`);
export const declineOffer = (orderId) => api.post(`/api/delivery/orders/${id(orderId)}/decline`);
export const expireOffer = (orderId) => api.post(`/api/delivery/orders/${id(orderId)}/expire`);
// POST /cancel { reasonCode, reason } — before pickup only; the server refuses afterwards. A reason is required.
// Response data.charge: { status: free|charged|pending_review, amountPaise, message }.
export const cancelDelivery = (orderId, reason) => api.post(`/api/delivery/orders/${id(orderId)}/cancel`, reason || {});

// GET /cancel-standing → { cancelledToday, freePerDay, freeLeftToday, chargesEnabled, chargePaise, nextCharged, nextChargePaise, outstandingPaise, reasons[{code,label,review}] }
export async function getCancelStanding() {
  const body = await api.get('/api/delivery/cancel-standing');
  if (!body?.data) throw new Error(body?.message || 'Could not load your cancellations');
  return body.data;
}
// PATCH /status { status: 'heading_to_store' | 'arrived_at_store' | 'picked_up' | 'in_transit' | 'arrived_at_customer' }
export const updateStage = (orderId, status) => api.patch(`/api/delivery/orders/${id(orderId)}/status`, { status });
// PUT /location { lat, lng, accuracy, source:'gps' } — live trip position for the customer's map
export const sendTripLocation = (orderId, point) => api.put(`/api/delivery/orders/${id(orderId)}/location`, point);
// POST /generate-otp -> { sent: true }. The code goes to the customer only.
export const requestDeliveryOtp = (orderId) => api.post(`/api/delivery/orders/${id(orderId)}/generate-otp`);
// POST /verify-otp { otp, codCollected? } -> { earnings, tip, earningStatus, codCollection }
export const verifyDeliveryOtp = (orderId, otp, codCollected) => api.post(`/api/delivery/orders/${id(orderId)}/verify-otp`,
  { otp, ...(codCollected !== undefined && codCollected !== null ? { codCollected } : {}) });

// GET /orders/history?type&page -> paginated { data: items[], meta: { page, limit, total, pages? } }
export const getHistory = ({ type, page = 1 } = {}) => api.get('/api/delivery/orders/history', { params: { page, ...(type && type !== 'ALL' ? { type } : {}) } });
// GET /earnings/summary -> { daily, weekly, parcels }
export const getEarningsSummary = () => api.get('/api/delivery/earnings/summary').then(data);

// ---------------------------------------------------------------- payouts & COD (approved)
// POST /payouts { amount, idempotencyKey } (also sent as Idempotency-Key header)
export const requestPayout = (amount, idempotencyKey) => api.post('/api/delivery/payouts', { amount, idempotencyKey }, { headers: { 'Idempotency-Key': idempotencyKey } });
export const getPayouts = (page = 1) => api.get('/api/delivery/payouts', { params: { page } });
// Finance workflow (financeWorkflow.controller.js), rider-scoped by the server.
export const getCodOrders = (page = 1) => api.get('/api/delivery/finances/cod', { params: { page } });
export const getLedger = (page = 1) => api.get('/api/delivery/finances/ledger', { params: { page } });
export const getDeliveryFinance = (page = 1) => api.get('/api/delivery/finances/deliveries', { params: { page } });
// POST /orders/:id/cod/collect | remit { amount, method:'cash', reference, reason }
export const reportCod = (orderId, kind, { amount, reference, reason }) =>
  api.post(`/api/delivery/orders/${id(orderId)}/cod/${kind === 'remit' ? 'remit' : 'collect'}`, { amount, method: 'cash', reference, reason });

// ---------------------------------------------------------------- Quick Commerce return pickups (approved)
// GET /return-pickups -> { pending[], active[], history[] }
export const getReturnPickups = () => api.get('/api/delivery/return-pickups').then((b) => ({ pending: [], active: [], history: [], ...(b?.data || {}) }));
export const acceptReturnPickup = (returnId) => api.post(`/api/delivery/return-pickups/${id(returnId)}/accept`);
export const declineReturnPickup = (returnId, reason) => api.post(`/api/delivery/return-pickups/${id(returnId)}/decline`, reason ? { reason } : {});
export const expireReturnPickup = (returnId) => api.post(`/api/delivery/return-pickups/${id(returnId)}/expire`);
export const sendReturnLocation = (returnId, point) => api.put(`/api/delivery/return-pickups/${id(returnId)}/location`, point);
export const requestReturnOtp = (returnId) => api.post(`/api/delivery/return-pickups/${id(returnId)}/generate-otp`);
export const verifyReturnOtp = (returnId, otp) => api.post(`/api/delivery/return-pickups/${id(returnId)}/verify-otp`, { otp });

// ---------------------------------------------------------------- parcels (/api/delivery/parcels, approved driver)
export const getParcels = (page = 1, limit = 20) => api.get('/api/delivery/parcels/bookings', { params: { page, limit } });
// Open parcel offers for this rider (bookings still searching; the server lists only live offers sent to them).
export const getParcelOffers = () => api.get('/api/delivery/parcels/bookings', { params: { status: 'searching_for_driver', limit: 10 } })
  .then((body) => (body?.data || []).filter((b) => b.offer && new Date(b.offer.expiresAt) > new Date()));
// The rider's parcel trip in progress (assigned until delivered), or null.
export const getActiveParcel = () => api.get('/api/delivery/parcels/bookings', { params: { status: 'active', limit: 1 } }).then((body) => body?.data?.[0] || null);
// POST /location { lat, lng } — live GPS during a parcel trip, shown on the customer's map.
export const sendParcelLocation = (bookingId, point) => api.post(`/api/delivery/parcels/bookings/${id(bookingId)}/location`, point);
export const getParcel = (bookingId) => api.get(`/api/delivery/parcels/bookings/${id(bookingId)}`).then(data);
// POST /offer { action:'accept'|'reject', token, version }
export const respondParcelOffer = (booking, action) => api.post(`/api/delivery/parcels/bookings/${id(booking._id)}/offer`, { action, token: booking.offer?.token, version: booking.version });
// POST /actions { action, version, ...extra }
// POST /api/delivery/customer-ratings { kind: 'order'|'parcel', id, rating, tags?, note? } — private rating of the
// customer. For a shop order `id` is the delivery record (history row / completion reply `deliveryId`).
export const rateCustomer = (body) => api.post('/api/delivery/customer-ratings', body).then(data);
// POST /api/delivery/parcel-evidence/:id multipart 'photo' — a parking receipt or a photo backing a cancellation
// for the rider's current parcel. Resolves the uploaded photo's URL, sent with add_parking / rider_cancel.
export const uploadParcelEvidence = (bookingId, photo) => {
  const fd = new FormData();
  fd.append('photo', file(photo));
  return api.post(`/api/delivery/parcel-evidence/${id(bookingId)}`, fd, multipart).then((body) => body?.data?.url);
};
export const parcelAction = (booking, action, extra = {}) => api.post(`/api/delivery/parcels/bookings/${id(booking._id)}/actions`, { action, version: booking.version, ...extra });

// ---------------------------------------------------------------- Wallet (COD parcels, approved)
// GET -> { balancePaise, owedPaise, availablePaise, onHoldPaise, debtLimitPaise, cashParcelsBlocked, pendingPayment, payments[], statement[] }
export const getWallet = () => api.get('/api/delivery/wallet').then(data);
// POST { amount (₹), method: 'upi'|'cash', reference, note? } — an admin approves it
export const payWallet = (body) => api.post('/api/delivery/wallet/payments', body).then(data);

// ---------------------------------------------------------------- Deposit to Bulkimart (approved)
// GET -> { shopCodPaise, parcelDebtPaise, totalPaise, creditPaise, codLimitPaise, codBlocked, unblockPaise, pendingCashPaise,
//          maxDepositPaise, onlineAvailable, pendingCash, deposits[] }. Shop-order COD is paid first, then parcel debt.
export const getDeposits = () => api.get('/api/delivery/deposits').then(data);
// POST { amount (₹), groupRef? } -> { deposit, checkout } for Razorpay (services/razorpay.js verifies it; counts at once)
export const startOnlineDeposit = (amount, groupRef) => api.post('/api/delivery/deposits/online/checkout', { amount, ...(groupRef ? { groupRef } : {}) }, { timeout: 30000 }).then(data);
// POST multipart { amount, location, receiverName, note?, groupRef?, receipt(photo) } — counts only after Bulkimart confirms it
export const createCashDeposit = ({ amount, location, receiverName, note, groupRef, receipt }) => {
  const fd = new FormData();
  fd.append('amount', String(amount));
  fd.append('location', location);
  fd.append('receiverName', receiverName);
  if (note) fd.append('note', note);
  if (groupRef) fd.append('groupRef', groupRef);
  fd.append('receipt', file(receipt));
  return api.post('/api/delivery/deposits/cash', fd, multipart).then(data);
};

// ---------------------------------------------------------------- Joining fee (registration; "pay the rest" after approval)
// GET -> { required, terms: { feePaise, payNowPaise, deductionPercent } | null, canChange, fee: { choice, status, totalPaise, remainingPaise, ... } | null }
export const getJoiningFee = () => api.get('/api/delivery/joining-fee').then(data);
// POST { choice: 'pay_now' | 'from_earnings' } -> same shape as GET
export const chooseJoiningFee = (choice) => api.post('/api/delivery/joining-fee/choice', { choice }).then(data);
// POST -> { fee, checkout } for Razorpay (services/razorpay.js verifies it)
export const startJoiningFeeCheckout = () => api.post('/api/delivery/joining-fee/checkout', {}, { timeout: 30000 }).then(data);

// ---------------------------------------------------------------- Go To (destination) mode (approved)
// GET -> { enabled, dailyLimit, usedToday, remainingToday, corridorKm, maxDurationMinutes, active:{ destination, routeKm, expiresAt } | null }
export const getGoTo = () => api.get('/api/delivery/go-to').then(data);
// POST { origin:{lat,lng}, destination:{lat,lng}, address } — counts towards the daily limit
export const startGoTo = (body) => api.post('/api/delivery/go-to', body).then(data);
export const stopGoTo = () => api.delete('/api/delivery/go-to').then(data);
// Place search for the destination (server holds the paid key): suggestions, then the chosen place's point.
// `withinKm`: only places inside that distance of `near` (Go To: the rider's own area, never another city).
export const suggestPlaces = (q, near, withinKm) => api.get('/api/geo/suggest', { params: { q, ...(near ? { lat: near.lat, lng: near.lng, ...(withinKm ? { within: withinKm } : {}) } : {}) } }).then((body) => body?.data || []);
export const placeById = (placeId) => api.get('/api/geo/place', { params: { id: placeId } }).then(data);

// ---------------------------------------------------------------- misc
// GET /api/helpline (public) -> { sosEmergencyNumber?, ... }
export const getHelpline = () => api.get('/api/helpline', { skipAuth: true }).then(data);
// GET /api/training/delivery -> published how-to videos for riders (admin: Training & Coaching Videos)
export const getTrainingVideos = () => api.get('/api/training/delivery').then(data);

// ---------------------------------------------------------------- COD paid by UPI QR at the door
// POST -> { status: 'active', amountPaise, imageUrl, closeBy } (or { status: 'paid' } if already paid). 503 COD_QR_UNAVAILABLE = collect cash.
export const createCodQr = (orderId) => api.post(`/api/delivery/orders/${id(orderId)}/cod-qr`);
// GET -> { status: 'none'|'active'|'expired'|'closed'|'paid', amountPaise, imageUrl?, closeBy?, paidAt? }. Polled while the QR is on screen.
export const getCodQr = (orderId) => api.get(`/api/delivery/orders/${id(orderId)}/cod-qr`);

// ---------------------------------------------------------------- Cash parcels paid by UPI QR (pickup or delivery)
// Same shapes as the COD QR above; 503 = online payment unavailable, collect cash.
export const createParcelQr = (bookingId) => api.post(`/api/delivery/parcels/bookings/${id(bookingId)}/upi-qr`, {});
export const getParcelQr = (bookingId) => api.get(`/api/delivery/parcels/bookings/${id(bookingId)}/upi-qr`);

// QA #45 (approved): PUT /api/delivery/profile/details multipart — emergencyContact (JSON or null), preferredLanguage,
// photo (file). Takes effect at once.
export function updateProfileDetails({ emergencyContact, preferredLanguage, photo } = {}) {
  const fd = new FormData();
  if (emergencyContact !== undefined) fd.append('emergencyContact', JSON.stringify(emergencyContact));
  if (preferredLanguage) fd.append('preferredLanguage', preferredLanguage);
  if (photo) fd.append('photo', file(photo));
  return api.put('/api/delivery/profile/details', fd, multipart).then(data);
}

// QA #45 (approved): POST /api/delivery/bank-change multipart — new bank details + passbook photo. Waits for an
// admin; payouts keep using the current account until it is approved. DELETE withdraws a waiting request.
export function requestBankChange({ accountNo, ifsc, holderName, bankName, upiId, passbook }) {
  const fd = new FormData();
  fd.append('accountNo', accountNo);
  fd.append('ifsc', ifsc);
  fd.append('holderName', holderName);
  fd.append('bankName', bankName);
  if (upiId) fd.append('upiId', upiId);
  if (passbook) fd.append('passbook', file(passbook));
  return api.post('/api/delivery/bank-change', fd, multipart);
}
export const withdrawBankChange = () => api.delete('/api/delivery/bank-change');

// ---------------------------------------------------------------- vehicle documents
// GET /api/delivery/vehicle-documents: what the rider's vehicle needs, their documents and whether each kind of work
// (shop orders, each parcel vehicle) is in order. `enforced` false = warning mode (nothing is held back yet).
export const getVehicleDocuments = () => api.get('/api/delivery/vehicle-documents').then(data);
// POST /api/delivery/vehicle-documents multipart: code, number?, expiryDate?, payloadKg? (RC), classes (licence), file.
// A renewed copy waits for review; the earlier approved copy keeps counting until then.
export function submitVehicleDocument({ code, number, expiryDate, payloadKg, classes, file: f }) {
  const fd = new FormData();
  fd.append('code', code);
  if (number) fd.append('number', number);
  if (expiryDate) fd.append('expiryDate', expiryDate);
  if (payloadKg) fd.append('payloadKg', String(payloadKg));
  if (classes?.length) fd.append('classes', classes.join(','));
  if (f) fd.append('file', file(f));
  return api.post('/api/delivery/vehicle-documents', fd, multipart).then(data);
}
