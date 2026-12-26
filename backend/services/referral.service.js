import crypto from 'crypto';
import mongoose from 'mongoose';
import ReferralProgramme, { REFERRAL_PROGRAMMES, REFERRAL_PROGRAMME_STATUSES } from '../models/ReferralProgramme.js';
import ReferralCode from '../models/ReferralCode.js';
import Referral from '../models/Referral.js';
import ReferralReward, { REFERRAL_REWARD_WAITING } from '../models/ReferralReward.js';
import User from '../models/User.js';
import Seller from '../models/Seller.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import Delivery from '../models/Delivery.js';
import ParcelDelivery from '../models/ParcelDelivery.js';
import Order from '../models/Order.js';
import Return from '../models/Return.js';
import { WALLET_TRANSACTION_TYPE, WALLET_REFERENCE_TYPE } from '../models/WalletLedger.js';
import { VENDOR_STATUS, RETURN_STATUS } from '../constants/enums.js';
import { riderVehicleTypes, riderVehicleLabel } from '../utils/riderVehicles.js';
import { creditWallet, debitWallet } from './wallet.service.js';
import { postLedgerEntry } from './sellerLedger.service.js';
import { postRiderWallet } from './riderWallet.service.js';
import { financialTransaction } from './financeSafety.service.js';
import { httpError } from '../utils/response.js';

/**
 * Referral & Earn: customers, sellers and riders bring in new people of their own kind and earn when those people
 * reach steps the admin sets (admin panel → Referrals; models/ReferralProgramme.js). Nothing about amounts, steps or
 * limits is in code.
 *
 *   1. Everyone has one code (ReferralCode), shared from the Refer screen.
 *   2. A new person enters it when signing up (customer OTP, seller "Register store", rider "Register"); sellers and
 *      riders can still add it until they submit their application. attachReferral() records a Referral with a copy
 *      of the steps on offer at that moment (terms), so later admin changes never alter it.
 *   3. evaluateReferral() checks which steps are reached and creates one ReferralReward per step (unique key
 *      REFERRAL:<id>:<step>). It runs on signup and approval, and every few minutes from the order sweeper, and is
 *      safe to run any number of times.
 *   4. A reward is credited at once, unless it must wait: programme paused (held_paused, paid on resume), every
 *      reward needs an admin (pending_approval), the referrer is no longer active (pending_approval), or the monthly
 *      limit is reached (held_limit). Money goes to the customer wallet, the rider wallet or the seller's available
 *      earnings, with Bulkimart's cost on ledger account referral_expense, all in one transaction.
 *   5. Fraud checks (own code, same phone/device, same bank account / UPI / PAN / GSTIN) block a referral; an admin
 *      can release it with a reason. Admins can also reverse a credited reward (taken back from the wallet; a
 *      customer wallet never goes below zero and any shortfall is recorded as unrecovered).
 */

export const PROGRAMME_LABEL = { customer: 'Customer', seller: 'Seller', rider: 'Rider' };
const STEP_LABEL = { signup: 'Signed up', first_order: 'First order completed', approval: 'Store approved' };
const MONEY_MAX_PAISE = 100000 * 100; // ₹1,00,000 per step / limit
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const OBJECT_ID = /^[a-f\d]{24}$/i;
const DAY = 24 * 3600 * 1000;

const inr = (paise) => `₹${((Number(paise) || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const now = () => new Date();
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || 'Your friend';
const maskPhone = (phone) => { const d = String(phone || '').replace(/\D/g, ''); return d.length >= 4 ? `••••••${d.slice(-4)}` : ''; };
/** Calendar month in India time, e.g. 2026-12. */
const istMonth = (date) => new Date(new Date(date).getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 7);
const istMonthStart = (date) => {
  const [y, m] = istMonth(date).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1) - 5.5 * 3600 * 1000);
};
const normaliseCode = (code) => String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
const assertProgramme = (programme) => {
  if (!REFERRAL_PROGRAMMES.includes(programme)) throw httpError(400, 'Unknown referral programme');
  return programme;
};

// ---------------------------------------------------------------------------------------------- programme settings
const DEFAULTS = {
  status: 'off', version: 0, signupRewardPaise: 0, firstOrderRewardPaise: 0, firstOrderMinPaise: 0,
  approvalRewardPaise: 0, expiryDays: 90, schemes: [], monthlyRewardLimit: 0, monthlyAmountLimitPaise: 0,
  requireAdminApproval: false, termsNote: '',
};

export async function getProgramme(programme) {
  assertProgramme(programme);
  const doc = await ReferralProgramme.findById(programme).lean();
  return { ...DEFAULTS, ...(doc || {}), _id: programme, schemes: doc?.schemes || [] };
}

const rupeesToPaise = (value, label, { allowBlank = false } = {}) => {
  if (allowBlank && (value === undefined || value === null || value === '')) return 0;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw httpError(400, `${label} must be ₹0 or more`);
  const paise = Math.round(n * 100);
  if (Math.abs(paise - n * 100) > 0.0001) throw httpError(400, `${label} can have at most 2 decimal places`);
  if (paise > MONEY_MAX_PAISE) throw httpError(400, `${label} must be ₹1,00,000 or less`);
  return paise;
};
const wholeNumber = (value, label, min, max) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw httpError(400, `${label} must be a whole number from ${min} to ${max}`);
  return n;
};
const slug = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);

/** Admin input (rupees) → stored settings (paise). Throws a 400 with a message an admin can act on. */
function validateProgrammeInput(programme, input = {}) {
  const out = {};
  if (!REFERRAL_PROGRAMME_STATUSES.includes(input.status)) throw httpError(400, 'Choose On, Paused or Off');
  out.status = input.status;
  out.monthlyRewardLimit = wholeNumber(input.monthlyRewardLimit ?? 0, 'Rewards per referrer per month', 0, 10000);
  out.monthlyAmountLimitPaise = rupeesToPaise(input.monthlyAmountLimit ?? 0, 'Amount per referrer per month');
  out.requireAdminApproval = Boolean(input.requireAdminApproval);
  out.termsNote = String(input.termsNote || '').trim().slice(0, 1000);
  out.expiryDays = wholeNumber(input.expiryDays ?? 90, 'Days to reach the steps', 1, 730);

  if (programme === 'customer') {
    out.signupRewardPaise = rupeesToPaise(input.signupReward, 'Signup reward', { allowBlank: true });
    out.firstOrderRewardPaise = rupeesToPaise(input.firstOrderReward, 'First order reward', { allowBlank: true });
    out.firstOrderMinPaise = rupeesToPaise(input.firstOrderMin, 'Minimum first order value', { allowBlank: true });
    if (out.status !== 'off' && !(out.signupRewardPaise + out.firstOrderRewardPaise > 0)) throw httpError(400, 'Set at least one reward above ₹0, or switch the programme off');
  } else if (programme === 'seller') {
    out.signupRewardPaise = rupeesToPaise(input.signupReward, 'Signup reward', { allowBlank: true });
    out.approvalRewardPaise = rupeesToPaise(input.approvalReward, 'Approval reward', { allowBlank: true });
    if (out.status !== 'off' && !(out.signupRewardPaise + out.approvalRewardPaise > 0)) throw httpError(400, 'Set at least one reward above ₹0, or switch the programme off');
  } else {
    const schemes = Array.isArray(input.schemes) ? input.schemes : [];
    if (schemes.length > 10) throw httpError(400, 'At most 10 rider schemes');
    const keys = new Set(); const covered = new Map();
    out.schemes = schemes.map((s, i) => {
      const name = String(s?.name || '').trim().slice(0, 60);
      if (name.length < 2) throw httpError(400, `Scheme ${i + 1}: enter a name`);
      const key = slug(s.key || name) || `scheme_${i + 1}`;
      if (keys.has(key)) throw httpError(400, `Two schemes are called "${name}"; use different names`);
      keys.add(key);
      const vehicleTypes = [...new Set(Array.isArray(s.vehicleTypes) ? s.vehicleTypes : [])];
      if (!vehicleTypes.length || vehicleTypes.some((v) => !riderVehicleTypes().some((t) => t.key === v))) throw httpError(400, `${name}: choose the vehicles it covers`);
      const active = s.active !== false;
      if (active) for (const v of vehicleTypes) {
        if (covered.has(v)) throw httpError(400, `${riderVehicleLabel(v)} is in both "${covered.get(v)}" and "${name}"; a vehicle can be in one active scheme only`);
        covered.set(v, name);
      }
      const milestones = Array.isArray(s.milestones) ? s.milestones : [];
      if (!milestones.length || milestones.length > 10) throw httpError(400, `${name}: add 1 to 10 steps`);
      let lastDeliveries = 0; let lastDays = 0;
      const steps = milestones.map((m, j) => {
        const deliveries = wholeNumber(m?.deliveries, `${name} step ${j + 1}: deliveries`, 1, 100000);
        const days = wholeNumber(m?.days, `${name} step ${j + 1}: days`, 1, 365);
        if (deliveries <= lastDeliveries) throw httpError(400, `${name} step ${j + 1}: deliveries must be more than the step before`);
        if (days < lastDays) throw httpError(400, `${name} step ${j + 1}: days cannot be fewer than the step before`);
        lastDeliveries = deliveries; lastDays = days;
        return { key: `d${deliveries}_${days}`, deliveries, days, rewardPaise: rupeesToPaise(m?.reward, `${name} step ${j + 1}: reward`) };
      });
      return { key, name, vehicleTypes, active, milestones: steps };
    });
    if (out.status !== 'off' && !out.schemes.some((s) => s.active && s.milestones.some((m) => m.rewardPaise > 0))) {
      throw httpError(400, 'Add an active scheme with at least one reward above ₹0, or switch the programme off');
    }
  }
  return out;
}

const settingsSnapshot = (p) => {
  const { history, _id, createdAt, updatedAt, updatedBy, __v, ...rest } = p || {}; // eslint-disable-line no-unused-vars
  return rest;
};

/** Admin view of one programme, money in rupees. */
export async function programmeForAdmin(programme) {
  const p = await getProgramme(programme);
  const r = (paise) => (Number(paise) || 0) / 100;
  return {
    programme, status: p.status, version: p.version, updatedAt: p.updatedAt,
    signupReward: r(p.signupRewardPaise), firstOrderReward: r(p.firstOrderRewardPaise), firstOrderMin: r(p.firstOrderMinPaise),
    approvalReward: r(p.approvalRewardPaise), expiryDays: p.expiryDays,
    schemes: (p.schemes || []).map((s) => ({ ...s, milestones: s.milestones.map((m) => ({ deliveries: m.deliveries, days: m.days, reward: r(m.rewardPaise) })) })),
    monthlyRewardLimit: p.monthlyRewardLimit, monthlyAmountLimit: r(p.monthlyAmountLimitPaise),
    requireAdminApproval: p.requireAdminApproval, termsNote: p.termsNote,
    history: (p.history || []).slice(-20).reverse().map((h) => ({ at: h.at, by: h.by, version: h.version, note: h.note, status: h.after?.status })),
    vehicleTypes: riderVehicleTypes().map((t) => ({ value: t.key, label: t.name })),
  };
}

/** Saves a programme's settings as a new version (history keeps before/after). Resuming pays rewards held by the pause. */
export async function saveProgramme(programme, input, adminId, { note } = {}) {
  assertProgramme(programme);
  const next = validateProgrammeInput(programme, input);
  const current = await getProgramme(programme);
  const version = (current.version || 0) + 1;
  const updated = await ReferralProgramme.findOneAndUpdate(
    { _id: programme, version: current.version || 0 },
    {
      $set: { ...next, version, updatedBy: adminId },
      $push: { history: { $each: [{ at: now(), by: adminId, version, note: String(note || '').trim().slice(0, 300) || undefined, before: settingsSnapshot(current), after: next }], $slice: -100 } },
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  ).lean().catch((error) => {
    if (error?.code === 11000) throw httpError(409, 'Someone else saved these settings just now. Reload and try again.');
    throw error;
  });
  if (current.status !== 'on' && updated.status === 'on') await releasePausedRewards(programme).catch((e) => console.error('[REFERRAL] releasing paused rewards failed:', e.message));
  return { programme: updated, before: settingsSnapshot(current) };
}

/** What the steps were when a referral started (copied onto it). */
function termsFrom(p) {
  if (p._id === 'rider') {
    return {
      version: p.version, expiryDays: p.expiryDays,
      schemes: (p.schemes || []).filter((s) => s.active).map((s) => ({ key: s.key, name: s.name, vehicleTypes: s.vehicleTypes, milestones: s.milestones })),
    };
  }
  const steps = p._id === 'customer'
    ? [{ step: 'signup', rewardPaise: p.signupRewardPaise }, { step: 'first_order', rewardPaise: p.firstOrderRewardPaise, minOrderPaise: p.firstOrderMinPaise }]
    : [{ step: 'signup', rewardPaise: p.signupRewardPaise }, { step: 'approval', rewardPaise: p.approvalRewardPaise }];
  return { version: p.version, expiryDays: p.expiryDays, steps: steps.filter((s) => s.rewardPaise > 0) };
}

/** Public summary of what a referrer can earn now (Refer screen). */
function offerFrom(p) {
  if (p._id === 'rider') {
    return {
      schemes: (p.schemes || []).filter((s) => s.active).map((s) => ({
        key: s.key, name: s.name, vehicleTypes: s.vehicleTypes, vehicleLabels: s.vehicleTypes.map((v) => riderVehicleLabel(v)),
        upToPaise: s.milestones.reduce((n, m) => n + m.rewardPaise, 0),
        milestones: s.milestones.map((m) => ({ deliveries: m.deliveries, days: m.days, rewardPaise: m.rewardPaise })),
      })),
    };
  }
  const steps = termsFrom(p).steps.map((s) => ({ ...s, label: stepLabel(p._id, s) }));
  return { steps, upToPaise: steps.reduce((n, s) => n + s.rewardPaise, 0), expiryDays: p.expiryDays };
}

function stepLabel(programme, s) {
  if (programme === 'rider') return `${s.deliveries} deliveries in ${s.days} day${s.days === 1 ? '' : 's'}`;
  if (s.step === 'first_order') return s.minOrderPaise ? `First order of ${inr(s.minOrderPaise)} or more completed` : STEP_LABEL.first_order;
  if (s.step === 'signup' && programme === 'seller') return 'Registered a store';
  return STEP_LABEL[s.step] || s.step;
}

// ---------------------------------------------------------------------------------------------- codes
/** The person's own code, made on first use. */
export async function ensureReferralCode(userId) {
  const existing = await ReferralCode.findOne({ userId }).lean();
  if (existing) return existing.code;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const bytes = crypto.randomBytes(6);
    const code = `BM${[...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')}`;
    try {
      return (await ReferralCode.create({ userId, code })).code;
    } catch (error) {
      if (error?.code !== 11000) throw error;
      const mine = await ReferralCode.findOne({ userId }).lean();
      if (mine) return mine.code; // made by a parallel request
    }
  }
  throw httpError(503, 'Could not create a referral code. Please try again.');
}

/** Whether this login can refer in a programme right now, and the profile rewards go to. */
async function referrerStanding(programme, userId) {
  const user = await User.findById(userId).select('isActive customerRegistered name phone').lean();
  if (!user || user.isActive === false) return { ok: false, reason: 'This account is not active' };
  if (programme === 'customer') return user.customerRegistered === false ? { ok: false, reason: 'Only registered customers can refer customers' } : { ok: true, user };
  if (programme === 'seller') {
    const seller = await Seller.findOne({ userId }).select('_id status').lean();
    return seller?.status === VENDOR_STATUS.APPROVED ? { ok: true, user, seller } : { ok: false, reason: 'Only approved sellers can refer sellers' };
  }
  const partner = await DeliveryPartner.findOne({ userId }).select('_id status').lean();
  return partner?.status === VENDOR_STATUS.APPROVED ? { ok: true, user, partner } : { ok: false, reason: 'Only approved riders can refer riders' };
}

/** Code check while typing it in (signup screens). Reveals only the referrer's first name. */
export async function checkReferralCode({ programme, code, userId = null }) {
  assertProgramme(programme);
  const clean = normaliseCode(code);
  if (clean.length < 4) return { valid: false, message: 'Enter the full code' };
  const p = await getProgramme(programme);
  if (p.status !== 'on') return { valid: false, message: 'Referral codes are not being accepted right now' };
  const owner = await ReferralCode.findOne({ code: clean }).lean();
  if (!owner) return { valid: false, message: 'This code is not valid' };
  if (userId && String(owner.userId) === String(userId)) return { valid: false, message: 'You cannot use your own code' };
  const standing = await referrerStanding(programme, owner.userId);
  if (!standing.ok) return { valid: false, message: 'This code cannot be used here' };
  return { valid: true, referrerName: firstName(standing.user.name), code: clean };
}

// ---------------------------------------------------------------------------------------------- joining with a code
const historyEntry = (event, { actorType = 'system', actorId, note } = {}) => ({ at: now(), event, actorType, ...(actorId ? { actorId } : {}), ...(note ? { note: String(note).slice(0, 300) } : {}) });

/** Devices the referrer has used (push registrations and their own signup). */
async function devicesOf(userId) {
  const [user, own] = await Promise.all([
    User.findById(userId).select('pushTokens.deviceId').lean(),
    Referral.find({ refereeUserId: userId, deviceId: { $exists: true, $ne: '' } }).select('deviceId').lean(),
  ]);
  return new Set([...(user?.pushTokens || []).map((t) => t.deviceId), ...own.map((r) => r.deviceId)].filter(Boolean));
}

/**
 * A new person used a code. Never throws for a bad code: signup must not fail because of it. Returns
 * { applied, message, referralId? }. The caller has already made sure the person is new to this programme.
 */
export async function attachReferral({ programme, refereeUserId, code, deviceId, refereePartnerId, refereeSellerId, source = 'signup' }) {
  assertProgramme(programme);
  const clean = normaliseCode(code);
  if (!clean) return { applied: false };
  try {
    const p = await getProgramme(programme);
    if (p.status !== 'on') return { applied: false, message: 'Referral codes are not being accepted right now' };
    const owner = await ReferralCode.findOne({ code: clean }).lean();
    if (!owner) return { applied: false, message: 'The referral code was not valid' };
    if (String(owner.userId) === String(refereeUserId)) return { applied: false, message: 'You cannot use your own referral code' };
    const standing = await referrerStanding(programme, owner.userId);
    if (!standing.ok) return { applied: false, message: 'The referral code cannot be used here' };
    if (await Referral.exists({ programme, refereeUserId })) return { applied: false, message: 'A referral code was already used for this account' };

    // Same device as the referrer, or as another person this referrer brought in.
    const flags = [];
    const device = String(deviceId || '').trim().slice(0, 200);
    if (device) {
      const referrerDevices = await devicesOf(owner.userId);
      if (referrerDevices.has(device)) flags.push({ code: 'same_device', detail: 'Signed up on a phone the referrer uses', at: now() });
      else if (await Referral.exists({ referrerUserId: owner.userId, deviceId: device, refereeUserId: { $ne: refereeUserId } })) {
        flags.push({ code: 'shared_device', detail: 'Another person this referrer brought in signed up on the same phone', at: now() });
      }
    }
    const referral = await Referral.create({
      programme, referrerUserId: owner.userId, refereeUserId, code: clean, terms: termsFrom(p),
      ...(refereePartnerId ? { refereePartnerId } : {}), ...(refereeSellerId ? { refereeSellerId } : {}),
      ...(device ? { deviceId: device } : {}),
      status: flags.length ? 'blocked' : 'active',
      fraud: { flags },
      history: [historyEntry(flags.length ? 'blocked' : 'started', { actorType: 'user', actorId: refereeUserId, note: flags.length ? flags.map((f) => f.detail).join('; ') : `Joined with code ${clean} (${source})` })],
    });
    if (!flags.length) {
      await evaluateReferral(referral._id).catch((e) => console.error('[REFERRAL] first evaluation failed:', e.message));
      notifyReferrer(programme, owner.userId, {
        title: 'Someone joined with your code',
        message: `${firstName((await User.findById(refereeUserId).select('name').lean())?.name)} joined Bulkimart with your referral code. Track their progress in Refer & Earn.`,
        referralId: referral._id,
      });
    }
    return { applied: true, referralId: referral._id, message: `Referral code ${clean} applied` };
  } catch (error) {
    if (error?.code === 11000) return { applied: false, message: 'A referral code was already used for this account' };
    console.error('[REFERRAL] could not apply a code:', error.message);
    return { applied: false, message: 'The referral code could not be applied' };
  }
}

/** Seller / rider who skipped the code at signup: add it until the application is submitted. */
export async function applyReferralCodeLater({ programme, userId, code, deviceId }) {
  assertProgramme(programme);
  if (programme === 'customer') throw httpError(400, 'A customer referral code can only be entered when signing up');
  if (await Referral.exists({ programme, refereeUserId: userId })) throw httpError(409, 'A referral code was already used for this account');
  let extra = {};
  if (programme === 'seller') {
    const seller = await Seller.findOne({ userId }).select('_id status onboardingStep').lean();
    if (seller && (seller.status !== VENDOR_STATUS.INCOMPLETE || seller.onboardingStep >= 5)) throw httpError(409, 'A referral code can only be added before you submit your store for review');
    if (seller) extra = { refereeSellerId: seller._id };
  } else {
    const partner = await DeliveryPartner.findOne({ userId }).select('_id status').lean();
    if (!partner) throw httpError(404, 'Start your rider registration first');
    if (partner.status !== VENDOR_STATUS.INCOMPLETE) throw httpError(409, 'A referral code can only be added before you submit your application');
    extra = { refereePartnerId: partner._id };
  }
  const result = await attachReferral({ programme, refereeUserId: userId, code, deviceId, source: 'added_later', ...extra });
  if (!result.applied) throw httpError(400, result.message || 'The referral code could not be applied');
  return result;
}

// ---------------------------------------------------------------------------------------------- reaching steps
/** Identity shared with the referrer or with another person they brought in → blocked (rider / seller). */
async function identityFlags(referral) {
  if (referral.programme === 'customer') return [];
  const flags = [];
  const others = await Referral.find({ referrerUserId: referral.referrerUserId, programme: referral.programme, _id: { $ne: referral._id } }).select('refereeUserId').lean();
  const otherIds = others.map((o) => o.refereeUserId);
  const add = (code, detail) => flags.push({ code, detail, at: now() });
  if (referral.programme === 'rider') {
    const pick = 'userId bankDetails.accountNo bankDetails.upiId';
    const [mine, referrer, peers] = await Promise.all([
      DeliveryPartner.findOne({ userId: referral.refereeUserId }).select(pick).lean(),
      DeliveryPartner.findOne({ userId: referral.referrerUserId }).select(pick).lean(),
      otherIds.length ? DeliveryPartner.find({ userId: { $in: otherIds } }).select(pick).lean() : [],
    ]);
    const acc = (p) => String(p?.bankDetails?.accountNo || '').replace(/\s/g, '');
    const upi = (p) => String(p?.bankDetails?.upiId || '').trim().toLowerCase();
    if (acc(mine) && acc(mine) === acc(referrer)) add('same_bank', 'Same bank account as the referrer');
    if (upi(mine) && upi(mine) === upi(referrer)) add('same_upi', 'Same UPI ID as the referrer');
    if (acc(mine) && peers.some((p) => acc(p) === acc(mine))) add('shared_bank', 'Same bank account as another rider this referrer brought in');
    if (upi(mine) && peers.some((p) => upi(p) === upi(mine))) add('shared_upi', 'Same UPI ID as another rider this referrer brought in');
  } else {
    const pick = 'userId pan gstin bankDetails.accountNo';
    const [mine, referrer, peers] = await Promise.all([
      Seller.findOne({ userId: referral.refereeUserId }).select(pick).lean(),
      Seller.findOne({ userId: referral.referrerUserId }).select(pick).lean(),
      otherIds.length ? Seller.find({ userId: { $in: otherIds } }).select(pick).lean() : [],
    ]);
    const norm = (v) => String(v || '').replace(/\s/g, '').toUpperCase();
    for (const [field, label] of [['pan', 'PAN'], ['gstin', 'GSTIN']]) {
      if (norm(mine?.[field]) && norm(mine[field]) === norm(referrer?.[field])) add(`same_${field}`, `Same ${label} as the referrer`);
      if (norm(mine?.[field]) && peers.some((p) => norm(p[field]) === norm(mine[field]))) add(`shared_${field}`, `Same ${label} as another seller this referrer brought in`);
    }
    const acc = (s) => norm(s?.bankDetails?.accountNo);
    if (acc(mine) && acc(mine) === acc(referrer)) add('same_bank', 'Same bank account as the referrer');
    if (acc(mine) && peers.some((p) => acc(p) === acc(mine))) add('shared_bank', 'Same bank account as another seller this referrer brought in');
  }
  return flags;
}

/** Is this order final: delivered, every return window over, and no return in progress or done. */
async function orderIsFinal(order, at) {
  if ((order.items || []).some((i) => i.returnEligibleUntil && new Date(i.returnEligibleUntil) > at)) return false;
  return !(await Return.exists({ orderId: order._id, status: { $nin: [RETURN_STATUS.REJECTED, RETURN_STATUS.CANCELLED] } }));
}

async function customerSteps(referral, at) {
  const terms = referral.terms;
  const deadline = new Date(new Date(referral.createdAt).getTime() + terms.expiryDays * DAY);
  const reached = []; const progress = {};
  let done = true;
  for (const s of terms.steps) {
    if (s.step === 'signup') {
      const u = await User.findById(referral.refereeUserId).select('customerRegistered').lean();
      if (u?.customerRegistered !== false) reached.push({ ...s, reachedAt: referral.createdAt });
      else done = done && at > deadline;
    } else if (s.step === 'first_order') {
      const orders = await Order.find({
        userId: referral.refereeUserId, isReview: { $ne: true }, status: 'delivered', createdAt: { $gte: referral.createdAt },
        deliveredAt: { $lte: deadline }, ...(s.minOrderPaise ? { 'pricing.totalAmount': { $gte: s.minOrderPaise / 100 } } : {}),
      }).sort({ deliveredAt: 1 }).limit(20).select('_id orderId deliveredAt items.returnEligibleUntil pricing.totalAmount').lean();
      let final = null; let waiting = null;
      for (const o of orders) {
        if (await orderIsFinal(o, at)) { final = o; break; }
        const ends = (o.items || []).map((i) => i.returnEligibleUntil).filter(Boolean).map((d) => new Date(d)).filter((d) => d > at);
        if (!waiting && ends.length) waiting = { orderId: String(o._id), finalAt: new Date(Math.max(...ends)) };
      }
      if (final) {
        reached.push({ ...s, reachedAt: at, orderId: final._id });
        progress.firstOrder = { orderId: String(final._id), state: 'done' };
      } else {
        if (waiting) progress.firstOrder = { ...waiting, state: 'return_window' };
        if (waiting || at <= deadline) done = false;
      }
    }
  }
  progress.deadline = deadline;
  return { reached, progress, done };
}

async function sellerSteps(referral, at) {
  const terms = referral.terms;
  const deadline = new Date(new Date(referral.createdAt).getTime() + terms.expiryDays * DAY);
  const seller = await Seller.findOne({ userId: referral.refereeUserId }).select('_id status approvedAt createdAt').lean();
  const reached = []; let done = true;
  for (const s of terms.steps) {
    if (s.step === 'signup') {
      if (seller) reached.push({ ...s, reachedAt: seller.createdAt || referral.createdAt });
      else if (at <= deadline) done = false;
    } else if (s.step === 'approval') {
      if (seller?.status === VENDOR_STATUS.APPROVED && seller.approvedAt && new Date(seller.approvedAt) <= deadline) reached.push({ ...s, reachedAt: seller.approvedAt });
      else if (at <= deadline) done = false;
    }
  }
  return { reached, progress: { deadline, sellerStatus: seller?.status || 'not_started' }, done, sellerId: seller?._id };
}

/** Deliveries a rider completed between two times: shop-order trips (not return pickups) and parcels. */
export async function riderDeliveriesBetween(partnerId, from, to) {
  const [trips, parcels] = await Promise.all([
    Delivery.countDocuments({
      partnerId, status: 'delivered', direction: { $ne: 'return_pickup' },
      $or: [{ endTime: { $gte: from, $lte: to } }, { endTime: null, updatedAt: { $gte: from, $lte: to } }],
    }),
    ParcelDelivery.countDocuments({ partnerId, status: 'delivered', history: { $elemMatch: { status: 'delivered', at: { $gte: from, $lte: to } } } }),
  ]);
  return trips + parcels;
}

async function riderSteps(referral, at) {
  const terms = referral.terms;
  const partner = await DeliveryPartner.findOne({ userId: referral.refereeUserId }).select('_id status approvedAt vehicleType').lean();
  const deadline = new Date(new Date(referral.createdAt).getTime() + terms.expiryDays * DAY);
  const progress = { deadline, riderStatus: partner?.status || 'not_started' };
  if (!partner?.approvedAt || ![VENDOR_STATUS.APPROVED, VENDOR_STATUS.SUSPENDED].includes(partner.status)) {
    return { reached: [], progress, done: at > deadline, partnerId: partner?._id };
  }
  const startedAt = referral.startedAt || partner.approvedAt;
  if (new Date(startedAt) > deadline && !referral.startedAt) return { reached: [], progress: { ...progress, note: 'Approved after the time allowed' }, done: true, partnerId: partner._id };
  const scheme = referral.schemeKey
    ? terms.schemes.find((s) => s.key === referral.schemeKey)
    : terms.schemes.find((s) => s.vehicleTypes.includes(partner.vehicleType));
  if (!scheme) return { reached: [], progress: { ...progress, note: `No reward for ${(partner.vehicleType ? riderVehicleLabel(partner.vehicleType) : 'this vehicle')}` }, done: true, partnerId: partner._id, startedAt };
  const reached = []; const steps = []; let done = true;
  const longest = Math.max(...scheme.milestones.map((m) => m.days));
  const total = await riderDeliveriesBetween(partner._id, new Date(startedAt), new Date(Math.min(at.getTime(), new Date(startedAt).getTime() + longest * DAY)));
  for (const m of scheme.milestones) {
    const endsAt = new Date(new Date(startedAt).getTime() + m.days * DAY);
    const count = await riderDeliveriesBetween(partner._id, new Date(startedAt), new Date(Math.min(at.getTime(), endsAt.getTime())));
    const ok = count >= m.deliveries;
    if (ok && m.rewardPaise > 0) reached.push({ step: m.key, rewardPaise: m.rewardPaise, deliveries: m.deliveries, days: m.days, reachedAt: at < endsAt ? at : endsAt });
    const expired = !ok && at > endsAt;
    if (!ok && !expired) done = false;
    steps.push({ key: m.key, deliveries: m.deliveries, days: m.days, rewardPaise: m.rewardPaise, endsAt, count, state: ok ? 'reached' : expired ? 'expired' : 'open' });
  }
  return { reached, progress: { ...progress, deliveries: total, steps, schemeName: scheme.name }, done, partnerId: partner._id, startedAt, schemeKey: scheme.key };
}

/**
 * Brings one referral up to date: fraud checks, steps reached, rewards created/credited, status. Safe to repeat.
 * Returns the referral's status.
 */
export async function evaluateReferral(referralId) {
  const referral = await Referral.findById(referralId).lean();
  if (!referral || referral.status !== 'active') return referral?.status || null;
  const p = await getProgramme(referral.programme);
  const at = now();

  if (!referral.fraud?.overriddenAt) {
    const flags = await identityFlags(referral);
    if (flags.length) {
      await Referral.updateOne({ _id: referral._id, status: 'active' }, {
        $set: { status: 'blocked', 'fraud.flags': flags, lastEvaluatedAt: at },
        $push: { history: historyEntry('blocked', { note: flags.map((f) => f.detail).join('; ') }) },
      });
      return 'blocked';
    }
  }

  const result = referral.programme === 'customer' ? await customerSteps(referral, at)
    : referral.programme === 'seller' ? await sellerSteps(referral, at) : await riderSteps(referral, at);

  const set = { progress: result.progress, lastEvaluatedAt: at };
  if (result.sellerId && !referral.refereeSellerId) set.refereeSellerId = result.sellerId;
  if (result.partnerId && !referral.refereePartnerId) set.refereePartnerId = result.partnerId;
  if (result.startedAt && !referral.startedAt) set.startedAt = result.startedAt;
  if (result.schemeKey && !referral.schemeKey) set.schemeKey = result.schemeKey;

  // Off: nothing more is earned (steps reached while off are not rewarded later).
  if (p.status !== 'off') {
    for (const s of result.reached) {
      if (!(s.rewardPaise > 0)) continue;
      await ensureReward({ referral, step: s.step, amountPaise: s.rewardPaise, label: stepLabel(referral.programme, s), reachedAt: s.reachedAt, programme: p });
    }
  }
  const update = { $set: set };
  if (result.done) {
    set.status = 'completed';
    update.$push = { history: historyEntry('completed') };
  }
  await Referral.updateOne({ _id: referral._id, status: 'active' }, update);
  return result.done ? 'completed' : 'active';
}

/** Rewards credited this month to a referrer in a programme (count and paise). */
async function monthUsage(programme, referrerUserId, at) {
  const [row] = await ReferralReward.aggregate([
    { $match: { programme, referrerUserId: new mongoose.Types.ObjectId(String(referrerUserId)), status: 'credited', creditedAt: { $gte: istMonthStart(at) } } },
    { $group: { _id: null, count: { $sum: 1 }, paise: { $sum: '$amountPaise' } } },
  ]);
  return { count: row?.count || 0, paise: row?.paise || 0 };
}

/** Why a reward must wait now, or null to credit it. */
async function waitReason({ programme, referrerUserId, amountPaise, p, ignoreLimits = false }) {
  if (p.status === 'paused') return { status: 'held_paused', reason: 'Programme paused' };
  const standing = await referrerStanding(programme, referrerUserId);
  if (!standing.ok) return { status: 'pending_approval', reason: `Referrer: ${standing.reason}` };
  if (p.requireAdminApproval) return { status: 'pending_approval', reason: 'Every reward is checked by an admin' };
  if (!ignoreLimits && (p.monthlyRewardLimit > 0 || p.monthlyAmountLimitPaise > 0)) {
    const used = await monthUsage(programme, referrerUserId, now());
    if (p.monthlyRewardLimit > 0 && used.count + 1 > p.monthlyRewardLimit) return { status: 'held_limit', reason: `Monthly limit of ${p.monthlyRewardLimit} rewards reached` };
    if (p.monthlyAmountLimitPaise > 0 && used.paise + amountPaise > p.monthlyAmountLimitPaise) return { status: 'held_limit', reason: `Monthly limit of ${inr(p.monthlyAmountLimitPaise)} reached` };
  }
  return null;
}

const rewardDescription = (reward) => `Referral reward: ${reward.label}`;

/** Puts the money in the referrer's wallet (inside the caller's transaction). */
async function creditMoney(reward, session) {
  const amount = reward.amountPaise / 100;
  const meta = { referralRewardId: String(reward._id), referralId: String(reward.referralId), programme: reward.programme };
  let credit;
  if (reward.programme === 'customer') {
    const r = await creditWallet({
      userId: reward.referrerUserId, amount, type: WALLET_TRANSACTION_TYPE.REFERRAL_REWARD, referenceType: WALLET_REFERENCE_TYPE.REFERRAL,
      referenceId: String(reward._id), description: rewardDescription(reward), idempotencyKey: `REFERRAL_REWARD:${reward._id}`, session, metadata: meta,
    });
    credit = { kind: 'wallet', ledgerKey: `REFERRAL_REWARD:${reward._id}`, transactionId: r.transaction?._id };
  } else if (reward.programme === 'rider') {
    const partner = await DeliveryPartner.findOne({ userId: reward.referrerUserId }).select('_id').session(session).lean();
    if (!partner) throw httpError(409, 'The referrer no longer has a rider profile');
    await postRiderWallet({ partnerId: partner._id, key: `REFERRAL:${reward._id}`, type: 'referral_reward', direction: 'credit', paise: reward.amountPaise, description: rewardDescription(reward), metadata: meta, session });
    credit = { kind: 'rider', ledgerKey: `RIDER_WALLET:REFERRAL:${reward._id}`, partnerId: partner._id };
  } else {
    const seller = await Seller.findOne({ userId: reward.referrerUserId }).select('_id').session(session).lean();
    if (!seller) throw httpError(409, 'The referrer no longer has a seller profile');
    await postLedgerEntry({
      idempotencyKey: `REFERRAL_REWARD:${reward._id}:SELLER`, sellerId: seller._id, account: 'seller_payable', type: 'referral_reward',
      direction: 'credit', bucket: 'eligible', amount, description: rewardDescription(reward), metadata: meta,
    }, { session });
    credit = { kind: 'seller', ledgerKey: `REFERRAL_REWARD:${reward._id}:SELLER`, sellerId: seller._id };
  }
  await postLedgerEntry({
    idempotencyKey: `REFERRAL_EXPENSE:${reward._id}`, account: 'referral_expense', type: 'referral_reward', direction: 'debit', bucket: 'held',
    amount, description: `${PROGRAMME_LABEL[reward.programme]} referral reward: ${reward.label}`, metadata: { ...meta, referrerUserId: String(reward.referrerUserId) },
  }, { session });
  return credit;
}

/** Moves a reward from a waiting state (or a new one) to credited, with the money, exactly once. */
async function creditReward(rewardId, { fromStatuses, actorType = 'system', actorId, note }) {
  return financialTransaction(async (session) => {
    const reward = await ReferralReward.findOneAndUpdate(
      { _id: rewardId, status: { $in: fromStatuses } },
      { $set: { status: 'credited', creditedAt: now(), ...(actorId ? { decidedBy: actorId } : {}) }, $unset: { waitReason: 1 },
        $push: { history: historyEntry('credited', { actorType, actorId, note }) } },
      { returnDocument: 'after', session },
    );
    if (!reward) return null;
    const credit = await creditMoney(reward, session);
    await ReferralReward.updateOne({ _id: reward._id }, { $set: { credit } }, { session });
    return reward;
  });
}

async function ensureReward({ referral, step, amountPaise, label, reachedAt, programme: p }) {
  const key = `REFERRAL:${referral._id}:${step}`;
  const existing = await ReferralReward.findOne({ key }).lean();
  if (existing) return existing;
  const wait = await waitReason({ programme: referral.programme, referrerUserId: referral.referrerUserId, amountPaise, p });
  let reward;
  try {
    reward = await ReferralReward.create({
      key, referralId: referral._id, programme: referral.programme, referrerUserId: referral.referrerUserId, step, label, amountPaise,
      reachedAt, status: wait ? wait.status : 'pending_approval', waitReason: wait ? wait.reason : 'Crediting',
      history: [historyEntry('reached', { note: label })],
    });
  } catch (error) {
    if (error?.code === 11000) return ReferralReward.findOne({ key }).lean();
    throw error;
  }
  if (!wait) {
    // 'Crediting' only for the moment between create and credit; a crash in between leaves it for an admin to approve.
    const credited = await creditReward(reward._id, { fromStatuses: ['pending_approval'], note: 'Step reached' });
    if (credited) notifyReferrer(referral.programme, referral.referrerUserId, {
      title: `You earned ${inr(amountPaise)}`, message: `Referral reward: ${label}. It is in your ${referral.programme === 'customer' ? 'Bulkimart wallet' : 'earnings'}.`,
      referralId: referral._id,
    });
  }
  return reward;
}

/** On resume: rewards held by a pause are credited, or moved to the wait they now need. */
export async function releasePausedRewards(programme, { limit = 500 } = {}) {
  const p = await getProgramme(programme);
  if (p.status !== 'on') return 0;
  const held = await ReferralReward.find({ programme, status: 'held_paused' }).sort({ reachedAt: 1 }).limit(limit).lean();
  let released = 0;
  for (const r of held) {
    const wait = await waitReason({ programme, referrerUserId: r.referrerUserId, amountPaise: r.amountPaise, p });
    if (wait) {
      await ReferralReward.updateOne({ _id: r._id, status: 'held_paused' }, { $set: { status: wait.status, waitReason: wait.reason }, $push: { history: historyEntry('waiting', { note: wait.reason }) } });
    } else if (await creditReward(r._id, { fromStatuses: ['held_paused'], note: 'Programme resumed' })) {
      released += 1;
      notifyReferrer(programme, r.referrerUserId, { title: `You earned ${inr(r.amountPaise)}`, message: `Referral reward: ${r.label}.`, referralId: r.referralId });
    }
  }
  return released;
}

// ---------------------------------------------------------------------------------------------- events + sweeper
/** Called right after an admin approves a seller or rider, so the step shows without waiting for the sweeper. */
export async function onRefereeApproved(programme, userId) {
  const referral = await Referral.findOne({ programme, refereeUserId: userId, status: 'active' }).select('_id').lean();
  if (referral) await evaluateReferral(referral._id);
}

let lastSweep = 0;
const SWEEP_EVERY_MS = 5 * 60 * 1000;
/** Every few minutes (order sweeper): brings active referrals up to date and releases paused rewards. */
export async function sweepReferralsOnce({ force = false, batch = 300 } = {}) {
  if (!force && Date.now() - lastSweep < SWEEP_EVERY_MS) return { skipped: true };
  lastSweep = Date.now();
  const active = await Referral.find({ status: 'active' }).sort({ lastEvaluatedAt: 1 }).limit(batch).select('_id').lean();
  let evaluated = 0;
  for (const r of active) {
    try { await evaluateReferral(r._id); evaluated += 1; } catch (e) { console.error('[REFERRAL] evaluation failed:', String(r._id), e.message); }
  }
  for (const programme of REFERRAL_PROGRAMMES) await releasePausedRewards(programme).catch((e) => console.error('[REFERRAL] release failed:', e.message));
  return { evaluated };
}

// ---------------------------------------------------------------------------------------------- notifications
const REFER_ROUTE = { customer: '/refer', seller: '/seller/refer', rider: '/delivery/refer' };
function notifyReferrer(programme, userId, { title, message, referralId }) {
  (async () => {
    const svc = await import('./notification.service.js');
    const opts = { event: 'SYSTEM', title, message, route: REFER_ROUTE[programme], metadata: { referralId: String(referralId || '') } };
    if (programme === 'customer') return svc.notifyUser(String(userId), opts);
    if (programme === 'seller') {
      const seller = await Seller.findOne({ userId }).select('_id').lean();
      return seller && svc.notifySeller(String(seller._id), opts);
    }
    const partner = await DeliveryPartner.findOne({ userId }).select('_id').lean();
    return partner && svc.notifyRider(String(partner._id), opts);
  })().catch((e) => console.error('[REFERRAL] notification failed:', e.message));
}

// ---------------------------------------------------------------------------------------------- referrer's views
const SHARE_PATH = { customer: '/', seller: '/seller', rider: '/delivery' };
const APP_ID = { customer: 'com.Bulkimart.user', seller: 'com.Bulkimart.seller', rider: 'com.Bulkimart.delivery' };
const siteBase = () => (process.env.APP_BASE_URL || process.env.FRONTEND_URL || 'https://bulkimart.in').replace(/\/+$/, '');

function shareFor(programme, code) {
  const web = `${siteBase()}${SHARE_PATH[programme]}?ref=${code}`;
  const app = `https://play.google.com/store/apps/details?id=${APP_ID[programme]}&referrer=${encodeURIComponent(`ref=${code}`)}`;
  const what = programme === 'customer' ? 'shop on Bulkimart' : programme === 'seller' ? 'sell on Bulkimart' : 'deliver with Bulkimart and earn';
  return {
    code, webLink: web, appLink: app,
    // Only the Play Store link: it fills the code in on install. The website link stays available as webLink.
    message: `Join me to ${what}! Use my referral code ${code} when you sign up.\nApp: ${app}`,
  };
}

/** A referral as the referrer sees it: who (first name, masked phone), status and each step. */
async function referralView(r, rewardsByReferral, users) {
  const u = users.get(String(r.refereeUserId));
  const rewards = rewardsByReferral.get(String(r._id)) || [];
  const byStep = new Map(rewards.map((x) => [x.step, x]));
  let steps;
  if (r.programme === 'rider') {
    const scheme = r.schemeKey ? r.terms.schemes.find((s) => s.key === r.schemeKey) : null;
    const progressSteps = new Map((r.progress?.steps || []).map((s) => [s.key, s]));
    const list = scheme ? scheme.milestones : [];
    steps = list.map((m) => {
      const reward = byStep.get(m.key); const prog = progressSteps.get(m.key);
      return { key: m.key, label: `${m.deliveries} deliveries in ${m.days} days`, rewardPaise: m.rewardPaise, deliveries: m.deliveries, days: m.days, endsAt: prog?.endsAt,
        state: reward ? (reward.status === 'credited' ? 'earned' : reward.status === 'reversed' ? 'reversed' : reward.status === 'rejected' ? 'rejected' : 'waiting') : prog?.state === 'expired' ? 'expired' : 'locked' };
    });
  } else {
    steps = r.terms.steps.map((s) => {
      const reward = byStep.get(s.step);
      return { key: s.step, label: stepLabel(r.programme, s), rewardPaise: s.rewardPaise,
        state: reward ? (reward.status === 'credited' ? 'earned' : reward.status === 'reversed' ? 'reversed' : reward.status === 'rejected' ? 'rejected' : 'waiting') : r.status === 'completed' ? 'expired' : 'locked' };
    });
  }
  return {
    _id: r._id, name: firstName(u?.name), phone: maskPhone(u?.phone), joinedAt: r.createdAt,
    status: r.status === 'blocked' ? 'under_review' : r.status,
    onboarded: r.programme === 'rider' ? Boolean(r.startedAt) : r.programme === 'seller' ? r.progress?.sellerStatus === VENDOR_STATUS.APPROVED : true,
    startedOrders: r.programme === 'rider' ? (r.progress?.deliveries || 0) > 0 : undefined,
    deliveries: r.programme === 'rider' ? (r.progress?.deliveries || 0) : undefined,
    startedAt: r.startedAt, schemeName: r.progress?.schemeName, note: r.progress?.note,
    firstOrder: r.programme === 'customer' ? r.progress?.firstOrder : undefined,
    steps,
    earnedPaise: rewards.filter((x) => x.status === 'credited').reduce((n, x) => n + x.amountPaise, 0),
    waitingPaise: rewards.filter((x) => REFERRAL_REWARD_WAITING.includes(x.status)).reduce((n, x) => n + x.amountPaise, 0),
    upToPaise: steps.reduce((n, s) => n + (s.rewardPaise || 0), 0),
  };
}

async function views(referrals) {
  const ids = referrals.map((r) => r._id);
  const [rewards, users] = await Promise.all([
    ReferralReward.find({ referralId: { $in: ids } }).select('referralId step status amountPaise').lean(),
    User.find({ _id: { $in: referrals.map((r) => r.refereeUserId) } }).select('name phone').lean(),
  ]);
  const byReferral = new Map();
  for (const x of rewards) { const k = String(x.referralId); if (!byReferral.has(k)) byReferral.set(k, []); byReferral.get(k).push(x); }
  const userMap = new Map(users.map((u) => [String(u._id), u]));
  return Promise.all(referrals.map((r) => referralView(r, byReferral, userMap)));
}

/** Refer & Earn screen: my code, what I can earn now, the people I brought in, and totals. */
export async function myReferrals({ programme, userId, page = 1, limit = 30 }) {
  assertProgramme(programme);
  page = Math.max(1, Number(page) || 1); limit = Math.min(100, Math.max(1, Number(limit) || 30));
  const [p, standing] = await Promise.all([getProgramme(programme), referrerStanding(programme, userId)]);
  const running = p.status === 'on';
  const code = standing.ok ? await ensureReferralCode(userId) : null;
  const filter = { programme, referrerUserId: userId };
  const [rows, total, sums] = await Promise.all([
    Referral.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Referral.countDocuments(filter),
    ReferralReward.aggregate([
      { $match: { programme, referrerUserId: new mongoose.Types.ObjectId(String(userId)) } },
      { $group: { _id: '$status', paise: { $sum: '$amountPaise' }, count: { $sum: 1 } } },
    ]),
  ]);
  const sum = (statuses) => sums.filter((s) => statuses.includes(s._id)).reduce((n, s) => n + s.paise, 0);
  const offer = offerFrom(p);
  return {
    programme, status: p.status, running, canRefer: Boolean(standing.ok && running),
    reason: !standing.ok ? standing.reason : !running ? (p.status === 'paused' ? 'Referrals are paused for now' : 'Referrals are not open right now') : null,
    offer, termsNote: p.termsNote,
    share: code ? shareFor(programme, code) : null,
    totals: { earnedPaise: sum(['credited']), waitingPaise: sum(REFERRAL_REWARD_WAITING), referrals: total },
    referrals: await views(rows), page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

export async function myReferral({ userId, referralId }) {
  if (!OBJECT_ID.test(String(referralId))) throw httpError(400, 'Invalid referral');
  const r = await Referral.findOne({ _id: referralId, referrerUserId: userId }).lean();
  if (!r) throw httpError(404, 'Referral not found');
  const [view] = await views([r]);
  return view;
}

/** For a new person: the referral they joined with, if any (shown on their registration screen). */
export async function myJoinedReferral({ programme, userId }) {
  assertProgramme(programme);
  const r = await Referral.findOne({ programme, refereeUserId: userId }).select('code status createdAt referrerUserId').lean();
  if (!r) return null;
  const referrer = await User.findById(r.referrerUserId).select('name').lean();
  return { code: r.code, referrerName: firstName(referrer?.name), joinedAt: r.createdAt };
}

// ---------------------------------------------------------------------------------------------- admin
const userSummary = (u) => (u ? { _id: u._id, name: u.name || '—', phone: u.phone } : null);

export async function listReferralsAdmin({ programme, status, q, page = 1, limit = 20 } = {}) {
  page = Math.max(1, Number(page) || 1); limit = Math.min(100, Math.max(1, Number(limit) || 20));
  const filter = {};
  if (programme && programme !== 'all') filter.programme = assertProgramme(programme);
  if (status && status !== 'all') filter.status = String(status);
  const text = String(q || '').trim().slice(0, 60);
  if (text) {
    const rx = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const users = await User.find({ $or: [{ name: rx }, { phone: rx }] }).select('_id').limit(300).lean();
    const ids = users.map((u) => u._id);
    filter.$or = [{ referrerUserId: { $in: ids } }, { refereeUserId: { $in: ids } }, { code: text.toUpperCase() }];
  }
  const [rows, total, rewardSums, statusCounts] = await Promise.all([
    Referral.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Referral.countDocuments(filter),
    ReferralReward.aggregate([
      { $match: programme && programme !== 'all' ? { programme } : {} },
      { $group: { _id: '$status', paise: { $sum: '$amountPaise' }, count: { $sum: 1 } } },
    ]),
    Referral.aggregate([{ $match: programme && programme !== 'all' ? { programme } : {} }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
  ]);
  const ids = rows.flatMap((r) => [r.referrerUserId, r.refereeUserId]);
  const [users, rewards] = await Promise.all([
    User.find({ _id: { $in: ids } }).select('name phone').lean(),
    ReferralReward.find({ referralId: { $in: rows.map((r) => r._id) } }).select('referralId status amountPaise').lean(),
  ]);
  const u = new Map(users.map((x) => [String(x._id), x]));
  const pick = (s) => rewardSums.filter((x) => s.includes(x._id));
  return {
    totals: {
      creditedPaise: pick(['credited']).reduce((n, x) => n + x.paise, 0),
      waitingPaise: pick(REFERRAL_REWARD_WAITING).reduce((n, x) => n + x.paise, 0),
      waitingCount: pick(REFERRAL_REWARD_WAITING).reduce((n, x) => n + x.count, 0),
      reversedPaise: pick(['reversed']).reduce((n, x) => n + x.paise, 0),
      byStatus: Object.fromEntries(statusCounts.map((s) => [s._id, s.count])),
    },
    rows: rows.map((r) => {
      const mine = rewards.filter((x) => String(x.referralId) === String(r._id));
      return {
        _id: r._id, programme: r.programme, status: r.status, code: r.code, createdAt: r.createdAt,
        referrer: userSummary(u.get(String(r.referrerUserId))), referee: userSummary(u.get(String(r.refereeUserId))),
        flags: (r.fraud?.flags || []).map((f) => f.detail), schemeName: r.progress?.schemeName, deliveries: r.progress?.deliveries,
        creditedPaise: mine.filter((x) => x.status === 'credited').reduce((n, x) => n + x.amountPaise, 0),
        waitingPaise: mine.filter((x) => REFERRAL_REWARD_WAITING.includes(x.status)).reduce((n, x) => n + x.amountPaise, 0),
      };
    }),
    page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

export async function referralForAdmin(referralId) {
  if (!OBJECT_ID.test(String(referralId))) throw httpError(400, 'Invalid referral');
  const r = await Referral.findById(referralId).lean();
  if (!r) throw httpError(404, 'Referral not found');
  const [users, rewards] = await Promise.all([
    User.find({ _id: { $in: [r.referrerUserId, r.refereeUserId] } }).select('name phone').lean(),
    ReferralReward.find({ referralId: r._id }).sort({ reachedAt: 1 }).lean(),
  ]);
  const u = new Map(users.map((x) => [String(x._id), x]));
  const [view] = await views([r]);
  return {
    ...r, referrer: userSummary(u.get(String(r.referrerUserId))), referee: userSummary(u.get(String(r.refereeUserId))),
    view, rewards, history: (r.history || []).slice().reverse(),
  };
}

export async function listRewardsAdmin({ status = 'waiting', programme, page = 1, limit = 20 } = {}) {
  page = Math.max(1, Number(page) || 1); limit = Math.min(100, Math.max(1, Number(limit) || 20));
  const filter = {};
  if (status === 'waiting') filter.status = { $in: REFERRAL_REWARD_WAITING };
  else if (status && status !== 'all') filter.status = String(status);
  if (programme && programme !== 'all') filter.programme = assertProgramme(programme);
  const [rows, total] = await Promise.all([
    ReferralReward.find(filter).sort({ reachedAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    ReferralReward.countDocuments(filter),
  ]);
  const users = await User.find({ _id: { $in: rows.map((r) => r.referrerUserId) } }).select('name phone').lean();
  const u = new Map(users.map((x) => [String(x._id), x]));
  return { rows: rows.map((r) => ({ ...r, history: undefined, referrer: userSummary(u.get(String(r.referrerUserId))) })), page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
}

const needReason = (reason, min = 5) => {
  const text = String(reason || '').trim();
  if (text.length < min || text.length > 300) throw httpError(400, `Give a reason of ${min}–300 characters`);
  return text;
};

/** Admin releases a referral the fraud checks blocked. Identity checks are not repeated for it afterwards. */
export async function overrideReferralBlock({ referralId, adminId, reason }) {
  const note = needReason(reason);
  const r = await Referral.findOneAndUpdate(
    { _id: referralId, status: 'blocked' },
    { $set: { status: 'active', 'fraud.overriddenBy': adminId, 'fraud.overriddenAt': now(), 'fraud.overrideReason': note },
      $push: { history: historyEntry('released', { actorType: 'admin', actorId: adminId, note }) } },
    { returnDocument: 'after' },
  ).lean();
  if (!r) throw httpError(409, 'This referral is not blocked');
  await evaluateReferral(r._id);
  return referralForAdmin(r._id);
}

/** Admin ends a referral: no more steps are earned and waiting rewards are rejected (credited ones stay unless reversed). */
export async function cancelReferral({ referralId, adminId, reason }) {
  const note = needReason(reason);
  const r = await Referral.findOneAndUpdate(
    { _id: referralId, status: { $in: ['active', 'blocked', 'completed'] } },
    { $set: { status: 'cancelled' }, $push: { history: historyEntry('cancelled', { actorType: 'admin', actorId: adminId, note }) } },
    { returnDocument: 'after' },
  ).lean();
  if (!r) throw httpError(409, 'This referral is already cancelled');
  await ReferralReward.updateMany({ referralId: r._id, status: { $in: REFERRAL_REWARD_WAITING } },
    { $set: { status: 'rejected', decidedBy: adminId }, $unset: { waitReason: 1 }, $push: { history: historyEntry('rejected', { actorType: 'admin', actorId: adminId, note: `Referral cancelled: ${note}` }) } });
  return referralForAdmin(r._id);
}

/** Admin credits a waiting reward (also over the monthly limit). */
export async function approveReward({ rewardId, adminId, note }) {
  if (!OBJECT_ID.test(String(rewardId))) throw httpError(400, 'Invalid reward');
  const reward = await ReferralReward.findById(rewardId).lean();
  if (!reward) throw httpError(404, 'Reward not found');
  if (!REFERRAL_REWARD_WAITING.includes(reward.status)) throw httpError(409, 'Only a waiting reward can be approved');
  const credited = await creditReward(reward._id, { fromStatuses: REFERRAL_REWARD_WAITING, actorType: 'admin', actorId: adminId, note: String(note || '').trim().slice(0, 300) || 'Approved' });
  if (!credited) throw httpError(409, 'This reward was already decided');
  notifyReferrer(reward.programme, reward.referrerUserId, { title: `You earned ${inr(reward.amountPaise)}`, message: `Referral reward: ${reward.label}.`, referralId: reward.referralId });
  return ReferralReward.findById(reward._id).lean();
}

export async function rejectReward({ rewardId, adminId, reason }) {
  const note = needReason(reason);
  const reward = await ReferralReward.findOneAndUpdate(
    { _id: rewardId, status: { $in: REFERRAL_REWARD_WAITING } },
    { $set: { status: 'rejected', decidedBy: adminId }, $unset: { waitReason: 1 }, $push: { history: historyEntry('rejected', { actorType: 'admin', actorId: adminId, note }) } },
    { returnDocument: 'after' },
  ).lean();
  if (!reward) throw httpError(409, 'Only a waiting reward can be rejected');
  return reward;
}

/**
 * Admin takes back a credited reward. Rider / seller: debited from their earnings (may leave them owing, which later
 * earnings clear). Customer: taken from the wallet up to its balance; the rest is recorded as unrecovered.
 */
export async function reverseReward({ rewardId, adminId, reason }) {
  const note = needReason(reason);
  if (!OBJECT_ID.test(String(rewardId))) throw httpError(400, 'Invalid reward');
  const result = await financialTransaction(async (session) => {
    const reward = await ReferralReward.findOneAndUpdate(
      { _id: rewardId, status: 'credited' },
      { $set: { status: 'reversed' }, $push: { history: historyEntry('reversed', { actorType: 'admin', actorId: adminId, note }) } },
      { returnDocument: 'after', session },
    );
    if (!reward) throw httpError(409, 'Only a credited reward can be reversed');
    const meta = { referralRewardId: String(reward._id), referralId: String(reward.referralId), programme: reward.programme, reason: note };
    const description = `Referral reward reversed: ${reward.label}`;
    let recovered = reward.amountPaise;
    if (reward.programme === 'customer') {
      const user = await User.findById(reward.referrerUserId).select('wallet.balance').session(session).lean();
      const balancePaise = Math.max(0, Math.round((Number(user?.wallet?.balance) || 0) * 100));
      recovered = Math.min(balancePaise, reward.amountPaise);
      if (recovered > 0) {
        await debitWallet({
          userId: reward.referrerUserId, amount: recovered / 100, type: WALLET_TRANSACTION_TYPE.REFERRAL_REVERSAL, referenceType: WALLET_REFERENCE_TYPE.REFERRAL,
          referenceId: String(reward._id), description, idempotencyKey: `REFERRAL_REVERSAL:${reward._id}`, session, createdBy: adminId, createdByModel: 'Admin', metadata: meta,
        });
      }
    } else if (reward.programme === 'rider') {
      const partnerId = reward.credit?.partnerId || (await DeliveryPartner.findOne({ userId: reward.referrerUserId }).select('_id').session(session).lean())?._id;
      if (!partnerId) throw httpError(409, 'The referrer no longer has a rider profile');
      await postRiderWallet({ partnerId, key: `REFERRAL_REVERSAL:${reward._id}`, type: 'referral_reward_reversal', direction: 'debit', paise: reward.amountPaise, description, metadata: meta, session });
    } else {
      const sellerId = reward.credit?.sellerId || (await Seller.findOne({ userId: reward.referrerUserId }).select('_id').session(session).lean())?._id;
      if (!sellerId) throw httpError(409, 'The referrer no longer has a seller profile');
      await postLedgerEntry({
        idempotencyKey: `REFERRAL_REVERSAL:${reward._id}:SELLER`, sellerId, account: 'seller_payable', type: 'referral_reward_reversal',
        direction: 'debit', bucket: 'eligible', amount: reward.amountPaise / 100, description, metadata: meta, postedBy: adminId, postedByRole: 'admin',
      }, { session });
    }
    if (recovered > 0) {
      await postLedgerEntry({
        idempotencyKey: `REFERRAL_EXPENSE_REVERSAL:${reward._id}`, account: 'referral_expense', type: 'referral_reward_reversal', direction: 'credit', bucket: 'held',
        amount: recovered / 100, description: `${PROGRAMME_LABEL[reward.programme]} referral reward reversed: ${reward.label}`, metadata: { ...meta, referrerUserId: String(reward.referrerUserId) },
        postedBy: adminId, postedByRole: 'admin',
      }, { session });
    }
    await ReferralReward.updateOne({ _id: reward._id }, { $set: { reversal: { at: now(), by: adminId, reason: note, recoveredPaise: recovered, unrecoveredPaise: reward.amountPaise - recovered }, decidedBy: adminId } }, { session });
    return reward;
  });
  notifyReferrer(result.programme, result.referrerUserId, { title: 'Referral reward reversed', message: `${inr(result.amountPaise)} for "${result.label}" was taken back: ${note}`, referralId: result.referralId });
  return ReferralReward.findById(result._id).lean();
}
