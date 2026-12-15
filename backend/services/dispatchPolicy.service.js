import DispatchPolicy from '../models/DispatchPolicy.js';
import { httpError } from '../utils/response.js';

/** Defaults used until an admin saves the rules (owner decisions of 2026-12-15). */
export const DISPATCH_POLICY_DEFAULTS = Object.freeze({
  maxRadiusKm: 30, stepKm: 5, batchSize: 3,
  riderChargesEnabled: false, riderFreeCancelsPerDay: 3, riderCancelChargePaise: 5000,
  sellerPenaltyEnabled: false, sellerFreeCancels: 3, sellerWindowDays: 30, sellerPenaltyPaise: 10000,
});

const FIELDS = {
  maxRadiusKm: [1, 100, 'Furthest rider (km)'],
  stepKm: [1, 50, 'Search step (km)'],
  batchSize: [1, 10, 'Riders offered at a time'],
  riderFreeCancelsPerDay: [0, 50, 'Free rider cancellations a day'],
  riderCancelChargePaise: [0, 1000000, 'Rider charge per extra cancellation'],
  sellerFreeCancels: [0, 100, 'Seller cancellations before a penalty'],
  sellerWindowDays: [1, 365, 'Days counted for seller cancellations'],
  sellerPenaltyPaise: [0, 10000000, 'Seller penalty per extra cancellation'],
};
const FLAGS = ['riderChargesEnabled', 'sellerPenaltyEnabled'];

let cached = null;
let cachedAt = 0;
const TTL_MS = 30 * 1000;

const pick = (row) => Object.fromEntries(Object.keys(DISPATCH_POLICY_DEFAULTS).map((k) => [k, row?.[k] ?? DISPATCH_POLICY_DEFAULTS[k]]));

/** The rules in force (cached for 30 s; a save refreshes at once). Never throws: defaults on a read failure. */
export async function getDispatchPolicy({ fresh = false } = {}) {
  if (!fresh && cached && Date.now() - cachedAt < TTL_MS) return cached;
  try {
    const row = await DispatchPolicy.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
    cached = pick(row);
  } catch {
    cached = cached || { ...DISPATCH_POLICY_DEFAULTS };
  }
  cachedAt = Date.now();
  return cached;
}

/** Validates an admin save: whole numbers in range for every number, booleans for the switches. */
export function validateDispatchPolicy(body = {}) {
  const out = {};
  for (const [key, [min, max, label]] of Object.entries(FIELDS)) {
    const raw = body[key] ?? DISPATCH_POLICY_DEFAULTS[key];
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) throw httpError(400, `${label} must be a whole number from ${min} to ${max}`);
    out[key] = n;
  }
  for (const key of FLAGS) {
    const v = body[key] ?? DISPATCH_POLICY_DEFAULTS[key];
    if (typeof v !== 'boolean') throw httpError(400, `${key} must be true or false`);
    out[key] = v;
  }
  if (out.stepKm > out.maxRadiusKm) throw httpError(400, 'The search step cannot be larger than the furthest rider distance');
  return out;
}

export async function saveDispatchPolicy(body, adminId) {
  const values = validateDispatchPolicy(body);
  await DispatchPolicy.updateMany({ isActive: true }, { $set: { isActive: false } });
  const row = await DispatchPolicy.create({ ...values, isActive: true, updatedBy: adminId });
  await getDispatchPolicy({ fresh: true });
  return row;
}

export async function dispatchPolicyForAdmin() {
  const history = await DispatchPolicy.find().populate('updatedBy', 'name email').sort({ createdAt: -1 }).limit(20).lean();
  return { active: await getDispatchPolicy({ fresh: true }), history };
}

/** For tests. */
export const clearDispatchPolicyCache = () => { cached = null; cachedAt = 0; };
