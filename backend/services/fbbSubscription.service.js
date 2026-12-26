import mongoose from 'mongoose';
import { istYmd } from '../utils/istYmd.js';
import FbbPickupPlan, { BILLING_CYCLES, STANDARD_DURATION_DAYS } from '../models/FbbPickupPlan.js';
import SellerFbbSubscription from '../models/SellerFbbSubscription.js';
import FbbShipment from '../models/FbbShipment.js';
import Seller from '../models/Seller.js';
import Payment from '../models/Payment.js';
import SellerLedgerEntry from '../models/SellerLedgerEntry.js';
import { postLedgerEntry } from './sellerLedger.service.js';
import { financialTransaction } from './financeSafety.service.js';
import { razorpayAttempt, addRefundObligation } from './paymentObligations.service.js';
import { createRazorpayOrder } from './razorpay.service.js';
import { razorpayKeyIdFor } from './razorpayAccount.service.js';
import { fbbSellableFor, fbbSellerEligible } from './deliveryMethod.service.js';
import { getPaymentGateway } from '../config/runtime.js';
import { httpError } from '../utils/response.js';
import { getPickupServiceState, pickupPausedMessage, requirePickupService } from './fbbPickupService.service.js';

/**
 * FBB service subscriptions: plans sold by Bulkimart (FbbPickupPlan), bought by sellers (SellerFbbSubscription),
 * and paid with the existing Razorpay flow. An active subscription is required for new FBB onboarding/inbound stock;
 * pickup quotas are one entitlement within the overall service plan.
 *
 * Money isolation. The subscription fee is a separate service charge:
 *   - its Payment carries only `fbbSubscriptionId` (exclusive purpose; see models/Payment.js), and the shared
 *     settle() in controllers/payment.controller.js hands it to settleFbbSubscriptionPayment below;
 *   - the collection is one ledger credit on its own account `fbb_subscription_collections`, with no sellerId,
 *     so it can never reach seller payable, the FBB obligation (storage / packaging / fulfilment), payouts,
 *     settlements or invoices. Idempotency key FBB_SUBSCRIPTION:<subscriptionId>.
 *   - nothing here reads or writes FbbCharge, FbbChargeConfig or the seller_fbb_obligation account.
 *
 * A subscription is activated only by a verified capture (signature + provider status on verify, or the signed
 * webhook). A capture that cannot activate (checkout abandoned, subscription cancelled, second capture) is
 * journaled as a refund obligation for finance; nothing is refunded automatically.
 */

// Bulkimart Pickup is always on; only an admin pause (services/fbbPickupService.service.js) stops new pickups and
// new subscription purchases. There is no environment-variable switch.
export { requirePickupService };

/* ------------------------------------------------------------------ dates (India time) ------------------------ */
const IST_MS = 330 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;
/** 00:00 India time on the day `date` falls on. */
export const istMidnight = (date = new Date()) => new Date(Math.floor((date.getTime() + IST_MS) / DAY_MS) * DAY_MS - IST_MS);
/** YYYY-MM-DD of `date` in India time. */
export const istDate = (date = new Date()) => new Date(date.getTime() + IST_MS).toISOString().slice(0, 10);

const paise = (value) => Math.round(Number(value) * 100);
const rupees = (p) => Math.round(Number(p || 0)) / 100;
const text = (v, max) => (v == null ? undefined : String(v).trim().slice(0, max) || undefined);
const randomTail = () => new mongoose.Types.ObjectId().toString().slice(-6).toUpperCase();
const histo = (action, actorType, actorId, note) => ({ at: new Date(), action, actorType, ...(actorId ? { actorId } : {}), ...(note ? { note: String(note).slice(0, 300) } : {}) });

/* ------------------------------------------------------------------ packages ---------------------------------- */

export const planView = (plan) => plan && ({
  _id: plan._id, code: plan.code, name: plan.name, description: plan.description || '', billingCycle: plan.billingCycle, durationDays: plan.durationDays,
  price: rupees(plan.pricePaise), pricePaise: plan.pricePaise, includedPickups: plan.includedPickups ?? null, unlimitedPickups: plan.includedPickups == null,
  maxWeightKgPerPickup: plan.maxWeightKgPerPickup ?? null, benefits: plan.benefits || [], terms: plan.terms || '', isActive: plan.isActive,
  sortOrder: plan.sortOrder || 0, version: plan.version, createdAt: plan.createdAt, updatedAt: plan.updatedAt,
});

/** Validate an admin's package form. Every value comes from the form; nothing is hardcoded. */
const parsePlanInput = (input = {}, existing = null) => {
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
  if (!existing || has('name')) {
    const name = String(input.name ?? '').trim();
    if (name.length < 2 || name.length > 80) throw httpError(400, 'Give the package a name (2–80 characters)');
    out.name = name;
  }
  if (has('description')) out.description = String(input.description ?? '').trim().slice(0, 500);
  if (!existing || has('billingCycle') || has('durationDays')) {
    const cycle = has('billingCycle') ? String(input.billingCycle) : existing?.billingCycle;
    if (!BILLING_CYCLES.includes(cycle)) throw httpError(400, 'Choose the duration: 1 month, 3 months, 1 year or custom');
    let days = STANDARD_DURATION_DAYS[cycle];
    if (cycle === 'custom') {
      days = Number(has('durationDays') ? input.durationDays : existing?.durationDays);
      if (!Number.isSafeInteger(days) || days < 1 || days > 1095) throw httpError(400, 'A custom package lasts 1–1095 whole days');
    }
    out.billingCycle = cycle;
    out.durationDays = days;
  }
  if (!existing || has('price')) {
    const p = paise(input.price);
    if (!Number.isSafeInteger(p) || p < 100 || p > 100000000) throw httpError(400, 'Enter a price between ₹1 and ₹10,00,000');
    out.pricePaise = p;
  }
  if (!existing || has('unlimitedPickups') || has('includedPickups')) {
    if (input.unlimitedPickups === true) out.includedPickups = null;
    else {
      const n = Number(input.includedPickups);
      if (!Number.isSafeInteger(n) || n < 1 || n > 10000) throw httpError(400, 'Enter how many pickups are included (1–10000), or choose unlimited');
      out.includedPickups = n;
    }
  }
  if (has('maxWeightKgPerPickup')) {
    const raw = input.maxWeightKgPerPickup;
    if (raw === null || raw === '' || raw === undefined) out.maxWeightKgPerPickup = null;
    else {
      const w = Number(raw);
      if (!Number.isFinite(w) || w < 0.1 || w > 100000) throw httpError(400, 'Maximum weight per pickup must be between 0.1 and 100000 kg, or empty for no limit');
      out.maxWeightKgPerPickup = Math.round(w * 10) / 10;
    }
  }
  if (has('benefits')) {
    const list = (Array.isArray(input.benefits) ? input.benefits : String(input.benefits ?? '').split('\n')).map((b) => String(b).trim()).filter(Boolean);
    if (list.length > 12 || list.some((b) => b.length > 160)) throw httpError(400, 'Up to 12 benefits of at most 160 characters each');
    out.benefits = list;
  }
  if (has('terms')) out.terms = String(input.terms ?? '').trim().slice(0, 2000);
  if (has('isActive')) {
    if (typeof input.isActive !== 'boolean') throw httpError(400, 'Say whether the package is active (true or false)');
    out.isActive = input.isActive;
  }
  if (has('sortOrder')) {
    const s = Number(input.sortOrder);
    if (!Number.isSafeInteger(s) || s < -1000 || s > 1000) throw httpError(400, 'Display order must be a whole number between -1000 and 1000');
    out.sortOrder = s;
  }
  return out;
};

export const listPlansAdmin = async () => (await FbbPickupPlan.find().sort({ sortOrder: 1, createdAt: 1 }).lean()).map(planView);
export const listActivePlans = async () => (await FbbPickupPlan.find({ isActive: true }).sort({ sortOrder: 1, pricePaise: 1 }).lean()).map(planView);

export const createPlan = async ({ input, adminId }) => {
  const fields = parsePlanInput(input);
  const code = String(input?.code ?? '').trim().toUpperCase();
  if (code && !/^[A-Z0-9-]{3,40}$/.test(code)) throw httpError(400, 'A package code uses 3–40 letters, digits or dashes');
  try {
    const plan = await FbbPickupPlan.create({ ...fields, code: code || `FBBP-${randomTail()}`, createdBy: adminId, updatedBy: adminId });
    return planView(plan.toObject());
  } catch (error) {
    if (error?.code === 11000) throw httpError(409, 'A package with this code already exists');
    throw error;
  }
};

/** Edit a package. Sellers who already bought it keep their snapshot; the version goes up. */
export const updatePlan = async ({ planId, input, adminId }) => {
  if (!mongoose.isValidObjectId(planId)) throw httpError(400, 'Invalid package');
  const existing = await FbbPickupPlan.findById(planId).lean();
  if (!existing) throw httpError(404, 'Package not found');
  const fields = parsePlanInput(input, existing);
  if (!Object.keys(fields).length) throw httpError(400, 'Nothing to change');
  const plan = await FbbPickupPlan.findByIdAndUpdate(planId, { $set: { ...fields, updatedBy: adminId }, $inc: { version: 1 } }, { returnDocument: 'after', runValidators: true }).lean();
  return planView(plan);
};

/* ------------------------------------------------------------------ subscription view ------------------------- */

/** scheduled / active / expired for a paid subscription, else its stored status. */
export const stateOf = (sub, now = new Date()) => {
  if (sub?.status !== 'paid') return sub?.status;
  if (sub.startsAt && now < new Date(sub.startsAt)) return 'scheduled';
  if (sub.expiresAt && now < new Date(sub.expiresAt)) return 'active';
  return 'expired';
};

export const subscriptionView = (sub, now = new Date()) => {
  if (!sub) return null;
  const state = stateOf(sub, now);
  const included = sub.status === 'paid' ? (sub.pickupsIncluded ?? null) : (sub.planSnapshot?.includedPickups ?? null);
  const used = sub.pickupsUsed || 0;
  const expires = sub.expiresAt ? new Date(sub.expiresAt) : null;
  const starts = sub.startsAt ? new Date(sub.startsAt) : null;
  const remainingDays = state === 'active' && expires ? Math.max(0, Math.ceil((expires - now) / DAY_MS))
    : state === 'scheduled' && expires && starts ? Math.round((expires - starts) / DAY_MS) : 0;
  return {
    _id: sub._id, subscriptionNo: sub.subscriptionNo, status: sub.status, state, source: sub.source,
    plan: { ...(sub.planSnapshot || {}), price: rupees(sub.planSnapshot?.pricePaise) },
    amount: rupees(sub.amountPaise), startsAt: sub.startsAt || null, expiresAt: sub.expiresAt || null,
    firstDay: starts ? istDate(starts) : null, lastDay: expires ? istDate(new Date(expires.getTime() - 1)) : null, remainingDays,
    pickupsIncluded: included, unlimitedPickups: included == null, pickupsUsed: used, pickupsRemaining: included == null ? null : Math.max(0, included - used),
    activatedAt: sub.activatedAt || null, createdAt: sub.createdAt, cancelledAt: sub.cancelledAt || null, cancelReason: sub.cancelReason || null, note: sub.note || null,
  };
};

/** The seller's subscription in force now (paid, started, not expired). Periods never overlap, so at most one. */
export const activeSubscription = (sellerId, now = new Date(), session = null) => {
  const query = SellerFbbSubscription.findOne({ sellerId, status: 'paid', startsAt: { $lte: now }, expiresAt: { $gt: now } }).sort({ startsAt: 1 });
  return session ? query.session(session) : query;
};

/** An explicit FBB application decision overrides the broad rollout switch. Legacy pilot and rollout sellers
 * remain eligible when they have no pending/rejected application record. */
export const fbbApplicationApproved = (seller) => {
  const applicationStatus = seller?.fbbRegistration?.applicationStatus;
  if (applicationStatus === 'pending' || applicationStatus === 'rejected') return false;
  return applicationStatus === 'approved' || fbbSellerEligible(seller);
};

/** Enforce paid access for new FBB setup and inbound-stock actions. This is deliberately not used by
 * customer checkout, order fulfillment, warehouse receiving, historical views, or finance operations. */
export const requireActiveFbbSubscription = async (seller, { session = null } = {}) => {
  if (!fbbApplicationApproved(seller)) {
    const status = seller?.fbbRegistration?.applicationStatus;
    if (status === 'rejected') throw httpError(403, 'Fulfilled by Bulkimart was not approved for this store.', { code: 'FBB_APPLICATION_REJECTED' });
    if (status === 'pending' || seller?.defaultDeliveryMethod === 'fbb') throw httpError(403, 'Fulfilled by Bulkimart is awaiting approval for this store.', { code: 'FBB_APPROVAL_REQUIRED' });
    throw httpError(403, 'Fulfilled by Bulkimart is not enabled for this store yet. Contact Bulkimart to join the FBB programme.', { code: 'FBB_SELLER_NOT_ENABLED' });
  }
  const subscription = await activeSubscription(seller?._id, new Date(), session);
  if (!subscription) {
    throw httpError(402, 'An active Bulkimart FBB Service Subscription is required for new FBB products and stock pickups.', { code: 'FBB_SUBSCRIPTION_REQUIRED' });
  }
  return subscription;
};

/** Everything the seller's FBB page needs about packages and their subscription. */
export const sellerSubscriptionOverview = async (seller, now = new Date()) => {
  const [plans, rows, service] = await Promise.all([
    listActivePlans(),
    SellerFbbSubscription.find({ sellerId: seller._id }).sort({ createdAt: -1 }).limit(30).lean(),
    getPickupServiceState(),
  ]);
  const views = rows.map((r) => subscriptionView(r, now));
  const current = views.find((v) => v.state === 'active') || null;
  const upcoming = views.filter((v) => v.state === 'scheduled').sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
  // "Not confirmed yet, if you paid…" only makes sense when a Razorpay order was opened. A checkout that the
  // gateway refused (or never reached) cannot have taken money, so it is not shown as a pending payment.
  const pendingRows = rows.filter((r) => r.status === 'pending_payment' && r.paymentId);
  const openedIds = pendingRows.length
    ? new Set((await Payment.find({ _id: { $in: pendingRows.map((r) => r.paymentId) }, 'gateway.orderId': { $exists: true }, checkoutAbandonedAt: { $exists: false } }).select('_id').lean()).map((p) => String(p._id)))
    : new Set();
  const pendingRow = pendingRows.find((r) => openedIds.has(String(r.paymentId)));
  const pending = pendingRow ? views[rows.indexOf(pendingRow)] : null;
  const eligible = fbbApplicationApproved(seller);
  let blocked = null;
  if (service.paused) blocked = pickupPausedMessage(service);
  else if (!eligible) blocked = 'Fulfilled by Bulkimart is not approved or available for your store right now.';
  else if (!current) blocked = upcoming.length ? `Your subscription starts on ${upcoming[0].firstDay}. You can request a pickup from then.` : 'Buy an FBB Service Subscription to request new stock pickups.';
  // Pickups of an already-bought next package can be used straight away (see consumePickupAllowance).
  const upcomingPickups = upcoming.some((u) => u.unlimitedPickups) ? null : upcoming.reduce((n, u) => n + (u.pickupsRemaining || 0), 0);
  const nextHasPickups = upcomingPickups === null || upcomingPickups > 0;
  if (!blocked && current.pickupsRemaining === 0 && !nextHasPickups) blocked = 'You have used every included pickup. Buy another package to request a pickup now.';
  const pickupsAvailable = !current ? 0 : current.unlimitedPickups || upcomingPickups === null ? null : (current.pickupsRemaining || 0) + upcomingPickups;
  return { enabled: !service.paused, pausedReason: service.reason || null, eligible, canPurchase: !service.paused && eligible && fbbSellableFor(seller), plans, current, latest: views[0] || null, upcoming, pending, history: views, canRequestPickup: !blocked, blockedReason: blocked, pickupsAvailable };
};

/* ------------------------------------------------------------------ activation (stacking) --------------------- */

/**
 * Give a subscription its period, inside the caller's transaction. Renewals never waste days: a new period
 * starts when the seller's latest paid period ends; with nothing running it starts now and runs to 00:00 IST
 * `durationDays` days after today. The $inc on the seller makes concurrent activations of one seller conflict,
 * so the transaction retries and two renewals can never take the same dates.
 */
const activateInSession = async (sub, { session, actorType, actorId, note }) => {
  const now = new Date();
  await Seller.updateOne({ _id: sub.sellerId }, { $inc: { fbbSubscriptionVersion: 1 } }, { session });
  const latest = await SellerFbbSubscription.findOne({ sellerId: sub.sellerId, status: 'paid', _id: { $ne: sub._id }, expiresAt: { $gt: now } })
    .sort({ expiresAt: -1 }).session(session);
  const days = sub.planSnapshot.durationDays;
  const startsAt = latest ? latest.expiresAt : now;
  const expiresAt = new Date((latest ? latest.expiresAt.getTime() : istMidnight(now).getTime()) + days * DAY_MS);
  sub.status = 'paid';
  sub.startsAt = startsAt;
  sub.expiresAt = expiresAt;
  sub.activatedAt = now;
  sub.pickupsIncluded = sub.planSnapshot.includedPickups ?? null;
  sub.history.push(histo(latest ? 'scheduled_after_current' : 'activated', actorType, actorId, note));
  await sub.save({ session });
  return sub;
};

const snapshotOf = (plan) => ({
  planId: plan._id, code: plan.code, name: plan.name, description: plan.description, billingCycle: plan.billingCycle, version: plan.version,
  durationDays: plan.durationDays, pricePaise: plan.pricePaise, includedPickups: plan.includedPickups ?? null,
  maxWeightKgPerPickup: plan.maxWeightKgPerPickup ?? null, benefits: plan.benefits || [], terms: plan.terms,
});
const subscriptionNo = () => `FBS-${istYmd()}-${randomTail()}`;

/* ------------------------------------------------------------------ checkout ---------------------------------- */

const checkoutFor = async (payment, sub) => ({
  keyId: await razorpayKeyIdFor(payment.gateway.orderId), razorpayOrderId: payment.gateway.orderId, amountPaise: paise(payment.amount), currency: 'INR',
  orderId: String(payment._id), verificationPath: '/api/sellers/fbb/subscriptions/verify', name: 'Bulkimart', description: `FBB Service Subscription: ${sub.planSnapshot.name}`.slice(0, 250),
});

/**
 * Razorpay answered and refused to create the order (4xx: bad request, bad key, amount rule): no order exists, so
 * the seller may simply try again. A timeout, network error or 5xx could have created one, so that stays blocked.
 */
const providerRefused = (error) => {
  const code = Number(error?.statusCode ?? error?.status ?? error?.error?.statusCode);
  return Number.isInteger(code) && code >= 400 && code < 500;
};
// Attempts that are running, issued or might exist at the provider block a new one.
const BLOCKING_ATTEMPT_STATUSES = ['initializing', 'issued', 'creation_unknown'];

/** Create (once) the Razorpay order for a pending subscription payment. Same reservation pattern as other seller payments. */
const ensureGatewayOrder = async (payment, sub) => {
  if (payment.gateway?.orderId) return payment;
  const amountPaise = paise(payment.amount);
  // The first attempt keeps the original receipt; a retry after a refused attempt gets its own (-2, -3, …).
  const attemptNo = (payment.gatewayAttempts?.length || 0) + 1;
  const receipt = attemptNo === 1 ? `FBBSUB-${payment._id}` : `FBBSUB-${payment._id}-${attemptNo}`;
  const reserved = await Payment.findOneAndUpdate(
    { _id: payment._id, gatewayAttempts: { $not: { $elemMatch: { status: { $in: BLOCKING_ATTEMPT_STATUSES } } } }, [`gatewayAttempts.${attemptNo - 1}`]: { $exists: false } },
    { $push: { gatewayAttempts: { attemptId: receipt, merchantOrderId: receipt, provider: 'razorpay', amountPaise, currency: 'INR', status: 'initializing', createdAt: new Date() } } },
    { returnDocument: 'after' });
  if (!reserved) {
    const fresh = await Payment.findById(payment._id).select('gatewayAttempts').lean();
    if ((fresh?.gatewayAttempts || []).some((a) => a.status === 'creation_unknown')) {
      throw httpError(409, 'We could not confirm whether your last payment attempt reached the bank. To avoid charging you twice, Bulkimart support must check it first. No money is taken until then.', { code: 'FBB_SUBSCRIPTION_PAYMENT_NEEDS_CHECK' });
    }
    throw httpError(409, 'Your payment is already being started. Refresh in a moment; do not pay twice.', { code: 'FBB_SUBSCRIPTION_PAYMENT_IN_PROGRESS' });
  }
  try {
    const gw = await createRazorpayOrder({ merchantOrderId: receipt, amountPaise, notes: { fbbSubscriptionId: String(sub._id), purpose: 'FBB_SERVICE_SUBSCRIPTION' }, userId: payment.userId });
    if (gw.amountPaise !== amountPaise || gw.currency !== 'INR') throw new Error('Provider amount mismatch');
    return await Payment.findOneAndUpdate({ _id: payment._id, 'gatewayAttempts.attemptId': receipt }, { $set: { 'gatewayAttempts.$.gatewayOrderId': gw.orderId, 'gatewayAttempts.$.status': 'issued',
      gateway: { provider: 'razorpay', orderId: gw.orderId, merchantOrderId: receipt, initiatedAt: new Date() } } }, { returnDocument: 'after' });
  } catch (error) {
    if (providerRefused(error)) {
      // Definitely not created: free the slot so "Pay" works again once the cause (often a config problem) is fixed.
      await Payment.updateOne({ _id: payment._id, 'gatewayAttempts.attemptId': receipt }, { $set: { 'gatewayAttempts.$.status': 'failed', 'gatewayAttempts.$.resolvedAt': new Date() } });
      throw httpError(503, 'The payment could not be started. Nothing was charged. Please try again in a few minutes.', { code: 'FBB_SUBSCRIPTION_PAYMENT_START_FAILED' });
    }
    await Payment.updateOne({ _id: payment._id, 'gatewayAttempts.attemptId': receipt }, { $set: { 'gatewayAttempts.$.status': 'creation_unknown' } });
    throw httpError(503, 'The payment could not be started and needs a check by Bulkimart. No new charge will be created; contact support if money left your account.', { code: 'FBB_SUBSCRIPTION_PAYMENT_NEEDS_CHECK' });
  }
};

const resumeCheckout = async (sub) => {
  if (sub.status !== 'pending_payment') return { status: sub.status, subscription: subscriptionView(sub) };
  let payment = await Payment.findById(sub.paymentId);
  if (!payment) throw httpError(409, 'This payment record is missing. Contact Bulkimart support.');
  if (payment.checkoutAbandonedAt) return { status: 'abandoned', subscription: subscriptionView(sub) };
  payment = await ensureGatewayOrder(payment, sub);
  return { status: 'pending_payment', subscription: subscriptionView(sub), checkout: await checkoutFor(payment, sub) };
};

/**
 * Seller buys a package. Retries with the same idempotency key return the same checkout. One open checkout per
 * seller: the same package reuses it; choosing a different package abandons the old one first (a late capture of
 * the abandoned one becomes a refund obligation, never a second subscription).
 */
export const startSubscriptionCheckout = async ({ seller, userId, planId, idempotencyKey }) => {
  if (getPaymentGateway() !== 'razorpay') throw httpError(409, 'Online payment is not available right now');
  const key = String(idempotencyKey || '').trim();
  if (key.length < 8 || key.length > 100) throw httpError(400, 'An idempotency key is required');
  // No new subscription money while an admin has paused pickups. A payment already captured still settles through
  // verify / webhook (settleFbbSubscriptionPayment), which this does not touch.
  await requirePickupService();
  const existing = await SellerFbbSubscription.findOne({ sellerId: seller._id, idempotencyKey: key });
  if (existing) return resumeCheckout(existing);
  if (!fbbApplicationApproved(seller)) throw httpError(403, 'Fulfilled by Bulkimart must approve your application before you can purchase a subscription.', { code: 'FBB_APPROVAL_REQUIRED' });
  if (!fbbSellableFor(seller)) throw httpError(403, 'Fulfilled by Bulkimart is not open for your store right now. Contact Bulkimart support.');
  if (!mongoose.isValidObjectId(planId)) throw httpError(400, 'Choose a package');
  const plan = await FbbPickupPlan.findOne({ _id: planId, isActive: true }).lean();
  if (!plan) throw httpError(409, 'This package is no longer available. Refresh to see current packages.');

  const open = await SellerFbbSubscription.find({ sellerId: seller._id, status: { $in: ['pending_payment', 'payment_failed'] } });
  for (const old of open) {
    if (old.status === 'pending_payment' && String(old.planId) === String(plan._id) && old.planSnapshot.version === plan.version && old.amountPaise === plan.pricePaise) {
      const resumed = await resumeCheckout(old);
      if (resumed.checkout) return resumed;
    }
    await Payment.updateOne({ _id: old.paymentId, status: { $in: ['pending', 'failed'] }, checkoutAbandonedAt: { $exists: false } }, { $set: { checkoutAbandonedAt: new Date() } });
    await SellerFbbSubscription.updateOne({ _id: old._id, status: old.status }, { $set: { status: 'abandoned' }, $push: { history: histo('abandoned', 'seller', userId, 'Seller started another package checkout') } });
  }

  let sub;
  try {
    sub = await SellerFbbSubscription.create({ subscriptionNo: subscriptionNo(), sellerId: seller._id, planId: plan._id, planSnapshot: snapshotOf(plan), status: 'pending_payment',
      source: 'purchase', idempotencyKey: key, amountPaise: plan.pricePaise, history: [histo('checkout_started', 'seller', userId)] });
  } catch (error) {
    if (error?.code !== 11000) throw error;
    const again = await SellerFbbSubscription.findOne({ sellerId: seller._id, idempotencyKey: key });
    if (again) return resumeCheckout(again);
    throw httpError(409, 'Another payment is being started. Refresh in a moment.');
  }
  const payment = await Payment.create({ userId, fbbSubscriptionId: sub._id, amount: rupees(plan.pricePaise), method: 'online', status: 'pending' });
  sub.paymentId = payment._id;
  await sub.save();
  return resumeCheckout(sub);
};

/**
 * Settle a verified Razorpay signal for a subscription payment (seller verify endpoint and the shared webhook,
 * through settle() in controllers/payment.controller.js). Exactly-once: a capture already journaled is a no-op;
 * the subscription activates once; the ledger credit has a fixed idempotency key.
 */
export const settleFbbSubscriptionPayment = async ({ payment, state, gatewayOrderId, gatewayPaymentId, amountPaise, currency }) => {
  if (state === 'PENDING') return { changed: false, status: payment.status };
  const result = await financialTransaction(async (session) => {
    const fresh = await Payment.findById(payment._id).session(session);
    const attempt = razorpayAttempt(fresh, gatewayOrderId);
    if (!gatewayPaymentId || amountPaise !== attempt.amountPaise || amountPaise !== paise(fresh.amount) || currency !== 'INR') throw httpError(400, 'FBB subscription payment mismatch');
    if (fresh.captures?.some((row) => row.gatewayPaymentId === gatewayPaymentId)) return { changed: false, status: fresh.status };
    const sub = await SellerFbbSubscription.findById(fresh.fbbSubscriptionId).session(session);
    if (!sub) throw httpError(409, 'Subscription for this payment was not found');

    if (state !== 'COMPLETED') {
      // One failed attempt. Razorpay can still capture a later attempt on the same order, which then activates.
      if (fresh.status === 'pending') { fresh.status = 'failed'; await fresh.save({ session }); }
      if (sub.status === 'pending_payment') { sub.status = 'payment_failed'; sub.history.push(histo('payment_failed', 'system', null, gatewayPaymentId)); await sub.save({ session }); }
      return { changed: true, status: fresh.status, subscription: sub.toObject() };
    }

    const recorded = fresh.gatewayAttempts?.find((row) => row.gatewayOrderId === gatewayOrderId);
    if (recorded) recorded.status = 'captured';
    const activatable = !fresh.checkoutAbandonedAt && ['pending', 'failed'].includes(fresh.status) && ['pending_payment', 'payment_failed'].includes(sub.status);
    fresh.captures ||= [];
    fresh.captures.push({ gatewayOrderId, gatewayPaymentId, amountPaise, currency: 'INR', disposition: activatable ? 'settled' : 'refund_required', receivedAt: new Date() });
    if (!activatable) {
      addRefundObligation(fresh, { key: `FBBSUB_CAPTURE:${gatewayPaymentId}`, gatewayOrderId, gatewayPaymentId, amountPaise,
        reason: sub.status === 'paid' ? 'Additional capture of an FBB pickup subscription payment' : 'Capture for an abandoned or cancelled FBB pickup subscription checkout' });
      sub.history.push(histo('refund_required', 'system', null, `Capture ${gatewayPaymentId} recorded for refund`));
      await sub.save({ session });
      await fresh.save({ session });
      return { changed: true, status: fresh.status, refundRequired: true, subscription: sub.toObject() };
    }
    fresh.status = 'paid';
    fresh.paidAt = new Date();
    fresh.set('gateway.provider', 'razorpay');
    fresh.set('gateway.orderId', gatewayOrderId);
    fresh.set('gateway.paymentId', gatewayPaymentId);
    await activateInSession(sub, { session, actorType: 'system', note: `Payment ${gatewayPaymentId}` });
    await postLedgerEntry({ idempotencyKey: `FBB_SUBSCRIPTION:${sub._id}`, fbbSubscriptionId: sub._id, paymentId: fresh._id, account: 'fbb_subscription_collections',
      type: 'fbb_subscription_fee', direction: 'credit', bucket: 'held', amount: rupees(amountPaise), reference: gatewayPaymentId,
      description: `FBB Service Subscription ${sub.subscriptionNo} (${sub.planSnapshot.name})` }, { session });
    await fresh.save({ session });
    return { changed: true, status: 'paid', activated: true, subscription: sub.toObject() };
  });
  if (result.activated) {
    const { alertSellerSubscriptionActive } = await import('./fbbAdminAlerts.service.js');
    void alertSellerSubscriptionActive(result.subscription);
  }
  return { changed: result.changed, status: result.status, refundRequired: Boolean(result.refundRequired), subscription: subscriptionView(result.subscription) };
};

/* ------------------------------------------------------------------ admin: grant, cancel, list ----------------- */

/** Admin gives a seller a package without payment (goodwill, correction, extension). Stacks like a renewal; no money moves. */
export const grantSubscription = async ({ sellerId, planId, note, adminId, idempotencyKey }) => {
  if (!mongoose.isValidObjectId(sellerId)) throw httpError(400, 'Choose a seller');
  if (!mongoose.isValidObjectId(planId)) throw httpError(400, 'Choose a package');
  const reason = String(note ?? '').trim();
  if (reason.length < 5 || reason.length > 300) throw httpError(400, 'Give a reason (5–300 characters)');
  const key = String(idempotencyKey || '').trim();
  if (key.length < 8 || key.length > 100) throw httpError(400, 'An idempotency key is required');
  const existing = await SellerFbbSubscription.findOne({ sellerId, idempotencyKey: key }).lean();
  if (existing) return { subscription: subscriptionView(existing), alreadyRecorded: true };
  const [seller, plan] = await Promise.all([Seller.findById(sellerId).select('status').lean(), FbbPickupPlan.findById(planId).lean()]);
  if (!seller) throw httpError(404, 'Seller not found');
  if (seller.status !== 'approved') throw httpError(409, 'Only an approved seller can hold an FBB Service Subscription');
  if (!plan) throw httpError(404, 'Package not found');
  const sub = await financialTransaction(async (session) => {
    const [doc] = await SellerFbbSubscription.create([{ subscriptionNo: subscriptionNo(), sellerId, planId: plan._id, planSnapshot: snapshotOf(plan), status: 'pending_payment',
      source: 'admin_grant', idempotencyKey: key, amountPaise: 0, grantedBy: adminId, note: reason, history: [histo('granted', 'admin', adminId, reason)] }], { session });
    return (await activateInSession(doc, { session, actorType: 'admin', actorId: adminId, note: reason })).toObject();
  });
  const { alertSellerSubscriptionActive } = await import('./fbbAdminAlerts.service.js');
  void alertSellerSubscriptionActive(sub, { granted: true });
  return { subscription: subscriptionView(sub), alreadyRecorded: false };
};

/**
 * Admin stops a scheduled or active subscription. No refund is made here (finance decides separately); payment
 * and ledger records stay. Pickups already requested under it carry on; no new pickup can use it.
 */
export const cancelSubscription = async ({ subscriptionId, adminId, reason }) => {
  if (!mongoose.isValidObjectId(subscriptionId)) throw httpError(400, 'Invalid subscription');
  const why = String(reason ?? '').trim();
  if (why.length < 5 || why.length > 300) throw httpError(400, 'Give a reason (5–300 characters)');
  const now = new Date();
  const updated = await SellerFbbSubscription.findOneAndUpdate({ _id: subscriptionId, status: 'paid', expiresAt: { $gt: now } },
    { $set: { status: 'cancelled', cancelledAt: now, cancelledBy: adminId, cancelReason: why }, $push: { history: histo('cancelled', 'admin', adminId, why) } },
    { returnDocument: 'after' }).lean();
  if (!updated) throw httpError(409, 'Only a scheduled or active subscription can be cancelled');
  const { alertSellerSubscriptionCancelled } = await import('./fbbAdminAlerts.service.js');
  void alertSellerSubscriptionCancelled(updated);
  return subscriptionView(updated, now);
};

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const listSubscriptionsAdmin = async ({ state, q, sellerId, page = 1, limit = 30 } = {}) => {
  const now = new Date();
  const filter = {};
  if (state === 'active') Object.assign(filter, { status: 'paid', startsAt: { $lte: now }, expiresAt: { $gt: now } });
  else if (state === 'scheduled') Object.assign(filter, { status: 'paid', startsAt: { $gt: now } });
  else if (state === 'expired') Object.assign(filter, { status: 'paid', expiresAt: { $lte: now } });
  else if (['pending_payment', 'payment_failed', 'abandoned', 'cancelled'].includes(state)) filter.status = state;
  if (sellerId && mongoose.isValidObjectId(sellerId)) filter.sellerId = sellerId;
  const search = String(q || '').trim().slice(0, 60);
  if (search) {
    const match = new RegExp(escapeRegex(search), 'i');
    const sellers = await Seller.find({ $or: [{ businessName: match }, { 'storeDetails.name': match }] }).select('_id').limit(200).lean();
    filter.$or = [{ subscriptionNo: match }, { sellerId: { $in: sellers.map((s) => s._id) } }];
  }
  const [rows, total] = await Promise.all([
    SellerFbbSubscription.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit)
      .populate('sellerId', 'businessName storeDetails.name').populate('paymentId', 'status amount paidAt gateway.paymentId refundObligations.status refundObligations.amountPaise').lean(),
    SellerFbbSubscription.countDocuments(filter),
  ]);
  return {
    rows: rows.map((r) => ({
      ...subscriptionView(r, now),
      seller: r.sellerId ? { _id: r.sellerId._id, name: r.sellerId.storeDetails?.name || r.sellerId.businessName } : null,
      payment: r.paymentId ? { _id: r.paymentId._id, status: r.paymentId.status, amount: r.paymentId.amount, paidAt: r.paymentId.paidAt, gatewayPaymentId: r.paymentId.gateway?.paymentId,
        refundsPending: (r.paymentId.refundObligations || []).filter((o) => ['pending', 'processing', 'reconciliation_required'].includes(o.status)).length } : null,
    })),
    total, page, limit,
  };
};

export const getSubscriptionAdmin = async (subscriptionId) => {
  if (!mongoose.isValidObjectId(subscriptionId)) throw httpError(400, 'Invalid subscription');
  const sub = await SellerFbbSubscription.findById(subscriptionId).populate('sellerId', 'businessName storeDetails.name').lean();
  if (!sub) throw httpError(404, 'Subscription not found');
  const [payment, pickups] = await Promise.all([
    sub.paymentId ? Payment.findById(sub.paymentId).select('status amount paidAt createdAt gateway.orderId gateway.paymentId captures refundObligations checkoutAbandonedAt').lean() : null,
    FbbShipment.find({ subscriptionId: sub._id }).select('shipmentNo status createdAt allowanceConsumed allowanceRestoredAt').sort({ createdAt: -1 }).limit(100).lean(),
  ]);
  return { ...subscriptionView(sub), seller: sub.sellerId ? { _id: sub.sellerId._id, name: sub.sellerId.storeDetails?.name || sub.sellerId.businessName } : null,
    history: sub.history || [], grantedBy: sub.grantedBy || null, payment, pickups };
};

/**
 * Subscription revenue, from its own ledger account only (never mixed with FBB charges or obligations).
 * Collected = verified fees credited; reversed = any refunds booked against it; net = collected − reversed.
 */
export const subscriptionRevenue = async ({ from, to } = {}) => {
  const range = {};
  if (from) { const d = new Date(from); if (!Number.isNaN(d.getTime())) range.$gte = d; }
  if (to) { const d = new Date(to); if (!Number.isNaN(d.getTime())) range.$lt = d; }
  const match = { account: 'fbb_subscription_collections', ...(Object.keys(range).length ? { createdAt: range } : {}) };
  const toPaise = { $toLong: { $round: [{ $multiply: ['$amount', 100] }, 0] } };
  const [totals] = await SellerLedgerEntry.aggregate([{ $match: match }, { $group: { _id: null,
    collected: { $sum: { $cond: [{ $eq: ['$direction', 'credit'] }, toPaise, 0] } },
    reversed: { $sum: { $cond: [{ $eq: ['$direction', 'debit'] }, toPaise, 0] } },
    payments: { $sum: { $cond: [{ $eq: ['$type', 'fbb_subscription_fee'] }, 1, 0] } } } }]);
  const months = await SellerLedgerEntry.aggregate([{ $match: match },
    { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$createdAt', timezone: 'Asia/Kolkata' } },
      collected: { $sum: { $cond: [{ $eq: ['$direction', 'credit'] }, toPaise, 0] } }, reversed: { $sum: { $cond: [{ $eq: ['$direction', 'debit'] }, toPaise, 0] } }, payments: { $sum: 1 } } },
    { $sort: { _id: -1 } }, { $limit: 24 }]);
  const now = new Date();
  const [active, scheduled, refundRows] = await Promise.all([
    SellerFbbSubscription.countDocuments({ status: 'paid', startsAt: { $lte: now }, expiresAt: { $gt: now } }),
    SellerFbbSubscription.countDocuments({ status: 'paid', startsAt: { $gt: now } }),
    Payment.aggregate([{ $match: { fbbSubscriptionId: { $exists: true }, 'refundObligations.0': { $exists: true } } }, { $unwind: '$refundObligations' },
      { $match: { 'refundObligations.status': { $in: ['pending', 'processing', 'reconciliation_required'] } } }, { $group: { _id: null, count: { $sum: 1 }, paise: { $sum: '$refundObligations.amountPaise' } } }]),
  ]);
  const t = totals || { collected: 0, reversed: 0, payments: 0 };
  return {
    collected: rupees(t.collected), reversed: rupees(t.reversed), net: rupees(Number(t.collected) - Number(t.reversed)), payments: t.payments,
    activeSubscriptions: active, scheduledSubscriptions: scheduled,
    refundObligations: { count: refundRows[0]?.count || 0, amount: rupees(refundRows[0]?.paise || 0) },
    months: months.map((m) => ({ month: m._id, collected: rupees(m.collected), reversed: rupees(m.reversed), net: rupees(Number(m.collected) - Number(m.reversed)), entries: m.payments })),
    note: 'FBB subscription fees only. Storage, packaging and fulfilment charges are reported separately under Charges & billing.',
  };
};

/* ------------------------------------------------------------------ pickup allowance ------------------------- */

/**
 * Use one pickup of the seller's active subscription, inside the caller's transaction. The conditional $inc is
 * the guard: two requests at the same moment can never take more pickups than the package includes.
 */
export const consumePickupAllowance = async ({ sellerId, session, now = new Date() }) => {
  const active = await activeSubscription(sellerId, now, session);
  if (!active) throw httpError(402, 'An active FBB Service Subscription with an available pickup is required to request a pickup.', { code: 'FBB_SUBSCRIPTION_REQUIRED' });
  const hasPickupLeft = { $or: [{ pickupsIncluded: null }, { $expr: { $lt: ['$pickupsUsed', '$pickupsIncluded'] } }] };
  const updated = await SellerFbbSubscription.findOneAndUpdate({
    _id: active._id, status: 'paid', startsAt: { $lte: now }, expiresAt: { $gt: now }, ...hasPickupLeft,
  }, { $inc: { pickupsUsed: 1 } }, { session, returnDocument: 'after' });
  if (updated) return updated;
  // Current package used up: take a pickup from the next paid package that is already bought but not started yet
  // (owner decision 2026-12-08). Its days still start when the current one ends, so the seller loses nothing.
  const fromNext = await SellerFbbSubscription.findOneAndUpdate({
    sellerId, status: 'paid', startsAt: { $gt: now }, expiresAt: { $gt: now }, ...hasPickupLeft,
  }, { $inc: { pickupsUsed: 1 } }, { session, returnDocument: 'after', sort: { startsAt: 1 } });
  if (!fromNext) throw httpError(409, 'You have used every pickup in your current package. Buy a package to request another pickup.', { code: 'FBB_PICKUPS_EXHAUSTED' });
  return fromNext;
};

/** Give one pickup back (an eligible pickup cancelled before collection). The caller guarantees this runs once. */
export const restorePickupAllowance = ({ subscriptionId, session }) => SellerFbbSubscription.updateOne(
  { _id: subscriptionId, pickupsUsed: { $gt: 0 } }, { $inc: { pickupsUsed: -1 } }, { session });
