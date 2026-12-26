import crypto from 'node:crypto';
import mongoose from 'mongoose';
import RazorpayTestRef from '../models/RazorpayTestRef.js';
import { isReviewUser } from '../models/_reviewAccounts.js';
import { httpError } from '../utils/response.js';

/**
 * Which Razorpay key a payment uses. The site runs on RAZORPAY_*; when that is the live key, store review accounts
 * pay with RAZORPAY_TEST_* instead (no real money). The payer decides, never the store or the rider.
 *
 * Every id created with the test key is remembered (RazorpayTestRef), so status checks, QR checks and refunds go
 * back to the same key. When the test keys are missing a review account cannot pay online: it never falls back to
 * the live key. While the whole site is on the test key nothing here applies.
 *
 * Functions return an env-like object for getRazorpayClient(env).
 */
const TEST_KEYS = ['RAZORPAY_TEST_KEY_ID', 'RAZORPAY_TEST_KEY_SECRET', 'RAZORPAY_TEST_WEBHOOK_SECRET'];
const siteIsLive = () => process.env.RAZORPAY_MODE === 'live';

export const reviewKeysReady = (env = process.env) => TEST_KEYS.every((key) => env[key]) && env.RAZORPAY_TEST_KEY_ID.startsWith('rzp_test_');

const testEnv = () => {
  if (!reviewKeysReady()) {
    console.error('[REVIEW ACCOUNTS] RAZORPAY_TEST_KEY_ID, _SECRET and _WEBHOOK_SECRET are not all set, so review accounts cannot pay online.');
    throw httpError(503, 'Online payment is not available for this account right now. Please choose another payment method.', { code: 'PAYMENT_UNAVAILABLE' });
  }
  return { ...process.env, RAZORPAY_MODE: 'test', RAZORPAY_KEY_ID: process.env.RAZORPAY_TEST_KEY_ID,
    RAZORPAY_KEY_SECRET: process.env.RAZORPAY_TEST_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_TEST_WEBHOOK_SECRET };
};
const known = async (ids) => {
  const wanted = [...new Set(ids.filter(Boolean).map(String))];
  if (!wanted.length || mongoose.connection.readyState !== 1) return new Set();
  return new Set((await RazorpayTestRef.find({ _id: { $in: wanted } }).select('_id').lean()).map((row) => row._id));
};

/** New payment or QR: the key of the person paying. */
export const razorpayEnvForUser = async (userId) => (siteIsLive() && await isReviewUser(userId) ? testEnv() : process.env);

/** Existing Razorpay order, payment or QR (any of its ids). */
export const razorpayEnvForRef = async (...ids) => (siteIsLive() && (await known(ids)).size ? testEnv() : process.env);

/** A stored Payment, including one whose Razorpay order was never confirmed. */
export const razorpayEnvForPayment = async (payment) => {
  if (!siteIsLive() || !payment) return process.env;
  if (payment.isReview) return testEnv();
  return razorpayEnvForRef(payment.gateway?.orderId, payment.gateway?.paymentId, ...(payment.captures || []).map((row) => row.gatewayPaymentId));
};

/** The public key the checkout screen must open this Razorpay order with. */
export const razorpayKeyIdFor = async (gatewayOrderId) => (await razorpayEnvForRef(gatewayOrderId)).RAZORPAY_KEY_ID;

/** Remember an id created with (or found through) the test key. A no-op for the site's own key. */
export const rememberRazorpayRef = async (env, ...ids) => {
  if (!siteIsLive() || env.RAZORPAY_MODE !== 'test') return;
  for (const id of new Set(ids.filter(Boolean).map(String))) await RazorpayTestRef.updateOne({ _id: id }, { $setOnInsert: { _id: id } }, { upsert: true });
};

const sameHex = (expected, received) => {
  const a = Buffer.from(expected), b = Buffer.from(String(received || '').trim());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const signedWith = (secret, content, signature) => Boolean(secret && content && signature)
  && sameHex(crypto.createHmac('sha256', secret).update(content).digest('hex'), signature);

/** Checkout result signed by the test key. The payment itself is still fetched with the key its order belongs to. */
export const isTestCheckoutSignature = ({ orderId, paymentId, signature }) => siteIsLive() && reviewKeysReady() && Boolean(orderId && paymentId)
  && signedWith(process.env.RAZORPAY_TEST_KEY_SECRET, `${orderId}|${paymentId}`, signature);

export const isTestWebhookSignature = (rawBody, signature) => siteIsLive() && reviewKeysReady()
  && signedWith(process.env.RAZORPAY_TEST_WEBHOOK_SECRET, rawBody, signature);

/** A test-key webhook may only touch what we created with the test key, never a real payment. */
export const testWebhookIsOurs = async (body = {}) => {
  const { payment, order, qr_code: qr, refund, dispute } = Object.fromEntries(Object.entries(body.payload || {}).map(([key, value]) => [key, value?.entity]));
  const paymentIds = [payment?.id, refund?.payment_id, dispute?.payment_id].filter(Boolean);
  const parents = [payment?.order_id, order?.id, qr?.id].filter(Boolean);
  const wanted = parents.length ? parents : paymentIds;
  const found = await known(wanted);
  if (!wanted.length || wanted.some((id) => !found.has(id))) return false;
  await rememberRazorpayRef({ RAZORPAY_MODE: 'test' }, ...paymentIds);
  return true;
};
