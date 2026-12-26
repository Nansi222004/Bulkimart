import { reviewUserIds } from '../models/_reviewAccounts.js';
import crypto from 'node:crypto';
import { httpError } from '../utils/response.js';
const parcelMoneyText = paise => '₹' + (paise / 100).toFixed(2);
import Parcel from '../models/ParcelDelivery.js';
import Quote from '../models/ParcelQuote.js';
import Policy from '../models/ParcelPolicy.js';
import Partner from '../models/DeliveryPartner.js';
import User from '../models/User.js';
import Media from '../models/Media.js';
import { financialTransaction } from './financeSafety.service.js';
import { parcelCashToWallet, parcelEarningToWallet } from './riderWallet.service.js';
import { postLedgerEntry } from './sellerLedger.service.js';
import { getRoute } from './maps.service.js';
import { pinWarnings } from './pinCheck.service.js';
import { distanceKm } from '../utils/geo.js';
import { customerRatingWindow, parcelFinishedAt } from './customerRating.service.js';
import { parcelArrival, stopParcelWaiting, parcelWaiting, parcelCollectionStop, settleParcelCharges, parcelCancellationCharge, cancelParcelWithCharge, addParcelParking, riderCancelParcel, startParcelFraudWatch, assertParcelCustomerCanBook, parcelChargesView, riderSuspended, parcelCollectNowPaise } from './parcelCharges.service.js';
import { currentParcelPolicy, validateParcelDetails, parcelFare, requireParcel, failParcel, boundedText, integer, parcelSettlementBlockers, parcelOperationalHold, parcelCashCollectionPoints, boostedParcelPricing, parcelVehicles, parcelVehicleStatus, parcelVehicleFits, parcelVehicleSnapshot, parcelVehicleRestriction, parcelBookingExtras, parcelPricingWithExtras, PARCEL_ADMIN_QUEUE_DEFAULT_SECONDS, effectiveParcelConfig } from './parcelPolicy.service.js';
import { complianceEnforced, complianceIneligibility, riderDocumentsByPartner } from './vehicleCompliance.service.js';
import { parcelProofPlan, parcelProofView } from './parcelProof.service.js';
import { parcelRiderPhoto } from './parcelCharges.service.js';
export const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Customers may cancel only until the rider has collected the parcel. After pickup,
// problems go through the rider's help request and the admin review queue instead.
export const parcelCustomerCanCancel = b => !['delivered','cancelled','cancellation_review','picked_up','in_transit','arrived_at_dropoff'].includes(b.status) && !b.proof?.pickup?.verifiedAt;
// Before any rider accepts, a customer cancellation takes effect at once (unless the policy
// frozen with the booking asks for admin review of every cancellation).
export const parcelInstantCancel = b => (b.pricing?.policy?.customerCancel || 'instant_before_assignment') === 'instant_before_assignment'
  && ['payment_pending','payment_failed','searching_for_driver','needs_admin_assignment'].includes(b.status) && !b.partnerId && !b.cancellation;
export const parcelKey = key => { if (typeof key !== 'string' || !/^[a-zA-Z0-9-]{16,100}$/.test(key)) failParcel('Valid idempotency key required'); return key; };
export function parcelEvent(b, actor, action, status = b.status, reason = '') {
  b.status = status; b.history.push({ status, action, actorId: actor.id, actorType: actor.type, at: new Date(), reason });
}
export function touchParcel(b) { for (const k of ['assignment','proof','finance','cash','cancellation','exception','arrival','charges','evidence','fraudWatches','fraud']) b.markModified(k); }
export function parcelVersion(b, version) { if (!Number.isSafeInteger(version) || b.__v !== version) failParcel('Booking changed; refresh before continuing',409); }
export async function ownedParcel(id, customerId, session) {
  const b = await Parcel.findOne({ _id:id, customerId }).session(session || null);
  if (!b) failParcel('Booking not found',404); return b;
}
export async function postParcel(b, key, account, direction, paise, session, bucket = 'held') {
  if (!['parcel_collections','parcel_cash_custody','parcel_driver_payable','parcel_revenue','tax_liability'].includes(account) || bucket!=='held') failParcel('Parcel accounting requires approved held parcel accounts',409);
  if (!paise) return;
  integer(paise,'posting',1);
  await postLedgerEntry({ idempotencyKey:`PARCEL:${b._id}:${key}`, parcelDeliveryId:b._id, partnerId: account === 'parcel_driver_payable' || account === 'parcel_cash_custody' ? b.partnerId : undefined, paymentId:b.paymentId,
    account, type: direction === 'debit' ? 'reversal' : 'adjustment', direction, bucket, amount:paise/100, reference:b.reference, description:`Parcel ${key}`, metadata:{ policyVersion:b.pricing.policyVersion, amountPaise:paise } },{ session });
}
/**
 * Live availability per vehicle: minutes for the nearest on-duty rider with a matching vehicle to reach the
 * pickup, or null when no such rider is within the assignment radius with a fresh location right now
 * (the customer then sees that vehicle as "Not available right now" and cannot book it).
 */
export async function parcelVehicleEtas(policy, pickup, vehicles, weightKg = null) {
  const delta = policy.assignmentRadiusKm / 111, cos = Math.max(.1, Math.cos(pickup.lat * Math.PI / 180));
  const riders = await Partner.find({ status:'approved', isAvailable:true, userId:{ $nin:await reviewUserIds() }, 'parcelReservation.bookingId':{ $exists:false },
    'currentLocation.updatedAt':{ $gte:new Date(Date.now() - policy.locationMaxAgeSeconds * 1000) },
    'currentLocation.lat':{ $gte:pickup.lat - delta, $lte:pickup.lat + delta }, 'currentLocation.lng':{ $gte:pickup.lng - delta / cos, $lte:pickup.lng + delta / cos } })
    .select('vehicleType vehicleNo drivingLicense currentLocation').limit(200).lean();
  // Only riders whose documents qualify for the vehicle count (the same check dispatch makes).
  const enforced = complianceEnforced(), docs = enforced ? await riderDocumentsByPartner(riders.map(r => r._id)) : null;
  const compliant = (r, v) => !enforced || !complianceIneligibility({ partner:r, vehicle:v, config:policy, docs:docs.get(String(r._id)) || [], weightKg });
  return Object.fromEntries(vehicles.map(v => {
    const km = riders.filter(r => (v.riderVehicleTypes || []).includes(r.vehicleType) && compliant(r, v)).map(r => distanceKm(r.currentLocation, pickup)).filter(n => Number.isFinite(n) && n <= policy.assignmentRadiusKm);
    return [v.id, km.length ? Math.max(2, Math.ceil(Math.min(...km) / 20 * 60) + 1) : null];
  }));
}
export async function quoteParcel(customerId, input) {
  requireParcel('booking');
  // Earlier charges are paid from the wallet first; a customer who still owes, or is on hold, cannot book.
  await assertParcelCustomerCanBook(customerId);
  const live = await currentParcelPolicy();
  // The booking type the customer chose (absent from older apps = Send Parcel): its own vehicles, checks, form
  // and charges. This copy of the settings is frozen in the quote and the booking.
  const { config:typeConfig, type } = effectiveParcelConfig(live.config, input.bookingType);
  const p = { version:live.version, config:typeConfig };
  const details = validateParcelDetails(input,p.config,distanceKm);
  if (type) {
    if (p.config.typeMaxWeightKg && details.weightKg != null && details.weightKg > p.config.typeMaxWeightKg) failParcel(`${type.name} takes goods up to ${p.config.typeMaxWeightKg} kg`,409);
    details.bookingType = p.config.bookingType;
  }
  let route;
  // Checked alongside the route: a pin away from its written address makes the distance wrong.
  const pinCheck = pinWarnings({ pickup: details.pickup, dropoff: details.dropoff });
  try { route = await getRoute(details.pickup,details.dropoff); } catch { failParcel('Verified route provider unavailable; booking quotation is disabled',503); }
  const vehicles = parcelVehicles(p.config);
  let pricing;
  if (!vehicles.length) pricing = parcelFare(route?.distanceKm,p,details);
  else {
    // One quote prices every vehicle; the customer picks one when booking.
    // The first real reason a vehicle could not be priced is kept, so the customer sees it.
    let limitReason = '';
    // Active vehicles are bookable only while a matching rider is nearby; inactive ones are shown as not available.
    // If the lookup itself fails, nothing is blocked (dispatch and the admin queue still handle the booking).
    const etas = await parcelVehicleEtas(p.config, details.pickup, vehicles.filter(v => parcelVehicleStatus(v) === 'active'), details.weightKg).catch(() => null);
    const options = vehicles.map(v => {
      if (parcelVehicleStatus(v) === 'inactive') return { vehicleId:v.id, unavailable:'inactive' };
      if (!parcelVehicleFits(details, v)) return { vehicleId:v.id, unavailable:'too_large' };
      // Goods this vehicle does not carry, an area it does not serve, or a route longer than it goes.
      const restricted = parcelVehicleRestriction(details, v, p.config, distanceKm, route?.distanceKm);
      if (restricted) return { vehicleId:v.id, unavailable:restricted };
      try {
        const { policy:_policy, ...fare } = parcelFare(route?.distanceKm,p,details,v);
        const etaMinutes = etas ? etas[v.id] ?? null : null;
        // No rider nearby: the price is still shown, but the vehicle cannot be booked.
        return etas && etaMinutes === null ? { vehicleId:v.id, pricing:fare, unavailable:'no_rider_nearby' } : { vehicleId:v.id, pricing:fare, etaMinutes };
      }
      catch (e) { if (!limitReason && e?.message && !/exceeds approved limits/.test(e.message)) limitReason = e.message; return { vehicleId:v.id, unavailable:'outside_limits' }; }
    });
    const priced = options.filter(o => o.pricing);
    if (!priced.length) failParcel(limitReason || (options.some(o => o.unavailable === 'too_large') ? 'No vehicle can carry goods of this weight or size' : options.some(o => o.unavailable === 'goods_not_allowed') ? 'None of our vehicles carries this kind of goods. Choose another category' : options.some(o => o.unavailable === 'area_not_served') ? 'Our vehicles do not serve this pickup or drop area yet' : 'This route is too long for our vehicles. Choose a nearer drop point'),409);
    const cheapest = priced.reduce((a,b) => b.pricing.totalPaise < a.pricing.totalPaise ? b : a);
    pricing = { ...cheapest.pricing, policy:structuredClone(p.config), vehicleOptions:options };
  }
  if (route?.provider) pricing.routeProvider = route.provider;
  const quote = await Quote.create({ customerId, details, pricing, expiresAt:new Date(Date.now()+p.config.quoteSeconds*1000) });
  // Geometry is for the current Google Map only, never a persistent route cache.
  quote.$locals.route = { durationSeconds: Number.isFinite(route?.durationMin) && route.durationMin > 0 ? Math.ceil(route.durationMin * 60) : null, polyline: typeof route?.polyline === 'string' ? route.polyline : null, ...(route?.provider ? { provider: route.provider } : {}) };
  quote.$locals.pinWarnings = await pinCheck;
  return quote;
}
export async function bookParcel(customerId, input, key) {
  requireParcel('booking'); parcelKey(key);
  if (!['online','pay_driver'].includes(input.paymentMethod) || input.acceptTerms !== true) failParcel('Choose payment method and accept terms');
  if (input.cashCollectionPoint !== undefined && (!['pickup','delivery'].includes(input.cashCollectionPoint) || input.paymentMethod !== 'pay_driver')) failParcel('Choose a valid cash collection point for cash payment');
  const collectionPoint = input.cashCollectionPoint ?? 'delivery';
  requireParcel(input.paymentMethod === 'online' ? 'online_payment':'pay_driver');
  // Dispatch prerequisites are checked before accepting a financial obligation.
  requireParcel('auto_assignment'); requireParcel('admin_fallback'); requireParcel('fulfilment');
  // Preserve legacy idempotency hashes for existing drop-off/online retries.
  const hashInputs = [String(input.quoteId),input.paymentMethod,input.acceptTerms];
  if (input.paymentMethod === 'pay_driver' && collectionPoint !== 'delivery') hashInputs.push(collectionPoint);
  if (input.vehicleId !== undefined) hashInputs.push('vehicle:'+String(input.vehicleId));
  if (input.bookingFields && typeof input.bookingFields === 'object' && Object.keys(input.bookingFields).length) hashInputs.push('fields:'+JSON.stringify(Object.entries(input.bookingFields).sort(([a],[b]) => a < b ? -1 : 1)));
  const id = digest([String(customerId),key]).slice(0,24), hash = digest(hashInputs);
  return financialTransaction(async session => {
    const prior = await Parcel.findById(id).session(session);
    if (prior) { if (prior.requestHash !== hash) failParcel('Idempotency key reused with changed booking',409); return prior; }
    const q = await Quote.findOne({ _id:input.quoteId, customerId }).session(session);
    if (!q) failParcel('Quotation not found',404);
    if (q.bookingId || q.expiresAt <= new Date()) failParcel('Quotation expired or already confirmed',409);
    const p = await currentParcelPolicy(session);
    if (p.version !== q.pricing.policyVersion || input.policyVersion !== p.version) failParcel('Policy changed; request a new quotation',409);
    // Serialize policy edits against confirmation without changing its business version.
    await Policy.updateOne({ _id:p._id, version:p.version },{ $inc:{ __v:1 } },{ session });
    // Vehicle quotes: the booking takes the chosen vehicle's frozen fare and records the vehicle,
    // so only riders with a matching vehicle receive the offer.
    let details = q.details, pricing = q.pricing;
    if (q.pricing.vehicleOptions) {
      const option = q.pricing.vehicleOptions.find(o => o.vehicleId === input.vehicleId);
      const vehicle = (q.pricing.policy.vehicles || []).find(v => v.id === input.vehicleId);
      if (!option || !vehicle) failParcel('Choose a vehicle from this quotation');
      if (option.unavailable === 'inactive' || parcelVehicleStatus(vehicle) === 'inactive') failParcel(`${vehicle.name} is not available. Choose another vehicle.`,409);
      if (!option.pricing) failParcel(({ goods_not_allowed:`${vehicle.name} does not carry this kind of goods; choose another vehicle`, area_not_served:`${vehicle.name} does not serve this pickup or drop area; choose another vehicle`, route_too_long:`This route is too long for ${vehicle.name}; choose another vehicle` })[option.unavailable] || 'This vehicle cannot carry your goods; choose another',409);
      // Booking questions (e.g. loading help): answers are checked and their charges added in the backend.
      const extras = parcelBookingExtras(vehicle, input.bookingFields);
      // Files the customer attached must be their own uploads.
      const fileIds = [...new Set(extras.answers.filter(a => (vehicle.bookingFields || []).some(f => f.key === a.key && f.type === 'file')).map(a => a.value.slice(6)))];
      if (fileIds.length && await Media.countDocuments({ _id:{ $in:fileIds }, ownerId:customerId }).session(session) !== fileIds.length) failParcel('One of your files could not be found. Upload it again.',409);
      // Checked again now, not only when the fare was shown: a matching rider must be nearby to book this vehicle.
      const live = await parcelVehicleEtas(q.pricing.policy, q.details.pickup, [vehicle], q.details.weightKg ?? vehicle.maxWeightKg).catch(() => null);
      if (live && live[vehicle.id] === null) failParcel(`No ${vehicle.name} is available near the pickup right now. Choose another vehicle or try again in a few minutes.`,409);
      const { vehicleOptions:_options, ...base } = q.pricing;
      pricing = parcelPricingWithExtras({ ...base, ...option.pricing, policy:q.pricing.policy, ...(q.pricing.routeProvider ? { routeProvider:q.pricing.routeProvider } : {}) }, extras);
      details = { ...q.details, weightKg:q.details.weightKg ?? vehicle.maxWeightKg, dimensions:q.details.dimensions || [...vehicle.dimensionsCm], vehicle:parcelVehicleSnapshot(vehicle), ...(extras.answers.length ? { bookingFields:extras.answers } : {}) };
    } else if (input.vehicleId !== undefined) failParcel('This quotation has no vehicle choice');
    else if (input.bookingFields && Object.keys(input.bookingFields).length) failParcel('This quotation has no booking questions');
    // The settings this quote was made under (the booking type's own copy; same version as the live settings).
    const rules = q.pricing.policy || p.config;
    if (input.paymentMethod === 'pay_driver' && (!rules.payDriverEnabled || !(rules.payDriverCategories || []).includes(q.details.category))) failParcel(q.details.bookingType ? `Cash payment is not available for ${q.details.bookingType.name}. Please pay online.` : 'Pay-driver is not permitted for this parcel',409);
    if (input.paymentMethod === 'pay_driver' && !parcelCashCollectionPoints(rules).includes(collectionPoint)) failParcel('Cash collection point is not permitted by this policy',409);
    const [b] = await Parcel.create([{ _id:id, reference:`PD-${id.toUpperCase()}`, customerId, quoteId:q._id, requestHash:hash, details, pricing, paymentMethod:input.paymentMethod, paymentStatus:input.paymentMethod === 'online'?'pending':'cash_due', cash:{status:input.paymentMethod==='online'?'not_applicable':'outstanding',amountPaise:0,...(input.paymentMethod==='pay_driver'?{collectionPoint}:{})}, status:input.paymentMethod === 'online'?'payment_pending':'searching_for_driver', history:[] }],{ session });
    parcelEvent(b,{ id:customerId,type:'customer' },'terms_accepted');
    q.bookingId = b._id; await q.save({ session }); await b.save({ session }); return b;
  });
}
// The part of the rider's earning that came from customer fare boosts.
/** The booking type a booking was made under, as screens show it (no check settings). */
export const parcelBookingTypeView = v => (v.details?.bookingType ? { code:v.details.bookingType.code, name:v.details.bookingType.name, icon:v.details.bookingType.icon || 'parcel' } : undefined);
export const parcelDriverBoostPaise = v => (v.pricing?.boosts || []).reduce((n, x) => n + (x.driverPaise || 0), 0);
export function parcelDTO(b, mode = 'customer', partnerId) {
  const v = b.toObject ? b.toObject() : b;
  const summary = { _id:v._id, reference:v.reference, version:v.__v, status:v.status, paymentMethod:v.paymentMethod, paymentStatus:v.paymentStatus, policyVersion:v.pricing.policyVersion, feePaise:v.pricing.totalPaise, currency:'INR', createdAt:v.createdAt, ...(v.paymentMethod==='pay_driver'?{cashCollectionPoint:v.cash.collectionPoint || 'delivery'}:{}), ...(v.cash?.method==='upi_qr'?{ paidByUpiQr:true }:{}) };
  if (mode === 'driver' && String(v.partnerId || '') !== String(partnerId)) return { ...summary, offer:v.assignment.offer?{token:v.assignment.offer.token,expiresAt:v.assignment.offer.expiresAt}:undefined, pickupArea:v.details.pickup.pincode, dropoffArea:v.details.dropoff.pincode, weightKg:v.details.weightKg, ...(v.details.weightStated === false ? { weightStated:false } : {}), ...(v.details.descriptionStated === false ? {} : { category:v.details.category }), earningPaise:v.pricing.driverPaise, ...(parcelDriverBoostPaise(v)?{ boostPaise:parcelDriverBoostPaise(v) }:{}), ...(v.details.vehicle?{ vehicle:{ id:v.details.vehicle.id, name:v.details.vehicle.name } }:{}), ...(v.details.bookingType?{ bookingType:parcelBookingTypeView(v) }:{}), ...(v.details.bookingFields?.length?{ bookingFields:v.details.bookingFields }:{}) };
  const h = v.history.map(e => ({ status:e.status, action:e.action, at:e.at, ...(mode === 'admin'?{ actorId:e.actorId,actorType:e.actorType,reason:e.reason }:{}) }));
  const terminal = ['delivered','cancelled'].includes(v.status);
  return { ...summary, details:mode === 'driver' && terminal ? { category:v.details.category } : v.details, terms:v.pricing.policy.terms, pricing:mode === 'admin'?v.pricing:undefined,
    // Charges from the vehicle's booking questions (e.g. loading help), already in the fee.
    ...(mode === 'customer' && v.pricing.extras?.length ? { extras:v.pricing.extras.map(x => ({ key:x.key, label:x.label, feePaise:x.feePaise })) } : {}),
    route:mode === 'customer'?{ distanceMetres:v.pricing.distanceMetres, ...(v.pricing.routeProvider ? { provider:v.pricing.routeProvider } : {}) }:undefined,
    service:mode === 'customer'?(v.details.vehicle?{ id:v.details.vehicle.id, name:v.details.vehicle.name, ...(v.details.vehicle.icon?{ icon:v.details.vehicle.icon }:{}) }:{ id:'parcel', name:'Doorstep delivery' }):undefined,
    vehicle:mode !== 'customer' && v.details.vehicle?{ id:v.details.vehicle.id, name:v.details.vehicle.name }:undefined,
    // The booking type (Send Parcel, Home Shifting …) the customer chose; absent on older bookings.
    bookingType:parcelBookingTypeView(v),
    canCancel:mode === 'customer'?parcelCustomerCanCancel(v):undefined,
    // Waiting in the admin queue: since when, and when it is cancelled automatically if nobody is assigned.
    adminQueue:mode !== 'driver'?(parcelAdminQueueDeadline(v) || undefined):undefined,
    boost:mode === 'customer'?parcelBoostState(v):mode === 'admin'?{ boostedPaise:v.pricing.boostPaise||0, boosts:v.pricing.boosts||[] }:undefined,
    assignment:mode === 'admin'?v.assignment:undefined, partnerId:v.partnerId, history:h, cash:{ status:v.cash.status, amountPaise:v.cash.amountPaise, ...(v.cash.method === 'upi_qr' ? { method:'upi_qr', paidAt:v.cash.upi?.paidAt || v.cash.collectedAt, ...(mode === 'admin' ? { upi:v.cash.upi } : {}) } : {}) },
    ...(mode === 'admin' && v.upiQr ? { upiQr:{ status:v.upiQr.status, qrId:v.upiQr.qrId, amountPaise:v.upiQr.amountPaise, createdAt:v.upiQr.createdAt, ...(v.upiQr.unappliedPayments?.length ? { unappliedPayments:v.upiQr.unappliedPayments } : {}) } } : {}),
    finance:mode === 'admin'?{...v.finance,settlementBlockers:parcelSettlementBlockers(v)}: mode === 'driver'?{ earningPaise:v.pricing.driverPaise, held:v.finance.held, payoutStatus:'not_released' }:undefined,
    pickupCode:mode === 'customer' && v.status === 'arrived_at_pickup' && !parcelOperationalHold(v) && v.proof.pickup && new Date(v.proof.pickup.expiresAt)>new Date() && !v.proof.pickup.verifiedAt ? v.proof.pickup.code:undefined,
    deliveryCode:mode === 'customer' && v.status === 'arrived_at_dropoff' && !parcelOperationalHold(v) && v.proof.delivery && new Date(v.proof.delivery.expiresAt)>new Date() && !v.proof.delivery.verifiedAt ? v.proof.delivery.code:undefined,
    proof:mode === 'admin'?{ pickupVerifiedAt:v.proof.pickup?.verifiedAt,deliveryVerifiedAt:v.proof.delivery?.verifiedAt, ...(v.proof.pickup?.method?{ pickupMethod:v.proof.pickup.method }:{}), ...(v.proof.delivery?.method?{ deliveryMethod:v.proof.delivery.method }:{}), ...(v.proof.delivery?.photoUrl?{ deliveryPhotoUrl:v.proof.delivery.photoUrl }:{}) }:undefined,
    // Which pickup/delivery checks apply (services/parcelProof.service.js); the rider learns about the photo at the drop.
    proofChecks:parcelProofView(v, mode),
    cancellation:mode === 'admin'?v.cancellation:v.cancellation?{ status:v.cancellation.status }:undefined,
    exception:mode === 'admin'?v.exception:v.exception?{ reason:v.exception.reason }:undefined,
    refund: { status:v.finance.refundStatus || 'none', refundedPaise:v.finance.refundedPaise || 0, ...(v.finance.walletRefund?{ toWallet:true }:{}), ...(v.finance.chargesKeptPaise?{ chargesKeptPaise:v.finance.chargesKeptPaise }:{}) },
    // Waiting, cancellation and parking charges (absent while the policy has none for this booking).
    ...(chargesView(v, mode)),
    // The rider's private rating of the sender (rider and admin only; never in the customer's view).
    ...(mode === 'driver' ? { customerRatedByRider:v.riderRatingOfCustomer?.rating || undefined, canRateCustomer:Boolean(customerRatingWindow(parcelFinishedAt(v), v.riderRatingOfCustomer?.rating)) } : {}),
    ...(mode === 'admin' && v.riderRatingOfCustomer ? { riderRatingOfCustomer:v.riderRatingOfCustomer } : {}),
    // The cash to take at the collection point now (fare, charges added to it, waiting still running).
    ...(mode === 'driver' && v.paymentMethod === 'pay_driver' && v.cash?.status === 'outstanding' && v.pricing.policy?.charges?.enabled ? { collectPaise:parcelCollectNowPaise(v) } : {}),
    ...(mode !== 'customer' && v.arrival ? { arrival:v.arrival } : {}),
    ...(mode === 'admin' && (v.fraud || v.fraudWatches) ? { fraud:v.fraud, fraudWatches:v.fraudWatches, evidence:v.evidence } : {}),
    ...(mode === 'customer' && v.cancellation?.chargePaise ? { cancellationChargePaise:v.cancellation.chargePaise } : {}) };
}
const chargesView = (v, mode) => { const charges = parcelChargesView(v, mode); return charges ? { charges } : {}; };
export async function releaseParcelRider(b,session) {
  const rider = b.partnerId || b.assignment.offer?.partnerId;
  if (!rider) return;
  const p = await Partner.findOne({ _id:rider,'parcelReservation.bookingId':b._id }).session(session);
  if (p) {
    const u = await User.findById(p.userId).select('isActive roles').session(session);
    // A rider suspended meanwhile (cancellations, review hold) stays off duty.
    p.isAvailable = Boolean(p.parcelReservation.previousDuty && p.status==='approved' && u?.isActive && u.roles?.includes('delivery') && !riderSuspended(p));
    p.parcelReservation = undefined; await p.save({ session });
  }
}
/**
 * Whether the customer can add a fare boost right now, and with which amounts.
 * Boosting is for bookings still waiting for a rider. Online-paid bookings are
 * excluded until a top-up payment flow exists (the captured amount must equal the fare).
 */
// When the current search began: online payment, the latest fare boost, or else the booking itself.
export const parcelSearchStart = b => [...(b.history || [])].reverse().find(e => ['payment_verified', 'fare_boosted', 'rider_cancelled'].includes(e.action))?.at || b.createdAt || new Date();
export function parcelBoostState(b) {
  const c = b.pricing?.policy || {};
  const used = b.pricing?.boostPaise || 0;
  const remaining = Math.max(0, (c.maxBoostPaise || 0) - used);
  const options = (c.boostOptionsPaise || []).filter(a => a <= remaining);
  const base = { boostedPaise: used, options, remainingPaise: remaining };
  // Cash bookings collect the boost in cash with the fare; online-paid bookings pay it
  // from the customer's Bulkimart wallet (the original Razorpay payment is never changed).
  const funding = b.paymentMethod === 'online' ? 'wallet' : 'cash';
  Object.assign(base, { funding });
  if (!c.boostEnabled) return { ...base, allowed: false, reason: 'not_offered' };
  if (b.paymentMethod === 'online' && b.paymentStatus !== 'paid') return { ...base, allowed: false, reason: 'payment_pending' };
  if (!['searching_for_driver', 'needs_admin_assignment'].includes(b.status) || b.partnerId || b.cancellation || parcelOperationalHold(b)) return { ...base, allowed: false, reason: 'not_waiting_for_rider' };
  if (!options.length) return { ...base, allowed: false, reason: 'limit_reached' };
  // Give nearby riders a chance at the current fare first. Bookings already in the admin queue
  // have waited long enough.
  const waitMs = (c.boostAfterSeconds || 0) * 1000;
  if (waitMs > 0 && b.status === 'searching_for_driver') {
    const availableAt = new Date(new Date(parcelSearchStart(b)).getTime() + waitMs);
    if (availableAt > new Date()) return { ...base, allowed: false, reason: 'too_early', availableAt };
  }
  return { ...base, allowed: true };
}

/**
 * The customer adds a boost to a booking nobody has accepted yet. The fare and the
 * rider earning rise (cash is collected at the new total), the open offer round is
 * closed, and a fresh round goes out at once — including to riders who declined the
 * lower fare. Idempotent per request key.
 */
export async function boostParcel(id, customerId, input) {
  requireParcel('booking');
  const key = parcelKey(input.key);
  const amountPaise = input.amountPaise;
  const b = await financialTransaction(async session => {
    const b = await ownedParcel(id, customerId, session);
    if ((b.pricing.boosts || []).some(x => x.key === key)) return b; // replayed request
    parcelVersion(b, input.version);
    const state = parcelBoostState(b);
    if (!state.allowed) failParcel(state.reason === 'payment_pending' ? 'Complete the booking payment before adding to the fare' : state.reason === 'limit_reached' ? 'The maximum fare boost for this booking has been reached' : 'This booking can no longer be boosted', 409);
    if (!Number.isSafeInteger(amountPaise) || !state.options.includes(amountPaise)) failParcel('Choose one of the offered boost amounts');
    const next = boostedParcelPricing(b.pricing, amountPaise);
    if (state.funding === 'wallet') {
      // Debited in this same transaction, keyed to the request, so a retry never charges twice.
      const { default: UserModel } = await import('../models/User.js');
      const balancePaise = Math.round(((await UserModel.findById(customerId).select('wallet.balance').session(session).lean())?.wallet?.balance || 0) * 100);
      if (balancePaise < amountPaise) throw httpError(409, `Your Bulkimart wallet has ${parcelMoneyText(balancePaise)}. Add ${parcelMoneyText(amountPaise - balancePaise)} to pay this boost.`, { code: 'WALLET_BALANCE_SHORT', shortPaise: amountPaise - balancePaise, balancePaise });
      const { debitWallet } = await import('./wallet.service.js');
      const { WALLET_TRANSACTION_TYPE, WALLET_REFERENCE_TYPE } = await import('../models/WalletLedger.js');
      await debitWallet({ userId: customerId, amount: amountPaise / 100, type: WALLET_TRANSACTION_TYPE.ORDER_PAYMENT, referenceType: WALLET_REFERENCE_TYPE.PARCEL,
        referenceId: String(b._id), description: `Fare boost for parcel #${String(b.reference || b._id).slice(-6).toUpperCase()}`, idempotencyKey: `PARCEL_BOOST:${b._id}:${key}`, session });
      // Money now held for this booking, alongside the original online capture.
      await postParcel(b, `boost-${key}`, 'parcel_collections', 'credit', amountPaise, session);
    }
    b.pricing = { ...b.pricing, totalPaise: next.totalPaise, driverPaise: next.driverPaise, taxPaise: next.taxPaise, platformPaise: next.platformPaise, boostPaise: next.boostPaise,
      ...(state.funding === 'wallet' ? { walletBoostPaise: (b.pricing.walletBoostPaise || 0) + amountPaise } : {}),
      boosts: [...(b.pricing.boosts || []), { key, amountPaise, driverPaise: next.driverBoostPaise, funding: state.funding, at: new Date() }] };
    b.markModified('pricing');
    // Close the current offer round and start counting rounds afresh at the new fare;
    // earlier rounds (including declines) are kept for the record.
    for (const a of b.assignment.attempts) if (a.outcome === 'offered') { a.outcome = 'superseded'; a.resolvedAt = new Date(); }
    b.assignment.history = [...(b.assignment.history || []), ...b.assignment.attempts];
    // A boost is a fresh search: new offer rounds and a new search window (parcelAssignment.service).
    b.assignment.attempts = []; delete b.assignment.offer; delete b.assignment.searchStartedAt; b.assignment.reason = '';
    parcelEvent(b, { id: customerId, type: 'customer' }, 'fare_boosted', 'searching_for_driver', `+₹${(amountPaise / 100).toFixed(2)}`);
    touchParcel(b); await b.save({ session }); return b;
  });
  // Broadcast the higher earning straight away (also notifies customer and riders).
  const { assignParcel } = await import('./parcelAssignment.service.js');
  try { return await assignParcel(b._id); } catch { return Parcel.findById(b._id); }
}

/**
 * When a booking waiting in the admin queue is cancelled automatically, or null (not queued, or turned off).
 * The wait starts at the latest move into the queue and uses the policy frozen with the booking.
 */
export function parcelAdminQueueDeadline(b) {
  if (b?.status !== 'needs_admin_assignment' || b.partnerId || b.cancellation) return null;
  const seconds = b.pricing?.policy?.adminQueueSeconds ?? PARCEL_ADMIN_QUEUE_DEFAULT_SECONDS;
  if (!(seconds > 0)) return null;
  const since = [...(b.history || [])].reverse().find(e => e.status === 'needs_admin_assignment')?.at;
  return since ? { since: new Date(since), cancelAt: new Date(new Date(since).getTime() + seconds * 1000) } : null;
}

/**
 * No delivery partner was found in time and no admin assigned one: cancel and refund to the wallet,
 * exactly as an instant customer cancellation does. Returns the booking, or null when nothing was done
 * (assigned, cancelled or boosted meanwhile, or the deadline moved).
 */
export async function parcelAutoCancelExpired(id) {
  return financialTransaction(async session => {
    const b = await Parcel.findById(id).session(session);
    const deadline = b && parcelAdminQueueDeadline(b);
    if (!deadline || deadline.cancelAt > new Date()) return null;
    const now = new Date();
    b.cancellation = { status:'approved', priorState:b.status, reason:'No delivery partner was available in time', requestedAt:now, decidedAt:now, instant:true, refundTo:'wallet', automatic:true };
    for (const attempt of b.assignment.attempts || []) if (attempt.outcome === 'offered') { attempt.outcome = 'cancelled'; attempt.resolvedAt = now; }
    await releaseParcelRider(b,session); delete b.assignment.offer;
    b.finance.held = true;
    parcelEvent(b,{ type:'system' },'expired_no_driver','cancelled','No delivery partner was available in time');
    const { autoRefundParcelToWallet, refundParcelBoostToWallet } = await import('./parcelPayment.service.js');
    await autoRefundParcelToWallet(b,{ type:'system' },session);
    await refundParcelBoostToWallet(b,{ type:'system' },session);
    touchParcel(b); await b.save({ session }); return b;
  });
}

export async function parcelCustomerCancel(id, customerId, input) {
  requireParcel('booking');
  return financialTransaction(async session => {
    const b = await ownedParcel(id,customerId,session); parcelVersion(b,input.version);
    if (!parcelCustomerCanCancel(b)) failParcel(b.proof?.pickup?.verifiedAt ? 'The parcel has been picked up and can no longer be cancelled' : 'Cancellation is unavailable',409);
    const reason = boundedText(input.reason,'Cancellation reason');
    if (parcelInstantCancel(b)) {
      // No rider has accepted: cancel now. Open offers are withdrawn and money already held
      // (online capture, wallet-paid boosts) goes back to the customer's Bulkimart wallet.
      const now = new Date();
      b.cancellation = { status:'approved', priorState:b.status, reason, requestedAt:now, decidedAt:now, instant:true, refundTo:'wallet' };
      for (const attempt of b.assignment.attempts || []) if (attempt.outcome === 'offered') { attempt.outcome = 'cancelled'; attempt.resolvedAt = now; }
      await releaseParcelRider(b,session); delete b.assignment.offer;
      b.finance.held = true;
      parcelEvent(b,{ id:customerId,type:'customer' },'cancelled_by_customer','cancelled',reason);
      const { autoRefundParcelToWallet, refundParcelBoostToWallet } = await import('./parcelPayment.service.js');
      await autoRefundParcelToWallet(b,{ type:'system' },session);
      await refundParcelBoostToWallet(b,{ type:'system' },session);
      touchParcel(b); await b.save({ session }); return b;
    }
    // The rider has reached the pickup (GPS-verified): cancelling now costs the dry-run fee plus any waiting
    // charge, and takes effect at once. The customer must have seen and accepted the amount; a minute's
    // waiting that ticked over meanwhile is not charged.
    const charge = parcelCancellationCharge(b);
    if (charge && !b.cash?.collectedAt && b.cash?.method !== 'upi_qr') {
      const accepted = input.acceptChargePaise;
      if (!Number.isSafeInteger(accepted) || accepted < charge.totalPaise - charge.ratePaise) {
        throw httpError(409, `Cancelling now costs ${parcelMoneyText(charge.totalPaise)} because your delivery partner has reached the pickup point${charge.waitingPaise ? ' and has been waiting' : ''}. Confirm to cancel.${Number.isSafeInteger(accepted) ? '' : ' If you cannot confirm here, update the app or contact support.'}`,
          { code:'PARCEL_CANCEL_CHARGE', chargePaise:charge.totalPaise, dryRunPaise:charge.dryRunPaise, waitingPaise:charge.waitingPaise });
      }
      if (accepted < charge.totalPaise) { const cut = charge.totalPaise - accepted; charge.waitingPaise = Math.max(0, charge.waitingPaise - cut); charge.totalPaise = charge.dryRunPaise + charge.waitingPaise; }
      const partnerId = b.partnerId;
      await cancelParcelWithCharge(b, session, { actor:{ id:customerId, type:'customer' }, action:'cancelled_by_customer', reason, charge });
      await startParcelFraudWatch(b, { partnerId, by:'customer', reason:'customer_cancelled', session });
      touchParcel(b); await b.save({ session }); return b;
    }
    b.cancellation = { status:'requested', priorState:b.status, reason, requestedAt:new Date() };
    parcelEvent(b,{ id:customerId,type:'customer' },'cancellation_requested','cancellation_review');
    touchParcel(b); await b.save({ session }); return b;
  });
}
export async function parcelDriverAction(id,partnerId,input) {
  requireParcel('fulfilment');
  return financialTransaction(async session => {
    const b = await Parcel.findOne({ _id:id,partnerId }).session(session);
    if (!b) failParcel('Assigned booking not found',404);
    parcelVersion(b,input.version);
    if (parcelOperationalHold(b) || ['cancelled','delivered','cancellation_review'].includes(b.status)) failParcel('Task is held or closed',409);
    const p = await Partner.findOne({_id:partnerId,status:'approved','parcelReservation.bookingId':b._id}).session(session);
    const u = p && await User.findOne({_id:p.userId,isActive:true,roles:'delivery'}).session(session);
    if (!p || !u) failParcel('Active approved driver reservation required',409);
    await Partner.updateOne({_id:p._id},{$inc:{__v:1}},{session});
    const actor = { id:partnerId,type:'driver' }, action = input.action;
    const transitions = { driver_arriving:'driver_assigned',arrived_at_pickup:'driver_arriving',in_transit:'picked_up',arrived_at_dropoff:'in_transit' };
    if (transitions[action]) {
      if (b.status !== transitions[action]) failParcel('Invalid task transition',409);
      // "Reached": where the rider is decides whether waiting and cancellation charges can apply.
      if (action === 'arrived_at_pickup' || action === 'arrived_at_dropoff') {
        const stop = action === 'arrived_at_pickup' ? 'pickup' : 'dropoff';
        b.arrival = { ...(b.arrival || {}), [stop]: parcelArrival(b, stop, p, input) };
        if (Number.isFinite(input.lat) && Number.isFinite(input.lng) && Math.abs(input.lat) <= 90 && Math.abs(input.lng) <= 180) await Partner.updateOne({ _id:p._id },{ $set:{ currentLocation:{ lat:input.lat, lng:input.lng, updatedAt:new Date() } } },{ session });
      }
      parcelEvent(b,actor,action,action);
    } else if (['pickup_code','delivery_code'].includes(action)) {
      const pickup = action === 'pickup_code', kind = pickup?'pickup':'delivery';
      if (b.status !== (pickup?'arrived_at_pickup':'arrived_at_dropoff')) failParcel('Arrive before requesting proof',409);
      // The person is here with the parcel: the waiting clock stops.
      stopParcelWaiting(b, pickup ? 'pickup' : 'dropoff');
      if (b.proof[kind]?.attempts >= 5) failParcel('Proof attempts exhausted; admin review required',409);
      if (!b.proof[kind] || new Date(b.proof[kind].expiresAt) <= new Date()) b.proof[kind] = { code:crypto.randomInt(100000,1000000).toString(), attempts:b.proof[kind]?.attempts || 0, expiresAt:new Date(Date.now()+600000) };
      parcelEvent(b,actor,action);
    } else if (['verify_pickup','verify_delivery','confirm_pickup','confirm_delivery'].includes(action)) {
      // verify_*: with the sender's / recipient's 6-digit code. confirm_*: without a code, only when this booking's
      // checks do not ask for one (admin settings, services/parcelProof.service.js). A delivery photo, when asked
      // for, is needed either way and is checked before a code attempt is used up.
      const pickup = action.endsWith('_pickup'), kind = pickup?'pickup':'delivery', withCode = action.startsWith('verify_'), plan = parcelProofPlan(b);
      let proof = b.proof[kind];
      if (b.status !== (pickup?'arrived_at_pickup':'arrived_at_dropoff')) failParcel('Valid proof required',409);
      if (withCode && (!proof || new Date(proof.expiresAt) <= new Date() || proof.attempts >= 5)) failParcel('Valid proof required',409);
      if (!withCode && plan[pickup?'pickupOtp':'deliveryOtp']) failParcel(pickup?'This parcel needs the sender’s pickup code.':'This parcel needs the recipient’s delivery code.',409);
      const photoUrl = !pickup && plan.photo ? parcelRiderPhoto(b, partnerId, input.photoUrl) : null;
      if (!pickup && plan.photo && !photoUrl) failParcel('Take a photo of the delivered parcel before completing this delivery.',409);
      stopParcelWaiting(b, pickup ? 'pickup' : 'dropoff');
      if (withCode) {
        proof.attempts++;
        if (!/^\d{6}$/.test(input.code || '') || !crypto.timingSafeEqual(Buffer.from(proof.code),Buffer.from(String(input.code)))) {
          touchParcel(b); await b.save({ session }); return { invalidProof:true };
        }
      }
      if (!pickup && b.paymentMethod === 'pay_driver' && b.cash.amountPaise !== b.pricing.totalPaise) failParcel('Exact fee collection or an exception is required before delivery',409);
      if (pickup && b.paymentMethod === 'pay_driver' && b.cash.collectionPoint === 'pickup' && b.cash.amountPaise !== b.pricing.totalPaise) failParcel('Collect the exact pickup fee before confirming pickup',409);
      if (!withCode) proof = b.proof[kind] = { ...(proof || {}) };
      proof.verifiedAt = new Date(); proof.method = withCode ? 'code' : 'no_code'; delete proof.code;
      if (photoUrl) proof.photoUrl = photoUrl;
      parcelEvent(b,actor,action,pickup?'picked_up':'delivered');
      if (!pickup) {
        await postParcel(b,'driver-earned','parcel_driver_payable','credit',b.pricing.driverPaise,session);
        await postParcel(b,'platform-earned','parcel_revenue','credit',b.pricing.platformPaise,session);
        await postParcel(b,'tax-earned','tax_liability','credit',b.pricing.taxPaise,session);
        b.finance.earningPosted = true;
        // The earning goes to the rider's wallet for online parcels, wallet-settled cash parcels and cash parcels
        // paid by UPI QR (cash collected before the wallet existed keeps the older per-parcel handling).
        if (b.paymentMethod === 'online' || b.cash?.settlement === 'rider_wallet' || b.cash?.settlement === 'gateway') {
          await postParcel(b,'driver-paid-to-wallet','parcel_driver_payable','debit',b.pricing.driverPaise,session);
          await parcelEarningToWallet(b,session);
          b.finance.walletEarning = true;
        }
        // Waiting and parking charges not in the cash fare: from the customer's wallet now, or owed.
        await settleParcelCharges(b,session);
        await releaseParcelRider(b,session);
      }
    } else if (action === 'collect_cash') {
      requireParcel('pay_driver');
      const collectionPoint = b.cash.collectionPoint || 'delivery';
      if (b.paymentMethod !== 'pay_driver' || b.status !== (collectionPoint === 'pickup' ? 'arrived_at_pickup' : 'arrived_at_dropoff') || b.paymentId) failParcel('Exact authorized cash fee at the selected collection point required',409);
      // The waiting clock stops and its charge joins the cash. The rider's screen may be up to a minute
      // behind, so the amount it showed a minute ago is accepted too.
      const stop = parcelCollectionStop(b);
      if (!b.cash.collectedAt && !b.charges?.waiting?.[stop] && parcelWaiting(b, stop)) {
        const now = Date.now(), base = b.pricing.totalPaise;
        const earlier = parcelWaiting(b, stop, new Date(now - 60000)).amountPaise, latest = parcelWaiting(b, stop, new Date(now)).amountPaise;
        stopParcelWaiting(b, stop, new Date(input.amountPaise === base + earlier && earlier !== latest ? now - 60000 : now));
      }
      if (!b.cash.collectedAt && input.amountPaise !== b.pricing.totalPaise) {
        const extras = b.pricing.extrasPaise || 0;
        failParcel(`Collect ${parcelMoneyText(b.pricing.totalPaise)}${extras ? ` (delivery fee ${parcelMoneyText(b.pricing.totalPaise - extras)} + waiting/parking ${parcelMoneyText(extras)})` : ''}. Refresh to see the latest amount.`,409);
      }
      if (b.cash.method === 'upi_qr') failParcel('The customer already paid by UPI. Do not take cash.',409);
      // The rider app has already checked and closed any QR on screen (settleOrCloseParcelQrBeforeCash).
      if (b.upiQr?.status === 'active') { b.upiQr.status = 'closed'; b.markModified('upiQr'); }
      if (!b.cash.collectedAt) {
        b.cash = { collectionPoint, status:'collected_unreconciled',amountPaise:b.pricing.totalPaise,collectedAt:new Date(),collectorId:partnerId };
        b.paymentStatus = 'cash_collected';
        await postParcel(b,'cash-collected','parcel_cash_custody','credit',b.pricing.totalPaise,session);
        // Rider wallet: the rider now owes this cash (minus their earning once delivered), so it is
        // settled for the booking at once instead of waiting for a per-parcel deposit confirmation.
        b.cash.settlement = 'rider_wallet'; b.cash.status = 'reconciled'; b.cash.reconciledAt = new Date(); b.cash.evidence = 'Settled through the rider wallet';
        await postParcel(b,'cash-deposit','parcel_cash_custody','debit',b.pricing.totalPaise,session);
        await postParcel(b,'cash-deposit-verified','parcel_collections','credit',b.pricing.totalPaise,session);
        await parcelCashToWallet(b,session);
        parcelEvent(b,actor,'cash_collected');
      }
    } else if (action === 'exception') {
      if (!['driver_assigned','driver_arriving','arrived_at_pickup','picked_up','in_transit','arrived_at_dropoff'].includes(b.status)) failParcel('Exception unavailable',409);
      const reasons = ['unreachable_recipient','invalid_address','prohibited_parcel','recipient_refusal','payment_refusal','operational_failure'];
      if (!reasons.includes(input.reason)) failParcel('Supported exception reason required');
      b.exception = { reason:input.reason, priorState:b.status, by:partnerId, at:new Date(), status:'admin_review' }; b.finance.held = true;
      parcelEvent(b,actor,'exception','delivery_failed',input.reason);
      // Retain the reservation until admin decides custody/return handling.
    } else if (action === 'customer_not_available') {
      // Dry run: the rider reached the pickup (GPS-verified), waited the free time and the sender did not come.
      if (b.status !== 'arrived_at_pickup') failParcel('You can mark the sender not available only at the pickup point.',409);
      const w = parcelWaiting(b,'pickup'), charge = parcelCancellationCharge(b);
      if (!w || !charge) failParcel('This booking has no cancellation charge (charges are off, or your arrival was not confirmed at the pickup point). Use "Need help" instead.',409);
      if (!w.frozen && new Date() < new Date(w.freeUntil)) failParcel(`Please wait until ${new Date(w.freeUntil).toLocaleTimeString('en-IN',{ timeZone:'Asia/Kolkata', hour:'numeric', minute:'2-digit' })} (free waiting time) and call the sender before marking them not available.`,409);
      if (b.cash?.collectedAt || b.cash?.method === 'upi_qr') failParcel('The sender has paid, so they are here. Ask them for the pickup code.',409);
      if (Number.isFinite(input.lat) && Number.isFinite(input.lng)) {
        const km = distanceKm(input, b.details.pickup), metres = Number.isFinite(km) ? Math.round(km * 1000) : 0, radius = b.pricing.policy.charges.arrivalRadiusMetres;
        if (metres > radius) failParcel(`You are about ${metres} m from the pickup point. Go back to the pickup point to mark the sender not available.`,409);
      }
      const rider = b.partnerId;
      await cancelParcelWithCharge(b, session, { actor, action:'customer_not_available', reason:'The sender was not available at the pickup point', charge });
      await startParcelFraudWatch(b, { partnerId:rider, by:'driver', reason:'customer_not_available', session });
    } else if (action === 'rider_cancel') {
      // Before pickup only; the booking goes back to other riders (the controller sends it out again).
      await riderCancelParcel(b, p, input, session);
    } else if (action === 'add_parking') {
      addParcelParking(b, partnerId, input);
      parcelEvent(b,actor,'parking_added');
    } else failParcel('Unsupported driver action');
    touchParcel(b); await b.save({ session }); return b;
  });
}
