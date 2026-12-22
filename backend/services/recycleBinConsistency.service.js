/**
 * Recycle Bin consistency, operation leases, and recovery queue (Phase 1–3 reliability fixes).
 *
 * Every transitional operation (soft delete, restore, permanent delete) acquires a unique
 * `leaseToken` with `leaseOperation`, `leaseClaimedAt`, and `leaseExpiresAt`. Long-running
 * operations renew their lease via `withLeaseHeartbeat` so recovery never rolls back an
 * active worker, and every completion/release/recovery verifies both `status` and `leaseToken`
 * so a slow worker can never overwrite a newer claim.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Seller from '../models/Seller.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import Product from '../models/Product.js';
import Category from '../models/Category.js';
import Banner from '../models/Banner.js';
import Campaign from '../models/Campaign.js';
import Coupon from '../models/Coupon.js';
import NotificationBroadcast from '../models/NotificationBroadcast.js';
import PromotionPackage from '../models/PromotionPackage.js';
import StorefrontExperience from '../models/StorefrontExperience.js';
import Service from '../models/Service.js';
import TrainingVideo from '../models/TrainingVideo.js';
import RecycleBinItem from '../models/RecycleBinItem.js';
import VehicleCategory from '../models/VehicleCategory.js';
import RiderVehicleType from '../models/RiderVehicleType.js';
import ParcelBookingType from '../models/ParcelBookingType.js';
import { recordDomainAudit } from './auditDiff.service.js';
import { removeByReference } from './media.service.js';

export const RECYCLE_BIN_LEASE_MS = 60 * 1000;
export const RECYCLE_BIN_STALE_MS = RECYCLE_BIN_LEASE_MS;
export const MAX_RECOVERY_ATTEMPTS = 5;
export const TRANSITIONAL_STATUSES = ['deleting', 'restoring', 'permanently_deleting'];

/** Carries the reserved RecycleBinItem id and leaseToken from runSoftDelete to the per-type handler. */
export const softDeleteContext = new AsyncLocalStorage();

const MODULE_FOR_RECORD_TYPE = {
  user: 'customers',
  seller: 'sellers',
  delivery_partner: 'delivery',
  product: 'products',
  review: 'customers',
  category: 'catalog',
  banner: 'marketing',
  campaign: 'marketing',
  coupon: 'marketing',
  broadcast: 'marketing',
  advertising_package: 'advertising',
  storefront_experience: 'marketing',
  service: 'services',
  training_video: 'content',
};

const MODELS = {
  user: User,
  seller: Seller,
  delivery_partner: DeliveryPartner,
  product: Product,
  category: Category,
  banner: Banner,
  campaign: Campaign,
  coupon: Coupon,
  broadcast: NotificationBroadcast,
  advertising_package: PromotionPackage,
  storefront_experience: StorefrontExperience,
  service: Service,
  training_video: TrainingVideo,
  vehicle_category: VehicleCategory,
  rider_vehicle_type: RiderVehicleType,
  parcel_booking_type: ParcelBookingType,
};

export const CLEAR_LEASE_FIELDS = {
  leaseToken: null,
  leaseOperation: null,
  leaseClaimedAt: null,
  leaseExpiresAt: null,
};

export const buildLeaseFields = (operation, ttlMs = RECYCLE_BIN_LEASE_MS, now = new Date()) => ({
  leaseToken: crypto.randomUUID(),
  leaseOperation: operation,
  leaseClaimedAt: now,
  leaseExpiresAt: new Date(now.getTime() + ttlMs),
});

export const isLeaseActive = (item, { staleMs = RECYCLE_BIN_LEASE_MS, now = Date.now() } = {}) => {
  if (!item) return false;
  if (item.leaseExpiresAt) {
    return new Date(item.leaseExpiresAt).getTime() > now;
  }
  const changedAt = new Date(item.updatedAt || item.createdAt || 0).getTime();
  return now - changedAt < staleMs;
};

export const renewOperationLease = async (binItemId, leaseToken, ttlMs = RECYCLE_BIN_LEASE_MS) => {
  if (!binItemId || !leaseToken) return false;
  const res = await RecycleBinItem.updateOne(
    { _id: binItemId, leaseToken, status: { $in: TRANSITIONAL_STATUSES } },
    { $set: { leaseExpiresAt: new Date(Date.now() + ttlMs) } },
  );
  return res.matchedCount === 1;
};

/**
 * Runs `fn` while periodically renewing the item's lease so long-running operations
 * exceeding the base lease TTL are never treated as expired by a recovery worker.
 */
export const withLeaseHeartbeat = async (binItem, fn, { ttlMs = RECYCLE_BIN_LEASE_MS, intervalMs = Math.max(50, Math.floor(ttlMs / 3)) } = {}) => {
  if (!binItem?._id || !binItem?.leaseToken) return fn();
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped) return;
    void renewOperationLease(binItem._id, binItem.leaseToken, ttlMs).catch(() => {});
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    return await fn();
  } finally {
    stopped = true;
    clearInterval(timer);
  }
};

/**
 * The record's real state: 'active', 'deleted' (soft-deleted) or 'missing' (no longer exists).
 */
export const recordStateOf = async (recordType, recordId) => {
  const id = new mongoose.Types.ObjectId(String(recordId));
  if (recordType === 'review') {
    const product = await Product.findOne({ 'ratings.reviews._id': id }).select({ 'ratings.reviews.$': 1 }).lean();
    const review = product?.ratings?.reviews?.[0];
    if (!review) return 'missing';
    return review.isDeleted ? 'deleted' : 'active';
  }
  const Model = MODELS[recordType];
  if (!Model) throw new Error(`Unsupported record type: ${recordType}`);
  const doc = await Model.findById(id).select('isDeleted isArchived status').lean();
  if (!doc) return 'missing';
  const deleted = doc.isDeleted === true
    || (recordType === 'banner' && doc.isArchived === true)
    || (recordType === 'service' && doc.status === 'archived');
  return deleted ? 'deleted' : 'active';
};

const log = (message, item, extra = '') => console.warn(
  `[RECYCLE BIN RECONCILE] ${message}: ${item.recordType} ${item.recordId} (item ${item._id})${extra ? ` — ${extra}` : ''}`,
);

const writeRecoveryAudit = async ({ item, action, outcome = 'success', detail, errorMessage = undefined }) => {
  const mod = item.module || MODULE_FOR_RECORD_TYPE[item.recordType] || 'access';
  await recordDomainAudit({
    source: 'system',
    category: 'approval',
    action,
    module: mod,
    recordType: item.recordType,
    recordId: String(item.recordId),
    recordName: item.recordName || String(item.recordId),
    outcome,
    status: outcome === 'failed' ? 500 : 200,
    requestId: item.leaseToken ? `recovery:${item.leaseToken}` : undefined,
    errorMessage,
    detail,
  });
};

/**
 * Moves one item out of a transitional state to the state its record is really in, verifying
 * both `status` and `leaseToken` so concurrent recovery workers or a newer operation claim
 * never collide or overwrite each other.
 */
export const reconcileRecycleBinItem = async (item, { staleMs = RECYCLE_BIN_LEASE_MS, now = Date.now(), force = false } = {}) => {
  if (!item || !TRANSITIONAL_STATUSES.includes(item.status)) return null;

  // Never interrupt an operation holding a valid active lease.
  if (!force && isLeaseActive(item, { staleMs, now })) return null;

  const state = await recordStateOf(item.recordType, item.recordId);
  const guard = {
    _id: item._id,
    status: item.status,
    leaseToken: item.leaseToken ?? null,
  };
  const at = new Date(now);

  if (item.status === 'deleting') {
    if (state === 'deleted') {
      const res = await RecycleBinItem.updateOne(guard, { $set: { status: 'deleted', ...CLEAR_LEASE_FIELDS } });
      if (res.matchedCount !== 1) return null;
      log('soft delete completed', item);
      await writeRecoveryAudit({
        item,
        action: 'recycle_bin.recovery_completed',
        detail: `System recovery completed interrupted soft delete for ${item.recordType} (${item.recordId}).`,
      });
      return 'deleted';
    }
    const res = await RecycleBinItem.deleteOne(guard);
    if (res.deletedCount !== 1) return null;
    log('unused soft-delete reservation removed', item, `record is ${state}`);
    await writeRecoveryAudit({
      item,
      action: 'recycle_bin.recovery_rolled_back',
      detail: `System recovery removed unused soft-delete reservation for ${item.recordType} (${item.recordId}); record is ${state}.`,
    });
    return 'removed';
  }

  if (item.status === 'permanently_deleting') {
    if (state === 'missing') {
      const res = await RecycleBinItem.updateOne(guard, {
        $set: { status: 'permanently_deleted', permanentlyDeletedAt: item.permanentlyDeletedAt || at, ...CLEAR_LEASE_FIELDS },
      });
      if (res.matchedCount !== 1) return null;
      log('permanent delete completed', item);
      await writeRecoveryAudit({
        item,
        action: 'recycle_bin.recovery_completed',
        detail: `System recovery completed interrupted permanent delete for ${item.recordType} (${item.recordId}).`,
      });
      return 'permanently_deleted';
    }
    const next = state === 'deleted' ? 'deleted' : 'restored';
    const res = await RecycleBinItem.updateOne(guard, { $set: { status: next, ...CLEAR_LEASE_FIELDS } });
    if (res.matchedCount !== 1) return null;
    log('interrupted permanent delete rolled back', item, `record is ${state}`);
    await writeRecoveryAudit({
      item,
      action: 'recycle_bin.recovery_rolled_back',
      detail: `System recovery rolled back interrupted permanent delete for ${item.recordType} (${item.recordId}) to ${next}.`,
    });
    return next;
  }

  // restoring
  if (state === 'active') {
    const res = await RecycleBinItem.updateOne(guard, {
      $set: { status: 'restored', restoredAt: item.restoredAt || at, ...CLEAR_LEASE_FIELDS },
    });
    if (res.matchedCount !== 1) return null;
    log('restore completed', item);
    await writeRecoveryAudit({
      item,
      action: 'recycle_bin.recovery_completed',
      detail: `System recovery completed interrupted restore for ${item.recordType} (${item.recordId}).`,
    });
    return 'restored';
  }
  if (state === 'deleted') {
    const res = await RecycleBinItem.updateOne(guard, { $set: { status: 'deleted', ...CLEAR_LEASE_FIELDS } });
    if (res.matchedCount !== 1) return null;
    log('interrupted restore rolled back', item);
    await writeRecoveryAudit({
      item,
      action: 'recycle_bin.recovery_rolled_back',
      detail: `System recovery rolled back interrupted restore for ${item.recordType} (${item.recordId}) to deleted.`,
    });
    return 'deleted';
  }
  const res = await RecycleBinItem.updateOne(guard, {
    $set: { status: 'permanently_deleted', permanentlyDeletedAt: item.permanentlyDeletedAt || at, ...CLEAR_LEASE_FIELDS },
  });
  if (res.matchedCount !== 1) return null;
  log('record no longer exists', item);
  await writeRecoveryAudit({
    item,
    action: 'recycle_bin.recovery_completed',
    detail: `System recovery marked ${item.recordType} (${item.recordId}) as permanently_deleted because the record no longer exists.`,
  });
  return 'permanently_deleted';
};

/**
 * Retries deferred file cleanups (e.g. uploaded training videos whose DB record was already deleted
 * when file removal failed). Claims each cleanup atomically with a token so concurrent workers
 * never run duplicate deletions.
 */
export const processPendingFileCleanups = async ({ limit = 20, maxAttempts = MAX_RECOVERY_ATTEMPTS } = {}) => {
  const candidates = await RecycleBinItem.find({
    status: 'permanently_deleted',
    'pendingFileCleanup.ref': { $exists: true, $ne: null },
    'pendingFileCleanup.exhausted': { $ne: true },
  }).sort({ 'pendingFileCleanup.lastAttemptAt': 1, updatedAt: 1 }).limit(limit).lean();

  let cleaned = 0;
  let failed = 0;
  for (const item of candidates) {
    const ref = item.pendingFileCleanup?.ref;
    if (!ref) continue;
    const token = crypto.randomUUID();
    const claimed = await RecycleBinItem.findOneAndUpdate(
      {
        _id: item._id,
        'pendingFileCleanup.ref': ref,
        'pendingFileCleanup.processingToken': null,
      },
      { $set: { 'pendingFileCleanup.processingToken': token } },
      { returnDocument: 'after' },
    );
    if (!claimed) continue;

    try {
      await removeByReference(ref);
      await RecycleBinItem.updateOne(
        { _id: item._id, 'pendingFileCleanup.processingToken': token },
        { $set: { pendingFileCleanup: null } },
      );
      await writeRecoveryAudit({
        item,
        action: 'recycle_bin.file_cleanup_completed',
        detail: `System recovery removed deferred media file (${ref}) for permanently deleted ${item.recordType} (${item.recordId}).`,
      });
      cleaned += 1;
    } catch (err) {
      const nextAttempts = Number(claimed.pendingFileCleanup?.attempts || 0) + 1;
      const exhausted = nextAttempts >= maxAttempts;
      await RecycleBinItem.updateOne(
        { _id: item._id, 'pendingFileCleanup.processingToken': token },
        {
          $set: {
            'pendingFileCleanup.processingToken': null,
            'pendingFileCleanup.attempts': nextAttempts,
            'pendingFileCleanup.lastAttemptAt': new Date(),
            'pendingFileCleanup.lastError': String(err?.message || 'File cleanup failed').slice(0, 300),
            'pendingFileCleanup.exhausted': exhausted,
          },
        },
      );
      await writeRecoveryAudit({
        item,
        action: 'recycle_bin.file_cleanup_failed',
        outcome: 'failed',
        errorMessage: err?.message || 'File cleanup failed',
        detail: `Deferred file cleanup failed (attempt ${nextAttempts}/${maxAttempts}) for ${item.recordType} (${item.recordId}): ${err?.message || 'File cleanup failed'}`,
      });
      failed += 1;
    }
  }
  return { checked: candidates.length, cleaned, failed };
};

/**
 * Background recovery pass: settles items with expired leases in safe order (least-recently-tried first)
 * with bounded retries so a repeatedly failing entry cannot block the rest of the queue.
 */
export const reconcileRecycleBinOnce = async ({ staleMs = RECYCLE_BIN_LEASE_MS, limit = 50, maxAttempts = MAX_RECOVERY_ATTEMPTS, now = Date.now() } = {}) => {
  const nowDate = new Date(now);
  const legacyCutoff = new Date(now - staleMs);
  const stuck = await RecycleBinItem.find({
    status: { $in: TRANSITIONAL_STATUSES },
    recoveryExhausted: { $ne: true },
    $or: [
      { leaseExpiresAt: { $lte: nowDate } },
      { leaseExpiresAt: null, updatedAt: { $lte: legacyCutoff } },
    ],
  }).sort({ lastRecoveryAt: 1, updatedAt: 1 }).limit(limit).lean();

  let settled = 0;
  let failed = 0;
  for (const item of stuck) {
    try {
      if (await reconcileRecycleBinItem(item, { staleMs, now })) settled += 1;
    } catch (err) {
      failed += 1;
      const nextAttempts = Number(item.recoveryAttempts || 0) + 1;
      const exhausted = nextAttempts >= maxAttempts;
      const res = await RecycleBinItem.updateOne(
        { _id: item._id, status: item.status, leaseToken: item.leaseToken ?? null },
        {
          $set: {
            recoveryAttempts: nextAttempts,
            lastRecoveryAt: new Date(now),
            lastRecoveryError: String(err?.message || 'Recovery failed').slice(0, 300),
            recoveryExhausted: exhausted,
          },
        },
      );
      if (res.matchedCount === 1) {
        await writeRecoveryAudit({
          item,
          action: 'recycle_bin.recovery_failed',
          outcome: 'failed',
          errorMessage: err?.message || 'Recovery failed',
          detail: `System recovery failed (attempt ${nextAttempts}/${maxAttempts}) for ${item.recordType} (${item.recordId}): ${err?.message || 'Recovery failed'}`,
        });
      }
      console.error(`[RECYCLE BIN RECONCILE] failed for item ${item._id}:`, err.message);
    }
  }

  const fileCleanup = await processPendingFileCleanups({ limit, maxAttempts });
  return { checked: stuck.length, settled, failed, fileCleanup };
};
