import { ORDER_REFUND_KEY } from '../services/orderRefund.service.js';
import { FLAG_LOW_COUNT, riderRatingSummary } from '../services/customerRating.service.js';
import { riderVehicleLabel } from '../utils/riderVehicles.js';
import { itemGrossExpression } from '../services/productGst.service.js';
import { itemGrossPaise } from '../services/productGst.service.js';
import { moneyPaise as dashboardMoneyPaise } from '../utils/financeMoney.js';
import { resolveVerifiedRiderPayout, riderFinancialSummary } from '../services/deliveryPayout.service.js';
import { requireFinanceOperation } from '../services/financeSafety.service.js';
import User from '../models/User.js';
import { saveWholesaleTransition } from '../services/wholesaleLifecycle.service.js';
import { notifySeller } from '../services/notification.service.js';
import { diffAuditFields, recordDomainAudit } from '../services/auditDiff.service.js';
import { assertDirectDeleteAllowed, executeDirectSoftDelete } from '../services/recordDeleteApproval.service.js';
import Seller from '../models/Seller.js';
import { recordFunnelEvent } from '../services/funnelTracking.service.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import Product from '../models/Product.js';
import Order from '../models/Order.js';
import { customerAudienceFilter, tagOtherRoles } from '../services/customerAudience.service.js';
import Payment from '../models/Payment.js';
import Category from '../models/Category.js';
import Ticket from '../models/Ticket.js';
import { applyApprovedRatings } from '../services/productRatings.service.js';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, created, paginated, getPagination, httpError } from '../utils/response.js';
import { ROLE, VENDOR_STATUS, APPROVAL, PAYOUT_MODES, CHANNEL, WHOLESALE_CHANNEL, WHOLESALE_REQUEST_STATUS } from '../constants/enums.js';
import mongoose from 'mongoose';
import Delivery from '../models/Delivery.js';
import DeliveryRate from '../models/DeliveryRate.js';
import DeliveryChargeSetting from '../models/DeliveryChargeSetting.js';
import RadiusSetting, { RADIUS_HARD_SAFETY_CEILING_KM } from '../models/RadiusSetting.js';
import { riderPayout, loadRates } from '../services/riderPay.service.js';
import { getDeliveryChargeSetting, loadDeliveryChargeSetting } from '../services/deliveryCharge.service.js';
import { getRadiusSetting, loadRadiusSetting } from '../services/radiusSetting.service.js';
import { parseQuickRadiusKm } from '../services/quickRadius.service.js';



import TicketMessage from '../models/TicketMessage.js';
import { chatsForTicket } from '../services/supportChat.service.js';
import NotificationModel from '../models/Notification.js';
import { uploadFileWithMeta } from '../services/cloudinary.service.js';
import { mediaContext } from '../services/media.service.js';
import { notifyRequester } from './ticket.controller.js';
import { NOTIFICATION_EVENT, notifyRider, notifyAllAdmins } from '../services/notification.service.js';
import DeliveryPayout from '../models/DeliveryPayout.js';
import Parcel from '../models/ParcelDelivery.js';
import SellerPayout from '../models/SellerPayout.js';
import { DELIVERY_PAYOUT_STATUS, DELIVERY_METHOD, DELIVERY_METHODS } from '../constants/enums.js';
import { orderDeliveryMethod, shipmentView } from '../services/deliveryMethod.service.js';
import { assertAdminTransition } from '../services/ticket.service.js';
import { TICKET_STATUS, TICKET_MAX_ATTACHMENTS, LEGACY_TICKET_STATUS_MAP } from '../constants/enums.js';
import { getEligibleWholesaleCatalog } from '../services/wholesaleCatalog.service.js';
import { assertEbookReadyForApproval } from '../services/digitalProduct.service.js';
import { openStoredEbook } from '../services/ebookStorage.service.js';
import { escapeRegex } from "../utils/regex.js";
import { describeCurrentCommissionRules } from '../services/vendorCommission.service.js';
import Return from '../models/Return.js';
import SellerLedgerEntry, { SELLER_COURIER_OBLIGATION_TYPES } from '../models/SellerLedgerEntry.js';
import { sellerHistoryPaymentStages } from '../services/orderPaymentEligibility.service.js';
import { ORDER_STATUS } from '../constants/enums.js';
import { assertRecordAccess, buildScopedMongoFilter, getRecordScopeContext } from '../services/recordAccess.service.js';
import { maskPayloadForRequest, resolveMaskedFieldsForRequest } from '../services/masking.service.js';
import { assertDirectExecutionAllowed } from '../services/approval.service.js';

/* ============================================================================
 * SELLER (GENERAL VENDOR) MANAGEMENT — BRD §6 Seller Management
 * ========================================================================== */

// @desc    List sellers, filterable by status  (Pending Approval / Approved Vendors tabs)
// @route   GET /api/admin/sellers?status=pending&search=&page=&limit=
// @access  Private/Admin
export const listSellers = asyncHandler(async (req, res) => {
  const { status, search } = req.query;
  const { page, limit, skip } = getPagination(req.query);

  const baseFilter = { isDeleted: { $ne: true } };
  if (status && status !== 'all') baseFilter.status = status;

  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    baseFilter.$or = [{ businessName: rx }, { 'storeDetails.name': rx }, { 'storeDetails.city': rx }, { gstin: rx }];
  }

  const { filter } = await buildScopedMongoFilter(req, 'sellers', baseFilter);

  const [sellers, total] = await Promise.all([
    Seller.find(filter)
      .populate('userId', 'phone name email')
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit),
    Seller.countDocuments(filter),
  ]);

  // Flatten into the shape the admin table needs
  const rows = await maskPayloadForRequest(req, 'sellers', sellers.map((s) => {
    return {
      _id: s._id,
      businessName: s.businessName,
      storeName: s.storeDetails?.name,
      holderName: s.userId?.name || s.bankDetails?.holderName || '—',
      phone: s.userId?.phone,           // login identity
      storePhone: s.storeDetails?.phone,
      email: s.userId?.email,
      city: s.storeDetails?.city,
      state: s.storeDetails?.state,
      pincode: s.storeDetails?.pincode,
      status: s.status,
      onboardingStep: s.onboardingStep,
      salesChannels: s.salesChannels || [CHANNEL.ECOM],
      wholesaleChannel: s.wholesaleChannel || { status: WHOLESALE_REQUEST_STATUS.NOT_REQUESTED },
      commissionRate: s.commissionRate,
      rating: s.rating,
      submittedAt: s.submittedAt || s.createdAt, // not updatedAt: that moves on every edit
      approvedAt: s.approvedAt,
      rejectionReason: s.rejectionReason,
      gstin: s.gstin || null,
      fssai: s.fssai || null,
      bankStatus: (s.bankDetails?.accountNo && s.bankDetails?.ifsc) ? 'Submitted' : 'Missing',
    };
  }));

  return paginated(res, rows, { page, limit, total });
});

// @desc    Full seller detail — everything captured during registration, incl. documents
// @route   GET /api/admin/sellers/:id
// @access  Private/Admin
export const getSellerDetail = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'sellers', req.params.id);
  const seller = await Seller.findById(req.params.id).populate('userId', 'phone name email avatar createdAt isActive');
  if (!seller) throw httpError(404, 'Seller not found');

  const productCounts = await Product.aggregate([
    { $match: { sellerId: seller._id, isDeleted: false } },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]);
  // Stored Seller counters are not maintained by checkout. Count each order
  // once and attribute only this seller's delivered merchandise to revenue.
  const [orderMetrics] = await Order.aggregate([
    { $match: { 'items.sellerId': seller._id, isReview: { $ne: true } } },
    { $unwind: '$items' },
    { $match: { 'items.sellerId': seller._id } },
    { $group: { _id: '$_id', status: { $first: '$status' },
      grossPaise: { $sum: itemGrossExpression() } } },
    { $group: { _id: null, totalOrders: { $sum: 1 },
      deliveredOrders: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, 1, 0] } },
      revenuePaise: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, '$grossPaise', 0] } } } },
  ]);
  const { sellerJoiningFeeForAdmin } = await import('../services/sellerJoiningFee.service.js');
  const joiningFee = await sellerJoiningFeeForAdmin(seller._id);

  return ok(res, await maskPayloadForRequest(req, 'sellers', {
    _id: seller._id,
    status: seller.status,
    // Null for sellers who joined before the joining fee, or while it is off.
    joiningFee,
    onboardingStep: seller.onboardingStep,
    __v: seller.__v ?? 0,
    rejectionReason: seller.rejectionReason,
    approvedAt: seller.approvedAt,
    submittedAt: seller.submittedAt || seller.createdAt,
    registeredAt: seller.createdAt,
    serviceRadiusKm: seller.serviceRadiusKm,
    quickRadiusKm: seller.quickRadiusKm,
    salesChannels: seller.salesChannels || [CHANNEL.ECOM],
    wholesaleChannel: seller.wholesaleChannel || { status: WHOLESALE_REQUEST_STATUS.NOT_REQUESTED },
    // Registered default delivery method (read-only; absent = Easy Ship) and whether FBB is approved (pilot).
    defaultDeliveryMethod: seller.defaultDeliveryMethod || null,
    fbbApproved: seller.fbbPilot?.enabled === true,
    thirdPartyFulfillment: seller.thirdPartyFulfillment || { enabled: false },
    // Where the store's pickup address stands in Shiprocket (read-only).
    shiprocketPickup: { status: seller.pickupSync?.status || null, awaitingVerification: seller.pickupSync?.status === 'pending' && Boolean(seller.pickupSync?.verificationWaitSince), message: seller.pickupSync?.lastError || null },

    // --- account (login identity) --------------------------------------
    account: {
      userId: seller.userId?._id,
      phone: seller.userId?.phone,          // the number they log in with via OTP
      name: seller.userId?.name,
      email: seller.userId?.email,
      isActive: seller.userId?.isActive,
      joinedAt: seller.userId?.createdAt,
    },

    // --- step 1: business + store --------------------------------------
    business: {
      businessName: seller.businessName,
      businessType: seller.businessType,
      store: seller.storeDetails,
    },

    // --- step 2: Aadhaar KYC (number stored masked) ---------------------
    aadhaar: {
      number: seller.aadhaar?.number,
      frontUrl: seller.aadhaar?.frontUrl,
      backUrl: seller.aadhaar?.backUrl,
    },

    // --- step 3: bank ---------------------------------------------------
    bank: seller.bankDetails,

    // --- step 4: legal docs ---------------------------------------------
    legal: {
      gstin: seller.gstin,
      pan: seller.pan,
      fssai: seller.fssai,
      tradeLicense: seller.tradeLicense,
      documents: seller.documents,
    },

    // --- every uploaded file, flattened for a document viewer -----------
    documents: [
      { label: 'Aadhaar Front', url: seller.aadhaar?.frontUrl, category: 'KYC' },
      { label: 'Aadhaar Back', url: seller.aadhaar?.backUrl, category: 'KYC' },
      { label: 'Bank Passbook', url: seller.bankDetails?.passbookUrl, category: 'Bank' },
      { label: 'Store Logo', url: seller.storeDetails?.logo, category: 'Store' },
      { label: 'Store Banner', url: seller.storeDetails?.banner, category: 'Store' },
      ...(seller.documents || []).map((d) => ({ label: d.type, url: d.url, category: 'Legal' })),
    ].filter((d) => d.url),

    // --- business metrics ------------------------------------------------
    metrics: {
      // Commission is charged from the admin commission rules frozen into each order (audit F3); the legacy
      // Seller.commissionRate field (schema default 10) is never used in any calculation, so it is not shown as the rate.
      commissionRules: (await describeCurrentCommissionRules()).current
        .filter((rule) => rule.isActive && rule.vendorType === 'general' && !rule.categoryId && !rule.productId)
        .map((rule) => ({ channel: rule.channel, method: rule.method, value: rule.value, taxTreatment: rule.taxTreatment, taxRate: rule.taxRate })),
      rating: seller.rating,
      totalOrders: orderMetrics?.totalOrders || 0,
      totalRevenue: (orderMetrics?.revenuePaise || 0) / 100,
      deliveredOrders: orderMetrics?.deliveredOrders || 0,
      products: productCounts.reduce((acc, c) => ({ ...acc, [c._id]: c.count }), {}),
    },

    promoRequests: seller.promoRequests,
  }));
});

/**
 * @desc    A seller's product-visibility radius (distinct from their own
 *          `sameDay.radiusKm`, which is Same-Day-only and narrower).
 * @route   PATCH /api/admin/sellers/:id/radius
 * @access  Private/Admin
 *
 * `radiusKm: null` explicitly clears it back to unrestricted — the same
 * "absent means unrestricted" rule radius.service.js enforces everywhere
 * this value is read.
 */
export const setSellerRadius = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'sellers', req.params.id);
  const { radiusKm } = req.body;
  const seller = await Seller.findById(req.params.id);
  if (!seller) throw httpError(404, 'Seller not found');
  if (seller.isDeleted) throw httpError(409, 'Cannot approve a deleted seller. Restore the seller from the Recycle Bin first.', { code: 'SELLER_DELETED' });

  // { quickRadiusKm }: the store's Quick Commerce distance, entered for a seller whose older app does not ask for it.
  if (req.body.quickRadiusKm !== undefined) {
    if (!(seller.salesChannels || []).includes(CHANNEL.GROCERY)) throw httpError(409, 'This seller does not sell on Quick Commerce');
    const previous = seller.quickRadiusKm;
    seller.quickRadiusKm = parseQuickRadiusKm(req.body.quickRadiusKm);
    await seller.save();
    await recordDomainAudit({
      req, module: 'sellers', action: 'sellers.quick_radius_updated', recordType: 'seller',
      recordId: seller._id, recordName: seller.storeDetails?.name || seller.businessName,
      before: { quickRadiusKm: previous ?? null }, after: { quickRadiusKm: seller.quickRadiusKm },
      detail: `Updated Quick Commerce delivery distance to ${seller.quickRadiusKm}km`,
    });
    return ok(res, { sellerId: seller._id, quickRadiusKm: seller.quickRadiusKm }, 'Quick Commerce delivery distance saved');
  }

  const prevRadius = seller.serviceRadiusKm;
  if (radiusKm === null) {
    seller.serviceRadiusKm = undefined;
  } else {
    const n = Number(radiusKm);
    if (!Number.isFinite(n) || n <= 0) throw httpError(400, 'Radius must be a number greater than 0');
    const maxKm = getRadiusSetting().sellerServiceMaxRadiusKm;
    if (n > maxKm) throw httpError(400, `Radius cannot exceed ${maxKm}km`);
    seller.serviceRadiusKm = n;
  }

  await seller.save();
  await recordDomainAudit({
    req, module: 'sellers', action: 'sellers.radius_updated', recordType: 'seller',
    recordId: seller._id, recordName: seller.storeDetails?.name || seller.businessName,
    before: { serviceRadiusKm: prevRadius ?? null }, after: { serviceRadiusKm: seller.serviceRadiusKm ?? null },
    detail: `Updated seller service radius to ${seller.serviceRadiusKm ?? 'default'}km`,
  });
  return ok(res, {
    sellerId: seller._id,
    serviceRadiusKm: seller.serviceRadiusKm,
    hasLocation: seller.storeDetails?.lat !== undefined && seller.storeDetails?.lng !== undefined,
  }, 'Seller radius updated');
});

export const setSellerThirdPartyFulfillment = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'sellers', req.params.id);
  const seller = await Seller.findById(req.params.id);
  if (!seller) throw httpError(404, 'Seller not found');
  if (seller.isDeleted) throw httpError(409, 'Cannot approve a deleted seller. Restore the seller from the Recycle Bin first.', { code: 'SELLER_DELETED' });
  const enabled = req.body?.enabled === true;
  // The store address is registered in Shiprocket automatically (sellerPickupSync). Its location name is the
  // default here, and a different typed name is refused: a typo would silently block every courier booking.
  const synced = seller.pickupSync?.status === 'registered' ? seller.pickupSync.locationName : null;
  const typed = String(req.body?.shiprocketPickupLocation || '').trim();
  if (synced && typed && typed !== synced) throw httpError(409, `This store's address is registered in Shiprocket as "${synced}". Leave the pickup name empty or use that name.`);
  const pickupLocation = typed || synced || seller.thirdPartyFulfillment?.shiprocketPickupLocation || '';
  if (enabled) {
    // Shiprocket delivery is an explicit admin step, separate from seller approval, and only for an approved seller
    // whose pickup is registered and verified (active, phone-verified) in Shiprocket by the pickup sync.
    if (seller.status !== VENDOR_STATUS.APPROVED) throw httpError(409, 'Approve the seller before enabling Shiprocket delivery.');
    if (!synced) throw httpError(409, "The store's pickup address is not registered and verified in Shiprocket yet. Check the seller's pickup status (it may be waiting for phone verification in Shiprocket), then try again.", { code: 'PICKUP_NOT_VERIFIED' });
  }
  const prevTpf = { enabled: Boolean(seller.thirdPartyFulfillment?.enabled), shiprocketPickupLocation: seller.thirdPartyFulfillment?.shiprocketPickupLocation || '' };
  // Remember an admin's "off", so the automatic switch-on after verification does not undo it.
  const disabledByAdmin = !enabled && (prevTpf.enabled || seller.thirdPartyFulfillment?.disabledByAdmin === true);
  seller.thirdPartyFulfillment = { enabled, shiprocketPickupLocation: pickupLocation || undefined, ...(disabledByAdmin ? { disabledByAdmin } : {}) };
  await seller.save();
  const tpfDiff = diffAuditFields(prevTpf, seller.thirdPartyFulfillment, ['enabled', 'shiprocketPickupLocation']);
  await recordDomainAudit({
    req, module: 'sellers', action: 'sellers.third_party_fulfillment', recordType: 'seller',
    recordId: seller._id, recordName: seller.storeDetails?.name || seller.businessName,
    before: tpfDiff.before, after: tpfDiff.after,
    detail: enabled ? 'Third-party fulfillment enabled' : 'Third-party fulfillment disabled',
  });
  return ok(res, { sellerId: seller._id, thirdPartyFulfillment: seller.thirdPartyFulfillment }, enabled ? 'Third-party fulfillment enabled' : 'Third-party fulfillment disabled');
});

// @desc    Approve a seller — moves them to the Approved Vendors list
// @route   PATCH /api/admin/sellers/:id/approve
// @access  Private/Admin
export const approveSeller = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'sellers', req.params.id);
  const seller = await Seller.findById(req.params.id);
  if (!seller) throw httpError(404, 'Seller not found');
  if (seller.isDeleted) throw httpError(409, 'Cannot approve a deleted seller. Restore the seller from the Recycle Bin first.', { code: 'SELLER_DELETED' });
  if (seller.status === VENDOR_STATUS.APPROVED) throw httpError(400, 'Seller is already approved');
  if (seller.onboardingStep < 5) throw httpError(400, 'Seller has not completed onboarding yet');

  const prevSeller = { status: seller.status, commissionRate: seller.commissionRate };
  seller.status = VENDOR_STATUS.APPROVED;
  seller.approvedAt = new Date();
  seller.approvedBy = req.user._id;
  seller.rejectionReason = undefined;
  if (req.body.commissionRate !== undefined) seller.commissionRate = Number(req.body.commissionRate);
  await seller.save();
  const sellerDiff = diffAuditFields(prevSeller, seller, ['status', 'commissionRate']);
  await recordDomainAudit({
    req, module: 'sellers', action: 'sellers.approved', recordType: 'seller',
    recordId: seller._id, recordName: seller.storeDetails?.name || seller.businessName,
    before: sellerDiff.before, after: sellerDiff.after,
    detail: `Approved seller ${seller.storeDetails?.name || seller.businessName}`,
  });

  // CRITICAL: grant the role on the User document. Without this the seller can log
  // in but requireRole('seller') still rejects them, so the dashboard stays locked.
  await User.findByIdAndUpdate(seller.userId, { $addToSet: { roles: ROLE.SELLER } });
  void recordFunnelEvent({ app: 'seller', event: 'approved', actorId: seller._id });

  // Referral & Earn: credits the referrer's "store approved" step (the sweeper also picks this up). Not awaited: approval never waits on it.
  const { onRefereeApproved } = await import('../services/referral.service.js');
  void onRefereeApproved('seller', seller.userId).catch((error) => console.error('[REFERRAL] seller approval update failed:', error?.message || error));

  // A seller who chose Fulfilled by Bulkimart at registration also needs a separate FBB approval, which only
  // becomes possible now. Say so, and leave a notification that opens the FBB review list.
  const fbbApplicationPending = seller.defaultDeliveryMethod === 'fbb' && seller.fbbPilot?.enabled !== true
    && !['approved', 'rejected'].includes(seller.fbbRegistration?.applicationStatus);
  if (fbbApplicationPending) {
    const name = seller.storeDetails?.name || seller.businessName;
    try {
      await notifyAllAdmins({ event: NOTIFICATION_EVENT.SYSTEM, title: 'FBB application to review',
        message: `"${name}" is approved and has applied for Fulfilled by Bulkimart. Approve or reject it in FBB Warehouse & Orders → Applications.`,
        route: '/admin/fbb?section=pilot', metadata: { sellerId: String(seller._id) } });
    } catch (e) { console.error('[NOTIFICATION] FBB application to review:', e.message); }
  }

  return ok(res, { _id: seller._id, status: seller.status, approvedAt: seller.approvedAt, fbbApplicationPending },
    fbbApplicationPending ? 'Seller approved. They also applied for Fulfilled by Bulkimart: review it in FBB Warehouse & Orders → Applications.' : 'Seller approved successfully');
});

// @desc    Approve or reject a seller's separate Wholesale channel request
// @route   PATCH /api/admin/sellers/:id/wholesale
// @access  Private/Admin
export const decideSellerWholesaleChannel = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'sellers', req.params.id);
  const { status, rejectionReason, suspensionReason } = req.body || {};
  if (![WHOLESALE_REQUEST_STATUS.APPROVED, WHOLESALE_REQUEST_STATUS.REJECTED, WHOLESALE_REQUEST_STATUS.SUSPENDED].includes(status)) {
    throw httpError(400, 'status must be approved, rejected, or suspended');
  }

  const seller = await Seller.findById(req.params.id);
  if (!seller) throw httpError(404, 'Seller not found');
  if (seller.isDeleted) throw httpError(409, 'Cannot approve a deleted seller. Restore the seller from the Recycle Bin first.', { code: 'SELLER_DELETED' });
  if (seller.status !== VENDOR_STATUS.APPROVED) throw httpError(409, 'Seller must have an approved account before Wholesale can be enabled');

  const currentStatus = seller.wholesaleChannel?.status || WHOLESALE_REQUEST_STATUS.NOT_REQUESTED;
  const alreadyApproved = currentStatus === WHOLESALE_REQUEST_STATUS.APPROVED && status === WHOLESALE_REQUEST_STATUS.APPROVED;
  const canDecidePending = currentStatus === WHOLESALE_REQUEST_STATUS.PENDING && [WHOLESALE_REQUEST_STATUS.APPROVED, WHOLESALE_REQUEST_STATUS.REJECTED].includes(status);
  const canRevoke = currentStatus === WHOLESALE_REQUEST_STATUS.APPROVED && [WHOLESALE_REQUEST_STATUS.REJECTED, WHOLESALE_REQUEST_STATUS.SUSPENDED].includes(status);
  const canRestore = currentStatus === WHOLESALE_REQUEST_STATUS.SUSPENDED && status === WHOLESALE_REQUEST_STATUS.APPROVED;
  if (!alreadyApproved && !canDecidePending && !canRevoke && !canRestore) {
    throw httpError(409, 'There is no pending Wholesale request to decide');
  }
  if (status === WHOLESALE_REQUEST_STATUS.REJECTED && rejectionReason != null && String(rejectionReason).length > 500) {
    throw httpError(400, 'Rejection reason must be 500 characters or fewer');
  }
  if (status === WHOLESALE_REQUEST_STATUS.SUSPENDED && suspensionReason != null && String(suspensionReason).length > 500) {
    throw httpError(400, 'Suspension reason must be 500 characters or fewer');
  }

  const channels = new Set(seller.salesChannels || [CHANNEL.ECOM]);
  if (status === WHOLESALE_REQUEST_STATUS.APPROVED) channels.add(WHOLESALE_CHANNEL);
  else channels.delete(WHOLESALE_CHANNEL);

  const wholesaleChannel = {
    ...(seller.wholesaleChannel?.toObject?.() || seller.wholesaleChannel || {}),
    status,
    decidedAt: new Date(),
    decidedBy: req.user._id,
    rejectionReason: status === WHOLESALE_REQUEST_STATUS.REJECTED ? String(rejectionReason || '').trim() || undefined : undefined,
    suspensionReason: status === WHOLESALE_REQUEST_STATUS.SUSPENDED ? String(suspensionReason || '').trim() || undefined : undefined,
  };
  if (!Number.isSafeInteger(req.body.version) || req.body.version < 0) throw httpError(409, 'Refresh the seller before deciding Wholesale access; a current version is required');
  const updated = await saveWholesaleTransition(seller, { salesChannels: [...channels], wholesaleChannel }, req.body.version);
  try { await notifySeller(seller._id, { event: 'SYSTEM', title: `Wholesale access ${status}`, message: rejectionReason || suspensionReason || `Your Wholesale access is ${status}.`, route: '/seller/dashboard' }); } catch { /* decision is already durable */ }

  return ok(res, await maskPayloadForRequest(req, 'sellers', {
    _id: seller._id,
    status: updated.wholesaleChannel.status,
    salesChannels: updated.salesChannels,
    version: updated.__v,
  }), status === WHOLESALE_REQUEST_STATUS.APPROVED ? 'Wholesale channel approved/restored' : status === WHOLESALE_REQUEST_STATUS.SUSPENDED ? 'Wholesale channel suspended' : 'Wholesale channel rejected/revoked');
});

// @desc    Live Wholesale requests and eligible offer counts for admins
// @route   GET /api/admin/wholesale/summary
// @access  Private/Admin
export const getWholesaleManagementSummary = asyncHandler(async (_req, res) => {
  const [sellers, offers] = await Promise.all([
    Seller.find({ 'wholesaleChannel.status': { $in: [
      WHOLESALE_REQUEST_STATUS.PENDING,
      WHOLESALE_REQUEST_STATUS.APPROVED,
      WHOLESALE_REQUEST_STATUS.REJECTED,
      WHOLESALE_REQUEST_STATUS.SUSPENDED,
    ] } }).select('_id __v businessName storeDetails.name status salesChannels wholesaleChannel userId').populate('userId', 'name phone isActive').sort({ 'wholesaleChannel.requestedAt': -1 }).lean(),
    getEligibleWholesaleCatalog(),
  ]);
  const variants = offers.flatMap((offer) => offer.variants || []);
  return ok(res, {
    sellers,
    offers,
    counts: {
      requestingSellers: sellers.filter((seller) => seller.wholesaleChannel?.status === WHOLESALE_REQUEST_STATUS.PENDING).length,
      approvedSellers: sellers.filter((seller) => seller.wholesaleChannel?.status === WHOLESALE_REQUEST_STATUS.APPROVED).length,
      suspendedSellers: sellers.filter((seller) => seller.wholesaleChannel?.status === WHOLESALE_REQUEST_STATUS.SUSPENDED).length,
      eligibleProducts: offers.length,
      eligibleVariants: variants.length,
      availableVariants: variants.filter((variant) => variant.available).length,
    },
  });
});

// Read-only operational queue. Executing/refinalizing these debts requires a
// separately authorized, idempotent provider reconciliation/refund procedure.
export const getCaptureRefundObligations = asyncHandler(async (req, res) => {
  const page = Number(req.query.page ?? 1), limit = Number(req.query.limit ?? 24);
  const states = req.query.status === 'all' ? ['pending', 'processing', 'failed', 'reconciliation_required', 'processed'] : req.query.status ? [req.query.status] : ['pending', 'processing', 'failed', 'reconciliation_required'];
  if (states.some(status => !['pending', 'processing', 'failed', 'reconciliation_required', 'processed'].includes(status))) throw httpError(400, 'Invalid refund status');
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw httpError(400, 'Invalid refund queue pagination');
  if (req.query.scope !== undefined && req.query.scope !== 'orders') throw httpError(400, 'Invalid refund scope');
  // scope=orders: refunds of cancelled or double-paid shop orders, for Finance Center > Refunds.
  const forOrders = req.query.scope === 'orders';
  // Completed refunds that Razorpay lost or later failed need a person too, whatever their kind.
  const due = { 'refundObligations.status': { $in: states }, 'refundObligations.key': ORDER_REFUND_KEY };
  const owed = !forOrders ? { 'refundObligations.status': { $in: states } }
    : { isReview: { $ne: true }, ...(!req.query.status || req.query.status === 'all' ? { $or: [due, { 'refundObligations.missingAt': { $type: 'date' } }] } : due) };
  const orderDetails = forOrders ? [
    { $lookup: { from: 'orders', let: { order: { $ifNull: ['$obligation.orderId', '$orderId'] } }, pipeline: [{ $match: { $expr: { $eq: ['$_id', '$$order'] } } }, { $project: { orderNo: 1, cancelReason: 1 } }], as: 'order' } },
    { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', pipeline: [{ $project: { name: 1, phone: 1 } }], as: 'customer' } },
    { $set: { order: { $first: '$order' }, customer: { $first: '$customer' } } },
  ] : [];
  const [result] = await Payment.aggregate([
    { $match: owed },
    { $unwind: '$refundObligations' },
    { $match: owed },
    { $sort: { 'refundObligations.createdAt': 1, _id: 1 } },
    { $facet: { data: [{ $skip: (page - 1) * limit }, { $limit: limit }, { $project: { paymentId: '$_id', groupRef: 1, ...(forOrders ? { orderId: 1, userId: 1 } : {}), obligation: '$refundObligations' } }, ...orderDetails], count: [{ $count: 'total' }] } },
  ]).option({ maxTimeMS: 2000, allowDiskUse: false });
  return ok(res, result?.data || [], 'Refund obligations require reconciliation; no refund has been executed.', { page, limit, total: result?.count[0]?.total || 0 });
});

// @desc    Reject a seller
// @route   PATCH /api/admin/sellers/:id/reject
// @access  Private/Admin
export const rejectSeller = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'sellers', req.params.id);
  const { reason } = req.body;
  if (!reason) throw httpError(400, 'A rejection reason is required');

  const seller = await Seller.findById(req.params.id);
  if (!seller) throw httpError(404, 'Seller not found');
  if (seller.isDeleted) throw httpError(409, 'Cannot approve a deleted seller. Restore the seller from the Recycle Bin first.', { code: 'SELLER_DELETED' });

  const previousStatus = seller.status;
  seller.status = VENDOR_STATUS.REJECTED;
  seller.rejectionReason = reason;
  await seller.save();
  void recordFunnelEvent({ app: 'seller', event: 'rejected', actorId: seller._id });
  await recordDomainAudit({
    req, module: 'sellers', action: 'sellers.rejected', recordType: 'seller',
    recordId: seller._id, recordName: seller.storeDetails?.name || seller.businessName,
    before: { status: previousStatus }, after: { status: seller.status, rejectionReason: reason },
    reason, detail: `Rejected seller ${seller.storeDetails?.name || seller.businessName}`,
  });

  // Joining fee: paid online -> refunded automatically; not paid -> the seller chooses again when resubmitting.
  const { onSellerApplicationRejected } = await import('../services/sellerJoiningFee.service.js');
  const joiningFee = await onSellerApplicationRejected({ sellerId: seller._id, previousStatus, adminId: req.user._id, reason })
    .catch((error) => { console.error('[SELLER_JOINING_FEE] refund on rejection failed:', error?.message || error); return { error: true }; });

  return ok(res, { _id: seller._id, status: seller.status, rejectionReason: reason, joiningFee },
    joiningFee?.refundCount ? 'Seller rejected. The joining fee is being refunded.' : 'Seller rejected');
});

// @desc    Suspend an approved seller and pull their products offline
// @route   PATCH /api/admin/sellers/:id/suspend
// @access  Private/Admin
export const suspendSeller = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'sellers', req.params.id);
  const { reason } = req.body;
  const seller = await Seller.findById(req.params.id);
  if (!seller) throw httpError(404, 'Seller not found');
  if (seller.isDeleted) throw httpError(409, 'Cannot approve a deleted seller. Restore the seller from the Recycle Bin first.', { code: 'SELLER_DELETED' });

  const prevStatus = seller.status;
  seller.status = VENDOR_STATUS.SUSPENDED;
  seller.rejectionReason = reason || 'Suspended by admin';
  await seller.save();
  await recordDomainAudit({
    req, module: 'sellers', action: 'sellers.suspended', recordType: 'seller',
    recordId: seller._id, recordName: seller.storeDetails?.name || seller.businessName,
    before: { status: prevStatus }, after: { status: seller.status, rejectionReason: seller.rejectionReason },
    reason: seller.rejectionReason, detail: `Suspended seller ${seller.storeDetails?.name || seller.businessName}`,
  });

  // take their listings down, and revoke the seller role
  const { modifiedCount } = await Product.updateMany({ sellerId: seller._id }, { $set: { isActive: false } });
  await User.findByIdAndUpdate(seller.userId, { $pull: { roles: ROLE.SELLER } });

  return ok(res, { _id: seller._id, status: seller.status, productsDeactivated: modifiedCount }, 'Seller suspended');
});



























/* ============================================================================
 * PRODUCT APPROVAL — BRD §6 Product Management
 * ========================================================================== */

// @desc    List products for moderation
// @route   GET /api/admin/products?status=pending
// @access  Private/Admin
export const listProducts = asyncHandler(async (req, res) => {
  const { status, type, sellerId, search } = req.query;
  const { page, limit, skip } = getPagination(req.query);

  const baseFilter = { isDeleted: false };
  if (status && status !== 'all') baseFilter.status = status;
  if (type) baseFilter.$or = [{ type }, { channels: type }];
  if (sellerId) baseFilter.sellerId = sellerId;
  if (search) baseFilter.name = new RegExp(escapeRegex(search), 'i');

  const { filter } = await buildScopedMongoFilter(req, 'products', baseFilter);

  const [products, total] = await Promise.all([
    Product.find(filter)
      .populate('category', 'name')
      .populate('sellerId', 'businessName storeDetails.name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    Product.countDocuments(filter),
  ]);

  return paginated(res, products, { page, limit, total });
});

// Dedicated moderation details deliberately serialize metadata, never storage
// references, checksums, signed links or private PDF bytes.
export const getProductDetailAdmin = asyncHandler(async (req, res) => {
  if (!/^[a-f\d]{24}$/i.test(String(req.params.id))) throw httpError(400, 'Invalid product reference');
  await assertRecordAccess(req, 'products', req.params.id);
  const product = await Product.findById(req.params.id).populate('category', 'name').populate('sellerId', 'businessName storeDetails.name').lean();
  if (!product || product.isDeleted) throw httpError(404, 'Product unavailable');
  const keys = ['_id','name','description','type','fulfillmentType','images','sellerId','sellerName','category','price','mrp','stock','unit','sku','variants','status','isActive','isFeatured','isSponsored','sponsoredRank','rejectionReason','easyReturns','createdAt','updatedAt'];
  const data = Object.fromEntries(keys.map(key => [key, product[key]]));
  if (product.fulfillmentType === 'digital') data.digital = {
    author: product.digital?.author, language: product.digital?.language, format: product.digital?.format,
    file: { status: product.digital?.file?.status || 'missing', sizeBytes: product.digital?.file?.sizeBytes || 0 },
  };
  return ok(res, data);
});

// @desc    Securely view or download a private e-book while moderating it
// @route   GET /api/admin/products/:id/digital-file?download=true
// @access  Private/Admin
export const reviewDigitalProductFile = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'products', req.params.id);
  const product = await Product.findById(req.params.id).select('+digital.file.fileId');
  if (!product || product.isDeleted || product.fulfillmentType !== 'digital') {
    throw httpError(404, 'E-book listing not found');
  }

  const file = product.digital?.file;
  if (!file?.fileId || file.status !== 'uploaded' || !file.sha256 || !(file.sizeBytes > 0)) {
    throw httpError(409, 'This e-book does not have a reviewable PDF');
  }

  const opened = await openStoredEbook({
    fileId: file.fileId,
    sha256: file.sha256,
    sizeBytes: file.sizeBytes,
  });
  const safeName = String(product.name || 'ebook').replace(/[^a-z0-9 _.-]/gi, '').trim() || 'ebook';
  const disposition = req.query.download === 'true' ? 'attachment' : 'inline';

  res.set({
    'Content-Type': 'application/pdf',
    'Content-Length': String(opened.sizeBytes),
    'Content-Disposition': `${disposition}; filename="${safeName}.pdf"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  opened.stream.on('error', () => {
    if (!res.headersSent) res.status(503).end();
    else res.destroy();
  });
  opened.stream.pipe(res);
});

// @desc    Approve a product — this is what actually makes it publicly visible
// @route   PATCH /api/admin/products/:id/approve
// @access  Private/Admin
export const approveProduct = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'products', req.params.id);
  const query = Product.findById(req.params.id);
  const product = typeof query.select === 'function' ? await query.select('+digital.file.fileId') : await query;
  if (!product) throw httpError(404, 'Product not found');
  if (product.isDraft) throw httpError(409, "This is the seller's unfinished draft. It can be approved after the seller publishes it.");

  if (product.fulfillmentType === 'digital') {
    assertEbookReadyForApproval(product);
    const seller = await Seller.findById(product.sellerId).select('status userId');
    if (!seller || seller.status !== VENDOR_STATUS.APPROVED) {
      throw httpError(409, 'The seller must be approved and active before an e-book can be approved');
    }
    const sellerUser = await User.findById(seller.userId).select('isActive');
    if (!sellerUser || sellerUser.isActive === false) {
      throw httpError(409, 'The seller account must be active before an e-book can be approved');
    }
  }

  const prevProd = { status: product.status, isActive: product.isActive };
  // Both flags are required: every public query filters on status AND isActive.
  product.status = APPROVAL.APPROVED;
  product.isActive = true;
  product.rejectionReason = undefined;
  await product.save();
  const prodDiff = diffAuditFields(prevProd, product, ['status', 'isActive']);
  await recordDomainAudit({
    req, module: 'products', action: 'products.approved', recordType: 'product',
    recordId: product._id, recordName: product.name,
    before: prodDiff.before, after: prodDiff.after,
    detail: `Approved product ${product.name}`,
  });

  return ok(res, { _id: product._id, status: product.status, isActive: true }, 'Product approved and is now live');
});

// @desc    Reject a product
// @route   PATCH /api/admin/products/:id/reject
// @access  Private/Admin
export const rejectProduct = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'products', req.params.id);
  const { reason } = req.body;
  if (!reason) throw httpError(400, 'A rejection reason is required');

  const product = await Product.findById(req.params.id);
  if (!product) throw httpError(404, 'Product not found');

  const prevProd = { status: product.status, isActive: product.isActive };
  product.status = APPROVAL.REJECTED;
  product.isActive = false;
  product.rejectionReason = reason;
  await product.save();
  await recordDomainAudit({
    req, module: 'products', action: 'products.rejected', recordType: 'product',
    recordId: product._id, recordName: product.name,
    before: prevProd, after: { status: product.status, isActive: false, rejectionReason: reason },
    reason, detail: `Rejected product ${product.name}`,
  });

  return ok(res, { _id: product._id, status: product.status, rejectionReason: reason }, 'Product rejected');
});

// @desc    Toggle featured flag — BRD §6 Featured Products
// @route   PATCH /api/admin/products/:id/feature
// @access  Private/Admin
export const featureProduct = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'products', req.params.id);
  const product = await Product.findById(req.params.id);
  if (!product) throw httpError(404, 'Product not found');

  const prevFeatured = Boolean(product.isFeatured);
  product.isFeatured = req.body.isFeatured !== undefined ? !!req.body.isFeatured : !product.isFeatured;
  await product.save();
  await recordDomainAudit({
    req, module: 'products', action: 'products.featured', recordType: 'product',
    recordId: product._id, recordName: product.name,
    before: { isFeatured: prevFeatured }, after: { isFeatured: product.isFeatured },
    detail: `${product.isFeatured ? 'Featured' : 'Unfeatured'} product ${product.name}`,
  });

  return ok(res, { _id: product._id, isFeatured: product.isFeatured }, `Product ${product.isFeatured ? 'featured' : 'unfeatured'}`);
});

// @desc    Remove a product from every storefront while preserving order history
// @route   DELETE /api/admin/products/:id
// @access  Private/Admin
export const deleteProductAdmin = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'products', req.params.id);
  const product = await Product.findById(req.params.id);
  if (!product || product.isDeleted) throw httpError(404, 'Product not found');
  const gate = await assertDirectDeleteAllowed({ recordType: 'product', recordId: product._id, req, recordName: product.name });
  const out = await executeDirectSoftDelete({ recordType: 'product', recordId: product._id, req, gate });
  return ok(res, out, 'Product moved to Recycle Bin. Historical records were preserved.');
});

/* ============================================================================
 * USER MANAGEMENT — BRD §6 User Management
 * ========================================================================== */

const escapeRegexForUserFilter = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// @desc    List customers
// @route   GET /api/admin/users
// @access  Private/Admin
export const listUsers = asyncHandler(async (req, res) => {
  const { search, role, status, state, district } = req.query;
  const { page, limit, skip } = getPagination(req.query);
  const maskedSet = await resolveMaskedFieldsForRequest(req);

  const baseFilter = {};
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    const searchOr = [{ name: rx }];
    if (!maskedSet.has('customer_phone')) searchOr.push({ phone: rx });
    if (!maskedSet.has('customer_email')) searchOr.push({ email: rx });
    baseFilter.$or = searchOr;
  }
  if (role) {
    if (role === 'customer') {
      // Includes sellers/riders who also shop (see customerAudience.service.js); kept in $and beside the search $or.
      baseFilter.$and = [await customerAudienceFilter()];
    } else {
      baseFilter.roles = role;
    }
  }

  if (state || district) {
    const elemMatch = { isDefault: true };
    if (state) elemMatch.state = new RegExp(`^${escapeRegexForUserFilter(state)}$`, 'i');
    if (district) elemMatch.city = new RegExp(`^${escapeRegexForUserFilter(district)}$`, 'i');
    baseFilter.addresses = { $elemMatch: elemMatch };
  }

  // Customers riders rated low many times (customerRating.service.js).
  if (req.query.riderRating === 'flagged' || status === 'flagged_by_riders') baseFilter['riderRatings.low'] = { $gte: FLAG_LOW_COUNT };

  if (status === 'blocked') {
    baseFilter.isActive = false;
  } else if (status === 'active' || status === 'inactive') {
    baseFilter.isActive = true;
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const recentBuyerIds = await Order.distinct('userId', { createdAt: { $gte: thirtyDaysAgo } });
    baseFilter._id = status === 'active' ? { $in: recentBuyerIds } : { $nin: recentBuyerIds };
  }

  baseFilter.isDeleted = { $ne: true };
  const { filter } = await buildScopedMongoFilter(req, 'customers', baseFilter);

  const [users, total] = await Promise.all([
    User.find(filter).select('-wallet.transactions +riderRatings').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    User.countDocuments(filter),
  ]);
  for (const u of users) { u.riderRating = riderRatingSummary(u.riderRatings); delete u.riderRatings; }
  if (role === 'customer') await tagOtherRoles(users);

  return paginated(res, await maskPayloadForRequest(req, 'users', users), { page, limit, total });
});

/**
 * @desc    Distinct (state, district) combinations actually present among
 *          registered users' DEFAULT addresses — drives the State/District
 *          filter dropdowns on the Consumer Users directory. Deliberately
 *          DB-driven rather than a static all-India list: a state/district
 *          with zero registered users is not offered as a filter choice,
 *          so the dropdown never promises a result set that would come
 *          back empty.
 * @route   GET /api/admin/consumers/locations
 * @access  Private/Admin
 */
export const getConsumerLocations = asyncHandler(async (req, res) => {
  const rows = await User.aggregate([
    { $match: await customerAudienceFilter() },
    { $unwind: '$addresses' },
    {
      $match: {
        'addresses.isDefault': true,
        'addresses.state': { $exists: true, $nin: [null, ''] },
        'addresses.city': { $exists: true, $nin: [null, ''] },
      },
    },
    { $group: { _id: { state: '$addresses.state', district: '$addresses.city' }, count: { $sum: 1 } } },
    { $group: { _id: '$_id.state', districts: { $addToSet: '$_id.district' }, count: { $sum: '$count' } } },
    { $sort: { _id: 1 } },
  ]);

  const states = rows.map((r) => r._id).sort((a, b) => a.localeCompare(b));
  const districtsByState = {};
  // Customer count per state — one registered buyer's DEFAULT address =
  // one count, drives the dashboard's "top states" breakdown. Not used by
  // the plain filter dropdowns (UsersTab/CustomerActivityLogTab), which
  // only ever read `states`/`districtsByState`.
  const stateCounts = {};
  for (const row of rows) {
    districtsByState[row._id] = row.districts.sort((a, b) => a.localeCompare(b));
    stateCounts[row._id] = row.count;
  }

  return ok(res, { states, districtsByState, stateCounts });
});

/**
 * @desc    This calendar month's order activity across BOTH channels —
 *          the Consumer Users dashboard's "Orders This Month" card.
 * @route   GET /api/admin/consumers/orders-summary
 * @access  Private/Admin
 */
export const getConsumerOrdersSummary = asyncHandler(async (req, res) => {
  // Start of this calendar month in India time (IST = UTC+5:30), whatever the server's own timezone is.
  const IST_OFFSET_MS = 330 * 60 * 1000;
  const nowIst = new Date(Date.now() + IST_OFFSET_MS);
  const startOfMonth = new Date(Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), 1) - IST_OFFSET_MS);

  const orderValue = { $ifNull: ['$pricing.totalAmount', { $ifNull: ['$pricing.total', { $ifNull: ['$totalAmount', 0] }] }] };
  const rows = await Order.aggregate([
    { $match: { createdAt: { $gte: startOfMonth }, isReview: { $ne: true } } },
    {
      $group: {
        _id: '$type',
        // Every order placed this month, cancelled ones included.
        count: { $sum: 1 },
        // Revenue leaves cancelled orders out: their money was never kept.
        // Bug #192: fallback chain covers different field locations across order schema versions
        revenue: { $sum: { $cond: [{ $eq: ['$status', ORDER_STATUS.CANCELLED] }, 0, orderValue] } },
      },
    },
  ]);

  const byChannel = {};
  let totalOrders = 0;
  let totalRevenue = 0;
  for (const r of rows) {
    byChannel[r._id] = { count: r.count, revenue: r.revenue || 0 };
    totalOrders += r.count;
    totalRevenue += r.revenue || 0;
  }

  return ok(res, { totalOrders, totalRevenue, byChannel, periodStart: startOfMonth });
});

// @desc    Activate / deactivate a customer
// @route   PATCH /api/admin/users/:id/status
// @access  Private/Admin
export const setUserStatus = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'customers', req.params.id);
  const { isActive } = req.body;
  if (isActive === undefined) throw httpError(400, 'isActive is required');

  const prevUser = await User.findById(req.params.id).select('isActive name phone').lean();
  if (!prevUser) throw httpError(404, 'User not found');
  const user = await User.findByIdAndUpdate(req.params.id, { isActive: !!isActive }, { returnDocument: 'after' }).select('phone name isActive').lean();
  if (!user) throw httpError(404, 'User not found');
  await recordDomainAudit({
    req, module: 'customers', action: 'customers.status_changed', recordType: 'user',
    recordId: user._id, recordName: user.name || user.phone || String(user._id),
    before: { isActive: prevUser.isActive }, after: { isActive: user.isActive },
    detail: `${user.isActive ? 'Activated' : 'Deactivated'} customer ${user.name || user._id}`,
  });

  return ok(res, await maskPayloadForRequest(req, 'users', user), `User ${user.isActive ? 'activated' : 'deactivated'}`);
});

/* ============================================================================
 * DASHBOARD COUNTS — drives the sidebar badges
 * ========================================================================== */

// @desc    Pending-action counts across every approval queue
// @route   GET /api/admin/dashboard/pending-counts
// @access  Private/Admin
export const getPendingCounts = asyncHandler(async (req, res) => {
  const [sellersPending, productsPending, sellersApproved, ridersPending, ridersApproved] = await Promise.all([
    Seller.countDocuments({ status: VENDOR_STATUS.PENDING }),
    Product.countDocuments({ status: APPROVAL.PENDING, isDeleted: false }),
    Seller.countDocuments({ status: VENDOR_STATUS.APPROVED }),
    DeliveryPartner.countDocuments({ status: VENDOR_STATUS.PENDING }),
    DeliveryPartner.countDocuments({ status: VENDOR_STATUS.APPROVED }),
  ]);

  return ok(res, {
    sellers: { pending: sellersPending, approved: sellersApproved },
    products: { pending: productsPending },
    delivery: { pending: ridersPending, approved: ridersApproved },
    totalPending: sellersPending + productsPending + ridersPending,
  });
});

/* ============================================================================
 * DELIVERY PARTNER VERIFICATION — BRD §6 Delivery Management
 *
 * Riders carry customer goods and, on COD orders, customer cash. Approval is
 * deliberately manual: an admin looks at the licence and Aadhaar before the
 * rider app unlocks anything.
 * ========================================================================== */

// @desc    List delivery partners, filterable by status
// @route   GET /api/admin/delivery-partners?status=pending
// @access  Private/Admin
export const listDeliveryPartners = asyncHandler(async (req, res) => {
  const { status, search, state, city } = req.query;
  const { page, limit, skip } = getPagination(req.query);

  const baseFilter = { isDeleted: { $ne: true } };
  if (status && status !== 'all') baseFilter.status = status;
  if (state) baseFilter['baseLocation.state'] = state;
  if (city) baseFilter['baseLocation.city'] = city;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    baseFilter.$or = [{ vehicleNo: rx }, { 'drivingLicense.no': rx }, { zones: rx }];
  }

  const { filter } = await buildScopedMongoFilter(req, 'delivery', baseFilter);

  const [partners, total, states, cities] = await Promise.all([
    DeliveryPartner.find(filter)
      .populate('userId', 'phone name email')
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit),
    DeliveryPartner.countDocuments(filter),
    DeliveryPartner.distinct('baseLocation.state'),
    DeliveryPartner.distinct('baseLocation.city', state ? { 'baseLocation.state': state } : {}),
  ]);

  // Parcel trips, so the card shows the same lifetime total as the rider app (QA #69: admin 16, app 24).
  const parcelTrips = new Map((await Parcel.aggregate([
    { $match: { partnerId: { $in: partners.map((p) => p._id) }, status: 'delivered' } },
    { $group: { _id: '$partnerId', trips: { $sum: 1 } } },
  ])).map((row) => [String(row._id), row.trips]));

  const rows = await maskPayloadForRequest(req, 'delivery', partners.map((p) => ({
    _id: p._id,
    name: p.userId?.name || p.bankDetails?.holderName || '—',
    phone: p.userId?.phone,
    vehicleType: p.vehicleType, vehicleLabel: p.vehicleType ? riderVehicleLabel(p.vehicleType) : null,
    vehicleNo: p.vehicleNo,
    licenceNo: p.drivingLicense?.no,
    zones: p.zones,
    status: p.status,
    onboardingStep: p.onboardingStep,
    isAvailable: p.isAvailable,
    totalDeliveries: p.totalDeliveries,
    parcelDeliveries: parcelTrips.get(String(p._id)) || 0,
    rating: p.rating,
    submittedAt: p.submittedAt || p.createdAt,
    approvedAt: p.approvedAt,
    rejectionReason: p.rejectionReason,
    city: p.baseLocation?.city || null,
    state: p.baseLocation?.state || null,
  })));

  return paginated(res, rows, {
    page, limit, total,
    filters: {
      states: states.filter(Boolean).sort(),
      cities: cities.filter(Boolean).sort(),
    },
  });
});

export const setDeliveryPartnerRadius = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'delivery', req.params.id);
  const { radiusKm } = req.body;
  const partner = await DeliveryPartner.findById(req.params.id);
  if (!partner) throw httpError(404, 'Delivery partner not found');
  if (partner.isDeleted) throw httpError(409, 'Cannot approve a deleted delivery partner. Restore the rider from the Recycle Bin first.', { code: 'RIDER_DELETED' });

  if (radiusKm === null) {
    partner.deliveryRadiusKm = undefined;
  } else {
    const n = Number(radiusKm);
    if (!Number.isFinite(n) || n <= 0) throw httpError(400, 'Radius must be a number greater than 0');
    const maxKm = getRadiusSetting().deliveryPartnerMaxRadiusKm;
    if (n > maxKm) throw httpError(400, `Radius cannot exceed ${maxKm}km`);
    partner.deliveryRadiusKm = n;
  }

  await partner.save();
  return ok(res, {
    partnerId: partner._id,
    deliveryRadiusKm: partner.deliveryRadiusKm,
    hasLocation: partner.currentLocation?.lat !== undefined || partner.baseLocation?.lat !== undefined,
  }, 'Delivery partner radius updated');
});

// @desc    Full rider dossier — everything submitted, plus the documents
// @route   GET /api/admin/delivery-partners/:id
// @access  Private/Admin
export const getDeliveryPartnerDetail = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'delivery', req.params.id);
  const p = await DeliveryPartner.findById(req.params.id)
    .populate('userId', 'phone name email isActive createdAt');
  if (!p) throw httpError(404, 'Delivery partner not found');

  const licenceExpired = Boolean(
    p.drivingLicense?.expiryDate && new Date(p.drivingLicense.expiryDate) < new Date()
  );
  const { joiningFeeForAdmin } = await import('../services/riderJoiningFee.service.js');
  const joiningFee = await joiningFeeForAdmin(p._id);

  return ok(res, await maskPayloadForRequest(req, 'delivery', {
    _id: p._id,
    status: p.status,
    // Null for riders who joined before the joining fee, or while it is off.
    joiningFee,
    onboardingStep: p.onboardingStep,
    rejectionReason: p.rejectionReason,
    approvedAt: p.approvedAt,
    registeredAt: p.createdAt,
    submittedAt: p.submittedAt || p.createdAt,
    deliveryRadiusKm: p.deliveryRadiusKm,

    account: {
      userId: p.userId?._id,
      phone: p.userId?.phone,
      name: p.userId?.name,
      email: p.userId?.email,
      isActive: p.userId?.isActive,
      joinedAt: p.userId?.createdAt,
    },

    vehicle: {
      type: p.vehicleType,
      number: p.vehicleNo,
      licenceNo: p.drivingLicense?.no,
      licenceExpiry: p.drivingLicense?.expiryDate,
      // Surfaced so an admin does not have to read the date to catch it.
      licenceExpired,
    },

    aadhaar: { number: p.aadhaar?.number },
    serviceZones: p.zones,

    /**
     * Where the rider says they are based.
     *
     * `source` is included deliberately: a GPS fix was taken on the device at
     * registration, while a typed address is only a claim. An admin deciding
     * whether to trust the pincode should be able to tell which they are
     * looking at.
     */
    baseLocation: p.baseLocation
      ? {
          address: p.baseLocation.address,
          landmark: p.baseLocation.landmark,
          city: p.baseLocation.city,
          state: p.baseLocation.state,
          pincode: p.baseLocation.pincode,
          lat: p.baseLocation.lat,
          lng: p.baseLocation.lng,
          accuracy: p.baseLocation.accuracy,
          source: p.baseLocation.source,
          capturedAt: p.baseLocation.updatedAt,
        }
      : null,

    bank: p.bankDetails,
    // QA #45: new bank details waiting for an admin, and earlier decisions.
    pendingBank: p.bankChangeRequest?.requestedAt ? p.bankChangeRequest.toObject() : null,
    bankChangeHistory: p.bankChangeHistory || [],
    // QA #43: expiry corrections admins made after checking the licence.
    licenceExpiryChanges: p.licenceExpiryChanges || [],
    profile: {
      photoUrl: p.profilePhotoUrl || null,
      emergencyContact: p.emergencyContact?.phone ? p.emergencyContact : null,
      preferredLanguage: p.preferredLanguage || null,
    },

    documents: [
      { label: 'Driving Licence', url: p.drivingLicense?.url, category: 'Licence' },
      { label: 'Aadhaar — Front', url: p.aadhaar?.frontUrl, category: 'KYC' },
      { label: 'Aadhaar — Back', url: p.aadhaar?.backUrl, category: 'KYC' },
      { label: 'Bank Passbook', url: p.bankDetails?.passbookUrl, category: 'Bank' },
      { label: 'New bank passbook (waiting for approval)', url: p.bankChangeRequest?.passbookUrl, category: 'Bank' },
      { label: 'Profile photo', url: p.profilePhotoUrl, category: 'Profile' },
    ].filter((d) => d.url),

    metrics: {
      totalDeliveries: p.totalDeliveries,
      rating: p.rating,
      earnings: p.earnings,
      isAvailable: p.isAvailable,
    },
    // Ledger balances (authoritative) for riders on the finance workflow.
    finance: await riderFinancialSummary(p),
  }));
});

/**
 * QA #45: approve or reject an approved rider's new bank details after checking the passbook.
 * PATCH /api/admin/delivery-partners/:id/bank-change { decision: 'approve' | 'reject', reason? }
 * Approval replaces the payout account; a payout already requested keeps the account it recorded.
 */
export const reviewRiderBankChange = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'delivery', req.params.id);
  const { decision } = req.body || {};
  const reason = String(req.body?.reason || '').trim();
  if (!['approve', 'reject'].includes(decision)) throw httpError(400, 'Choose approve or reject');
  if (decision === 'reject' && reason.length < 5) throw httpError(400, 'Give the rider a reason of at least 5 characters');
  const partner = await DeliveryPartner.findById(req.params.id);
  if (!partner) throw httpError(404, 'Delivery partner not found');
  if (partner.isDeleted) throw httpError(409, 'Cannot approve a deleted delivery partner. Restore the rider from the Recycle Bin first.', { code: 'RIDER_DELETED' });
  const pending = partner.bankChangeRequest;
  if (!pending?.requestedAt) throw httpError(409, 'No bank change is waiting for this rider');
  const entry = {
    status: decision === 'approve' ? 'approved' : 'rejected', accountLast4: String(pending.accountNo || '').slice(-4), ifsc: pending.ifsc,
    bankName: pending.bankName, previousAccountLast4: String(partner.bankDetails?.accountNo || '').slice(-4), requestedAt: pending.requestedAt,
    reviewedAt: new Date(), reviewedBy: req.user._id, reviewedByName: req.user.name || req.user.email, reason: reason || undefined,
  };
  if (decision === 'approve') {
    partner.bankDetails = { accountNo: pending.accountNo, ifsc: pending.ifsc, holderName: pending.holderName, bankName: pending.bankName,
      upiId: pending.upiId || undefined, passbookUrl: pending.passbookUrl };
  }
  partner.bankChangeHistory = [...(partner.bankChangeHistory || []), entry].slice(-20);
  partner.bankChangeRequest = undefined;
  await partner.save();
  notifyRider(partner._id, {
    event: NOTIFICATION_EVENT.SYSTEM,
    title: decision === 'approve' ? 'New bank account approved' : 'Bank change not approved',
    message: decision === 'approve' ? `Payouts now go to your account ending ${entry.accountLast4}.` : `Your new bank details were not approved: ${reason}`,
    route: '/delivery/profile', dedupeKey: `rider-bank-review:${partner._id}:${entry.reviewedAt.getTime()}`,
  }).catch(() => {});
  return ok(res, { status: entry.status, accountLast4: entry.accountLast4 }, decision === 'approve' ? 'New bank details approved' : 'Bank change rejected');
});

/**
 * QA #43: correct a rider's licence expiry after checking the licence document. Only the date changes (the licence
 * and vehicle numbers keep their own validation in the rider's vehicle change); the date must be in the future, so
 * an expired licence can never be marked valid. Each change is kept in licenceExpiryChanges.
 * PATCH /api/admin/delivery-partners/:id/licence-expiry { expiryDate: 'YYYY-MM-DD', documentChecked: true, note }
 */
export const updateRiderLicenceExpiry = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'delivery', req.params.id);
  const { expiryDate, documentChecked } = req.body || {};
  const note = String(req.body?.note || '').trim();
  if (documentChecked !== true) throw httpError(400, 'Confirm you checked the expiry date on the licence document');
  if (note.length < 5 || note.length > 300) throw httpError(400, 'Write what you checked (5–300 characters)');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(expiryDate || ''))) throw httpError(400, 'Enter the expiry date as on the licence');
  // End of that day, India time: a licence is valid through its expiry date.
  const to = new Date(`${expiryDate}T23:59:59.999+05:30`);
  if (Number.isNaN(to.getTime())) throw httpError(400, 'Enter a real date');
  if (to <= new Date()) throw httpError(400, 'This licence has expired. An expired licence cannot be used for deliveries; ask the rider to renew it.');
  if (to.getFullYear() > new Date().getFullYear() + 40) throw httpError(400, 'That expiry date is too far ahead');
  const partner = await DeliveryPartner.findById(req.params.id);
  if (!partner) throw httpError(404, 'Delivery partner not found');
  if (partner.isDeleted) throw httpError(409, 'Cannot approve a deleted delivery partner. Restore the rider from the Recycle Bin first.', { code: 'RIDER_DELETED' });
  if (partner.vehicleType === 'bicycle' || !partner.drivingLicense?.no) throw httpError(400, 'This rider has no driving licence on file');
  if (!partner.drivingLicense?.url) throw httpError(400, 'No licence document on file to check');
  const from = partner.drivingLicense.expiryDate || null;
  partner.drivingLicense.expiryDate = to;
  partner.licenceExpiryChanges = [...(partner.licenceExpiryChanges || []), { from, to, by: req.user._id, byName: req.user.name || req.user.email, note, at: new Date() }].slice(-50);
  await partner.save();
  notifyRider(partner._id, {
    event: NOTIFICATION_EVENT.SYSTEM, title: 'Licence expiry updated',
    message: `Bulkimart checked your licence: it is valid until ${expiryDate.split('-').reverse().join('-')}.`,
    route: '/delivery/profile', dedupeKey: `rider-licence-expiry:${partner._id}:${to.getTime()}`,
  }).catch(() => {});
  return ok(res, { licenceExpiry: to, licenceExpired: false }, 'Licence expiry updated');
});

// @desc    Approve a rider — this is what unlocks the rider app
// @route   PATCH /api/admin/delivery-partners/:id/approve
// @access  Private/Admin
export const approveDeliveryPartner = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'delivery', req.params.id);
  const partner = await DeliveryPartner.findById(req.params.id);
  if (!partner) throw httpError(404, 'Delivery partner not found');
  if (partner.isDeleted) throw httpError(409, 'Cannot approve a deleted delivery partner. Restore the rider from the Recycle Bin first.', { code: 'RIDER_DELETED' });
  if (partner.status === VENDOR_STATUS.APPROVED) throw httpError(400, 'This rider is already approved');
  if (partner.onboardingStep < 4) throw httpError(400, 'This rider has not completed registration yet');

  // Approving someone whose licence has already lapsed would put an unlicensed
  // rider on the road under our name.
  // (A bike rider's licence is not checked while the admin has made the bike licence optional.)
  const { isBikeLicenceOptional } = await import('../services/riderEligibility.service.js');
  const { riderVehicleNeedsLicence } = await import('../utils/riderVehicles.js');
  if (partner.drivingLicense?.expiryDate && new Date(partner.drivingLicense.expiryDate) < new Date() && !(partner.vehicleType === 'bike' && isBikeLicenceOptional()) && riderVehicleNeedsLicence(partner.vehicleType)) {
    throw httpError(400, 'This driving licence has expired — ask the rider to upload a current one');
  }

  const prevStatus = partner.status;
  partner.status = VENDOR_STATUS.APPROVED;
  partner.approvedAt = new Date();
  partner.approvedBy = req.user._id;
  partner.rejectionReason = undefined;
  await partner.save();
  await recordDomainAudit({
    req, module: 'delivery', action: 'delivery.approved', recordType: 'delivery_partner',
    recordId: partner._id, recordName: partner.vehicleNo || String(partner._id),
    before: { status: prevStatus }, after: { status: partner.status },
    detail: `Approved delivery partner ${partner.vehicleNo || partner._id}`,
  });

  // CRITICAL: the role is what actually unlocks the rider app.
  await User.findByIdAndUpdate(partner.userId, { $addToSet: { roles: ROLE.DELIVERY } });
  void recordFunnelEvent({ app: 'rider', event: 'approved', actorId: partner._id });

  // Referral & Earn: the rider's step days start now (the sweeper also picks this up). Not awaited: approval never waits on it.
  const { onRefereeApproved } = await import('../services/referral.service.js');
  void onRefereeApproved('rider', partner.userId).catch((error) => console.error('[REFERRAL] rider approval update failed:', error?.message || error));

  return ok(res, { _id: partner._id, status: partner.status, approvedAt: partner.approvedAt },
    'Delivery partner approved');
});

// @desc    Reject a rider
// @route   PATCH /api/admin/delivery-partners/:id/reject
// @access  Private/Admin
export const rejectDeliveryPartner = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'delivery', req.params.id);
  const { reason } = req.body;
  if (!reason) throw httpError(400, 'A rejection reason is required');

  const partner = await DeliveryPartner.findById(req.params.id);
  if (!partner) throw httpError(404, 'Delivery partner not found');
  if (partner.isDeleted) throw httpError(409, 'Cannot approve a deleted delivery partner. Restore the rider from the Recycle Bin first.', { code: 'RIDER_DELETED' });

  const prevStatus = partner.status;
  partner.status = VENDOR_STATUS.REJECTED;
  partner.rejectionReason = reason;
  await partner.save();
  void recordFunnelEvent({ app: 'rider', event: 'rejected', actorId: partner._id });
  await recordDomainAudit({
    req, module: 'delivery', action: 'delivery.rejected', recordType: 'delivery_partner',
    recordId: partner._id, recordName: partner.vehicleNo || String(partner._id),
    before: { status: prevStatus }, after: { status: partner.status, rejectionReason: reason },
    reason, detail: `Rejected delivery partner ${partner.vehicleNo || partner._id}`,
  });

  await User.findByIdAndUpdate(partner.userId, { $pull: { roles: ROLE.DELIVERY } });

  // Joining fee: paid online → refunded automatically; not paid → the rider chooses again when resubmitting.
  const { onRiderApplicationRejected } = await import('../services/riderJoiningFee.service.js');
  const joiningFee = await onRiderApplicationRejected({ partnerId: partner._id, adminId: req.user._id, reason })
    .catch((error) => { console.error('[JOINING_FEE] refund on rejection failed:', error?.message || error); return { error: true }; });

  return ok(res, { _id: partner._id, status: partner.status, rejectionReason: reason, joiningFee },
    joiningFee?.refundCount ? 'Delivery partner rejected. The joining fee is being refunded.' : 'Delivery partner rejected');
});

// @desc    Suspend an approved rider
// @route   PATCH /api/admin/delivery-partners/:id/suspend
// @access  Private/Admin
export const suspendDeliveryPartner = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'delivery', req.params.id);
  const partner = await DeliveryPartner.findById(req.params.id);
  if (!partner) throw httpError(404, 'Delivery partner not found');
  if (partner.isDeleted) throw httpError(409, 'Cannot approve a deleted delivery partner. Restore the rider from the Recycle Bin first.', { code: 'RIDER_DELETED' });

  const prevPartner = { status: partner.status, isAvailable: partner.isAvailable };
  partner.status = VENDOR_STATUS.SUSPENDED;
  partner.rejectionReason = req.body.reason || 'Suspended by admin';
  // A suspended rider must not keep receiving assignments.
  partner.isAvailable = false;
  await partner.save();
  await recordDomainAudit({
    req, module: 'delivery', action: 'delivery.suspended', recordType: 'delivery_partner',
    recordId: partner._id, recordName: partner.vehicleNo || String(partner._id),
    before: prevPartner, after: { status: partner.status, isAvailable: false, rejectionReason: partner.rejectionReason },
    reason: partner.rejectionReason, detail: `Suspended delivery partner ${partner.vehicleNo || partner._id}`,
  });

  await User.findByIdAndUpdate(partner.userId, { $pull: { roles: ROLE.DELIVERY } });

  return ok(res, { _id: partner._id, status: partner.status }, 'Delivery partner suspended');
});

// @desc    Fleet totals for the delivery dashboard
// @route   GET /api/admin/delivery-partners/stats
// @access  Private/Admin
export const deliveryFleetStats = asyncHandler(async (req, res) => {
  // One grouped pass instead of six countDocuments round trips.
  const [byStatus, availableNow] = await Promise.all([
    DeliveryPartner.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    // Only an approved rider can be available; an approved-but-offline rider
    // still counts toward the fleet, just not toward dispatch capacity.
    DeliveryPartner.countDocuments({ status: VENDOR_STATUS.APPROVED, isAvailable: true }),
  ]);

  const counts = byStatus.reduce((acc, row) => ({ ...acc, [row._id]: row.count }), {});
  const approved = counts[VENDOR_STATUS.APPROVED] || 0;

  return ok(res, {
    // "Fleet" means people who can actually be sent out, so incomplete and
    // rejected applications are reported separately rather than inflating it.
    fleet: approved,
    available: availableNow,
    offline: Math.max(approved - availableNow, 0),
    pending: counts[VENDOR_STATUS.PENDING] || 0,
    rejected: counts[VENDOR_STATUS.REJECTED] || 0,
    suspended: counts[VENDOR_STATUS.SUSPENDED] || 0,
    incomplete: counts[VENDOR_STATUS.INCOMPLETE] || 0,
    totalRegistrations: Object.values(counts).reduce((a, b) => a + b, 0),
  });
});

/* ------------------------------------------------------------------ *
 * Rider pay rates — Delivery Fleet
 * ------------------------------------------------------------------ */

/**
 * The live rate card for each delivery mode, plus what changed before it.
 *
 * Always returns a row for every mode, even one nobody has configured — that
 * row is the environment default the platform is actually paying, and an admin
 * screen that showed nothing for it would be hiding a real figure.
 *
 * @route GET /api/admin/delivery-rates
 */
export const getDeliveryRates = asyncHandler(async (req, res) => {
  const active = await DeliveryRate.find({ isActive: true, $or: [{ effectiveFrom: { $lte: new Date() } }, { effectiveFrom: { $exists: false } }] }).sort({ createdAt: -1 }).lean();
  const history = await DeliveryRate.find().sort({ createdAt: -1 }).limit(50)
    .populate('updatedBy', 'name email').lean();

  const current = PAYOUT_MODES.map((mode) => {
    const row = active.find((r) => r.mode === mode);
    if (row) return { ...row, source: 'configured' };

    // Nothing saved for this mode — report what riderPayout is really using.
    const quote = riderPayout(1, { mode });
    return {
      mode,
      base: quote.base,
      perKm: quote.perKm,
      minPayout: 0,
      source: 'default',
    };
  });

  return ok(res, { current, history }, 'Delivery rates');
});

/**
 * Set the rate for one mode.
 *
 * Inserts rather than edits: the previous row is deactivated and kept, so the
 * history stays readable and a delivery priced months ago can still point at
 * the exact row it was paid under.
 *
 * @route POST /api/admin/delivery-rates
 */
export const setDeliveryRate = asyncHandler(async (req, res) => {
  const { mode, base, perKm, minPayout, maxPayout, note } = req.body;
  if (typeof base !== 'number' || typeof perKm !== 'number' || String(note || '').trim().length < 5) throw httpError(400, 'Explicit numeric rates and an audit reason of at least five characters are required');
  const activate = req.body.isActive === true;
  if (activate) {
    requireFinanceOperation();
    const customerTariff = await DeliveryChargeSetting.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
    if (!customerTariff?.distanceRates || !Number.isFinite(customerTariff.distanceRates.quick) || !Number.isFinite(customerTariff.distanceRates.same_day)) throw httpError(409, 'An independently approved customer distance tariff must be frozen before rider rate activation');
  }
  const effectiveFrom = req.body.effectiveFrom ? new Date(req.body.effectiveFrom) : new Date();
  if (!Number.isFinite(effectiveFrom.getTime())) throw httpError(400, 'Invalid effective date');
  if (activate && effectiveFrom > new Date()) throw httpError(409, 'Future rates must be saved as a draft');

  if (!PAYOUT_MODES.includes(mode)) {
    throw httpError(400, `Unknown delivery mode "${mode}" — expected ${PAYOUT_MODES.join(' or ')}`);
  }
  const b = Number(base);
  const k = Number(perKm);
  if (Math.abs(Math.round(b * 100) - b * 100) > 0.00001 || Math.abs(Math.round(k * 100) - k * 100) > 0.00001) throw httpError(400, 'Rider rates support at most two decimal places');
  if (!Number.isFinite(b) || b < 0) throw httpError(400, 'Base pay must be zero or more');
  if (!Number.isFinite(k) || k < 0) throw httpError(400, 'Per-kilometre pay must be zero or more');

  /**
   * A typo here is expensive and silent.
   *
   * ₹150/km instead of ₹15 would pay a rider ten times over on every delivery
   * until somebody noticed in a payout report. The ceiling is deliberately
   * generous — it exists to catch a slipped decimal, not to cap a real rate.
   */
  if (b > 1000 || k > 500) {
    throw httpError(400, 'That rate looks like a typo. Base must be under ₹1000 and per-km under ₹500.');
  }
  const min = minPayout == null || minPayout === '' ? 0 : Number(minPayout);
  const max = maxPayout === '' || maxPayout === undefined || maxPayout === null ? undefined : Number(maxPayout);
  if (!Number.isFinite(min) || min < 0 || max !== undefined && (!Number.isFinite(max) || max < 0)) throw httpError(400, 'Invalid payout limits');
  if (Math.abs(Math.round(min * 100) - min * 100) > 0.00001 || max !== undefined && Math.abs(Math.round(max * 100) - max * 100) > 0.00001) throw httpError(400, 'Payout limits support at most two decimal places');
  if (max !== undefined && max < min) throw httpError(400, 'Maximum payout cannot be below the minimum');

  const prevRadius = await RadiusSetting.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
  const session = await mongoose.startSession();
  let created;
  try {
    await session.withTransaction(async () => {
      // Exactly one active row per mode, so the lookup can never be ambiguous.
      if (activate) await DeliveryRate.updateMany({ mode, isActive: true }, { $set: { isActive: false } }, { session });
      const [row] = await DeliveryRate.create([{
        financeVersion: 2,
        mode, base: b, perKm: k,
        minPayout: min,
        ...(max !== undefined ? { maxPayout: max } : {}),
        isActive: activate,
        effectiveFrom,
        updatedBy: req.user?._id,
        note,
      }], { session });
      created = row;
    });
  } finally {
    await session.endSession();
  }

  // The next offer must carry the new figure, not the one after the TTL.
  await loadRates();

  return ok(res, created, activate ? 'Rider pay updated' : 'Rate draft saved; current customer delivery pricing and rider rates are unchanged');
});

/* --------------------------------------------------------------------------
 * Customer delivery charge — distinct from rider pay above. What a shopper
 * pays, not what a rider earns; the two have never been the same number.
 * ------------------------------------------------------------------ */

/**
 * The live customer delivery charge, plus what changed before it.
 *
 * @route GET /api/admin/delivery-charge
 */
export const getDeliveryChargeSettingForAdmin = asyncHandler(async (req, res) => {
  const active = await DeliveryChargeSetting.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
  const history = await DeliveryChargeSetting.find().sort({ createdAt: -1 }).limit(50)
    .populate('updatedBy', 'name email').lean();

  const live = getDeliveryChargeSetting();
  const current = active
    ? { ...active, source: 'configured' }
    : { flatFee: live.flatFee, source: 'default' };

  return ok(res, { current, history }, 'Delivery charge setting');
});

/**
 * Set the customer delivery charge.
 *
 * Same insert-not-edit pattern as setDeliveryRate above: the previous row is
 * deactivated and kept, so a past order can still point at the exact figure
 * it was priced under.
 *
 * @route POST /api/admin/delivery-charge
 */
export const setDeliveryChargeSettingForAdmin = asyncHandler(async (req, res) => {
  const { flatFee, note } = req.body;
  if (req.body.distanceRates !== undefined) {
    requireFinanceOperation();
    for (const mode of PAYOUT_MODES) {
      const value = req.body.distanceRates?.[mode];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 500 || Math.abs(Math.round(value * 100) - value * 100) > 0.00001) throw httpError(400, 'Explicit nonnegative customer per-kilometre tariffs with at most two decimals are required for both modes');
    }
    if (String(note || '').trim().length < 5) throw httpError(400, 'Customer tariff approval reason is required');
  }

  const fee = Number(flatFee);
  if (!Number.isFinite(fee) || fee < 0) throw httpError(400, 'Delivery charge must be zero or more');

  // A typo here overcharges (or undercharges) every order until noticed —
  // same reasoning as the rider-rate typo guard above.
  if (fee > 500) throw httpError(400, 'That delivery charge looks like a typo — must be under ₹500.');

  const prevRadius = await RadiusSetting.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
  const session = await mongoose.startSession();
  let created;
  try {
    await session.withTransaction(async () => {
      const currentTariff = await DeliveryChargeSetting.findOne({ isActive: true }).sort({ createdAt: -1 }).session(session).lean();
      await DeliveryChargeSetting.updateMany({ isActive: true }, { $set: { isActive: false } }, { session });
      const [row] = await DeliveryChargeSetting.create([{
        flatFee: fee,
        distanceRates: req.body.distanceRates === undefined ? currentTariff?.distanceRates : { quick: req.body.distanceRates.quick, same_day: req.body.distanceRates.same_day },
        isActive: true,
        effectiveFrom: new Date(),
        updatedBy: req.user?._id,
        note,
      }], { session });
      created = row;
    });
  } finally {
    await session.endSession();
  }

  // The next cart/checkout price must carry the new figure, not the one
  // after the cache TTL.
  await loadDeliveryChargeSetting();

  return ok(res, created, 'Customer delivery charge updated');
});

/**
 * @desc    The three radius ceilings — Same-Day, seller service, delivery
 *          partner pickup. Same shape as GET /api/admin/delivery-charge:
 *          `current` is the active row, or a `{ source: 'default' }` object
 *          built from the env-var/hardcoded fallback if nothing has been
 *          configured yet. `history` is the last 50 rows.
 * @route   GET /api/admin/radius-settings
 * @access  Private/Admin
 */
export const getRadiusSettingForAdmin = asyncHandler(async (req, res) => {
  const active = await RadiusSetting.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
  const history = await RadiusSetting.find().sort({ createdAt: -1 }).limit(50)
    .populate('updatedBy', 'name email').lean();

  const live = getRadiusSetting();
  const current = active
    ? { ...active, source: 'configured' }
    : { ...live, source: 'default' };

  return ok(res, { current, history }, 'Radius settings');
});

/**
 * @desc    Set the three radius ceilings.
 *
 * Same insert-not-edit pattern as setDeliveryChargeSettingForAdmin above:
 * the previous row is deactivated and kept, so a past change stays
 * auditable. Every value is validated independently — none of these three
 * numbers is allowed to silently fall back to a stale default because the
 * admin only meant to change one of them; the frontend always sends all
 * three.
 *
 * This does NOT touch any Seller.serviceRadiusKm / sameDay.radiusKm or
 * DeliveryPartner.deliveryRadiusKm document — lowering a ceiling here
 * never mutates an already-stored individual radius (see Phase 1 audit).
 * It only changes what a *future* write to those fields is allowed to be,
 * and (for Same-Day only) the live `Math.min` clamp in sameDay.service.js.
 *
 * @route POST /api/admin/radius-settings
 */
export const setRadiusSettingForAdmin = asyncHandler(async (req, res) => {
  const { sameDayMaxRadiusKm, sellerServiceMaxRadiusKm, deliveryPartnerMaxRadiusKm, note } = req.body;

  const parse = (label, raw) => {
    const n = Number(raw);
    if (raw === undefined || raw === null || raw === '') throw httpError(400, `${label} is required`);
    if (!Number.isFinite(n)) throw httpError(400, `${label} must be a number`);
    if (n <= 0) throw httpError(400, `${label} must be greater than 0`);
    if (n > RADIUS_HARD_SAFETY_CEILING_KM) {
      throw httpError(400, `${label} cannot exceed ${RADIUS_HARD_SAFETY_CEILING_KM}km`);
    }
    return Number(n.toFixed(2));
  };

  const sameDayKm = parse('Same-Day maximum radius', sameDayMaxRadiusKm);
  const sellerKm = parse('Seller service maximum radius', sellerServiceMaxRadiusKm);
  const partnerKm = parse('Delivery partner maximum radius', deliveryPartnerMaxRadiusKm);

  const prevRadius = await RadiusSetting.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
  const session = await mongoose.startSession();
  let createdRow;
  try {
    await session.withTransaction(async () => {
      await RadiusSetting.updateMany({ isActive: true }, { $set: { isActive: false } }, { session });
      const [row] = await RadiusSetting.create([{
        sameDayMaxRadiusKm: sameDayKm,
        sellerServiceMaxRadiusKm: sellerKm,
        deliveryPartnerMaxRadiusKm: partnerKm,
        isActive: true,
        effectiveFrom: new Date(),
        updatedBy: req.user?._id,
        note,
      }], { session });
      createdRow = row;
    });
  } finally {
    await session.endSession();
  }

  // The very next Same-Day check / radius write must see the new ceiling,
  // not whatever the TTL happened to be holding.
  await loadRadiusSetting();
  const radDiff = diffAuditFields(prevRadius, createdRow, ['sameDayMaxRadiusKm', 'sellerServiceMaxRadiusKm', 'deliveryPartnerMaxRadiusKm']);
  await recordDomainAudit({
    req, module: 'settings', action: 'settings.radius_updated', recordType: 'radius_setting',
    recordId: createdRow?._id || 'radius', recordName: 'Radius Settings',
    before: prevRadius ? radDiff.before : null, after: prevRadius ? radDiff.after : {
      sameDayMaxRadiusKm: createdRow.sameDayMaxRadiusKm,
      sellerServiceMaxRadiusKm: createdRow.sellerServiceMaxRadiusKm,
      deliveryPartnerMaxRadiusKm: createdRow.deliveryPartnerMaxRadiusKm,
    },
    reason: note, detail: 'Updated platform radius ceilings',
  });

  return ok(res, createdRow, 'Radius settings updated');
});

/**
 * What a rider would earn, at a distance the admin types.
 *
 * Runs the real riderPayout(), so the number on the admin's screen is the same
 * number the rider's offer screen will show. A separate formula here would be
 * the ₹97/₹37 bug rebuilt in the admin panel.
 *
 * @route GET /api/admin/delivery-rates/preview?distanceKm=4&mode=quick
 */
export const previewDeliveryRate = asyncHandler(async (req, res) => {
  const km = Number(req.query.distanceKm);
  if (!Number.isFinite(km) || km < 0) throw httpError(400, 'Enter a distance in kilometres');

  const modes = req.query.mode ? [req.query.mode] : PAYOUT_MODES;
  const rows = modes.map((mode) => {
    const override = (req.query.base !== undefined && req.query.perKm !== undefined)
      ? { base: Number(req.query.base), perKm: Number(req.query.perKm),
          minPayout: Number(req.query.minPayout) || 0,
          maxPayout: req.query.maxPayout ? Number(req.query.maxPayout) : undefined }
      : undefined;
    return riderPayout(km, { mode, rates: override });
  });

  return ok(res, { distanceKm: km, quotes: rows }, 'Payout preview');
});

/**
 * What a proposed rate would have cost over recent deliveries.
 *
 * An admin changing ₹10 to ₹15 is committing the platform to a bill they cannot
 * see from the form. This reprices the last 30 days of completed deliveries
 * under the proposed figures and reports the difference, so the decision is made
 * with the number in front of them.
 *
 * @route GET /api/admin/delivery-rates/impact?mode=quick&base=20&perKm=15
 */
export const deliveryRateImpact = asyncHandler(async (req, res) => {
  const { mode } = req.query;
  if (!PAYOUT_MODES.includes(mode)) throw httpError(400, 'Choose a delivery mode');

  const base = Number(req.query.base);
  const perKm = Number(req.query.perKm);
  if (!Number.isFinite(base) || !Number.isFinite(perKm)) throw httpError(400, 'Enter both base and per-km');

  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const deliveries = await Delivery.find({
    status: 'delivered',
    endTime: { $gte: since },
  }).select('route partnerEarnings ratesUsed').lean();

  const mine = deliveries.filter((d) => (d.ratesUsed?.mode || 'quick') === mode);

  let paid = 0, proposed = 0;
  for (const d of mine) {
    paid += Number(d.partnerEarnings) || 0;
    proposed += riderPayout(d.route?.distanceKm, {
      mode,
      rates: { base, perKm, minPayout: Number(req.query.minPayout) || 0 },
    }).total;
  }

  return ok(res, {
    mode,
    deliveries: mine.length,
    windowDays: 30,
    paid: Math.round(paid),
    proposed: Math.round(proposed),
    difference: Math.round(proposed - paid),
  }, 'Rate impact over the last 30 days');
});





















/* ============================================================================
 * DASHBOARD OVERVIEW ANALYTICS — Platform Overview tab
 * ========================================================================== */

// Orders that never actually completed don't count toward revenue or the
// category sales breakdown below — a cancelled/returned/refunded order was
// never real money that landed on the platform.
const REVENUE_EXCLUDED_STATUSES = ['cancelled', 'return_requested', 'returned', 'refunded'];

/**
 * Sum of sold quantity per top-level (header) category, split by channel.
 *
 * Categories only go three levels deep in this app (Header → Main → Sub), so
 * resolving "which header does this leaf roll up to" is a small in-memory
 * walk over the whole category collection (a few hundred rows, cheap to hold
 * entirely) rather than a $graphLookup — simpler, and this only runs for an
 * admin dashboard view, never a hot path.
 */
const computeCategorySales = async (limit = 5) => {
  const [categories, itemTotals] = await Promise.all([
    Category.find({}).select('name parent type').lean(),
    Order.aggregate([
      { $match: { status: { $nin: REVENUE_EXCLUDED_STATUSES }, isReview: { $ne: true } } },
      { $unwind: '$items' },
      { $group: { _id: '$items.productId', qty: { $sum: '$items.qty' } } },
    ]),
  ]);

  const catById = new Map(categories.map((c) => [String(c._id), c]));
  const rootNameCache = new Map();
  const rootNameOf = (categoryId) => {
    const key = String(categoryId);
    if (rootNameCache.has(key)) return rootNameCache.get(key);
    let cur = catById.get(key);
    let hops = 0;
    while (cur && cur.parent && hops < 5) {
      cur = catById.get(String(cur.parent));
      hops += 1;
    }
    const name = cur?.name || null;
    rootNameCache.set(key, name);
    return name;
  };

  const productIds = itemTotals.map((row) => row._id).filter(Boolean);
  const products = await Product.find({ _id: { $in: productIds } }).select('type category').lean();
  const productById = new Map(products.map((p) => [String(p._id), p]));

  const sums = { ecommerce: new Map(), grocery: new Map() };
  for (const row of itemTotals) {
    const product = productById.get(String(row._id));
    if (!product || !sums[product.type]) continue;
    const rootName = rootNameOf(product.category);
    if (!rootName) continue;
    const bucket = sums[product.type];
    bucket.set(rootName, (bucket.get(rootName) || 0) + row.qty);
  }

  const topOf = (bucket) => [...bucket.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, qty]) => ({ name, qty }));

  return { ecommerceCategories: topOf(sums.ecommerce), quickCommerceCategories: topOf(sums.grocery) };
};

// @desc    Platform Overview — KPI cards + recent-activity widgets
// @route   GET /api/admin/dashboard/overview
// @access  Private/Admin
export const getDashboardOverview = asyncHandler(async (req, res) => {
  const [
    pendingSellers, totalOrders, ecommerceOrders, groceryOrders,
    totalUsers, totalSellers,
    recentOrdersRaw, lowStockRaw, recentSellersRaw, categorySales,
  ] = await Promise.all([
    Seller.countDocuments({ status: VENDOR_STATUS.PENDING }),
    Order.countDocuments({}),
    Order.countDocuments({ type: CHANNEL.ECOM }),
    Order.countDocuments({ type: CHANNEL.GROCERY }),
    customerAudienceFilter().then((audience) => User.countDocuments(audience)),
    Seller.countDocuments({ status: VENDOR_STATUS.APPROVED }),
    Order.find({}).sort({ createdAt: -1 }).limit(10).select('orderNo type pricing.totalAmount status createdAt').lean(),
    Product.find({ stock: { $lt: 10 }, isDeleted: false, fulfillmentType: { $ne: 'digital' } }).sort({ stock: 1 }).limit(10)
      .populate('sellerId', 'businessName').lean(),
    Seller.find({}).sort({ createdAt: -1 }).limit(5).select('businessName status createdAt').lean(),
    computeCategorySales(5),
  ]);

  return ok(res, {
    revenue: null, // Deprecated ambiguous metric; use permission-scoped financial-metrics.
    pendingSellers,
    totalOrders,
    ecommerceOrders,
    groceryOrders,
    totalUsers,
    totalSellers,
    recentOrders: recentOrdersRaw.map((o) => ({
      id: o._id,
      buyerName: 'Customer',
      orderNo: o.orderNo,
      type: o.type,
      amount: (() => { try { return dashboardMoneyPaise(o.pricing?.totalAmount) / 100; } catch { return null; } })(),
      status: o.status,
      createdAt: o.createdAt,
    })),
    lowStockAlerts: lowStockRaw.map((p) => ({
      id: p._id,
      name: p.name,
      stock: p.stock,
      sellerName: p.sellerId?.businessName || '—',
    })),
    recentSellers: recentSellersRaw.map((s) => ({
      id: s._id,
      name: s.businessName,
      status: s.status,
      createdAt: s.createdAt,
    })),
    ...categorySales,
  });
});

/* ============================================================================
 * CONSUMER MANAGEMENT — Consumer Users tab
 * ========================================================================== */

// @desc    Buyer counts by behavioural status — total/active/inactive/blocked,
//          plus new-signup counts for the last 7/30 days
// @route   GET /api/admin/consumers/stats
// @access  Private/Admin
export const getConsumerStats = asyncHandler(async (req, res) => {
  const now = new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const customerFilter = await customerAudienceFilter();

  const [total, blocked, newLast7Days, newLast30Days, recentBuyerIds] = await Promise.all([
    User.countDocuments(customerFilter),
    User.countDocuments({ ...customerFilter, isActive: false }),
    User.countDocuments({ ...customerFilter, createdAt: { $gte: sevenDaysAgo } }),
    User.countDocuments({ ...customerFilter, createdAt: { $gte: thirtyDaysAgo } }),
    Order.distinct('userId', { createdAt: { $gte: thirtyDaysAgo } }),
  ]);
  const [active, inactive] = await Promise.all([
    User.countDocuments({ ...customerFilter, isActive: true, _id: { $in: recentBuyerIds } }),
    User.countDocuments({ ...customerFilter, isActive: true, _id: { $nin: recentBuyerIds } }),
  ]);

  return ok(res, { total, active, inactive, blocked, newLast7Days, newLast30Days });
});

/**
 * @desc    Recent buyer-account activity, newest first
 * @route   GET /api/admin/consumers/activity-log?state=&district=
 * @access  Private/Admin
 *
 * There is no dedicated login/session or field-level audit trail in this
 * schema — wallet transactions are the one genuinely timestamped per-event
 * record a buyer account has, so they anchor this feed. Profile/address
 * edits are surfaced as a single "account updated" entry per user off
 * `updatedAt`, since individual field changes aren't tracked separately.
 *
 * `state`/`district` are the same geographic filter as listUsers — matched
 * against each buyer's DEFAULT address only, `district` really meaning
 * `city` (see listUsers's own comment for why). Every row's `location` is
 * resolved from that same default address — a real value, never the
 * "Not tracked" placeholder that's honest only for Device/IP (which truly
 * has no capture path anywhere in this codebase).
 */
export const getCustomerActivityLog = asyncHandler(async (req, res) => {
  const cap = Math.min(Number(req.query.limit) || 50, 200);
  const { state, district, search, action } = req.query;

  let allowedIds = null;
  const locationByUserId = new Map();

  if (state || district) {
    const elemMatch = { isDefault: true };
    if (state) elemMatch.state = new RegExp(`^${escapeRegexForUserFilter(state)}$`, 'i');
    if (district) elemMatch.city = new RegExp(`^${escapeRegexForUserFilter(district)}$`, 'i');

    const matched = await User.find({ roles: 'buyer', addresses: { $elemMatch: elemMatch } }).select('_id addresses').lean();
    allowedIds = matched.map((u) => u._id);
    for (const u of matched) {
      const def = (u.addresses || []).find((a) => a.isDefault);
      if (def) locationByUserId.set(String(u._id), [def.city, def.state].filter(Boolean).join(', '));
    }
    if (allowedIds.length === 0) return ok(res, []); // nobody matches this state/district — nothing further to query
  }

  const customerScope = await getRecordScopeContext(req, 'customers');
  if (customerScope.scope === 'none') return ok(res, []);
  if (customerScope.scope !== 'all') {
    const allowedSet = new Set((customerScope.allowedIds || []).map(String));
    if (allowedIds) {
      allowedIds = allowedIds.filter((id) => allowedSet.has(String(id)));
      if (allowedIds.length === 0) return ok(res, []);
    } else {
      allowedIds = customerScope.allowedIds;
      if (allowedIds.length === 0) return ok(res, []);
    }
  }

  const searchRx = search && String(search).trim() ? new RegExp(escapeRegex(String(search).trim()), 'i') : null;
  const searchClause = searchRx ? { $or: [{ name: searchRx }, { phone: searchRx }] } : {};
  const walletMatch = { roles: 'buyer', 'wallet.transactions.0': { $exists: true }, ...(allowedIds ? { _id: { $in: allowedIds } } : {}), ...searchClause };
  // Profile-update rows only for real customers: seller and rider logins also carry the buyer role.
  const accountFilter = { ...(await customerAudienceFilter()), ...(allowedIds ? { _id: { $in: allowedIds } } : {}), ...searchClause };

  const wantWallet = !action || action === 'All' || action === 'wallet_credit' || action === 'wallet_debit';
  const wantAccount = !action || action === 'All' || action === 'account_update';
  const txnTypeFilter = action === 'wallet_credit' ? 'credit' : action === 'wallet_debit' ? 'debit' : null;

  const [walletEvents, recentlyUpdated] = await Promise.all([
    wantWallet
      ? User.aggregate([
        { $match: walletMatch },
        { $unwind: '$wallet.transactions' },
        ...(txnTypeFilter ? [{ $match: { 'wallet.transactions.type': txnTypeFilter } }] : []),
        { $sort: { 'wallet.transactions.createdAt': -1 } },
        { $limit: cap },
        { $project: {
          userId: '$_id', userName: '$name', userPhone: '$phone',
          txnType: '$wallet.transactions.type', amount: '$wallet.transactions.amount',
          description: '$wallet.transactions.description', timestamp: '$wallet.transactions.createdAt',
        } },
      ])
      : Promise.resolve([]),
    wantAccount
      ? User.find(accountFilter).sort({ updatedAt: -1 }).limit(cap).select('name phone updatedAt createdAt').lean()
      : Promise.resolve([]),
  ]);

  const walletRows = walletEvents.map((w) => ({
    userId: w.userId,
    type: w.txnType === 'credit' ? 'wallet_credit' : 'wallet_debit',
    userName: w.userName,
    userPhone: w.userPhone,
    description: w.description || (w.txnType === 'credit' ? 'Wallet credited' : 'Wallet debited'),
    amount: w.amount,
    timestamp: w.timestamp,
  }));

  const accountRows = recentlyUpdated
    .filter((u) => u.updatedAt && u.createdAt && u.updatedAt.getTime() !== u.createdAt.getTime())
    .map((u) => ({
      userId: u._id,
      type: 'account_update',
      userName: u.name,
      userPhone: u.phone,
      description: 'Profile or saved address updated',
      timestamp: u.updatedAt,
    }));

  let merged = [...walletRows, ...accountRows]
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
    .slice(0, cap);

  // Resolve real locations for whichever buyers ended up in the merged feed.
  // Already known above when a state/district filter was active; otherwise
  // one small lookup for just this (capped, so always small) set of users.
  if (!allowedIds) {
    const ids = [...new Set(merged.map((r) => String(r.userId)).filter(Boolean))];
    if (ids.length) {
      const located = await User.find({ _id: { $in: ids } }).select('_id addresses').lean();
      for (const u of located) {
        const def = (u.addresses || []).find((a) => a.isDefault);
        if (def) locationByUserId.set(String(u._id), [def.city, def.state].filter(Boolean).join(', '));
      }
    }
  }

  merged = merged.map((r) => ({ ...r, location: locationByUserId.get(String(r.userId)) || null }));

  return ok(res, await maskPayloadForRequest(req, 'customers', merged));
});

/**
 * @desc    Order history — one buyer's (consumer detail drawer), every
 *          order on a channel (the main E-Commerce/Quick Commerce Orders
 *          tabs), or every order ever placed across BOTH channels (the
 *          Consumer Users -> Orders tab) — paginated either way.
 * @route   GET /api/admin/consumers/orders?userId=&type=&status=&search=
 * @access  Private/Admin
 *
 * Every filter is optional now. Omitting all of them used to 400 — "an
 * unfiltered dump of every order ever placed is never what either caller
 * actually wants" — but the Consumer Users directory's own Orders tab is
 * now exactly that caller: it wants the full history across channels,
 * always current as new orders come in, one paginated query at a time.
 */
export const getCustomerOrders = asyncHandler(async (req, res) => {
  const { userId, type, status, search, salesChannel } = req.query;
  // Wholesale has its own admin list; retail lists exclude it. Orders saved
  // before salesChannel existed are retail (the schema default).
  if (salesChannel !== undefined && !['retail', 'wholesale'].includes(salesChannel)) throw httpError(400, 'Sales channel must be retail or wholesale');
  const { page, limit, skip } = getPagination(req.query);

  const baseFilter = {};
  if (userId) baseFilter.userId = userId;
  if (type) baseFilter.type = type;
  if (status) baseFilter.status = status;
  if (salesChannel === 'wholesale') baseFilter.salesChannel = 'wholesale';
  else if (salesChannel === 'retail') baseFilter.salesChannel = { $ne: 'wholesale' };

  if (search) {
    const maskedSet = await resolveMaskedFieldsForRequest(req);
    const rx = new RegExp(escapeRegexForUserFilter(search), 'i');
    const userSearchOr = [{ name: rx }, ...(maskedSet.has('customer_phone') ? [] : [{ phone: rx }])];
    const matchingUsers = await User.find({ $or: userSearchOr }).select('_id').lean();
    baseFilter.$or = [{ orderNo: rx }, { userId: { $in: matchingUsers.map((u) => u._id) } }];
  }

  const { filter } = await buildScopedMongoFilter(req, 'orders', baseFilter);

  const [orders, total] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit)
      .populate('userId', 'name phone')
      .populate('items.sellerId', 'businessName storeDetails.name storeDetails.address storeDetails.city storeDetails.phone')
      .populate({
        path: 'deliveryPartnerId',
        select: 'vehicleType vehicleNo userId',
        populate: { path: 'userId', select: 'name phone' },
      })
      .populate('paymentId', 'method status amount refund')
      .populate('deliveryId', 'status createdAt startTime endTime otpVerified timeline pickupLocation dropLocation route')
      .lean(),
    Order.countDocuments(filter),
  ]);

  return paginated(res, await maskPayloadForRequest(req, 'orders', orders), { page, limit, total });
});

// @desc    Every product review, flattened across the catalogue, newest first
// @route   GET /api/admin/consumers/reviews?search=
// @access  Private/Admin
export const getCustomerReviews = asyncHandler(async (req, res) => {
  const { search, status, rating } = req.query;
  const { page, limit, skip } = getPagination(req.query);

  const pipeline = [
    { $match: { 'ratings.reviews.0': { $exists: true } } },
    { $unwind: '$ratings.reviews' },
    { $match: { 'ratings.reviews.isDeleted': { $ne: true } } },
    { $lookup: { from: 'users', localField: 'ratings.reviews.userId', foreignField: '_id', as: 'reviewer' } },
    { $unwind: { path: '$reviewer', preserveNullAndEmptyArrays: true } },
    { $project: {
      reviewId: '$ratings.reviews._id',
      productId: '$_id',
      productName: '$name',
      // The snapshot taken at submission, falling back to the live account
      // for any review written before that field existed.
      userName: { $ifNull: ['$ratings.reviews.userName', '$reviewer.name'] },
      userPhone: '$reviewer.phone',
      rating: '$ratings.reviews.rating',
      comment: '$ratings.reviews.comment',
      // A review stored before moderation existed has no status at all;
      // it is reported as pending so it surfaces in the queue rather than
      // vanishing from every filter.
      status: { $ifNull: ['$ratings.reviews.status', 'pending'] },
      rejectionReason: '$ratings.reviews.rejectionReason',
      createdAt: '$ratings.reviews.createdAt',
    } },
    { $sort: { createdAt: -1 } },
  ];

  // Filtered after the projection so it reads the same normalised `status`
  // the admin list is showing.
  if (status && status !== 'all') {
    pipeline.push({ $match: { status } });
  }
  if (rating && rating !== 'All' && Number.isFinite(Number(rating))) {
    pipeline.push({ $match: { rating: Number(rating) } });
  }
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    pipeline.push({ $match: { $or: [{ productName: rx }, { userName: rx }, { comment: rx }] } });
  }

  const customerScope = await getRecordScopeContext(req, 'customers');
  if (customerScope.scope === 'none') return paginated(res, [], { page, limit, total: 0 });
  if (customerScope.scope !== 'all') {
    if (!customerScope.allowedIds.length) return paginated(res, [], { page, limit, total: 0 });
    // Before $unwind this only narrows to products with at least one in-scope review; the match after
    // $unwind keeps just the in-scope reviews (otherwise every other shopper's review on that product leaked).
    const inScope = { 'ratings.reviews.userId': { $in: customerScope.allowedIds } };
    pipeline.unshift({ $match: inScope });
    pipeline.splice(pipeline.findIndex((stage) => stage.$unwind === '$ratings.reviews') + 1, 0, { $match: inScope });
  }

  const [rows, countRows] = await Promise.all([
    Product.aggregate([...pipeline, { $skip: skip }, { $limit: limit }]),
    Product.aggregate([...pipeline, { $count: 'total' }]),
  ]);

  return paginated(res, await maskPayloadForRequest(req, 'customers', rows), { page, limit, total: countRows[0]?.total || 0 });
});

/**
 * @desc    Approve or reject one review
 * @route   PATCH /api/admin/consumers/reviews/:id/status
 * @access  Private/Admin
 *
 * This is the gate: a review is invisible to shoppers and worth nothing to
 * the product's score until it passes through here. Approving or un-approving
 * one moves the score, so the rollup is recomputed from approved reviews by
 * the same helper the submission path uses.
 */
export const updateReviewStatus = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status, rejectionReason } = req.body;

  if (!['approved', 'rejected', 'pending'].includes(status)) {
    throw httpError(400, 'Status must be approved, rejected or pending');
  }

  const product = await Product.findOne({ 'ratings.reviews._id': id });
  if (!product) throw httpError(404, 'Review not found');

  const review = product.ratings.reviews.id(id);
  if (!review) throw httpError(404, 'Review not found');
  // Record scope: a staff admin may moderate only reviews written by customers assigned to them.
  await assertRecordAccess(req, 'customers', review.userId);

  const prevReview = { status: review.status, rejectionReason: review.rejectionReason };
  review.status = status;

  const isRejection = status === 'rejected';
  if (isRejection && rejectionReason !== undefined) {
    review.rejectionReason = rejectionReason;
  }

  const rollup = applyApprovedRatings(product);

  /**
   * A targeted update, not `product.save()`.
   *
   * Saving would run the product's own pre-validate hook over a document
   * whose variants/pricing this edit never touched — moderating a review
   * must not be able to fail on, or rewrite, unrelated product fields.
   */
  const update = {
    $set: {
      'ratings.reviews.$.status': review.status,
      'ratings.count': rollup.count,
      'ratings.average': rollup.average,
    },
  };

  if (isRejection) {
    update.$set['ratings.reviews.$.rejectionReason'] = review.rejectionReason || '';
  } else {
    /**
     * `$unset`, not `$set: undefined` — Mongoose strips undefined values out
     * of an update, so assigning it leaves the old value in place. Approving
     * a previously-rejected review would otherwise keep the note explaining
     * why it was turned down, sitting on a review that is now live.
     */
    update.$unset = { 'ratings.reviews.$.rejectionReason': '' };
    review.rejectionReason = undefined;
  }

  await Product.updateOne({ _id: product._id, 'ratings.reviews._id': id }, update);
  const reviewDiff = diffAuditFields(prevReview, review, ['status', 'rejectionReason']);
  await recordDomainAudit({
    req, module: 'customers', action: 'customers.review_moderated', recordType: 'review',
    recordId: id, recordName: `Review on ${product.name}`,
    before: reviewDiff.before, after: reviewDiff.after,
    reason: isRejection ? review.rejectionReason : undefined,
    detail: `Moderated review on ${product.name} to ${review.status}`,
  });

  return ok(res, {
    reviewId: id,
    productId: product._id,
    status: review.status,
    ratings: rollup,
  }, `Review ${status}`);
});

// @desc    Remove one review from a product's embedded reviews array
// @route   DELETE /api/admin/consumers/reviews/:id
// @access  Private/Admin
export const deleteCustomerReview = asyncHandler(async (req, res) => {
  const { id } = req.params;

  // Record scope first: look up whose review it is before removing it.
  const owner = await Product.findOne({ 'ratings.reviews._id': id }, { 'ratings.reviews.$': 1 }).lean();
  if (!owner) throw httpError(404, 'Review not found');
  await assertRecordAccess(req, 'customers', owner.ratings?.reviews?.[0]?.userId);
  const gate = await assertDirectDeleteAllowed({ recordType: 'review', recordId: id, req });
  const out = await executeDirectSoftDelete({ recordType: 'review', recordId: id, req, gate });
  return ok(res, out, 'Review moved to Recycle Bin');
});

/* ============================================================================
 * ADMIN NOTIFICATIONS
 * ============================================================================
 * Admin's own inbox — separate from /api/notifications (User-only, see
 * notification.controller.js) because Admin is a different model with no
 * relationship to a User document. Same envelope/shape as the User-facing
 * endpoints on purpose, just scoped by recipientModel: 'Admin' instead.
 * ========================================================================== */

// @desc    List the caller admin's own notifications, newest first.
// @route   GET /api/admin/notifications
// @access  Private/Admin
export const getAdminNotifications = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query, 20, 50);
  const filter = { userId: req.user._id, recipientModel: 'Admin', event: { $ne: 'SELLER_PROMOTION_UPDATE' }, 'metadata.promotionId': null };

  const [items, total] = await Promise.all([
    NotificationModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    NotificationModel.countDocuments(filter),
  ]);

  return paginated(res, items, { page, limit, total });
});

// @desc    Unread count for the caller admin.
// @route   GET /api/admin/notifications/unread-count
// @access  Private/Admin
export const getAdminUnreadCount = asyncHandler(async (req, res) => {
  const count = await NotificationModel.countDocuments({ userId: req.user._id, recipientModel: 'Admin', isRead: false, event: { $ne: 'SELLER_PROMOTION_UPDATE' }, 'metadata.promotionId': null });
  return ok(res, { count });
});

// @desc    Mark one of the caller admin's own notifications read.
// @route   PATCH /api/admin/notifications/:id/read
// @access  Private/Admin
export const markAdminNotificationRead = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid notification id');
  const notification = await NotificationModel.findOneAndUpdate(
    { _id: req.params.id, userId: req.user._id, recipientModel: 'Admin' },
    { $set: { isRead: true } },
    { returnDocument: 'after' }
  );
  if (!notification) throw httpError(404, 'Notification not found');
  return ok(res, notification, 'Marked as read');
});

// @desc    Mark all of the caller admin's own notifications read.
// @route   PATCH /api/admin/notifications/read-all
// @access  Private/Admin
export const markAllAdminNotificationsRead = asyncHandler(async (req, res) => {
  const result = await NotificationModel.updateMany(
    { userId: req.user._id, recipientModel: 'Admin', isRead: false },
    { $set: { isRead: true } }
  );
  return ok(res, { modified: result.modifiedCount }, 'All notifications marked as read');
});

/* ============================================================================
 * SUPPORT TICKETS
 * ========================================================================== */

const normalizeStatus = (t) => ({ ...t, status: LEGACY_TICKET_STATUS_MAP[t.status] || t.status });

const uploadAdminAttachments = async (files = [], req = null) => {
  if (!files.length) return [];
  if (files.length > TICKET_MAX_ATTACHMENTS) throw httpError(400, `You can attach at most ${TICKET_MAX_ATTACHMENTS} files`);
  const uploaded = [];
  for (const file of files) {
    const meta = await uploadFileWithMeta(file.buffer, 'support-tickets', {
      resource_type: file.mimetype === 'application/pdf' ? 'raw' : 'image',
      ...mediaContext(req, file),
    });
    uploaded.push({
      url: meta.url, publicId: meta.publicId, fileName: file.originalname,
      mimeType: file.mimetype, size: meta.size, resourceType: meta.resourceType,
    });
  }
  return uploaded;
};

// @desc    List support tickets — filterable by status/category/requesterRole, searchable
// @route   GET /api/admin/tickets?status=&category=&requesterRole=&search=
// @access  Private/Admin
export const getTickets = asyncHandler(async (req, res) => {
  const { status, category, requesterRole, search } = req.query;
  const { page, limit, skip } = getPagination(req.query);
  const maskedSet = await resolveMaskedFieldsForRequest(req);

  const baseFilter = {};
  if (status && status !== 'all') baseFilter.status = status;
  if (category && category !== 'all') baseFilter.category = category;
  if (requesterRole && requesterRole !== 'all') baseFilter.requesterRole = requesterRole;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    baseFilter.$or = [
      { subject: rx },
      { userName: rx },
      { ticketNumber: rx },
      ...(maskedSet.has('customer_email') ? [] : [{ userEmail: rx }]),
    ];
  }

  const { filter } = await buildScopedMongoFilter(req, 'support', baseFilter);

  const [tickets, total] = await Promise.all([
    Ticket.find(filter)
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('userId', 'name email role phone')
      .populate('assignedAdmin', 'name email')
      .lean(),
    Ticket.countDocuments(filter),
  ]);

  const normalizeTicket = (t) => {
    const mapped = normalizeStatus(t);
    if (!mapped.userName && mapped.userId?.name) mapped.userName = mapped.userId.name;
    if (!mapped.userEmail && mapped.userId?.email) mapped.userEmail = mapped.userId.email;
    if (!mapped.requesterRole && (mapped.userId?.role || mapped.role)) mapped.requesterRole = mapped.userId?.role || mapped.role;
    if (!mapped.category) mapped.category = 'General';
    if (!mapped.subject) mapped.subject = mapped.description?.slice(0, 50) || 'Support Request';
    return mapped;
  };

  return paginated(res, await maskPayloadForRequest(req, 'support', tickets.map(normalizeTicket)), { page, limit, total });
});

// @desc    Ticket detail — requester, related entities, full conversation
//          including internal notes (admin-only view).
// @route   GET /api/admin/tickets/:id
// @access  Private/Admin
export const getTicketDetailAdmin = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid ticket id');
  await assertRecordAccess(req, 'support', req.params.id);
  const ticket = await Ticket.findById(req.params.id)
    .populate('userId', 'name email role phone')
    .populate('assignedAdmin', 'name email')
    .populate('relatedOrder', 'orderNo status pricing')
    .populate('relatedProduct', 'name images')
    .populate('relatedDelivery', 'status');
  if (!ticket) throw httpError(404, 'Ticket not found');

  const ticketObj = normalizeStatus(ticket.toObject());
  if (!ticketObj.userName && ticketObj.userId?.name) ticketObj.userName = ticketObj.userId.name;
  if (!ticketObj.userEmail && ticketObj.userId?.email) ticketObj.userEmail = ticketObj.userId.email;
  if (!ticketObj.requesterRole && (ticketObj.userId?.role || ticketObj.role)) ticketObj.requesterRole = ticketObj.userId?.role || ticketObj.role;
  if (!ticketObj.category) ticketObj.category = 'General';
  if (!ticketObj.subject) ticketObj.subject = ticketObj.description?.slice(0, 50) || 'Support Request';

  const [messages, relatedChats] = await Promise.all([
    TicketMessage.find({ ticketId: ticket._id }).sort({ createdAt: 1 }).lean(),
    // Live chats linked to this ticket (create-ticket-from-chat / link-ticket).
    chatsForTicket(ticket._id),
  ]);
  return ok(res, { ticket: await maskPayloadForRequest(req, 'support', ticketObj), messages, relatedChats });
});

// @desc    Admin reply — visible to the requester, notifies them.
// @route   POST /api/admin/tickets/:id/messages
// @access  Private/Admin
export const replyToTicket = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid ticket id');
  await assertRecordAccess(req, 'support', req.params.id);
  const { message } = req.body;
  if (!message || !message.trim()) throw httpError(400, 'Message is required');

  const ticket = await Ticket.findById(req.params.id);
  if (!ticket) throw httpError(404, 'Ticket not found');

  const attachments = await uploadAdminAttachments(req.files, req);
  const entry = await TicketMessage.create({
    ticketId: ticket._id,
    senderId: req.user._id,
    senderRole: 'admin',
    senderName: req.user.name || 'Support Team',
    message: message.trim(),
    attachments,
    isInternal: false,
  });

  // A reply is also how a WAITING_FOR_USER conversation resumes from the
  // admin side — but only that one specific transition; anything else goes
  // through the explicit status-change endpoint below.
  if (ticket.status === TICKET_STATUS.WAITING_FOR_USER) {
    ticket.status = TICKET_STATUS.IN_PROGRESS;
    await ticket.save();
  }

  notifyRequester(ticket, {
    event: NOTIFICATION_EVENT.TICKET_REPLY,
    title: 'New reply on your ticket',
    message: `Support ticket ${ticket.ticketNumber || ticket._id} has a new reply.`,
    metadata: { ticketId: ticket._id },
    route: `/support/tickets/${ticket._id}`,
  });

  return created(res, entry, 'Reply sent');
});

// @desc    Internal note — admin-only, never returned by any requester API.
// @route   POST /api/admin/tickets/:id/notes
// @access  Private/Admin
export const addInternalNote = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid ticket id');
  await assertRecordAccess(req, 'support', req.params.id);
  const { message } = req.body;
  if (!message || !message.trim()) throw httpError(400, 'Note is required');

  const ticket = await Ticket.findById(req.params.id).select('_id');
  if (!ticket) throw httpError(404, 'Ticket not found');

  const attachments = await uploadAdminAttachments(req.files, req);
  const entry = await TicketMessage.create({
    ticketId: ticket._id,
    senderId: req.user._id,
    senderRole: 'admin',
    senderName: req.user.name || 'Support Team',
    message: message.trim(),
    attachments,
    isInternal: true,
  });

  return created(res, entry, 'Internal note added');
});

// @desc    Assign/reassign a ticket to an admin. Simple single-owner field — no team/department system.
// @route   PATCH /api/admin/tickets/:id/assign
// @access  Private/Admin
export const assignTicket = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid ticket id');
  await assertRecordAccess(req, 'support', req.params.id);
  const { adminId } = req.body;
  if (adminId && !mongoose.isValidObjectId(adminId)) throw httpError(400, 'Invalid admin id');

  const ticket = await Ticket.findById(req.params.id);
  if (!ticket) throw httpError(404, 'Ticket not found');

  ticket.assignedAdmin = adminId || req.user._id; // default: assign to self
  await ticket.save();

  notifyRequester(ticket, {
    event: NOTIFICATION_EVENT.TICKET_ASSIGNED,
    title: 'Your ticket is being handled',
    message: `Support ticket ${ticket.ticketNumber || ticket._id} has been assigned to a support agent.`,
    metadata: { ticketId: ticket._id },
    route: `/support/tickets/${ticket._id}`,
  });

  const populated = await ticket.populate('assignedAdmin', 'name email');
  return ok(res, populated, 'Ticket assigned');
});

// @desc    Generic admin status change, restricted to the allowed transition table.
// @route   PATCH /api/admin/tickets/:id/status
// @access  Private/Admin
export const changeTicketStatus = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid ticket id');
  await assertRecordAccess(req, 'support', req.params.id);
  const { status } = req.body;

  const ticket = await Ticket.findById(req.params.id);
  if (!ticket) throw httpError(404, 'Ticket not found');

  const from = LEGACY_TICKET_STATUS_MAP[ticket.status] || ticket.status;
  assertAdminTransition(from, status);

  ticket.status = status;
  if (status === TICKET_STATUS.RESOLVED) ticket.resolvedAt = new Date();
  if (status === TICKET_STATUS.CLOSED) ticket.closedAt = new Date();
  await ticket.save();

  const eventByStatus = {
    [TICKET_STATUS.RESOLVED]: NOTIFICATION_EVENT.TICKET_RESOLVED,
    [TICKET_STATUS.CLOSED]: NOTIFICATION_EVENT.TICKET_CLOSED,
  };
  notifyRequester(ticket, {
    event: eventByStatus[status] || NOTIFICATION_EVENT.TICKET_STATUS_CHANGED,
    title: status === TICKET_STATUS.RESOLVED ? 'Ticket resolved' : status === TICKET_STATUS.CLOSED ? 'Ticket closed' : 'Ticket status updated',
    message: `Support ticket ${ticket.ticketNumber || ticket._id} is now ${status.replace(/_/g, ' ').toLowerCase()}.`,
    metadata: { ticketId: ticket._id },
    route: `/support/tickets/${ticket._id}`,
  });

  return ok(res, ticket, 'Status updated');
});

// @desc    Resolve a ticket with an admin reply — kept for backward
//          compatibility with the original endpoint/frontend; now also
//          writes the reply into TicketMessage (the real conversation) and
//          notifies the requester, rather than only setting the legacy
//          `reply` string field.
// @route   PATCH /api/admin/tickets/:id/resolve
// @access  Private/Admin
export const resolveTicket = asyncHandler(async (req, res) => {
  const { reply } = req.body;
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid ticket id');
  await assertRecordAccess(req, 'support', req.params.id);

  const ticket = await Ticket.findById(req.params.id);
  if (!ticket) throw httpError(404, 'Ticket not found');

  ticket.status = TICKET_STATUS.RESOLVED;
  if (reply !== undefined) ticket.reply = reply;
  ticket.resolvedAt = new Date();
  await ticket.save();

  if (reply && reply.trim()) {
    await TicketMessage.create({
      ticketId: ticket._id,
      senderId: req.user._id,
      senderRole: 'admin',
      senderName: req.user.name || 'Support Team',
      message: reply.trim(),
      isInternal: false,
    });
  }

  notifyRequester(ticket, {
    event: NOTIFICATION_EVENT.TICKET_RESOLVED,
    title: 'Ticket resolved',
    message: `Support ticket ${ticket.ticketNumber || ticket._id} has been resolved.`,
    metadata: { ticketId: ticket._id },
    route: `/support/tickets/${ticket._id}`,
  });

  return ok(res, ticket, 'Ticket resolved');
});

// Delivery history (Completed Deliveries) lives in adminDeliveryOps.controller.js.

/* ============================================================================
 * VENDOR ECOSYSTEM DASHBOARD — General Vendors › Dashboard
 * ========================================================================== */

// @desc    Health of the general-vendor ecosystem: roster, catalogue, trade
// @route   GET /api/admin/vendor-dashboard?days=30
// @access  Private/Admin
export const vendorDashboard = asyncHandler(async (req, res) => {
  const requestedDays = parseInt(req.query.days, 10);
  const days = Number.isFinite(requestedDays) && requestedDays > 0
    ? Math.min(requestedDays, 365)
    : 30;
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const [byStatus, catalogue, storefronts, tradeRows, topRows, recent] = await Promise.all([
    Seller.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),

    // Listings belonging to a seller.
    Product.aggregate([
      { $match: { sellerId: { $ne: null }, isDeleted: false } },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          live: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'approved'] }, '$isActive'] }, 1, 0] } },
          pending: { $sum: { $cond: [{ $eq: ['$status', 'pending'] }, 1, 0] } },
          outOfStock: { $sum: { $cond: [{ $lte: ['$stock', 0] }, 1, 0] } },
        },
      },
    ]),

    // An approved vendor who never finished their storefront cannot be found
    // by a shopper, which is a different problem from not being approved.
    Seller.countDocuments({
      status: VENDOR_STATUS.APPROVED,
      'storeDetails.name': { $exists: true, $nin: [null, ''] },
    }),

    /**
     * Trade in the window, attributed per seller through the order line.
     * Revenue counts on delivery only — a placed order is a promise.
     */
    Order.aggregate([
      { $match: { createdAt: { $gte: since }, isReview: { $ne: true } } },
      { $unwind: '$items' },
      { $match: { 'items.sellerId': { $ne: null } } },
      {
        $group: {
          _id: null,
          sales: {
            $sum: {
              $cond: [{ $eq: ['$status', 'delivered'] },
                { $divide: [itemGrossExpression(), 100] }, 0],
            },
          },
          // Orders, not lines — two of a seller's items in one basket is one
          // order, and summing the unwound lines would double-count it.
          deliveredOrders: { $addToSet: { $cond: [{ $eq: ['$status', 'delivered'] }, '$_id', '$$REMOVE'] } },
          allOrders: { $addToSet: '$_id' },
          sellers: { $addToSet: '$items.sellerId' },
        },
      },
      {
        $project: {
          sales: 1,
          deliveredOrders: { $size: '$deliveredOrders' },
          totalOrders: { $size: '$allOrders' },
          sellingVendors: { $size: '$sellers' },
        },
      },
    ]),

    Order.aggregate([
      { $match: { createdAt: { $gte: since }, status: 'delivered', isReview: { $ne: true } } },
      { $unwind: '$items' },
      { $match: { 'items.sellerId': { $ne: null } } },
      {
        $group: {
          _id: '$items.sellerId',
          sales: { $sum: { $divide: [itemGrossExpression(), 100] } },
          orders: { $addToSet: '$_id' },
          units: { $sum: { $ifNull: ['$items.qty', 0] } },
        },
      },
      { $project: { sales: 1, units: 1, orders: { $size: '$orders' } } },
      { $sort: { sales: -1 } },
      { $limit: 8 },
    ]),

    // The queue an admin would actually act on next.
    Seller.find({ status: VENDOR_STATUS.PENDING })
      .populate('userId', 'name phone')
      .select('businessName storeDetails.name storeDetails.city updatedAt userId')
      .sort({ updatedAt: -1 })
      .limit(6)
      .lean(),
  ]);

  const counts = byStatus.reduce((acc, r) => ({ ...acc, [r._id]: r.count }), {});
  const cat = catalogue[0] || { total: 0, live: 0, pending: 0, outOfStock: 0 };
  const trade = tradeRows[0] || { sales: 0, deliveredOrders: 0, totalOrders: 0, sellingVendors: 0 };

  const topSellerIds = topRows.map((r) => r._id);
  const topSellers = await Seller.find({ _id: { $in: topSellerIds } })
    .select('businessName storeDetails.name storeDetails.city rating')
    .lean();
  const sellerById = new Map(topSellers.map((s) => [String(s._id), s]));

  const approved = counts[VENDOR_STATUS.APPROVED] || 0;

  return ok(res, {
    window: { days, since },
    roster: {
      total: Object.values(counts).reduce((a, b) => a + b, 0),
      approved,
      pending: counts[VENDOR_STATUS.PENDING] || 0,
      underReview: counts[VENDOR_STATUS.UNDER_REVIEW] || 0,
      rejected: counts[VENDOR_STATUS.REJECTED] || 0,
      suspended: counts[VENDOR_STATUS.SUSPENDED] || 0,
      // Half-finished sign-ups, reported apart so they never inflate the
      // roster an admin reads as "vendors we have".
      incomplete: counts[VENDOR_STATUS.INCOMPLETE] || 0,
      storefrontsLive: storefronts,
      // Approved but with no storefront set up — invisible to shoppers.
      storefrontsMissing: Math.max(approved - storefronts, 0),
    },
    catalogue: cat,
    trade: {
      sales: Math.round(trade.sales),
      deliveredOrders: trade.deliveredOrders,
      totalOrders: trade.totalOrders,
      sellingVendors: trade.sellingVendors,
      // Share of approved vendors that actually traded in the window. Null
      // rather than 0% when nobody is approved yet, which is not a result.
      activeRate: approved > 0
        ? Math.round((trade.sellingVendors / approved) * 1000) / 10
        : null,
    },
    topVendors: topRows.map((r) => {
      const s = sellerById.get(String(r._id));
      return {
        sellerId: r._id,
        name: s?.storeDetails?.name || s?.businessName || 'Vendor',
        city: s?.storeDetails?.city || null,
        rating: s?.rating > 0 ? s.rating : null,
        sales: Math.round(r.sales),
        orders: r.orders,
        units: r.units,
      };
    }),
    pendingQueue: recent.map((s) => ({
      sellerId: s._id,
      name: s.storeDetails?.name || s.businessName || 'Vendor',
      owner: s.userId?.name || s.userId?.phone || '—',
      city: s.storeDetails?.city || null,
      submittedAt: s.submittedAt || s.createdAt, // not updatedAt: that moves on every edit
    })),
  }, 'Vendor dashboard');
});














/* ============================================================================
 * DELIVERY HUB ZONES — Delivery Fleet › Delivery Hub Zones
 *
 * A "zone" here is a serviceable pincode, not a separate record an admin
 * creates by hand. That is what the platform already dispatches on: when the
 * geo search finds nobody, deliveryPartner.controller.js falls back to
 * matching `DeliveryPartner.zones` against the store's or the destination's
 * pincode. Inventing a parallel DeliveryZone collection would mean an admin
 * could carefully configure a zone that dispatch never consults.
 *
 * So this screen reports real coverage — which pincodes riders have declared
 * they serve, how many of them are online there right now, and which stores
 * sit inside — rather than offering a form that writes to nothing. That is
 * also why the screen has no "add zone" action: a zone comes into existence
 * when a rider says they will serve it.
 * ========================================================================== */

// @desc    Serviceable pincodes with rider coverage and the stores inside them
// @route   GET /api/admin/delivery-zones?state=&city=&search=&status=
// @access  Private/Admin
export const listDeliveryZones = asyncHandler(async (req, res) => {
  const { state, city, search, status } = req.query;

  /**
   * Riders are the smallest collection in play and each one carries a short
   * list of pincodes, so the grouping is done here rather than in a pipeline.
   * A zone's identity comes from several fields on the same document
   * (`zones`, `baseLocation`, `deliveryRadiusKm`) and an aggregation would
   * have to unwind and re-join them to say what a few lines of plain code say
   * directly.
   */
  const [partners, stores, radiusSetting] = await Promise.all([
    DeliveryPartner.find({ status: VENDOR_STATUS.APPROVED })
      .select('zones baseLocation deliveryRadiusKm isAvailable')
      .lean(),
    // Only approved stores dispatch orders; a rejected or suspended shop is not coverage demand.
    Seller.find({ status: VENDOR_STATUS.APPROVED, 'storeDetails.pincode': { $exists: true, $nin: [null, ''] } })
      .select('storeDetails.name storeDetails.pincode storeDetails.city storeDetails.state')
      .lean(),
    getRadiusSetting(),
  ]);

  /**
   * Where a pincode actually is.
   *
   * A rider's `zones` entry is a bare pincode with no city or state attached,
   * so the place name has to come from somewhere that knows both. A store's
   * address is the better authority — it was entered as a whole address — and
   * a rider's own base location is the fallback for a pincode no store sits
   * in yet.
   */
  const placeByPincode = new Map();
  const rememberPlace = (pincode, rawCity, rawState) => {
    // Saved addresses sometimes carry stray spaces ("Indore "), which made one place show twice in the filters.
    const cityName = typeof rawCity === 'string' ? rawCity.trim() : rawCity;
    const stateName = typeof rawState === 'string' ? rawState.trim() : rawState;
    if (!pincode || (!cityName && !stateName)) return;
    if (placeByPincode.has(pincode)) return;
    placeByPincode.set(pincode, { city: cityName || null, state: stateName || null });
  };

  for (const s of stores) {
    rememberPlace(s.storeDetails?.pincode, s.storeDetails?.city, s.storeDetails?.state);
  }
  for (const p of partners) {
    rememberPlace(p.baseLocation?.pincode, p.baseLocation?.city, p.baseLocation?.state);
  }

  const storesByPincode = new Map();
  for (const s of stores) {
    const pin = s.storeDetails?.pincode;
    if (!pin) continue;
    if (!storesByPincode.has(pin)) storesByPincode.set(pin, []);
    storesByPincode.get(pin).push(s.storeDetails?.name || 'Unnamed store');
  }

  // The ceiling a rider who has set no radius of their own is dispatched
  // under — the same figure riderCapacity falls back to, not a new default.
  const defaultRadiusKm = radiusSetting?.deliveryPartnerMaxRadiusKm ?? null;

  const zones = new Map();
  for (const partner of partners) {
    for (const pincode of partner.zones || []) {
      if (!pincode) continue;
      if (!zones.has(pincode)) {
        zones.set(pincode, { pincode, riders: 0, availableRiders: 0, radii: [] });
      }
      const zone = zones.get(pincode);
      zone.riders += 1;
      if (partner.isAvailable) zone.availableRiders += 1;
      if (Number.isFinite(partner.deliveryRadiusKm)) zone.radii.push(partner.deliveryRadiusKm);
    }
  }
  // A store pincode no rider has declared is a coverage gap; it is the "Inactive" zone.
  for (const pincode of storesByPincode.keys()) {
    if (!zones.has(pincode)) zones.set(pincode, { pincode, riders: 0, availableRiders: 0, radii: [] });
  }

  let rows = [...zones.values()].map((zone) => {
    const place = placeByPincode.get(zone.pincode) || {};
    const storeNames = storesByPincode.get(zone.pincode) || [];
    return {
      zoneCode: zone.pincode,
      /**
       * Null when no store or rider base locates this pincode. It used to
       * fall back to "Pincode 452001", which only restated the zone code
       * sitting in the column beside it — the screen shows a dash instead,
       * which at least says the area name is genuinely unknown.
       */
      zoneName: place.city || null,
      city: place.city || null,
      state: place.state || null,
      storeCount: storeNames.length,
      // The first couple by name; the count above carries the rest.
      stores: storeNames.slice(0, 3),
      riders: zone.riders,
      activeRiders: zone.availableRiders,
      /**
       * The widest distance any rider here will travel. Reported as the
       * zone's reach because a parcel only needs one rider willing to carry
       * it that far — an average would understate what the zone can actually
       * cover. Null when nobody in the zone has set one, in which case they
       * all run on the platform ceiling reported separately.
       */
      radiusKm: zone.radii.length ? Math.max(...zone.radii) : null,
      // A zone with riders but none online cannot take an order right now,
      // and that is a different situation from having no riders at all.
      status: zone.availableRiders > 0 ? 'Active' : (zone.riders > 0 ? 'Offline' : 'Inactive'),
    };
  });

  if (state) rows = rows.filter((r) => (r.state || '').toLowerCase() === String(state).trim().toLowerCase());
  if (city) rows = rows.filter((r) => (r.city || '').toLowerCase() === String(city).trim().toLowerCase());
  if (status && status !== 'All') rows = rows.filter((r) => r.status === status);
  if (search) {
    const rx = new RegExp(escapeRegexForUserFilter(search), 'i');
    rows = rows.filter((r) => rx.test(r.zoneCode) || rx.test(r.zoneName || '') || rx.test(r.city || '') || rx.test(r.state || ''));
  }

  // Busiest coverage first, then by pincode so the order is stable between
  // loads rather than following Map insertion order.
  rows.sort((a, b) => b.activeRiders - a.activeRiders
    || b.riders - a.riders
    || a.zoneCode.localeCompare(b.zoneCode));

  /**
   * Filter options come from every zone that exists, not from the rows left
   * after filtering — otherwise choosing a state would empty the city list
   * that produced it and there would be no way back.
   */
  const allPlaces = [...zones.keys()].map((p) => placeByPincode.get(p)).filter(Boolean);
  const states = [...new Set(allPlaces.map((p) => p.state).filter(Boolean))].sort();
  const cities = [...new Set(
    allPlaces
      .filter((p) => !state || p.state === state)
      .map((p) => p.city)
      .filter(Boolean)
  )].sort();

  return ok(res, {
    zones: rows,
    filters: { states, cities },
    defaultRadiusKm,
    totals: {
      zones: rows.length,
      activeZones: rows.filter((r) => r.status === 'Active').length,
    },
  }, 'Delivery hub zones');
});

/* ============================================================================
 * DELIVERY PERFORMANCE — Delivery Fleet › Performance
 *
 * Every figure below is derived from records the platform already keeps —
 * Delivery outcomes and the Order.offerAttempts audit trail — rather than
 * from a counter maintained alongside them. Nothing here is stored; a
 * scorecard that drifted from the deliveries it claims to describe would be
 * worse than no scorecard, because an admin would act on it.
 * ========================================================================== */

/**
 * Minutes between a rider starting a trip and completing it.
 *
 * Reported as null, never 0, when either timestamp is missing. Deliveries
 * predating `startTime` exist, and averaging them in as zero-minute trips
 * would drag the fleet's average time down toward a figure no rider ever
 * achieved.
 */
const DURATION_MINUTES_EXPR = {
  $cond: [
    { $and: [{ $ifNull: ['$startTime', false] }, { $ifNull: ['$endTime', false] }] },
    { $divide: [{ $subtract: ['$endTime', '$startTime'] }, 60000] },
    null,
  ],
};

const pct = (numerator, denominator) => (
  denominator > 0 ? Math.round((numerator / denominator) * 1000) / 10 : null
);

const round1 = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 10) / 10 : null);

// @desc    Fleet SLA scorecard + per-rider leaderboard
// @route   GET /api/admin/delivery-performance?days=30
// @access  Private/Admin
export const deliveryPerformanceStats = asyncHandler(async (req, res) => {
  /**
   * The window every figure on the screen describes.
   *
   * Sent back in the response because "acceptance rate 82%" means nothing
   * without it, and an admin comparing two screenshots needs to know whether
   * they are looking at the same period.
   */
  const requestedDays = parseInt(req.query.days, 10);
  // Junk and non-positive values fall back to the default rather than being
  // clamped up to 1 — "?days=-5" is a malformed request, and answering it with
  // a single day's data would look like a real (and alarmingly empty) week.
  const days = Number.isFinite(requestedDays) && requestedDays > 0
    ? Math.min(requestedDays, 365)
    : 30;
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  /**
   * Forward trips only.
   *
   * A Return's reverse pickup is a different job with a different promise to
   * a different person, and folding the two together would make the fleet's
   * average delivery time describe a journey nobody took.
   */
  const deliveryMatch = { direction: 'forward', createdAt: { $gte: since } };

  const [overallRows, perPartnerRows, offerRows] = await Promise.all([
    Delivery.aggregate([
      { $match: deliveryMatch },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          delivered: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, 1, 0] } },
          failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } },
          // 'rejected' is what a rider stepping back before pickup writes —
          // see deliveryPartner.controller.js's cancelDelivery, which reuses
          // the status rather than adding a cancellation value of its own.
          cancelled: { $sum: { $cond: [{ $eq: ['$status', 'rejected'] }, 1, 0] } },
          // Averaged over delivered trips with both timestamps; $avg ignores
          // the nulls this expression yields for the rest.
          avgMinutes: { $avg: { $cond: [{ $eq: ['$status', 'delivered'] }, DURATION_MINUTES_EXPR, null] } },
        },
      },
    ]),

    Delivery.aggregate([
      { $match: deliveryMatch },
      {
        $group: {
          _id: '$partnerId',
          total: { $sum: 1 },
          delivered: { $sum: { $cond: [{ $eq: ['$status', 'delivered'] }, 1, 0] } },
          cancelled: { $sum: { $cond: [{ $eq: ['$status', 'rejected'] }, 1, 0] } },
          avgMinutes: { $avg: { $cond: [{ $eq: ['$status', 'delivered'] }, DURATION_MINUTES_EXPR, null] } },
          earnings: { $sum: { $ifNull: ['$partnerEarnings', 0] } },
          tips: { $sum: { $ifNull: ['$partnerTip', 0] } },
        },
      },
    ]),

    /**
     * Acceptance, from the offer audit trail rather than from deliveries.
     *
     * A delivery record only exists once somebody accepted, so it can never
     * show what was turned down. `Order.offerAttempts` is the only place a
     * decline or an expiry is written at all.
     *
     * Offers still sitting at OFFERED are excluded from the denominator:
     * they are unresolved, not refused, and counting them would penalise a
     * rider for an offer that is still ringing on their phone.
     */
    Order.aggregate([
      { $match: { createdAt: { $gte: since }, 'offerAttempts.0': { $exists: true } } },
      { $unwind: '$offerAttempts' },
      { $match: { 'offerAttempts.status': { $ne: 'OFFERED' } } },
      {
        $group: {
          _id: '$offerAttempts.riderId',
          resolved: { $sum: 1 },
          accepted: { $sum: { $cond: [{ $eq: ['$offerAttempts.status', 'ACCEPTED'] }, 1, 0] } },
        },
      },
    ]),
  ]);

  const overall = overallRows[0] || { total: 0, delivered: 0, failed: 0, cancelled: 0, avgMinutes: null };
  const offersByRider = new Map(offerRows.map((r) => [String(r._id), r]));

  const fleetResolved = offerRows.reduce((sum, r) => sum + r.resolved, 0);
  const fleetAccepted = offerRows.reduce((sum, r) => sum + r.accepted, 0);

  /**
   * Names and vehicles for the riders who actually appear in the window —
   * not every registered partner. A leaderboard row for somebody with no
   * trips is not a zero, it is a rider who wasn't working.
   */
  const partnerIds = perPartnerRows.map((r) => r._id).filter(Boolean);
  const partners = await DeliveryPartner.find({ _id: { $in: partnerIds } })
    .populate('userId', 'name phone')
    .select('userId vehicleType rating')
    .lean();
  const partnerById = new Map(partners.map((p) => [String(p._id), p]));

  const leaderboard = perPartnerRows
    .map((row) => {
      const partner = partnerById.get(String(row._id));
      const offers = offersByRider.get(String(row._id));
      return {
        partnerId: row._id,
        name: partner?.userId?.name || partner?.userId?.phone || 'Rider',
        vehicleType: partner?.vehicleType || null,
        totalJobs: row.total,
        completedJobs: row.delivered,
        cancelledJobs: row.cancelled,
        avgMinutes: round1(row.avgMinutes),
        acceptanceRate: offers ? pct(offers.accepted, offers.resolved) : null,
        earnings: Math.round(row.earnings),
        tips: Math.round(row.tips),
        // Riders are never rated today — no customer-facing flow writes
        // DeliveryPartner.rating. Reported as null so the screen can say so
        // rather than showing everyone a default 0 that reads like a verdict.
        rating: partner?.rating > 0 ? partner.rating : null,
      };
    })
    // Most completed jobs first; a faster average breaks a tie, since between
    // two riders who finished the same number of trips the quicker one is the
    // better performer.
    .sort((a, b) => b.completedJobs - a.completedJobs
      || (a.avgMinutes ?? Infinity) - (b.avgMinutes ?? Infinity));

  return ok(res, {
    window: { days, since },
    summary: {
      totalDeliveries: overall.total,
      successfulJobs: overall.delivered,
      failedJobs: overall.failed,
      cancelledJobs: overall.cancelled,
      avgDeliveryMinutes: round1(overall.avgMinutes),
      successRate: pct(overall.delivered, overall.total),
      acceptanceRate: pct(fleetAccepted, fleetResolved),
      cancellationRate: pct(overall.cancelled, overall.total),
      // No rider-rating flow exists yet; null tells the screen to say that
      // instead of rendering a fabricated score.
      customerRating: null,
      activeRiders: leaderboard.length,
    },
    leaderboard,
  }, 'Delivery performance');
});

/* ============================================================================
 * RIDER PAYOUTS — Delivery Fleet › Earnings & Payouts
 *
 * `DeliveryPartner.earnings` is kept live already: `deliveryPartner.controller.js`
 * increments `earnings.total`/`earnings.pending` by `partnerEarnings` the moment
 * a delivery is marked delivered (see the `$inc` there). Nothing here computes
 * a number that isn't already the platform's real, running ledger for that
 * rider — this section only reads it and, on settle, moves `pending` into `paid`.
 * ========================================================================== */

// @desc    Approved riders with their live earnings ledger + this-week trip count
// @route   GET /api/admin/rider-payouts?search=
// @access  Private/Admin
export const listRiderPayouts = asyncHandler(async (req, res) => {
  const { search } = req.query;
  const { page, limit, skip } = getPagination(req.query);

  const baseFilter = { status: VENDOR_STATUS.APPROVED };
  if (search) {
    // A rider's name lives on their linked User doc, not on DeliveryPartner.
    const rx = new RegExp(escapeRegex(search), 'i');
    const matchingUserIds = await User.find({ name: rx }).distinct('_id');
    baseFilter.userId = { $in: matchingUserIds };
  }

  const { filter } = await buildScopedMongoFilter(req, 'finance', baseFilter);

  const [partners, total] = await Promise.all([
    DeliveryPartner.find(filter)
      .sort({ 'earnings.pending': -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('userId', 'name phone')
      .select('userId vehicleType bankDetails earnings totalDeliveries')
      .lean(),
    DeliveryPartner.countDocuments(filter),
  ]);

  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const tripsCounts = await Delivery.aggregate([
    { $match: { partnerId: { $in: partners.map((p) => p._id) }, status: 'delivered', endTime: { $gte: sevenDaysAgo } } },
    { $group: { _id: '$partnerId', count: { $sum: 1 } } },
  ]);
  const tripsMap = new Map(tripsCounts.map((t) => [String(t._id), t.count]));

  const rows = partners.map((p) => ({
    id: p._id,
    name: p.userId?.name || p.userId?.phone || 'Rider',
    vehicle: p.vehicleType || '—',
    hasPayoutMethod: Boolean(p.bankDetails?.upiId || p.bankDetails?.accountNo),
    pendingPayout: p.earnings?.pending || 0,
    paidTotal: p.earnings?.paid || 0,
    tripsThisWeek: tripsMap.get(String(p._id)) || 0,
  }));

  return paginated(res, rows, { page, limit, total });
});

// @desc    Settle a rider's pending earnings — moves pending into paid
// @route   PATCH /api/admin/rider-payouts/:id/settle
// @access  Private/Admin
export const settleRiderPayout = asyncHandler(async (req, res) => {
  requireFinanceOperation('payouts');
  throw httpError(409, 'Bulk payout without a verified reservation is unavailable. Use the rider payout request and reconciliation workflow.');
});

/* ============================================================================
 * PER-REQUEST RIDER PAYOUTS — a rider's own withdrawal requests, additive
 * alongside the bulk `settleRiderPayout` action above. Each request already
 * reserved its amount out of `earnings.pending` atomically at request time
 * (see deliveryPartner.controller.js::requestPayout) — approving here only
 * moves that already-reserved amount into `earnings.paid`; rejecting returns
 * it to `earnings.pending` so the rider can request again or it is swept by
 * a future bulk settle.
 * ========================================================================== */

// @desc    List rider payout requests, newest first
// @route   GET /api/admin/delivery-payouts?status=pending
// @access  Private/Admin
export const listDeliveryPayoutRequests = asyncHandler(async (req, res) => {
  const { status } = req.query;
  const { page, limit, skip } = getPagination(req.query);

  const baseFilter = {};
  const mappedStatus = typeof status === 'string' && DELIVERY_PAYOUT_STATUS[status.toUpperCase()];
  if (mappedStatus) baseFilter.status = mappedStatus;

  const { filter } = await buildScopedMongoFilter(req, 'finance', baseFilter);

  const [rows, total] = await Promise.all([
    DeliveryPayout.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate({ path: 'partnerId', select: 'userId vehicleType', populate: { path: 'userId', select: 'name phone' } })
      .lean(),
    DeliveryPayout.countDocuments(filter),
  ]);

  return paginated(res, await maskPayloadForRequest(req, 'payouts', rows), { page, limit, total });
});

// @desc    Mark a pending payout request as paid out (money moved out-of-band)
// @route   PATCH /api/admin/delivery-payouts/:id/complete
// @access  Private/Admin
export const completeDeliveryPayoutRequest = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'finance', req.params.id);
  const existing = await DeliveryPayout.findById(req.params.id).select('amount').lean();
  await assertDirectExecutionAllowed({ operation: 'rider_payout', amount: existing?.amount || 0, req });
  const payout = await resolveVerifiedRiderPayout({ payoutId: req.params.id, actorId: req.user._id, complete: true, input: req.body });
  return ok(res, payout, 'Verified payout reconciliation recorded');
});

// @desc    Reject a pending payout request — returns the reserved amount to earnings.pending
// @route   PATCH /api/admin/delivery-payouts/:id/reject
// @access  Private/Admin
export const rejectDeliveryPayoutRequest = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'finance', req.params.id);
  const payout = await resolveVerifiedRiderPayout({ payoutId: req.params.id, actorId: req.user._id, complete: false, input: req.body });
  return ok(res, payout, 'Payout reservation returned to verified payable balance');
});

// @desc    Get all vendor orders for Admin (Active Pipeline or Order History)
// @route   GET /api/admin/vendor-orders?mode=active|history&status=&search=&sellerId=&page=&limit=
// @access  Private/Admin
export const getVendorOrdersAdmin = asyncHandler(async (req, res) => {
  const { mode = 'active', status, search, sellerId } = req.query;
  const { page, limit, skip } = getPagination(req.query);
  const maskedSet = await resolveMaskedFieldsForRequest(req);

  const ACTIVE_STATUSES = ['pending', 'placed', 'confirmed', 'preparing', 'dispatched', 'accepted', 'processing', 'packing', 'ready_for_pickup', 'out_for_delivery', 'in_transit', 'dispatch'];
  const HISTORY_STATUSES = ['delivered', 'completed', 'cancelled', 'rejected', 'refunded'];

  const baseFilter = {};

  if (status && status !== 'all') {
    baseFilter.status = status;
  } else if (mode === 'active') {
    baseFilter.status = { $in: ACTIVE_STATUSES };
  } else if (mode === 'history') {
    baseFilter.status = { $in: HISTORY_STATUSES };
  }

  if (sellerId) baseFilter['items.sellerId'] = sellerId;

  const { deliveryMethod } = req.query;
  if (deliveryMethod && deliveryMethod !== 'all') {
    if (!DELIVERY_METHODS.includes(deliveryMethod)) throw httpError(400, 'Unknown delivery method');
    baseFilter.$and = [...(baseFilter.$and || []), deliveryMethod === DELIVERY_METHOD.EASY_SHIP
      ? { type: CHANNEL.ECOM, $or: [{ deliveryMethod }, { deliveryMethod: { $exists: false } }] }
      : { deliveryMethod }];
  }

  if (search && search.trim()) {
    const rx = new RegExp(escapeRegex(search.trim()), 'i');
    const searchConditions = [
      { orderNo: rx },
      { 'shippingAddress.name': rx },
      ...(maskedSet.has('customer_phone') ? [] : [{ 'shippingAddress.phone': rx }]),
      { 'shippingAddress.city': rx },
    ];
    baseFilter.$or = searchConditions;
  }

  const { filter } = await buildScopedMongoFilter(req, 'orders', baseFilter);

  const [orders, total] = await Promise.all([
    Order.find(filter)
      .populate('userId', 'name phone email')
      .populate('items.sellerId', 'businessName storeDetails.name storeDetails.city')
      .populate('paymentId', 'status method refund')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Order.countDocuments(filter),
  ]);

  const rows = await maskPayloadForRequest(req, 'orders', orders.map((o) => {
    const storeNamesSet = new Set();
    (o.items || []).forEach((item) => {
      if (item.sellerId) {
        const storeName = item.sellerId.storeDetails?.name || item.sellerId.businessName;
        if (storeName) storeNamesSet.add(storeName);
      }
    });

    const storeNames = Array.from(storeNamesSet).join(', ') || 'Bulkimart Partner Store';

    return {
      _id: o._id,
      orderNo: o.orderNo,
      channel: o.type,
      salesChannel: o.salesChannel || 'retail',
      status: o.status,
      storeNames,
      customerName: o.shippingAddress?.name || o.userId?.name || 'Customer',
      customerPhone: o.shippingAddress?.phone || o.userId?.phone || '—',
      city: o.shippingAddress?.city || '—',
      itemCount: (o.items || []).reduce((sum, i) => sum + (i.qty || 1), 0),
      totalAmount: o.pricing?.totalAmount ?? o.pricing?.subtotal ?? 0,
      paymentMethod: o.paymentMethod || 'Online',
      paymentStatus: o.paymentId?.status || (o.paymentMethod === 'cod' ? 'pay_on_delivery' : 'pending'),
      paymentRefund: o.paymentId?.refund,
      deliveryMode: o.delivery?.mode || o.deliveryType || 'Standard',
      deliveryMethod: orderDeliveryMethod(o) || null,
      shipment: shipmentView(o),
      vendorDecision: o.vendorDecision || { status: 'pending' },
      fulfillment: o.fulfillment,
      shiprocket: o.shiprocket,
      deliveryPartnerId: o.deliveryPartnerId,
      deliveryId: o.deliveryId,
      assignmentHistory: o.assignmentHistory || [],
      needsManualAssignment: Boolean(o.needsManualAssignment),
      refundPending: o.refundPending,
      createdAt: o.createdAt,
      updatedAt: o.updatedAt,
      items: o.items || [],
      shippingAddress: o.shippingAddress,
      timeline: o.timeline || [],
    };
  }));

  return paginated(res, rows, { page, limit, total });
});

// @desc    Get Vendor Sales analytics & ledger
// @route   GET /api/admin/vendor-sales?search=
// @access  Private/Admin
export const getVendorSalesAdmin = asyncHandler(async (req, res) => {
  // Canonical vendor sales (audit M1/F2/F3): paid (or COD) non-cancelled orders, exchange replacements excluded, paginated
  // in the database. Commission, commission GST, TCS/TDS and seller net come only from each order's frozen finance
  // snapshot (never a default rate); the seller's actual earning comes from the posted ledger when it exists.
  const { page, limit, skip } = getPagination(req.query, 15, 100);
  const status = typeof req.query.status === 'string' && req.query.status && req.query.status !== 'all' ? req.query.status : null;
  const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
  const sellersScope = await getRecordScopeContext(req, 'sellers');
  const allowedSellerSet = sellersScope.scope !== 'all' ? new Set((sellersScope.allowedIds || []).map(String)) : null;
  if (sellersScope.scope === 'none' || (allowedSellerSet && allowedSellerSet.size === 0)) {
    return ok(res, [], 'Vendor sales', {
      summary: { totalGrossSales: 0, grossSalesVolume: 0, totalCommission: 0, totalTcs: 0, totalTds: 0, expectedSellerNet: 0, totalOrders: 0, deliveredOrders: 0, ordersWithoutCommissionRule: 0 },
      page, limit, total: 0, pages: 1,
    });
  }
  const match = { exchange: { $exists: false }, isReview: { $ne: true }, 'items.sellerId': allowedSellerSet ? { $in: sellersScope.allowedIds } : { $exists: true }, status: status || { $ne: ORDER_STATUS.CANCELLED } };
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    const sellerIds = (await Seller.find({ $or: [{ businessName: rx }, { 'storeDetails.name': rx }] }).select('_id').limit(500).lean()).map((s) => s._id);
    match.$or = [{ orderNo: rx }, { 'items.sellerId': { $in: sellerIds } }];
  }
  const base = [{ $match: match }, ...sellerHistoryPaymentStages()];
  const [orders, [counts], [snapshotTotals], [grossTotals]] = await Promise.all([
    Order.aggregate([...base, { $sort: { createdAt: -1, _id: -1 } }, { $skip: skip }, { $limit: limit },
      { $project: { orderNo: 1, status: 1, paymentMethod: 1, createdAt: 1, financialPosting: 1, 'items.sellerId': 1, 'items.price': 1, 'items.qty': 1, 'items.productTax': 1, 'financialSnapshot.state': 1, 'financialSnapshot.lines': 1 } }]),
    Order.aggregate([...base, { $group: { _id: null, orders: { $sum: 1 }, delivered: { $sum: { $cond: [{ $eq: ['$status', ORDER_STATUS.DELIVERED] }, 1, 0] } }, unconfigured: { $sum: { $cond: [{ $eq: ['$financialSnapshot.state', 'configured'] }, 0, 1] } } } }]),
    Order.aggregate([...base, { $match: { 'financialSnapshot.state': 'configured' } }, { $unwind: '$financialSnapshot.lines' },
      ...(allowedSellerSet ? [{ $match: { 'financialSnapshot.lines.sellerId': { $in: [...sellersScope.allowedIds, ...allowedSellerSet] } } }] : []),
      { $group: { _id: null, commission: { $sum: { $add: [{ $ifNull: ['$financialSnapshot.lines.commissionPaise', 0] }, { $ifNull: ['$financialSnapshot.lines.taxPaise', 0] }] } },
        tcs: { $sum: { $ifNull: ['$financialSnapshot.lines.tcsPaise', 0] } }, tds: { $sum: { $ifNull: ['$financialSnapshot.lines.tdsPaise', 0] } }, net: { $sum: { $ifNull: ['$financialSnapshot.lines.netPaise', 0] } } } }]),
    Order.aggregate([...base, { $unwind: '$items' },
      ...(allowedSellerSet ? [{ $match: { 'items.sellerId': { $in: sellersScope.allowedIds } } }] : []),
      { $group: { _id: null, gross: { $sum: itemGrossExpression('$items') } } }]),
  ]);

  const orderIds = orders.map((o) => o._id);
  const [refundRows, ledgerRows] = await Promise.all([
    Return.aggregate([{ $match: { orderId: { $in: orderIds }, status: 'REFUNDED' } }, { $group: { _id: { orderId: '$orderId', sellerId: '$sellerId' }, amount: { $sum: '$refundAmount' } } }]),
    SellerLedgerEntry.aggregate([{ $match: { orderId: { $in: orderIds }, account: 'seller_payable', type: { $in: ['order_earning', 'reversal'] } } },
      { $group: { _id: { orderId: '$orderId', sellerId: '$sellerId' }, paise: { $sum: { $multiply: [{ $round: [{ $multiply: ['$amount', 100] }, 0] }, { $cond: [{ $eq: ['$direction', 'credit'] }, 1, -1] }] } } } }]),
  ]);
  const key = (orderId, sellerId) => `${orderId}:${sellerId}`;
  const refunds = new Map(refundRows.map((r) => [key(r._id.orderId, r._id.sellerId), Math.round((r.amount || 0) * 100)]));
  const ledger = new Map(ledgerRows.map((r) => [key(r._id.orderId, r._id.sellerId), r.paise]));
  const sellerIds = [...new Set(orders.flatMap((o) => o.items.map((i) => String(i.sellerId || ''))).filter(Boolean))];
  const sellers = new Map((await Seller.find({ _id: { $in: sellerIds } }).select('businessName storeDetails.name storeDetails.city phone userId').populate('userId', 'name phone').lean()).map((s) => [String(s._id), s]));
  const rupees = (paise) => (paise == null ? null : Math.round(paise) / 100);

  const rows = [];
  for (const o of orders) {
    const bySeller = new Map();
    for (const item of o.items) if (item.sellerId && (!allowedSellerSet || allowedSellerSet.has(String(item.sellerId)))) bySeller.set(String(item.sellerId), [...(bySeller.get(String(item.sellerId)) || []), item]);
    for (const [sellerId, items] of bySeller) {
      const s = sellers.get(sellerId);
      const grossPaise = items.reduce((sum, item) => sum + itemGrossPaise(item), 0);
      const lines = (o.financialSnapshot?.lines || []).filter((l) => String(l.sellerId) === sellerId);
      const configured = o.financialSnapshot?.state === 'configured' && lines.length > 0;
      const sumOf = (field) => lines.reduce((sum, l) => sum + (l[field] || 0), 0);
      const commissionPaise = configured ? sumOf('commissionPaise') + sumOf('taxPaise') : null;
      const eligiblePaise = configured ? sumOf('eligiblePaise') : null;
      const ledgerPaise = ledger.get(key(o._id, sellerId));
      const earningBasis = ledgerPaise != null ? 'ledger' : configured ? 'snapshot' : 'not_configured';
      rows.push({
        _id: `${o._id}_${sellerId}`, id: `${o._id}_${sellerId}`, sellerId, orderId: o.orderNo || String(o._id), orderDbId: String(o._id),
        businessName: s?.businessName || 'Seller', storeName: s?.storeDetails?.name || s?.businessName || 'Store', city: s?.storeDetails?.city || '—',
        sellerName: s?.userId?.name || s?.businessName || 'Seller', sellerPhone: s?.userId?.phone || s?.phone || '—',
        paymentMethod: String(o.paymentMethod || '').toUpperCase(), status: o.status, createdAt: o.createdAt,
        // Gross merchandise value of this seller's lines (GST-inclusive, before platform-funded coupons).
        subTotal: rupees(grossPaise), totalAmount: rupees(grossPaise), grossSales: rupees(grossPaise),
        // Commission + GST on commission, from the order's frozen snapshot; null when no rule was configured at checkout.
        adminCommissionAmount: rupees(commissionPaise),
        adminCommissionPercent: configured && eligiblePaise > 0 ? Math.round((sumOf('commissionPaise') / eligiblePaise) * 1000) / 10 : null,
        tcsAmount: rupees(configured ? sumOf('tcsPaise') : null), tdsAmount: rupees(configured ? sumOf('tdsPaise') : null),
        refundedAmount: rupees(refunds.get(key(o._id, sellerId)) || 0),
        // Seller earning: the posted ledger (net of return reversals) when posted, else the frozen snapshot's expected net.
        vendorEarnings: rupees(ledgerPaise != null ? ledgerPaise : configured ? sumOf('netPaise') : null),
        netEarnings: rupees(ledgerPaise != null ? ledgerPaise : configured ? sumOf('netPaise') : null),
        earningBasis, commissionStatus: configured ? 'configured' : 'not_configured', financialPosting: o.financialPosting || null,
      });
    }
  }
  const total = counts?.orders || 0;
  return ok(res, await maskPayloadForRequest(req, 'sellers', rows), 'Vendor sales', {
    summary: {
      totalGrossSales: rupees(grossTotals?.gross || 0), grossSalesVolume: rupees(grossTotals?.gross || 0),
      totalCommission: rupees(snapshotTotals?.commission || 0), totalTcs: rupees(snapshotTotals?.tcs || 0), totalTds: rupees(snapshotTotals?.tds || 0),
      expectedSellerNet: rupees(snapshotTotals?.net || 0),
      totalOrders: total, deliveredOrders: counts?.delivered || 0, ordersWithoutCommissionRule: counts?.unconfigured || 0,
      definitions: {
        grossSales: 'GST-inclusive item value before platform-funded coupons, non-cancelled paid or COD orders, exchange replacements excluded',
        commission: 'Commission plus GST on commission, from each order’s frozen finance snapshot',
        sellerEarning: 'Posted seller ledger net of return reversals (basis "ledger"), otherwise the snapshot’s expected net (basis "snapshot")',
      },
    },
    page, limit, total, pages: Math.ceil(total / limit) || 1,
  });
});

// @desc    Get Vendor Earnings & Commission breakdown
// @route   GET /api/admin/vendor-earnings?search=
// @access  Private/Admin
export const getVendorEarningsAdmin = asyncHandler(async (req, res) => {
  // Per-seller earnings from the posted ledger only (audit F5/P1): one batched aggregation for the page instead of a
  // balance query per seller, database pagination, and the fields the Vendor Earnings tab renders.
  const { page, limit, skip } = getPagination(req.query, 15, 100);
  const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
  const baseFilter = { status: 'approved' };
  if (search) { const rx = new RegExp(escapeRegex(search), 'i'); baseFilter.$or = [{ businessName: rx }, { 'storeDetails.name': rx }]; }
  const { filter } = await buildScopedMongoFilter(req, 'sellers', baseFilter);
  const allIds = (await Seller.find(filter).select('_id').sort({ businessName: 1, _id: 1 }).lean()).map((s) => s._id);
  const pageIds = allIds.slice(skip, skip + limit);
  const paise = { $round: [{ $multiply: ['$amount', 100] }, 0] };
  const signed = { $cond: [{ $eq: ['$direction', 'credit'] }, paise, { $multiply: [paise, -1] }] };
  const isPayable = { $and: [{ $in: [{ $ifNull: ['$account', 'seller_payable'] }, ['seller_payable']] }, { $not: [{ $in: ['$type', SELLER_COURIER_OBLIGATION_TYPES] }] }] };
  const when = (cond) => ({ $sum: { $cond: [cond, signed, 0] } });
  const payableIn = (bucket) => when({ $and: [isPayable, { $eq: ['$bucket', bucket] }] });
  const groupStage = (by) => ({ $group: {
    _id: by,
    pending: payableIn('pending'), held: payableIn('held'), eligible: payableIn('eligible'), reserved: payableIn('reserved'), settled: payableIn('settled'),
    gross: when({ $eq: ['$account', 'merchandise_gross'] }),
    commission: when({ $in: ['$account', ['commission_revenue', 'tax_liability']] }),
    orders: { $addToSet: { $cond: [{ $eq: ['$type', 'order_earning'] }, '$orderId', '$$REMOVE'] } },
  } });
  const [perSeller, [totals], sellers] = await Promise.all([
    SellerLedgerEntry.aggregate([{ $match: { sellerId: { $in: pageIds } } }, groupStage('$sellerId')]),
    SellerLedgerEntry.aggregate([{ $match: { sellerId: { $in: allIds } } }, groupStage(null)]),
    Seller.find({ _id: { $in: pageIds } }).select('businessName storeDetails.name phone bankDetails.bankName bankDetails.accountNo bankDetails.ifsc userId').populate('userId', 'name phone').lean(),
  ]);
  const bySeller = new Map(perSeller.map((row) => [String(row._id), row]));
  const sellerById = new Map(sellers.map((s) => [String(s._id), s]));
  const rupees = (value) => Math.round(value || 0) / 100;
  const unsettled = (row) => (row?.pending || 0) + (row?.held || 0) + (row?.eligible || 0) + (row?.reserved || 0);
  const rows = pageIds.map((sid) => {
    const s = sellerById.get(String(sid)) || {};
    const l = bySeller.get(String(sid));
    const balances = Object.fromEntries(['pending', 'held', 'eligible', 'reserved', 'settled'].map((b) => [b, rupees(l?.[b])]));
    const account = s.bankDetails?.accountNo ? String(s.bankDetails.accountNo) : '';
    return {
      sellerId: sid, businessName: s.businessName, storeName: s.storeDetails?.name || s.businessName,
      ownerName: s.userId?.name || '', phone: s.userId?.phone || s.phone || '',
      // Masked: the earnings list never needs the full account number.
      bankAccount: account ? { bankName: s.bankDetails?.bankName, accountNumber: `XXXX${account.slice(-4)}`, ifsc: s.bankDetails?.ifsc } : null,
      deliveredOrders: l?.orders?.length || 0,
      grossSales: rupees(l?.gross), totalCommission: rupees(l?.commission),
      totalSettled: balances.settled, unsettledBalance: rupees(unsettled(l)),
      balances, netPayable: balances.eligible, status: balances.eligible > 0 ? 'Eligible' : 'Held or no verified earnings',
    };
  });
  const total = allIds.length;
  const summary = {
      vendorCount: total, grossSalesVolume: rupees(totals?.gross), platformCommission: rupees(totals?.commission),
      totalVendorPayable: rupees((totals?.eligible || 0)), totalNetPayable: rupees(totals?.eligible), totalUnsettledBalance: rupees(unsettled(totals)),
      totalSettled: rupees(totals?.settled),
      definitions: { grossSales: 'Posted merchandise gross net of return reversals', platformCommission: 'Posted commission plus GST on commission, net of reversals', totalVendorPayable: 'Eligible (withdrawable) seller balance' },
  };
  // `summary` stays in data too for existing readers; the tab reads meta.summary with the page meta.
  return ok(res, { rows: await maskPayloadForRequest(req, 'sellers', rows), coverage: { historicalOrdersIncluded: false, source: 'seller_ledger_entries' }, summary }, 'Vendor earnings',
    { summary, page, limit, total, pages: Math.ceil(total / limit) || 1 });
});

