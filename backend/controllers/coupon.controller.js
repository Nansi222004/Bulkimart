import mongoose from 'mongoose';
import Coupon, { DISCOUNT_TYPE } from '../models/Coupon.js';
import CouponRedemption from '../models/CouponRedemption.js';
import Product from '../models/Product.js';
import Seller from '../models/Seller.js';
import { loadReconciledCart } from './cart.controller.js';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, created, paginated, getPagination, httpError } from '../utils/response.js';
import { evaluateCoupon, applyCouponCode, buildEvaluationContext } from '../services/coupon.service.js';
import { priceOrder } from '../services/pricing.service.js';
import { quickDeliveryDistanceKm } from '../services/radius.service.js';
import { checkCartSameDayEligibility } from '../services/sameDay.service.js';
import { CHANNEL, CHANNELS, DELIVERY_MODE } from '../constants/enums.js';
import { escapeRegex } from "../utils/regex.js";
import { istDay } from '../utils/istYmd.js';
import { assertRecordAccess, buildScopedMongoFilter } from '../services/recordAccess.service.js';
import { maskPayloadForRequest } from '../services/masking.service.js';
import { diffAuditFields, recordDomainAudit } from '../services/auditDiff.service.js';
import { assertDirectDeleteAllowed, executeDirectSoftDelete } from '../services/recordDeleteApproval.service.js';

/* ==========================================================================
   SHOPPER SIDE
   ========================================================================== */

/** Build the same priced cart the cart screen shows, so quotes always match. */
const loadCartContext = async (user, channel, { lat, lng, deliveryMode } = {}) => {
  const { items } = await loadReconciledCart(user._id, channel, { persist: false });
  const allDigital = items.length > 0 && items.every((item) => item.fulfillmentType === 'digital');
  const numLat = lat !== undefined && lat !== null && lat !== '' ? Number(lat) : NaN;
  const numLng = lng !== undefined && lng !== null && lng !== '' ? Number(lng) : NaN;
  const destination = Number.isFinite(numLat) && Number.isFinite(numLng) ? { lat: numLat, lng: numLng } : null;

  let sameDayChosen = null;
  if (channel === CHANNEL.ECOM && items.length > 0 && destination && !allDigital && deliveryMode === DELIVERY_MODE.SAME_DAY) {
    const lines = [];
    const sellers = new Map();
    for (const i of items) {
      const key = String(i.sellerId);
      if (!sellers.has(key)) sellers.set(key, await Seller.findById(i.sellerId).lean());
      lines.push({
        product: await Product.findById(i.productId).select('type stock sellerId sameDay').lean(),
        seller: sellers.get(key),
        qty: i.qty,
      });
    }
    const verdict = await checkCartSameDayEligibility({ lines, destination });
    if (verdict?.available) sameDayChosen = verdict;
  }

  let distanceKm;
  if (sameDayChosen) {
    distanceKm = sameDayChosen.distanceKm;
  } else if (channel === CHANNEL.GROCERY && items.length > 0 && destination) {
    const firstSeller = await Seller.findById(items[0].sellerId).select('businessName storeDetails serviceRadiusKm quickRadiusKm').lean();
    distanceKm = quickDeliveryDistanceKm(firstSeller, destination);
  }

  const base = quotePricing(items, user, null, sameDayChosen, distanceKm);
  return { items, subtotal: base.subtotal, deliveryCharge: allDigital ? 0 : base.deliveryCharge, sameDayChosen, distanceKm };
};

const quotePricing = (items, user, applied = null, sameDay = null, distanceKm) => {
  const priced = priceOrder(items, user, applied, sameDay, distanceKm);
  if (items.length && items.every(item => item.fulfillmentType === 'digital')) {
    return { ...priced, deliveryCharge: 0, standardFee: 0,
      totalAmount: Math.round(Math.max(0, priced.subtotal - priced.discount - priced.couponDiscount) * 100) / 100 };
  }
  return priced;
};

// @desc    Check a code against the current cart and quote the saving
// @route   POST /api/coupons/validate
// @access  Private
export const validateCoupon = asyncHandler(async (req, res) => {
  const { code, channel = CHANNEL.ECOM, lat, lng, deliveryMode } = req.body;
  if (!CHANNELS.includes(channel)) throw httpError(400, `Unknown storefront "${channel}"`);

  const ctx = await loadCartContext(req.user, channel, { lat, lng, deliveryMode });
  if (ctx.items.length === 0) throw httpError(400, 'Your cart is empty');

  const result = await applyCouponCode(code, { ...ctx, user: req.user });

  if (!result.ok) {
    // 200, not an error: "you need ₹200 more" is a normal answer the cart
    // screen has to show, not an exception.
    return ok(res, { valid: false, reason: result.reason }, result.reason);
  }

  const pricing = quotePricing(ctx.items, req.user, result, ctx.sameDayChosen, ctx.distanceKm);
  const base = quotePricing(ctx.items, req.user, null, ctx.sameDayChosen, ctx.distanceKm);

  return ok(res, {
    valid: true,
    coupon: result.coupon,
    discount: result.discount,
    freeShipping: result.freeShipping,
    eligibleItems: result.eligibleCount,
    pricing,
    savings: Math.round(Math.max(0, base.totalAmount - pricing.totalAmount) * 100) / 100,
  }, `"${result.coupon.code}" is available`);
});

// @desc    Offers this shopper can actually use right now
// @route   GET /api/coupons/available?channel=grocery
// @access  Private
export const getAvailableCoupons = asyncHandler(async (req, res) => {
  const channel = req.query.channel || CHANNEL.ECOM;
  if (!CHANNELS.includes(channel)) throw httpError(400, `Unknown storefront "${channel}"`);

  const now = new Date();
  const coupons = await Coupon.find({
    isActive: true,
    isDeleted: { $ne: true },
    channel: { $in: [channel, 'all'] },
    $and: [
      { $or: [{ startsAt: { $lte: now } }, { startsAt: null }] },
      { $or: [{ expiresAt: { $gte: now } }, { expiresAt: null }] },
    ],
  }).sort({ minOrderValue: 1, createdAt: -1, _id: 1 });

  const ctx = await loadCartContext(req.user, channel, {
    lat: req.query.lat,
    lng: req.query.lng,
    deliveryMode: req.query.deliveryMode,
  });

  // Batch the per-coupon lookups once instead of twice per coupon.
  const batch = await buildEvaluationContext(req.user._id, coupons.map((c) => c._id));
  const base = quotePricing(ctx.items, req.user, null, ctx.sameDayChosen, ctx.distanceKm);

  // Each one is evaluated against the real cart, so the list can say exactly
  // why a code is not usable yet instead of hiding it.
  const results = [];
  for (const c of coupons) {
    const r = await evaluateCoupon(c, { ...ctx, ...batch, user: req.user });
    // The engine checks its global subtotal minimum before item scope. Probe
    // only that gate to see whether every other rule would permit this offer.
    const thresholdReady = Number(c.minOrderValue) > 0 && ctx.items.length > 0 && ctx.subtotal < c.minOrderValue
      ? await evaluateCoupon(c, { ...ctx, ...batch, user: req.user, subtotal: c.minOrderValue })
      : null;
    const threshold = !c.cdsMembersOnly && Number(c.minOrderValue) > 0 && (r.ok || thresholdReady?.ok) ? {
      minimumOrderValue: c.minOrderValue,
      eligibleOrderValue: ctx.subtotal,
      remainingAmount: Math.round(Math.max(0, c.minOrderValue - ctx.subtotal) * 100) / 100,
      progressPercentage: Math.min(100, Math.round(ctx.subtotal / c.minOrderValue * 100)),
    } : null;
    results.push({
      code: c.code,
      isPublic: c.isPublic !== false,
      firstOrderOnly: Boolean(c.firstOrderOnly),
      cdsMembersOnly: c.cdsMembersOnly === true,
      title: c.title,
      description: c.description,
      discountType: c.discountType,
      value: c.value,
      maxDiscount: c.maxDiscount,
      minOrderValue: c.minOrderValue,
      expiresAt: c.expiresAt,
      applicable: r.ok,
      reason: r.ok ? null : r.reason,
      savingNow: r.ok ? Math.round(Math.max(0, base.totalAmount - quotePricing(ctx.items, req.user, r, ctx.sameDayChosen, ctx.distanceKm).totalAmount) * 100) / 100 : 0,
      freeShipping: r.ok ? r.freeShipping : false,
      threshold,
      shopMore: c.products?.length === 1 ? { type: 'product', id: String(c.products[0]) }
        : c.categories?.length === 1 ? { type: 'category', id: String(c.categories[0]) } : null,
    });
  }

  // Usable offers first, then the biggest saving.
  results.sort((a, b) => (b.applicable - a.applicable) || (b.savingNow - a.savingNow) ||
    ((a.minOrderValue || 0) - (b.minOrderValue || 0)) || a.code.localeCompare(b.code));

  return ok(res, results, '', { cartSubtotal: ctx.subtotal });
});

/* ==========================================================================
   ADMIN SIDE
   ========================================================================== */

// A plain date means that whole day in India: a coupon starts at its midnight and still works until the last
// second of its end date. (Read as UTC, it used to stop at 5:30 am on the end date.)
const couponDate = (value, istTime) =>
  new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? `${value}T${istTime}+05:30` : value);

const parseCouponBody = (body) => {
  const {
    code, title, description, discountType, value, maxDiscount, minOrderValue,
    channel, categories, products, sellers,
    totalUsageLimit, perUserLimit,
    firstOrderOnly, isPublic,
    startsAt, expiresAt, isActive,
  } = body;

  const doc = {};
  if (code !== undefined) doc.code = String(code).trim().toUpperCase();
  if (title !== undefined) doc.title = title;
  if (description !== undefined) doc.description = description;
  if (discountType !== undefined) doc.discountType = discountType;
  if (value !== undefined) doc.value = Number(value);
  if (maxDiscount !== undefined) doc.maxDiscount = Number(maxDiscount) || 0;
  if (minOrderValue !== undefined) doc.minOrderValue = Number(minOrderValue) || 0;
  if (channel !== undefined) doc.channel = channel;
  if (categories !== undefined) doc.categories = categories || [];
  if (products !== undefined) doc.products = products || [];
  if (sellers !== undefined) doc.sellers = sellers || [];
  if (totalUsageLimit !== undefined) doc.totalUsageLimit = Number(totalUsageLimit) || 0;
  if (perUserLimit !== undefined) doc.perUserLimit = Number(perUserLimit) || 0;
  if (firstOrderOnly !== undefined) doc.firstOrderOnly = !!firstOrderOnly;
  if (isPublic !== undefined) doc.isPublic = !!isPublic;
  if (startsAt !== undefined) doc.startsAt = startsAt ? couponDate(startsAt, '00:00:00.000') : null;
  if (expiresAt !== undefined) doc.expiresAt = expiresAt ? couponDate(expiresAt, '23:59:59.999') : null;
  if (isActive !== undefined) doc.isActive = !!isActive;
  return doc;
};

// Older documents may retain the retired field. Omit it from admin DTOs
// without rewriting stored coupons or requiring a database migration.
const couponDto = (coupon) => {
  const dto = coupon.toObject ? coupon.toObject() : { ...coupon };
  delete dto.autoApply;
  return dto;
};

const validateCouponDoc = (doc, { checkExpiryFuture = true } = {}) => {
  if (!doc.code) throw httpError(400, 'A coupon code is required');
  if (!/^[A-Z0-9_-]{3,24}$/.test(doc.code)) {
    throw httpError(400, 'Code must be 3–24 characters: letters, numbers, hyphen or underscore');
  }
  if (!doc.title) throw httpError(400, 'A title is required');
  if (!Object.values(DISCOUNT_TYPE).includes(doc.discountType)) {
    throw httpError(400, `Discount type must be one of: ${Object.values(DISCOUNT_TYPE).join(', ')}`);
  }
  if (doc.discountType === DISCOUNT_TYPE.PERCENTAGE) {
    if (!(doc.value > 0 && doc.value <= 100)) {
      throw httpError(400, 'A percentage coupon needs a value between 1 and 100');
    }
  }
  if (doc.discountType === DISCOUNT_TYPE.FIXED && !(doc.value > 0)) {
    throw httpError(400, 'A fixed coupon needs an amount greater than zero');
  }
  if (doc.startsAt && doc.expiresAt && doc.startsAt > doc.expiresAt) {
    throw httpError(400, 'The end date cannot be before the start date');
  }
  if (doc.expiresAt && checkExpiryFuture) {
    const todayStr = istDay(); // India's calendar day: the UTC day is still "yesterday" until 5:30 am
    const expDate = new Date(doc.expiresAt);
    const expStr = Number.isFinite(expDate.getTime()) ? istDay(expDate) : '';
    if (expStr && expStr <= todayStr) {
      throw httpError(400, 'Coupon expiration date cannot be today or in the past. It must be at least tomorrow.');
    }
  }
};

// @desc    List coupons
// @route   GET /api/admin/coupons
// @access  Private/Admin
export const listCoupons = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const { status, search, channel } = req.query;
  const now = new Date();

  const baseFilter = {};
  if (channel && channel !== 'all') baseFilter.channel = { $in: [channel, 'all'] };
  if (search) baseFilter.$or = [
    { code: new RegExp(escapeRegex(search), 'i') },
    { title: new RegExp(escapeRegex(search), 'i') },
  ];
  // $and, not a second top-level $or: that would overwrite the search condition above.
  if (status === 'active') {
    baseFilter.isActive = true;
    baseFilter.$and = [...(baseFilter.$and || []), { $or: [{ expiresAt: { $gte: now } }, { expiresAt: null }] }];
  }
  if (status === 'expired') Object.assign(baseFilter, { expiresAt: { $lt: now } });
  if (status === 'inactive') baseFilter.isActive = false;

  baseFilter.isDeleted = { $ne: true };
  const { filter } = await buildScopedMongoFilter(req, 'marketing', baseFilter, { supportsCreatedBy: true });

  const [rows, total] = await Promise.all([
    Coupon.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Coupon.countDocuments(filter),
  ]);

  const data = rows.map((c) => ({
    ...couponDto(c),
    remainingUses: c.totalUsageLimit > 0 ? Math.max(c.totalUsageLimit - c.usedCount, 0) : null,
    expired: Boolean(c.expiresAt && c.expiresAt < now),
  }));

  return paginated(res, data, { page, limit, total });
});

// @desc    Create a coupon
// @route   POST /api/admin/coupons
// @access  Private/Admin
export const createCoupon = asyncHandler(async (req, res) => {
  const doc = parseCouponBody(req.body);
  validateCouponDoc(doc);

  if (await Coupon.exists({ code: doc.code })) {
    throw httpError(409, `Coupon code "${doc.code}" already exists`);
  }

  doc.createdBy = req.user._id;
  const coupon = await Coupon.create(doc);
  await recordDomainAudit({
    req, module: 'marketing', action: 'marketing.coupon_created', recordType: 'coupon',
    recordId: coupon._id, recordName: coupon.code,
    after: coupon,
    allowedFields: ['code', 'title', 'discountType', 'value', 'maxDiscount', 'minOrderValue', 'channel', 'isActive', 'startsAt', 'expiresAt'],
    detail: `Created coupon ${coupon.code}`,
  });
  return created(res, couponDto(coupon), `Coupon "${coupon.code}" created`);
});

// @desc    Update a coupon
// @route   PUT /api/admin/coupons/:id
// @access  Private/Admin
export const updateCoupon = asyncHandler(async (req, res) => {
  const coupon = await Coupon.findById(req.params.id);
  if (!coupon) throw httpError(404, 'Coupon not found');
  await assertRecordAccess(req, 'marketing', coupon._id, { recordDoc: coupon, supportsCreatedBy: true });

  const patch = parseCouponBody(req.body);
  if (patch.code && patch.code !== coupon.code) {
    if (await Coupon.exists({ code: patch.code })) {
      throw httpError(409, `Coupon code "${patch.code}" already exists`);
    }
  }

  const beforeCoupon = coupon.toObject();
  const expiryChanged = patch.expiresAt !== undefined && String(patch.expiresAt?.getTime?.() ?? '') !== String(beforeCoupon.expiresAt?.getTime?.() ?? '');
  Object.assign(coupon, patch);
  validateCouponDoc(coupon, { checkExpiryFuture: Boolean(expiryChanged && coupon.expiresAt) });
  await coupon.save();
  const couponDiff = diffAuditFields(beforeCoupon, coupon, ['code', 'title', 'discountType', 'value', 'maxDiscount', 'minOrderValue', 'channel', 'isActive', 'startsAt', 'expiresAt']);
  await recordDomainAudit({
    req, module: 'marketing', action: 'marketing.coupon_updated', recordType: 'coupon',
    recordId: coupon._id, recordName: coupon.code,
    before: couponDiff.before, after: couponDiff.after,
    detail: `Updated coupon ${coupon.code}`,
  });

  return ok(res, couponDto(coupon), 'Coupon updated');
});

// @desc    Activate / deactivate
// @route   PATCH /api/admin/coupons/:id/toggle
// @access  Private/Admin
export const toggleCoupon = asyncHandler(async (req, res) => {
  const coupon = await Coupon.findById(req.params.id);
  if (!coupon) throw httpError(404, 'Coupon not found');
  await assertRecordAccess(req, 'marketing', coupon._id, { recordDoc: coupon, supportsCreatedBy: true });

  const prevActive = Boolean(coupon.isActive);
  coupon.isActive = req.body.isActive !== undefined ? !!req.body.isActive : !coupon.isActive;
  await coupon.save();
  await recordDomainAudit({
    req, module: 'marketing', action: 'marketing.coupon_toggled', recordType: 'coupon',
    recordId: coupon._id, recordName: coupon.code,
    before: { isActive: prevActive }, after: { isActive: coupon.isActive },
    detail: `${coupon.isActive ? 'Activated' : 'Deactivated'} coupon ${coupon.code}`,
  });

  return ok(res, { _id: coupon._id, code: coupon.code, isActive: coupon.isActive },
    `Coupon ${coupon.isActive ? 'activated' : 'deactivated'}`);
});

// @desc    Delete a coupon (only if never used)
// @route   DELETE /api/admin/coupons/:id
// @access  Private/Admin
export const deleteCoupon = asyncHandler(async (req, res) => {
  const coupon = await Coupon.findById(req.params.id);
  if (!coupon) throw httpError(404, 'Coupon not found');
  await assertRecordAccess(req, 'marketing', coupon._id, { recordDoc: coupon, supportsCreatedBy: true });
  const gate = await assertDirectDeleteAllowed({ recordType: 'coupon', recordId: coupon._id, req, recordName: coupon.code });
  await executeDirectSoftDelete({ recordType: 'coupon', recordId: coupon._id, req, gate });
  return ok(res, { _id: coupon._id }, `Coupon "${coupon.code}" moved to Recycle Bin`);
});

// @desc    Who used this coupon, and what it cost
// @route   GET /api/admin/coupons/:id/redemptions
// @access  Private/Admin
export const getCouponRedemptions = asyncHandler(async (req, res) => {
  const coupon = await Coupon.findById(req.params.id).select('_id createdBy').lean();
  if (!coupon) throw httpError(404, 'Coupon not found');
  await assertRecordAccess(req, 'marketing', coupon._id, { recordDoc: coupon, supportsCreatedBy: true });
  const { page, limit, skip } = getPagination(req.query);

  const [rows, total, agg] = await Promise.all([
    CouponRedemption.find({ couponId: req.params.id })
      .populate('userId', 'phone name')
      .populate('orderId', 'orderNo status')
      .sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    CouponRedemption.countDocuments({ couponId: req.params.id }),
    CouponRedemption.aggregate([
      { $match: { couponId: new mongoose.Types.ObjectId(String(req.params.id)) } },
      { $group: { _id: null, totalDiscount: { $sum: '$discountAmount' }, revenue: { $sum: '$orderTotal' } } },
    ]),
  ]);

  const totals = agg[0] || { totalDiscount: 0, revenue: 0 };
  return paginated(res, await maskPayloadForRequest(req, 'orders', rows), { page, limit, total, ...totals });
});
