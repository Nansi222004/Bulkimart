// Ports of components/parcels/parcelApi.js and parcelJourney.js (customer side). Rules and messages unchanged;
// sessionStorage becomes the app's in-memory session store.
import { authHeaders, boundedFetch, request } from '../../api/client';
import { session } from '../../lib/storage';

// Whole rupees without decimals (₹40), anything with paise to two places (₹79.50), with Indian digit grouping.
export const parcelMoney = n => { const r = (Number(n) || 0) / 100; const w = Math.abs(r - Math.round(r)) < 0.005; return `₹${(w ? Math.round(r) : r).toLocaleString('en-IN', w ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`; };
export const parcelHeaders = () => authHeaders(true);
const coordinatePresent = value => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value));
export const validParcelLocation = value => coordinatePresent(value?.lat) && coordinatePresent(value?.lng) && Math.abs(Number(value.lat)) <= 90 && Math.abs(Number(value.lng)) <= 180;

export async function parcelLocationLookup(direction, values, signal) {
  const response = await boundedFetch(`/api/geo/${direction}?${new URLSearchParams(values)}`, { headers: parcelHeaders(), signal });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.data) throw new Error(body.message || 'Address lookup is unavailable. Try current location or a saved address.');
  return body.data;
}
export async function parcelRequest(path, options = {}) {
  const r = await boundedFetch(`/api/parcel-delivery${path}`, { ...options, headers: { ...parcelHeaders(), ...options.headers } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.success === false) { const error = new Error(body.message || 'Unable to load parcel delivery'); error.status = r.status; error.meta = body.meta; throw error; }
  return body;
}
/** Uploads a file picked for a vehicle's "File or photo" booking question; resolves { ref, name, type } (ref goes in the answer). */
export async function uploadParcelFieldFile(asset) {
  if (asset.size && asset.size > 5 * 1024 * 1024) throw new Error('The file must be 5 MB or smaller.');
  const fd = new FormData();
  fd.append('file', { uri: asset.uri, name: asset.name || 'file', type: asset.mimeType || asset.type || 'application/octet-stream' });
  const { ok, body } = await request('/api/parcel-delivery/field-files', { method: 'POST', form: fd });
  if (!ok || body?.success === false || !body?.data?.ref) throw new Error(body.message || 'The file could not be uploaded. Please try again.');
  return body.data;
}
export async function saveParcelPickup(address) {
  const response = await boundedFetch('/api/users/addresses', { method: 'POST', headers: parcelHeaders(), body: JSON.stringify({ label: address.label || 'Other', line1: [address.building, address.address, address.landmark].filter(Boolean).join(', '), pincode: address.pincode, lat: Number(address.lat), lng: Number(address.lng), locationSource: 'manual' }) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) throw new Error(body.message || 'Your pickup address could not be saved. Please retry.');
  return body;
}

// Journey helpers: same rules as the web (frontend/src/components/parcels/parcelJourney.js).
// Booking screens, in order (as in the parcel flow: pickup → drop → vehicle → review).
export const PARCEL_STEPS = ['start', 'pickup', 'pickupDetails', 'dropoff', 'dropoffDetails', 'vehicle', 'review'];
export const blankParcelAddress = (profile = {}) => ({ address: '', building: '', landmark: '', name: profile.name || '', phone: profile.phone || '', pincode: '', lat: '', lng: '', label: 'Other' });
export const savedParcelAddress = address => ({ ...blankParcelAddress(), address: [address.line1, address.line2, address.city, address.state].filter(Boolean).join(', '), name: address.name || '', phone: address.phone || '', pincode: address.pincode || '', lat: address.lat ?? '', lng: address.lng ?? '', label: address.label || 'Other', savedId: address._id || '' });
/** A pickup or drop from an earlier booking (Book Again). */
export const bookedParcelAddress = a => ({ ...blankParcelAddress(), address: a?.address || '', name: a?.name || '', phone: a?.phone || '', pincode: a?.pincode || '', lat: a?.lat ?? '', lng: a?.lng ?? '' });
export function parcelAddressError(address) {
  if (!validParcelLocation(address)) return 'Choose and confirm this location on the map or using address search.';
  if (!address.address?.trim()) return 'Enter the street address, locality and city.';
  if ([address.building, address.address, address.landmark].filter(Boolean).join(', ').length > 500) return 'Shorten the complete address to 500 characters.';
  if (!address.name?.trim()) return 'Enter the contact name.';
  if (!/^\+?[1-9]\d{9,14}$/.test(address.phone || '')) return 'Enter a valid contact phone number (10–15 digits).';
  if (!/^\d{6}$/.test(address.pincode || '')) return 'Enter a six-digit pincode.';
  return '';
}
export const parcelVehicleMode = policy => Array.isArray(policy?.vehicles) && policy.vehicles.length > 0;
/**
 * The built-in parcel fields the admin chose to ask (Settings → Booking form), in their order. Only with vehicles and
 * only once the admin changed the form: untouched, customers are not asked for them at all (as before).
 */
export const parcelFormFields = policy => (parcelVehicleMode(policy) && policy.bookingForm?.customised ? (policy.bookingForm.fields || []).filter(f => f.visible) : []);
const SIDES = ['length', 'width', 'height'];
const blankValue = v => v === '' || v === null || v === undefined || (typeof v === 'string' && !v.trim());
export const parcelFormFieldBlank = (parcel, key) => (key === 'dimensions' ? SIDES.some(k => blankValue(parcel[k])) : blankValue(parcel[key]));
/** Goods as the customer described them; with vehicles, weight is optional ("up to the vehicle's capacity"). */
export function parcelGoodsError(parcel, policy) {
  if (!policy.categories.includes(parcel.category)) return 'Choose what you are sending.';
  const blank = v => v === '' || v === null || v === undefined;
  if (parcelVehicleMode(policy)) {
    const max = Math.max(...policy.vehicles.map(v => v.maxWeightKg));
    if (!blank(parcel.weightKg) && !(Number(parcel.weightKg) > 0 && Number(parcel.weightKg) <= max)) return `Enter a weight up to ${max} kg, or leave it empty.`;
    if (!blank(parcel.packages) && !(Number.isInteger(Number(parcel.packages)) && Number(parcel.packages) >= 1 && Number(parcel.packages) <= 99)) return 'Enter between 1 and 99 packages.';
    const fields = parcelFormFields(policy);
    if (fields.some(f => f.key === 'dimensions')) {
      const filled = SIDES.filter(k => !blank(parcel[k]));
      if (filled.length && filled.length < 3) return 'Enter all three sides of the parcel, or leave them empty.';
      if (filled.length === 3 && SIDES.some(k => !(Number(parcel[k]) > 0 && Number(parcel[k]) <= 1000))) return 'Enter each side in cm (up to 1000).';
    }
    const missing = fields.find(f => f.required && parcelFormFieldBlank(parcel, f.key));
    if (missing) return `Please fill in: ${missing.label}`;
    return '';
  }
  if (!parcel.description?.trim()) return 'Describe what you are sending.';
  const weightKg = Number(parcel.weightKg), dimensions = ['length', 'width', 'height'].map(k => Number(parcel[k]));
  if (!Number.isFinite(weightKg) || weightKg <= 0 || weightKg > policy.maxWeightKg) return 'Enter a weight within the supported parcel limit.';
  if (dimensions.some(n => !Number.isFinite(n) || n <= 0 || n > policy.maxDimensionCm)) return 'Enter all three dimensions within the supported parcel limit.';
  return '';
}
export function parcelJourneyInput(state, policy) {
  for (const kind of ['pickup', 'dropoff']) {
    const message = parcelAddressError(state[kind]);
    if (message) throw new Error((kind === 'pickup' ? 'Pickup: ' : 'Drop: ') + message);
  }
  const { parcel } = state;
  const goods = parcelGoodsError(parcel, policy);
  if (goods) throw new Error(goods);
  if (!parcel.acceptRestrictions && !parcelVehicleMode(policy)) throw new Error('Confirm that your parcel meets the restrictions.');
  const address = a => ({ address: [a.building?.trim(), a.address.trim(), a.landmark?.trim()].filter(Boolean).join(', '), name: a.name.trim(), phone: a.phone, pincode: a.pincode, lat: Number(a.lat), lng: Number(a.lng) });
  const base = { pickup: address(state.pickup), dropoff: address(state.dropoff), category: parcel.category, instructions: parcel.instructions || '', acceptRestrictions: true };
  if (parcelVehicleMode(policy)) {
    const sizeAsked = parcelFormFields(policy).some(f => f.key === 'dimensions') && !parcelFormFieldBlank(parcel, 'dimensions');
    return { ...base, ...(parcel.description?.trim() ? { description: parcel.description.trim() } : {}), ...(parcel.weightKg !== '' && parcel.weightKg != null ? { weightKg: Number(parcel.weightKg) } : {}), packages: Number(parcel.packages) || 1, ...(sizeAsked ? { dimensions: SIDES.map(k => Number(parcel[k])) } : {}) };
  }
  return { ...base, description: parcel.description.trim(), weightKg: Number(parcel.weightKg), dimensions: ['length', 'width', 'height'].map(k => Number(parcel[k])) };
}
export function initialParcelJourney(profile, policy) {
  return { step: 'start', pickup: blankParcelAddress(profile), dropoff: blankParcelAddress(), saveAs: { pickup: '', dropoff: '' }, parcel: { category: policy.categories[0] || '', description: '', weightKg: '', packages: 1, length: '', width: '', height: '', instructions: '', acceptRestrictions: parcelVehicleMode(policy) }, quote: null, vehicleId: '', paymentMethod: '', cashCollectionPoint: '', pending: null };
}
export const parcelDraftKey = id => id ? 'bulkimart:parcel-draft:' + id : null;
export const parcelDraftSnapshot = state => ({ ...state, quote: state.pending && state.quote ? { ...state.quote, route: undefined } : null });
const DRAFT_VERSION = 2;
export const writeParcelDraft = (storage, key, state) => { if (!key) return; try { storage.setItem(key, JSON.stringify({ version: DRAFT_VERSION, at: Date.now(), state: parcelDraftSnapshot(state) })); } catch { /* In-memory state and server idempotency still apply. */ } };
export function readParcelDraft(key, fallback, storage = session) {
  if (!key) return fallback;
  try {
    const saved = JSON.parse(storage.getItem(key) || 'null');
    if (!saved || saved.version !== DRAFT_VERSION || !saved.state?.pickup || !saved.state?.dropoff) return fallback;
    if (!saved.state.pending && Date.now() - saved.at > 3600000) return fallback;
    if (saved.state.pending && (!/^[a-zA-Z0-9-]{16,100}$/.test(saved.state.pending.key || '') || !saved.state.quote?.pricing || !saved.state.pending.payload?.quoteId)) return fallback;
    // A pending attempt reopens its review; otherwise resume where the customer was, re-pricing from the vehicle step.
    const step = saved.state.pending ? 'review' : PARCEL_STEPS.includes(saved.state.step) ? (saved.state.step === 'review' ? 'vehicle' : saved.state.step) : 'start';
    return { ...fallback, ...saved.state, parcel: { ...fallback.parcel, ...saved.state.parcel }, saveAs: { pickup: '', dropoff: '' }, step, quote: saved.state.pending ? saved.state.quote : null };
  } catch { return fallback; }
}
/** Book Again: a fresh draft with an earlier booking's pickup and drop, opened at vehicle selection. */
export function bookAgainDraft(storage, profileId, booking) {
  const state = { step: 'vehicle', pickup: bookedParcelAddress(booking.details?.pickup), dropoff: bookedParcelAddress(booking.details?.dropoff), vehicleId: booking.service?.id && booking.service.id !== 'parcel' ? booking.service.id : '', pending: null };
  writeParcelDraft(storage, parcelDraftKey(profileId), state);
  return state;
}
export const parcelCustomerStatus = status => ({
  payment_pending: 'Complete your payment', payment_failed: 'Payment needs attention',
  searching_for_driver: 'Finding your delivery partner', needs_admin_assignment: 'We’re arranging your pickup',
  driver_assigned: 'Your delivery partner is assigned', driver_arriving: 'Your partner is on the way',
  arrived_at_pickup: 'Your partner has arrived', picked_up: 'Your parcel has been collected', in_transit: 'Your parcel is on the way',
  arrived_at_dropoff: 'Your parcel has arrived', delivered: 'Parcel delivered', cancellation_review: 'Cancellation is being reviewed',
  cancelled: 'Booking cancelled', delivery_failed: 'Your delivery needs assistance',
}[status] || 'Parcel delivery update');

// Goods as the customer described them. A vehicle booking with no weight stores the vehicle's limit (weightStated
// false): shown as "Up to N kg", not as a weight the customer gave. With no description the stored category is only
// the policy default (descriptionStated false), so it is not shown.
export const parcelWeightText = d => (d?.weightKg ? (d.weightStated === false ? `Up to ${d.weightKg} kg` : `${d.weightKg} kg`) : '');
export const parcelCategoryText = d => (d?.descriptionStated === false ? '' : d?.category || '');
