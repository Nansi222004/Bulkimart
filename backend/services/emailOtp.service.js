import crypto from 'crypto';
import { isMockIntegrationEnabled } from '../config/runtime.js';
import { httpError } from '../utils/response.js';
import { layout, sendTransactionalEmail } from './email.service.js';

const emailOtpStore = new Map();
const HOUR_MS = 60 * 60 * 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const intEnv = (name, fallback, min, max) => {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
};

export const emailOtpConfig = () => ({
  length: intEnv('EMAIL_OTP_LENGTH', 6, 4, 8),
  ttlMs: intEnv('EMAIL_OTP_TTL_MINUTES', 10, 1, 30) * 60 * 1000,
  resendCooldownMs: intEnv('EMAIL_OTP_RESEND_COOLDOWN_SECONDS', 30, 0, 600) * 1000,
  maxSendsPerHour: intEnv('EMAIL_OTP_MAX_SENDS_PER_HOUR', 10, 1, 100),
  maxVerifyAttempts: intEnv('EMAIL_OTP_MAX_VERIFY_ATTEMPTS', 5, 1, 20),
});

export const normalizeEmail = (raw) => {
  const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return EMAIL_PATTERN.test(email) ? email : '';
};

export const maskEmail = (email) => {
  const clean = normalizeEmail(email);
  if (!clean) return '';
  const [local, domain] = clean.split('@');
  const head = local.slice(0, Math.min(2, local.length));
  return `${head}${'*'.repeat(Math.max(2, local.length - head.length))}@${domain}`;
};

const digest = (purpose, email, otp) =>
  crypto.createHash('sha256').update(`${purpose}:${email}:${otp}`).digest();

const storeKey = (purpose, email) => `${purpose}:${email}`;

let emailTransport = async ({ to, subject, html, text }) =>
  sendTransactionalEmail({ to, subject, html, text });

export const setEmailOtpTransport = (fn) => {
  emailTransport = typeof fn === 'function'
    ? fn
    : ({ to, subject, html, text }) => sendTransactionalEmail({ to, subject, html, text });
};

const PURPOSE_COPY = {
  login: { heading: 'Your sign-in verification code', intro: 'Use this verification code to sign in to your Bulkimart account.' },
  fallback: { heading: 'Your Bulkimart verification code', intro: 'Use this email verification code to complete your sign-in.' },
  register: { heading: 'Verify your email for Bulkimart', intro: 'Use this verification code to finish creating your Bulkimart account.' },
  verify_email: { heading: 'Verify your email address', intro: 'Use this verification code to link and verify your email address on Bulkimart.' },
  reset_password: { heading: 'Reset your Bulkimart password', intro: 'Use this verification code to reset your Bulkimart account password.' },
};

/**
 * Issues and emails an OTP scoped by `(purpose, email)`.
 * Returns `{ success, otpLength, expiresIn, resendAfter, maskedEmail, otp? (mock only) }`.
 */
export const sendEmailOtp = async (rawEmail, { purpose = 'login', name = '' } = {}) => {
  const email = normalizeEmail(rawEmail);
  if (!email) throw httpError(400, 'Please enter a valid email address.', { code: 'INVALID_EMAIL' });

  const config = emailOtpConfig();
  const now = Date.now();
  const key = storeKey(purpose, email);
  const previous = emailOtpStore.get(key);

  if (previous && now - previous.sentAt < config.resendCooldownMs) {
    const retryAfter = Math.ceil((config.resendCooldownMs - (now - previous.sentAt)) / 1000);
    throw httpError(429, `Please wait ${retryAfter}s before requesting another email OTP.`, { code: 'OTP_COOLDOWN', retryAfter });
  }

  const sendWindow = previous && now - previous.windowStart < HOUR_MS
    ? { windowStart: previous.windowStart, sends: previous.sends }
    : { windowStart: now, sends: 0 };
  if (sendWindow.sends >= config.maxSendsPerHour) {
    const retryAfter = Math.ceil((sendWindow.windowStart + HOUR_MS - now) / 1000);
    throw httpError(429, 'Too many email OTP requests. Please try again later.', { code: 'OTP_SEND_LIMIT', retryAfter });
  }

  const isMock = isMockIntegrationEnabled('OTP_MODE');
  const otp = isMock
    ? '123456'.slice(0, Math.min(6, config.length)).padEnd(config.length, '0')
    : crypto.randomInt(0, 10 ** config.length).toString().padStart(config.length, '0');

  emailOtpStore.set(key, {
    hash: digest(purpose, email, otp),
    expiresAt: now + config.ttlMs,
    attempts: 0,
    sentAt: now,
    windowStart: sendWindow.windowStart,
    sends: sendWindow.sends + 1,
  });

  if (!isMock) {
    const copy = PURPOSE_COPY[purpose] || PURPOSE_COPY.login;
    const ttlMinutes = Math.round(config.ttlMs / 60000);
    const html = layout({
      name: name || 'there',
      heading: copy.heading,
      intro: copy.intro,
      rows: [
        ['Verification code', otp],
        ['Valid for', `${ttlMinutes} minutes`],
      ],
      footer: 'Do not share this code with anyone. If you did not request this, you can safely ignore this email.',
    });
    const text = `Hi ${name || 'there'},\n\n${copy.intro}\n\nVerification code: ${otp}\nValid for: ${ttlMinutes} minutes.\n\nDo not share this code with anyone.`;

    try {
      await emailTransport({ to: email, subject: `${otp} is your Bulkimart verification code`, html, text });
    } catch (error) {
      if (previous) emailOtpStore.set(key, previous); else emailOtpStore.delete(key);
      throw error;
    }
  }

  return {
    success: true,
    otpLength: config.length,
    expiresIn: Math.round(config.ttlMs / 1000),
    resendAfter: Math.round(config.resendCooldownMs / 1000),
    maskedEmail: maskEmail(email),
    ...(isMock ? { otp } : {}),
  };
};

/**
 * Verifies and consumes an email OTP.
 * Result codes: OTP_NOT_FOUND, OTP_EXPIRED, OTP_INVALID, OTP_ATTEMPTS_EXCEEDED.
 */
export const verifyEmailOtp = (rawEmail, enteredOtp, { purpose = 'login' } = {}) => {
  const email = normalizeEmail(rawEmail);
  const input = enteredOtp ? String(enteredOtp).trim() : '';
  if (!email || !input) {
    return { valid: false, code: 'OTP_INVALID', message: 'Please provide email and verification code.' };
  }

  const isMock = isMockIntegrationEnabled('OTP_MODE');
  const key = storeKey(purpose, email);

  if (isMock && (input === '1234' || input === '123456')) {
    emailOtpStore.delete(key);
    return { valid: true };
  }

  const record = emailOtpStore.get(key);
  if (!record || !record.hash) {
    return { valid: false, code: 'OTP_NOT_FOUND', message: 'Verification code not found. Please request a new one.' };
  }

  if (Date.now() > record.expiresAt) {
    emailOtpStore.set(key, { ...record, hash: null });
    return { valid: false, code: 'OTP_EXPIRED', message: 'Verification code has expired. Please request a new one.' };
  }

  const config = emailOtpConfig();
  if (record.attempts >= config.maxVerifyAttempts) {
    return { valid: false, code: 'OTP_ATTEMPTS_EXCEEDED', message: 'Too many invalid attempts. Please request a new verification code.' };
  }

  const inputHash = digest(purpose, email, input);
  const matches = inputHash.length === record.hash.length && crypto.timingSafeEqual(inputHash, record.hash);

  if (!matches) {
    record.attempts += 1;
    emailOtpStore.set(key, record);
    if (record.attempts >= config.maxVerifyAttempts) {
      return { valid: false, code: 'OTP_ATTEMPTS_EXCEEDED', message: 'Too many invalid attempts. Please request a new verification code.' };
    }
    return { valid: false, code: 'OTP_INVALID', message: 'Invalid verification code. Please try again.' };
  }

  emailOtpStore.delete(key);
  return { valid: true };
};
