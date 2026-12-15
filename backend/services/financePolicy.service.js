import crypto from 'node:crypto';
import mongoose from 'mongoose';
import FinancePolicy, { FINANCE_POLICY_FIELDS } from '../models/FinancePolicy.js';
import { DELIVERY_MIN_PAYOUT_AMOUNT } from '../constants/enums.js';
import { moneyPaise } from '../utils/financeMoney.js';
import { httpError } from '../utils/response.js';

// The beneficiary-verification process the payout settlement checks against.
// It is written from the admin policy screen instead of by hand in the database.
export const BANK_VERIFICATION_PROCESS_ID = 'BULKIMART-BANK-VERIFICATION';

const defaults = () => ({
  tcsRatePercent: 0, tdsRatePercent: 0, sellerMinPayout: 0, riderMinPayout: DELIVERY_MIN_PAYOUT_AMOUNT, riderParcelDebtLimit: 500,
  payoutSchedule: 'on_request', payoutWeekday: 1, requireIndependentPayoutReviewer: true, bankVerificationMethod: '',
  joiningFeeEnabled: false, joiningFee: 0, joiningFeePayNow: null, joiningFeeDeductionPercent: 20,
  sellerJoiningFeeEnabled: false, sellerJoiningFee: 0, sellerJoiningFeePayNow: null, sellerJoiningFeeDeductionPercent: 20,
});

// Joining fee settings belong to their own admin card: a save that does not send them keeps what is saved.
export const JOINING_FEE_FIELDS = ['joiningFeeEnabled', 'joiningFee', 'joiningFeePayNow', 'joiningFeeDeductionPercent'];
const validateJoiningFee = (input) => {
  if (!JOINING_FEE_FIELDS.some((key) => input[key] !== undefined)) return {};
  if (typeof input.joiningFeeEnabled !== 'boolean') throw httpError(400, 'Choose whether new riders pay a joining fee');
  const fee = amount(input.joiningFee ?? 0, 'Joining fee');
  if (fee > 100000) throw httpError(400, 'Joining fee must be ₹1,00,000 or less');
  const blank = input.joiningFeePayNow === undefined || input.joiningFeePayNow === null || input.joiningFeePayNow === '';
  const payNow = blank ? null : amount(input.joiningFeePayNow, 'Pay-now price');
  if (payNow !== null && payNow > fee) throw httpError(400, 'The pay-now price cannot be more than the joining fee');
  const percent = Number(input.joiningFeeDeductionPercent);
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) throw httpError(400, 'Deduction from each trip must be a whole number from 1 to 100 percent');
  if (input.joiningFeeEnabled && !(fee >= 1)) throw httpError(400, 'Enter a joining fee of at least ₹1, or switch the fee off');
  if (input.joiningFeeEnabled && payNow !== null && payNow < 1) throw httpError(400, 'The pay-now price must be at least ₹1');
  return { joiningFeeEnabled: input.joiningFeeEnabled, joiningFee: fee, joiningFeePayNow: payNow, joiningFeeDeductionPercent: percent };
};

// Seller joining fee: its own admin card and fields, the same rules as the rider fee. A save that does not send them keeps them.
export const SELLER_JOINING_FEE_FIELDS = ['sellerJoiningFeeEnabled', 'sellerJoiningFee', 'sellerJoiningFeePayNow', 'sellerJoiningFeeDeductionPercent'];
const validateSellerJoiningFee = (input) => {
  if (typeof input.sellerJoiningFeeEnabled !== 'boolean') throw httpError(400, 'Choose whether new sellers pay a joining fee');
  const fee = amount(input.sellerJoiningFee ?? 0, 'Joining fee');
  if (fee > 100000) throw httpError(400, 'Joining fee must be ₹1,00,000 or less');
  const blank = input.sellerJoiningFeePayNow === undefined || input.sellerJoiningFeePayNow === null || input.sellerJoiningFeePayNow === '';
  const payNow = blank ? null : amount(input.sellerJoiningFeePayNow, 'Pay-now price');
  if (payNow !== null && payNow > fee) throw httpError(400, 'The pay-now price cannot be more than the joining fee');
  const percent = Number(input.sellerJoiningFeeDeductionPercent);
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) throw httpError(400, 'Deduction from each order earning must be a whole number from 1 to 100 percent');
  if (input.sellerJoiningFeeEnabled && !(fee >= 1)) throw httpError(400, 'Enter a joining fee of at least ₹1, or switch the fee off');
  if (input.sellerJoiningFeeEnabled && payNow !== null && payNow < 1) throw httpError(400, 'The pay-now price must be at least ₹1');
  return { sellerJoiningFeeEnabled: input.sellerJoiningFeeEnabled, sellerJoiningFee: fee, sellerJoiningFeePayNow: payNow, sellerJoiningFeeDeductionPercent: percent };
};

/** A complete CA confirmation (QA #31): name, 6-digit ICAI membership number, reference and a date not in the future. */
export const withholdingConfirmed = (c) => Boolean(c && String(c.caName || '').trim().length >= 3 && /^[0-9]{6}$/.test(String(c.caMembershipNumber || ''))
  && String(c.reference || '').trim().length >= 3 && c.confirmedOn && !Number.isNaN(new Date(c.confirmedOn).getTime()));

/**
 * TCS/TDS are applied only with a CA confirmation (QA #31). Without one the saved rates are reported back
 * (savedTcsRatePercent / savedTdsRatePercent) but the rates every caller applies are 0, and withholdingStatus says why.
 */
const applyWithholdingGate = (policy) => {
  const saved = { savedTcsRatePercent: policy.tcsRatePercent, savedTdsRatePercent: policy.tdsRatePercent };
  if (!(policy.tcsRatePercent > 0 || policy.tdsRatePercent > 0)) return { ...policy, ...saved, withholdingStatus: 'off' };
  if (withholdingConfirmed(policy.withholdingConfirmation)) return { ...policy, ...saved, withholdingStatus: 'active' };
  return { ...policy, ...saved, tcsRatePercent: 0, tdsRatePercent: 0, withholdingStatus: 'awaiting_ca_confirmation' };
};

export const getFinancePolicy = async ({ session = null } = {}) => {
  const query = FinancePolicy.findById('current').lean();
  if (session) query.session(session);
  const saved = await query;
  const policy = { ...defaults(), revision: 0, configured: false };
  if (!saved) return applyWithholdingGate(policy);
  for (const key of FINANCE_POLICY_FIELDS) if (saved[key] !== undefined && saved[key] !== null) policy[key] = saved[key];
  return { ...applyWithholdingGate(policy), revision: saved.revision, configured: true, note: saved.note, updatedBy: saved.updatedBy, updatedAt: saved.updatedAt, history: saved.history || [] };
};

const rate = (value, name) => {
  const number = Number(value);
  if (value === '' || value == null || !Number.isFinite(number) || number < 0 || number > 5) throw httpError(400, `${name} must be between 0 and 5 percent`);
  moneyPaise(number, name);
  return number;
};
const amount = (value, name) => {
  const number = Number(value);
  if (value === '' || value == null || !Number.isFinite(number) || number < 0) throw httpError(400, `${name} must be zero or more`);
  moneyPaise(number, name);
  return number;
};

export const validateFinancePolicy = (input = {}) => {
  if (!['on_request', 'weekly'].includes(input.payoutSchedule)) throw httpError(400, 'Choose a payout schedule');
  const weekday = Number(input.payoutWeekday);
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw httpError(400, 'Choose a payout weekday');
  if (typeof input.requireIndependentPayoutReviewer !== 'boolean') throw httpError(400, 'Choose whether a second admin must confirm payouts');
  const method = String(input.bankVerificationMethod || '').trim();
  if (method && (method.length < 5 || method.length > 500)) throw httpError(400, 'Bank verification method must be 5–500 characters');
  const note = String(input.note || '').trim();
  if (note.length < 5 || note.length > 500) throw httpError(400, 'A change reason of 5–500 characters is required');
  const tcsRatePercent = rate(input.tcsRatePercent, 'TCS rate'), tdsRatePercent = rate(input.tdsRatePercent, 'TDS rate');
  let withholdingConfirmation;
  if (tcsRatePercent > 0 || tdsRatePercent > 0) {
    const c = input.withholdingConfirmation || {};
    const confirmation = { caName: String(c.caName || '').trim(), caMembershipNumber: String(c.caMembershipNumber || '').trim(),
      reference: String(c.reference || '').trim(), confirmedOn: c.confirmedOn ? new Date(c.confirmedOn) : null };
    if (!withholdingConfirmed(confirmation)) {
      throw httpError(400, "TCS/TDS can be switched on only after your Chartered Accountant confirms the rates: enter the CA's name, 6-digit ICAI membership number, the confirmation reference and its date");
    }
    if (confirmation.confirmedOn.getTime() > Date.now() + 24 * 60 * 60 * 1000) throw httpError(400, 'The CA confirmation date cannot be in the future');
    if (confirmation.caName.length > 100 || confirmation.reference.length > 200) throw httpError(400, 'CA name or reference is too long');
    withholdingConfirmation = confirmation;
  }
  return {
    values: {
      tcsRatePercent, tdsRatePercent, withholdingConfirmation,
      sellerMinPayout: amount(input.sellerMinPayout, 'Seller minimum payout'), riderMinPayout: amount(input.riderMinPayout, 'Rider minimum payout'),
      // A screen that does not send it keeps the saved limit (see saveFinancePolicy).
      riderParcelDebtLimit: input.riderParcelDebtLimit === undefined || input.riderParcelDebtLimit === null || input.riderParcelDebtLimit === '' ? undefined : amount(input.riderParcelDebtLimit, 'Rider COD parcel debt limit'),
      payoutSchedule: input.payoutSchedule, payoutWeekday: weekday,
      requireIndependentPayoutReviewer: input.requireIndependentPayoutReviewer, bankVerificationMethod: method,
      ...validateJoiningFee(input),
    },
    note,
  };
};

/**
 * Admin's "Rider joining fee" card: saves only the joining fee settings, as a new policy revision (history kept), so
 * the payout and tax settings never need to be re-entered for it.
 */
export const saveJoiningFeeSettings = async (input = {}, adminId) => {
  const values = validateJoiningFee({ ...input, joiningFeeEnabled: input.joiningFeeEnabled ?? null });
  const note = String(input.note || '').trim() || (values.joiningFeeEnabled ? `Rider joining fee ₹${values.joiningFee}` : 'Rider joining fee switched off');
  if (note.length > 500) throw httpError(400, 'Change reason must be 500 characters or fewer');
  const { financialTransaction } = await import('./financeSafety.service.js');
  return financialTransaction(async session => {
    const current = await FinancePolicy.findById('current').session(session);
    const revision = current?.revision || 0;
    if (Number(input.revision ?? revision) !== revision) throw httpError(409, 'Settings changed; reload before saving');
    const update = { $set: { ...values, revision: revision + 1, note, updatedBy: adminId } };
    if (current) update.$push = { history: { $each: [{ revision, changedAt: current.updatedAt, changedBy: current.updatedBy, note: current.note,
      values: Object.fromEntries(FINANCE_POLICY_FIELDS.map(key => [key, current[key]])) }], $slice: -50 } };
    const result = await FinancePolicy.updateOne({ _id: 'current', revision }, update, { upsert: !current, session });
    if (current && !result.matchedCount) throw httpError(409, 'Settings changed; reload before saving');
    return getFinancePolicy({ session });
  });
};

/** Admin's "Seller joining fee" card: saves only those settings, as a new policy revision (history kept). */
export const saveSellerJoiningFeeSettings = async (input = {}, adminId) => {
  const values = validateSellerJoiningFee({ ...input, sellerJoiningFeeEnabled: input.sellerJoiningFeeEnabled ?? null });
  const note = String(input.note || '').trim() || (values.sellerJoiningFeeEnabled ? `Seller joining fee ₹${values.sellerJoiningFee}` : 'Seller joining fee switched off');
  if (note.length > 500) throw httpError(400, 'Change reason must be 500 characters or fewer');
  const { financialTransaction } = await import('./financeSafety.service.js');
  return financialTransaction(async session => {
    const current = await FinancePolicy.findById('current').session(session);
    const revision = current?.revision || 0;
    if (Number(input.revision ?? revision) !== revision) throw httpError(409, 'Settings changed; reload before saving');
    const update = { $set: { ...values, revision: revision + 1, note, updatedBy: adminId } };
    if (current) update.$push = { history: { $each: [{ revision, changedAt: current.updatedAt, changedBy: current.updatedBy, note: current.note,
      values: Object.fromEntries(FINANCE_POLICY_FIELDS.map(key => [key, current[key]])) }], $slice: -50 } };
    const result = await FinancePolicy.updateOne({ _id: 'current', revision }, update, { upsert: !current, session });
    if (current && !result.matchedCount) throw httpError(409, 'Settings changed; reload before saving');
    return getFinancePolicy({ session });
  });
};

export const saveFinancePolicy = async (input, adminId) => {
  const { values, note } = validateFinancePolicy(input);
  const { financialTransaction } = await import('./financeSafety.service.js');
  return financialTransaction(async session => {
    const current = await FinancePolicy.findById('current').session(session);
    const revision = current?.revision || 0;
    if (Number(input.revision ?? 0) !== revision) throw httpError(409, 'Finance policy changed; reload before saving');
    const previous = current ? Object.fromEntries(FINANCE_POLICY_FIELDS.map(key => [key, current[key]])) : null;
    if (values.riderParcelDebtLimit === undefined) values.riderParcelDebtLimit = current?.riderParcelDebtLimit ?? defaults().riderParcelDebtLimit;
    for (const key of [...JOINING_FEE_FIELDS, ...SELLER_JOINING_FEE_FIELDS]) if (values[key] === undefined && current?.[key] !== undefined) values[key] = current[key];
    const { withholdingConfirmation, ...rest } = values;
    // Rates switched off: the old confirmation is cleared (kept in history), so switching on again needs a new one.
    const update = { $set: { ...rest, ...(withholdingConfirmation ? { withholdingConfirmation } : {}), revision: revision + 1, note, updatedBy: adminId },
      ...(withholdingConfirmation ? {} : { $unset: { withholdingConfirmation: '' } }) };
    if (previous) update.$push = { history: { $each: [{ revision, changedAt: current.updatedAt, changedBy: current.updatedBy, note: current.note, values: previous }], $slice: -50 } };
    const result = await FinancePolicy.updateOne({ _id: 'current', revision }, update, { upsert: !current, session });
    if (current && !result.matchedCount) throw httpError(409, 'Finance policy changed; reload before saving');
    if (values.bankVerificationMethod && values.bankVerificationMethod !== previous?.bankVerificationMethod) {
      // A changed method is a new process version, so earlier reviews must be renewed.
      const version = crypto.createHash('sha256').update(values.bankVerificationMethod).digest('hex').slice(0, 16);
      await mongoose.connection.collection('finance_approved_processes').updateOne({ _id: BANK_VERIFICATION_PROCESS_ID }, { $set: {
        kind: 'bank_beneficiary_verification', status: 'approved', approvedBy: new mongoose.Types.ObjectId(String(adminId)),
        approvalEvidenceReference: `finance-policy-r${revision + 1}`, version, description: values.bankVerificationMethod, effectiveAt: new Date(),
      } }, { upsert: true, session });
    }
    return getFinancePolicy({ session });
  });
};
