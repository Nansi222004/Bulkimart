import mongoose from 'mongoose';
import Parcel, { PARCEL_REVIEW_STATES } from '../models/ParcelDelivery.js';
import Quote from '../models/ParcelQuote.js';
import Policy from '../models/ParcelPolicy.js';
import Partner from '../models/DeliveryPartner.js';
import { riderVehicleDisplay } from '../utils/riderVehicles.js';
import User from '../models/User.js';
import { distanceKm, parseLocation } from '../utils/geo.js';
import { activeGoTo, goToArrivalCheck } from '../services/goTo.service.js';
import Payment from '../models/Payment.js';
import Ledger from '../models/SellerLedgerEntry.js';
import { ok, created, paginated, getPagination } from '../utils/response.js';
import { financialTransaction } from '../services/financeSafety.service.js';
import { diffAuditFields, recordDomainAudit } from '../services/auditDiff.service.js';
import { parcelCashReturnedToWallet } from '../services/riderWallet.service.js';
import { parcelFlags, requireParcel, parcelPermission, validateParcelPolicy, failParcel, boundedText, parcelOperationalHold, parcelCashCollectionPoints, parcelVehicles, parcelVehicleStatus } from '../services/parcelPolicy.service.js';
import { quoteParcel, bookParcel, parcelDTO, parcelCustomerCancel, boostParcel, parcelDriverAction, parcelVersion, parcelEvent, releaseParcelRider, touchParcel, postParcel, ownedParcel } from '../services/parcelWorkflow.service.js';
import { parcelRiderRoute, riderRouteTo } from '../services/parcelRiderRoute.service.js';
import { assignParcel, respondParcelOffer, notifyParcel, parcelRiderIneligibility, parcelRiderReasonText } from '../services/parcelAssignment.service.js';
import { riderComplianceWarnings } from '../services/vehicleCompliance.service.js';
import { requireParcelProof, setRiderStrictChecks, proofKeptOnReassign } from '../services/parcelProof.service.js';
import { parcelOfferFilter } from '../services/parcelOffers.js';
import { initiateParcelPayment, verifyParcelPayment, approveParcelRefund, executeParcelRefund, refundParcelToWallet, autoRefundParcelToWallet } from '../services/parcelPayment.service.js';
import { reconcileCreationAttempt } from '../services/paymentRecovery.service.js';
import { createParcelUpiQr, refreshParcelUpiQr, settleOrCloseParcelQrBeforeCash } from '../services/parcelUpiQr.service.js';
import { buildScopedMongoFilter, assertRecordAccess } from '../services/recordAccess.service.js';
import { resolveMaskedFieldsForRequest, getMaskingPolicy, maskPhoneValue, maskAddressValue } from '../services/masking.service.js';
import { parcelCustomerDues, payParcelDues, decideParcelCharge, decideParcelFraud, startParcelFraudWatch, notifyParcelFraud, riderCancellationsOverview, decideRiderStrike, parcelChargesSummary } from '../services/parcelCharges.service.js';
import { recordRiderCancellation } from '../services/cancellationCharges.service.js';
import { submitVehicleChange } from '../services/vehicleCatalog.service.js';
import { parcelBookingForm, parcelBookingTypesView, effectiveParcelConfig, parcelServiceView } from '../services/parcelPolicy.service.js';

const maskParcelDtoForAdmin = async (req, dtoOrList) => {
  if (req.parcelMode !== 'admin' && req.userType !== 'admin') return dtoOrList;
  const maskedSet = await resolveMaskedFieldsForRequest(req);
  if (!maskedSet.size || dtoOrList == null) return dtoOrList;
  const policy = await getMaskingPolicy();
  const cDigits = policy?.rules?.customer_phone?.showLastDigits ?? 4;
  const maskEndpoint = (point) => {
    if (!point || typeof point !== 'object') return point;
    let next = point;
    if (maskedSet.has('customer_address')) next = maskAddressValue(next);
    if (maskedSet.has('customer_phone') && next.phone) next = { ...next, phone: maskPhoneValue(next.phone, cDigits) };
    return next;
  };
  const maskOne = (d) => {
    if (!d || typeof d !== 'object' || !d.details) return d;
    return {
      ...d,
      details: {
        ...d.details,
        ...(d.details.pickup ? { pickup: maskEndpoint(d.details.pickup) } : {}),
        ...(d.details.dropoff ? { dropoff: maskEndpoint(d.details.dropoff) } : {}),
      },
    };
  };
  return Array.isArray(dtoOrList) ? dtoOrList.map(maskOne) : maskOne(dtoOrList);
};
// productionBlocked stays in the answer: the website and the installed customer apps show parcels only when it is false.
export const capabilities = (_req,res) => ok(res,{...parcelFlags(),productionBlocked:false});
const canReadFinance = req => req.userType==='admin' && (req.user.role==='superAdmin' || req.user.permissions?.includes('manage_finance'));
async function driverSummaries(ids) {
  const partners=await Partner.find({_id:{$in:[...new Set(ids.filter(Boolean).map(String))]}}).select('userId zones vehicleType parcelStrictChecks').lean();
  const users=await User.find({_id:{$in:partners.map(p=>p.userId)}}).select('name').lean();
  const names=new Map(users.map(u=>[String(u._id),u.name]));
  return partners.map(p=>({_id:p._id,name:names.get(String(p.userId))||'Delivery partner '+String(p._id).slice(-4).toUpperCase(),zones:p.zones,vehicleType:p.vehicleType,
    ...(p.parcelStrictChecks?.on?{strictChecks:{on:true,reason:p.parcelStrictChecks.reason,byName:p.parcelStrictChecks.byName,at:p.parcelStrictChecks.at}}:{})}));
}
// The assigned rider as the customer sees them. Phone and vehicle number only while the delivery is under way.
const TRIP_LINE_STATES=['searching_for_driver','needs_admin_assignment','driver_assigned','driver_arriving','arrived_at_pickup','picked_up','in_transit','arrived_at_dropoff'];
const RIDER_CONTACT_STATES=['driver_assigned','driver_arriving','arrived_at_pickup','picked_up','in_transit','arrived_at_dropoff'];
async function customerPartnerView(b) {
  const active=RIDER_CONTACT_STATES.includes(b.status);
  if(!b.partnerId || (!active && b.status!=='delivered')) return undefined;
  const p=await Partner.findById(b.partnerId).select('userId vehicleType vehicleNo rating ratingCount currentLocation').lean(); if(!p) return undefined;
  const u=await User.findById(p.userId).select('name phone avatar').lean();
  const location=active?riderLiveLocation(p):undefined;
  // The road to the rider's next stop: the map's line and the "Pickup in N mins" ETA.
  const route=location?await parcelRiderRoute(b,location):null;
  return { name:u?.name||'Your delivery partner', vehicleType:p.vehicleType, ...riderVehicleDisplay(p.vehicleType), ...(p.ratingCount>0?{rating:p.rating}:{}), ...(u?.avatar?{avatar:u.avatar}:{}), ...(active?{phone:u?.phone,vehicleNo:p.vehicleNo,...(location?{location}:{}),...(route?{route}:{})}:{}) };
}
// Where the rider is, for the customer's map: only a recent GPS fix (a stale point would mislead).
const RIDER_LOCATION_MAX_AGE_MS=10*60*1000;
function riderLiveLocation(p) {
  const l=p?.currentLocation, at=l?.updatedAt&&new Date(l.updatedAt);
  if(!Number.isFinite(l?.lat)||!Number.isFinite(l?.lng)||!at||Date.now()-at.getTime()>RIDER_LOCATION_MAX_AGE_MS) return undefined;
  return { lat:l.lat, lng:l.lng, updatedAt:at };
}
// The assigned rider shares GPS during the trip. Saved as the rider's current position (one source for
// dispatch and tracking) and pushed straight to the customer's open tracking screen.
export async function riderLocation(req,res) {
  const parsed=parseLocation(req.body,{requireCoords:true}); if(!parsed.ok) failParcel(parsed.message);
  const b=await Parcel.findOne({_id:req.params.id,partnerId:req.parcelPartner._id,status:{$in:RIDER_CONTACT_STATES}}).select('customerId status').lean();
  if(!b) failParcel('No active parcel trip found',404);
  const {lat,lng}=parsed.location, at=new Date();
  await Partner.updateOne({_id:req.parcelPartner._id},{$set:{currentLocation:{lat,lng,updatedAt:at}}});
  await goToArrivalCheck(req.parcelPartner,{lat,lng});
  try { const { emitToUser }=await import('../socket/rooms.js'); emitToUser(b.customerId,'parcel_location_update',{parcelDeliveryId:String(b._id),lat,lng,at}); }
  catch { /* the customer's 10 s refresh still picks the position up */ }
  return ok(res,null,'Location updated');
}
const dtoFor = (req,b) => {
  const dto=parcelDTO(b,req.parcelMode,req.parcelPartner?._id);
  // A Go To rider is offered only parcels along their route; the badge says why.
  if(req.parcelMode==='driver' && dto.offer && activeGoTo(req.parcelPartner)) dto.onTheWay=true;
  if(req.parcelMode==='admin' && !canReadFinance(req)) {
    dto.finance={held:true};
    dto.history=dto.history.map(e=>/^(?:refund_|payment_|cash_|bank_|gateway_|allocate_cancelled_capture)/.test(e.action)?{status:e.status,action:e.action,at:e.at}:e);
  }
  return dto;
};
// ?bookingType=<code>: that booking type's own vehicles, goods, form, terms and payment options (absent = Send
// Parcel, which is what apps released before booking types get). bookingTypes lists every type customers can pick.
export async function catalogue(req,res) {
  requireParcel('catalogue');
  const p=await Policy.findById('parcel');
  if(!p) return ok(res,null);
  const types=parcelBookingTypesView(p.config);
  const wanted=typeof req.query?.bookingType==='string'?req.query.bookingType:'';
  let c=p.config;
  // A type hidden since the customer opened it falls back to Send Parcel (the app sees bookingType missing); if that
  // is hidden too, the plain settings are shown and the quote explains.
  for(const code of [wanted,'']) { try { c=effectiveParcelConfig(p.config,code).config; break; } catch { c=p.config; } }
  return ok(res,{version:p.version,terms:c.terms,categories:c.categories,prohibitedItems:c.prohibitedItems,maxWeightKg:c.typeMaxWeightKg||c.maxWeightKg,maxDimensionCm:c.maxDimensionCm,payDriverEnabled:c.payDriverEnabled,payDriverCategories:c.payDriverCategories,cashCollectionPoint:c.cashCollectionPoint,cashCollectionPoints:parcelCashCollectionPoints(c),areas:c.areas.map(a=>({name:a.name,pincodes:a.pincodes})),vehicles:parcelVehicles(c).map(publicVehicle),customerCancel:c.customerCancel||'instant_before_assignment',charges:parcelChargesSummary(c),bookingForm:parcelBookingForm(c),ready:new Date(c.effectiveAt)<=new Date(),
    service:parcelServiceView(p.config),bookingTypes:types,...(c.bookingType?{bookingType:{code:c.bookingType.code,name:c.bookingType.name,icon:c.bookingType.icon}}:{})});
}
// What customers see of a vehicle. Booking questions go without the driver's share of their charges.
const publicVehicle=v=>({id:v.id,name:v.name,icon:v.icon||'bike',status:parcelVehicleStatus(v),description:v.description||'',maxWeightKg:v.maxWeightKg,dimensionsCm:v.dimensionsCm,
  ...(v.classification?{classification:v.classification}:{}),...(v.imageUrl?{imageUrl:v.imageUrl}:{}),...(v.intendedUsage?{intendedUsage:v.intendedUsage}:{}),
  ...(v.perKgPaise?{perKgPaise:v.perKgPaise,includedKg:v.includedKg||0}:{}),
  ...(v.bookingFields?.some(f=>f.enabled!==false)?{bookingFields:v.bookingFields.filter(f=>f.enabled!==false).map(f=>({key:f.key,label:f.label,type:f.type,required:Boolean(f.required),help:f.help||'',...(f.placeholder?{placeholder:f.placeholder}:{}),...(f.validation?{validation:f.validation}:{}),...(f.maxLength?{maxLength:f.maxLength}:{}),...(f.minLength?{minLength:f.minLength}:{}),...(f.futureOnly?{futureOnly:true}:{}),...(f.maxDaysAhead?{maxDaysAhead:f.maxDaysAhead}:{}),...(f.type==='file'?{accept:f.accept||'any'}:{}),...(f.type==='checkbox'?{feePaise:f.feePaise||0}:{}),...(f.type==='select'?{options:f.options.map(o=>({value:o.value,label:o.label,feePaise:o.feePaise||0}))}:{}),...(f.type==='number'?{min:f.min,max:f.max}:{})}))}:{})});
const quotePricing=x=>({policyVersion:x.policyVersion,totalPaise:x.totalPaise,basePaise:x.basePaise,distancePaise:x.distancePaise,taxPaise:x.taxPaise,weightSurchargePaise:x.weightSurchargePaise||0,handlingFeePaise:x.handlingFeePaise||0,includedKm:x.includedKm||0,bands:x.bands||[],minimumAdjustmentPaise:x.totalPaise-x.basePaise-x.distancePaise-(x.weightSurchargePaise||0)-(x.handlingFeePaise||0),distanceMetres:x.distanceMetres,...(x.chargeableKg?{chargeableKg:x.chargeableKg,perKgPaise:x.perKgPaise}:{}),currency:'INR'});
export async function quote(req,res) {
  const q=await quoteParcel(req.user._id,req.body);
  const policy=q.pricing.policy, options=q.pricing.vehicleOptions;
  let vehicleOptions;
  if(options) {
    const vehicles=options.map(o=>policy.vehicles.find(v=>v.id===o.vehicleId)).filter(Boolean);
    vehicleOptions=options.map(o=>{const v=vehicles.find(x=>x.id===o.vehicleId);// Bookable only with a price and no blocking reason (inactive, too large, no rider nearby). A vehicle with no
      // rider nearby still shows its price. Older apps grey out anything not available.
      return {vehicle:publicVehicle(v),available:Boolean(o.pricing)&&!o.unavailable,...(o.unavailable?{reason:o.unavailable}:{}),etaMinutes:o.etaMinutes??null,...(o.pricing?{pricing:quotePricing({...o.pricing,policyVersion:q.pricing.policyVersion})}:{})};});
  }
  return created(res,{_id:q._id,expiresAt:q.expiresAt,details:q.details,cashCollectionPoints:parcelCashCollectionPoints(policy),route:{distanceMetres:q.pricing.distanceMetres,...q.$locals.route},pinWarnings:q.$locals.pinWarnings || [],service:{id:'parcel',name:'Doorstep delivery',maxWeightKg:policy.maxWeightKg,maxDimensionCm:policy.maxDimensionCm},...(vehicleOptions?{vehicleOptions}:{}),pricing:quotePricing(q.pricing),terms:policy.terms});
}
export async function book(req,res) {
  const b=await bookParcel(req.user._id,req.body,req.get('Idempotency-Key'));
  // A failed provider notification or dispatch never changes booking acceptance.
  if(b.status==='searching_for_driver') { try { await assignParcel(b._id); } catch { /* Durable sweep owns retries. */ } }
  return created(res,parcelDTO(await Parcel.findById(b._id)));
}
export async function list(req,res) {
  const {page,limit,skip}=getPagination(req.query);
  const filter=req.parcelMode==='customer'?{customerId:req.user._id}:req.parcelMode==='driver'?{$or:[{partnerId:req.parcelPartner._id},parcelOfferFilter(req.parcelPartner._id)]}:{};
  // `needs_review` is the admin queue: rider help requests and customer cancellation requests.
  if(req.parcelMode==='admin' && req.query.status==='needs_review') filter.status={$in:PARCEL_REVIEW_STATES};
  // `fraud_review`: cancelled bookings flagged as a possible off-app deal; `charge_review`: parking the customer declined.
  else if(req.parcelMode==='admin' && req.query.status==='fraud_review') filter['fraud.status']='open';
  else if(req.parcelMode==='admin' && req.query.status==='charge_review') filter['charges.items']={$elemMatch:{status:'disputed'}};
  // `active`: the rider's trips in progress (assigned until delivered).
  else if(req.parcelMode==='driver' && req.query.status==='active') filter.status={$in:RIDER_CONTACT_STATES};
  else if(req.query.status) filter.status=String(req.query.status);
  if(req.parcelMode==='admin' && req.query.reference) filter.reference=String(req.query.reference).slice(0,64);
  // Booking type filter (Home Shifting …). "parcel" also finds bookings made before booking types existed.
  if(req.parcelMode==='admin' && typeof req.query.bookingType==='string' && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(req.query.bookingType)) {
    if(req.query.bookingType==='parcel') filter.$and=[...(filter.$and||[]),{$or:[{'details.bookingType.code':'parcel'},{'details.bookingType':{$exists:false}}]}];
    else filter['details.bookingType.code']=req.query.bookingType;
  }
  const effectiveFilter = req.parcelMode==='admin' ? (await buildScopedMongoFilter(req, 'parcels', filter)).filter : filter;
  const rows=await Parcel.find(effectiveFilter).sort({createdAt:-1}).skip(skip).limit(limit);
  const total=await Parcel.countDocuments(effectiveFilter);
  const dtos=await maskParcelDtoForAdmin(req, rows.map(b=>dtoFor(req,b)));
  return paginated(res,dtos,{page,limit,total});
}
export async function detail(req,res) {
  if(req.parcelMode==='admin') await assertRecordAccess(req, 'parcels', req.params.id);
  const filter={_id:req.params.id};
  if(req.parcelMode==='customer') filter.customerId=req.user._id;
  if(req.parcelMode==='driver') filter.$or=[{partnerId:req.parcelPartner._id},parcelOfferFilter(req.parcelPartner._id)];
  const b=await Parcel.findOne(filter); if(!b) failParcel('Booking not found',404);
  const dto=dtoFor(req,b);
  if(req.parcelMode==='customer') { dto.partner=await customerPartnerView(b); dto.customerRating=b.customerRating?.rating ? { rating:b.customerRating.rating, ratedAt:b.customerRating.ratedAt } : null; }
  // No live rider line (no rider yet, or no recent GPS): show the pickup-to-drop road so the map is never bare.
  if(req.parcelMode==='customer' && !dto.partner?.route?.polyline && TRIP_LINE_STATES.includes(b.status)) {
    const trip=await riderRouteTo({ key:`${b._id}:trip`, to:'trip', origin:b.details?.pickup, destination:b.details?.dropoff });
    if(trip?.polyline) dto.route={ ...(dto.route||{}), polyline:trip.polyline };
  }
  if(req.parcelMode==='admin') dto.drivers=await driverSummaries([b.partnerId,...(b.assignment.attempts||[]).map(a=>a.partnerId)]);
  if(req.parcelMode==='admin' && canReadFinance(req)) {
    dto.ledger=await Ledger.find({parcelDeliveryId:b._id}).sort({createdAt:1}).lean();
    const p=b.paymentId && await Payment.findById(b.paymentId).select('gatewayAttempts captures refundObligations status');
    dto.payment=p?.toObject();
  }
  return ok(res,await maskParcelDtoForAdmin(req, dto));
}
// The sender rates the rider once, after delivery. The rating and the rider's average change together,
// so a retried or double-tapped submission cannot count twice (same as shop-order delivery ratings).
export async function rate(req,res) {
  const rating=req.body?.rating;
  if(!Number.isInteger(rating) || rating<1 || rating>5) failParcel('Choose a rating from 1 to 5 stars');
  const session=await mongoose.startSession();
  let partnerId;
  try {
    await session.withTransaction(async()=>{
      const b=await Parcel.findOneAndUpdate(
        {_id:req.params.id,customerId:req.user._id,status:'delivered',partnerId:{$exists:true},'customerRating.rating':{$exists:false}},
        {$set:{customerRating:{rating,ratedAt:new Date()}}},{returnDocument:'after',session});
      if(!b) failParcel('This parcel cannot be rated, or it has already been rated',409);
      const p=await Partner.findOneAndUpdate({_id:b.partnerId},[
        {$set:{ratingCount:{$add:[{$ifNull:['$ratingCount',0]},1]},ratingTotal:{$add:[{$ifNull:['$ratingTotal',0]},rating]}}},
        {$set:{rating:{$divide:['$ratingTotal','$ratingCount']}}},
      ],{session,returnDocument:'after',updatePipeline:true});
      if(!p) failParcel('This delivery partner is unavailable for rating',409);
      partnerId=p._id;
    });
  } finally { await session.endSession(); }
  try { const { emitToRider }=await import('../socket/rooms.js'); emitToRider(String(partnerId),'rider_rating_updated',{partnerId:String(partnerId)}); } catch { /* saved; a refresh shows it */ }
  return ok(res,{rating},'Delivery partner rated');
}
export async function boost(req,res) { const b=await boostParcel(req.params.id,req.user._id,req.body); return ok(res,parcelDTO(b)); }
export async function cancel(req,res) { const b=await parcelCustomerCancel(req.params.id,req.user._id,req.body); await notifyParcel(b); if(b.$locals?.fraudFlagged) await notifyParcelFraud(b); return ok(res,parcelDTO(b)); }
export async function pay(req,res) { return ok(res,await initiateParcelPayment(req.params.id,req.user._id,req.body,req.get('Idempotency-Key'))); }
export async function verify(req,res) { if(!mongoose.isValidObjectId(req.body.orderId)) failParcel('Invalid booking ID'); return ok(res,await verifyParcelPayment(req.body.orderId,req.user._id,req.body)); }
export async function paymentStatus(req,res) { return ok(res,await verifyParcelPayment(req.params.id,req.user._id,{},true)); }
export async function respond(req,res) { const b=await respondParcelOffer(req.params.id,req.parcelPartner._id,req.body); return ok(res,req.body.action==='reject'?{status:'rejected'}:parcelDTO(b,'driver',req.parcelPartner._id)); }
export async function driverAction(req,res) {
  // Cash after a UPI QR was on screen: settle the QR if the customer paid after all, otherwise close it first.
  // A refusal (not a success), so the rider app shows it and reloads the now-paid booking.
  if(req.body?.action==='collect_cash' && await settleOrCloseParcelQrBeforeCash({ id:req.params.id, partnerId:req.parcelPartner._id })) {
    await notifyParcel(await Parcel.findById(req.params.id));
    failParcel('The customer already paid by UPI. Do not take cash.',409);
  }
  const b=await parcelDriverAction(req.params.id,req.parcelPartner._id,req.body);
  if(b.invalidProof) failParcel('Invalid proof code',400);
  await notifyParcel(b);
  if(b.$locals?.fraudFlagged) await notifyParcelFraud(b);
  const cancel=b.$locals?.riderCancel;
  if(cancel) {
    await notifyRiderCancel(cancel);
    // Daily free cancellations and the charge after them (cancellationCharges.service.js), across parcels and shop orders.
    // An excused reason is not counted; one needing review waits for admin.
    if(cancel.status!=='excused'&&!b.isReview) {
      const charge=await recordRiderCancellation({ partnerId:req.parcelPartner._id, sourceKey:`RIDER:PARCEL:${b._id}:${(b.assignment?.history||[]).length}`,
        reasonCode:cancel.reason, reason:cancel.reason, review:cancel.status==='pending_review', parcelDeliveryId:b._id, reference:b.reference }).catch(e=>{ console.error('[CANCEL CHARGE] parcel:',e.message); return null; });
      if(charge) cancel.charge={ status:charge.status, amountPaise:charge.amountPaise, countNo:charge.countNo };
    }
    // Straight back to the nearest other riders (the 30 s sweep retries if this fails).
    try { await assignParcel(b._id); } catch { /* durable sweep */ }
    return ok(res,{...parcelDTO(b,'driver',req.parcelPartner._id),riderCancel:cancel},cancel.status==='counted'?'Ride cancelled. This counts as a cancellation on your account.':'Ride cancelled.');
  }
  return ok(res,parcelDTO(b,'driver',req.parcelPartner._id));
}
// What the rider is told after cancelling: whether it counts, and any warning or suspension it led to.
async function notifyRiderCancel(c) {
  const { notifyRider }=await import('../services/notification.service.js');
  const until=c.until?new Date(c.until).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',day:'numeric',month:'short',hour:'numeric',minute:'2-digit'}):'';
  const message=c.level==='week'||c.level==='day'?`You have cancelled ${c.count} rides recently, so you cannot go on duty until ${until}.`
    :c.level==='warning'?`You have cancelled ${c.count} rides recently. Cancelling more rides will suspend your account for a while and lowers your rating.`
    :c.status==='pending_review'?'Our team will check your reason. If it is not accepted, it counts as a cancellation.'
    :c.status==='counted'?'This cancellation counts against your account and lowers your rating.':'';
  if(message) await notifyRider(c.partnerId,{event:'PARCEL_UPDATED',dedupeKey:`PARCEL_RIDER_CANCEL:${c.partnerId}:${Date.now()}`,title:c.level==='week'||c.level==='day'?'You are suspended for now':c.level==='warning'?'Warning: too many cancelled rides':'Ride cancelled',message,route:'/delivery'}).catch(()=>{});
}
// ---------------------------------------------------------------- waiting, cancellation and parking charges
// GET /api/parcel-delivery/dues — charges the customer still owes from earlier parcels.
export async function dues(req,res) { return ok(res,await parcelCustomerDues(req.user._id)); }
// POST /api/parcel-delivery/dues/pay — pays them from the Bulkimart wallet, as far as the balance goes.
export async function payDues(req,res) {
  const result=await payParcelDues(req.user._id);
  return ok(res,result,result.duePaise?'Your wallet does not have enough money to pay everything. Add money and try again.':'Pending charges paid.');
}
// POST /api/parcel-delivery/bookings/:id/charges/:chargeId { decision: approve|decline, version } — a parking charge
// above the automatic limit. Declining sends it to our team.
export async function decideCharge(req,res) {
  const b=await financialTransaction(async session=>{
    const b=await ownedParcel(req.params.id,req.user._id,session); parcelVersion(b,req.body.version);
    await decideParcelCharge(b,String(req.params.chargeId||''),req.body.decision,'customer',session);
    parcelEvent(b,{id:req.user._id,type:'customer'},req.body.decision==='approve'?'charge_approved':'charge_disputed');
    touchParcel(b); await b.save({session}); return b;
  });
  if(req.body.decision!=='approve') {
    const { notifyAllAdmins }=await import('../services/notification.service.js');
    await notifyAllAdmins({event:'PARCEL_UPDATED',dedupeKey:`PARCEL_CHARGE_DISPUTE:${b._id}:${req.params.chargeId}`,title:`Parcel #${String(b.reference||b._id).slice(-6).toUpperCase()}: parking charge disputed`,message:'The customer declined a parking charge. Check the receipt and decide.',metadata:{parcelDeliveryId:String(b._id)},route:`/admin/parcel-delivery?parcel=${b._id}`}).catch(()=>{});
  }
  return ok(res,parcelDTO(b));
}
// POST /api/delivery/parcel-evidence/:id (multipart 'photo') — a parking receipt or a photo backing a cancellation,
// for the rider's current booking. Returns { url } to send with the action.
export async function uploadEvidence(req,res) {
  if(!mongoose.isValidObjectId(req.params.id)) failParcel('Invalid booking ID');
  if(!req.file) failParcel('Add a photo.');
  if(!/^image\/(jpeg|png|webp)$/.test(req.file.mimetype)) failParcel('Upload a JPEG, PNG or WEBP photo.');
  const b=await Parcel.findOne({_id:req.params.id,partnerId:req.partner._id}).select('_id evidence').lean();
  if(!b) failParcel('This parcel is not assigned to you.',404);
  if((b.evidence?.photos||[]).length>=20) failParcel('Too many photos for this parcel.',409);
  const { uploadToCloudinary }=await import('../services/cloudinary.service.js');
  const { mediaContext }=await import('../services/media.service.js');
  const url=await uploadToCloudinary(req.file.buffer,`parcel-evidence/${b._id}`,mediaContext(req,req.file));
  await Parcel.updateOne({_id:b._id,partnerId:req.partner._id},{$push:{'evidence.photos':{url,by:String(req.partner._id),at:new Date()}}});
  return created(res,{url},'Photo uploaded');
}
// Admin: riders with recent cancellations, ones waiting for a decision, and suspensions.
export async function riderCancellations(_req,res) { return ok(res,await riderCancellationsOverview()); }
// Admin: POST /riders/:partnerId/cancellations { action: waive|confirm|lift_suspension, strikeId?, reason }
export async function decideRiderCancellation(req,res) {
  if(!mongoose.isValidObjectId(req.params.partnerId)) failParcel('Invalid rider ID');
  if(!['waive','confirm','lift_suspension'].includes(req.body.action)) failParcel('Choose waive, confirm or lift suspension');
  await decideRiderStrike(req.params.partnerId,req.body,req.user._id);
  await recordDomainAudit({
    req, module: 'parcels', action: `parcels.rider_cancellation_${req.body.action}`, recordType: 'delivery_partner',
    recordId: req.params.partnerId, before: null, after: { action: req.body.action, strikeId: req.body.strikeId },
    reason: req.body.reason, detail: `Parcel rider cancellation decision: ${req.body.action}`,
  });
  return ok(res,await riderCancellationsOverview());
}
// The rider's one-time UPI QR for a cash parcel's fare (POST shows or reuses it; GET is polled until paid).
export async function upiQr(req,res) { return ok(res,await createParcelUpiQr({ id:req.params.id, partnerId:req.parcelPartner._id })); }
export async function upiQrStatus(req,res) { return ok(res,await refreshParcelUpiQr({ id:req.params.id, partnerId:req.parcelPartner._id })); }
// A customer's photo or PDF for a "file" booking question. Stored privately on our server under the customer's
// ownership; the booking checks the reference belongs to them. Signed links are added to responses automatically.
export async function uploadFieldFile(req,res) {
  if(!req.file) failParcel('Choose a photo or PDF to upload.');
  const { uploadToCloudinary }=await import('../services/cloudinary.service.js');
  const { mediaContext }=await import('../services/media.service.js');
  const ref=await uploadToCloudinary(req.file.buffer,`parcel-evidence/booking-files/${req.user._id}`,mediaContext(req,req.file));
  if(!/^media:[a-f0-9]{24}$/.test(ref)) failParcel('This file could not be stored privately. Please try again.',503);
  return created(res,{ ref, name:String(req.file.originalname||'file').slice(0,120), type:req.file.mimetype==='application/pdf'?'pdf':'image' },'File uploaded');
}
// The history (up to 150 full copies) has its own endpoint: /policy/history.
export async function policies(_req,res) { return ok(res,await Policy.findById('parcel').select('-history')); }
export async function savePolicy(req,res) {
  const existing=await Policy.findById('parcel').select('_id version').lean();
  if(!existing) {
    // The very first policy: nothing to approve against yet.
    const config=validateParcelPolicy(req.body.config);
    if(req.body.version !== 0) failParcel('Policy changed; reload',409);
    const p=await Policy.create({_id:'parcel',version:1,config,history:[{version:1,config,by:req.user._id,at:new Date(),note:config.approvalReference,source:'settings'}]});
    await import('../services/vehicleCompliance.service.js').then(m=>m.refreshRiderLicenceRule(p.config)).catch(()=>{});
    await recordDomainAudit({ req, module:'parcels', action:'parcels.policy_updated', recordType:'parcel_policy', recordId:'parcel', recordName:'Parcel settings', after:{ version:1 }, detail:'Created the parcel settings (version 1)' });
    return ok(res,p);
  }
  // Every save is versioned and audited with the changed fields. Pricing, eligibility and document changes need
  // Super Admin approval when the approval policy asks for it (services/vehicleCatalog.service.js). Once vehicles
  // are records, the vehicles in the request are ignored: they come from the vehicle records.
  const out=await submitVehicleChange(req,{ kind:'policy', action:'save', input:req.body.config, baseVersion:req.body.version },{ reason:req.body.config?.approvalReference });
  if(out.pendingApproval) return res.status(202).json({ success:true, message:`Sent for Super Admin approval (${out.pendingApproval.requestNo}). Nothing changes until it is approved.`, data:{ pendingApproval:out.pendingApproval } });
  return ok(res,await Policy.findById('parcel').select('-history'));
}
export async function candidates(req,res) {
  await assertRecordAccess(req, 'parcels', req.params.id);
  const b=await Parcel.findById(req.params.id); if(!b) failParcel('Booking not found',404);
  const rows=await Partner.find({status:'approved'});
  const summaries=await driverSummaries(rows.map(p=>p._id)),available=[],unavailableDrivers=[];
  // Document problems (licence, RC, insurance…). Shown as a warning while checks are warn-only.
  const warnings=await riderComplianceWarnings(rows,{vehicle:b.details?.vehicle,config:b.pricing.policy,weightKg:b.details?.weightKg});
  for(const p of rows) {
    const reason=await parcelRiderIneligibility(p,b,null), warning=warnings.get(String(p._id));
    const summary={...summaries.find(row=>String(row._id)===String(p._id)),pickupDistanceKm:distanceKm(p.currentLocation,b.details.pickup),...(warning?{complianceWarning:warning.message,complianceReasons:warning.reasons}:{})};
    if(!reason)available.push(summary);
    else unavailableDrivers.push({...summary,reason,reasonText:parcelRiderReasonText(reason,b.pricing.policy),locationAgeSeconds:p.currentLocation?.updatedAt?Math.max(0,Math.round((Date.now()-new Date(p.currentLocation.updatedAt))/1000)):null,locationMaxAgeSeconds:b.pricing.policy.locationMaxAgeSeconds,assignmentRadiusKm:b.pricing.policy.assignmentRadiusKm});
  }
  return ok(res,available,'',{unavailableDrivers});
}
export async function assign(req,res) {
  await assertRecordAccess(req, 'parcels', req.params.id);
  if(!mongoose.isValidObjectId(req.body.partnerId)) failParcel('Valid partner ID required');
  const before = await Parcel.findById(req.params.id).select('status partnerId reference').lean();
  const updated = await assignParcel(req.params.id,{partnerId:req.body.partnerId,actor:{id:req.user._id,type:'admin'},version:req.body.version,reason:boundedText(req.body.reason,'Assignment reason')});
  const diff = diffAuditFields(before, updated, ['status', 'partnerId']);
  await recordDomainAudit({
    req, module: 'parcels', action: 'parcels.booking_assigned', recordType: 'parcel_delivery',
    recordId: updated._id, recordName: updated.reference || String(updated._id),
    before: diff.before, after: diff.after, reason: req.body?.reason,
    detail: `Assigned parcel ${updated.reference || updated._id} to partner ${req.body.partnerId}`,
  });
  return ok(res,await maskParcelDtoForAdmin(req, dtoFor(req,updated)));
}
export async function adminAction(req,res) {
  await assertRecordAccess(req, 'parcels', req.params.id);
  requireParcel('fulfilment');
  const action=req.body.action;
  const financial=['reconcile_cash','bank_reconciled','approve_refund','cash_refund_evidence','allocate_cancelled_capture','refund_to_wallet'];
  if(financial.includes(action)) parcelPermission(req,'manage_finance');
  const beforeParcel = await Parcel.findById(req.params.id).select('status paymentStatus partnerId reference finance.refundStatus cash.status').lean();
  const b=await financialTransaction(async session=>{
    const b=await Parcel.findById(req.params.id).session(session); if(!b) failParcel('Booking not found',404);
    parcelVersion(b,req.body.version);
    const reason=boundedText(req.body.reason,'Review reason'), actor={id:req.user._id,type:'admin'};
    if(action==='approve_cancellation') {
      if(b.status!=='cancellation_review' || b.cancellation?.status!=='requested') failParcel('Cancellation review required',409);
      if((b.proof.pickup?.verifiedAt || ['picked_up','in_transit','arrived_at_dropoff'].includes(b.cancellation.priorState)) && !req.body.custodyEvidence) failParcel('Parcel return/custody evidence required',409);
      if(req.body.custodyEvidence) b.cancellation.custodyEvidence=boundedText(req.body.custodyEvidence,'Custody evidence');
      b.cancellation.status='approved'; b.finance.held=true; await releaseParcelRider(b,session); delete b.assignment.offer;
      for(const attempt of b.assignment.attempts) if(attempt.outcome==='offered'){attempt.outcome='cancelled';attempt.resolvedAt=new Date();}
      parcelEvent(b,actor,action,'cancelled',reason);
      // Money already held (online capture or deposited cash) goes straight back to the customer's wallet,
      // unless the admin chose to refund the original payment method (Razorpay refund or cash handed back).
      if(req.body.refundTo!==undefined && !['wallet','original'].includes(req.body.refundTo)) failParcel('Choose wallet or original payment method for the refund');
      b.cancellation.refundTo=req.body.refundTo||'wallet';
      await autoRefundParcelToWallet(b,{type:'system'},session);
      // A rider was on this booking: check they do not do the trip off the app.
      if(b.partnerId) await startParcelFraudWatch(b,{partnerId:b.partnerId,by:'customer',reason:'customer_cancelled',session});
    } else if(action==='reject_cancellation') {
      if(b.status!=='cancellation_review') failParcel('Cancellation review required',409);
      if(parcelOperationalHold(b)) failParcel('Financial review prevents resuming delivery',409);
      const state=b.cancellation.priorState; b.cancellation=undefined;
      parcelEvent(b,actor,action,state,reason);
    } else if(action==='reassign') {
      if(!['driver_assigned','driver_arriving','arrived_at_pickup'].includes(b.status)) failParcel('Reassignment is allowed only before pickup',409);
      await releaseParcelRider(b,session); const old=String(b.partnerId); b.partnerId=undefined; b.proof=proofKeptOnReassign(b);
      b.assignment.previousPartnerId=old; b.assignment.reason='admin_reassignment';
      parcelEvent(b,actor,action,'needs_admin_assignment',reason);
    } else if(action==='retry_exception') {
      if(b.status!=='delivery_failed' || b.exception?.status!=='admin_review' || !b.partnerId) failParcel('Assigned exception review required',409);
      if(parcelOperationalHold(b)) failParcel('Financial review prevents retrying delivery',409);
      b.exception.status='retry_approved';
      parcelEvent(b,actor,action,b.exception.priorState,reason);
    } else if(action==='resolve_exception') {
      if(b.status!=='delivery_failed' || b.exception?.status!=='admin_review') failParcel('Exception review required',409);
      b.exception.custodyEvidence=boundedText(req.body.custodyEvidence,'Return/custody evidence'); b.exception.status='resolved';
      await releaseParcelRider(b,session); parcelEvent(b,actor,action,'cancelled',reason);
    } else if(action==='reconcile_cash') {
      if(b.paymentMethod!=='pay_driver' || b.cash.status!=='collected_unreconciled' || req.body.amountPaise!==b.cash.amountPaise || b.finance.cashRefund) failParcel('Exact outstanding cash collection required',409);
      const evidence=boundedText(req.body.evidence,'Verified deposit evidence');
      b.cash.status='reconciled'; b.cash.reconciledAt=new Date(); b.cash.verifiedBy=req.user._id; b.cash.evidence=evidence;
      await postParcel(b,'cash-deposit','parcel_cash_custody','debit',b.cash.amountPaise,session);
      await postParcel(b,'cash-deposit-verified','parcel_collections','credit',b.cash.amountPaise,session);
      b.paymentStatus='cash_reconciled'; parcelEvent(b,actor,action,b.status,reason);
      // Cash for a booking the customer cancelled is refunded to their wallet once it is deposited.
      await autoRefundParcelToWallet(b,{type:'system'},session);
    } else if(action==='allocate_cancelled_capture') {
      if(b.status!=='cancelled' || b.paymentMethod!=='online' || b.finance.earningPosted || !b.finance.dispute || b.finance.gatewayDisputes?.length) failParcel('Reviewed cancelled online capture without gateway disputes required',409);
      const p=await Payment.findById(b.paymentId).session(session);
      if(p.captures.length!==1 || p.captures[0].disposition!=='reconciliation_required' || p.captures[0].amountPaise!==b.pricing.totalPaise || p.refundObligations.length) failParcel('Multiple or previously allocated captures require separate reconciliation',409);
      p.captures[0].disposition='settled';await p.save({session});
      delete b.finance.dispute;b.paymentStatus='paid';parcelEvent(b,actor,action,b.status,reason);
    } else if(action==='bank_reconciled') {
      if(b.paymentMethod!=='online' || b.paymentStatus!=='paid' || b.finance.bankEvidence || req.body.amountPaise!==b.pricing.totalPaise) failParcel('Unreconciled captured payment required',409);
      b.finance.bankEvidence={reference:boundedText(req.body.evidence,'Bank settlement evidence'),by:String(req.user._id),at:new Date(),amountPaise:req.body.amountPaise}; parcelEvent(b,actor,action,b.status,reason);
    } else if(action==='approve_refund') await approveParcelRefund(b,req.body,actor,session);
    else if(action==='refund_to_wallet') await refundParcelToWallet(b,{amountPaise:req.body.amountPaise,actor,reason},session);
    else if(action==='cash_refund_evidence') {
      if(b.paymentMethod!=='pay_driver' || b.status!=='cancelled' || b.finance.earningPosted || !b.cash.collectedAt || b.finance.cashRefund || b.finance.walletRefund || req.body.amountPaise!==b.cash.amountPaise) failParcel('Reviewed unallocated cash refund evidence required',409);
      if(b.cash.method==='upi_qr') failParcel('This fare was paid by UPI QR, not cash. Refund it to the customer\'s wallet instead.',409);
      b.finance.cashRefund={reference:boundedText(req.body.evidence,'Customer cash refund evidence'),by:String(req.user._id),at:new Date(),amountPaise:b.cash.amountPaise};
      await postParcel(b,'cash-refund-evidence',b.cash.status==='reconciled'?'parcel_collections':'parcel_cash_custody','debit',b.cash.amountPaise,session);
      // The rider gave the cash back, so they no longer owe it.
      if(b.cash.settlement==='rider_wallet') await parcelCashReturnedToWallet(b,session);
      b.finance.refundedPaise=b.cash.amountPaise; b.finance.refundStatus='confirmed'; b.cash.status='refunded_with_evidence'; parcelEvent(b,actor,action,b.status,reason);
    } else if(action==='charge_decision') {
      // A parking charge the customer declined (or has not answered): the admin approves or declines it.
      await decideParcelCharge(b,String(req.body.chargeId||''),req.body.decision,'admin',session);
      parcelEvent(b,actor,req.body.decision==='approve'?'charge_approved':'charge_declined',b.status,reason);
    } else if(action==='fraud_decision') {
      // A cancelled booking flagged as a possible off-app deal.
      await decideParcelFraud(b,req.body,req.user._id,session);
      parcelEvent(b,actor,'fraud_reviewed',b.status,`${req.body.decision}: ${reason}`);
    } else if(action==='require_proof') {
      // Tighten this booking's checks: the pickup/delivery code and/or a delivery photo (services/parcelProof.service.js).
      requireParcelProof(b,req.body);
      parcelEvent(b,actor,'proof_required',b.status,reason);
    } else failParcel('Unsupported admin action');
    touchParcel(b); await b.save({session}); return b;
  });
  await notifyParcel(b);
  if(b.$locals?.fraudFlagged) await notifyParcelFraud(b);
  const parcelDiff = diffAuditFields(beforeParcel, b, ['status', 'paymentStatus', 'partnerId', 'finance.refundStatus', 'cash.status']);
  await recordDomainAudit({
    req, module: 'parcels', action: `parcels.action_${action}`, recordType: 'parcel_delivery',
    recordId: b._id, recordName: b.reference || String(b._id),
    before: parcelDiff.before, after: parcelDiff.after, reason: req.body?.reason,
    detail: `Parcel action ${action} on ${b.reference || b._id}`,
  });
  return ok(res,await maskParcelDtoForAdmin(req, dtoFor(req,b)));
}
// Admin: strict checks for a rider who looks suspicious (both codes + a delivery photo on every parcel).
// GET shows the setting and its history; POST { on, reason } changes it. Turning it on also tightens the parcel the
// rider is carrying now, for the steps not yet done.
export async function riderStrictChecks(req,res) {
  if(!mongoose.isValidObjectId(req.params.partnerId)) failParcel('Invalid rider ID');
  await assertRecordAccess(req, 'delivery', req.params.partnerId);
  const p=await Partner.findById(req.params.partnerId).select('parcelStrictChecks parcelReservation').lean(); if(!p) failParcel('Rider not found',404);
  return ok(res,p.parcelStrictChecks||{on:false,history:[]});
}
export async function setRiderStrict(req,res) {
  if(!mongoose.isValidObjectId(req.params.partnerId)) failParcel('Invalid rider ID');
  await assertRecordAccess(req, 'delivery', req.params.partnerId);
  const p=await Partner.findById(req.params.partnerId); if(!p) failParcel('Rider not found',404);
  const prevOn = Boolean(p.parcelStrictChecks?.on);
  setRiderStrictChecks(p,req.body||{},req.user); await p.save();
  await recordDomainAudit({
    req, module: 'delivery', action: 'delivery.rider_strict_checks', recordType: 'delivery_partner',
    recordId: p._id, recordName: p.vehicleNo || String(p._id),
    before: { on: prevOn }, after: { on: Boolean(p.parcelStrictChecks?.on) },
    reason: req.body?.reason, detail: `${p.parcelStrictChecks?.on ? 'Enabled' : 'Disabled'} parcel strict checks`,
  });
  let currentBooking=null;
  if(req.body.on===true && p.parcelReservation?.bookingId) {
    currentBooking=await financialTransaction(async session=>{
      const b=await Parcel.findOne({_id:p.parcelReservation.bookingId,partnerId:p._id}).session(session);
      if(!b || ['delivered','cancelled'].includes(b.status)) return null;
      requireParcelProof(b,{pickupOtp:!b.proof?.pickup?.verifiedAt,deliveryOtp:true,photo:true});
      parcelEvent(b,{id:req.user._id,type:'admin'},'proof_required',b.status,'Strict checks turned on for this rider');
      touchParcel(b); await b.save({session}); return b.reference;
    }).catch(()=>null);
  }
  return ok(res,{...p.parcelStrictChecks,...(currentBooking?{currentBooking}:{})},req.body.on?'Strict checks on for this rider':'Strict checks off for this rider');
}
export async function refund(req,res) {
  await assertRecordAccess(req, 'parcels', req.params.id);
  const b=await Parcel.findById(req.params.id); if(!b) failParcel('Booking not found',404);
  const prevRefund = { paymentStatus: b.paymentStatus, refundStatus: b.finance?.refundStatus };
  const updated = await executeParcelRefund(b,req.body.key,req.user._id,req.body.reconcile===true,req.body.providerRefundId);
  await recordDomainAudit({
    req, module: 'parcels', action: 'parcels.refund_executed', recordType: 'parcel_delivery',
    recordId: updated._id, recordName: updated.reference || String(updated._id),
    before: prevRefund, after: { paymentStatus: updated.paymentStatus, refundStatus: updated.finance?.refundStatus },
    detail: `Parcel refund executed for ${updated.reference || updated._id}`,
  });
  return ok(res,await maskParcelDtoForAdmin(req, parcelDTO(updated,'admin')));
}
export async function recover(req,res) {
  await assertRecordAccess(req, 'parcels', req.params.id);
  const b=await Parcel.findById(req.params.id); if(!b?.paymentId) failParcel('Payment not found',404);
  const out = await reconcileCreationAttempt({paymentId:String(b.paymentId),key:req.body.key,actor:req.user._id,gatewayOrderId:req.body.gatewayOrderId});
  await recordDomainAudit({
    req, module: 'parcels', action: 'parcels.payment_recovered', recordType: 'parcel_delivery',
    recordId: b._id, recordName: b.reference || String(b._id),
    before: { paymentStatus: b.paymentStatus }, after: { recovered: true },
    detail: `Parcel payment recovery reconciled for ${b.reference || b._id}`,
  });
  return ok(res,out);
}
