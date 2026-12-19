import ParcelPolicy from '../models/ParcelPolicy.js';
import { httpError } from '../utils/response.js';
import { MAX_CHECKOUT_PAISE } from '../utils/money.js';
import { RIDER_VEHICLE_TYPES, RIDER_VEHICLE_KEY, parcelVehicleStatus } from '../utils/riderVehicles.js';
import { validateComplianceConfig, validateVehicleCompliance } from './vehicleCompliance.service.js';
import { validateProofConfig } from './parcelProof.service.js';
export { RIDER_VEHICLE_TYPES, parcelVehicleStatus };
// Bookings frozen before the admin-queue deadline existed use this (30 minutes).
export const PARCEL_ADMIN_QUEUE_DEFAULT_SECONDS = 1800;
// Pictures customers see for a vehicle (the admin picks one).
export const PARCEL_VEHICLE_ICONS = ['bike', 'scooter', 'auto', 'car', 'van', 'truck'];
export const failParcel = (message, status = 400) => { throw httpError(status, message); };
export const flagNames = ['catalogue', 'booking', 'online_payment', 'pay_driver', 'auto_assignment', 'admin_fallback', 'fulfilment', 'refunds'];
export const parcelFlags = () => Object.fromEntries(flagNames.map(k => [k, true]));
export const productionParcel = () => ['production', 'prod', 'deployment-production'].includes(String(process.env.NODE_ENV).trim().toLowerCase()) || ['production', 'prod', 'deployment-production'].includes(String(process.env.DEPLOYMENT_ENV).trim().toLowerCase());
export function requireParcel(kind) {
  if (!parcelFlags()[kind]) failParcel('Parcel capability is not enabled', 503);
  if (productionParcel() && kind !== 'catalogue') failParcel('Production parcel operations are release-blocked', 503);
}
export function requireParcelGateway(kind = 'online_payment') {
  requireParcel(kind);
  if (process.env.PAYMENT_GATEWAY !== 'razorpay' || process.env.RAZORPAY_MODE !== 'test' || !process.env.RAZORPAY_KEY_ID?.startsWith('rzp_test_')) failParcel('Parcel gateway execution requires isolated Razorpay test mode', 503);
}
export function parcelPermission(req, key) {
  if (req.userType !== 'admin' || (req.user.role !== 'superAdmin' && !req.user.permissions?.includes(key))) failParcel(`${key} permission required`, 403);
}
export const boundedText = (value, label, max = 500) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) failParcel(`${label} is required (maximum ${max} characters)`);
  return value.trim();
};
export const integer = (n, label, min = 0, max = MAX_CHECKOUT_PAISE) => {
  if (!Number.isSafeInteger(n) || n < min || n > max) failParcel(`Invalid ${label}`);
  return n;
};
const strings = (v, label) => {
  if (!Array.isArray(v) || !v.length || v.length > 100) failParcel(`Explicit ${label} list required`);
  return [...new Set(v.map(x => boundedText(x, label, 100)))];
};
export function validateParcelPolicy(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) failParcel('An explicit policy object is required');
  const c = {};
  c.approvalReference = boundedText(input.approvalReference, 'Policy note');
  c.terms = boundedText(input.terms, 'Customer cancellation, prohibited parcel and failure terms', 10000);
  c.effectiveAt = new Date(input.effectiveAt);
  if (!Number.isFinite(c.effectiveAt.getTime())) failParcel('Effective date required');
  c.categories = strings(input.categories, 'allowed categories');
  c.prohibitedItems = strings(input.prohibitedItems, 'prohibited items');
  if (!Array.isArray(input.areas) || !input.areas.length || input.areas.length > 100) failParcel('Explicit service areas required');
  c.areas = input.areas.map(a => { if (!a || typeof a !== 'object') failParcel('Invalid service area'); return { name: boundedText(a.name, 'Area name', 100), pincodes: strings(a.pincodes, 'pincodes').map(p => { if (!/^\d{6}$/.test(p)) failParcel('Invalid pincode'); return p; }), lat: coordinate(a.lat, 90), lng: coordinate(a.lng, 180), radiusKm: positive(a.radiusKm, 'area radius', 100) }; });
  for (const [k, min, max] of [['basePaise', 0, MAX_CHECKOUT_PAISE], ['perKmPaise', 0, MAX_CHECKOUT_PAISE], ['minimumPaise', 1, MAX_CHECKOUT_PAISE], ['maximumPaise', 1, MAX_CHECKOUT_PAISE], ['driverBasePaise', 0, MAX_CHECKOUT_PAISE], ['driverPerKmPaise', 0, MAX_CHECKOUT_PAISE], ['quoteSeconds', 30, 3600], ['acceptanceSeconds', 15, 600], ['maxAttempts', 1, 20], ['maxActiveTasks', 1, 10], ['locationMaxAgeSeconds', 30, 3600]]) c[k] = integer(input[k], k, min, max);
  for (const [k, max] of [['maxWeightKg', 100], ['maxDimensionCm', 500], ['assignmentRadiusKm', 100], ['maxRouteKm', 500]]) c[k] = positive(input[k], k, max);
  // ---- Dynamic pricing (all admin-set; absent on older policies, which price exactly as before)
  // Kilometres covered by the starting fee before distance charges begin.
  c.includedKm = input.includedKm === undefined || input.includedKm === null || input.includedKm === '' ? 0 : nonNegative(input.includedKm, 'included kilometres', c.maxRouteKm);
  // Distance slabs: from the included km (or the previous slab) up to `upToKm`, charged at the
  // slab's customer and driver per-km rates. Beyond the last slab the standard per-km rates apply.
  const rawSlabs = input.distanceSlabs ?? [];
  if (!Array.isArray(rawSlabs) || rawSlabs.length > 20) failParcel('Provide at most 20 distance slabs');
  let previousKm = c.includedKm;
  c.distanceSlabs = rawSlabs.map((s, i) => {
    if (!s || typeof s !== 'object') failParcel('Invalid distance slab');
    const upToKm = positive(s.upToKm, `slab ${i + 1} end distance`, c.maxRouteKm);
    if (upToKm <= previousKm) failParcel(`Slab ${i + 1} must end after ${previousKm} km`);
    previousKm = upToKm;
    return { upToKm, perKmPaise: integer(s.perKmPaise, `slab ${i + 1} customer rate`), driverPerKmPaise: integer(s.driverPerKmPaise, `slab ${i + 1} driver rate`) };
  });
  // Weight surcharge tiers: the highest tier whose `aboveKg` the parcel exceeds applies.
  const rawTiers = input.weightTiers ?? [];
  if (!Array.isArray(rawTiers) || rawTiers.length > 20) failParcel('Provide at most 20 weight tiers');
  c.weightTiers = rawTiers.map((t, i) => {
    if (!t || typeof t !== 'object') failParcel('Invalid weight tier');
    const aboveKg = nonNegative(t.aboveKg, `weight tier ${i + 1} weight`, c.maxWeightKg);
    if (aboveKg >= c.maxWeightKg) failParcel(`Weight tier ${i + 1} must start below the heaviest parcel allowed (${c.maxWeightKg} kg)`);
    const surchargePaise = integer(t.surchargePaise, `weight tier ${i + 1} surcharge`);
    const driverPaise = integer(t.driverPaise ?? 0, `weight tier ${i + 1} driver share`);
    if (driverPaise > surchargePaise) failParcel(`Weight tier ${i + 1}: the driver share cannot exceed the surcharge`);
    return { aboveKg, surchargePaise, driverPaise };
  }).sort((a, b) => a.aboveKg - b.aboveKg);
  if (new Set(c.weightTiers.map(t => t.aboveKg)).size !== c.weightTiers.length) failParcel('Weight tiers must start at different weights');
  // Fixed platform handling fee added to every booking.
  c.handlingFeePaise = input.handlingFeePaise === undefined || input.handlingFeePaise === null || input.handlingFeePaise === '' ? 0 : integer(input.handlingFeePaise, 'handling fee');
  // Fare boost: when no rider accepts, the customer may add one of these amounts to the fare.
  c.boostEnabled = input.boostEnabled === true;
  const rawBoosts = input.boostOptionsPaise ?? [];
  if (!Array.isArray(rawBoosts) || rawBoosts.length > 8) failParcel('Provide at most 8 boost amounts');
  c.boostOptionsPaise = [...new Set(rawBoosts.map((v, i) => integer(v, `boost amount ${i + 1}`, 1)))].sort((a, b) => a - b);
  c.boostDriverShareBps = input.boostDriverShareBps === undefined || input.boostDriverShareBps === null || input.boostDriverShareBps === '' ? 10000 : integer(input.boostDriverShareBps, 'driver share of boosts', 0, 10000);
  c.maxBoostPaise = input.maxBoostPaise === undefined || input.maxBoostPaise === null || input.maxBoostPaise === '' ? 0 : integer(input.maxBoostPaise, 'maximum total boost');
  // How long a booking searches before the customer is offered a boost (0 = straight away). Counted
  // again from each boost, so the higher fare gets a fair chance before the next one.
  c.boostAfterSeconds = input.boostAfterSeconds === undefined || input.boostAfterSeconds === null || input.boostAfterSeconds === '' ? 0 : integer(input.boostAfterSeconds, 'wait before offering a boost', 0, 3600);
  if (c.boostEnabled && (!c.boostOptionsPaise.length || c.maxBoostPaise < c.boostOptionsPaise[0])) failParcel('Fare boost needs at least one amount and a maximum total boost of at least the smallest amount');
  // ---- Compliance: extra document types, licence classes and expiry reminders (services/vehicleCompliance.service.js).
  // The legal floor (licence, RC and insurance for motor vehicles) is enforced in code whatever is set here.
  c.compliance = validateComplianceConfig(input.compliance);
  // ---- Pickup & delivery checks: codes on/off, high-value fares, random delivery photos (services/parcelProof.service.js).
  c.proof = validateProofConfig(input.proof);
  // ---- Rider vehicle types: pictures, documents and licence classes for the built-in six, and types the admin adds.
  c.riderVehicleTypes = validateRiderVehicleTypes(input.riderVehicleTypes, c.compliance);
  const riderKeys = [...RIDER_VEHICLE_TYPES, ...c.riderVehicleTypes.filter(t => !t.builtIn).map(t => t.key)];
  // ---- Vehicles (optional). With none, the policy prices one "Doorstep delivery" service as before.
  // Each vehicle has its own capacity, rates and the rider vehicle types allowed to carry it.
  const rawVehicles = input.vehicles ?? [];
  if (!Array.isArray(rawVehicles) || rawVehicles.length > 20) failParcel('Provide at most 20 vehicles');
  const vehicleIds = new Set();
  c.vehicles = rawVehicles.map((v, i) => {
    const label = `Vehicle ${i + 1}`;
    if (!v || typeof v !== 'object' || Array.isArray(v)) failParcel(`Invalid ${label.toLowerCase()}`);
    const id = boundedText(v.id, `${label} code`, 40).toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(id)) failParcel(`${label} code may use only letters, numbers, - and _`);
    if (vehicleIds.has(id)) failParcel(`Vehicle code ${id} is used twice`);
    vehicleIds.add(id);
    const riderVehicleTypes = [...new Set(Array.isArray(v.riderVehicleTypes) ? v.riderVehicleTypes : [])];
    if (!riderVehicleTypes.length || riderVehicleTypes.some(t => !riderKeys.includes(t))) failParcel(`${label}: choose which rider vehicles (${riderKeys.join(', ')}) can carry it`);
    if (!Array.isArray(v.dimensionsCm) || v.dimensionsCm.length !== 3) failParcel(`${label}: length, width and height are required`);
    const vehicle = {
      id, name: boundedText(v.name, `${label} name`, 60),
      description: typeof v.description === 'string' ? v.description.trim().slice(0, 200) : '',
      // Active: bookable when a matching rider is nearby. Inactive: shown greyed out as not available. Hidden: not shown.
      status: parcelVehicleStatus(v), enabled: parcelVehicleStatus(v) !== 'hidden', riderVehicleTypes,
      icon: PARCEL_VEHICLE_ICONS.includes(v.icon) ? v.icon : ({ bicycle: 'bike', bike: 'bike', auto: 'auto', car: 'car', van: 'van', truck: 'truck' })[riderVehicleTypes[0]],
      maxWeightKg: positive(v.maxWeightKg, `${label} capacity`, 50000),
      dimensionsCm: v.dimensionsCm.map(n => positive(n, `${label} size`, 1000)),
      includedKm: v.includedKm === undefined || v.includedKm === null || v.includedKm === '' ? 0 : nonNegative(v.includedKm, `${label} included kilometres`, c.maxRouteKm),
    };
    for (const [k, min] of [['basePaise', 0], ['perKmPaise', 0], ['minimumPaise', 1], ['driverBasePaise', 0], ['driverPerKmPaise', 0]]) vehicle[k] = integer(v[k], `${label} ${k}`, min);
    // Optional per-vehicle waiting and cancellation charges (blank = the policy's own values).
    for (const [k, name, max] of [['freeWaitMinutes', 'free waiting minutes', 240], ['waitPerMinutePaise', 'waiting charge per minute', 100000], ['waitCapPaise', 'highest waiting charge', MAX_CHECKOUT_PAISE], ['dryRunFeePaise', 'cancellation (dry run) fee', MAX_CHECKOUT_PAISE]])
      if (!blankValue(v[k])) vehicle[k] = integer(v[k], `${label} ${name}`, 0, max);
    if (vehicle.minimumPaise > c.maximumPaise || vehicle.driverBasePaise > c.maximumPaise) failParcel(`${label}: fares must stay within the highest delivery fee`);
    Object.assign(vehicle, vehicleCategoryFields(v, c, label));
    return vehicle;
  });
  if (c.vehicles.length && !c.vehicles.some(v => v.status === 'active')) failParcel('Make at least one vehicle active');
  // Customer cancellation: instant while no rider has accepted (default), or always admin-reviewed.
  if (![undefined, 'instant_before_assignment', 'admin_review'].includes(input.customerCancel)) failParcel('Unsupported customer cancellation setting');
  c.customerCancel = input.customerCancel || 'instant_before_assignment';
  // How long a booking may wait in the admin queue ("We're arranging your pickup") before it is cancelled
  // automatically and any payment refunded to the customer's wallet. 0 turns auto-cancel off.
  c.adminQueueSeconds = input.adminQueueSeconds === undefined || input.adminQueueSeconds === null || input.adminQueueSeconds === ''
    ? PARCEL_ADMIN_QUEUE_DEFAULT_SECONDS : integer(input.adminQueueSeconds, 'adminQueueSeconds', 0, 86400);
  if (c.adminQueueSeconds > 0 && c.adminQueueSeconds < 300) failParcel('Auto-cancel waiting time must be at least 5 minutes, or 0 to turn it off');
  // Waiting, cancellation (dry run) and parking charges, and the rules for riders who cancel. Both are
  // off on older policies, which keep working exactly as before (services/parcelCharges.service.js).
  c.charges = parcelChargesConfig(input.charges);
  c.riderRules = parcelRiderRulesConfig(input.riderRules);
  // Supported initial policy combinations are intentionally explicit.
  if (input.taxTreatment !== 'inclusive' || !['none', 'weight', undefined].includes(input.surcharges) || input.cancellationMode !== 'admin_review' || input.failureMode !== 'admin_review' || !['pickup', 'delivery', 'customer_choice'].includes(input.cashCollectionPoint) || input.partialCash !== false || typeof input.payDriverEnabled !== 'boolean') failParcel('Unsupported policy: require inclusive approved taxes, no surcharges, admin review, an approved cash collection point and exact cash');
  Object.assign(c, { taxTreatment: 'inclusive', surcharges: c.weightTiers.length ? 'weight' : 'none', cancellationMode: 'admin_review', failureMode: 'admin_review', cashCollectionPoint: input.cashCollectionPoint, partialCash: false, payDriverEnabled: input.payDriverEnabled });
  c.taxRateBps = integer(input.taxRateBps, 'explicit inclusive tax rate in basis points', 0, 10000);
  c.payDriverCategories = strings(input.payDriverCategories, 'pay-driver categories');
  if (c.payDriverCategories.some(x => !c.categories.includes(x)) || c.minimumPaise > c.maximumPaise || c.driverBasePaise > c.maximumPaise) failParcel('Inconsistent fare or category policy');
  if (c.maxActiveTasks !== 1 || c.categories.some(x => c.prohibitedItems.includes(x))) failParcel('Initial parcel policy requires exclusive single-task custody and disjoint allowed/prohibited categories');
  return c;
}
const blankValue = v => v === undefined || v === null || v === '';
const uploadedPicture = (value, label) => {
  if (typeof value !== 'string' || !value.trim()) return '';
  const url = value.trim();
  if (url.length > 500 || !/^(https?:\/\/|\/uploads\/)/.test(url)) failParcel(`${label}: the picture must be an uploaded image`);
  return url;
};
/**
 * Rider vehicle types (utils/riderVehicles.js). A built-in key keeps its fixed rules and may only carry a picture,
 * documents and licence classes. An added type has a name, an optional picture, a motor-vehicle switch (RC and
 * insurance), a licence switch (on by default; off for non-motor types), documents, licence classes, Quick and
 * normal shop-order switches (off by default) and open/closed for new registrations. At most 30 added types.
 */
export function validateRiderVehicleTypes(input, compliance) {
  const rows = input ?? [];
  if (!Array.isArray(rows) || rows.filter(t => !RIDER_VEHICLE_TYPES.includes(String(t?.key || '').trim().toLowerCase())).length > 30 || rows.length > RIDER_VEHICLE_TYPES.length + 30) failParcel('Provide at most 30 added rider vehicle types');
  const seen = new Set(), names = new Set(Object.values({ bicycle: 'bicycle', bike: 'bike', auto: 'auto', car: 'car', van: 'van', truck: 'mini truck' }));
  return rows.map((t, i) => {
    if (!t || typeof t !== 'object' || Array.isArray(t)) failParcel(`Invalid rider vehicle type ${i + 1}`);
    const key = String(t.key || '').trim().toLowerCase();
    const label = `Rider vehicle type ${RIDER_VEHICLE_TYPES.includes(key) ? key : (typeof t.name === 'string' && t.name.trim()) || i + 1}`;
    if (!RIDER_VEHICLE_KEY.test(key)) failParcel(`${label}: the code may use only letters, numbers, - and _`);
    if (seen.has(key)) failParcel(`Rider vehicle type code ${key} is used twice`);
    seen.add(key);
    const docs = validateVehicleCompliance(t, compliance, label);
    const imageUrl = uploadedPicture(t.imageUrl, label);
    if (RIDER_VEHICLE_TYPES.includes(key)) return { key, builtIn: true, ...(imageUrl ? { imageUrl } : {}), ...docs };
    const name = boundedText(t.name, `${label} name`, 40);
    if (names.has(name.toLowerCase())) failParcel(`${label}: another rider vehicle type is already called ${name}`);
    names.add(name.toLowerCase());
    const motor = t.motor !== false;
    return {
      key, name, builtIn: false, motor, licenceRequired: motor && t.licenceRequired !== false,
      quickOrders: t.quickOrders === true, normalOrders: t.normalOrders === true,
      status: t.status === 'closed' ? 'closed' : 'open', ...(imageUrl ? { imageUrl } : {}),
      ...(PARCEL_VEHICLE_ICONS.includes(t.icon) ? { icon: t.icon } : {}), ...docs,
    };
  });
}
export const PARCEL_BOOKING_FIELD_TYPES = ['checkbox', 'select', 'text', 'number'];
/**
 * Everything else a vehicle category carries, all optional so older policies are unchanged: classification and
 * picture, which goods and service areas it serves, its own longest route, a per-kg charge, booking questions
 * (with optional charges, e.g. loading/unloading help) and the documents and licence classes its riders need.
 */
function vehicleCategoryFields(v, c, label) {
  const out = {};
  const str = (k, max) => { if (typeof v[k] === 'string' && v[k].trim()) out[k] = v[k].trim().slice(0, max); };
  str('classification', 80); str('intendedUsage', 300);
  const imageUrl = uploadedPicture(v.imageUrl, label);
  if (imageUrl) out.imageUrl = imageUrl;
  if (!blankValue(v.sortOrder)) out.sortOrder = integer(Number(v.sortOrder), `${label} display order`, 0, 999);
  const allowedCategories = [...new Set(Array.isArray(v.allowedCategories) ? v.allowedCategories : [])];
  if (allowedCategories.some(x => !c.categories.includes(x))) failParcel(`${label}: goods it carries must come from the allowed categories`);
  if (allowedCategories.length) out.allowedCategories = allowedCategories;
  const areaNames = [...new Set(Array.isArray(v.areaNames) ? v.areaNames : [])];
  if (areaNames.some(x => !c.areas.some(a => a.name === x))) failParcel(`${label}: service areas must come from the policy's service areas`);
  if (areaNames.length) out.areaNames = areaNames;
  if (!blankValue(v.maxRouteKm)) out.maxRouteKm = positive(Number(v.maxRouteKm), `${label} longest route`, c.maxRouteKm);
  if (!blankValue(v.perKgPaise) || !blankValue(v.driverPerKgPaise)) {
    out.perKgPaise = integer(blankValue(v.perKgPaise) ? 0 : v.perKgPaise, `${label} charge per kg`);
    out.driverPerKgPaise = integer(blankValue(v.driverPerKgPaise) ? 0 : v.driverPerKgPaise, `${label} driver earning per kg`);
    if (out.driverPerKgPaise > out.perKgPaise) failParcel(`${label}: driver earning per kg cannot be more than the charge per kg`);
    out.includedKg = blankValue(v.includedKg) ? 0 : nonNegative(Number(v.includedKg), `${label} kg included`, v.maxWeightKg);
  }
  const rawFields = v.bookingFields ?? [];
  if (!Array.isArray(rawFields) || rawFields.length > 10) failParcel(`${label}: at most 10 booking questions`);
  const keys = new Set();
  const fields = rawFields.map((f, i) => {
    const fl = `${label} question ${i + 1}`;
    if (!f || typeof f !== 'object') failParcel(`Invalid ${fl.toLowerCase()}`);
    const key = boundedText(f.key, `${fl} code`, 40).toLowerCase();
    if (!/^[a-z0-9][a-z0-9_]{0,39}$/.test(key) || keys.has(key)) failParcel(`${fl}: code must be unique and use letters, numbers or _`);
    keys.add(key);
    if (!PARCEL_BOOKING_FIELD_TYPES.includes(f.type)) failParcel(`${fl}: choose a type (${PARCEL_BOOKING_FIELD_TYPES.join(', ')})`);
    const field = { key, label: boundedText(f.label, `${fl} label`, 80), type: f.type, required: f.required === true, help: typeof f.help === 'string' ? f.help.trim().slice(0, 200) : '' };
    const fee = (x, n) => {
      const feePaise = blankValue(x.feePaise) ? 0 : integer(x.feePaise, `${n} charge`), driverPaise = blankValue(x.driverPaise) ? 0 : integer(x.driverPaise, `${n} driver share`);
      if (driverPaise > feePaise) failParcel(`${n}: the driver share cannot exceed the charge`);
      return { feePaise, driverPaise };
    };
    if (f.type === 'checkbox') Object.assign(field, fee(f, fl));
    if (f.type === 'select') {
      if (!Array.isArray(f.options) || !f.options.length || f.options.length > 10) failParcel(`${fl}: add 1 to 10 choices`);
      const values = new Set();
      field.options = f.options.map((o, j) => {
        const value = boundedText(o?.value || o?.label, `${fl} choice ${j + 1}`, 60);
        if (values.has(value)) failParcel(`${fl}: choices must differ`);
        values.add(value);
        return { value, label: boundedText(o.label || value, `${fl} choice ${j + 1} label`, 80), ...fee(o, `${fl} choice ${j + 1}`) };
      });
    }
    if (f.type === 'number') {
      field.min = blankValue(f.min) ? 0 : Number(f.min); field.max = blankValue(f.max) ? 100000 : Number(f.max);
      if (!Number.isFinite(field.min) || !Number.isFinite(field.max) || field.min > field.max) failParcel(`${fl}: invalid number range`);
    }
    return field;
  });
  if (fields.length) out.bookingFields = fields;
  Object.assign(out, validateVehicleCompliance(v, c.compliance, label));
  return out;
}
/** Why a vehicle cannot serve this booking (goods, area or route), or null. The customer sees it as unavailable. */
export function parcelVehicleRestriction(details, v, c, distance, routeKm) {
  if (v.allowedCategories?.length && !v.allowedCategories.includes(details.category)) return 'goods_not_allowed';
  if (v.areaNames?.length) {
    const areas = c.areas.filter(a => v.areaNames.includes(a.name));
    const inside = p => areas.some(a => a.pincodes.includes(p.pincode) && distance(a, p) <= a.radiusKm);
    if (!inside(details.pickup) || !inside(details.dropoff)) return 'area_not_served';
  }
  if (v.maxRouteKm && Number.isFinite(routeKm) && routeKm > v.maxRouteKm) return 'route_too_long';
  return null;
}
/**
 * The customer's answers to a vehicle's booking questions, checked, with the charges they add.
 * Older apps send none: optional questions then stay unanswered (a required one is refused with its label).
 */
export function parcelBookingExtras(vehicle, input) {
  const fields = vehicle?.bookingFields || [];
  if (input !== undefined && input !== null && (typeof input !== 'object' || Array.isArray(input))) failParcel('Invalid booking details');
  const given = input || {};
  const unknown = Object.keys(given).find(k => !fields.some(f => f.key === k));
  if (unknown) failParcel('Unknown booking detail: ' + unknown);
  const answers = [], lines = [];
  for (const f of fields) {
    const raw = given[f.key];
    const empty = raw === undefined || raw === null || raw === '' || (f.type === 'checkbox' && raw !== true);
    if (empty) { if (f.required) failParcel(`${f.type === 'checkbox' ? 'Please confirm' : 'Please answer'}: ${f.label}`); continue; }
    if (f.type === 'checkbox') {
      answers.push({ key: f.key, label: f.label, value: true });
      if (f.feePaise) lines.push({ key: f.key, label: f.label, feePaise: f.feePaise, driverPaise: f.driverPaise || 0 });
    } else if (f.type === 'select') {
      const o = f.options.find(x => x.value === raw);
      if (!o) failParcel(`Choose an option for: ${f.label}`);
      answers.push({ key: f.key, label: f.label, value: o.value, display: o.label });
      if (o.feePaise) lines.push({ key: f.key, label: `${f.label}: ${o.label}`, feePaise: o.feePaise, driverPaise: o.driverPaise || 0 });
    } else if (f.type === 'number') {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < f.min || n > f.max) failParcel(`${f.label} must be between ${f.min} and ${f.max}`);
      answers.push({ key: f.key, label: f.label, value: n });
    } else answers.push({ key: f.key, label: f.label, value: boundedText(String(raw), f.label, 300) });
  }
  return { answers, lines, feePaise: lines.reduce((n, l) => n + l.feePaise, 0), driverPaise: lines.reduce((n, l) => n + l.driverPaise, 0) };
}
/** A frozen fare with booking-question charges added (GST stays included; total = GST + driver + platform). */
export function parcelPricingWithExtras(pricing, extras) {
  if (!extras?.feePaise) return pricing;
  const c = pricing.policy, totalPaise = pricing.totalPaise + extras.feePaise, driverPaise = pricing.driverPaise + extras.driverPaise;
  const taxPaise = Math.round(totalPaise * c.taxRateBps / (10000 + c.taxRateBps));
  if (!Number.isSafeInteger(totalPaise) || totalPaise > c.maximumPaise || driverPaise > totalPaise - taxPaise) failParcel('The fare with the extras you chose is above the highest delivery fee', 409);
  return { ...pricing, totalPaise, driverPaise, taxPaise, platformPaise: totalPaise - taxPaise - driverPaise, extrasPaise: extras.feePaise, extras: extras.lines };
}
// Suggested starting values, shown in the admin editor. Turned on only by the admin.
export const PARCEL_CHARGE_DEFAULTS = Object.freeze({ enabled: false, arrivalRadiusMetres: 200, freeWaitMinutes: 5, waitPerMinutePaise: 200, waitCapPaise: 6000, dryRunFeePaise: 3000, driverShareBps: 8000, parkingEnabled: true, parkingAutoApprovePaise: 5000, parkingMaxPaise: 50000 });
export const PARCEL_RIDER_RULE_DEFAULTS = Object.freeze({ enabled: false, strikeWindowDays: 7, warnAt: 3, suspendDayAt: 5, suspendWeekAt: 8, reviewAt: 10, fraudWatchMinutes: 60, fraudDropRadiusMetres: 300 });
function parcelChargesConfig(x) {
  if (blankValue(x)) return { enabled: false };
  if (typeof x !== 'object' || Array.isArray(x)) failParcel('Invalid waiting and cancellation charges');
  const d = PARCEL_CHARGE_DEFAULTS, val = (k, label, min, max) => blankValue(x[k]) ? d[k] : integer(x[k], label, min, max);
  const c = {
    enabled: x.enabled === true,
    arrivalRadiusMetres: val('arrivalRadiusMetres', 'arrival distance (metres)', 50, 2000),
    freeWaitMinutes: val('freeWaitMinutes', 'free waiting minutes', 0, 240),
    waitPerMinutePaise: val('waitPerMinutePaise', 'waiting charge per minute', 0, 100000),
    waitCapPaise: val('waitCapPaise', 'highest waiting charge', 0, MAX_CHECKOUT_PAISE),
    dryRunFeePaise: val('dryRunFeePaise', 'cancellation (dry run) fee', 0, MAX_CHECKOUT_PAISE),
    driverShareBps: val('driverShareBps', 'rider share of waiting and cancellation charges', 0, 10000),
    parkingEnabled: x.parkingEnabled !== false,
    parkingAutoApprovePaise: val('parkingAutoApprovePaise', 'parking amount approved without asking', 0, MAX_CHECKOUT_PAISE),
    parkingMaxPaise: val('parkingMaxPaise', 'highest parking charge', 0, MAX_CHECKOUT_PAISE),
  };
  if (c.parkingAutoApprovePaise > c.parkingMaxPaise) failParcel('Parking approved without asking cannot be more than the highest parking charge');
  return c;
}
function parcelRiderRulesConfig(x) {
  if (blankValue(x)) return { enabled: false };
  if (typeof x !== 'object' || Array.isArray(x)) failParcel('Invalid rider cancellation rules');
  const d = PARCEL_RIDER_RULE_DEFAULTS, val = (k, label, min, max) => blankValue(x[k]) ? d[k] : integer(x[k], label, min, max);
  const r = {
    enabled: x.enabled === true,
    strikeWindowDays: val('strikeWindowDays', 'days counted for cancellations', 1, 90),
    warnAt: val('warnAt', 'cancellations before a warning', 1, 100),
    suspendDayAt: val('suspendDayAt', 'cancellations before a 24-hour suspension', 1, 100),
    suspendWeekAt: val('suspendWeekAt', 'cancellations before a 7-day suspension', 1, 100),
    reviewAt: val('reviewAt', 'cancellations before admin review', 1, 100),
    fraudWatchMinutes: val('fraudWatchMinutes', 'minutes a rider is watched after a cancellation', 10, 720),
    fraudDropRadiusMetres: val('fraudDropRadiusMetres', 'distance from the drop point that counts as going there', 50, 5000),
  };
  if (!(r.warnAt < r.suspendDayAt && r.suspendDayAt < r.suspendWeekAt && r.suspendWeekAt <= r.reviewAt)) failParcel('Rider cancellation steps must go up: warning, then 24-hour suspension, then 7-day suspension, then admin review');
  return r;
}
export function coordinate(n, max) { if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > max) failParcel('Valid map coordinates required'); return n; }
export const parcelCashCollectionPoints = config => config?.cashCollectionPoint === 'customer_choice' ? ['pickup', 'delivery'] : [config?.cashCollectionPoint === 'pickup' ? 'pickup' : 'delivery'];
function positive(n, label, max) { if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > max) failParcel(`Invalid ${label}`); return n; }
function nonNegative(n, label, max) { if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > max) failParcel(`Invalid ${label}`); return n; }
export async function currentParcelPolicy(session) {
  const q = ParcelPolicy.findById('parcel');
  const p = await (session ? q.session(session) : q);
  if (!p || new Date(p.config.effectiveAt) > new Date()) failParcel('An effective approved parcel policy is required', 409);
  return p;
}
export function validateParcelDetails(input, c, distance) {
  const address = (a = {}, label) => {
    if (!a || typeof a !== 'object' || Array.isArray(a)) failParcel('Complete address required');
    const v = { address: boundedText(a.address, 'Address'), name: boundedText(a.name, 'Contact name', 100), phone: boundedText(a.phone, 'Phone', 20), pincode: boundedText(a.pincode, 'Pincode', 6), lat: coordinate(a.lat, 90), lng: coordinate(a.lng, 180) };
    const place = label === 'Pickup' ? 'pickup' : 'drop';
    if (!/^\d{6}$/.test(v.pincode)) failParcel(`Please enter a valid 6-digit pincode for the ${place} address.`);
    if (!/^\+?[1-9]\d{9,14}$/.test(v.phone)) failParcel(`Please enter a valid mobile number for the ${place} contact.`);
    const matchingAreas = c.areas.filter(x => x.pincodes.includes(v.pincode));
    // Shown to customers as-is: say plainly what is wrong and what to do next.
    if (!matchingAreas.length) failParcel(`Sorry, parcel delivery is not available at pincode ${v.pincode} yet. Please choose a different ${place} location.`);
    if (!matchingAreas.some(x => distance(x, v) <= x.radiusKm)) failParcel(`Sorry, this ${place} location is a little outside our parcel delivery area for pincode ${v.pincode}. Please move the map pin to the exact address or choose a nearby location.`);
    return v;
  };
  if (!c.categories.includes(input.category) || input.acceptRestrictions !== true) failParcel('Select an approved category and accept parcel restrictions');
  const instructions = typeof input.instructions === 'string' ? input.instructions.trim().slice(0, 500) : '';
  // Goods must fit a vehicle that can actually be booked (inactive vehicles are only shown).
  const vehicles = parcelBookableVehicles(c);
  if (vehicles.length) {
    // Vehicle bookings: goods default to "<category>, up to the vehicle's capacity, in the vehicle's
    // load space". A stated weight or size must fit at least one vehicle; the chosen one is checked at booking.
    const blank = v => v === undefined || v === null || v === '';
    const weightKg = blank(input.weightKg) ? null : positive(input.weightKg, 'weight', Math.max(...vehicles.map(v => v.maxWeightKg)));
    const dimensions = blank(input.dimensions) ? null : input.dimensions;
    if (dimensions && (!Array.isArray(dimensions) || dimensions.length !== 3)) failParcel('Three dimensions required');
    const packages = blank(input.packages) ? 1 : integer(input.packages, 'number of packages', 1, 99);
    const described = typeof input.description === 'string' && !!input.description.trim();
    const description = described ? boundedText(input.description, 'Parcel description') : input.category;
    return { pickup: address(input.pickup, 'Pickup'), dropoff: address(input.dropoff, 'Drop'), category: input.category, description, weightKg, ...(dimensions ? { dimensions: dimensions.map(n => positive(n, 'dimension', 1000)) } : {}), packages, instructions, acceptRestrictions: true,
      // What the customer actually told us. The booking fills a blank weight with the vehicle's limit (for pricing and
      // rider checks) and a blank description with the category; screens show those as "Up to N kg" / nothing.
      weightStated: weightKg != null, descriptionStated: described };
  }
  const dimensions = input.dimensions;
  if (!Array.isArray(dimensions) || dimensions.length !== 3) failParcel('Three dimensions required');
  return { pickup: address(input.pickup, 'Pickup'), dropoff: address(input.dropoff, 'Drop'), category: input.category, description: boundedText(input.description, 'Parcel description'), weightKg: positive(input.weightKg, 'weight', c.maxWeightKg), dimensions: dimensions.map(n => positive(n, 'dimension', c.maxDimensionCm)), instructions, acceptRestrictions: true };
}
/** Whether goods described in quote details fit a vehicle. */
export function parcelVehicleFits(details, v) {
  if (details.weightKg != null && details.weightKg > v.maxWeightKg) return false;
  if (details.dimensions) {
    const goods = [...details.dimensions].sort((a, b) => b - a), space = [...v.dimensionsCm].sort((a, b) => b - a);
    if (goods.some((n, i) => n > space[i])) return false;
  }
  return true;
}
/**
 * Splits a route into charged distance bands from the admin's settings:
 * the starting fee covers `includedKm`, each slab covers up to its `upToKm` at its
 * own customer/driver rate, and anything beyond the last slab uses the standard
 * per-km rates. Returns the bands in metres (whole metres, no rounding loss).
 */
export function parcelDistanceBands(metres, c) {
  const includedMetres = Math.round((c.includedKm || 0) * 1000);
  const bands = [];
  let from = includedMetres;
  for (const slab of c.distanceSlabs || []) {
    const to = Math.round(slab.upToKm * 1000);
    if (metres > from) bands.push({ fromKm: from / 1000, toKm: Math.min(metres, to) / 1000, metres: Math.min(metres, to) - from, perKmPaise: slab.perKmPaise, driverPerKmPaise: slab.driverPerKmPaise });
    from = to;
  }
  if (metres > from) bands.push({ fromKm: from / 1000, toKm: metres / 1000, metres: metres - from, perKmPaise: c.perKmPaise, driverPerKmPaise: c.driverPerKmPaise });
  return bands;
}
/** The weight tier for a parcel: the highest tier the weight exceeds, or none. */
export const parcelWeightTier = (weightKg, c) => (c.weightTiers || []).filter(t => Number(weightKg) > t.aboveKg).sort((a, b) => b.aboveKg - a.aboveKg)[0] || null;

/** Vehicles customers can choose now. Empty means the legacy single service. */
// Vehicles customers see (active and inactive); only active ones can be booked.
export const parcelVehicles = c => sortVehicles((c?.vehicles || []).filter(v => parcelVehicleStatus(v) !== 'hidden'));
// The admin's display order first; vehicles without one keep their list order, after those with one.
const sortVehicles = list => list.map((v, i) => [v, i]).sort(([a, i], [b, j]) => (a.sortOrder ?? 1000 + i) - (b.sortOrder ?? 1000 + j)).map(([v]) => v);
export const parcelBookableVehicles = c => (c?.vehicles || []).filter(v => parcelVehicleStatus(v) === 'active');
/**
 * The policy as it applies to one vehicle: the vehicle's own flat rates and capacity.
 * Distance slabs and weight tiers belong to the single-service policy; a vehicle's
 * price already reflects what it can carry.
 */
export function parcelVehicleConfig(c, v) {
  return {
    ...c, basePaise: v.basePaise, perKmPaise: v.perKmPaise, minimumPaise: v.minimumPaise, driverBasePaise: v.driverBasePaise, driverPerKmPaise: v.driverPerKmPaise,
    includedKm: v.includedKm || 0, distanceSlabs: [], weightTiers: [], maxWeightKg: v.maxWeightKg, maxDimensionCm: Math.max(...v.dimensionsCm),
    perKgPaise: v.perKgPaise || 0, driverPerKgPaise: v.driverPerKgPaise || 0, includedKg: v.includedKg || 0
  };
}
/** What a booking records about its vehicle (frozen with the booking). */
export const parcelVehicleSnapshot = v => ({ id: v.id, name: v.name, icon: v.icon, riderVehicleTypes: [...v.riderVehicleTypes], maxWeightKg: v.maxWeightKg, dimensionsCm: [...v.dimensionsCm],
  ...(v.classification ? { classification: v.classification } : {}), ...(v.imageUrl ? { imageUrl: v.imageUrl } : {}),
  // What riders need to carry it, checked at offer, acceptance and admin assignment.
  requiredDocuments: [...(v.requiredDocuments || [])], licenceClasses: [...(v.licenceClasses || [])] });
/**
 * Customer fare and driver earning, entirely from the admin's policy:
 *   customer = max(minimum, starting fee + slab distance charges + weight surcharge + handling fee)
 *   driver   = starting driver earning + slab driver rates + weight-tier driver share
 * GST is included in the customer fare. Older policies (no included km, slabs, tiers or
 * handling fee) produce exactly the previous figures.
 */
export function parcelFare(distanceKm, p, details = {}, vehicle) {
  if (!Number.isFinite(distanceKm) || distanceKm <= 0) failParcel('We could not measure this route. Check the pickup and drop pins and try again', 409);
  if (distanceKm > p.config.maxRouteKm) failParcel(`This route is ${Math.ceil(distanceKm * 10) / 10} km by road. Parcels can be sent up to ${p.config.maxRouteKm} km`, 409);
  const c = vehicle ? parcelVehicleConfig(p.config, vehicle) : p.config, metres = Math.ceil(distanceKm * 1000);
  const bands = parcelDistanceBands(metres, c);
  // One rounding per side (up to the paisa), so a single-band policy equals the old formula.
  const distanceFee = Math.ceil(bands.reduce((sum, b) => sum + b.metres * b.perKmPaise, 0) / 1000);
  const driverDistance = Math.ceil(bands.reduce((sum, b) => sum + b.metres * b.driverPerKmPaise, 0) / 1000);
  const tier = parcelWeightTier(details.weightKg, c);
  // Vehicle per-kg charge on the weight above the kg included. A blank weight means "up to the vehicle's capacity".
  const chargeableKg = c.perKgPaise || c.driverPerKgPaise ? Math.max(0, Math.ceil((details.weightKg ?? c.maxWeightKg) - (c.includedKg || 0))) : 0;
  const perKgChargePaise = chargeableKg * (c.perKgPaise || 0), perKgDriverPaise = chargeableKg * (c.driverPerKgPaise || 0);
  const weightSurchargePaise = (tier?.surchargePaise || 0) + perKgChargePaise;
  const handlingFeePaise = c.handlingFeePaise || 0;
  const totalPaise = Math.max(c.minimumPaise, c.basePaise + distanceFee + weightSurchargePaise + handlingFeePaise);
  const driverPaise = c.driverBasePaise + driverDistance + (tier?.driverPaise || 0) + perKgDriverPaise;
  const taxPaise = Math.round(totalPaise * c.taxRateBps / (10000 + c.taxRateBps));
  if (!Number.isSafeInteger(totalPaise) || totalPaise > c.maximumPaise || driverPaise > totalPaise - taxPaise) failParcel('Fare or earning exceeds approved limits', 409);
  return {
    policyVersion: p.version, policy: structuredClone(p.config), distanceMetres: metres, basePaise: c.basePaise, distancePaise: distanceFee,
    weightSurchargePaise, handlingFeePaise, includedKm: c.includedKm || 0, ...(chargeableKg ? { chargeableKg, perKgPaise: c.perKgPaise || 0 } : {}),
    bands: bands.map(b => ({ fromKm: b.fromKm, toKm: b.toKm, perKmPaise: b.perKmPaise })),
    totalPaise, taxPaise, driverPaise, platformPaise: totalPaise - taxPaise - driverPaise, currency: 'INR'
  };
}
/**
 * A fare after the customer adds `amountPaise` as a boost. The rider receives the
 * admin's share of it (frozen with the booking's policy); GST stays included in the
 * fare, and customer total = GST + rider + platform always holds.
 */
export function boostedParcelPricing(pricing, amountPaise) {
  const c = pricing.policy;
  const totalPaise = pricing.totalPaise + amountPaise;
  const driverBoostPaise = Math.floor(amountPaise * (c.boostDriverShareBps ?? 10000) / 10000);
  const driverPaise = pricing.driverPaise + driverBoostPaise;
  const taxPaise = Math.round(totalPaise * c.taxRateBps / (10000 + c.taxRateBps));
  if (!Number.isSafeInteger(totalPaise) || totalPaise > MAX_CHECKOUT_PAISE || driverPaise > totalPaise - taxPaise) failParcel('Boosted fare exceeds approved limits', 409);
  return { totalPaise, driverPaise, taxPaise, platformPaise: totalPaise - taxPaise - driverPaise, driverBoostPaise, boostPaise: (pricing.boostPaise || 0) + amountPaise };
}
export function parcelSettlementBlockers(b) {
  const reasons = ['parcel_payout_adapter_not_release_approved'];
  if (b.status !== 'delivered') reasons.push('delivery_not_verified');
  if (b.paymentMethod === 'online' && !b.finance.bankEvidence) reasons.push('gateway_bank_settlement_unreconciled');
  if (b.paymentMethod === 'pay_driver' && b.cash.status !== 'reconciled') reasons.push('cash_deposit_unreconciled');
  if (b.finance.dispute || b.cancellation || b.exception?.status === 'admin_review') reasons.push('operational_or_financial_review');
  if (b.finance.refundStatus && b.finance.refundStatus !== 'confirmed') reasons.push('refund_unresolved');
  return reasons;
}
// A financial review must never become a dispatch or proof bypass after an
// operational cancellation/exception is rejected or retried.
export const parcelOperationalHold = b => Boolean(b.finance?.dispute
  || b.finance?.gatewayDisputes?.length
  || (b.finance?.refundStatus && b.finance.refundStatus !== 'none')
  || b.finance?.refundedPaise > 0);
