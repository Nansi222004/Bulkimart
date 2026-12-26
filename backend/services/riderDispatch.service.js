// Fair automatic rider assignment (owner decisions of 2026-12-15).
//
// A ready order is offered to a small batch of riders at a time (DispatchPolicy.batchSize, 3 by default):
//   - riders who have had the fewest orders today (India time) go first, nearer riders first among equals;
//   - the search starts within stepKm of the store and widens a step at a time up to maxRadiusKm (30 km);
//     inside each ring, riders whose own service pincodes / radius cover the store come before riders who are
//     only near it ("even out of radius" when nobody else is there);
//   - a rider is offered an order once per round; when a batch lets the offer window pass, the next batch is
//     offered. When every rider within the cap has answered, the order goes back to the seller and admin.
// Sellers no longer pick riders; they see how many riders are online near them.
import Delivery from '../models/Delivery.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import { riderComplianceBlock } from './vehicleCompliance.service.js';
import { distanceKm } from '../utils/geo.js';
import { activeGoTo } from './goTo.service.js';
import { riderIneligibility, riderPickupPosition } from './riderEligibility.service.js';
import { canTakeAnother } from './riderCapacity.service.js';
import { riderCashAllowsOrder } from './riderCashEligibility.service.js';
import { getDispatchPolicy } from './dispatchPolicy.service.js';
import { reviewUserIds } from '../models/_reviewAccounts.js';

/** How long one rider has to answer an offer: the delivery app's OFFER_WINDOW_SECONDS. */
export const OFFER_WINDOW_MS = 60 * 1000;
/** Allowance for a slow network before the server treats an unanswered offer as expired. */
export const OFFER_GRACE_MS = 5 * 1000;

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** Midnight (India time) at the start of `now`'s day, as a Date. */
export function istDayStart(now = new Date()) {
  const shifted = new Date(now.getTime() + IST_OFFSET_MS);
  shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - IST_OFFSET_MS);
}

/** The current dispatch round of an order: older orders without one are round 0. */
export const dispatchRound = (order) => Number(order?.dispatchRound) || 0;

/** Riders' shop-order trips started today (India time): Map partnerId → count. */
export async function assignedTodayCounts(partnerIds, now = new Date()) {
  if (!partnerIds.length) return new Map();
  const rows = await Delivery.aggregate([
    { $match: { partnerId: { $in: partnerIds }, createdAt: { $gte: istDayStart(now) } } },
    { $group: { _id: '$partnerId', n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
}

/**
 * Every on-duty rider who could take this order now, within the policy's furthest distance (a Go To rider is
 * bounded by their route instead): { rider, km, strict, offeredThisRound }. `strict` = the rider's own coverage
 * (service pincodes, own radius, Same-Day pickup radius) includes this store.
 */
export async function dispatchCandidates(order, pickup, { policy } = {}) {
  const rules = policy || await getDispatchPolicy();
  const round = dispatchRound(order);
  const offered = new Set((order.offerAttempts || []).filter((a) => (Number(a.round) || 0) === round).map((a) => String(a.riderId)));
  const plain = { ...(order.toObject?.() || order), fulfillment: {} }; // a stale requested rider no longer limits the search
  // Store review orders go only to the review rider, wherever they are; real orders never do.
  const review = Boolean(order.isReview), reviewers = await reviewUserIds();
  const riders = await DeliveryPartner.find({ status: 'approved', isAvailable: true, ...(review ? { userId: { $in: reviewers } } : reviewers.length ? { userId: { $nin: reviewers } } : {}) }).populate('userId', 'name phone isActive roles').limit(2000);
  const out = [];
  for (const rider of riders) {
    const km = distanceKm(riderPickupPosition(rider), pickup);
    const goTo = Boolean(activeGoTo(rider));
    if (!review && !goTo && (km === undefined || !Number.isFinite(km) || km > rules.maxRadiusKm)) continue;
    const strict = !riderIneligibility(rider, rider.userId, plain, pickup);
    if (!strict && riderIneligibility(rider, rider.userId, plain, pickup, { ignoreCoverage: true })) continue;
    if (!(await canTakeAnother(rider._id)).ok) continue;
    if (!await riderCashAllowsOrder(rider._id, plain)) continue;
    // Licence, RC and insurance (the legal floor). No-op while document checks are warn-only.
    if (await riderComplianceBlock(rider)) continue;
    out.push({ rider, km: Number.isFinite(km) ? km : 0, strict, offeredThisRound: offered.has(String(rider._id)) });
  }
  return out;
}

/** How many riders could take this order now (the seller's "N riders online near you"). */
export async function onlineRiderCount(order, pickup) {
  return (await dispatchCandidates(order, pickup)).length;
}

/**
 * The next riders to offer this order to: not yet offered it this round, in the smallest ring around the store
 * that has anyone (riders covering the store before riders only near it), fewest orders today first, then nearest.
 */
export async function pickDispatchBatch(order, pickup, { policy, now = new Date() } = {}) {
  const rules = policy || await getDispatchPolicy();
  const fresh = (await dispatchCandidates(order, pickup, { policy: rules })).filter((c) => !c.offeredThisRound);
  if (!fresh.length) return [];
  let pool = [];
  for (let ring = Math.min(rules.stepKm, rules.maxRadiusKm); ; ring = Math.min(ring + rules.stepKm, rules.maxRadiusKm)) {
    const inRing = fresh.filter((c) => order.isReview || activeGoTo(c.rider) || c.km <= ring);
    pool = inRing.filter((c) => c.strict);
    if (!pool.length) pool = inRing;
    if (pool.length || ring >= rules.maxRadiusKm) break;
  }
  const counts = await assignedTodayCounts(pool.map((c) => c.rider._id), now);
  return pool
    .sort((a, b) => (counts.get(String(a.rider._id)) || 0) - (counts.get(String(b.rider._id)) || 0) || a.km - b.km)
    .slice(0, rules.batchSize)
    .map((c) => c.rider);
}

/**
 * Safety net for the in-memory batch timers (lost on a server restart): ready rider orders with nobody assigned,
 * not back with the seller, whose offers have all lapsed — offered to the next batch. Self-throttled to once a
 * minute; the broadcast itself decides whether anything is due.
 */
let lastDispatchSweep = 0;
export async function sweepStalledDispatchesOnce(now = Date.now()) {
  if (now - lastDispatchSweep < 60 * 1000) return 0;
  lastDispatchSweep = now;
  const { default: Order } = await import('../models/Order.js');
  const cutoff = new Date(now - OFFER_WINDOW_MS - OFFER_GRACE_MS);
  const stalled = await Order.find({
    status: 'dispatched', deliveryType: { $nin: ['shiprocket', 'external'] }, needsManualAssignment: { $ne: true },
    $or: [{ deliveryPartnerId: null }, { deliveryPartnerId: { $exists: false } }],
    // no offer still open (a search that found nobody is retried too, and flagged after its attempts)
    offerAttempts: { $not: { $elemMatch: { status: 'OFFERED', offeredAt: { $gte: cutoff } } } },
    updatedAt: { $gte: new Date(now - 24 * 60 * 60 * 1000) },
  }).select('_id').limit(50).lean();
  if (!stalled.length) return 0;
  const { broadcastNewOrderToRiders } = await import('../controllers/deliveryPartner.controller.js');
  for (const o of stalled) await broadcastNewOrderToRiders(o._id).catch((e) => console.error('[DISPATCH SWEEP]', e.message));
  return stalled.length;
}
