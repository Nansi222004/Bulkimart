/**
 * Recycle Bin consistency (Phase 1–3 reliability fixes).
 *
 * A delete, restore or permanent delete changes two documents: the record itself and its RecycleBinItem. They are
 * not written in one transaction (the 14 delete handlers, the account lifecycle service with its own transaction,
 * and media-file removal cannot all join one), so every operation follows a recoverable state machine instead:
 *
 *   soft delete       reserve item as `deleting`  -> change record -> item `deleted`
 *   restore           claim item as `restoring`   -> change record -> item `restored`
 *   permanent delete  claim item as `permanently_deleting` -> remove record -> item `permanently_deleted`
 *
 * If a step after the record change fails, the item is never put back to a state that contradicts the record. An
 * item left in a transitional state is settled by `reconcileRecycleBinItem`, which looks at the record itself (the
 * source of truth) and moves the item to the matching final state. It is idempotent and runs on the existing
 * background sweeper and whenever someone acts on a stuck item.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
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

/** How long an operation may hold an item in a transitional state before it is treated as interrupted. */
export const RECYCLE_BIN_STALE_MS = 2 * 60 * 1000;
export const TRANSITIONAL_STATUSES = ['deleting', 'restoring', 'permanently_deleting'];

/** Carries the reserved RecycleBinItem id from the soft-delete wrapper to the per-type delete handler. */
export const softDeleteContext = new AsyncLocalStorage();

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
};

/**
 * The record's real state: 'active', 'deleted' (soft-deleted) or 'missing' (no longer exists).
 * Same "deleted" test as restore uses (legacy archived banners/services count as deleted).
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

/**
 * Moves one item out of a transitional state to the state its record is really in, using only status-conditional
 * updates, so it is safe to run concurrently and repeatedly. Returns the new status, or null when nothing changed.
 *
 * Completing an operation whose record change already happened (soft-deleted / gone / active again) is safe at any
 * time: it is the same final state the operation itself would write. Undoing one (record unchanged) waits until the
 * item is older than `staleMs`, so an operation still in flight is never rolled back under its feet.
 */
export const reconcileRecycleBinItem = async (item, { staleMs = RECYCLE_BIN_STALE_MS, now = Date.now() } = {}) => {
  if (!item || !TRANSITIONAL_STATUSES.includes(item.status)) return null;
  const state = await recordStateOf(item.recordType, item.recordId);
  const completes = (item.status === 'deleting' && state === 'deleted')
    || (item.status === 'permanently_deleting' && state === 'missing')
    || (item.status === 'restoring' && state === 'active');
  const changedAt = new Date(item.updatedAt || item.createdAt || 0).getTime();
  if (!completes && now - changedAt < staleMs) return null;
  const guard = { _id: item._id, status: item.status };
  const at = new Date();

  if (item.status === 'deleting') {
    if (state === 'deleted') {
      // The record was soft-deleted but the item was never finalised: it is a normal Recycle Bin entry.
      await RecycleBinItem.updateOne(guard, { $set: { status: 'deleted' } });
      log('soft delete completed', item);
      return 'deleted';
    }
    // The record was never changed (or no longer exists): the reservation stands for nothing.
    await RecycleBinItem.deleteOne(guard);
    log('unused soft-delete reservation removed', item, `record is ${state}`);
    return 'removed';
  }

  if (item.status === 'permanently_deleting') {
    if (state === 'missing') {
      await RecycleBinItem.updateOne(guard, { $set: { status: 'permanently_deleted', permanentlyDeletedAt: item.permanentlyDeletedAt || at } });
      log('permanent delete completed', item);
      return 'permanently_deleted';
    }
    // The record still exists, so the permanent delete never happened.
    const next = state === 'deleted' ? 'deleted' : 'restored';
    await RecycleBinItem.updateOne(guard, { $set: { status: next } });
    log('interrupted permanent delete rolled back', item, `record is ${state}`);
    return next;
  }

  // restoring
  if (state === 'active') {
    await RecycleBinItem.updateOne(guard, { $set: { status: 'restored', restoredAt: item.restoredAt || at } });
    log('restore completed', item);
    return 'restored';
  }
  if (state === 'deleted') {
    await RecycleBinItem.updateOne(guard, { $set: { status: 'deleted' } });
    log('interrupted restore rolled back', item);
    return 'deleted';
  }
  await RecycleBinItem.updateOne(guard, { $set: { status: 'permanently_deleted', permanentlyDeletedAt: item.permanentlyDeletedAt || at } });
  log('record no longer exists', item);
  return 'permanently_deleted';
};

/** Background pass (existing sweeper): settles items stuck in a transitional state. */
export const reconcileRecycleBinOnce = async ({ staleMs = RECYCLE_BIN_STALE_MS, limit = 50 } = {}) => {
  const cutoff = new Date(Date.now() - staleMs);
  const stuck = await RecycleBinItem.find({ status: { $in: TRANSITIONAL_STATUSES }, updatedAt: { $lte: cutoff } })
    .sort({ updatedAt: 1 }).limit(limit).lean();
  let settled = 0;
  for (const item of stuck) {
    try {
      if (await reconcileRecycleBinItem(item, { staleMs })) settled += 1;
    } catch (err) {
      console.error(`[RECYCLE BIN RECONCILE] failed for item ${item._id}:`, err.message);
    }
  }
  return { checked: stuck.length, settled };
};
