import crypto from 'node:crypto';
import Parcel, { PARCEL_REVIEW_STATES } from '../models/ParcelDelivery.js';
import Partner from '../models/DeliveryPartner.js';
import User from '../models/User.js';
import Order from '../models/Order.js';
import Delivery from '../models/Delivery.js';
import Return from '../models/Return.js';
import { licenceExpired, riderPickupPosition } from './riderEligibility.service.js';
import { maxConcurrentDeliveries } from './riderCapacity.service.js';
import { distanceKm } from '../utils/geo.js';
import { financialTransaction } from './financeSafety.service.js';
import { requireParcel, parcelFlags, failParcel, parcelOperationalHold } from './parcelPolicy.service.js';
import { RETURN_PICKUP_STATUS } from '../constants/enums.js';
import { parcelEvent, parcelVersion, touchParcel, releaseParcelRider, parcelAdminQueueDeadline, parcelAutoCancelExpired, parcelSearchStart, parcelDriverBoostPaise } from './parcelWorkflow.service.js';
import { notifyUser, notifyRider, notifyAllAdmins } from './notification.service.js';
import { parcelOfferRecipients } from './parcelOffers.js';
import { activeGoTo, goToIneligibility, goToRouteFilter } from './goTo.service.js';
import { parcelDebtLimitReason } from './riderWallet.service.js';
import { riderSuspended, sweepParcelFraudWatchesOnce } from './parcelCharges.service.js';
import { riderComplianceBlock, complianceReasonText } from './vehicleCompliance.service.js';
import { setParcelProofPlan } from './parcelProof.service.js';
import ParcelPolicy from '../models/ParcelPolicy.js';
import { reviewRiderMismatch, reviewUserIds } from '../models/_reviewAccounts.js';
export async function parcelRiderIneligibility(p,b,session,reserved = false) {
  const c = b.pricing.policy;
  if (!p || p.status !== 'approved') return 'approval_required';
  if (riderSuspended(p)) return 'suspended';
  if (licenceExpired(p)) return 'licence_expired';
  if (p.parcelReturnClaim?.token) return 'return_pickup_in_progress';
  if (p.parcelReservation?.bookingId && String(p.parcelReservation.bookingId) !== String(b._id)) return 'reserved_for_another_parcel';
  if (!p.isAvailable && !reserved) return 'off_duty';
  // A vehicle booking goes only to riders whose registered vehicle can carry it.
  const vehicleTypes = b.details?.vehicle?.riderVehicleTypes;
  if (vehicleTypes?.length && !vehicleTypes.includes(p.vehicleType)) return 'vehicle_mismatch';
  // Vehicle and driver documents (services/vehicleCompliance.service.js). Null while checks are warn-only.
  const compliance = await riderComplianceBlock(p,{vehicle:b.details?.vehicle,config:c,weightKg:b.details?.weightKg,session});
  if (compliance) return compliance;
  const u = await User.findById(p.userId).select('isActive roles').session(session);
  if (!u?.isActive || !u.roles?.includes('delivery')) return 'account_unavailable';
  if (await reviewRiderMismatch(b,p.userId,session)) return 'account_unavailable';
  // A store reviewer can be anywhere, so location rules do not apply to review parcels.
  if (b.isReview) return parcelRiderBusy(p,c,session);
  const origin = p.currentLocation, km = distanceKm(origin,b.details.pickup);
  // Require a fresh current fix for cash and parcel custody. A home pin is not live availability.
  const age = Date.now()-new Date(p.currentLocation?.updatedAt || 0).getTime();
  if (!origin || km === undefined || !p.currentLocation?.updatedAt) return 'missing_location';
  if (!Number.isFinite(age) || age > c.locationMaxAgeSeconds*1000) return 'location_outdated';
  if (age < -60000) return 'location_clock_invalid';
  // Go To mode: the route rules (corridor, direction, detour, pickup distance) replace radius and zones.
  const goToReason = activeGoTo(p) ? goToIneligibility(p,b.details.pickup,b.details.dropoff) : undefined;
  if (goToReason) return goToReason;
  if (goToReason === undefined && km > c.assignmentRadiusKm) return 'outside_pickup_radius';
  if (goToReason === undefined && p.deliveryRadiusKm != null && km > p.deliveryRadiusKm) return 'outside_rider_radius';
  // Service area: as for shop orders, the rider covers the parcel when its pickup OR drop pincode
  // is one of theirs. A drop in a neighbouring pincode still counts when it lies within the
  // rider's own service radius (e.g. 10 km), so a short trip across a pincode line is not lost.
  const zones = (p.zones || []).map(String);
  if (goToReason === undefined && zones.length && !zones.includes(String(b.details.pickup.pincode)) && !zones.includes(String(b.details.dropoff.pincode))) {
    const dropKm = distanceKm(origin, b.details.dropoff);
    if (p.deliveryRadiusKm == null || dropKm === undefined || dropKm > p.deliveryRadiusKm) return 'zones_mismatch';
  }
  // Cash parcels stop once the rider would owe more than the admin's limit (online parcels still come).
  if (await parcelDebtLimitReason(p._id,b,session)) return 'cash_debt_limit';
  return parcelRiderBusy(p,c,session);
}
async function parcelRiderBusy(p,c,session) {
  const orders = await Order.countDocuments({deliveryPartnerId:p._id,status:{$nin:['delivered','cancelled','returned','refunded']}}).session(session);
  const returns = await Delivery.countDocuments({partnerId:p._id,direction:'return_pickup',status:{$nin:['rejected','delivered','failed']}}).session(session);
  const pendingReturn = await Return.exists({'pickup.partnerId':p._id,'pickup.status':{$in:[RETURN_PICKUP_STATUS.ASSIGNED,RETURN_PICKUP_STATUS.PICKED_UP]}}).session(session);
  const limit = Math.min(c.maxActiveTasks,maxConcurrentDeliveries() || c.maxActiveTasks);
  if (orders+returns !== 0 || pendingReturn) return 'busy_with_delivery';
  return limit >= 1 ? null : 'tasks_disabled';
}
// What an admin is told when the rider they picked cannot take the booking.
const PARCEL_RIDER_REASON_TEXT = {
  approval_required:'This rider is not approved.', suspended:'This rider is suspended from parcel work.', licence_expired:'This rider\'s driving licence has expired.',
  return_pickup_in_progress:'This rider is on a return pickup.', reserved_for_another_parcel:'This rider is already on another parcel.', off_duty:'This rider is off duty.',
  vehicle_mismatch:'This rider\'s vehicle cannot carry this booking\'s vehicle category.', account_unavailable:'This rider\'s account is inactive.',
  missing_location:'This rider has not shared a location yet.', location_outdated:'This rider\'s location is out of date. Ask them to open the app.', location_clock_invalid:'This rider\'s phone clock is wrong.',
  outside_pickup_radius:'This rider is too far from the pickup.', outside_rider_radius:'The pickup is outside this rider\'s own delivery radius.', zones_mismatch:'The pickup and drop are outside this rider\'s service area.',
  off_route:'This rider is in Go To mode and the parcel is off their route.', wrong_direction:'This rider is in Go To mode heading the other way.',
  cash_debt_limit:'This rider owes too much cash to take a pay-on-delivery parcel.', busy_with_delivery:'This rider is busy with another delivery.', tasks_disabled:'Parcel tasks are switched off in the policy.',
};
export const parcelRiderReasonText = (reason, config) => PARCEL_RIDER_REASON_TEXT[reason] || complianceReasonText(reason, config) || 'This rider cannot take this booking right now.';
export async function eligibleParcelRider(p,b,session,reserved = false) {return !await parcelRiderIneligibility(p,b,session,reserved);}
export const dispatchReady = b => !b.cancellation && !parcelOperationalHold(b) && (b.paymentMethod === 'online' ? b.paymentStatus === 'paid' : b.paymentStatus === 'cash_due');
const rupees = paise => { const r = (Number(paise) || 0) / 100; return `₹${Number.isInteger(r) ? r : r.toFixed(2)}`; };
// The offer push is the whole offer for a rider whose phone is in their pocket, like an order's
// RIDER_PING: what they earn and how long they have. No addresses (shared only after accepting).
// "parcel", or the booking type the customer chose (Home Shifting …) so the rider knows what the job is.
const typeName = b => (b.details?.bookingType && b.details.bookingType.code !== 'parcel' ? b.details.bookingType.name : '');
const requestWord = b => typeName(b) || 'parcel';
/** The customer texts below, for goods that are not a parcel (Home Shifting …): grammar kept right. */
export const goodsWording = text => String(text || '')
  .replace(/\byour parcel has been\b/gi, m => (m[0] === 'Y' ? 'Your' : 'your') + ' goods have been')
  .replace(/\byour parcel is\b/gi, m => (m[0] === 'Y' ? 'Your' : 'your') + ' goods are')
  .replace(/\bthe parcel\b/g, 'the goods').replace(/\byour parcel\b/gi, m => (m[0] === 'Y' ? 'Your' : 'your') + ' goods')
  .replace(/^Parcel\b/, 'Goods').replace(/\bparcel booking\b/g, 'booking');
export function parcelOfferNotice(b, rider) {
  const offer = b.assignment.offer, seconds = Math.max(0, Math.round((new Date(offer.expiresAt) - Date.now()) / 1000));
  return {
    event: 'PARCEL_OFFER',
    dedupeKey: `PARCEL_OFFER:${b._id}:${offer.token}:${rider}`,
    title: parcelDriverBoostPaise(b) ? `Boosted ${requestWord(b)} request — earn ${rupees(b.pricing?.driverPaise)} (incl. +${rupees(parcelDriverBoostPaise(b))} boost)` : `New ${requestWord(b)} request — earn ${rupees(b.pricing?.driverPaise)}`,
    message: `Accept within ${seconds} seconds. Open the app to accept or decline.`,
    metadata: { parcelDeliveryId: String(b._id), expiresAt: new Date(offer.expiresAt).toISOString() },
    route: '/delivery/parcels',
  };
}
// What the customer is told after each step (the booking's latest history action). Each step has its own text:
// identical pushes for the same parcel within 4 s are dropped as duplicates (notification.service isRecentDuplicate),
// and a rider taps "Arrived" then "Send code" within seconds. Codes stay out of the push; the app shows them.
const PARCEL_CUSTOMER_TEXT = {
  offer_accepted: ['Delivery partner assigned', 'A delivery partner has accepted your parcel.'],
  driver_arriving: ['Delivery partner on the way', 'Your delivery partner is heading to the pickup point.'],
  arrived_at_pickup: ['Delivery partner has arrived', 'Your delivery partner is at the pickup point.'],
  pickup_code: ['Pickup code ready', 'Open the app to see your pickup code and share it with the delivery partner.'],
  verify_pickup: ['Parcel picked up', 'Your parcel has been picked up.'],
  confirm_pickup: ['Parcel picked up', 'Your parcel has been picked up.'],
  in_transit: ['Parcel on the way', 'Your parcel is on the way to the drop point.'],
  arrived_at_dropoff: ['Delivery partner at drop point', 'Your delivery partner has reached the drop point.'],
  delivery_code: ['Delivery code ready', 'Open the app to see the delivery code and share it with the person receiving the parcel.'],
  verify_delivery: ['Parcel delivered', 'Your parcel has been delivered.'],
  confirm_delivery: ['Parcel delivered', 'Your parcel has been delivered.'],
  expired_no_driver: ['Booking cancelled: no partner available', 'We could not find a delivery partner in time. Your booking is cancelled and any payment is refunded to your Bulkimart wallet.'],
  // Waiting, cancellation and parking charges (services/parcelCharges.service.js).
  cancelled_by_customer: b => b.cancellation?.chargePaise ? ['Booking cancelled', `Your booking is cancelled. A cancellation charge of ${rupees(b.cancellation.chargePaise)} applies because your delivery partner had reached the pickup point.${b.finance?.walletRefund ? ' The rest of your payment is back in your Bulkimart wallet.' : ''}`] : null,
  customer_not_available: b => ['Booking cancelled: sender not available', `Your delivery partner waited at the pickup point but could not reach you, so the booking is cancelled. A cancellation charge of ${rupees(b.cancellation?.chargePaise)} applies.${b.finance?.walletRefund ? ' The rest of your payment is back in your Bulkimart wallet.' : ''}`],
  charge_declined: () => ['Parking charge removed', 'Our team checked the parking charge you declined and removed it from your bill.'],
  charge_approved: b => b.history?.at(-1)?.actorType === 'admin' ? ['Parking charge approved', 'Our team checked the parking receipt and approved the charge.'] : ['Parking charge approved', 'Thank you. The parking charge is added to your bill.'],
  rider_cancelled: () => ['Finding you another delivery partner', 'Your delivery partner had to cancel. We are finding you another partner. If you no longer need this delivery, you can cancel it in the app.'],
  parking_added: b => { const p = (b.charges?.items || []).filter(i => i.kind === 'parking').at(-1); return p?.status === 'pending' ? ['Approve a parking charge', `Your delivery partner paid ${rupees(p.amountPaise)} for parking. Open the app to approve it.`] : p ? ['Parking charge added', `A parking charge of ${rupees(p.amountPaise)} paid by your delivery partner was added to your bill.`] : null; },
};
const PARCEL_SILENT_FOR_CUSTOMER = new Set(['fraud_reviewed', 'charge_disputed', 'proof_required']);
export async function notifyParcel(b, { offered = [] } = {}) {
  // Financial commits precede best-effort notifications; no addresses or proof codes.
  const opts = { event:'PARCEL_UPDATED',dedupeKey:`PARCEL:${b._id}:${b.__v}:customer`,title:'Parcel delivery update',message:'Open Parcel Deliveries for the latest status.',metadata:{parcelDeliveryId:String(b._id)},route:`/parcel-delivery/track/${b._id}` };
  const last = b.history?.at(-1)?.action;
  const text = PARCEL_CUSTOMER_TEXT[last];
  const resolved = typeof text === 'function' ? text(b) : text;
  const [plainTitle, message] = resolved || [opts.title, opts.message];
  // A Home Shifting (or other non-parcel) booking says so in the title and talks about "goods", not "parcel".
  // The general "update" push names the booking type and points to the app (not "Parcel Deliveries").
  const generic = !resolved;
  const title = typeName(b) ? `${typeName(b)}: ${generic ? 'Booking update' : goodsWording(plainTitle)}` : plainTitle;
  const body = typeName(b) ? (generic ? 'Open the app for the latest status of your booking.' : goodsWording(message)) : message;
  // Internal review steps are not news for the customer.
  const jobs = PARCEL_SILENT_FOR_CUSTOMER.has(last) ? [] : [notifyUser(String(b.customerId),{ ...opts, title, message:body })];
  // Riders who were just offered this booking get the offer itself, not a second "update" push.
  const fresh = new Set(b.assignment.offer ? offered.map(String) : []);
  for (const rider of fresh) jobs.push(notifyRider(rider, parcelOfferNotice(b, rider)));
  const recipients = new Set([...parcelOfferRecipients(b.assignment.offer), ...b.assignment.attempts.map(a=>String(a.partnerId)), ...(b.partnerId?[String(b.partnerId)]:[])]);
  for (const rider of recipients) if (!fresh.has(rider)) jobs.push(notifyRider(rider,{...opts,dedupeKey:`PARCEL:${b._id}:${b.__v}:${rider}`,route:'/delivery/parcels'}));
  if (b.status === 'needs_admin_assignment') jobs.push(notifyAllAdmins({...opts,route:'/admin/parcel-delivery'}));
  const review = parcelReviewAlert(b);
  if (review) jobs.push(notifyAllAdmins({ event:'PARCEL_UPDATED', ...review, metadata:{ parcelDeliveryId:String(b._id) }, route:`/admin/parcel-delivery?parcel=${b._id}` }));
  await Promise.allSettled(jobs);
}
const RIDER_PROBLEMS = { unreachable_recipient:'the contact person is not answering', invalid_address:'they cannot find the address', prohibited_parcel:'the parcel contains an item that is not allowed', recipient_refusal:'the recipient does not want the parcel', payment_refusal:'the cash payment was refused', operational_failure:'of another pickup or delivery problem' };
// Admins are alerted once, by the event that paused the booking, not by later updates while it waits for review.
export function parcelReviewAlert(b) {
  const last = b.history?.at(-1), ref = `Parcel #${String(b.reference || b._id).slice(-6).toUpperCase()}`;
  if (!PARCEL_REVIEW_STATES.includes(b.status) || last?.status !== b.status) return null;
  if (last.action === 'exception') return { title:`${ref} needs help`, message:`The delivery partner asked for help because ${RIDER_PROBLEMS[b.exception?.reason] || 'of a delivery problem'}. The delivery is paused until you continue it or close it.` };
  if (last.action === 'cancellation_requested') return { title:`${ref} cancellation requested`, message:'The customer asked to cancel. The delivery is paused until you approve or decline the request.' };
  return null;
}
export async function assignParcel(id,{partnerId,actor,version,reason} = {}) {
  requireParcel(partnerId?'admin_fallback':'auto_assignment');
  let offered = [], waiting = false;
  const b = await financialTransaction(async session => {
    offered = []; waiting = false; // a retried transaction starts over
    const b = await Parcel.findById(id).session(session);
    if (!b) failParcel('Booking not found',404);
    if (partnerId) { parcelVersion(b,version); if (!reason || typeof reason !== 'string' || reason.length > 500) failParcel('Assignment reason required'); }
    if (!dispatchReady(b)) failParcel('Booking is not dispatch eligible',409);
    if (partnerId && b.status !== 'needs_admin_assignment') failParcel('Manual assignment requires the fallback queue',409);
    if (!['searching_for_driver','needs_admin_assignment'].includes(b.status)) return b;
    if (!partnerId && b.status === 'needs_admin_assignment') return b;
    const offer = b.assignment.offer;
    if (offer && new Date(offer.expiresAt) > new Date()) return b;
    if (offer) {
      for (const old of b.assignment.attempts.filter(x=>x.token === offer.token && x.outcome === 'offered')) {old.outcome='timeout';old.resolvedAt=new Date();}
      await releaseParcelRider(b,session); delete b.assignment.offer;
    }
    let candidates = [];
    if (partnerId) candidates = [await Partner.findById(partnerId).session(session)];
    else if (b.isReview) candidates = await Partner.find({status:'approved',isAvailable:true,userId:{$in:await reviewUserIds(session)},_id:{$nin:b.assignment.excludedPartnerIds || []}}).session(session);
    else if (new Set(b.assignment.attempts.map(a=>a.token)).size < b.pricing.policy.maxAttempts) {
      const lat = b.details.pickup.lat, lng = b.details.pickup.lng, delta = b.pricing.policy.assignmentRadiusKm/111;
      candidates = await Partner.find({status:'approved',isAvailable:true,'parcelReservation.bookingId':{$exists:false},'parcelReturnClaim.token':{$exists:false},
        ...(b.details.vehicle?.riderVehicleTypes?.length?{vehicleType:{$in:b.details.vehicle.riderVehicleTypes}}:{}),
        // Riders near the pickup, plus Go To riders whose route passes it (eligibility decides).
        $or:[{'currentLocation.lat':{$gte:lat-delta,$lte:lat+delta},'currentLocation.lng':{$gte:lng-delta/Math.max(.1,Math.cos(lat*Math.PI/180)),$lte:lng+delta/Math.max(.1,Math.cos(lat*Math.PI/180))}},goToRouteFilter({lat,lng})]}).session(session);
      // Riders who declined this round, or cancelled this booking before, are not offered it again.
      const excluded = new Set((b.assignment.excludedPartnerIds || []).map(String));
      candidates = candidates.filter(p=>!excluded.has(String(p._id)) && !b.assignment.attempts.some(a=>String(a.partnerId) === String(p._id) && a.outcome === 'rejected')).sort((a,c)=>distanceKm(riderPickupPosition(a),b.details.pickup)-distanceKm(riderPickupPosition(c),b.details.pickup));
    }
    const selected = [];
    let manualReason = null;
    for (const p of candidates) {
      const why = await parcelRiderIneligibility(p,b,session);
      if (why) { if (partnerId) manualReason = why; continue; }
      selected.push(String(p._id));
    }
    if (!selected.length) {
      // The admin picked this rider: say exactly why they cannot take it.
      if (partnerId) failParcel(parcelRiderReasonText(manualReason || 'approval_required',b.pricing.policy),409);
      requireParcel('admin_fallback');
      // No rider qualifies right now (none online nearby, or their location is a few minutes old).
      // Keep searching instead of handing over to an admin at once: the 30 s sweep retries until the
      // admin's own window (time to accept × offer rounds) has passed, then the admin queue takes over.
      const rounds = new Set(b.assignment.attempts.map(a=>a.token)).size, policy = b.pricing.policy;
      const firstMiss = !b.assignment.searchStartedAt;
      // The search began at booking, at online payment, or at the latest fare boost (which restarts it).
      if (firstMiss) b.assignment.searchStartedAt = parcelSearchStart(b);
      const searchedMs = Date.now() - new Date(b.assignment.searchStartedAt).getTime();
      if (rounds < policy.maxAttempts && searchedMs < policy.acceptanceSeconds * 1000 * policy.maxAttempts) {
        waiting = true;
        if (!firstMiss) return b; // nothing changed: no save, no version bump, no notification
        b.assignment.reason = 'waiting_for_driver';
        touchParcel(b); await b.save({session}); return b;
      }
      b.assignment.reason = rounds >= policy.maxAttempts?'attempts_exhausted':'no_eligible_driver';
      parcelEvent(b,{type:'system'},'admin_fallback','needs_admin_assignment',b.assignment.reason);
    } else {
      const attempt = {number:new Set(b.assignment.attempts.map(a=>a.token)).size+1,token:crypto.randomUUID(),offeredAt:new Date(),expiresAt:new Date(Date.now()+b.pricing.policy.acceptanceSeconds*1000),outcome:'offered',by:actor?.id,reason};
      for (const rider of selected) b.assignment.attempts.push({...attempt,partnerId:rider});
      b.assignment.offer = {...attempt,partnerIds:selected};
      offered = selected;
      parcelEvent(b,actor || {type:'system'},partnerId?'manual_offer':'automatic_offer','searching_for_driver',reason);
    }
    touchParcel(b); await b.save({session}); return b;
  });
  // Still quietly searching: the customer's screen already says so; no push every retry.
  if (!waiting) await notifyParcel(b, { offered });
  return b;
}
export async function respondParcelOffer(id,partnerId,input) {
  requireParcel('fulfilment');
  const b = await financialTransaction(async session => {
    const b = await Parcel.findById(id).session(session), offer = b?.assignment.offer;
    if (!b || !offer || !parcelOfferRecipients(offer).includes(String(partnerId))) failParcel('Offer no longer available',409);
    // Other recipients may reject without invalidating this rider's offer.
    // The batch token, status and expiry identify the live offer; the transaction
    // serializes both the booking winner and the rider's capacity claim.
    if (b.status !== 'searching_for_driver' || offer.token !== input.token || new Date(offer.expiresAt) <= new Date() || !dispatchReady(b)) failParcel('Offer expired or no longer available',409);
    const p = await Partner.findById(partnerId).session(session);
    const attempt = b.assignment.attempts.find(x=>x.token === offer.token && String(x.partnerId) === String(partnerId) && x.outcome === 'offered');
    if (!attempt) failParcel('Offer no longer available',409);
    if (!['accept','reject'].includes(input.action)) failParcel('Accept or reject required');
    if (input.action === 'accept') {
      const legacyReservation = offer.partnerId && String(p?.parcelReservation?.bookingId) === String(b._id);
      if (!await eligibleParcelRider(p,b,session,Boolean(legacyReservation))) failParcel('Driver no longer eligible',409);
      const claimed = await Partner.findOneAndUpdate({_id:p._id,status:'approved',...(legacyReservation?{'parcelReservation.bookingId':b._id}:{isAvailable:true,'parcelReservation.bookingId':{$exists:false}}),'parcelReturnClaim.token':{$exists:false}},{$set:{isAvailable:false,parcelReservation:{bookingId:b._id,previousDuty:true}},$inc:{__v:1}},{session,returnDocument:'after'});
      if (!claimed) failParcel('Driver no longer eligible',409);
      b.partnerId = partnerId; attempt.outcome='accepted';
      // Pickup/delivery checks for this trip (live settings, this rider's strict checks, any admin requirement).
      const liveConfig = (await ParcelPolicy.findById('parcel').select('config.proof').session(session).lean())?.config;
      setParcelProofPlan(b, claimed, liveConfig);
      for (const other of b.assignment.attempts.filter(a=>a.token === offer.token && a.outcome === 'offered')) {other.outcome='withdrawn';other.resolvedAt=new Date();}
      delete b.assignment.offer;
      parcelEvent(b,{id:partnerId,type:'driver'},'offer_accepted','driver_assigned');
    } else {
      attempt.outcome='rejected'; await releaseParcelRider(b,session);
      const remaining = parcelOfferRecipients(offer).filter(r=>r !== String(partnerId));
      if (remaining.length) b.assignment.offer = {...offer,partnerId:undefined,partnerIds:remaining};
      else delete b.assignment.offer;
      parcelEvent(b,{id:partnerId,type:'driver'},'offer_rejected');
    }
    attempt.resolvedAt=new Date();
    touchParcel(b); await b.save({session}); return b;
  });
  if (input.action === 'reject' && !b.assignment.offer) return assignParcel(b._id);
  await notifyParcel(b); return b;
}
let sweeping = false;
export async function sweepParcelsOnce() {
  if (sweeping || !parcelFlags().auto_assignment || !parcelFlags().admin_fallback) return {processed:0};
  sweeping = true;
  try {
    const rows = await Parcel.find({status:'searching_for_driver',$or:[{'assignment.offer':{$exists:false}},{'assignment.offer.expiresAt':{$lte:new Date()}}]}).select('_id').sort({createdAt:1}).limit(50);
    for (const row of rows) { try { await assignParcel(row._id); } catch { /* Durable state remains for next sweep. */ } }
    // Bookings nobody picked up from the admin queue in time are cancelled and refunded (parcelAutoCancelExpired
    // re-checks the deadline inside its transaction, so a booking assigned meanwhile is left alone).
    // Every queued booking is checked (not just the first page): ones with auto-cancel off or not yet due must not
    // hide expired ones behind them. Only the cancellations themselves are capped per sweep.
    const queued = Parcel.find({status:'needs_admin_assignment',partnerId:null,cancellation:null}).select('_id status partnerId cancellation history pricing.policy.adminQueueSeconds').lean().cursor();
    let expired = 0;
    for await (const row of queued) {
      if (expired >= 50) break;
      const deadline = parcelAdminQueueDeadline(row);
      if (!deadline || deadline.cancelAt > new Date()) continue;
      try { const b = await parcelAutoCancelExpired(row._id); if (b) { expired++; await notifyParcel(b); } } catch { /* Retried on the next sweep. */ }
    }
    await queued.close().catch(() => {});
    // Riders watched after a cancellation (possible off-app deals).
    await sweepParcelFraudWatchesOnce().catch(() => {});
    return {processed:rows.length,expired};
  } finally { sweeping=false; }
}
