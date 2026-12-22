// Parcel pickup/delivery checks (owner decision 2026-12-19, parcels only; shop orders keep their delivery OTP).
//
// Admin settings (Parcel settings → Pickup & delivery checks, policy config.proof):
//   pickupOtp      sender's 6-digit code at pickup: on/off (default on, as before)
//   deliveryOtp    recipient's 6-digit code at delivery: on/off (default on, as before)
//   highValueOtp   { enabled, minFarePaise }: both codes compulsory when the parcel's fare is at least this much
//   photoProof     { enabled, percent }: a delivery photo on a random share of parcels; the rider learns it only
//                  at the drop, so any delivery may be checked
// Per rider (admin, for suspicious riders): DeliveryPartner.parcelStrictChecks.on → both codes + photo, every parcel.
// Per booking (admin): require a code or a photo on one booking (proof.plan.admin), never loosen.
//
// The plan is decided when a rider accepts (parcelAssignment.service.js) and kept on the booking as proof.plan, so
// a setting changed later does not move the goalposts mid-trip. Bookings without a plan (accepted before this
// existed) keep both codes and no photo, exactly as before.
import crypto from 'node:crypto';
import { httpError } from '../utils/response.js';
const failParcel = (message, status = 400) => { throw httpError(status, message); };

const MAX_FARE_PAISE = 100_000_00; // ₹1,00,000
export const DEFAULT_PHOTO_PERCENT = 20;
const LEGACY_PLAN = Object.freeze({ pickupOtp: true, deliveryOtp: true, photo: false, legacy: true });

const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const blank = v => v === undefined || v === null || v === '';

/** Validates config.proof. Absent (older policies) = both codes on, nothing else: today's behaviour. */
export function validateProofConfig(input) {
  const x = obj(input), hv = obj(x.highValueOtp), ph = obj(x.photoProof);
  const minFarePaise = blank(hv.minFarePaise) ? 0 : Number(hv.minFarePaise);
  if (!Number.isSafeInteger(minFarePaise) || minFarePaise < 0 || minFarePaise > MAX_FARE_PAISE) failParcel('High-value fare must be between ₹0 and ₹1,00,000');
  if (hv.enabled === true && minFarePaise <= 0) failParcel('Enter the fare from which the OTP is compulsory');
  const percent = blank(ph.percent) ? DEFAULT_PHOTO_PERCENT : Number(ph.percent);
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) failParcel('Photo proof share must be 1 to 100 %');
  return {
    pickupOtp: x.pickupOtp !== false,
    deliveryOtp: x.deliveryOtp !== false,
    highValueOtp: { enabled: hv.enabled === true, minFarePaise },
    photoProof: { enabled: ph.enabled === true, percent },
  };
}

/**
 * The checks for this booking with this rider. `config` is the live policy config; `random(n)` returns 0..n-1
 * (tests pass their own). Admin requirements already on the booking are kept.
 */
export function decideParcelProofPlan(b, partner, config, { random = n => crypto.randomInt(n), now = new Date() } = {}) {
  let cfg;
  try { cfg = validateProofConfig(config?.proof); } catch { cfg = validateProofConfig(undefined); }
  // The booking type's own checks (Home Shifting: OTP at pickup …), frozen with the booking. Blank = live setting.
  const typeProof = obj(b?.details?.bookingType?.proof);
  if (typeof typeProof.pickupOtp === 'boolean') cfg = { ...cfg, pickupOtp: typeProof.pickupOtp };
  if (typeof typeProof.deliveryOtp === 'boolean') cfg = { ...cfg, deliveryOtp: typeProof.deliveryOtp };
  if (typeProof.photo === 'off') cfg = { ...cfg, photoProof: { enabled: false, percent: cfg.photoProof.percent } };
  if (typeProof.photo === 'random') cfg = { ...cfg, photoProof: { enabled: true, percent: Number.isInteger(typeProof.photoPercent) ? typeProof.photoPercent : 20 } };
  if (typeProof.photo === 'always') cfg = { ...cfg, photoProof: { enabled: true, percent: 100 } };
  const fare = Number(b.pricing?.totalPaise) || 0;
  const highValue = cfg.highValueOtp.enabled && fare >= cfg.highValueOtp.minFarePaise;
  const strict = partner?.parcelStrictChecks?.on === true;
  const randomPhoto = cfg.photoProof.enabled && random(100) < cfg.photoProof.percent;
  const admin = obj(b.proof?.plan?.admin);
  return {
    pickupOtp: cfg.pickupOtp || highValue || strict || admin.pickupOtp === true,
    deliveryOtp: cfg.deliveryOtp || highValue || strict || admin.deliveryOtp === true,
    photo: randomPhoto || strict || admin.photo === true,
    because: { ...(highValue ? { highValue: true } : {}), ...(strict ? { strictRider: true } : {}), ...(randomPhoto ? { randomPhoto: true } : {}) },
    ...(Object.keys(admin).length ? { admin } : {}),
    partnerId: partner?._id ? String(partner._id) : undefined,
    decidedAt: now,
  };
}

/** The checks in force on a booking (older bookings: both codes, no photo). */
export const parcelProofPlan = b => (b?.proof?.plan && typeof b.proof.plan.pickupOtp === 'boolean' ? b.proof.plan : LEGACY_PLAN);

/** A booking going back to the search (rider cancelled, admin reassigned): the next rider gets a fresh plan, but
 * anything an admin required on this booking stays. */
export const proofKeptOnReassign = b => (b?.proof?.plan?.admin && Object.keys(b.proof.plan.admin).length ? { plan: { admin: { ...b.proof.plan.admin } } } : {});

/** Puts the plan on the booking (called inside the acceptance transaction). */
export function setParcelProofPlan(b, partner, config, options) {
  b.proof = { ...(b.proof || {}), plan: decideParcelProofPlan(b, partner, config, options) };
  b.markModified?.('proof');
  return b.proof.plan;
}

/**
 * Admin: require a code or the delivery photo on one booking. Only tightens; a step already done cannot change.
 * input: { pickupOtp?, deliveryOtp?, photo? } (true to require).
 */
export function requireParcelProof(b, input) {
  const want = ['pickupOtp', 'deliveryOtp', 'photo'].filter(k => input?.[k] === true);
  if (!want.length) failParcel('Choose what to require: pickup OTP, delivery OTP or delivery photo');
  if (['delivered', 'cancelled'].includes(b.status)) failParcel('This booking is closed', 409);
  if (want.includes('pickupOtp') && b.proof?.pickup?.verifiedAt) failParcel('The parcel has already been picked up', 409);
  const current = parcelProofPlan(b);
  const admin = { ...obj(b.proof?.plan?.admin) };
  for (const k of want) admin[k] = true;
  const base = current.legacy ? { pickupOtp: true, deliveryOtp: true, photo: false } : current;
  const plan = { ...base, legacy: undefined, admin };
  for (const k of want) plan[k] = true;
  delete plan.legacy;
  b.proof = { ...(b.proof || {}), plan };
  b.markModified?.('proof');
  return plan;
}

/**
 * What each viewer sees of the plan. The rider learns about the photo only at the drop (so every delivery may be
 * checked); the customer only whether codes will be asked; admins everything.
 */
export function parcelProofView(b, mode) {
  const plan = parcelProofPlan(b);
  if (mode === 'admin') return { ...plan };
  if (mode === 'customer') return { pickupOtp: plan.pickupOtp, deliveryOtp: plan.deliveryOtp };
  const atDrop = b.status === 'arrived_at_dropoff';
  return { pickupOtp: plan.pickupOtp, deliveryOtp: plan.deliveryOtp, ...(atDrop ? { photo: plan.photo } : {}) };
}

/** Admin: turn strict checks on/off for a rider (suspicious behaviour). Kept with a short history. */
export function setRiderStrictChecks(partner, { on, reason }, admin) {
  if (typeof on !== 'boolean') failParcel('Choose on or off');
  const note = typeof reason === 'string' ? reason.trim().slice(0, 300) : '';
  if (on && !note) failParcel('Give a reason for strict checks (kept in the history)');
  const prev = obj(partner.parcelStrictChecks);
  const entry = { on, reason: note || undefined, by: admin?._id, byName: admin?.name || admin?.email, at: new Date() };
  partner.parcelStrictChecks = { on, reason: on ? note : undefined, by: entry.by, byName: entry.byName, at: entry.at, history: [...(Array.isArray(prev.history) ? prev.history : []), entry].slice(-50) };
  partner.markModified?.('parcelStrictChecks');
  return partner.parcelStrictChecks;
}
