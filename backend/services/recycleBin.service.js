import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import User from '../models/User.js';
import Seller from '../models/Seller.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import Product from '../models/Product.js';
import Category from '../models/Category.js';
import Banner from '../models/Banner.js';
import Campaign from '../models/Campaign.js';
import CampaignParticipation from '../models/CampaignParticipation.js';
import Coupon from '../models/Coupon.js';
import CouponRedemption from '../models/CouponRedemption.js';
import NotificationBroadcast from '../models/NotificationBroadcast.js';
import PromotionPackage from '../models/PromotionPackage.js';
import SellerPromotion from '../models/SellerPromotion.js';
import StorefrontExperience from '../models/StorefrontExperience.js';
import Service from '../models/Service.js';
import ServiceApplication from '../models/ServiceApplication.js';
import TrainingVideo from '../models/TrainingVideo.js';
import Order from '../models/Order.js';
import Payment from '../models/Payment.js';
import Return from '../models/Return.js';
import Delivery from '../models/Delivery.js';
import SellerPayout from '../models/SellerPayout.js';
import DeliveryPayout from '../models/DeliveryPayout.js';
import WalletLedger from '../models/WalletLedger.js';
import SellerLedgerEntry from '../models/SellerLedgerEntry.js';
import RecycleBinItem from '../models/RecycleBinItem.js';
import { findUsedSkus } from './variantSku.service.js';
import VehicleCategory from '../models/VehicleCategory.js';
import RiderVehicleType from '../models/RiderVehicleType.js';
import { restoreVehicleRecord, vehicleRecordDependencies } from './vehicleCatalog.service.js';
import ParcelBookingType from '../models/ParcelBookingType.js';
import { restoreBookingType, bookingTypeDependencies } from './parcelBookingTypes.service.js';
import { ADMIN_MODULES, isSuperAdmin } from '../constants/adminPermissions.js';
import { effectiveAccess, canDo } from './adminRbac.service.js';
import { executeAccountAction } from './accountLifecycle.service.js';
import { applyApprovedRatings } from './productRatings.service.js';
import { removeByReference } from './media.service.js';
import { httpError } from '../utils/response.js';
import { recordDomainAudit } from './auditDiff.service.js';
import { countActiveSuperAdmins, isRecordOperationRequired } from './recordDeleteApproval.service.js';
import {
  recordStateOf,
  reconcileRecycleBinItem,
  buildLeaseFields,
  CLEAR_LEASE_FIELDS,
  isLeaseActive,
  withLeaseHeartbeat,
} from './recycleBinConsistency.service.js';

const oid = (value, label = 'record') => {
  if (!mongoose.isValidObjectId(value)) throw httpError(400, `Invalid ${label} id`);
  return new mongoose.Types.ObjectId(String(value));
};

const escapeRegex = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const MODEL_FOR_TYPE = {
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

export const MODULE_FOR_TYPE = {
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
  vehicle_category: 'parcels',
  rider_vehicle_type: 'parcels',
  parcel_booking_type: 'parcels',
};

export const upsertRecycleBinEntry = async ({
  recordType,
  recordId,
  module,
  recordName,
  recordRef,
  deletedBy,
  deletedAt = new Date(),
  deleteReason = '',
  deleteRequestId = null,
  approvedBy = null,
  approvedAt = null,
  soleSuperAdmin = false,
  snapshot = null,
}) => {
  const id = oid(recordId, recordType);
  await RecycleBinItem.findOneAndUpdate(
    { recordType, recordId: id, status: 'deleted' },
    {
      $set: {
        module,
        recordName: String(recordName || ''),
        recordRef: String(recordRef || ''),
        status: 'deleted',
        deletedBy: deletedBy || null,
        deletedAt,
        deleteReason: String(deleteReason || ''),
        deleteRequestId: deleteRequestId || null,
        approvedBy: approvedBy || null,
        approvedAt: approvedAt || null,
        soleSuperAdmin: Boolean(soleSuperAdmin),
        snapshot: snapshot || null,
      },
    },
    { upsert: true, returnDocument: 'after' },
  );
};

export const checkRestoreConflicts = async (recordType, doc, snapshot = null) => {
  const id = doc._id;
  if (recordType === 'user') {
    if (doc.phone) {
      const clash = await User.exists({ _id: { $ne: id }, phone: doc.phone, isDeleted: { $ne: true } });
      if (clash) throw httpError(409, `Cannot restore customer: an active user already uses phone "${doc.phone}".`, { code: 'RESTORE_CONFLICT', field: 'phone' });
    }
    if (doc.email) {
      const clash = await User.exists({ _id: { $ne: id }, email: doc.email, isDeleted: { $ne: true } });
      if (clash) throw httpError(409, `Cannot restore customer: an active user already uses email "${doc.email}".`, { code: 'RESTORE_CONFLICT', field: 'email' });
    }
  } else if (recordType === 'seller') {
    if (doc.userId) {
      const clash = await Seller.exists({ _id: { $ne: id }, userId: doc.userId, isDeleted: { $ne: true } });
      if (clash) throw httpError(409, 'Cannot restore seller: this user already has an active seller profile.', { code: 'RESTORE_CONFLICT', field: 'userId' });
    }
    if (doc.email) {
      const clash = await Seller.exists({ _id: { $ne: id }, email: doc.email, isDeleted: { $ne: true } });
      if (clash) throw httpError(409, `Cannot restore seller: an active seller already uses email "${doc.email}".`, { code: 'RESTORE_CONFLICT', field: 'email' });
    }
  } else if (recordType === 'delivery_partner') {
    if (doc.userId) {
      const clash = await DeliveryPartner.exists({ _id: { $ne: id }, userId: doc.userId, isDeleted: { $ne: true } });
      if (clash) throw httpError(409, 'Cannot restore delivery partner: this user already has an active rider profile.', { code: 'RESTORE_CONFLICT', field: 'userId' });
    }
  } else if (recordType === 'product') {
    if (doc.sku) {
      const clash = await Product.exists({ _id: { $ne: id }, sku: doc.sku, isDeleted: { $ne: true } });
      if (clash) throw httpError(409, `Cannot restore product: an active product already uses SKU "${doc.sku}".`, { code: 'RESTORE_CONFLICT', field: 'sku' });
    }
    // The seller may have reused one of this product's SKU IDs while it was in the Recycle Bin.
    const variantSkus = (doc.variants || []).map((v) => v.sku).filter(Boolean);
    if (variantSkus.length && doc.sellerId) {
      const used = await findUsedSkus(variantSkus, { sellerId: doc.sellerId, productId: id });
      const [sku, name] = used.entries().next().value || [];
      if (sku) throw httpError(409, `Cannot restore product: SKU ID "${sku}" is now used on this seller's product "${name}".`, { code: 'RESTORE_CONFLICT', field: 'sku' });
    }
    if (doc.slug) {
      const clash = await Product.exists({ _id: { $ne: id }, slug: doc.slug, isDeleted: { $ne: true } });
      if (clash) throw httpError(409, `Cannot restore product: an active product already uses slug "${doc.slug}".`, { code: 'RESTORE_CONFLICT', field: 'slug' });
    }
  } else if (recordType === 'category') {
    if (doc.slug) {
      const clash = await Category.exists({ _id: { $ne: id }, slug: doc.slug, isDeleted: { $ne: true } });
      if (clash) throw httpError(409, `Cannot restore category: an active category already uses slug "${doc.slug}".`, { code: 'RESTORE_CONFLICT', field: 'slug' });
    }
  } else if (recordType === 'coupon') {
    if (doc.code) {
      const clash = await Coupon.exists({ _id: { $ne: id }, code: doc.code, isDeleted: { $ne: true } });
      if (clash) throw httpError(409, `Cannot restore coupon: an active coupon already uses code "${doc.code}".`, { code: 'RESTORE_CONFLICT', field: 'code' });
    }
  } else if (recordType === 'service') {
    const targetSlug = snapshot?.slug || doc.slug;
    if (targetSlug) {
      const clash = await Service.exists({ _id: { $ne: id }, slug: targetSlug, isDeleted: { $ne: true }, status: { $ne: 'archived' } });
      if (clash) throw httpError(409, `Cannot restore service: an active service already uses slug "${targetSlug}".`, { code: 'RESTORE_CONFLICT', field: 'slug' });
    }
  }
};

export const checkPermanentDeleteDependencies = async (recordType, recordId) => {
  const id = oid(recordId, recordType);
  const deps = [];
  const check = async (label, countPromise) => {
    const n = await countPromise;
    if (n > 0) deps.push({ label, count: n });
  };

  if (recordType === 'user') {
    await Promise.all([
      check('orders', Order.countDocuments({ userId: id })),
      check('payments', Payment.countDocuments({ userId: id })),
      check('wallet ledger entries', WalletLedger.countDocuments({ userId: id })),
      check('returns', Return.countDocuments({ customerId: id })),
      check('service applications', ServiceApplication.countDocuments({ user: id })),
    ]);
  } else if (recordType === 'seller') {
    await Promise.all([
      check('orders', Order.countDocuments({ 'items.sellerId': id })),
      check('seller payouts', SellerPayout.countDocuments({ sellerId: id })),
      check('seller ledger entries', SellerLedgerEntry.countDocuments({ sellerId: id })),
      check('returns', Return.countDocuments({ sellerId: id })),
      check('products', Product.countDocuments({ sellerId: id })),
    ]);
  } else if (recordType === 'delivery_partner') {
    await Promise.all([
      check('orders', Order.countDocuments({ deliveryPartnerId: id })),
      check('deliveries', Delivery.countDocuments({ partnerId: id })),
      check('delivery payouts', DeliveryPayout.countDocuments({ partnerId: id })),
      check('return pickups', Return.countDocuments({ 'pickup.partnerId': id })),
    ]);
  } else if (recordType === 'product') {
    await Promise.all([
      check('orders', Order.countDocuments({ 'items.productId': id })),
      check('returns', Return.countDocuments({ productId: id })),
    ]);
  } else if (recordType === 'category') {
    await check('products', Product.countDocuments({ $or: [{ category: id }, { subCategory: id }] }));
  } else if (recordType === 'coupon') {
    await Promise.all([
      check('coupon redemptions', CouponRedemption.countDocuments({ couponId: id })),
      check('orders', Order.countDocuments({ coupon: id })),
    ]);
  } else if (recordType === 'campaign') {
    await check('campaign participations', CampaignParticipation.countDocuments({ campaignId: id }));
  } else if (recordType === 'advertising_package') {
    await check('seller promotions', SellerPromotion.countDocuments({ packageId: id }));
  } else if (recordType === 'service') {
    await check('service applications', ServiceApplication.countDocuments({ service: id }));
  } else if (recordType === 'vehicle_category' || recordType === 'rider_vehicle_type') {
    // A code used by any booking or rider stays for ever, so it is never handed to a different vehicle.
    deps.push(...await vehicleRecordDependencies(recordType, id));
  } else if (recordType === 'parcel_booking_type') {
    // Bookings keep the type's code for ever, so it is never handed to a different type.
    deps.push(...await bookingTypeDependencies(id));
  }

  if (deps.length > 0) {
    const summary = deps.map((d) => `${d.count} ${d.label}`).join(', ');
    throw httpError(409, `Permanent delete blocked: this record is linked to ${summary}.`, {
      code: 'PERMANENT_DELETE_BLOCKED',
      dependencies: deps,
    });
  }
};

const claimRecycleBinItem = async (recordType, id, nextStatus, operation, { settled = false, ttlMs } = {}) => {
  const claimed = await RecycleBinItem.findOneAndUpdate(
    { recordType, recordId: id, status: 'deleted' },
    { $set: { status: nextStatus, ...buildLeaseFields(operation, ttlMs) } },
    { returnDocument: 'after' },
  );
  if (claimed) return claimed;

  const latest = await RecycleBinItem.findOne({ recordType, recordId: id }).sort({ updatedAt: -1, _id: -1 }).lean();
  // Only an expired lease may be settled by recovery; an active lease is never interrupted.
  if (!settled && ['deleting', 'restoring', 'permanently_deleting'].includes(latest?.status) && !isLeaseActive(latest)) {
    const next = await reconcileRecycleBinItem(latest);
    if (next) return claimRecycleBinItem(recordType, id, nextStatus, operation, { settled: true, ttlMs });
  }
  if (latest?.status === 'deleting') {
    throw httpError(409, 'This record is still being moved to the Recycle Bin. Try again in a moment.', { code: 'RECYCLE_BIN_LOCKED' });
  }
  if (latest?.status === 'restoring' || latest?.status === 'permanently_deleting') {
    throw httpError(409, 'Another restore or permanent delete operation is already in progress for this record.', {
      code: 'RECYCLE_BIN_LOCKED',
    });
  }
  if (latest?.status === 'restored' || latest?.status === 'permanently_deleted') {
    throw httpError(409, `This record has already been ${latest.status.replace(/_/g, ' ')}.`, {
      code: 'RECYCLE_BIN_ALREADY_PROCESSED',
    });
  }
  return null;
};

const releaseRecycleBinClaim = async (binItem, claimedStatus) => {
  if (!binItem?._id) return;
  await RecycleBinItem.updateOne(
    { _id: binItem._id, status: claimedStatus, leaseToken: binItem.leaseToken ?? null },
    { $set: { status: 'deleted', ...CLEAR_LEASE_FIELDS } },
  ).catch(() => {});
};

/**
 * Moves a claimed entry to its final state once the record change has happened, verifying both
 * `status` and `leaseToken` so an expired slow worker can never overwrite a newer operation.
 */
const completeBinItem = async (binItem, claimedStatus, fields) => {
  if (!binItem?._id) return true;
  try {
    const res = await RecycleBinItem.updateOne(
      { _id: binItem._id, status: claimedStatus, leaseToken: binItem.leaseToken ?? null },
      { $set: { ...fields, ...CLEAR_LEASE_FIELDS } },
    );
    return res.matchedCount === 1;
  } catch (err) {
    console.error(`[RECYCLE BIN] could not finalise item ${binItem._id} (${claimedStatus} -> ${fields.status}); the reconciler will finish it:`, err.message);
    return false;
  }
};
const PENDING_NOTE = ' The Recycle Bin entry will be completed automatically.';

export const executeRestoreRecord = async ({ recordType, recordId, actorId, actorRole = '', reason = '', requestId = null, req = null, leaseTtlMs }) => {
  const id = oid(recordId, recordType);
  const binItem = await claimRecycleBinItem(recordType, id, 'restoring', 'restore', { ttlMs: leaseTtlMs });
  const snapshot = binItem?.snapshot || null;
  let recordChanged = false;
  let binSettled = false;

  try {
    return await withLeaseHeartbeat(binItem, async () => {
    // The entry must match the record: a record that is already active, or no longer exists, cannot be restored.
    const state = await recordStateOf(recordType, id);
    if (state === 'missing' || state === 'active') {
      const fields = state === 'missing'
        ? { status: 'permanently_deleted', permanentlyDeletedAt: new Date() }
        : { status: 'restored', restoredAt: new Date() };
      binSettled = await completeBinItem(binItem, 'restoring', fields);
      throw httpError(409, state === 'missing'
        ? 'This record no longer exists, so it cannot be restored. Its Recycle Bin entry is now marked as permanently deleted.'
        : 'This record is already active. Its Recycle Bin entry is now marked as restored.', { code: state === 'missing' ? 'RECORD_NO_LONGER_EXISTS' : 'RECORD_ALREADY_ACTIVE' });
    }

    if (recordType === 'review') {
      const product = await Product.findOne({ 'ratings.reviews._id': id });
      const review = product?.ratings?.reviews?.id(id);
      if (!product || !review || !review.isDeleted) throw httpError(404, 'Deleted review not found in Recycle Bin');
      review.isDeleted = false;
      review.deletedAt = null;
      review.deletedBy = null;
      review.deleteReason = '';
      review.deleteRequestId = null;
      applyApprovedRatings(product);
      await product.save();
      recordChanged = true;

      const pending = !(await completeBinItem(binItem, 'restoring', {
        status: 'restored', restoredBy: actorId || null, restoredAt: new Date(), restoreReason: String(reason || ''), restoreRequestId: requestId || null,
      }));

      await recordDomainAudit({
        req,
        actorId,
        actorRole,
        source: 'approval',
        category: 'approval',
        action: 'record.restored',
        module: 'customers',
        recordType: 'review',
        recordId: String(id),
        recordName: binItem?.recordName || `Review ${id}`,
        outcome: 'success',
        status: 200,
        reason: reason || undefined,
        detail: `Restored Customer Review (${id}) from Recycle Bin.${pending ? PENDING_NOTE : ''}`,
      });

      return { recordType, recordId: id, restored: true, ...(pending ? { recycleBinPending: true } : {}) };
    }

    if (recordType === 'vehicle_category' || recordType === 'rider_vehicle_type' || recordType === 'parcel_booking_type') {
      // Restored and put back into the parcel policy in one transaction (a vehicle or booking type comes back hidden).
      const { rec } = recordType === 'parcel_booking_type' ? await restoreBookingType(id, { actorId, reason }) : await restoreVehicleRecord(recordType, id, { actorId, reason });
      recordChanged = true;
      const pending = !(await completeBinItem(binItem, 'restoring', {
        status: 'restored', restoredBy: actorId || null, restoredAt: new Date(), restoreReason: String(reason || ''), restoreRequestId: requestId || null,
      }));
      await recordDomainAudit({
        req, actorId, actorRole, source: 'approval', category: 'approval', action: 'record.restored', module: 'parcels', recordType,
        recordId: String(id), recordName: binItem?.recordName || rec.name, outcome: 'success', status: 200, reason: reason || undefined,
        detail: `Restored ${recordType} (${binItem?.recordName || rec.name}) from Recycle Bin.${pending ? PENDING_NOTE : ''}`,
      });
      return { recordType, recordId: id, restored: true, ...(pending ? { recycleBinPending: true } : {}) };
    }

    const Model = MODEL_FOR_TYPE[recordType];
    if (!Model) throw httpError(400, `Unsupported record type: ${recordType}`);
    const doc = await Model.findById(id);
    if (!doc || (!doc.isDeleted && !(recordType === 'banner' && doc.isArchived) && !(recordType === 'service' && doc.status === 'archived'))) {
      throw httpError(404, 'Deleted record not found in Recycle Bin');
    }

    await checkRestoreConflicts(recordType, doc, snapshot);

    doc.isDeleted = false;
    doc.deletedAt = null;
    doc.deletedBy = null;
    doc.deleteReason = '';
    doc.deleteRequestId = null;

    if (recordType === 'user') {
      doc.isActive = snapshot?.isActive !== undefined ? snapshot.isActive : true;
    } else if (recordType === 'seller') {
      doc.status = snapshot?.status || 'approved';
      if (doc.userId && snapshot?.hadSellerRole !== false) {
        await User.updateOne({ _id: doc.userId }, { $addToSet: { roles: 'seller' } });
      }
    } else if (recordType === 'delivery_partner') {
      doc.status = snapshot?.status || 'approved';
      if (doc.userId && snapshot?.hadDeliveryRole !== false) {
        await User.updateOne({ _id: doc.userId }, { $addToSet: { roles: 'delivery' } });
      }
    } else if (recordType === 'product') {
      doc.isActive = snapshot?.isActive !== undefined ? snapshot.isActive : true;
    } else if (recordType === 'category') {
      doc.isActive = snapshot?.isActive !== undefined ? snapshot.isActive : true;
    } else if (recordType === 'banner') {
      doc.isArchived = false;
      doc.isActive = snapshot?.isActive !== undefined ? snapshot.isActive : true;
    } else if (recordType === 'campaign') {
      doc.isEnabled = snapshot?.isEnabled !== undefined ? snapshot.isEnabled : true;
    } else if (recordType === 'coupon') {
      doc.isActive = snapshot?.isActive !== undefined ? snapshot.isActive : true;
    } else if (recordType === 'advertising_package') {
      doc.isActive = snapshot?.isActive !== undefined ? snapshot.isActive : true;
      if (doc.advertising) doc.advertising.archivedAt = null;
    } else if (recordType === 'storefront_experience') {
      doc.status = snapshot?.status && snapshot.status !== 'archived' ? snapshot.status : 'draft';
    } else if (recordType === 'service') {
      doc.status = snapshot?.status && snapshot.status !== 'archived' ? snapshot.status : 'draft';
      if (snapshot?.slug) doc.slug = snapshot.slug;
      doc.archivedAt = undefined;
      doc.archivedBy = undefined;
    } else if (recordType === 'training_video') {
      doc.isPublished = snapshot?.isPublished !== undefined ? snapshot.isPublished : true;
    }

    await doc.save();
    recordChanged = true;

    const pending = !(await completeBinItem(binItem, 'restoring', {
      status: 'restored', restoredBy: actorId || null, restoredAt: new Date(), restoreReason: String(reason || ''), restoreRequestId: requestId || null,
    }));

    const mod = MODULE_FOR_TYPE[recordType] || 'access';
    await recordDomainAudit({
      req,
      actorId,
      actorRole,
      source: 'approval',
      category: 'approval',
      action: 'record.restored',
      module: mod,
      recordType,
      recordId: String(id),
      recordName: binItem?.recordName || String(id),
      outcome: 'success',
      status: 200,
      reason: reason || undefined,
      detail: `Restored ${recordType} (${binItem?.recordName || id}) from Recycle Bin.${pending ? PENDING_NOTE : ''}`,
    });

    return { recordType, recordId: id, restored: true, ...(pending ? { recycleBinPending: true } : {}) };
    }, { ttlMs: leaseTtlMs });
  } catch (err) {
    // Put the entry back to "deleted" only when the record was not changed and the entry was not settled above.
    if (!recordChanged && !binSettled) await releaseRecycleBinClaim(binItem, 'restoring');
    const mod = MODULE_FOR_TYPE[recordType] || 'access';
    await recordDomainAudit({
      req,
      actorId,
      actorRole,
      source: 'approval',
      category: 'approval',
      action: 'record.restore_failed',
      module: mod,
      recordType,
      recordId: String(id),
      recordName: binItem?.recordName || String(id),
      outcome: 'failed',
      status: err?.status || 500,
      reason: reason || undefined,
      errorMessage: err?.message || 'Restore failed',
      detail: `Failed to restore ${recordType} (${binItem?.recordName || id}): ${err?.message || 'Restore failed'}`,
    });
    throw err;
  }
};

export const executePermanentDeleteRecord = async ({ recordType, recordId, actorId, actorRole = '', reason = '', requestId = null, req = null, leaseTtlMs }) => {
  const id = oid(recordId, recordType);
  const binItem = await claimRecycleBinItem(recordType, id, 'permanently_deleting', 'permanent_delete', { ttlMs: leaseTtlMs });
  // Set the moment the record is actually gone. From then on the entry may only become "permanently_deleted".
  let recordGone = false;
  let alreadyGone = false;
  let binSettled = false;
  let pendingFileCleanup = null;

  try {
    return await withLeaseHeartbeat(binItem, async () => {
    const state = await recordStateOf(recordType, id);
    // Active records must NEVER be permanently deleted even if a stale Recycle Bin entry says "deleted".
    if (state === 'active') {
      binSettled = await completeBinItem(binItem, 'permanently_deleting', { status: 'restored', restoredAt: new Date() });
      throw httpError(409, 'Active records cannot be permanently deleted. Soft-delete the record first.', {
        code: 'ACTIVE_RECORD_CANNOT_BE_PERMANENTLY_DELETED',
      });
    }
    if (state !== 'missing' && state !== 'deleted') {
      throw httpError(409, 'Record state could not be verified as soft-deleted.', {
        code: 'RECORD_STATE_UNVERIFIED',
      });
    }

    // Retry after an interrupted run: the record is already gone, so only the entry needs completing.
    if (state === 'missing') {
      recordGone = true;
      alreadyGone = true;
    } else {
      await checkPermanentDeleteDependencies(recordType, id);

      if (recordType === 'user' || recordType === 'seller' || recordType === 'delivery_partner') {
        const category = recordType === 'user' ? 'customer' : recordType === 'seller' ? 'seller' : 'delivery';
        const result = await executeAccountAction({ category, targetId: id, actorAdminId: actorId, source: 'admin', requireHardDelete: true });
        if (!result) throw httpError(404, 'Account not found');
        if (result.outcome !== 'deleted') {
          throw httpError(409, 'Account cannot be permanently removed because historical transactions or active obligations exist.', {
            code: 'PERMANENT_DELETE_BLOCKED',
            reasonCodes: result.reasonCodes,
          });
        }
        recordGone = true;
      } else if (recordType === 'review') {
        const product = await Product.findOneAndUpdate(
          { 'ratings.reviews': { $elemMatch: { _id: id, isDeleted: true } } },
          { $pull: { 'ratings.reviews': { _id: id, isDeleted: true } } },
          { returnDocument: 'after' },
        ).select('ratings');
        if (!product) throw httpError(409, 'Review is not soft-deleted or was not found.', { code: 'ACTIVE_RECORD_CANNOT_BE_PERMANENTLY_DELETED' });
        recordGone = true;
        try {
          const rollup = applyApprovedRatings(product);
          await Product.updateOne({ _id: product._id }, { $set: { 'ratings.count': rollup.count, 'ratings.average': rollup.average } });
        } catch (err) {
          console.warn(`[RECYCLE BIN] rating refresh after removing review ${id} failed (totals were already correct):`, err.message);
        }
      } else {
        const Model = MODEL_FOR_TYPE[recordType];
        if (!Model) throw httpError(400, `Unsupported record type: ${recordType}`);
        const doc = await Model.findById(id);
        if (!doc) throw httpError(404, 'Deleted record not found');
        const isSoftDeleted = doc.isDeleted === true
          || (recordType === 'banner' && doc.isArchived === true)
          || (recordType === 'service' && doc.status === 'archived');
        if (!isSoftDeleted) {
          throw httpError(409, 'Active records cannot be permanently deleted. Soft-delete the record first.', {
            code: 'ACTIVE_RECORD_CANNOT_BE_PERMANENTLY_DELETED',
          });
        }
        const pendingVideoRef = (recordType === 'training_video' && doc.source === 'upload' && doc.videoUrl)
          ? doc.videoUrl
          : null;

        const delFilter = recordType === 'banner'
          ? { _id: id, $or: [{ isDeleted: true }, { isArchived: true }] }
          : recordType === 'service'
            ? { _id: id, $or: [{ isDeleted: true }, { status: 'archived' }] }
            : { _id: id, isDeleted: true };
        const delRes = await Model.deleteOne(delFilter);
        if (delRes.deletedCount !== 1) {
          throw httpError(409, 'Record could not be permanently deleted because it is no longer in deleted state.', {
            code: 'ACTIVE_RECORD_CANNOT_BE_PERMANENTLY_DELETED',
          });
        }
        recordGone = true;

        // Only remove external uploaded video AFTER DB deletion succeeds; queue retryable cleanup on failure.
        if (pendingVideoRef) {
          try {
            await removeByReference(pendingVideoRef);
          } catch (fileErr) {
            pendingFileCleanup = {
              ref: pendingVideoRef,
              processingToken: null,
              attempts: 1,
              lastAttemptAt: new Date(),
              lastError: String(fileErr?.message || 'File cleanup failed').slice(0, 300),
              queuedAt: new Date(),
              exhausted: false,
            };
          }
        }
      }
    }

    const completed = await completeBinItem(binItem, 'permanently_deleting', {
      status: 'permanently_deleted',
      permanentlyDeletedBy: actorId || null,
      permanentlyDeletedAt: new Date(),
      permanentDeleteReason: String(reason || ''),
      permanentDeleteRequestId: requestId || null,
      ...(pendingFileCleanup ? { pendingFileCleanup } : {}),
    });
    const pending = !completed;

    const mod = MODULE_FOR_TYPE[recordType] || 'access';
    await recordDomainAudit({
      req,
      actorId,
      actorRole,
      source: 'approval',
      category: 'approval',
      action: 'record.permanently_deleted',
      module: mod,
      recordType,
      recordId: String(id),
      recordName: binItem?.recordName || String(id),
      outcome: 'success',
      status: 200,
      reason: reason || undefined,
      detail: `${alreadyGone ? 'Completed an interrupted permanent delete of' : 'Permanently deleted'} ${recordType} (${binItem?.recordName || id}).${pending ? PENDING_NOTE : ''}${pendingFileCleanup ? ' Media file cleanup queued for retry.' : ''}`,
    });

    return {
      recordType,
      recordId: id,
      permanentlyDeleted: true,
      ...(alreadyGone ? { reconciled: true } : {}),
      ...(pending ? { recycleBinPending: true } : {}),
      ...(pendingFileCleanup ? { fileCleanupPending: true } : {}),
    };
    }, { ttlMs: leaseTtlMs });
  } catch (err) {
    // Only a run that never removed the record and didn't already settle the entry may release back to "deleted".
    if (!recordGone && !binSettled) await releaseRecycleBinClaim(binItem, 'permanently_deleting');
    const mod = MODULE_FOR_TYPE[recordType] || 'access';
    await recordDomainAudit({
      req,
      actorId,
      actorRole,
      source: 'approval',
      category: 'approval',
      action: 'record.permanent_delete_failed',
      module: mod,
      recordType,
      recordId: String(id),
      recordName: binItem?.recordName || String(id),
      outcome: 'failed',
      status: err?.status || 500,
      reason: reason || undefined,
      errorMessage: err?.message || 'Permanent delete failed',
      detail: `Failed to permanently delete ${recordType} (${binItem?.recordName || id}): ${err?.message || 'Permanent delete failed'}`,
    });
    throw err;
  }
};

export const assertDirectPermanentDeleteAllowed = async ({ moduleKey, recordType, recordId, req, recordName = '' }) => {
  if (!isSuperAdmin(req.user) || !req.user?.isActive) {
    throw httpError(403, 'Only an active Super Admin can permanently delete records.');
  }
  const required = await isRecordOperationRequired('record_permanent_delete', moduleKey);
  if (!required) return { mode: 'policy_disabled' };

  const activeSuperAdmins = await countActiveSuperAdmins();
  if (activeSuperAdmins <= 1) {
    const reason = String(req.body?.reason ?? '').trim();
    const confirmText = String(req.body?.confirmText ?? '').trim();
    if (reason.length < 5 || confirmText !== 'DELETE') {
      throw httpError(
        400,
        'Sole Super Admin permanent deletion requires a reason (5–500 characters) and typed confirmation "DELETE".',
        { code: 'SOLE_SUPER_ADMIN_CONFIRM_REQUIRED', operation: 'record_permanent_delete', module: moduleKey, recordType, recordId: String(recordId), activeSuperAdminCount: activeSuperAdmins },
      );
    }
    // The audit entry is written by the caller once the permanent delete has actually succeeded or failed.
    return { mode: 'sole_super_admin', reason, recordName };
  }

  throw httpError(
    409,
    'Permanent deletion requires second Super Admin approval. Submit a permanent delete request first.',
    { code: 'APPROVAL_REQUIRED', operation: 'record_permanent_delete', module: moduleKey, recordType, recordId: String(recordId), activeSuperAdminCount: activeSuperAdmins },
  );
};

export const assertAdminModuleAccess = async (admin, moduleKey, action = 'view') => {
  if (!ADMIN_MODULES[moduleKey]) throw httpError(400, `Unknown module: ${moduleKey}`);
  if (isSuperAdmin(admin)) return true;
  const access = await effectiveAccess(admin);
  if (!canDo(access, `${moduleKey}.${action}`)) {
    throw httpError(403, `Missing permission ${moduleKey}.${action}`);
  }
  return true;
};

export const listRecycleBinItems = async ({ req, module, status = 'deleted', search, from, to, page = 1, limit = 25, maxLimit = 100 }) => {
  const filter = {};
  if (status && status !== 'all') filter.status = status;

  if (module && module !== 'all') {
    await assertAdminModuleAccess(req.user, module, 'view');
    filter.module = module;
  } else if (!isSuperAdmin(req.user)) {
    const access = await effectiveAccess(req.user);
    const allowedMods = Object.keys(ADMIN_MODULES).filter((m) => canDo(access, `${m}.view`));
    if (allowedMods.length === 0) return { rows: [], total: 0 };
    filter.module = { $in: allowedMods };
  }

  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ recordName: rx }, { recordRef: rx }, { deleteReason: rx }, { recordType: rx }];
  }

  if (from || to) {
    filter.deletedAt = {};
    // Date-only filters are India days (the admin picks DD-MM-YYYY in IST), not server-time days.
    const istDay = (value, endOfDay) => (/^\d{4}-\d{2}-\d{2}$/.test(String(value))
      ? new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+05:30`)
      : new Date(value));
    if (from) {
      const d = istDay(from, false);
      if (Number.isFinite(d.getTime())) filter.deletedAt.$gte = d;
    }
    if (to) {
      const d = istDay(to, true);
      if (Number.isFinite(d.getTime())) filter.deletedAt.$lte = d;
    }
    if (Object.keys(filter.deletedAt).length === 0) delete filter.deletedAt;
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), maxLimit);
  const safePage = Math.max(Number(page) || 1, 1);
  const skip = (safePage - 1) * safeLimit;

  const [rows, total] = await Promise.all([
    RecycleBinItem.find(filter)
      .sort({ deletedAt: -1, _id: -1 })
      .skip(skip)
      .limit(safeLimit)
      .populate('deletedBy', 'name email role')
      .populate('approvedBy', 'name email role')
      .populate('restoredBy', 'name email role')
      .populate('permanentlyDeletedBy', 'name email role')
      .lean(),
    RecycleBinItem.countDocuments(filter),
  ]);

  return { rows, total, page: safePage, limit: safeLimit };
};
