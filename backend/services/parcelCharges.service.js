import crypto from 'node:crypto';
import Parcel from '../models/ParcelDelivery.js';
import Partner from '../models/DeliveryPartner.js';
import User from '../models/User.js';
import Policy from '../models/ParcelPolicy.js';
import { httpError } from '../utils/response.js';
import { distanceKm } from '../utils/geo.js';
import { failParcel, integer, boundedText } from './parcelPolicy.service.js';
import { postParcel, parcelEvent, touchParcel, releaseParcelRider } from './parcelWorkflow.service.js';
import { postRiderWallet } from './riderWallet.service.js';
import { financialTransaction } from './financeSafety.service.js';
import { proofKeptOnReassign } from './parcelProof.service.js';

/**
 * Parcel waiting, cancellation (dry run) and parking charges, rider cancellations, and checks for
 * riders and customers who cancel to deal off the app. Everything here is off until the admin turns
 * it on in the parcel policy; a booking keeps the rules that applied when it was booked.
 *
 * Money: a charge on a cash booking whose fare is not collected yet is added to the fare (the rider
 * collects it with the fare). Any other charge is taken from the customer's Bulkimart wallet, or kept
 * from the refund when a paid booking is cancelled; what the wallet cannot cover stays owed and must be
 * paid before the customer books again. The rider's share reaches their wallet once the customer pays.
 * Every charge keeps customer amount = GST + rider share + platform share (parking: all to the rider).
 */

const MINUTE = 60000;
// A GPS fix this recent stands in for coordinates an older rider app does not send with "Reached".
const RECENT_FIX_MS = 2 * MINUTE;
// Waiting before a rider cancels that counts as a sign of an off-app deal.
const LONG_WAIT_MS = 10 * MINUTE;
const HOLD_UNTIL = new Date('9999-12-31T00:00:00Z');
const rupees = p => { const r = (Number(p) || 0) / 100; return '₹' + (Number.isInteger(r) ? r : r.toFixed(2)); };
const ref = b => `#${String(b.reference || b._id).slice(-6).toUpperCase()}`;
export const PARCEL_CHARGE_NAMES = { waiting_pickup: 'Waiting charge at pickup', waiting_dropoff: 'Waiting charge at drop', dry_run: 'Cancellation (dry run) fee', parking: 'Parking charge' };

/**
 * Why a rider can cancel. `strike` says what happens to the rider:
 *   photo  — no strike with a photo as proof, a strike without one
 *   review — held for an admin to decide
 *   none   — no strike (the booking is checked for an off-app deal instead)
 *   yes    — always a strike
 */
export const PARCEL_RIDER_CANCEL_REASONS = {
  vehicle_breakdown: { label: 'My vehicle broke down', strike: 'photo' },
  accident_emergency: { label: 'Accident or emergency', strike: 'review' },
  prohibited_parcel: { label: 'The parcel has an item that is not allowed', strike: 'photo' },
  oversized_parcel: { label: 'The parcel is too big or heavy for my vehicle', strike: 'photo' },
  wrong_address: { label: 'The pickup address is wrong or cannot be found', strike: 'review' },
  customer_asked: { label: 'The sender asked me to cancel', strike: 'none' },
  personal: { label: 'Personal reason or other', strike: 'yes' },
};

// ---------------------------------------------------------------- rules
/** The booking's charge rules (its vehicle's own values first), or null when charges are off for it. */
export function parcelChargeRules(b) {
  const p = b?.pricing?.policy, c = p?.charges;
  if (!c?.enabled) return null;
  const v = b.details?.vehicle && (p.vehicles || []).find(x => x.id === b.details.vehicle.id);
  const pick = k => (v && Number.isSafeInteger(v[k]) ? v[k] : c[k]);
  return { ...c, freeWaitMinutes: pick('freeWaitMinutes'), waitPerMinutePaise: pick('waitPerMinutePaise'), waitCapPaise: pick('waitCapPaise'), dryRunFeePaise: pick('dryRunFeePaise') };
}
/** The current policy's rider cancellation rules, or null when off. */
export async function parcelRiderRules(session) {
  const p = await Policy.findById('parcel').session(session || null).lean();
  return p?.config?.riderRules?.enabled ? p.config.riderRules : null;
}
export const riderSuspended = (p, at = new Date()) => Boolean(p?.suspension?.until && new Date(p.suspension.until) > at);
/** What a suspended rider is told. */
export function riderSuspensionText(p) {
  const s = p?.suspension;
  if (!riderSuspended(p)) return '';
  if (s.kind === 'fraud_review') return 'Your account is on hold while our team reviews a cancelled parcel. You cannot go on duty until the review is finished.';
  const until = new Date(s.until).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  return s.kind === 'cancellations' ? `You cannot go on duty until ${until} because you cancelled too many rides (${s.reason || 'too many cancellations'}).` : `You cannot go on duty until ${until}. ${s.reason || 'Suspended by the Bulkimart team.'}`;
}

// ---------------------------------------------------------------- arrival
const distanceText = m => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m} m`);
/**
 * "Reached" at a stop: where the rider is. Within the policy's distance the arrival is verified, and only a
 * verified arrival starts waiting charges or allows a dry-run fee. A rider app that sends its position is
 * refused when it is too far away, unless the rider says they are there anyway (`force`) — then the
 * arrival is recorded as not verified and no charges apply. An older app (no position) is never refused.
 */
export function parcelArrival(b, stop, partner, input = {}) {
  const rules = parcelChargeRules(b), target = b.details?.[stop];
  const given = Number.isFinite(input.lat) && Number.isFinite(input.lng) && Math.abs(input.lat) <= 90 && Math.abs(input.lng) <= 180 ? { lat: input.lat, lng: input.lng } : null;
  const fix = partner?.currentLocation;
  const fresh = !given && fix?.updatedAt && Date.now() - new Date(fix.updatedAt).getTime() < RECENT_FIX_MS && Number.isFinite(fix.lat) && Number.isFinite(fix.lng) ? fix : null;
  const point = given || fresh;
  const km = point && target ? distanceKm(point, target) : undefined;
  const metres = Number.isFinite(km) ? Math.round(km * 1000) : null;
  const radius = rules?.arrivalRadiusMetres ?? 200;
  const verified = metres !== null && metres <= radius;
  if (rules && given && !verified && input.force !== true) {
    throw httpError(409, `You are about ${distanceText(metres)} from the ${stop === 'pickup' ? 'pickup' : 'drop'} point. Go closer and tap Reached again. If you are already there, tap "I am here" (waiting and cancellation charges will not apply).`,
      { code: 'ARRIVAL_TOO_FAR', distanceMetres: metres, radiusMetres: radius });
  }
  return { at: new Date(), verified, ...(metres !== null ? { distanceMetres: metres } : {}), ...(given ? {} : { fromLastFix: Boolean(fresh) }), ...(input.force === true && !verified ? { forced: true } : {}) };
}

// ---------------------------------------------------------------- waiting
/** Waiting at a stop so far (or as stopped), or null when waiting charges do not apply. */
export function parcelWaiting(b, stop, at = new Date()) {
  const rules = parcelChargeRules(b), arrived = b.arrival?.[stop];
  if (!rules || !arrived?.verified) return null;
  const frozen = b.charges?.waiting?.[stop];
  if (frozen) return { ...frozen, frozen: true };
  const start = new Date(arrived.at).getTime();
  const waitedMinutes = Math.max(0, Math.floor((new Date(at).getTime() - start) / MINUTE));
  const billableMinutes = Math.max(0, waitedMinutes - rules.freeWaitMinutes);
  return { stop, arrivedAt: new Date(start), freeMinutes: rules.freeWaitMinutes, freeUntil: new Date(start + rules.freeWaitMinutes * MINUTE), waitedMinutes, billableMinutes,
    ratePaise: rules.waitPerMinutePaise, capPaise: rules.waitCapPaise, amountPaise: Math.min(rules.waitCapPaise, billableMinutes * rules.waitPerMinutePaise) };
}
/**
 * Stops the waiting clock at a stop (the rider asks for the code, shows the UPI QR or takes the cash) and adds
 * the waiting charge, once. Returns the charge, or null.
 */
export function stopParcelWaiting(b, stop, at = new Date()) {
  const w = parcelWaiting(b, stop, at);
  if (!w || w.frozen) return null;
  const { frozen: _frozen, ...rest } = w;
  b.charges = { ...(b.charges || {}), waiting: { ...(b.charges?.waiting || {}), [stop]: { ...rest, endedAt: new Date(at) } } };
  return w.amountPaise > 0 ? addParcelCharge(b, { kind: stop === 'pickup' ? 'waiting_pickup' : 'waiting_dropoff', amountPaise: w.amountPaise, minutes: w.billableMinutes }) : null;
}
/** The stop whose fare is collected now, for a cash booking at its collection point. */
export const parcelCollectionStop = b => ((b.cash?.collectionPoint || 'delivery') === 'pickup' ? 'pickup' : 'dropoff');
/** Stops the clock where the rider is about to show a UPI QR; returns the booking as saved. */
export async function stopParcelWaitingForCollection(id, partnerId) {
  return financialTransaction(async session => {
    const b = await Parcel.findOne({ _id: id, partnerId }).session(session);
    if (!b) return null;
    const stop = parcelCollectionStop(b);
    if (b.status !== (stop === 'pickup' ? 'arrived_at_pickup' : 'arrived_at_dropoff') || !parcelWaiting(b, stop) || b.charges?.waiting?.[stop]) return b.toObject();
    stopParcelWaiting(b, stop);
    touchParcel(b); await b.save({ session }); return b.toObject();
  });
}

// ---------------------------------------------------------------- charges
const fareStillToCollect = b => b.paymentMethod === 'pay_driver' && !b.cash?.collectedAt && b.cash?.method !== 'upi_qr' && b.upiQr?.status !== 'active' && !['cancelled', 'delivered'].includes(b.status);
/** How a charge divides into GST (inclusive), the rider's share and the platform's. Parking goes wholly to the rider. */
export function parcelChargeSplit(b, kind, amountPaise) {
  if (kind === 'parking') return { taxPaise: 0, driverPaise: amountPaise, platformPaise: 0 };
  const rate = b.pricing?.policy?.taxRateBps || 0, share = b.pricing?.policy?.charges?.driverShareBps ?? 8000;
  const taxPaise = Math.round(amountPaise * rate / (10000 + rate));
  const driverPaise = Math.min(Math.floor(amountPaise * share / 10000), amountPaise - taxPaise);
  return { taxPaise, driverPaise, platformPaise: amountPaise - taxPaise - driverPaise };
}
export function addParcelCharge(b, { kind, amountPaise, status = 'approved', ...extra }) {
  integer(amountPaise, 'charge', 1);
  const item = { id: crypto.randomUUID().replace(/-/g, '').slice(0, 12), kind, amountPaise, ...parcelChargeSplit(b, kind, amountPaise), status,
    ...(b.partnerId ? { partnerId: String(b.partnerId) } : {}), at: new Date(), ...extra };
  b.charges = { ...(b.charges || {}), items: [...(b.charges?.items || []), item] };
  if (status === 'approved') billParcelCharge(b, item);
  return item;
}
/** An approved charge joins the cash fare while that is still to be collected; otherwise it is paid separately. */
function billParcelCharge(b, item) {
  if (!fareStillToCollect(b)) { item.billing = 'separate'; return; }
  item.billing = 'fare';
  const p = b.pricing;
  b.pricing = { ...p, totalPaise: p.totalPaise + item.amountPaise, driverPaise: p.driverPaise + item.driverPaise, taxPaise: p.taxPaise + item.taxPaise,
    platformPaise: p.platformPaise + item.platformPaise, extrasPaise: (p.extrasPaise || 0) + item.amountPaise };
  b.markModified?.('pricing');
}
/** A cancelled cash booking no longer collects its fare: charges added to it are paid separately instead. */
function unbillFareCharges(b) {
  for (const item of b.charges?.items || []) {
    if (item.billing !== 'fare') continue;
    const p = b.pricing;
    b.pricing = { ...p, totalPaise: p.totalPaise - item.amountPaise, driverPaise: p.driverPaise - item.driverPaise, taxPaise: p.taxPaise - item.taxPaise,
      platformPaise: p.platformPaise - item.platformPaise, extrasPaise: Math.max(0, (p.extrasPaise || 0) - item.amountPaise) };
    item.billing = 'separate';
  }
  b.markModified?.('pricing');
}
/** A rider who cancels gives up the charges of their own visit (nothing was collected for them). */
function voidRiderCharges(b, partnerId) {
  unbillFareCharges(b);
  for (const item of b.charges?.items || []) if (String(item.partnerId) === String(partnerId) && !item.settledAt && item.status !== 'void') item.status = 'void';
  if (b.charges?.waiting) b.charges.waiting = {};
}
async function walletPaise(customerId, session) {
  return Math.round(((await User.findById(customerId).select('wallet.balance').session(session).lean())?.wallet?.balance || 0) * 100);
}
/** Posts a paid charge's shares and pays the rider theirs. */
async function postChargeEarning(b, item, session, source) {
  await postParcel(b, `charge-${item.id}-driver`, 'parcel_driver_payable', 'credit', item.driverPaise, session);
  await postParcel(b, `charge-${item.id}-platform`, 'parcel_revenue', 'credit', item.platformPaise, session);
  await postParcel(b, `charge-${item.id}-tax`, 'tax_liability', 'credit', item.taxPaise, session);
  if (item.driverPaise && item.partnerId) {
    await postParcel(b, `charge-${item.id}-driver-wallet`, 'parcel_driver_payable', 'debit', item.driverPaise, session);
    await postRiderWallet({ partnerId: item.partnerId, key: `PARCEL:${b._id}:CHARGE:${item.id}`, type: 'parcel_earning', direction: 'credit', paise: item.driverPaise,
      description: `${PARCEL_CHARGE_NAMES[item.kind] || 'Extra charge'} for parcel ${ref(b)}`, reference: b.reference,
      metadata: { parcelDeliveryId: String(b._id), charge: item.kind }, session });
  }
  item.settledAt = new Date(); item.settledFrom = source; item.due = false;
}
/**
 * Pays the booking's separate charges: first from money kept back from a refund (`keptPaise`), then from the
 * customer's wallet. What the wallet cannot cover stays owed (`charges.duePaise`).
 */
export async function settleParcelCharges(b, session, { keptPaise = 0 } = {}) {
  if (!b.charges?.items?.length) return;
  let kept = keptPaise;
  for (const item of b.charges.items) {
    if (item.status !== 'approved' || item.billing !== 'separate' || item.settledAt) continue;
    if (kept >= item.amountPaise) { kept -= item.amountPaise; await postChargeEarning(b, item, session, 'refund'); continue; }
    if (await walletPaise(b.customerId, session) >= item.amountPaise) {
      const { debitWallet } = await import('./wallet.service.js');
      const { WALLET_TRANSACTION_TYPE, WALLET_REFERENCE_TYPE } = await import('../models/WalletLedger.js');
      await debitWallet({ userId: b.customerId, amount: item.amountPaise / 100, type: WALLET_TRANSACTION_TYPE.ORDER_PAYMENT, referenceType: WALLET_REFERENCE_TYPE.PARCEL,
        referenceId: String(b._id), description: `${PARCEL_CHARGE_NAMES[item.kind] || 'Extra charge'} for parcel ${ref(b)}`, idempotencyKey: `PARCEL_CHARGE:${b._id}:${item.id}`, session });
      await postParcel(b, `charge-${item.id}-collected`, 'parcel_collections', 'credit', item.amountPaise, session);
      await postChargeEarning(b, item, session, 'wallet');
    } else item.due = true;
  }
  b.charges.duePaise = b.charges.items.filter(i => i.due && !i.settledAt && i.status === 'approved').reduce((n, i) => n + i.amountPaise, 0);
  b.markModified?.('charges');
}
/** What this customer still owes from earlier parcels. */
export async function parcelCustomerDues(customerId) {
  const rows = await Parcel.find({ customerId, 'charges.duePaise': { $gt: 0 } }).select('reference charges').lean();
  return {
    duePaise: rows.reduce((n, r) => n + r.charges.duePaise, 0),
    bookings: rows.map(r => ({ _id: r._id, reference: r.reference, duePaise: r.charges.duePaise,
      items: r.charges.items.filter(i => i.due && !i.settledAt && i.status === 'approved').map(i => ({ kind: i.kind, name: PARCEL_CHARGE_NAMES[i.kind], amountPaise: i.amountPaise })) })),
  };
}
/** Pays what the customer owes from their wallet, booking by booking, as far as the balance goes. */
export async function payParcelDues(customerId) {
  const ids = (await Parcel.find({ customerId, 'charges.duePaise': { $gt: 0 } }).select('_id').lean()).map(r => r._id);
  for (const id of ids) {
    await financialTransaction(async session => {
      const b = await Parcel.findById(id).session(session);
      if (!b?.charges?.duePaise) return;
      await settleParcelCharges(b, session); touchParcel(b); await b.save({ session });
    });
  }
  return parcelCustomerDues(customerId);
}
/**
 * Before a new quote: earlier charges are paid from the wallet when possible, and a customer who still owes,
 * is under review for an off-app deal, or was stopped by an admin cannot book.
 */
export async function assertParcelCustomerCanBook(customerId) {
  const user = await User.findById(customerId).select('parcelBan').lean();
  if (user?.parcelBan?.at) failParcel('Parcel booking is not available on your account. Please contact Bulkimart support.', 403);
  if (await Parcel.exists({ customerId, 'fraud.status': 'open' })) failParcel('Your parcel bookings are on hold while our team reviews a recently cancelled parcel. Please contact Bulkimart support.', 403);
  if (!await Parcel.exists({ customerId, 'charges.duePaise': { $gt: 0 } })) return;
  const dues = await payParcelDues(customerId);
  if (dues.duePaise > 0) throw httpError(409, `You have ${rupees(dues.duePaise)} pending from an earlier parcel (waiting, parking or cancellation charges). Add money to your Bulkimart wallet and pay it to book again.`, { code: 'PARCEL_DUES', duePaise: dues.duePaise });
}

// ---------------------------------------------------------------- cancellation charge (dry run)
/**
 * What cancelling costs now: once the rider has verifiably reached the pickup, the dry-run fee plus any
 * waiting charge so far, never more than the fare. Null when nothing is charged.
 */
export function parcelCancellationCharge(b, at = new Date()) {
  const rules = parcelChargeRules(b);
  if (!rules || b.status !== 'arrived_at_pickup' || !b.partnerId || !b.arrival?.pickup?.verified) return null;
  const fare = b.pricing.totalPaise - (b.pricing.extrasPaise || 0);
  const waitingPaise = Math.min(parcelWaiting(b, 'pickup', at)?.amountPaise || 0, fare);
  const dryRunPaise = Math.min(rules.dryRunFeePaise, fare - waitingPaise);
  const totalPaise = dryRunPaise + waitingPaise;
  return totalPaise > 0 ? { dryRunPaise, waitingPaise, totalPaise, ratePaise: rules.waitPerMinutePaise } : null;
}
/**
 * Cancels at once with a dry-run charge (customer cancels after the rider reached, or the rider marks the
 * sender not available). The rider is released; a paid booking is refunded minus the charge; otherwise the
 * charge comes from the wallet or stays owed. Inside the booking's transaction.
 */
export async function cancelParcelWithCharge(b, session, { actor, action, reason, charge }) {
  const now = new Date(), priorState = b.status;
  b.cancellation = { status: 'approved', priorState, reason, requestedAt: now, decidedAt: now, instant: true, refundTo: 'wallet', by: actor.type, ...(charge ? { chargePaise: charge.totalPaise } : {}) };
  for (const attempt of b.assignment.attempts || []) if (attempt.outcome === 'offered') { attempt.outcome = 'cancelled'; attempt.resolvedAt = now; }
  await releaseParcelRider(b, session); delete b.assignment.offer;
  b.finance.held = true;
  parcelEvent(b, actor, action, 'cancelled', reason);
  unbillFareCharges(b);
  if (charge) {
    const waiting = b.charges?.waiting?.pickup;
    if (!waiting) {
      const w = parcelWaiting(b, 'pickup', now);
      if (w) { const { frozen: _f, ...rest } = w; b.charges = { ...(b.charges || {}), waiting: { ...(b.charges?.waiting || {}), pickup: { ...rest, amountPaise: charge.waitingPaise, endedAt: now } } }; }
      if (charge.waitingPaise > 0) addParcelCharge(b, { kind: 'waiting_pickup', amountPaise: charge.waitingPaise, minutes: w?.billableMinutes });
    }
    if (charge.dryRunPaise > 0) addParcelCharge(b, { kind: 'dry_run', amountPaise: charge.dryRunPaise });
  }
  const owed = (b.charges?.items || []).filter(i => i.status === 'approved' && i.billing === 'separate' && !i.settledAt).reduce((n, i) => n + i.amountPaise, 0);
  const { parcelRefundablePaise, refundParcelToWallet } = await import('./parcelPayment.service.js');
  const collected = b.cash?.settlement === 'rider_wallet' ? 0 : await parcelRefundablePaise(b, session);
  const kept = Math.min(owed, collected);
  if (kept) b.finance.chargesKeptPaise = kept;
  if (collected - kept > 0) await refundParcelToWallet(b, { amountPaise: collected - kept, actor: { type: 'system' }, reason: kept ? `Refund after ${rupees(kept)} cancellation charges` : 'Automatic refund for an approved cancellation' }, session);
  // Wallet-paid fare boosts were part of what was paid: returned with the refund (or kept for the charge), never again.
  if (b.pricing.walletBoostPaise && !b.finance.boostRefund && collected > 0) b.finance.boostRefund = { amountPaise: b.pricing.walletBoostPaise, includedInWalletRefund: true, at: now };
  await settleParcelCharges(b, session, { keptPaise: kept });
}

// ---------------------------------------------------------------- parking
/** The rider adds a parking fee with a photo of the receipt. Small amounts count at once; larger ones wait for the customer. */
export function addParcelParking(b, partnerId, input) {
  const rules = parcelChargeRules(b);
  if (!rules?.parkingEnabled) failParcel('Parking charges are not on for this booking.', 409);
  if (!['arrived_at_pickup', 'picked_up', 'in_transit', 'arrived_at_dropoff'].includes(b.status)) failParcel('Add parking when you are at the pickup or drop point.', 409);
  const stop = b.proof?.pickup?.verifiedAt ? 'dropoff' : 'pickup';
  if ((b.charges?.items || []).some(i => i.kind === 'parking' && i.stop === stop && !['declined', 'void'].includes(i.status))) failParcel(`Parking at the ${stop === 'pickup' ? 'pickup' : 'drop'} point is already added.`, 409);
  if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise < 100) failParcel('Enter the parking amount you paid (at least ₹1).');
  if (input.amountPaise > rules.parkingMaxPaise) failParcel(`Parking can be at most ${rupees(rules.parkingMaxPaise)}. For more, use "Need help" to ask the team.`);
  const photo = parcelRiderPhoto(b, partnerId, input.photoUrl);
  if (!photo) failParcel('Add a photo of the parking receipt.');
  return addParcelCharge(b, { kind: 'parking', amountPaise: input.amountPaise, stop, photoUrl: photo, status: input.amountPaise <= rules.parkingAutoApprovePaise ? 'approved' : 'pending' });
}
/** A rider photo uploaded for this booking (parcelEvidence upload), or null. */
export function parcelRiderPhoto(b, partnerId, url) {
  if (typeof url !== 'string' || !url) return null;
  return (b.evidence?.photos || []).some(p => p.url === url && String(p.by) === String(partnerId)) ? url : null;
}
/**
 * Approves or declines a charge waiting for a decision (customer: pending parking; admin: also disputed ones).
 * The customer's "decline" sends it to an admin. Inside the booking's transaction.
 */
export async function decideParcelCharge(b, chargeId, decision, by, session) {
  const items = b.charges?.items || [], item = items.find(i => i.id === chargeId);
  if (!item) failParcel('Charge not found', 404);
  const open = by === 'admin' ? ['pending', 'disputed'] : ['pending'];
  if (!open.includes(item.status)) failParcel('This charge has already been decided.', 409);
  if (!['approve', 'decline'].includes(decision)) failParcel('Approve or decline the charge');
  item.decidedAt = new Date(); item.decidedBy = by;
  if (decision === 'decline') { item.status = by === 'admin' ? 'declined' : 'disputed'; b.markModified?.('charges'); return item; }
  item.status = 'approved';
  billParcelCharge(b, item);
  // A booking already finished pays it straight away; an open one pays separate charges when it ends.
  if (item.billing === 'separate' && ['delivered', 'cancelled'].includes(b.status)) await settleParcelCharges(b, session);
  b.markModified?.('charges');
  return item;
}

// ---------------------------------------------------------------- rider cancellations
const strikeStatus = (rule, photo) => (rule === 'none' ? 'excused' : rule === 'review' ? 'pending_review' : rule === 'photo' && photo ? 'excused' : 'counted');
const ratingDelta = (n, session, id) => Partner.updateOne({ _id: id }, [
  { $set: { ratingCount: { $max: [0, { $add: [{ $ifNull: ['$ratingCount', 0] }, n] }] }, ratingTotal: { $max: [0, { $add: [{ $ifNull: ['$ratingTotal', 0] }, n] }] } } },
  { $set: { rating: { $cond: [{ $gt: ['$ratingCount', 0] }, { $divide: ['$ratingTotal', '$ratingCount'] }, 0] } } },
], { session, updatePipeline: true });
/**
 * Counts the rider's cancellations in the admin's window and applies the next step: a warning, a 24-hour or a
 * 7-day suspension, and an admin review flag. A longer suspension already running is never shortened.
 */
export async function applyRiderCancelSteps(partnerId, rules, session) {
  const p = await Partner.findById(partnerId).session(session);
  if (!p || !rules) return { count: 0 };
  const now = new Date(), since = now.getTime() - rules.strikeWindowDays * 86400000;
  const count = (p.cancelStrikes || []).filter(s => s.status === 'counted' && new Date(s.at).getTime() >= since).length;
  let level = null, until = null;
  if (count >= rules.suspendWeekAt) { level = 'week'; until = new Date(now.getTime() + 7 * 86400000); }
  else if (count >= rules.suspendDayAt) { level = 'day'; until = new Date(now.getTime() + 86400000); }
  else if (count >= rules.warnAt) level = 'warning';
  if (until && !(riderSuspended(p) && new Date(p.suspension.until) >= until)) {
    p.suspension = { until, kind: 'cancellations', reason: `${count} cancelled rides in ${rules.strikeWindowDays} days`, at: now };
    if (!p.parcelReservation?.bookingId) p.isAvailable = false;
  }
  if (count >= rules.reviewAt) p.cancelReview = { at: now, count };
  await p.save({ session });
  return { count, level, until };
}
/**
 * The assigned rider cancels before pickup. The booking goes back to other riders at once (this rider is not
 * offered it again); the rider gets a strike unless the reason is excused, and is watched for an off-app deal.
 * Inside the booking's transaction; the caller re-dispatches and notifies.
 */
export async function riderCancelParcel(b, partner, input, session) {
  const rules = await parcelRiderRules(session);
  if (!rules) failParcel('Cancelling is not available. Use "Need help" to ask the team.', 409);
  if (!['driver_assigned', 'driver_arriving', 'arrived_at_pickup'].includes(b.status) || b.proof?.pickup?.verifiedAt) failParcel('You can cancel only before you collect the parcel. After pickup, use "Need help".', 409);
  if (b.cash?.collectedAt || b.cash?.method === 'upi_qr') failParcel('The sender has already paid. Use "Need help" so the team can sort out the payment.', 409);
  const reason = PARCEL_RIDER_CANCEL_REASONS[input.reason];
  if (!reason) failParcel('Choose why you are cancelling.');
  const photoUrl = parcelRiderPhoto(b, partner._id, input.photoUrl);
  const note = typeof input.note === 'string' && input.note.trim() ? boundedText(input.note, 'Note', 300) : '';
  if (input.reason === 'personal' && !note) failParcel('Tell us briefly why you are cancelling.');
  const status = strikeStatus(reason.strike, photoUrl);
  const actor = { id: partner._id, type: 'driver' }, now = new Date();
  // Release the rider first (that restores their duty switch), then record the strike.
  await releaseParcelRider(b, session);
  await Partner.updateOne({ _id: partner._id }, { $push: { cancelStrikes: { $each: [{ at: now, bookingId: b._id, reference: b.reference, reason: input.reason, note, ...(photoUrl ? { photoUrl } : {}), status, ratingApplied: status === 'counted' }], $slice: -100 } } }, { session });
  if (status === 'counted') await ratingDelta(1, session, partner._id);
  const steps = status === 'counted' ? await applyRiderCancelSteps(partner._id, rules, session) : { count: 0 };
  await startParcelFraudWatch(b, { partnerId: partner._id, by: 'driver', reason: input.reason, rules, session });
  voidRiderCharges(b, partner._id);
  // Back to the search: earlier rounds are kept for the record, this rider is left out of the new ones.
  b.assignment.history = [...(b.assignment.history || []), ...(b.assignment.attempts || [])];
  b.assignment.attempts = []; delete b.assignment.offer; delete b.assignment.searchStartedAt;
  b.assignment.excludedPartnerIds = [...new Set([...(b.assignment.excludedPartnerIds || []), String(partner._id)])];
  b.assignment.previousPartnerId = String(partner._id); b.assignment.reason = 'rider_cancelled';
  b.partnerId = undefined; b.proof = proofKeptOnReassign(b); b.arrival = undefined;
  if (b.upiQr?.status === 'active') b.upiQr = { ...b.upiQr, status: 'closed' };
  parcelEvent(b, actor, 'rider_cancelled', 'searching_for_driver', `${reason.label}${note ? ': ' + note : ''}`);
  b.$locals.riderCancel = { partnerId: String(partner._id), status, reason: input.reason, ...steps };
  return b;
}
/** Admin: confirm or waive a strike, or lift a suspension. */
export async function decideRiderStrike(partnerId, input, adminId) {
  return financialTransaction(async session => {
    const p = await Partner.findById(partnerId).session(session);
    if (!p) failParcel('Rider not found', 404);
    const note = typeof input.reason === 'string' ? input.reason.trim().slice(0, 300) : '';
    if (input.action === 'lift_suspension') {
      if (!p.suspension?.until) failParcel('This rider is not suspended.', 409);
      p.suspension = undefined; p.cancelReview = undefined;
      await p.save({ session }); return p;
    }
    const s = (p.cancelStrikes || []).find(x => String(x._id) === String(input.strikeId));
    if (!s) failParcel('Cancellation not found', 404);
    if (!['waive', 'confirm'].includes(input.action)) failParcel('Choose waive or confirm');
    const next = input.action === 'waive' ? 'waived' : 'counted';
    if (s.status === next) return p;
    if (next === 'waived' && s.ratingApplied) { await ratingDelta(-1, session, p._id); s.ratingApplied = false; }
    if (next === 'counted' && !s.ratingApplied) { await ratingDelta(1, session, p._id); s.ratingApplied = true; }
    s.status = next; s.decidedBy = adminId; s.decidedAt = new Date(); s.decisionNote = note;
    // The rating was changed by a separate update: save only the strike, not the stale rating fields.
    await Partner.updateOne({ _id: p._id, 'cancelStrikes._id': s._id }, { $set: { 'cancelStrikes.$.status': s.status, 'cancelStrikes.$.ratingApplied': s.ratingApplied, 'cancelStrikes.$.decidedBy': adminId, 'cancelStrikes.$.decidedAt': s.decidedAt, 'cancelStrikes.$.decisionNote': note } }, { session });
    const rules = await parcelRiderRules(session);
    if (next === 'counted' && rules) await applyRiderCancelSteps(p._id, rules, session);
    return Partner.findById(p._id).session(session);
  });
}
/** Riders with cancellations to look at: recent ones, waiting for a decision, suspended or flagged for review. */
export async function riderCancellationsOverview() {
  const since = new Date(Date.now() - 30 * 86400000);
  const rows = await Partner.find({ $or: [{ 'cancelStrikes.at': { $gte: since } }, { 'cancelStrikes.status': 'pending_review' }, { 'suspension.until': { $gt: new Date() } }, { 'cancelReview.at': { $exists: true } }] })
    .select('userId vehicleType rating ratingCount cancelStrikes suspension cancelReview status').limit(200).lean();
  const users = await User.find({ _id: { $in: rows.map(r => r.userId) } }).select('name phone').lean();
  const byId = new Map(users.map(u => [String(u._id), u]));
  return rows.map(r => ({ _id: r._id, name: byId.get(String(r.userId))?.name || 'Rider ' + String(r._id).slice(-4).toUpperCase(), phone: byId.get(String(r.userId))?.phone, vehicleType: r.vehicleType, status: r.status,
    rating: r.ratingCount ? Math.round(r.rating * 10) / 10 : null, suspension: riderSuspended(r) ? r.suspension : null, cancelReview: r.cancelReview || null,
    strikes: (r.cancelStrikes || []).filter(s => new Date(s.at) >= since || s.status === 'pending_review').sort((a, c) => new Date(c.at) - new Date(a.at)) }))
    .sort((a, c) => Number(Boolean(c.cancelReview || c.strikes.some(s => s.status === 'pending_review'))) - Number(Boolean(a.cancelReview || a.strikes.some(s => s.status === 'pending_review'))));
}

// ---------------------------------------------------------------- off-app deal checks
/**
 * After a cancellation with a rider involved: for the next while the rider's position is checked against the
 * drop point (going there means the trip probably happened off the app), and the customer–rider pair is checked
 * for earlier cancellations together. A strong sign flags the booking and puts both accounts on hold for an admin.
 */
export async function startParcelFraudWatch(b, { partnerId, by, reason, rules, session }) {
  const r = rules || await parcelRiderRules(session);
  if (!r || !partnerId) return;
  const now = new Date(), signals = [];
  if (reason === 'customer_asked') signals.push('customer_asked_to_cancel');
  if (b.arrival?.pickup?.verified && now - new Date(b.arrival.pickup.at) >= LONG_WAIT_MS) signals.push('long_wait_before_cancel');
  const earlier = await Parcel.countDocuments({ _id: { $ne: b._id }, customerId: b.customerId, 'fraudWatches.partnerId': String(partnerId) }).session(session);
  if (earlier) signals.push('repeat_pair');
  const watch = { partnerId: String(partnerId), by, reason, cancelledAt: now, until: new Date(now.getTime() + r.fraudWatchMinutes * MINUTE), dropRadiusMetres: r.fraudDropRadiusMetres, status: 'watching', signals, trail: [] };
  b.fraudWatches = [...(b.fraudWatches || []), watch];
  if (earlier) await flagParcelFraud(b, watch, session);
}
async function flagParcelFraud(b, watch, session) {
  watch.status = 'flagged';
  if (b.fraud?.status === 'open') { b.fraud = { ...b.fraud, signals: [...new Set([...b.fraud.signals, ...watch.signals])] }; return; }
  b.fraud = { status: 'open', partnerId: watch.partnerId, customerId: String(b.customerId), signals: [...watch.signals], flaggedAt: new Date() };
  // A longer suspension already running stays; otherwise the rider is held until an admin decides.
  const p = await Partner.findById(watch.partnerId).session(session);
  if (p && !(p.suspension?.kind !== 'fraud_review' && riderSuspended(p) && new Date(p.suspension.until) >= HOLD_UNTIL)) {
    p.suspension = { until: HOLD_UNTIL, kind: 'fraud_review', reason: 'A cancelled parcel is being reviewed', at: new Date(), bookingId: b._id };
    if (!p.parcelReservation?.bookingId) p.isAvailable = false;
    await p.save({ session });
  }
  b.$locals.fraudFlagged = true;
}
let watching = false;
/** Run by the 30-second sweep: follows watched riders and closes finished watches. */
export async function sweepParcelFraudWatchesOnce() {
  if (watching) return { checked: 0 };
  watching = true;
  let checked = 0;
  try {
    const rows = await Parcel.find({ 'fraudWatches.status': 'watching' }).select('_id').limit(100).lean();
    for (const row of rows) {
      try {
        const b = await financialTransaction(async session => {
          const b = await Parcel.findById(row._id).session(session);
          if (!b) return null;
          let changed = false;
          for (const w of b.fraudWatches || []) {
            if (w.status !== 'watching') continue;
            const p = await Partner.findById(w.partnerId).select('currentLocation').session(session).lean();
            const fix = p?.currentLocation, at = fix?.updatedAt && new Date(fix.updatedAt);
            if (at && at > new Date(w.cancelledAt) && Number.isFinite(fix.lat) && (!w.trail.length || new Date(w.trail.at(-1).at) < at)) {
              w.trail = [...w.trail, { lat: fix.lat, lng: fix.lng, at }].slice(-120); changed = true;
              const km = distanceKm(fix, b.details.dropoff), metres = Number.isFinite(km) ? Math.round(km * 1000) : Infinity;
              if (metres <= w.dropRadiusMetres) { w.signals = [...new Set([...w.signals, 'rider_went_to_drop'])]; await flagParcelFraud(b, w, session); continue; }
            }
            if (new Date() > new Date(w.until)) { w.status = 'clear'; changed = true; }
          }
          if (!changed) return null;
          b.markModified('fraudWatches'); touchParcel(b); await b.save({ session }); return b;
        });
        checked++;
        if (b?.$locals?.fraudFlagged) await notifyParcelFraud(b);
      } catch { /* retried on the next sweep */ }
    }
  } finally { watching = false; }
  return { checked };
}
export const FRAUD_SIGNAL_TEXT = { customer_asked_to_cancel: 'the rider said the sender asked them to cancel', long_wait_before_cancel: 'the rider waited a long time at the pickup before cancelling',
  repeat_pair: 'this sender and rider have cancelled together before', rider_went_to_drop: 'the rider went to the drop point after cancelling' };
export async function notifyParcelFraud(b) {
  const { notifyAllAdmins, notifyRider } = await import('./notification.service.js');
  const signs = (b.fraud?.signals || []).map(s => FRAUD_SIGNAL_TEXT[s] || s).join('; ');
  await Promise.allSettled([
    notifyAllAdmins({ event: 'PARCEL_UPDATED', dedupeKey: `PARCEL_FRAUD:${b._id}`, title: `Parcel ${ref(b)}: possible off-app deal`, message: `Check this cancelled parcel: ${signs}. The rider and the sender are on hold until you decide.`, metadata: { parcelDeliveryId: String(b._id) }, route: `/admin/parcel-delivery?parcel=${b._id}` }),
    ...(b.fraud?.partnerId ? [notifyRider(String(b.fraud.partnerId), { event: 'PARCEL_UPDATED', dedupeKey: `PARCEL_FRAUD_HOLD:${b._id}`, title: 'Your account is on hold', message: 'Our team is reviewing a cancelled parcel. You cannot go on duty until the review is finished.', metadata: { parcelDeliveryId: String(b._id) }, route: '/delivery' })] : []),
  ]);
}
/**
 * Admin decision on a flagged booking. clear / warn: holds lifted. suspend_rider: N days. ban_rider: the rider's
 * account is suspended. ban_customer: the sender can no longer book parcels. ban_both: both.
 */
export async function decideParcelFraud(b, input, adminId, session) {
  if (b.fraud?.status !== 'open') failParcel('This booking is not waiting for a review.', 409);
  const decision = input.decision;
  if (!['clear', 'warn', 'suspend_rider', 'ban_rider', 'ban_customer', 'ban_both'].includes(decision)) failParcel('Choose a decision');
  const note = boundedText(input.reason, 'Review reason');
  const p = await Partner.findById(b.fraud.partnerId).session(session);
  const heldHere = p?.suspension?.kind === 'fraud_review' && String(p.suspension.bookingId) === String(b._id);
  if (p && heldHere) p.suspension = undefined;
  if (p && decision === 'suspend_rider') {
    const days = integer(input.days, 'suspension days', 1, 365);
    p.suspension = { until: new Date(Date.now() + days * 86400000), kind: 'admin', reason: `Suspended for ${days} day${days === 1 ? '' : 's'} after a parcel review`, at: new Date(), bookingId: b._id };
    if (!p.parcelReservation?.bookingId) p.isAvailable = false;
  }
  if (p && ['ban_rider', 'ban_both'].includes(decision)) { p.status = 'suspended'; p.isAvailable = false; p.rejectionReason = 'Suspended after a parcel review: dealing with a customer off the app'; }
  if (p) await p.save({ session });
  if (['ban_customer', 'ban_both'].includes(decision)) await User.updateOne({ _id: b.customerId }, { $set: { parcelBan: { at: new Date(), reason: note, bookingId: b._id, by: adminId } } }, { session });
  b.fraud = { ...b.fraud, status: decision === 'clear' ? 'cleared' : 'decided', decision, ...(decision === 'suspend_rider' ? { days: input.days } : {}), decidedAt: new Date(), decidedBy: String(adminId), note };
  for (const w of b.fraudWatches || []) if (w.status === 'watching' || w.status === 'flagged') w.status = 'closed';
  b.markModified('fraud'); b.markModified('fraudWatches');
}

// ---------------------------------------------------------------- views
/** Charges as each side sees them; `driver` and `admin` also get shares and receipt photos. */
export function parcelChargesView(v, mode) {
  const rules = parcelChargeRules(v);
  if (!rules && !v.charges?.items?.length) return undefined;
  const stop = v.status === 'arrived_at_pickup' ? 'pickup' : v.status === 'arrived_at_dropoff' ? 'dropoff' : null;
  const waiting = stop ? parcelWaiting(v, stop) : null;
  const items = (v.charges?.items || []).filter(i => mode === 'admin' || i.status !== 'void').map(i => ({
    id: i.id, kind: i.kind, name: PARCEL_CHARGE_NAMES[i.kind] || 'Extra charge', amountPaise: i.amountPaise, status: i.status, billing: i.billing, ...(i.stop ? { stop: i.stop } : {}),
    ...(i.minutes ? { minutes: i.minutes } : {}), ...(i.settledAt ? { settledAt: i.settledAt, settledFrom: i.settledFrom } : {}), ...(i.due && !i.settledAt ? { due: true } : {}),
    ...(i.photoUrl ? { photoUrl: i.photoUrl } : {}), ...(mode !== 'customer' ? { driverPaise: i.driverPaise } : {}),
    ...(mode === 'admin' ? { taxPaise: i.taxPaise, platformPaise: i.platformPaise, partnerId: i.partnerId, decidedBy: i.decidedBy, decidedAt: i.decidedAt } : {}) }));
  const cancelCharge = mode !== 'admin' && v.status === 'arrived_at_pickup' ? parcelCancellationCharge(v) : null;
  return {
    items, duePaise: v.charges?.duePaise || 0,
    ...(waiting ? { waiting: { stop, arrivedAt: waiting.arrivedAt, freeUntil: waiting.freeUntil, freeMinutes: waiting.freeMinutes, waitedMinutes: waiting.waitedMinutes, billableMinutes: waiting.billableMinutes, amountPaise: waiting.amountPaise, ratePaise: waiting.ratePaise, capPaise: waiting.capPaise, stopped: Boolean(waiting.frozen) } } : {}),
    ...(cancelCharge ? { cancelCharge } : {}),
    ...(mode === 'driver' && cancelCharge && waiting ? { notAvailableFrom: waiting.freeUntil } : {}),
    ...(rules ? { rules: { freeWaitMinutes: rules.freeWaitMinutes, waitPerMinutePaise: rules.waitPerMinutePaise, waitCapPaise: rules.waitCapPaise, dryRunFeePaise: rules.dryRunFeePaise,
      parkingEnabled: rules.parkingEnabled, parkingMaxPaise: rules.parkingMaxPaise, parkingAutoApprovePaise: rules.parkingAutoApprovePaise, arrivalRadiusMetres: rules.arrivalRadiusMetres } } : {}),
    ...(mode === 'admin' ? { waitingStops: v.charges?.waiting || {} } : {}),
  };
}
/** The policy's charges in short, for booking terms. Null when off. */
export function parcelChargesSummary(config) {
  const c = config?.charges;
  if (!c?.enabled) return null;
  return { freeWaitMinutes: c.freeWaitMinutes, waitPerMinutePaise: c.waitPerMinutePaise, waitCapPaise: c.waitCapPaise, dryRunFeePaise: c.dryRunFeePaise, parkingEnabled: c.parkingEnabled,
    vehicles: (config.vehicles || []).filter(v => ['freeWaitMinutes', 'waitPerMinutePaise', 'waitCapPaise', 'dryRunFeePaise'].some(k => Number.isSafeInteger(v[k])))
      .map(v => ({ id: v.id, freeWaitMinutes: v.freeWaitMinutes ?? c.freeWaitMinutes, waitPerMinutePaise: v.waitPerMinutePaise ?? c.waitPerMinutePaise, waitCapPaise: v.waitCapPaise ?? c.waitCapPaise, dryRunFeePaise: v.dryRunFeePaise ?? c.dryRunFeePaise })) };
}
/** What the rider collects in cash right now: the fare (with charges added to it) plus waiting still running there. */
export function parcelCollectNowPaise(b) {
  const w = parcelWaiting(b, parcelCollectionStop(b));
  return b.pricing.totalPaise + (w && !w.frozen ? w.amountPaise : 0);
}
