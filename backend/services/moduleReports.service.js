import mongoose from 'mongoose';
import User from '../models/User.js';
import Seller from '../models/Seller.js';
import Product from '../models/Product.js';
import Category from '../models/Category.js';
import Order from '../models/Order.js';
import Return from '../models/Return.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import ParcelDelivery from '../models/ParcelDelivery.js';
import Coupon from '../models/Coupon.js';
import Campaign from '../models/Campaign.js';
import Banner from '../models/Banner.js';
import NotificationBroadcast from '../models/NotificationBroadcast.js';
import SellerPromotion from '../models/SellerPromotion.js';
import SellerPayout from '../models/SellerPayout.js';
import DeliveryPayout from '../models/DeliveryPayout.js';
import WalletLedger from '../models/WalletLedger.js';
import Ticket from '../models/Ticket.js';
import ServiceApplication from '../models/ServiceApplication.js';
import FbbShipment from '../models/FbbShipment.js';
import TrainingVideo from '../models/TrainingVideo.js';
import RecycleBinItem from '../models/RecycleBinItem.js';
import ApprovalRequest, { APPROVAL_STATUSES } from '../models/ApprovalRequest.js';
import AdminAuditLog from '../models/AdminAuditLog.js';
import { ADMIN_MODULES, isSuperAdmin } from '../constants/adminPermissions.js';
import { effectiveAccess, canDo } from './adminRbac.service.js';
import { buildScopedMongoFilter } from './recordAccess.service.js';
import { resolveMaskedFieldsForRequest, maskPhoneValue, maskEmailValue } from './masking.service.js';
import { RECORD_DELETE_MODULES } from './recordDeleteApproval.service.js';
import { httpError } from '../utils/response.js';
import { customerAudienceFilter } from './customerAudience.service.js';
import { TICKET_STATUSES } from '../constants/enums.js';
import { istDate, istDateTime } from '../utils/xlsxReport.js';

/**
 * Phase 4 — module reports. Every admin module gets a list of read-only reports: pick module → report → filters
 * (date range in India days, status, search) → table → Excel. A report is a plain description (model, filters,
 * columns) run by one generic runner, so permissions, record scopes and masking are applied the same way everywhere:
 *   - view:     Super Admin, or `<module>.view` (legacy admins keep today's broad access);
 *   - download: Super Admin, or `<module>.export` / `reports.export`;
 *   - record scopes (assigned / department) narrow rows through buildScopedMongoFilter where a report sets `scope`;
 *   - contact columns carry a masking key and are masked unless the caller may see that field.
 * The `access` module (approvals, audit log) is Super Admin only, like Access & Security.
 */

export const MAX_EXPORT_ROWS = 20000;
const MAX_PAGE_SIZE = 100;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const ynLabel = (v) => (v ? 'Yes' : 'No');
const words = (v) => (v ? String(v).replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) : '');
const enumOptions = (values) => values.map((v) => [v, words(v)]);
const rupeesFromPaise = (p) => (Number.isFinite(Number(p)) ? Math.round(Number(p)) / 100 : null);
const sellerName = (s) => s?.storeDetails?.name || s?.businessName || '';
const statusOf = (field, values) => ({ field, options: enumOptions(values) });

/** A RecycleBinItem report scoped to one module ("Deleted & restored items"). */
const deletedItemsReport = (module) => ({
  key: 'deleted_items',
  label: 'Deleted & restored items',
  description: 'Items moved to the Recycle Bin from this module, and what happened to them.',
  model: RecycleBinItem,
  base: { module, status: { $ne: 'deleting' } }, // a 'deleting' entry is an in-flight reservation, not a deleted item
  dateField: 'deletedAt',
  status: statusOf('status', ['deleted', 'restored', 'permanently_deleted']),
  search: ['recordName', 'recordRef', 'deleteReason'],
  populate: [['deletedBy', 'name'], ['approvedBy', 'name'], ['restoredBy', 'name']],
  columns: [
    { label: 'Item', get: (r) => r.recordName },
    { label: 'Type', get: (r) => words(r.recordType) },
    { label: 'Reference', get: (r) => r.recordRef },
    { label: 'Deleted on', type: 'datetime', get: (r) => r.deletedAt },
    { label: 'Deleted by', get: (r) => r.deletedBy?.name },
    { label: 'Reason', get: (r) => r.deleteReason, width: 40 },
    { label: 'Approved by', get: (r) => (r.soleSuperAdmin ? 'Sole Super Admin' : r.approvedBy?.name) },
    { label: 'Status', get: (r) => words(r.status) },
    { label: 'Restored by', get: (r) => r.restoredBy?.name },
    { label: 'Restored on', type: 'datetime', get: (r) => r.restoredAt },
  ],
});

export const MODULE_REPORTS = {
  customers: [
    {
      key: 'customer_list',
      label: 'Customers',
      description: 'Customer accounts with status and wallet balance. Date range = joined on.',
      model: User,
      scope: 'customers',
      softDelete: true,
      base: { roles: 'buyer' },
      // Seller and rider accounts also carry the buyer role: count only real customers, like the rest of admin.
      audience: customerAudienceFilter,
      dateField: 'createdAt',
      status: { field: 'isActive', options: [['active', 'Active'], ['blocked', 'Blocked']], map: { active: true, blocked: false } },
      search: ['name', 'phone', 'email'],
      columns: [
        { label: 'Name', get: (r) => r.name },
        { label: 'Phone', mask: 'customer_phone', get: (r) => r.phone },
        { label: 'Email', mask: 'customer_email', get: (r) => r.email },
        { label: 'Status', get: (r) => (r.isActive ? 'Active' : 'Blocked') },
        { label: 'Wallet balance', type: 'rupees', get: (r) => r.wallet?.balance ?? 0 },
        { label: 'Joined', type: 'datetime', get: (r) => r.createdAt },
      ],
    },
  ],
  customer_wallets: [
    {
      key: 'wallet_ledger',
      label: 'Wallet transactions',
      description: 'Every credit and debit on customer wallets.',
      model: WalletLedger,
      dateField: 'createdAt',
      status: { field: 'direction', options: [['credit', 'Credits'], ['debit', 'Debits']] },
      search: ['description'],
      populate: [['userId', 'name phone']],
      columns: [
        { label: 'Date', type: 'datetime', get: (r) => r.createdAt },
        { label: 'Customer', get: (r) => r.userId?.name },
        { label: 'Phone', mask: 'customer_phone', get: (r) => r.userId?.phone },
        { label: 'Type', get: (r) => words(r.type) },
        { label: 'Credit / debit', get: (r) => words(r.direction) },
        { label: 'Amount', type: 'rupees', get: (r) => r.amount },
        { label: 'Balance after', type: 'rupees', get: (r) => r.balanceAfter },
        { label: 'Description', get: (r) => r.description, width: 40 },
      ],
    },
  ],
  sellers: [
    {
      key: 'seller_list',
      label: 'Vendors',
      description: 'Vendor accounts with approval status. Date range = registered on.',
      model: Seller,
      scope: 'sellers',
      softDelete: true,
      dateField: 'createdAt',
      status: statusOf('status', ['incomplete', 'pending', 'under_review', 'approved', 'rejected', 'suspended']),
      search: ['businessName', 'storeDetails.name', 'phone', 'email', 'gstin'],
      columns: [
        { label: 'Store', get: (r) => r.storeDetails?.name },
        { label: 'Business', get: (r) => r.businessName },
        { label: 'Phone', mask: 'seller_contact', get: (r) => r.phone },
        { label: 'Email', mask: 'seller_contact', get: (r) => r.email },
        { label: 'City', get: (r) => r.storeDetails?.city },
        { label: 'State', get: (r) => r.storeDetails?.state },
        { label: 'GSTIN', get: (r) => r.gstin },
        { label: 'Status', get: (r) => words(r.status) },
        { label: 'Registered', type: 'datetime', get: (r) => r.createdAt },
      ],
    },
  ],
  products: [
    {
      key: 'product_list',
      label: 'Product catalogue',
      description: 'Products with seller, category, price, stock and approval status. Date range = added on.',
      model: Product,
      scope: 'products',
      softDelete: true,
      dateField: 'createdAt',
      status: {
        field: 'status',
        options: [['pending', 'Pending approval'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['inactive', 'Inactive'], ['out_of_stock', 'Out of stock'], ['low_stock', 'Low stock (under 10)']],
        map: { inactive: { isActive: false }, out_of_stock: { stock: { $lte: 0 } }, low_stock: { stock: { $gt: 0, $lt: 10 } } },
      },
      search: ['name', 'sku'],
      populate: [['sellerId', 'businessName storeDetails.name'], ['category', 'name'], ['subCategory', 'name']],
      columns: [
        { label: 'Product', get: (r) => r.name, width: 40 },
        { label: 'SKU', get: (r) => r.sku },
        { label: 'Seller', get: (r) => sellerName(r.sellerId) },
        { label: 'Category', get: (r) => r.category?.name },
        { label: 'Sub-category', get: (r) => r.subCategory?.name },
        { label: 'Storefront', get: (r) => words(r.type) },
        { label: 'Price', type: 'rupees', get: (r) => r.price },
        { label: 'MRP', type: 'rupees', get: (r) => r.mrp },
        { label: 'Stock', type: 'number', get: (r) => r.stock },
        { label: 'Approval', get: (r) => words(r.status) },
        { label: 'Active', type: 'bool', get: (r) => r.isActive },
        { label: 'Added', type: 'datetime', get: (r) => r.createdAt },
      ],
    },
  ],
  catalog: [
    {
      key: 'category_list',
      label: 'Categories',
      description: 'Categories and sub-categories of both storefronts.',
      model: Category,
      softDelete: true,
      dateField: 'createdAt',
      status: { field: 'isActive', options: [['active', 'Active'], ['inactive', 'Inactive']], map: { active: true, inactive: false } },
      search: ['name', 'slug'],
      populate: [['parent', 'name']],
      columns: [
        { label: 'Category', get: (r) => r.name },
        { label: 'Parent', get: (r) => r.parent?.name || '— (top level)' },
        { label: 'Storefront', get: (r) => words(r.type) },
        { label: 'Slug', get: (r) => r.slug },
        { label: 'Active', type: 'bool', get: (r) => r.isActive },
        { label: 'Created', type: 'datetime', get: (r) => r.createdAt },
      ],
    },
  ],
  orders: [
    {
      key: 'order_list',
      label: 'Orders',
      description: 'Orders with customer, amount, payment and status. Date range = placed on.',
      model: Order,
      scope: 'orders',
      dateField: 'createdAt',
      status: statusOf('status', ['placed', 'confirmed', 'preparing', 'dispatched', 'out_for_delivery', 'delivered', 'cancelled', 'return_requested', 'returned', 'refunded']),
      extraFilter: { field: 'paymentMethod', label: 'Payment', options: [['online', 'Online'], ['wallet', 'Wallet'], ['cod', 'Cash on delivery']] },
      search: ['orderNo'],
      populate: [['userId', 'name phone']],
      columns: [
        { label: 'Order no', get: (r) => r.orderNo },
        { label: 'Placed', type: 'datetime', get: (r) => r.createdAt },
        { label: 'Customer', get: (r) => r.userId?.name },
        { label: 'Phone', mask: 'customer_phone', get: (r) => r.userId?.phone },
        { label: 'Items', type: 'number', get: (r) => (Array.isArray(r.items) ? r.items.length : 0) },
        { label: 'Total', type: 'rupees', get: (r) => r.pricing?.totalAmount },
        { label: 'Coupon', get: (r) => r.pricing?.couponCode },
        { label: 'Payment', get: (r) => (r.paymentMethod === 'cod' ? 'Cash on delivery' : words(r.paymentMethod)) },
        { label: 'Delivery', get: (r) => words(r.deliveryType) },
        { label: 'Status', get: (r) => words(r.status) },
      ],
    },
  ],
  returns: [
    {
      key: 'return_list',
      label: 'Returns & refunds',
      description: 'Return requests with reason, resolution and refund. Date range = requested on.',
      model: Return,
      scope: 'returns',
      dateField: 'requestedAt',
      status: statusOf('status', ['RETURN_REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'AWAITING_RETURN', 'RETURN_RECEIVED', 'REFUND_PENDING', 'REFUND_FAILED', 'REFUNDED', 'REJECTED', 'CANCELLED', 'EXCHANGED']),
      extraFilter: { field: 'resolution', label: 'Resolution', options: [['REFUND', 'Refund'], ['EXCHANGE', 'Exchange']] },
      search: ['returnNumber', 'productName'],
      populate: [['sellerId', 'businessName storeDetails.name']],
      columns: [
        { label: 'Return no', get: (r) => r.returnNumber },
        { label: 'Requested', type: 'datetime', get: (r) => r.requestedAt || r.createdAt },
        { label: 'Product', get: (r) => r.productName, width: 36 },
        { label: 'Qty', type: 'number', get: (r) => r.quantity },
        { label: 'Seller', get: (r) => sellerName(r.sellerId) },
        { label: 'Reason', get: (r) => words(r.reason) },
        { label: 'Resolution', get: (r) => words(r.resolution) },
        { label: 'Refund', type: 'rupees', get: (r) => r.refundAmount },
        { label: 'Status', get: (r) => words(r.status) },
      ],
    },
  ],
  delivery: [
    {
      key: 'rider_list',
      label: 'Delivery partners',
      description: 'Riders with vehicle, status and deliveries. Date range = joined on.',
      model: DeliveryPartner,
      scope: 'delivery',
      softDelete: true,
      dateField: 'createdAt',
      status: statusOf('status', ['incomplete', 'pending', 'under_review', 'approved', 'rejected', 'suspended']),
      search: ['vehicleNo', 'vehicleType'],
      populate: [['userId', 'name phone']],
      columns: [
        { label: 'Name', get: (r) => r.userId?.name },
        { label: 'Phone', mask: 'delivery_contact', get: (r) => r.userId?.phone },
        { label: 'Vehicle', get: (r) => words(r.vehicleType) },
        { label: 'Vehicle no', get: (r) => r.vehicleNo },
        { label: 'Online now', type: 'bool', get: (r) => r.isAvailable },
        { label: 'Deliveries', type: 'number', get: (r) => r.totalDeliveries || 0 },
        { label: 'Status', get: (r) => words(r.status) },
        { label: 'Joined', type: 'datetime', get: (r) => r.createdAt },
      ],
    },
  ],
  parcels: [
    {
      key: 'parcel_list',
      label: 'Parcel bookings',
      description: 'Parcel deliveries with status, payment and fare. Date range = booked on.',
      model: ParcelDelivery,
      scope: 'parcels',
      dateField: 'createdAt',
      status: statusOf('status', ['payment_pending', 'payment_failed', 'searching_for_driver', 'needs_admin_assignment', 'driver_assigned', 'driver_arriving', 'arrived_at_pickup', 'picked_up', 'in_transit', 'arrived_at_dropoff', 'delivered', 'cancellation_review', 'cancelled', 'delivery_failed']),
      extraFilter: { field: 'paymentMethod', label: 'Payment', options: [['online', 'Online'], ['pay_driver', 'Pay the rider']] },
      search: ['reference'],
      columns: [
        { label: 'Reference', get: (r) => r.reference },
        { label: 'Booked', type: 'datetime', get: (r) => r.createdAt },
        { label: 'Status', get: (r) => words(r.status) },
        { label: 'Payment', get: (r) => (r.paymentMethod === 'pay_driver' ? 'Pay the rider' : words(r.paymentMethod)) },
        { label: 'Payment status', get: (r) => words(r.paymentStatus) },
        { label: 'Fare', type: 'rupees', get: (r) => rupeesFromPaise(r.pricing?.totalPaise) },
      ],
    },
  ],
  marketing: [
    {
      key: 'coupon_list',
      label: 'Coupons',
      description: 'Coupons with value, usage and validity. Date range = created on.',
      model: Coupon,
      softDelete: true,
      dateField: 'createdAt',
      status: { field: 'isActive', options: [['active', 'Active'], ['inactive', 'Inactive']], map: { active: true, inactive: false } },
      search: ['code', 'title'],
      columns: [
        { label: 'Code', get: (r) => r.code },
        { label: 'Title', get: (r) => r.title },
        { label: 'Type', get: (r) => words(r.discountType) },
        { label: 'Value', type: 'number', get: (r) => r.value },
        { label: 'Storefront', get: (r) => words(r.channel) },
        { label: 'Times used', type: 'number', get: (r) => r.usedCount || 0 },
        { label: 'Starts', type: 'datetime', get: (r) => r.startsAt },
        { label: 'Expires', type: 'datetime', get: (r) => r.expiresAt },
        { label: 'Active', type: 'bool', get: (r) => r.isActive },
      ],
    },
    {
      key: 'campaign_list',
      label: 'Campaigns',
      description: 'Sale campaigns and their dates. Date range = created on.',
      model: Campaign,
      softDelete: true,
      dateField: 'createdAt',
      status: { field: 'isEnabled', options: [['enabled', 'Enabled'], ['disabled', 'Disabled']], map: { enabled: true, disabled: false } },
      search: ['name'],
      columns: [
        { label: 'Campaign', get: (r) => r.name },
        { label: 'Starts', type: 'datetime', get: (r) => r.startAt },
        { label: 'Ends', type: 'datetime', get: (r) => r.endAt },
        { label: 'Enabled', type: 'bool', get: (r) => r.isEnabled },
        { label: 'Draft', type: 'bool', get: (r) => r.isDraft },
        { label: 'Created', type: 'datetime', get: (r) => r.createdAt },
      ],
    },
    {
      key: 'banner_list',
      label: 'Banners',
      description: 'Home and studio banners. Date range = created on.',
      model: Banner,
      softDelete: true,
      dateField: 'createdAt',
      status: { field: 'isActive', options: [['active', 'Active'], ['inactive', 'Inactive']], map: { active: true, inactive: false } },
      search: ['title'],
      columns: [
        { label: 'Title', get: (r) => r.title },
        { label: 'Placement', get: (r) => words(r.placement) },
        { label: 'Active', type: 'bool', get: (r) => r.isActive },
        { label: 'Archived', type: 'bool', get: (r) => r.isArchived },
        { label: 'Starts', type: 'datetime', get: (r) => r.startDate },
        { label: 'Ends', type: 'datetime', get: (r) => r.endDate },
      ],
    },
    {
      key: 'broadcast_list',
      label: 'Notification broadcasts',
      description: 'Push broadcasts and when they were sent. Date range = created on.',
      model: NotificationBroadcast,
      softDelete: true,
      dateField: 'createdAt',
      status: statusOf('status', ['DRAFT', 'SCHEDULED', 'PROCESSING', 'SENT', 'PARTIALLY_SENT', 'FAILED', 'CANCELLED']),
      search: ['title'],
      columns: [
        { label: 'Title', get: (r) => r.title, width: 36 },
        { label: 'Status', get: (r) => words(r.status) },
        { label: 'Scheduled for', type: 'datetime', get: (r) => r.scheduledAt },
        { label: 'Sent', type: 'datetime', get: (r) => r.sentAt },
        { label: 'Created', type: 'datetime', get: (r) => r.createdAt },
      ],
    },
  ],
  advertising: [
    {
      key: 'ad_campaign_list',
      label: 'Seller ad campaigns',
      description: 'Sponsored-category ad campaigns with review, payment and delivery state. Date range = created on.',
      model: SellerPromotion,
      base: { advertisingVersion: 2 },
      dateField: 'createdAt',
      status: { field: 'advertising.review', options: enumOptions(['DRAFT', 'PENDING_REVIEW', 'CHANGES_REQUESTED', 'APPROVED', 'REJECTED']) },
      extraFilter: { field: 'advertising.funding', label: 'Payment', options: enumOptions(['UNPAID', 'PAYMENT_PENDING', 'FUNDED', 'PAYMENT_FAILED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED', 'RECONCILIATION_REQUIRED']) },
      search: ['title', 'packageNameSnapshot'],
      populate: [['sellerId', 'businessName storeDetails.name']],
      columns: [
        { label: 'Campaign', get: (r) => r.title },
        { label: 'Seller', get: (r) => sellerName(r.sellerId) },
        { label: 'Storefront', get: (r) => words(r.module) },
        { label: 'Package', get: (r) => r.packageNameSnapshot },
        { label: 'Review', get: (r) => words(r.advertising?.review) },
        { label: 'Payment', get: (r) => words(r.advertising?.funding) },
        { label: 'Delivery', get: (r) => words(r.advertising?.delivery) },
        { label: 'Submitted', type: 'datetime', get: (r) => r.submittedAt },
        { label: 'Created', type: 'datetime', get: (r) => r.createdAt },
      ],
    },
  ],
  finance: [
    {
      key: 'seller_payouts',
      label: 'Seller payouts',
      description: 'Payout requests from sellers. Date range = requested on.',
      model: SellerPayout,
      dateField: 'createdAt',
      status: statusOf('status', ['PENDING', 'APPROVED', 'REJECTED']),
      search: ['payoutNo', 'transactionRef'],
      populate: [['sellerId', 'businessName storeDetails.name']],
      columns: [
        { label: 'Payout no', get: (r) => r.payoutNo },
        { label: 'Seller', get: (r) => sellerName(r.sellerId) },
        { label: 'Amount', type: 'rupees', get: (r) => r.amount },
        { label: 'Status', get: (r) => words(r.status) },
        { label: 'Requested', type: 'datetime', get: (r) => r.requestedAt || r.createdAt },
        { label: 'Processed', type: 'datetime', get: (r) => r.processedAt },
        { label: 'Transaction ref', get: (r) => r.transactionRef },
      ],
    },
    {
      key: 'rider_payouts',
      label: 'Rider payouts',
      description: 'Payouts to delivery partners. Date range = created on.',
      model: DeliveryPayout,
      dateField: 'createdAt',
      status: statusOf('status', ['pending', 'completed', 'rejected']),
      populate: [['partnerId', 'vehicleNo userId', { path: 'userId', select: 'name' }]],
      columns: [
        { label: 'Rider', get: (r) => r.partnerId?.userId?.name || r.partnerId?.vehicleNo },
        { label: 'Amount', type: 'rupees', get: (r) => r.amount },
        { label: 'Status', get: (r) => words(r.status) },
        { label: 'Created', type: 'datetime', get: (r) => r.createdAt },
      ],
    },
  ],
  support: [
    {
      key: 'ticket_list',
      label: 'Support tickets',
      description: 'Tickets raised by customers, sellers and riders. Date range = raised on.',
      model: Ticket,
      dateField: 'createdAt',
      status: statusOf('status', TICKET_STATUSES),
      search: ['ticketNumber', 'subject'],
      columns: [
        { label: 'Ticket no', get: (r) => r.ticketNumber },
        { label: 'Subject', get: (r) => r.subject, width: 40 },
        { label: 'Category', get: (r) => words(r.category) },
        { label: 'Raised by', get: (r) => r.userName },
        { label: 'Role', get: (r) => words(r.requesterRole) },
        { label: 'Status', get: (r) => words(r.status) },
        { label: 'Raised', type: 'datetime', get: (r) => r.createdAt },
      ],
    },
  ],
  services: [
    {
      key: 'service_applications',
      label: 'Service applications',
      description: 'Legal, GST and other service requests. Date range = applied on.',
      model: ServiceApplication,
      dateField: 'createdAt',
      status: statusOf('status', ['submitted', 'under_review', 'information_required', 'in_progress', 'awaiting_payment', 'payment_verified', 'completed_pending_admin_verification', 'completed', 'rejected', 'cancelled', 'refund_processing', 'refunded', 'disputed']),
      extraFilter: { field: 'applicantType', label: 'Applicant', options: [['vendor', 'Vendors'], ['customer', 'Customers']] },
      populate: [['service', 'name'], ['user', 'name']],
      columns: [
        { label: 'Service', get: (r) => r.service?.name },
        { label: 'Applicant', get: (r) => r.user?.name },
        { label: 'Applicant type', get: (r) => words(r.applicantType) },
        { label: 'Status', get: (r) => words(r.status) },
        { label: 'Applied', type: 'datetime', get: (r) => r.createdAt },
      ],
    },
  ],
  inventory_fbb: [
    {
      key: 'fbb_shipments',
      label: 'FBB inbound shipments',
      description: 'Stock sent by sellers to the Bulkimart warehouse. Date range = created on.',
      model: FbbShipment,
      dateField: 'createdAt',
      status: statusOf('status', ['pickup_requested', 'pickup_scheduled', 'in_transit', 'received', 'cancelled']),
      search: ['shipmentNo', 'invoiceNo'],
      populate: [['sellerId', 'businessName storeDetails.name']],
      columns: [
        { label: 'Shipment no', get: (r) => r.shipmentNo },
        { label: 'Seller', get: (r) => sellerName(r.sellerId) },
        { label: 'Invoice', get: (r) => r.invoiceNo },
        { label: 'Expected by', type: 'date', get: (r) => r.expectedBy },
        { label: 'Status', get: (r) => words(r.status) },
        { label: 'Created', type: 'datetime', get: (r) => r.createdAt },
      ],
    },
  ],
  content: [
    {
      key: 'training_videos',
      label: 'Training videos',
      description: 'Training videos for sellers and riders.',
      model: TrainingVideo,
      softDelete: true,
      dateField: 'createdAt',
      status: { field: 'audience', options: [['seller', 'Sellers'], ['delivery', 'Riders']] },
      search: ['title'],
      columns: [
        { label: 'Title', get: (r) => r.title, width: 40 },
        { label: 'Audience', get: (r) => (r.audience === 'delivery' ? 'Riders' : 'Sellers') },
        { label: 'Compulsory', type: 'bool', get: (r) => r.required },
        { label: 'Published', type: 'bool', get: (r) => r.isPublished },
        { label: 'Added', type: 'datetime', get: (r) => r.createdAt },
      ],
    },
  ],
  access: [
    {
      key: 'approval_requests',
      label: 'Approval requests',
      description: 'Delete, restore, money and export requests, who asked and who decided.',
      model: ApprovalRequest,
      dateField: 'createdAt',
      status: statusOf('status', APPROVAL_STATUSES),
      search: ['requestNo', 'recordName', 'recordRef', 'reason'],
      populate: [['requestedBy', 'name role'], ['decidedBy', 'name role']],
      columns: [
        { label: 'Request no', get: (r) => r.requestNo },
        { label: 'Operation', get: (r) => words(r.operation) },
        { label: 'Module', get: (r) => ADMIN_MODULES[r.module]?.label || r.module },
        { label: 'Item', get: (r) => r.recordName || r.recordRef, width: 32 },
        { label: 'Reason', get: (r) => r.reason, width: 36 },
        { label: 'Requested by', get: (r) => r.requestedBy?.name },
        { label: 'Status', get: (r) => words(r.status) },
        { label: 'Decided by', get: (r) => r.decidedBy?.name },
        { label: 'Decided on', type: 'datetime', get: (r) => r.decidedAt },
        { label: 'Created', type: 'datetime', get: (r) => r.createdAt },
      ],
    },
    {
      key: 'admin_activity',
      label: 'Admin activity (audit log)',
      description: 'Every admin change and sign-in, newest first.',
      model: AdminAuditLog,
      dateField: 'at',
      status: { field: 'outcome', options: [['success', 'Success'], ['denied', 'Denied'], ['failed', 'Failed']] },
      search: ['action', 'recordName', 'recordId', 'actorName', 'detail'],
      populate: [['actorId', 'name']],
      columns: [
        { label: 'When', type: 'datetime', get: (r) => r.at },
        { label: 'Staff', get: (r) => r.actorName || r.actorId?.name },
        { label: 'Role', get: (r) => r.actorRole },
        { label: 'Action', get: (r) => r.action },
        { label: 'Module', get: (r) => ADMIN_MODULES[r.module]?.label || r.module },
        { label: 'Item', get: (r) => r.recordName || r.recordId },
        { label: 'Result', get: (r) => words(r.outcome) },
        { label: 'Detail', get: (r) => r.detail, width: 48 },
        { label: 'Reason', get: (r) => r.reason, width: 32 },
      ],
    },
  ],
};

// Every module with a Recycle Bin also gets its "Deleted & restored items" report.
for (const mod of RECORD_DELETE_MODULES) {
  if (!MODULE_REPORTS[mod]) MODULE_REPORTS[mod] = [];
  MODULE_REPORTS[mod].push(deletedItemsReport(mod));
}

const SUPER_ADMIN_ONLY_MODULES = ['access'];

/* ------------------------------------------------------------------------------------------- permissions */

const accessFor = async (admin) => (isSuperAdmin(admin) ? { model: 'owner' } : effectiveAccess(admin));

const mayView = (admin, access, module) => {
  if (isSuperAdmin(admin)) return true;
  if (SUPER_ADMIN_ONLY_MODULES.includes(module)) return false;
  return canDo(access, `${module}.view`);
};

const mayExport = (admin, access, module) => {
  if (isSuperAdmin(admin)) return true;
  if (!mayView(admin, access, module)) return false;
  return canDo(access, `${module}.export`) || canDo(access, 'reports.export');
};

/** The modules and reports this admin may open, for the picker. */
export const listReportCatalogue = async (admin) => {
  const access = await accessFor(admin);
  return Object.entries(MODULE_REPORTS)
    .filter(([module]) => ADMIN_MODULES[module] && mayView(admin, access, module))
    .map(([module, reports]) => ({
      module,
      label: ADMIN_MODULES[module].label,
      canExport: mayExport(admin, access, module),
      reports: reports.map((r) => ({
        key: r.key,
        label: r.label,
        description: r.description || '',
        statusOptions: r.status?.options || [],
        extraFilter: r.extraFilter ? { label: r.extraFilter.label, options: r.extraFilter.options } : null,
        searchable: Boolean(r.search?.length),
        columns: r.columns.map((c) => ({ label: c.label, type: c.type || 'text' })),
      })),
    }));
};

const findReport = (module, key) => {
  if (!ADMIN_MODULES[module] || !MODULE_REPORTS[module]) throw httpError(404, 'Unknown report module');
  const report = MODULE_REPORTS[module].find((r) => r.key === key);
  if (!report) throw httpError(404, 'Unknown report');
  return report;
};

/* ------------------------------------------------------------------------------------------- query */

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const istDayStart = (day) => new Date(`${day}T00:00:00.000+05:30`);
const istDayEnd = (day) => new Date(`${day}T23:59:59.999+05:30`);

/** Validated filters from a query string. Dates are India days (YYYY-MM-DD). */
export const parseFilters = (report, query = {}) => {
  const from = String(query.from || '').trim();
  const to = String(query.to || '').trim();
  if (from && !DAY.test(from)) throw httpError(400, 'Invalid "from" date');
  if (to && !DAY.test(to)) throw httpError(400, 'Invalid "to" date');
  if (from && to && from > to) throw httpError(400, '"From" date cannot be after "To" date');
  const status = String(query.status || '').trim();
  if (status && status !== 'all' && !report.status?.options.some(([v]) => v === status)) throw httpError(400, 'Invalid status filter');
  const extra = String(query.extra || '').trim();
  if (extra && extra !== 'all' && !report.extraFilter?.options.some(([v]) => v === extra)) throw httpError(400, `Invalid ${report.extraFilter?.label || 'extra'} filter`);
  const search = String(query.search || '').trim().slice(0, 100);
  return { from, to, status: status === 'all' ? '' : status, extra: extra === 'all' ? '' : extra, search };
};

const buildFilter = (report, f) => {
  const filter = { ...(report.base || {}) };
  if (report.softDelete) filter.isDeleted = { $ne: true };
  if (f.from || f.to) {
    filter[report.dateField] = {};
    if (f.from) filter[report.dateField].$gte = istDayStart(f.from);
    if (f.to) filter[report.dateField].$lte = istDayEnd(f.to);
  }
  if (f.status && report.status) {
    const mapped = report.status.map?.[f.status];
    if (mapped !== undefined && mapped !== null && typeof mapped === 'object') Object.assign(filter, mapped);
    else filter[report.status.field] = mapped !== undefined ? mapped : f.status;
  }
  if (f.extra && report.extraFilter) filter[report.extraFilter.field] = f.extra;
  if (f.search && report.search?.length) {
    const rx = new RegExp(escapeRegex(f.search), 'i');
    filter.$or = report.search.map((field) => ({ [field]: rx }));
  }
  return filter;
};

const applyPopulate = (q, report) => {
  for (const [path, select, nested] of report.populate || []) {
    q = q.populate(nested ? { path, select, populate: nested } : { path, select });
  }
  return q;
};

const maskCell = (value, maskKey, maskedSet) => {
  if (!maskKey || !value || !maskedSet?.has(maskKey)) return value;
  return String(value).includes('@') ? maskEmailValue(String(value)) : maskPhoneValue(String(value));
};

const cellValue = (column, row, maskedSet) => {
  let v = column.get(row);
  v = maskCell(v, column.mask, maskedSet);
  if (column.type === 'datetime') return istDateTime(v);
  if (column.type === 'date') return istDate(v);
  if (column.type === 'bool') return v === undefined || v === null ? '' : ynLabel(v);
  if (column.type === 'rupees' || column.type === 'number') return v === undefined || v === null || v === '' ? null : Number(v);
  return v === undefined || v === null ? '' : String(v);
};

/** Runs one report. `exportAll` returns up to MAX_EXPORT_ROWS rows instead of one page. */
export const runModuleReport = async ({ req, module, key, query = {}, exportAll = false }) => {
  const report = findReport(module, key);
  const access = await accessFor(req.user);
  if (!mayView(req.user, access, module)) throw httpError(403, `You do not have permission to view ${ADMIN_MODULES[module].label} reports`);
  if (exportAll && !mayExport(req.user, access, module)) throw httpError(403, `You do not have permission to download ${ADMIN_MODULES[module].label} reports`);

  const filters = parseFilters(report, query);
  let filter = buildFilter(report, filters);
  if (report.model.schema?.path('isReview')) filter = { $and: [filter, { isReview: { $ne: true } }] };
  if (report.audience) filter = { $and: [filter, await report.audience()] };
  if (report.scope) ({ filter } = await buildScopedMongoFilter(req, report.scope, filter));
  const maskedSet = await resolveMaskedFieldsForRequest(req);

  const limit = exportAll ? MAX_EXPORT_ROWS : Math.min(Math.max(Number(query.limit) || 25, 1), MAX_PAGE_SIZE);
  const page = exportAll ? 1 : Math.max(Number(query.page) || 1, 1);

  const total = await report.model.countDocuments(filter);
  if (exportAll && total > MAX_EXPORT_ROWS) {
    throw httpError(413, `This report has ${total} rows. Narrow the date range or filters to ${MAX_EXPORT_ROWS} rows or fewer to download it.`, { code: 'EXPORT_TOO_LARGE', total });
  }
  let q = report.model.find(filter).sort({ [report.dateField]: -1, _id: -1 }).skip((page - 1) * limit).limit(limit);
  q = applyPopulate(q, report);
  const docs = await q.lean();

  return {
    module,
    moduleLabel: ADMIN_MODULES[module].label,
    report: { key: report.key, label: report.label, description: report.description || '' },
    filters,
    columns: report.columns.map((c) => ({ label: c.label, type: c.type || 'text', width: c.width })),
    rows: docs.map((d) => report.columns.map((c) => cellValue(c, d, maskedSet))),
    page,
    limit,
    total,
    pages: Math.max(1, Math.ceil(total / limit)),
    canExport: mayExport(req.user, access, module),
  };
};

/** Human-readable filter summary for the Excel header. */
export const describeFilters = (out) => {
  const report = findReport(out.module, out.report.key);
  const f = out.filters;
  const parts = [];
  const dmy = (d) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
  parts.push(f.from || f.to ? `Dates: ${f.from ? dmy(f.from) : 'start'} to ${f.to ? dmy(f.to) : 'today'} (India time)` : 'Dates: all');
  if (f.status) parts.push(`Status: ${report.status.options.find(([v]) => v === f.status)?.[1] || f.status}`);
  if (f.extra) parts.push(`${report.extraFilter.label}: ${report.extraFilter.options.find(([v]) => v === f.extra)?.[1] || f.extra}`);
  if (f.search) parts.push(`Search: "${f.search}"`);
  return parts.join(' · ');
};

/** Every field a report reads or filters on, for the schema-path test. */
export const reportFieldPaths = (report) => {
  const paths = new Set([report.dateField, ...(report.search || [])]);
  if (report.softDelete) paths.add('isDeleted');
  if (report.status?.field) paths.add(report.status.field);
  if (report.extraFilter?.field) paths.add(report.extraFilter.field);
  for (const k of Object.keys(report.base || {})) paths.add(k);
  for (const v of Object.values(report.status?.map || {})) if (v && typeof v === 'object') Object.keys(v).forEach((k) => paths.add(k));
  for (const [path] of report.populate || []) paths.add(path);
  return [...paths].filter(Boolean);
};

export const isValidReportId = (v) => mongoose.isValidObjectId(v);
