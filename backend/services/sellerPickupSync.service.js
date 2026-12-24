import { createHash, randomUUID } from 'node:crypto';
import Seller from '../models/Seller.js';
import User from '../models/User.js';
import { VENDOR_STATUS } from '../constants/enums.js';
import { getShiprocketCapabilities, listPickupLocations, addPickupLocation } from './shiprocket.service.js';
import { notifyAllAdmins, notifySeller, NOTIFICATION_EVENT } from './notification.service.js';
import { pickupRowActive, pickupRowPhoneVerified } from '../utils/shiprocketPickup.js';

// Shiprocket activates a new pickup only after its phone number is verified in the Shiprocket panel.
// Until then the pickup is re-checked (a read, never another create): every 10 minutes for the first 2 hours, when
// verification normally happens, then hourly, for 7 days. The seller can also ask for a check at any time.
const VERIFICATION_RECHECK_SOON_MS = 10 * 60 * 1000;
const VERIFICATION_SOON_WINDOW_MS = 2 * 60 * 60 * 1000;
const VERIFICATION_RECHECK_MS = 60 * 60 * 1000;
const VERIFICATION_MANUAL_GAP_MS = 30 * 1000;
const VERIFICATION_WAIT_MS = 7 * 24 * 60 * 60 * 1000;

const text = value => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
const equal = (a, b) => text(String(a ?? '')).toLowerCase() === text(String(b ?? '')).toLowerCase();
const phone = value => String(value || '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
// Sellers usually register without an email, but Shiprocket requires one on a pickup address. Then the platform's
// own address is used: SHIPROCKET_PICKUP_EMAIL if set, else the Shiprocket account email. It is only the contact
// on the pickup record, never shown to customers.
const platformPickupEmail = () => text(process.env.SHIPROCKET_PICKUP_EMAIL || process.env.SHIPROCKET_EMAIL || '');
// The verification mode a pickup must have been registered under to count in the current Shiprocket mode.
const currentVerificationMode = () => (process.env.SHIPROCKET_MODE === 'live' ? 'provider' : process.env.SHIPROCKET_MODE);
export function pickupDefinition(seller, user) {
  const store = seller.storeDetails || {};
  const payload = { name: text(store.name || seller.businessName), email: text(store.email || user?.email || platformPickupEmail()).toLowerCase(), phone: phone(store.phone || user?.phone),
    address: text(store.address), city: text(store.city), state: text(store.state), pin_code: text(store.pincode), country: 'India' };
  let error;
  if (payload.name.length < 2 || payload.name.length > 100) error = 'Provide a store/contact name of 2–100 characters.';
  else if (payload.address.length < 10 || payload.address.length > 80) error = 'Pickup street address must be 10–80 characters. Correct the store address.';
  else if (!payload.city || payload.city.length > 80 || !payload.state || payload.state.length > 80 || !/^[1-9]\d{5}$/.test(payload.pin_code)) error = 'Provide a valid pickup city, state and six-digit postal code.';
  else if (!/^[6-9]\d{9}$/.test(payload.phone)) error = 'Provide a valid ten-digit store contact phone.';
  else if (payload.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) error = 'Add a valid pickup contact email in the store profile.';
  if (Object.values(payload).some(value => /[\x00-\x1f<>]/.test(value))) error = 'Remove unsupported characters from pickup contact/address fields.';
  const fingerprint = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const locationName = `BM${String(seller._id)}${fingerprint.slice(0, 10)}`;
  return { payload: { ...payload, pickup_location: locationName }, fingerprint, locationName, error };
}
export const pickupMatches = (row, payload) => ['pickup_location', 'name', 'email', 'address', 'city', 'state', 'country', 'pin_code'].every(key => equal(row[key], payload[key])) && phone(row.phone) === payload.phone;
export const pickupUsable = row => row?.id != null && pickupRowActive(row) && pickupRowPhoneVerified(row) && row.is_active !== false && row.is_active !== 0;
export function pickupReadyForShipping(seller, user) {
  if (!seller.pickupSync?.status) return true; // Legacy admin links still undergo provider verification.
  const definition = pickupDefinition(seller, user);
  return !definition.error && seller.pickupSync.status === 'registered' && Boolean(seller.pickupSync.providerId)
    && seller.pickupSync.fingerprint === definition.fingerprint && seller.pickupSync.locationName === seller.thirdPartyFulfillment?.shiprocketPickupLocation
    && seller.pickupSync.verificationMode === currentVerificationMode();
}

export async function queueSellerPickupSync(sellerId, { retry = false } = {}) {
  const seller = await Seller.findById(sellerId).lean();
  if (!seller) return null;
  const user = await User.findById(seller.userId).select('email phone isActive roles').lean();
  const definition = pickupDefinition(seller, user);
  if (!user?.isActive || !user.roles?.includes('seller') || ['rejected', 'suspended'].includes(seller.status)) definition.error = 'An active eligible seller account is required for pickup registration.';
  const previous = seller.pickupSync || {};
  if (previous.fingerprint === definition.fingerprint && (!retry || ['syncing','pending'].includes(previous.status))) return previous;
  if (retry && previous.nextAttemptAt && new Date(previous.nextAttemptAt) > new Date() && previous.fingerprint === definition.fingerprint) return previous;
  const changed = previous.fingerprint !== definition.fingerprint;
  const priorIntent = (previous.history || []).find(entry => entry.fingerprint === definition.fingerprint && entry.createStartedAt)?.createStartedAt;
  const update = { $set: {
    'pickupSync.status': definition.error ? 'needs_attention' : 'pending',
    'pickupSync.fingerprint': definition.fingerprint, 'pickupSync.locationName': definition.locationName,
    'pickupSync.attempts': 0, 'pickupSync.nextAttemptAt': new Date(), 'pickupSync.lastError': definition.error || null,
    'pickupSync.leaseUntil': null, 'pickupSync.operationId': null,
    ...(changed ? { 'pickupSync.verificationWaitSince': null, 'pickupSync.createStartedAt': priorIntent || null, 'pickupSync.providerId': null, 'pickupSync.registeredAt': null } : {}),
  } };
  const oldName = previous.locationName || seller.thirdPartyFulfillment?.shiprocketPickupLocation;
  if (changed && oldName) update.$push = { 'pickupSync.history': { locationName: oldName, providerId: previous.providerId, fingerprint: previous.fingerprint, createStartedAt: previous.createStartedAt, changedAt: new Date() } };
  // Do not enqueue an obsolete address if another profile save won this race.
  const saved = await Seller.findOneAndUpdate({ _id: seller._id, storeDetails: seller.storeDetails,
    ...(previous.fingerprint ? { 'pickupSync.fingerprint': previous.fingerprint } : { 'pickupSync.fingerprint': { $exists: false } }) }, update, { returnDocument: 'after' });
  return saved?.pickupSync || null;
}

/** Created at Shiprocket and only waiting for its phone number to be verified there. */
const awaitingVerification = state => state?.status === 'pending' && Boolean(state.verificationWaitSince);

/**
 * The seller pressed "Check verification now": ask Shiprocket immediately instead of waiting for the next sweep.
 * At most one check per VERIFICATION_MANUAL_GAP_MS (the update is the claim); it only reads, never creates.
 */
export async function recheckPickupVerification(sellerId) {
  const now = new Date();
  const claimed = await Seller.findOneAndUpdate({ _id: sellerId, 'pickupSync.status': 'pending', 'pickupSync.verificationWaitSince': { $ne: null },
    $or: [{ 'pickupSync.verificationCheckedAt': null }, { 'pickupSync.verificationCheckedAt': { $lte: new Date(now.getTime() - VERIFICATION_MANUAL_GAP_MS) } }] },
  { $set: { 'pickupSync.nextAttemptAt': now, 'pickupSync.verificationCheckedAt': now } }, { returnDocument: 'after' });
  if (claimed) await syncSellerPickup(sellerId);
  return Boolean(claimed);
}

/**
 * Owner decision 2026-12-24: verifying the pickup phone in the Shiprocket panel is the admin's approval, so Shiprocket
 * turns on by itself for an approved seller whose pickup is registered and verified. An admin who turned it off for
 * this seller wins. The update is the claim, so the seller is told once.
 */
const readyToEnable = () => ({ status: VENDOR_STATUS.APPROVED, isDeleted: { $ne: true }, 'pickupSync.status': 'registered',
  'pickupSync.locationName': { $type: 'string', $ne: '' }, 'pickupSync.verificationMode': currentVerificationMode(),
  'thirdPartyFulfillment.enabled': { $ne: true }, 'thirdPartyFulfillment.disabledByAdmin': { $ne: true } });
export async function enableVerifiedShipping(sellerId) {
  const enabled = await Seller.findOneAndUpdate({ _id: sellerId, ...readyToEnable() },
    [{ $set: { 'thirdPartyFulfillment.enabled': true, 'thirdPartyFulfillment.autoEnabledAt': '$$NOW', 'thirdPartyFulfillment.shiprocketPickupLocation': '$pickupSync.locationName' } }],
    { returnDocument: 'after', updatePipeline: true });
  if (!enabled) return false;
  Promise.resolve(notifySeller(sellerId, { event: NOTIFICATION_EVENT.SYSTEM, title: 'Shiprocket is ready',
    message: 'Your pickup address is verified. You can now send Shop All orders by Shiprocket courier.', route: '/seller/profile' })).catch(() => {});
  return true;
}
/** Sellers approved after their pickup was verified, or verified before this rule existed. */
async function enableWaitingSellers() {
  const rows = await Seller.find(readyToEnable()).select('_id').limit(20).lean();
  for (const { _id } of rows) await enableVerifiedShipping(_id);
}

export async function syncSellerPickup(sellerId) {
  const operationId = randomUUID();
  const now = new Date();
  const seller = await Seller.findOneAndUpdate({ _id: sellerId, 'pickupSync.attempts': { $lt: 5 },
    $or: [{ 'pickupSync.status': 'pending', 'pickupSync.nextAttemptAt': { $lte: now } }, { 'pickupSync.status': 'syncing', 'pickupSync.leaseUntil': { $lte: now } }] },
  { $set: { 'pickupSync.status': 'syncing', 'pickupSync.operationId': operationId, 'pickupSync.leaseUntil': new Date(Date.now() + 90000) }, $inc: { 'pickupSync.attempts': 1 } }, { returnDocument: 'after' });
  if (!seller) return;
  const owner = { _id: seller._id, 'pickupSync.status': 'syncing', 'pickupSync.operationId': operationId, 'pickupSync.fingerprint': seller.pickupSync.fingerprint };
  const user = await User.findById(seller.userId).select('email phone isActive roles').lean();
  const definition = pickupDefinition(seller, user);
  if (!user?.isActive || !user.roles?.includes('seller') || ['rejected', 'suspended'].includes(seller.status)) definition.error = 'An active eligible seller account is required for pickup registration.';
  let safeError = 'Shiprocket pickup synchronization is unavailable. Retry later.';
  let permanent = false;
  let created = false;
  try {
    if (definition.fingerprint !== seller.pickupSync.fingerprint) { await queueSellerPickupSync(seller._id); return; }
    if (definition.error) { safeError = definition.error; permanent = true; throw new Error(); }
    if (!getShiprocketCapabilities().configured) { safeError = 'Shiprocket is not configured. Contact platform support.'; throw new Error(); }
    let rows = await listPickupLocations();
    let row = rows.find(entry => entry.pickup_location === definition.locationName);
    if (!row) {
      // Only consider references already associated with this seller by the
      // platform. Never adopt another account's matching-looking address.
      const ownedNames = [seller.thirdPartyFulfillment?.shiprocketPickupLocation, ...(seller.pickupSync.history || []).map(entry => entry.locationName)].filter(Boolean);
      row = rows.find(entry => ownedNames.includes(entry.pickup_location) && pickupMatches(entry, { ...definition.payload, pickup_location: entry.pickup_location }));
    }
    if (!row && !seller.pickupSync.createStartedAt) {
      // Persist intent before the remote request. Unknown outcomes reconcile
      // by deterministic name only; they never blindly repeat POST addpickup.
      const intent = await Seller.updateOne(owner, { $set: { 'pickupSync.createStartedAt': new Date() } });
      if (intent.matchedCount !== 1) return;
      safeError = 'Pickup creation acknowledgement is unconfirmed. Retry reconciles the saved provider reference without creating a duplicate.';
      await addPickupLocation(definition.payload);
      created = true;
      rows = await listPickupLocations(); row = rows.find(entry => entry.pickup_location === definition.locationName);
    }
    if (!row) { safeError = 'Pickup creation outcome is unconfirmed. Reconciliation will check the provider; do not create another location manually.'; throw new Error(); }
    if (!pickupMatches(row, { ...definition.payload, pickup_location: row.pickup_location })) { safeError = 'Provider pickup details do not match this store. Contact platform support.'; permanent = true; throw new Error(); }
    if (!pickupUsable(row)) {
      const waitingSince = new Date(seller.pickupSync.verificationWaitSince || now).getTime();
      const waited = Date.now() - waitingSince;
      if (waited < VERIFICATION_WAIT_MS) {
        // Not a failure: keep re-checking so shipping becomes available by itself once the phone is verified.
        await Seller.updateOne(owner, { $set: { 'pickupSync.status': 'pending', 'pickupSync.leaseUntil': null,
          'pickupSync.verificationWaitSince': seller.pickupSync.verificationWaitSince || now,
          'pickupSync.lastError': 'Waiting for Shiprocket to verify the pickup phone number. This is checked automatically; once the number is verified you can also check it now.',
          'pickupSync.verificationCheckedAt': new Date(),
          'pickupSync.nextAttemptAt': new Date(Date.now() + (waited < VERIFICATION_SOON_WINDOW_MS ? VERIFICATION_RECHECK_SOON_MS : VERIFICATION_RECHECK_MS)) }, $inc: { 'pickupSync.attempts': -1 } });
        if (created) notifyAllAdmins({ event: NOTIFICATION_EVENT.SYSTEM, title: 'Verify a Shiprocket pickup address',
          message: `${definition.payload.name}'s pickup address (${row.pickup_location}) was added to Shiprocket. Verify its phone number in the Shiprocket panel ; Shiprocket then turns on for this seller automatically.`,
          metadata: { sellerId: String(seller._id) }, route: `/admin/sellers?seller=${seller._id}` }).catch(() => {});
        return;
      }
      safeError = 'Shiprocket still has not verified this pickup phone number after 7 days. Verify it in the Shiprocket panel, then retry from the store profile.'; permanent = true; throw new Error();
    }
    await Seller.updateOne({ ...owner, storeDetails: seller.storeDetails.toObject?.() || seller.storeDetails }, { $set: {
      'pickupSync.status': 'registered', 'pickupSync.locationName': row.pickup_location, 'pickupSync.providerId': String(row.id), 'pickupSync.registeredAt': new Date(),
      'pickupSync.createStartedAt': seller.pickupSync.createStartedAt || new Date(),
      'pickupSync.lastError': null, 'pickupSync.leaseUntil': null, 'pickupSync.verificationMode': currentVerificationMode(),
      'thirdPartyFulfillment.shiprocketPickupLocation': row.pickup_location, 'pickupSync.verificationWaitSince': null,
    } });
    await enableVerifiedShipping(seller._id);
  } catch {
    const attempts = seller.pickupSync.attempts;
    await Seller.updateOne(owner, { $set: { 'pickupSync.status': permanent ? 'needs_attention' : attempts >= 5 ? 'failed' : 'pending',
      'pickupSync.lastError': safeError, 'pickupSync.leaseUntil': null, 'pickupSync.nextAttemptAt': new Date(Date.now() + Math.min(3600000, 60000 * 2 ** (attempts - 1))) } });
  }
}

/**
 * A pickup "registered" under another Shiprocket mode (for example mock, before the account went live) does not
 * exist in this Shiprocket account, and its saved create-intent would stop a retry from ever creating it. Queue it
 * again from scratch so the sync creates it here, without waiting for the seller to edit the store.
 */
async function requeueOtherModePickups() {
  const mode = currentVerificationMode();
  const stale = await Seller.find({ 'pickupSync.status': 'registered', 'pickupSync.verificationMode': { $ne: mode } }).select('_id').limit(20).lean();
  for (const { _id } of stale) {
    await Seller.updateOne({ _id, 'pickupSync.status': 'registered', 'pickupSync.verificationMode': { $ne: mode } }, { $set: {
      'pickupSync.status': 'pending', 'pickupSync.attempts': 0, 'pickupSync.nextAttemptAt': new Date(), 'pickupSync.lastError': null,
      'pickupSync.providerId': null, 'pickupSync.registeredAt': null, 'pickupSync.createStartedAt': null, 'pickupSync.verificationMode': null,
      'pickupSync.verificationWaitSince': null, 'pickupSync.leaseUntil': null, 'pickupSync.operationId': null,
    } });
  }
}

/**
 * Pickups held back by a detail that has since become valid (today: a missing email, now filled from the platform
 * address) are re-evaluated. queueSellerPickupSync only acts when the pickup details actually changed, so a seller
 * whose address is still invalid stays as it is.
 */
async function requeueFixedNeedsAttention() {
  const rows = await Seller.find({ 'pickupSync.status': 'needs_attention' }).select('_id').limit(20).lean();
  for (const { _id } of rows) await queueSellerPickupSync(_id).catch(() => {});
}

let running = false;
export async function sweepSellerPickupSync() {
  if (running) return;
  running = true;
  try {
    if (getShiprocketCapabilities().configured) { await requeueOtherModePickups(); await requeueFixedNeedsAttention(); }
    await Seller.updateMany({ 'pickupSync.status': 'syncing', 'pickupSync.attempts': { $gte: 5 }, 'pickupSync.leaseUntil': { $lte: new Date() } }, { $set: { 'pickupSync.status': 'failed', 'pickupSync.lastError': 'Interrupted synchronization exhausted retries. Retry reconciliation from the profile.', 'pickupSync.leaseUntil': null } });
    const due = await Seller.find({ $or: [{ 'pickupSync.status': 'pending', 'pickupSync.nextAttemptAt': { $lte: new Date() } }, { 'pickupSync.status': 'syncing', 'pickupSync.leaseUntil': { $lte: new Date() } }] }).select('_id').limit(5).lean();
    for (const seller of due) await syncSellerPickup(seller._id);
    await enableWaitingSellers();
  } finally { running = false; }
}

export function pickupStatus(seller, user) {
  const state = seller.pickupSync;
  if (user && state?.status === 'registered' && !pickupReadyForShipping(seller, user)) return { status: 'needs_attention', message: 'Pickup details changed or verification is stale. Retry synchronization.', shippingApproved: Boolean(seller.thirdPartyFulfillment?.enabled) };
  return { status: state?.status || 'needs_attention', message: state?.lastError || (!state?.status ? 'Pickup has not been synchronized. Register the saved store address.' : null),
    canCheckNow: awaitingVerification(state),
    locationName: state?.status === 'registered' ? state.locationName : null, nextAttemptAt: state?.nextAttemptAt, registeredAt: state?.registeredAt,
    shippingApproved: Boolean(seller.thirdPartyFulfillment?.enabled), verificationMode: state?.verificationMode };
}
