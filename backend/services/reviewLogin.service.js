import crypto from 'crypto';
import { promisify } from 'util';
import mongoose from 'mongoose';
import ReviewLogin from '../models/ReviewLogin.js';
import User from '../models/User.js';
import Seller from '../models/Seller.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import * as sms from './sms.service.js';
import { httpError } from '../utils/response.js';
import { normalizePhone, phoneLookup } from '../utils/phone.js';

/**
 * Fixed-code sign-in for app store reviewers (they cannot receive our SMS).
 * It applies to one listed number in one app. Every other number, and the same number in another
 * app, keeps the normal SMS code. If the list cannot be read, the normal SMS code is used.
 */
const scrypt = promisify(crypto.scrypt);
const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_WRONG_CODES_PER_DAY = 20;
const hashCode = async (code, salt) => (await scrypt(String(code), salt, 32)).toString('hex');

const findActive = async (phone, app) => {
  if (!phone || mongoose.connection.readyState !== 1) return null;
  try {
    return await ReviewLogin.findOne({ phone, app, isActive: true }).select('+codeHash +codeSalt').lean();
  } catch (error) {
    console.error('[review-login] lookup failed:', error.message);
    return null;
  }
};

/** sendOTP for the login screens: a review number gets no SMS, everyone else is unchanged. */
export const sendLoginOtp = async (phone, options = {}) => {
  if (!(await findActive(phone, options.app))) return sms.sendOTP(phone, options);
  const config = sms.otpConfig();
  return {
    success: true, otpLength: config.length,
    expiresIn: Math.round(config.ttlMs / 1000), resendAfter: Math.round(config.resendCooldownMs / 1000),
  };
};

/** verifyOTP for the login screens. The fixed code can be used again; wrong tries are capped per day. */
export const verifyLoginOtp = async (phone, code, app) => {
  const entry = await findActive(phone, app);
  if (!entry) return sms.verifyOTP(phone, code);

  // Count the try before checking it, so parallel guesses cannot pass the cap.
  const now = new Date();
  const windowStart = new Date(now.getTime() - DAY_MS);
  const counted = await ReviewLogin.updateOne(
    { _id: entry._id, failedSince: { $gt: windowStart }, failedCount: { $lt: MAX_WRONG_CODES_PER_DAY } },
    { $inc: { failedCount: 1 } },
  );
  if (!counted.modifiedCount) {
    const restarted = await ReviewLogin.updateOne(
      { _id: entry._id, $or: [{ failedSince: null }, { failedSince: { $lte: windowStart } }] },
      { $set: { failedCount: 1, failedSince: now } },
    );
    if (!restarted.modifiedCount) return { valid: false, code: 'OTP_ATTEMPTS_EXCEEDED', message: 'Too many incorrect attempts. Please try again later.' };
  }

  const given = Buffer.from(await hashCode(String(code ?? '').trim(), entry.codeSalt), 'hex');
  if (!crypto.timingSafeEqual(given, Buffer.from(entry.codeHash, 'hex'))) return { valid: false, code: 'OTP_INVALID', message: 'Invalid OTP.' };
  await ReviewLogin.updateOne({ _id: entry._id }, { $set: { failedCount: 0, failedSince: null, lastUsedAt: now } });
  return { valid: true };
};

/* ------------------------------------------------------------------ setup (scripts/setReviewLogins.mjs) -------- */

const checkCode = (value) => {
  const code = String(value ?? '').trim();
  const { length } = sms.otpConfig();
  if (!new RegExp(`^\\d{${length}}$`).test(code)) throw httpError(400, `The fixed code must be exactly ${length} digits, like a normal OTP`);
  const steps = [...code].slice(1).map((digit, i) => Number(digit) - Number(code[i]));
  if (steps.every((step) => step === steps[0] && Math.abs(step) <= 1)) throw httpError(400, 'This code is too easy to guess. Do not use codes like 111111 or 123456');
  return code;
};

/** The account the reviewer will land in must be ready; only a customer can be created here. */
const ensureAccount = async ({ phone, app, name }) => {
  const user = await User.findOne({ phone: phoneLookup(phone) });
  if (user && !user.isActive) throw httpError(400, 'The account with this number is deactivated');
  if (app === 'user') {
    if (!user) {
      const customerName = String(name ?? '').trim();
      if (customerName.length < 2) throw httpError(400, 'No customer has this number yet. Enter a name to create the customer account');
      return User.create({ phone, name: customerName.slice(0, 80), roles: ['buyer'], customerRegistered: true, wallet: { balance: 0, transactions: [] } });
    }
    if (!user.roles?.includes('buyer') || user.customerRegistered === false) throw httpError(400, 'This number is not registered as a customer yet. Sign up in the customer app first');
    return user;
  }
  const Profile = app === 'seller' ? Seller : DeliveryPartner;
  const profile = user && await Profile.findOne({ userId: user._id }).select('status').lean();
  if (profile?.status !== 'approved') throw httpError(400, `This number has no approved ${app} account`);
  return user;
};

/** Add a number, or give an existing one a new code (which also clears a pause after wrong tries). */
export const saveReviewLogin = async ({ phone: rawPhone, app, code: rawCode, name }) => {
  const phone = normalizePhone(rawPhone);
  if (!/^[6-9]/.test(phone)) throw httpError(400, 'Enter a valid 10-digit mobile number');
  if (!['user', 'seller', 'delivery'].includes(app)) throw httpError(400, 'The app must be user, seller or delivery');
  const code = checkCode(rawCode);
  const user = await ensureAccount({ phone, app, name });
  const codeSalt = crypto.randomBytes(16).toString('hex');
  await ReviewLogin.updateOne(
    { phone, app },
    { $set: { userId: user._id, codeHash: await hashCode(code, codeSalt), codeSalt, isActive: true, failedCount: 0, failedSince: null } },
    { upsert: true, setDefaultsOnInsert: true, runValidators: true },
  );
  return { phone, app, name: user.name };
};
