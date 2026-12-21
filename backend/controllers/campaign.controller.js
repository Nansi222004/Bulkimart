import mongoose from 'mongoose';
import Campaign from '../models/Campaign.js';
import CampaignParticipation from '../models/CampaignParticipation.js';
import Category from '../models/Category.js';
import Product from '../models/Product.js';
import Banner from '../models/Banner.js';
import { uploadToCloudinary } from '../services/cloudinary.service.js';
import { mediaContext } from '../services/media.service.js';
import { assertDirectDeleteAllowed, executeDirectSoftDelete } from '../services/recordDeleteApproval.service.js';
import { diffAuditFields, recordDomainAudit } from '../services/auditDiff.service.js';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, created, httpError } from '../utils/response.js';
import { escapeRegex } from "../utils/regex.js";
import {
  campaignLifecycle, isCampaignEffectivelyActive, eligibleProductsForCampaign,
  resolveCampaignPricesForProducts,
  isEligibleProduct, campaignUnitPrice,
} from '../services/campaign.service.js';
import { assertRecordAccess, buildScopedMongoFilter } from '../services/recordAccess.service.js';

const isEligibleCategory = (c) => !!c && c.isActive;

const validateCampaignInput = async ({ name, targetType, targetCategory, targetProducts, discountValue, startAt, endAt }) => {
  if (!name || !String(name).trim()) throw httpError(400, 'Campaign name is required');

  const discount = Number(discountValue);
  if (!Number.isFinite(discount) || discount <= 0 || discount > 100) {
    throw httpError(400, 'Discount must be a percentage between 1 and 100');
  }

  if (!startAt || !endAt) throw httpError(400, 'Start and end dates are required');
  if (new Date(endAt) <= new Date(startAt)) throw httpError(400, 'End date must be after the start date');

  if (targetType === 'CATEGORY') {
    if (!targetCategory) throw httpError(400, 'Choose a category to target');
    const cat = await Category.findById(targetCategory).lean();
    if (!isEligibleCategory(cat)) throw httpError(400, 'That category is not available for customers right now');
  } else if (targetType === 'PRODUCTS') {
    if (!Array.isArray(targetProducts) || !targetProducts.length) throw httpError(400, 'Select at least one product');
    const found = await Product.find({ _id: { $in: targetProducts } }).select('_id').lean();
    if (found.length !== new Set(targetProducts.map(String)).size) {
      throw httpError(400, 'One or more selected products could not be found');
    }
  } else {
    throw httpError(400, 'Target type must be CATEGORY or PRODUCTS');
  }
};

/**
 * Sync matching Banner model entry if autoCreateBanner flag is true.
 */
const syncLinkedBanner = async (campaign, imageUrl, autoCreateBanner) => {
  if (!autoCreateBanner || (autoCreateBanner !== 'true' && autoCreateBanner !== true)) return;
  if (!imageUrl) return;

  const existing = await Banner.findOne({ targetCampaign: campaign._id });
  if (existing) {
    existing.title = campaign.name;
    existing.image = imageUrl;
    existing.startDate = campaign.startAt;
    existing.endDate = campaign.endAt;
    existing.isActive = campaign.isEnabled && !campaign.isDraft;
    await existing.save();
  } else {
    await Banner.create({
      title: campaign.name,
      image: imageUrl,
      type: 'grocery',
      category: 'home',
      actionType: 'CAMPAIGN',
      targetCampaign: campaign._id,
      startDate: campaign.startAt,
      endDate: campaign.endAt,
      isActive: campaign.isEnabled && !campaign.isDraft,
      isDraft: campaign.isDraft,
    });
  }
};

/**
 * Publishing (or re-targeting while still Draft/Scheduled) generates one
 * PENDING participation row per currently-eligible product — skipping any
 * product that already has a row for this campaign, so calling this twice
 * is safe. Never touches ACCEPTED/REJECTED rows.
 */
const syncParticipationRows = async (campaign) => {
  const eligible = await eligibleProductsForCampaign(campaign);
  if (!eligible.length) return { created: 0, sellerIds: [] };

  const existing = await CampaignParticipation.find({ campaignId: campaign._id }).select('productId').lean();
  const existingIds = new Set(existing.map((r) => String(r.productId)));

  const toCreate = eligible.filter((p) => !existingIds.has(String(p._id)));
  if (!toCreate.length) return { created: 0, sellerIds: [] };

  const discountVal = Number(campaign.discountValue) || 0;
  await CampaignParticipation.insertMany(
    toCreate.map((p) => {
      const price = Number(p.price) || 0;
      // A preview only: the price is re-snapshotted when the seller accepts.
      const campaignPrice = campaignUnitPrice(price, discountVal);
      return {
        campaignId: campaign._id,
        sellerId: p.sellerId,
        productId: p._id,
        // Business rule: a campaign discount applies only after the seller explicitly accepts it
        // (acceptCampaignParticipation). Admin publication never activates participation.
        status: 'PENDING',
        discountType: campaign.discountType || 'PERCENTAGE',
        discountValue: discountVal,
        originalPriceSnapshot: price,
        campaignPrice,
      };
    }),
    { ordered: false }
  ).catch((err) => {
    // Two concurrent publishes racing on the same (campaignId, productId)
    // pair — the unique index rejects the loser, which is fine: the winner
    // already created the row this call wanted.
    if (err.code !== 11000) throw err;
  });

  return { created: toCreate.length, sellerIds: [...new Set(toCreate.map((p) => String(p.sellerId)))] };
};

/**
 * Products no longer covered by a (still Draft/Scheduled) campaign's
 * target lose their PENDING row — never an ACCEPTED/REJECTED one, which
 * is a seller decision already made and stays on the books.
 */
const cancelStaleParticipation = async (campaign) => {
  const eligible = await eligibleProductsForCampaign(campaign);
  const eligibleIds = eligible.map((p) => String(p._id));
  await CampaignParticipation.updateMany(
    { campaignId: campaign._id, status: 'PENDING', productId: { $nin: eligibleIds } },
    { $set: { status: 'CANCELLED' } }
  );
};

// ============================================================
// ADMIN
// ============================================================

/** @route GET /api/admin/campaigns */
export const listCampaignsForAdmin = asyncHandler(async (req, res) => {
  const { search, status } = req.query;
  const baseFilter = { isDeleted: { $ne: true } };
  if (search) baseFilter.name = new RegExp(escapeRegex(search), 'i');

  const { filter } = await buildScopedMongoFilter(req, 'marketing', baseFilter, { supportsCreatedBy: true });
  let campaigns = await Campaign.find(filter).sort({ createdAt: -1 })
    .populate('targetCategory', 'name').lean();

  if (status && status !== 'All') {
    campaigns = campaigns.filter((c) => campaignLifecycle(c) === status);
  }

  const counts = await CampaignParticipation.aggregate([
    { $match: { campaignId: { $in: campaigns.map((c) => c._id) } } },
    { $group: { _id: { campaignId: '$campaignId', status: '$status' }, n: { $sum: 1 } } },
  ]);
  const countMap = new Map();
  for (const row of counts) {
    const key = String(row._id.campaignId);
    if (!countMap.has(key)) countMap.set(key, {});
    countMap.get(key)[row._id.status] = row.n;
  }

  const shaped = campaigns.map((c) => {
    const rowCounts = countMap.get(String(c._id)) || {};
    const totalSellers = 0; // computed below only in detail view — keeps the list query light
    return {
      ...c,
      lifecycle: campaignLifecycle(c),
      participationCounts: {
        pending: rowCounts.PENDING || 0,
        accepted: rowCounts.ACCEPTED || 0,
        rejected: rowCounts.REJECTED || 0,
        cancelled: rowCounts.CANCELLED || 0,
      },
    };
  });

  return ok(res, shaped, 'Campaigns');
});

/** @route GET /api/admin/campaigns/:id */
export const getCampaignForAdmin = asyncHandler(async (req, res) => {
  const campaign = await Campaign.findById(req.params.id).populate('targetCategory', 'name').lean();
  if (!campaign) throw httpError(404, 'Campaign not found');
  await assertRecordAccess(req, 'marketing', campaign._id, { recordDoc: campaign, supportsCreatedBy: true });

  const rows = await CampaignParticipation.find({ campaignId: campaign._id })
    .populate('sellerId', 'businessName storeDetails.name')
    .populate('productId', 'name images price')
    .sort({ createdAt: -1 })
    .lean();

  const sellerIds = new Set(rows.map((r) => String(r.sellerId?._id || r.sellerId)));
  const summary = {
    eligibleSellers: sellerIds.size,
    eligibleProducts: rows.length,
    pending: rows.filter((r) => r.status === 'PENDING').length,
    accepted: rows.filter((r) => r.status === 'ACCEPTED').length,
    rejected: rows.filter((r) => r.status === 'REJECTED').length,
    cancelled: rows.filter((r) => r.status === 'CANCELLED').length,
  };

  return ok(res, { ...campaign, lifecycle: campaignLifecycle(campaign), participation: rows, summary }, 'Campaign');
});

/** @route POST /api/admin/campaigns */
export const createCampaign = asyncHandler(async (req, res) => {
  let {
    name, description, targetType, targetCategory, targetProducts,
    discountValue, startAt, endAt, isDraft, isEnabled, autoCreateBanner, bannerImage,
  } = req.body;

  if (typeof targetProducts === 'string') {
    try { targetProducts = JSON.parse(targetProducts); } catch { targetProducts = [targetProducts]; }
  }

  if (req.file) {
    bannerImage = await uploadToCloudinary(req.file.buffer, 'campaigns', mediaContext(req, req.file));
  }

  const draft = isDraft === true || isDraft === 'true';
  if (!draft) {
    await validateCampaignInput({ name, targetType, targetCategory, targetProducts, discountValue, startAt, endAt });
  } else if (!name || !String(name).trim()) {
    throw httpError(400, 'Give the draft a name so it can be found later');
  }

  const campaign = await Campaign.create({
    name, description, bannerImage,
    targetType, targetCategory: targetType === 'CATEGORY' ? targetCategory : undefined,
    targetProducts: targetType === 'PRODUCTS' ? targetProducts : undefined,
    discountValue: discountValue ? Number(discountValue) : undefined,
    startAt: startAt ? new Date(startAt) : undefined,
    endAt: endAt ? new Date(endAt) : undefined,
    isDraft: draft,
    isEnabled: isEnabled === undefined ? true : (isEnabled === true || isEnabled === 'true'),
    createdBy: req.user?._id,
    updatedBy: req.user?._id,
  });

  if (!draft) {
    await syncParticipationRows(campaign);
  }

  if (bannerImage) {
    await syncLinkedBanner(campaign, bannerImage, autoCreateBanner);
  }

  await recordDomainAudit({
    req, module: 'marketing', action: 'marketing.campaign_created', recordType: 'campaign',
    recordId: campaign._id, recordName: campaign.name,
    after: campaign,
    allowedFields: ['name', 'targetType', 'discountType', 'discountValue', 'startAt', 'endAt', 'isEnabled', 'isDraft'],
    detail: `${draft ? 'Saved draft' : 'Published'} campaign ${campaign.name}`,
  });

  return created(res, campaign, draft ? 'Campaign saved as draft' : 'Campaign published');
});

/** @route PATCH /api/admin/campaigns/:id */
export const updateCampaign = asyncHandler(async (req, res) => {
  const campaign = await Campaign.findById(req.params.id);
  if (!campaign) throw httpError(404, 'Campaign not found');
  await assertRecordAccess(req, 'marketing', campaign._id, { recordDoc: campaign, supportsCreatedBy: true });
  const beforeCampaign = campaign.toObject();

  const lifecycle = campaignLifecycle(campaign);
  let {
    name, description, targetType, targetCategory, targetProducts,
    discountValue, startAt, endAt, isDraft, isEnabled, autoCreateBanner, bannerImage,
  } = req.body;

  if (typeof targetProducts === 'string') {
    try { targetProducts = JSON.parse(targetProducts); } catch { targetProducts = [targetProducts]; }
  }

  if (req.file) {
    bannerImage = await uploadToCloudinary(req.file.buffer, 'campaigns', mediaContext(req, req.file));
  }

  // Sellers joined a live deal on its terms, so those cannot change. The edit form sends every
  // field, so only a value that actually differs counts; the name, description, banner and
  // on/off switch stay editable. Dates compare to the minute, as the form enters them.
  const minute = value => { const t = new Date(value).getTime(); return Number.isFinite(t) ? Math.floor(t / 60000) : null; };
  const ids = list => (Array.isArray(list) ? list : [list]).filter(Boolean).map(String).sort().join(',');
  const changedTerms = [
    targetType !== undefined && targetType !== campaign.targetType && 'target type',
    targetCategory !== undefined && String(targetCategory || '') !== String(campaign.targetCategory || '') && 'category',
    targetProducts !== undefined && ids(targetProducts) !== ids(campaign.targetProducts) && 'products',
    discountValue !== undefined && Number(discountValue) !== Number(campaign.discountValue) && 'discount',
    startAt !== undefined && minute(startAt) !== minute(campaign.startAt) && 'start time',
    endAt !== undefined && minute(endAt) !== minute(campaign.endAt) && 'end time',
  ].filter(Boolean);
  if (changedTerms.length && (lifecycle === 'ACTIVE' || lifecycle === 'EXPIRED')) {
    throw httpError(400, `This campaign is already live, so its ${changedTerms.join(', ')} cannot change. You can still edit the name, description and banner, or turn it off and create a new campaign.`);
  }

  const draft = isDraft !== undefined ? (isDraft === true || isDraft === 'true') : campaign.isDraft;
  const nextTargetType = targetType !== undefined ? targetType : campaign.targetType;
  const nextTargetCategory = targetCategory !== undefined ? targetCategory : campaign.targetCategory;
  const nextTargetProducts = targetProducts !== undefined ? targetProducts : campaign.targetProducts;
  const nextDiscountValue = discountValue !== undefined ? discountValue : campaign.discountValue;
  const nextStartAt = startAt !== undefined ? startAt : campaign.startAt;
  const nextEndAt = endAt !== undefined ? endAt : campaign.endAt;

  if (!draft) {
    await validateCampaignInput({
      name: name !== undefined ? name : campaign.name,
      targetType: nextTargetType, targetCategory: nextTargetCategory, targetProducts: nextTargetProducts,
      discountValue: nextDiscountValue, startAt: nextStartAt, endAt: nextEndAt,
    });
  }

  const targetChanged = (targetType !== undefined && targetType !== campaign.targetType)
    || (targetCategory !== undefined && String(targetCategory) !== String(campaign.targetCategory))
    || (targetProducts !== undefined && JSON.stringify([...targetProducts].sort()) !== JSON.stringify([...(campaign.targetProducts || [])].map(String).sort()));

  if (name !== undefined) campaign.name = name;
  if (description !== undefined) campaign.description = description;
  if (bannerImage !== undefined) campaign.bannerImage = bannerImage;
  if (targetType !== undefined) campaign.targetType = targetType;
  if (targetCategory !== undefined) campaign.targetCategory = nextTargetType === 'CATEGORY' ? targetCategory : undefined;
  if (targetProducts !== undefined) campaign.targetProducts = nextTargetType === 'PRODUCTS' ? targetProducts : undefined;
  if (discountValue !== undefined) campaign.discountValue = Number(discountValue);
  if (startAt !== undefined && minute(startAt) !== minute(campaign.startAt)) campaign.startAt = new Date(startAt);
  if (endAt !== undefined && minute(endAt) !== minute(campaign.endAt)) campaign.endAt = new Date(endAt);
  if (isEnabled !== undefined) campaign.isEnabled = isEnabled === true || isEnabled === 'true';
  if (isDraft !== undefined) campaign.isDraft = draft;
  campaign.updatedBy = req.user?._id;

  await campaign.save();
  const campDiff = diffAuditFields(beforeCampaign, campaign, ['name', 'targetType', 'discountValue', 'startAt', 'endAt', 'isEnabled', 'isDraft']);
  await recordDomainAudit({
    req, module: 'marketing', action: 'marketing.campaign_updated', recordType: 'campaign',
    recordId: campaign._id, recordName: campaign.name,
    before: campDiff.before, after: campDiff.after,
    detail: `Updated campaign ${campaign.name}`,
  });

  if (!draft) {
    if (targetChanged) await cancelStaleParticipation(campaign);
    await syncParticipationRows(campaign);
  }

  const effectiveBannerImage = campaign.bannerImage;
  if (effectiveBannerImage) {
    await syncLinkedBanner(campaign, effectiveBannerImage, autoCreateBanner);
  }

  return ok(res, campaign, 'Campaign updated');
});

/** @route DELETE /api/admin/campaigns/:id
 *  Hard delete only when nothing has happened yet (no participation rows
 *  at all) — otherwise a seller's accept/reject history would vanish.
 *  Disable instead (isEnabled: false via PATCH) for anything with history. */
export const deleteCampaign = asyncHandler(async (req, res) => {
  const campaign = await Campaign.findById(req.params.id);
  if (!campaign) throw httpError(404, 'Campaign not found');
  await assertRecordAccess(req, 'marketing', campaign._id, { recordDoc: campaign, supportsCreatedBy: true });
  const beforeCampaign = campaign.toObject();

  const anyParticipation = await CampaignParticipation.exists({ campaignId: campaign._id });
  if (anyParticipation) {
    throw httpError(400, 'This campaign already has seller participation history — disable it instead of deleting.');
  }
  const gate = await assertDirectDeleteAllowed({ recordType: 'campaign', recordId: campaign._id, req, recordName: campaign.name });
  await executeDirectSoftDelete({ recordType: 'campaign', recordId: campaign._id, req, gate });
  return ok(res, null, 'Campaign moved to Recycle Bin');
});

// ============================================================
// CUSTOMER — public, read-only
// ============================================================

/** @route GET /api/campaigns */
export const getActiveCampaignsPublic = asyncHandler(async (req, res) => {
  const now = new Date();
  const campaigns = await Campaign.find({
    isDeleted: { $ne: true }, isDraft: { $ne: true }, isEnabled: true, startAt: { $lte: now }, endAt: { $gt: now },
  }).populate('targetCategory', 'name slug type').sort({ startAt: -1 }).lean();

  return ok(res, campaigns.map((c) => ({
    id: c._id, name: c.name, description: c.description, bannerImage: c.bannerImage,
    discountType: c.discountType, discountValue: c.discountValue,
    startAt: c.startAt, endAt: c.endAt,
    targetType: c.targetType,
    targetCategory: c.targetCategory ? { id: c.targetCategory._id, slug: c.targetCategory.slug, name: c.targetCategory.name, type: c.targetCategory.type } : undefined,
  })), 'Active campaigns');
});

/** @route GET /api/campaigns/:id */
export const getCampaignPublic = asyncHandler(async (req, res) => {
  const c = await Campaign.findById(req.params.id).populate('targetCategory', 'name slug type').lean();
  if (!c || c.isDeleted || !isCampaignEffectivelyActive(c)) throw httpError(404, 'This campaign is not available');

  return ok(res, {
    id: c._id,
    _id: c._id,
    name: c.name,
    description: c.description || '',
    bannerImage: c.bannerImage,
    discountType: c.discountType,
    discountValue: c.discountValue,
    startAt: c.startAt,
    endAt: c.endAt,
    targetType: c.targetType,
    targetCategory: c.targetCategory ? {
      id: c.targetCategory._id,
      _id: c.targetCategory._id,
      slug: c.targetCategory.slug,
      name: c.targetCategory.name,
      type: c.targetCategory.type,
      channel: c.targetCategory.type,
    } : undefined,
  }, 'Campaign');
});

/** @route GET /api/campaigns/:id/products
 *  Returns participating products with campaign discounts and campaign details. */
export const getCampaignProductsPublic = asyncHandler(async (req, res) => {
  const campaign = await Campaign.findById(req.params.id).populate('targetCategory', 'name slug type').lean();
  if (!campaign || !isCampaignEffectivelyActive(campaign)) return ok(res, { products: [], campaign: null }, 'Campaign products');

  let rows = await CampaignParticipation.find({ campaignId: campaign._id, status: 'ACCEPTED' })
    .populate('productId', 'name images price mrp stock type isActive isDeleted status sellingChannels')
    .lean();

  const disc = Number(campaign.discountValue) || 0;
  // Only seller-accepted products are on the deal: checkout discounts ACCEPTED participation only
  // (campaign.service.js::resolveCampaignPricesForProducts), so pending rows are never shown at a deal price.

  const products = rows
    .filter((r) => isEligibleProduct(r.productId))
    .map((r) => {
      // The same formula and basis checkout charges: the current price with the accepted discount.
      const computedDealPrice = campaignUnitPrice(r.productId.price, r.discountValue ?? disc);
      return {
        id: r.productId._id,
        _id: r.productId._id,
        name: r.productId.name,
        image: r.productId.images?.[0] || '',
        images: r.productId.images || [],
        price: r.productId.price,
        mrp: r.productId.mrp || r.productId.price,
        stock: r.productId.stock,
        type: r.productId.type,
        campaignPrice: computedDealPrice,
        discountValue: r.discountValue || disc,
      };
    });

  return ok(res, {
    products,
    campaign: {
      id: campaign._id,
      _id: campaign._id,
      name: campaign.name,
      description: campaign.description || '',
      discountValue: campaign.discountValue,
      discountType: campaign.discountType,
      bannerImage: campaign.bannerImage,
      targetCategory: campaign.targetCategory ? {
        id: campaign.targetCategory._id,
        _id: campaign.targetCategory._id,
        slug: campaign.targetCategory.slug,
        name: campaign.targetCategory.name,
        type: campaign.targetCategory.type,
        channel: campaign.targetCategory.type,
      } : undefined,
    },
  }, 'Campaign products');
});

// ============================================================
// SELLER — explicit campaign participation (business rule: a campaign discount applies to a seller's product
// only after the seller accepts it; rejecting or withdrawing stops it applying). Scoped to the seller's own rows.
// ============================================================

const productIdList = (value) => {
  if (!Array.isArray(value) || !value.length || value.length > 200) throw httpError(400, 'Select between 1 and 200 products');
  if (value.some((id) => !mongoose.isValidObjectId(id))) throw httpError(400, 'Invalid product selection');
  return value.map(String);
};

/** @route GET /api/sellers/campaigns — campaigns with at least one row for this seller, with their own counts. */
export const listCampaignsForSeller = asyncHandler(async (req, res) => {
  const rows = await CampaignParticipation.find({ sellerId: req.seller._id })
    .select('campaignId status').populate('campaignId', 'name discountValue startAt endAt isDraft isEnabled').lean();
  const byCampaign = new Map();
  for (const row of rows) {
    const c = row.campaignId;
    if (!c) continue;
    const key = String(c._id);
    if (!byCampaign.has(key)) byCampaign.set(key, { campaignId: c._id, name: c.name, discountValue: c.discountValue, startAt: c.startAt, endAt: c.endAt, lifecycle: campaignLifecycle(c), eligible: 0, pending: 0, accepted: 0, rejected: 0 });
    const entry = byCampaign.get(key);
    entry.eligible += 1;
    if (row.status === 'PENDING') entry.pending += 1;
    else if (row.status === 'ACCEPTED') entry.accepted += 1;
    else if (row.status === 'REJECTED') entry.rejected += 1;
  }
  return ok(res, [...byCampaign.values()].sort((a, b) => new Date(b.startAt) - new Date(a.startAt)), 'Your campaigns');
});

/** @route GET /api/sellers/campaigns/:id — this seller's products in the campaign with the deal price checkout would charge. */
export const getCampaignForSeller = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid campaign');
  const campaign = await Campaign.findById(req.params.id).lean();
  if (!campaign) throw httpError(404, 'Campaign not found');
  const rows = await CampaignParticipation.find({ campaignId: campaign._id, sellerId: req.seller._id }).populate('productId', 'name images price stock').lean();
  return ok(res, {
    campaignId: campaign._id, name: campaign.name, description: campaign.description, discountValue: campaign.discountValue,
    startAt: campaign.startAt, endAt: campaign.endAt, lifecycle: campaignLifecycle(campaign),
    products: rows.map((r) => ({
      participationId: r._id, productId: r.productId?._id, name: r.productId?.name, image: r.productId?.images?.[0] || '',
      currentPrice: r.productId?.price,
      // What the customer pays per unit while the deal runs (same formula as checkout); the seller's earning on a
      // sale is calculated from this price.
      dealPrice: campaignUnitPrice(r.productId?.price, r.status === 'ACCEPTED' ? r.discountValue : campaign.discountValue),
      status: r.status, acceptedAt: r.acceptedAt, rejectedAt: r.rejectedAt, rejectionReason: r.rejectionReason,
    })),
  }, 'Campaign detail');
});

/**
 * @route PATCH /api/sellers/campaigns/:id/accept  body: { productIds }
 * Only selected PENDING rows become ACCEPTED, each atomically (a double submit accepts once). A product already in
 * another active or scheduled campaign is skipped so two discounts never stack.
 */
export const acceptCampaignParticipation = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid campaign');
  const productIds = productIdList(req.body?.productIds);
  const campaign = await Campaign.findById(req.params.id).lean();
  if (!campaign) throw httpError(404, 'Campaign not found');
  if (['EXPIRED', 'DISABLED'].includes(campaignLifecycle(campaign))) throw httpError(400, 'This campaign is no longer accepting participation');
  const rows = await CampaignParticipation.find({ campaignId: campaign._id, sellerId: req.seller._id, productId: { $in: productIds }, status: 'PENDING' })
    .populate('productId', 'price isActive isDeleted status fulfillmentType sellingChannels').lean();
  if (!rows.length) throw httpError(404, 'No pending participation found for the selected products');
  const accepted = [], skipped = [];
  for (const row of rows) {
    const product = row.productId;
    if (!isEligibleProduct(product)) { skipped.push({ productId: product?._id, reason: 'No longer available' }); continue; }
    const conflict = await CampaignParticipation.findOne({ productId: product._id, status: 'ACCEPTED', campaignId: { $ne: campaign._id } })
      .populate('campaignId', 'isDraft isEnabled startAt endAt').lean();
    if (conflict?.campaignId && ['ACTIVE', 'SCHEDULED'].includes(campaignLifecycle(conflict.campaignId))) {
      skipped.push({ productId: product._id, reason: 'Already in another active or scheduled campaign' });
      continue;
    }
    const campaignPrice = campaignUnitPrice(product.price, campaign.discountValue);
    const updated = await CampaignParticipation.findOneAndUpdate(
      { _id: row._id, sellerId: req.seller._id, status: 'PENDING' },
      { $set: { status: 'ACCEPTED', originalPriceSnapshot: product.price, discountType: campaign.discountType || 'PERCENTAGE', discountValue: campaign.discountValue, campaignPrice, acceptedAt: new Date() }, $unset: { rejectedAt: 1, rejectionReason: 1 } },
      { returnDocument: 'after' },
    );
    if (updated) accepted.push({ productId: product._id, campaignPrice });
  }
  return ok(res, { accepted, skipped }, `${accepted.length} product(s) accepted into the campaign`);
});

/** @route PATCH /api/sellers/campaigns/:id/reject  body: { reason?, productIds? } — declines PENDING rows (all, or the selected ones). */
export const rejectCampaignParticipation = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid campaign');
  const productIds = req.body?.productIds === undefined ? null : productIdList(req.body.productIds);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : undefined;
  const result = await CampaignParticipation.updateMany(
    { campaignId: req.params.id, sellerId: req.seller._id, status: 'PENDING', ...(productIds ? { productId: { $in: productIds } } : {}) },
    { $set: { status: 'REJECTED', rejectedAt: new Date(), ...(reason ? { rejectionReason: reason } : {}) } },
  );
  return ok(res, { rejected: result.modifiedCount }, 'Campaign participation declined');
});

/**
 * @route PATCH /api/sellers/campaigns/:id/withdraw  body: { productIds }
 * Stops an accepted deal: the discount no longer applies to new carts and checkouts. Orders already placed keep the
 * price they were charged (their lines and finance snapshots are frozen).
 */
export const withdrawCampaignParticipation = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid campaign');
  const productIds = productIdList(req.body?.productIds);
  const result = await CampaignParticipation.updateMany(
    { campaignId: req.params.id, sellerId: req.seller._id, status: 'ACCEPTED', productId: { $in: productIds } },
    { $set: { status: 'REJECTED', rejectedAt: new Date(), rejectionReason: 'Withdrawn by seller' } },
  );
  return ok(res, { withdrawn: result.modifiedCount }, 'Campaign participation withdrawn');
});

/**
 * @route GET /api/admin/campaigns/participation-audit — read-only. ACCEPTED rows written by admin publication before
 * the PENDING rule (accepted in the same instant they were created, so no seller decision is recorded). Nothing is
 * changed: an operator decides per row, because some may have been agreed with the seller outside the app.
 */
export const auditAutoAcceptedParticipation = asyncHandler(async (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const page = Math.max(1, Number(req.query.page) || 1);
  const filter = { status: 'ACCEPTED', $expr: { $lt: [{ $abs: { $subtract: ['$acceptedAt', '$createdAt'] } }, 1000] } };
  const [rows, total] = await Promise.all([
    CampaignParticipation.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit)
      .populate('campaignId', 'name startAt endAt').populate('sellerId', 'businessName storeDetails.name').populate('productId', 'name price').lean(),
    CampaignParticipation.countDocuments(filter),
  ]);
  return ok(res, { rows, total, page, limit, note: 'Read-only. Accepted at publication without a recorded seller decision.' });
});
