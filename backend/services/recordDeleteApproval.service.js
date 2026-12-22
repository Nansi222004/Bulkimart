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
import ApprovalPolicy from '../models/ApprovalPolicy.js';
import RecycleBinItem from '../models/RecycleBinItem.js';
import VehicleCategory from '../models/VehicleCategory.js';
import RiderVehicleType from '../models/RiderVehicleType.js';
import { softDeleteVehicleRecord } from './vehicleCatalog.service.js';
import ParcelBookingType from '../models/ParcelBookingType.js';
import { softDeleteBookingType } from './parcelBookingTypes.service.js';
import { isSuperAdmin } from '../constants/adminPermissions.js';
import { httpError } from '../utils/response.js';
import { recordDomainAudit } from './auditDiff.service.js';
import { softDeleteContext, recordStateOf, buildLeaseFields, CLEAR_LEASE_FIELDS, withLeaseHeartbeat } from './recycleBinConsistency.service.js';
import { assessCustomerAccount, assessSellerAccount, assessDeliveryAccount } from './accountLifecycle.service.js';
import { applyApprovedRatings } from './productRatings.service.js';

export const SOLE_SUPER_ADMIN_NOTE = 'Sole Super Admin – no second approver';

export const RECORD_DELETE_MODULES = [
  'customers',
  'sellers',
  'delivery',
  'products',
  'catalog',
  'marketing',
  'advertising',
  'services',
  'content',
  'parcels',
];

const oid = (value, label = 'record') => {
  if (!mongoose.isValidObjectId(value)) throw httpError(400, `Invalid ${label} id`);
  return new mongoose.Types.ObjectId(String(value));
};

/**
 * Audits a sole-Super-Admin delete or permanent delete only once its outcome is known: "success" after the
 * operation succeeded, "<action>_failed" with the error when it did not. Never written ahead of the operation.
 * Uses the awaited writer, so a failed audit write is flagged on the request instead of being swallowed.
 */
export const auditSoleSuperAdminOutcome = ({ req, action, module, recordType, recordId, recordName = '', reason = '', label, error = null }) => recordDomainAudit({
  req,
  source: 'approval',
  category: 'approval',
  action: error ? `${action}_failed` : action,
  module,
  recordType,
  recordId: String(recordId),
  recordName: recordName || undefined,
  outcome: error ? 'failed' : 'success',
  status: error ? (error.status || 500) : 200,
  reason: reason || undefined,
  errorMessage: error ? String(error.message || 'Operation failed').slice(0, 500) : undefined,
  detail: `${SOLE_SUPER_ADMIN_NOTE}: ${label}${recordName ? ` "${recordName}"` : ''} (${recordId})${error ? ` failed: ${error.message || 'Operation failed'}` : ''}`.slice(0, 500),
});

export const countActiveSuperAdmins = async () => Admin.countDocuments({ role: 'superAdmin', isActive: true });

export const isRecordOperationRequired = async (operation, moduleKey) => {
  const saved = await ApprovalPolicy.findById('current').lean().catch(() => null);
  const configured = saved?.chains?.[operation] || saved?.chains?.get?.(operation);
  if (configured?.length) return true;
  if (saved && saved.enabled === false) return false;
  const modOverride = saved?.moduleRules?.[moduleKey]?.[operation];
  if (typeof modOverride === 'boolean') return modOverride;
  if (typeof saved?.rules?.[operation]?.required === 'boolean') return saved.rules[operation].required;
  if (operation === 'record_restore') return false;
  return true;
};

const recordSoftDelete = async ({
  recordType, recordId, module, recordName, recordRef,
  actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false, snapshot = null,
}) => {
  const fields = {
    module,
    recordName: String(recordName || ''),
    recordRef: String(recordRef || ''),
    status: 'deleted',
    deletedBy: actorId || null,
    deletedAt: new Date(),
    deleteReason: String(reason || ''),
    deleteRequestId: requestId || null,
    approvedBy: approvedBy || null,
    approvedAt: approvedAt || null,
    soleSuperAdmin: Boolean(soleSuperAdmin),
    snapshot: snapshot || null,
  };
  // Inside runSoftDelete: finalise the entry reserved before the record was changed (never a second entry).
  const ctx = softDeleteContext.getStore();
  if (ctx?.reservationId) {
    const finalised = await RecycleBinItem.findOneAndUpdate(
      { _id: ctx.reservationId, status: 'deleting', leaseToken: ctx.leaseToken },
      { $set: { ...fields, ...CLEAR_LEASE_FIELDS } },
      { returnDocument: 'after' },
    );
    if (finalised) { ctx.finalised = true; return; }
  }
  await RecycleBinItem.findOneAndUpdate(
    { recordType, recordId: oid(recordId, recordType), status: 'deleted' },
    { $set: fields },
    { upsert: true, returnDocument: 'after' },
  );
};

/**
 * Registry of all 14 admin-deletable record types (Phase 2: unified soft delete + Recycle Bin).
 */
export const RECORD_TYPES = {
  user: {
    module: 'customers',
    label: 'Customer',
    requesterPermission: 'customers.delete',
    async loadSnapshot(id) {
      const doc = await User.findById(oid(id, 'customer')).select('name email phone isActive isDeleted').lean();
      if (!doc || doc.isDeleted) throw httpError(404, 'Customer account not found');
      return { recordName: doc.name || doc.phone || String(doc._id), recordRef: doc.phone || doc.email || String(doc._id), beforeSnapshot: { name: doc.name, isActive: doc.isActive } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const assessment = await assessCustomerAccount(recordId);
      if (!assessment) throw httpError(404, 'Customer account not found');
      if (assessment.action === 'skip') {
        throw httpError(409, 'Account cannot be removed while active fulfillment or unresolved financial obligations exist.', { action: 'blocked', reasonCodes: assessment.reasonCodes });
      }
      const user = await User.findById(oid(recordId, 'customer'));
      if (!user || user.isDeleted) throw httpError(404, 'Customer account not found');
      const snapshot = { isActive: user.isActive };
      user.isDeleted = true;
      user.deletedAt = new Date();
      user.deletedBy = actorId || null;
      user.deleteReason = String(reason || '');
      user.deleteRequestId = requestId || null;
      user.isActive = false;
      user.pushTokens = [];
      await user.save();
      await recordSoftDelete({
        recordType: 'user', recordId: user._id, module: 'customers',
        recordName: user.name || user.phone || String(user._id), recordRef: user.phone || user.email || String(user._id),
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { _id: user._id, action: 'soft_deleted', reasonCodes: assessment.reasonCodes };
    },
  },
  seller: {
    module: 'sellers',
    label: 'Seller',
    requesterPermission: 'sellers.delete',
    async loadSnapshot(id) {
      const doc = await Seller.findById(oid(id, 'seller')).select('businessName storeDetails.name status isDeleted').lean();
      if (!doc || doc.isDeleted) throw httpError(404, 'Seller account not found');
      const name = doc.storeDetails?.name || doc.businessName || String(doc._id);
      return { recordName: name, recordRef: name, beforeSnapshot: { businessName: doc.businessName, status: doc.status } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const assessment = await assessSellerAccount(recordId);
      if (!assessment) throw httpError(404, 'Seller account not found');
      if (assessment.action === 'skip') {
        throw httpError(409, 'Account cannot be removed while active fulfillment or unresolved financial obligations exist.', { action: 'blocked', reasonCodes: assessment.reasonCodes });
      }
      const seller = await Seller.findById(oid(recordId, 'seller'));
      if (!seller || seller.isDeleted) throw httpError(404, 'Seller account not found');
      const userDoc = seller.userId ? await User.findById(seller.userId).select('roles').lean() : null;
      const snapshot = { status: seller.status, hadSellerRole: Boolean(userDoc?.roles?.includes('seller')) };
      seller.isDeleted = true;
      seller.deletedAt = new Date();
      seller.deletedBy = actorId || null;
      seller.deleteReason = String(reason || '');
      seller.deleteRequestId = requestId || null;
      seller.status = 'suspended';
      await seller.save();
      if (seller.userId) await User.updateOne({ _id: seller.userId }, { $pull: { roles: 'seller' } });
      const name = seller.storeDetails?.name || seller.businessName || String(seller._id);
      await recordSoftDelete({
        recordType: 'seller', recordId: seller._id, module: 'sellers',
        recordName: name, recordRef: name,
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { _id: seller._id, action: 'soft_deleted', reasonCodes: assessment.reasonCodes };
    },
  },
  delivery_partner: {
    module: 'delivery',
    label: 'Delivery Partner',
    requesterPermission: 'delivery.delete',
    async loadSnapshot(id) {
      const doc = await DeliveryPartner.findById(oid(id, 'delivery partner')).select('vehicleType vehicleNo status userId isDeleted').populate('userId', 'name phone').lean();
      if (!doc || doc.isDeleted) throw httpError(404, 'Delivery partner not found');
      const name = doc.userId?.name || doc.vehicleNo || String(doc._id);
      return { recordName: name, recordRef: doc.vehicleNo || name, beforeSnapshot: { status: doc.status, vehicleNo: doc.vehicleNo } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const assessment = await assessDeliveryAccount(recordId);
      if (!assessment) throw httpError(404, 'Delivery partner not found');
      if (assessment.action === 'skip') {
        throw httpError(409, 'Account cannot be removed while active fulfillment or unresolved financial obligations exist.', { action: 'blocked', reasonCodes: assessment.reasonCodes });
      }
      const partner = await DeliveryPartner.findById(oid(recordId, 'delivery partner')).populate('userId', 'name phone roles');
      if (!partner || partner.isDeleted) throw httpError(404, 'Delivery partner not found');
      const snapshot = { status: partner.status, hadDeliveryRole: Boolean(partner.userId?.roles?.includes('delivery')) };
      partner.isDeleted = true;
      partner.deletedAt = new Date();
      partner.deletedBy = actorId || null;
      partner.deleteReason = String(reason || '');
      partner.deleteRequestId = requestId || null;
      partner.status = 'suspended';
      partner.isAvailable = false;
      await partner.save();
      if (partner.userId?._id) await User.updateOne({ _id: partner.userId._id }, { $pull: { roles: 'delivery' } });
      const name = partner.userId?.name || partner.vehicleNo || String(partner._id);
      await recordSoftDelete({
        recordType: 'delivery_partner', recordId: partner._id, module: 'delivery',
        recordName: name, recordRef: partner.vehicleNo || name,
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { _id: partner._id, action: 'soft_deleted', reasonCodes: assessment.reasonCodes };
    },
  },
  product: {
    module: 'products',
    label: 'Product',
    requesterPermission: 'products.delete',
    async loadSnapshot(id) {
      const doc = await Product.findById(oid(id, 'product')).select('name sku isDeleted isActive status').lean();
      if (!doc || doc.isDeleted) throw httpError(404, 'Product not found');
      return { recordName: doc.name || String(doc._id), recordRef: doc.sku || doc.name || String(doc._id), beforeSnapshot: { name: doc.name, status: doc.status, isActive: doc.isActive, isDeleted: doc.isDeleted } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const product = await Product.findById(oid(recordId, 'product'));
      if (!product || product.isDeleted) throw httpError(404, 'Product not found');
      const snapshot = { isActive: product.isActive };
      product.isDeleted = true;
      product.deletedAt = new Date();
      product.deletedBy = actorId || null;
      product.deleteReason = String(reason || '');
      product.deleteRequestId = requestId || null;
      product.isActive = false;
      product.isFeatured = false;
      product.isSponsored = false;
      product.sponsoredRank = 0;
      await product.save();
      await recordSoftDelete({
        recordType: 'product', recordId: product._id, module: 'products',
        recordName: product.name || String(product._id), recordRef: product.sku || product.name || String(product._id),
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { _id: product._id, action: 'soft_deleted' };
    },
  },
  review: {
    module: 'customers',
    label: 'Customer Review',
    requesterPermission: 'customers.delete',
    async loadSnapshot(id) {
      const owner = await Product.findOne({ 'ratings.reviews._id': id }, { name: 1, 'ratings.reviews.$': 1 }).lean();
      const review = owner?.ratings?.reviews?.[0];
      if (!owner || !review || review.isDeleted) throw httpError(404, 'Review not found');
      return {
        recordName: `Review on ${owner.name || 'Product'}`,
        recordRef: String(review._id),
        ownerUserId: review.userId,
        beforeSnapshot: { productId: owner._id, rating: review.rating, comment: review.comment, status: review.status },
      };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const product = await Product.findOne({ 'ratings.reviews._id': recordId });
      const review = product?.ratings?.reviews?.id(recordId);
      if (!product || !review || review.isDeleted) throw httpError(404, 'Review not found');
      review.isDeleted = true;
      review.deletedAt = new Date();
      review.deletedBy = actorId || null;
      review.deleteReason = String(reason || '');
      review.deleteRequestId = requestId || null;
      const rollup = applyApprovedRatings(product);
      await product.save();
      await recordSoftDelete({
        recordType: 'review', recordId: review._id, module: 'customers',
        recordName: `Review on ${product.name || 'Product'}`, recordRef: String(review._id),
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin,
        snapshot: { productId: product._id, rating: review.rating, status: review.status },
      });
      return { productId: product._id, action: 'soft_deleted', ratings: rollup };
    },
  },
  category: {
    module: 'catalog',
    label: 'Category',
    requesterPermission: 'catalog.delete',
    async loadSnapshot(id) {
      const doc = await Category.findById(oid(id, 'category')).select('name slug isActive isSystem isDeleted').lean();
      if (!doc || doc.isDeleted) throw httpError(404, 'Category not found');
      if (doc.isSystem) throw httpError(400, 'System-reserved categories cannot be deleted');
      return { recordName: doc.name, recordRef: doc.slug || doc.name, beforeSnapshot: { name: doc.name, slug: doc.slug, isActive: doc.isActive } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const category = await Category.findById(oid(recordId, 'category'));
      if (!category || category.isDeleted) throw httpError(404, 'Category not found');
      if (category.isSystem) throw httpError(400, 'System-reserved categories cannot be deleted');
      const snapshot = { isActive: category.isActive };
      category.isDeleted = true;
      category.deletedAt = new Date();
      category.deletedBy = actorId || null;
      category.deleteReason = String(reason || '');
      category.deleteRequestId = requestId || null;
      category.isActive = false;
      await category.save();
      await recordSoftDelete({
        recordType: 'category', recordId: category._id, module: 'catalog',
        recordName: category.name, recordRef: category.slug || category.name,
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { _id: category._id, action: 'soft_deleted' };
    },
  },
  banner: {
    module: 'marketing',
    label: 'Banner',
    requesterPermission: 'marketing.delete',
    async loadSnapshot(id) {
      const doc = await Banner.findById(oid(id, 'banner')).select('title placement isActive isArchived isDeleted').lean();
      if (!doc || doc.isDeleted) throw httpError(404, 'Banner not found');
      return { recordName: doc.title || String(doc._id), recordRef: doc.title || String(doc._id), beforeSnapshot: { title: doc.title, isActive: doc.isActive, isArchived: doc.isArchived } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const banner = await Banner.findById(oid(recordId, 'banner'));
      if (!banner || banner.isDeleted) throw httpError(404, 'Banner not found');
      const snapshot = { isActive: banner.isActive, isArchived: banner.isArchived };
      banner.isDeleted = true;
      banner.deletedAt = new Date();
      banner.deletedBy = actorId || null;
      banner.deleteReason = String(reason || '');
      banner.deleteRequestId = requestId || null;
      banner.isArchived = true;
      banner.isActive = false;
      await banner.save();
      await recordSoftDelete({
        recordType: 'banner', recordId: banner._id, module: 'marketing',
        recordName: banner.title || String(banner._id), recordRef: banner.title || String(banner._id),
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { _id: banner._id, action: 'soft_deleted' };
    },
  },
  campaign: {
    module: 'marketing',
    label: 'Campaign',
    requesterPermission: 'marketing.delete',
    async loadSnapshot(id) {
      const doc = await Campaign.findById(oid(id, 'campaign')).select('name isEnabled isDraft isDeleted').lean();
      if (!doc || doc.isDeleted) throw httpError(404, 'Campaign not found');
      const hasPart = await CampaignParticipation.exists({ campaignId: doc._id });
      if (hasPart) throw httpError(400, 'This campaign already has seller participation history — disable it instead of deleting.');
      return { recordName: doc.name, recordRef: doc.name, beforeSnapshot: { name: doc.name, isEnabled: doc.isEnabled, isDraft: doc.isDraft } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const campaign = await Campaign.findById(oid(recordId, 'campaign'));
      if (!campaign || campaign.isDeleted) throw httpError(404, 'Campaign not found');
      const hasPart = await CampaignParticipation.exists({ campaignId: campaign._id });
      if (hasPart) throw httpError(400, 'This campaign already has seller participation history — disable it instead of deleting.');
      const snapshot = { isEnabled: campaign.isEnabled };
      campaign.isDeleted = true;
      campaign.deletedAt = new Date();
      campaign.deletedBy = actorId || null;
      campaign.deleteReason = String(reason || '');
      campaign.deleteRequestId = requestId || null;
      campaign.isEnabled = false;
      await campaign.save();
      await recordSoftDelete({
        recordType: 'campaign', recordId: campaign._id, module: 'marketing',
        recordName: campaign.name, recordRef: campaign.name,
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { _id: campaign._id, action: 'soft_deleted' };
    },
  },
  coupon: {
    module: 'marketing',
    label: 'Coupon',
    requesterPermission: 'marketing.delete',
    async loadSnapshot(id) {
      const doc = await Coupon.findById(oid(id, 'coupon')).select('code title isActive isDeleted').lean();
      if (!doc || doc.isDeleted) throw httpError(404, 'Coupon not found');
      return { recordName: `${doc.code}${doc.title ? ` (${doc.title})` : ''}`, recordRef: doc.code, beforeSnapshot: { code: doc.code, isActive: doc.isActive } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const coupon = await Coupon.findById(oid(recordId, 'coupon'));
      if (!coupon || coupon.isDeleted) throw httpError(404, 'Coupon not found');
      const snapshot = { isActive: coupon.isActive };
      coupon.isDeleted = true;
      coupon.deletedAt = new Date();
      coupon.deletedBy = actorId || null;
      coupon.deleteReason = String(reason || '');
      coupon.deleteRequestId = requestId || null;
      coupon.isActive = false;
      await coupon.save();
      await recordSoftDelete({
        recordType: 'coupon', recordId: coupon._id, module: 'marketing',
        recordName: `${coupon.code}${coupon.title ? ` (${coupon.title})` : ''}`, recordRef: coupon.code,
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { _id: coupon._id, action: 'soft_deleted' };
    },
  },
  broadcast: {
    module: 'marketing',
    label: 'Broadcast',
    requesterPermission: 'marketing.delete',
    async loadSnapshot(id) {
      const doc = await NotificationBroadcast.findById(oid(id, 'broadcast')).select('title status createdBy isDeleted').lean();
      if (!doc || doc.isDeleted) throw httpError(404, 'Broadcast not found');
      return { recordName: doc.title || String(doc._id), recordRef: doc.title || String(doc._id), beforeSnapshot: { title: doc.title, status: doc.status } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const broadcast = await NotificationBroadcast.findById(oid(recordId, 'broadcast'));
      if (!broadcast || broadcast.isDeleted) throw httpError(404, 'Broadcast not found');
      if (!['DRAFT', 'SCHEDULED', 'CANCELLED', 'FAILED'].includes(broadcast.status)) {
        throw httpError(409, `Cannot delete broadcast in status "${broadcast.status}"`);
      }
      const snapshot = { status: broadcast.status };
      // One atomic step, conditional on the status just read: if the scheduler claimed the broadcast in between
      // (status PROCESSING), nothing is changed and the delete is refused. A scheduled broadcast is also cancelled,
      // so restoring it later can never fire a past-due send by surprise.
      const deleted = await NotificationBroadcast.findOneAndUpdate(
        { _id: broadcast._id, isDeleted: { $ne: true }, status: broadcast.status },
        {
          $set: {
            isDeleted: true,
            deletedAt: new Date(),
            deletedBy: actorId || null,
            deleteReason: String(reason || ''),
            deleteRequestId: requestId || null,
            ...(broadcast.status === 'SCHEDULED' ? { status: 'CANCELLED' } : {}),
          },
        },
        { returnDocument: 'after' },
      );
      if (!deleted) throw httpError(409, 'This broadcast changed while it was being deleted (it may be sending now). Refresh and try again.');
      await recordSoftDelete({
        recordType: 'broadcast', recordId: broadcast._id, module: 'marketing',
        recordName: broadcast.title || String(broadcast._id), recordRef: broadcast.title || String(broadcast._id),
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { _id: broadcast._id, action: 'soft_deleted' };
    },
  },
  advertising_package: {
    module: 'advertising',
    label: 'Advertising Package',
    requesterPermission: 'advertising.delete',
    async loadSnapshot(id) {
      const doc = await PromotionPackage.findOne({ _id: oid(id, 'advertising package'), advertisingVersion: 2 }).select('name isActive advertising.archivedAt isDeleted').lean();
      if (!doc || doc.isDeleted) throw httpError(404, 'Advertising package not found');
      return { recordName: doc.name || String(doc._id), recordRef: doc.name || String(doc._id), beforeSnapshot: { name: doc.name, isActive: doc.isActive } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const row = await PromotionPackage.findOne({ _id: oid(recordId, 'advertising package'), advertisingVersion: 2 });
      if (!row || row.isDeleted) throw httpError(404, 'Advertising package not found');
      const snapshot = { isActive: row.isActive };
      row.isDeleted = true;
      row.deletedAt = new Date();
      row.deletedBy = actorId || null;
      row.deleteReason = String(reason || '');
      row.deleteRequestId = requestId || null;
      row.advertising = row.advertising || {};
      row.advertising.archivedAt = new Date();
      row.isActive = false;
      await row.save();
      await recordSoftDelete({
        recordType: 'advertising_package', recordId: row._id, module: 'advertising',
        recordName: row.name || String(row._id), recordRef: row.name || String(row._id),
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { _id: row._id, action: 'soft_deleted' };
    },
  },
  storefront_experience: {
    module: 'marketing',
    label: 'Storefront Experience',
    requesterPermission: 'marketing.delete',
    async loadSnapshot(id) {
      const doc = await StorefrontExperience.findById(oid(id, 'storefront configuration')).select('name kind status isDeleted').lean();
      if (!doc || doc.isDeleted) throw httpError(404, 'Configuration not found');
      return { recordName: doc.name || String(doc._id), recordRef: doc.name || doc.kind || String(doc._id), beforeSnapshot: { name: doc.name, kind: doc.kind } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const row = await StorefrontExperience.findById(oid(recordId, 'storefront configuration'));
      if (!row || row.isDeleted) throw httpError(404, 'Configuration not found');
      const snapshot = { status: row.status };
      row.isDeleted = true;
      row.deletedAt = new Date();
      row.deletedBy = actorId || null;
      row.deleteReason = String(reason || '');
      row.deleteRequestId = requestId || null;
      row.status = 'archived';
      await row.save();
      await recordSoftDelete({
        recordType: 'storefront_experience', recordId: row._id, module: 'marketing',
        recordName: row.name || String(row._id), recordRef: row.name || row.kind || String(row._id),
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { _id: row._id, action: 'soft_deleted' };
    },
  },
  service: {
    module: 'services',
    label: 'Service',
    requesterPermission: 'services.delete',
    async loadSnapshot(id) {
      const doc = await Service.findById(oid(id, 'service')).select('name slug status __v submissionCount isDeleted').lean();
      if (!doc || doc.isDeleted || doc.status === 'archived') throw httpError(404, 'Service not found');
      return { recordName: doc.name, recordRef: doc.slug || doc.name, beforeSnapshot: { name: doc.name, slug: doc.slug, status: doc.status, version: doc.__v } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const id = oid(recordId, 'service');
      const service = await Service.findById(id);
      if (!service || service.isDeleted || service.status === 'archived') throw httpError(404, 'Service not found');
      const snapshot = { status: service.status, slug: service.slug };
      service.isDeleted = true;
      service.deletedAt = new Date();
      service.deletedBy = actorId || null;
      service.deleteReason = String(reason || '');
      service.deleteRequestId = requestId || null;
      service.status = 'archived';
      service.archivedAt = new Date();
      service.archivedBy = actorId || null;
      service.updatedBy = actorId || null;
      await service.save();
      await recordSoftDelete({
        recordType: 'service', recordId: service._id, module: 'services',
        recordName: service.name, recordRef: service.slug || service.name,
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { deleted: true, archived: true, _id: service._id, action: 'soft_deleted' };
    },
  },
  training_video: {
    module: 'content',
    label: 'Training Video',
    requesterPermission: 'content.delete',
    async loadSnapshot(id) {
      const doc = await TrainingVideo.findById(oid(id, 'training video')).select('title audience source videoUrl isDeleted').lean();
      if (!doc || doc.isDeleted) throw httpError(404, 'Training video not found');
      return { recordName: doc.title || String(doc._id), recordRef: doc.audience || String(doc._id), beforeSnapshot: { title: doc.title, audience: doc.audience } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const row = await TrainingVideo.findById(oid(recordId, 'training video'));
      if (!row || row.isDeleted) throw httpError(404, 'Training video not found');
      const snapshot = { isPublished: row.isPublished };
      row.isDeleted = true;
      row.deletedAt = new Date();
      row.deletedBy = actorId || null;
      row.deleteReason = String(reason || '');
      row.deleteRequestId = requestId || null;
      row.isPublished = false;
      await row.save();
      await recordSoftDelete({
        recordType: 'training_video', recordId: row._id, module: 'content',
        recordName: row.title || String(row._id), recordRef: row.audience || String(row._id),
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { _id: row._id, action: 'soft_deleted' };
    },
  },
  // Dynamic vehicle management: deleting a record also takes it out of the parcel policy (one transaction).
  vehicle_category: {
    module: 'parcels',
    label: 'Parcel Vehicle',
    requesterPermission: 'parcels.delete',
    async loadSnapshot(id) {
      const doc = await VehicleCategory.findById(oid(id, 'vehicle')).select('code name status isDeleted version builtIn versions.action').lean();
      if (!doc || doc.isDeleted) throw httpError(404, 'Vehicle not found');
      if (doc.builtIn === true || doc.versions?.[0]?.action === 'imported') throw httpError(409, `${doc.name} is a built-in vehicle and cannot be deleted. Hide or archive it instead.`);
      return { recordName: doc.name, recordRef: doc.code, beforeSnapshot: { code: doc.code, name: doc.name, status: doc.status, version: doc.version } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const { rec, snapshot } = await softDeleteVehicleRecord('vehicle_category', recordId, { actorId, reason, requestId });
      await recordSoftDelete({
        recordType: 'vehicle_category', recordId: rec._id, module: 'parcels', recordName: rec.name, recordRef: rec.code,
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { _id: rec._id, action: 'soft_deleted' };
    },
  },
  rider_vehicle_type: {
    module: 'parcels',
    label: 'Rider Vehicle Type',
    requesterPermission: 'parcels.delete',
    async loadSnapshot(id) {
      const doc = await RiderVehicleType.findById(oid(id, 'rider vehicle type')).select('key name builtIn isDeleted version').lean();
      if (!doc || doc.isDeleted) throw httpError(404, 'Rider vehicle type not found');
      if (doc.builtIn) throw httpError(409, 'Built-in rider vehicle types cannot be deleted. Close them for new riders instead.');
      return { recordName: doc.name, recordRef: doc.key, beforeSnapshot: { key: doc.key, name: doc.name, version: doc.version } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const { rec, snapshot } = await softDeleteVehicleRecord('rider_vehicle_type', recordId, { actorId, reason, requestId });
      await recordSoftDelete({
        recordType: 'rider_vehicle_type', recordId: rec._id, module: 'parcels', recordName: rec.name, recordRef: rec.key,
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { _id: rec._id, action: 'soft_deleted' };
    },
  },
  // Booking types (Home Shifting …): deleting one also takes it out of the parcel settings (one transaction).
  parcel_booking_type: {
    module: 'parcels',
    label: 'Parcel Booking Type',
    requesterPermission: 'parcels.delete',
    async loadSnapshot(id) {
      const doc = await ParcelBookingType.findById(oid(id, 'booking type')).select('code name status builtIn isDeleted version').lean();
      if (!doc || doc.isDeleted) throw httpError(404, 'Booking type not found');
      if (doc.builtIn) throw httpError(409, 'Send Parcel is built in and cannot be deleted. Hide it instead.');
      return { recordName: doc.name, recordRef: doc.code, beforeSnapshot: { code: doc.code, name: doc.name, status: doc.status, version: doc.version } };
    },
    async executeDelete({ recordId, actorId, reason = '', requestId = null, approvedBy = null, approvedAt = null, soleSuperAdmin = false }) {
      const { rec, snapshot } = await softDeleteBookingType(recordId, { actorId, reason, requestId });
      await recordSoftDelete({
        recordType: 'parcel_booking_type', recordId: rec._id, module: 'parcels', recordName: rec.name, recordRef: rec.code,
        actorId, reason, requestId, approvedBy, approvedAt, soleSuperAdmin, snapshot,
      });
      return { _id: rec._id, action: 'soft_deleted' };
    },
  },
};

const readDeleteInput = (req) => ({
  reason: String(req.body?.reason ?? req.query?.reason ?? req.headers?.['x-delete-reason'] ?? '').trim().slice(0, 500),
  confirmText: String(req.body?.confirmText ?? req.query?.confirmText ?? req.headers?.['x-delete-confirm'] ?? '').trim(),
});

/**
 * Enforces Super Admin delete approval on every admin delete endpoint.
 *
 * - If inside an approved execution (`req.internalApprovalExecution`): allow.
 * - If delete approval is disabled for this module in `ApprovalPolicy`: allow.
 * - If caller is the ONLY active genuine Super Admin (`role === 'superAdmin'`):
 *   require reason (5-500 chars) + typed `DELETE` confirmation, then allow and audit
 *   explicitly with `"Sole Super Admin – no second approver"`.
 * - Otherwise (staff, Deputy Super Admin, or any Super Admin when 2+ active Super Admins exist):
 *   block with HTTP 409 `APPROVAL_REQUIRED`.
 */
export const assertDirectDeleteAllowed = async ({ recordType, recordId, req, recordName = '' }) => {
  if (req?.internalApprovalExecution) return { mode: 'approved_execution' };
  const def = RECORD_TYPES[recordType];
  if (!def) throw httpError(400, `Unsupported record type: ${recordType}`);

  const required = await isRecordOperationRequired('record_delete', def.module);
  if (!required) {
    return { mode: 'policy_disabled', module: def.module };
  }

  const activeSuperAdmins = await countActiveSuperAdmins();
  const genuineSuper = isSuperAdmin(req.user) && Boolean(req.user?.isActive);

  if (genuineSuper && activeSuperAdmins <= 1) {
    const { reason, confirmText } = readDeleteInput(req);
    if (reason.length < 5 || confirmText !== 'DELETE') {
      throw httpError(
        400,
        'Sole Super Admin direct deletion requires a reason (5–500 characters) and typed confirmation "DELETE".',
        { code: 'SOLE_SUPER_ADMIN_CONFIRM_REQUIRED', operation: 'record_delete', module: def.module, recordType, recordId: String(recordId), activeSuperAdminCount: activeSuperAdmins },
      );
    }
    // The audit entry is written by executeDirectSoftDelete once the delete has actually succeeded or failed.
    return { mode: 'sole_super_admin', reason, note: SOLE_SUPER_ADMIN_NOTE, recordName };
  }

  throw httpError(
    409,
    `Deleting this ${def.label.toLowerCase()} requires Super Admin approval. Submit a delete request with a reason first.`,
    {
      code: 'APPROVAL_REQUIRED',
      operation: 'record_delete',
      module: def.module,
      recordType,
      recordId: String(recordId),
      activeSuperAdminCount: activeSuperAdmins,
    },
  );
};

/**
 * The one way a record is soft-deleted (direct deletes and approved requests). Keeps the record and its Recycle Bin
 * entry consistent without a transaction:
 *   1. reserve the entry as `deleting` (nothing visible changes yet);
 *   2. run the type's delete handler, which changes the record and finalises that same entry to `deleted`;
 *   3. if the handler fails, look at the record: still active -> drop the reservation and report the error;
 *      already soft-deleted (a later step failed) -> finalise the entry, so the record is never deleted without a
 *      Recycle Bin entry. If even that write fails, the `deleting` entry is settled by the reconciler.
 * A retry on an already deleted record fails in the handler (404) and drops its own reservation: no duplicates.
 */
export const runSoftDelete = async (recordType, args) => {
  const def = RECORD_TYPES[recordType];
  if (!def) throw httpError(400, `Unsupported record type: ${recordType}`);
  const recordId = oid(args.recordId, def.label.toLowerCase());
  const info = await def.loadSnapshot(recordId);

  const reservation = await RecycleBinItem.create({
    recordType,
    recordId,
    module: def.module,
    recordName: String(info?.recordName || ''),
    recordRef: String(info?.recordRef || ''),
    status: 'deleting',
    ...buildLeaseFields('soft_delete'),
    deletedBy: args.actorId || null,
    deletedAt: new Date(),
    deleteReason: String(args.reason || ''),
    deleteRequestId: args.requestId || null,
    approvedBy: args.approvedBy || null,
    approvedAt: args.approvedAt || null,
    soleSuperAdmin: Boolean(args.soleSuperAdmin),
    snapshot: info?.beforeSnapshot || null,
  });

  const ctx = { reservationId: reservation._id, leaseToken: reservation.leaseToken, finalised: false };
  const finalise = () => RecycleBinItem.updateOne(
    { _id: reservation._id, status: 'deleting', leaseToken: reservation.leaseToken },
    { $set: { status: 'deleted', ...CLEAR_LEASE_FIELDS } },
  );
  try {
    const out = await softDeleteContext.run(ctx, () => withLeaseHeartbeat(reservation, () => def.executeDelete({ ...args, recordId })));
    if (!ctx.finalised) await finalise();
    return out;
  } catch (error) {
    let state = null;
    try { state = await recordStateOf(recordType, recordId); } catch { /* unknown: the reconciler decides later */ }
    if (state === 'deleted') {
      // The record is already soft-deleted; only a later step failed. Keep the record and its entry together.
      let pending = false;
      try { if (!ctx.finalised) await finalise(); } catch { pending = true; }
      console.error(`[SOFT DELETE] ${recordType} ${recordId} was deleted but a later step failed: ${error.message}${pending ? ' (Recycle Bin entry will be completed by the reconciler)' : ''}`);
      return { _id: recordId, action: 'soft_deleted', ...(pending ? { recycleBinPending: true } : {}) };
    }
    if (state === 'active' || state === 'missing') {
      await RecycleBinItem.deleteOne({ _id: reservation._id, status: 'deleting', leaseToken: reservation.leaseToken }).catch(() => {});
    }
    throw error;
  }
};

export const executeDirectSoftDelete = async ({ recordType, recordId, req, gate, payload }) => {
  const def = RECORD_TYPES[recordType];
  if (!def) throw httpError(400, `Unsupported record type: ${recordType}`);
  const sole = gate?.mode === 'sole_super_admin';
  const run = () => runSoftDelete(recordType, {
    recordId,
    actorId: req.user._id,
    reason: gate?.reason || String(req.body?.reason || '').trim(),
    approvedBy: sole ? req.user._id : null,
    approvedAt: sole ? new Date() : null,
    soleSuperAdmin: sole,
    payload,
  });
  if (!sole) return run();

  const audit = {
    req, action: 'record.delete_sole_super_admin', module: def.module, recordType, recordId,
    recordName: gate.recordName, reason: gate.reason, label: `Direct delete of ${def.label}`,
  };
  let out;
  try {
    out = await run();
  } catch (error) {
    await auditSoleSuperAdminOutcome({ ...audit, error });
    throw error;
  }
  await auditSoleSuperAdminOutcome(audit);
  return out;
};
