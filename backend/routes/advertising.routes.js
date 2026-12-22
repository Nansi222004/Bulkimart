import express from 'express';
import rateLimit from 'express-rate-limit';
import PromotionPackage from '../models/PromotionPackage.js';
import SellerPromotion from '../models/SellerPromotion.js';
import Product from '../models/Product.js';
import Category from '../models/Category.js';
import { channelVisibility } from '../utils/productChannels.js';
import { advertisingChannel, advertisingId } from '../services/advertisingEligibility.service.js';
import { protect, requireAdmin } from '../middlewares/auth.middleware.js';
import { requireApprovedSeller } from '../middlewares/vendor.middleware.js';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, created, paginated, httpError } from '../utils/response.js';
import { advertisingCapabilities, advertisingPermission, requireAdvertisingManagement, advertisingUnavailable } from '../services/advertisingPolicy.service.js';
import { advertisingCampaign, campaignDTO, createAdvertisingCampaign, changeAdvertisingCampaign, requestAdvertisingPayment, listAdvertisingCampaigns, campaignViews, packageDTO, saveAdvertisingPackage, advertisingPagination } from '../services/advertising.service.js';
import * as billing from '../services/advertisingBilling.service.js';
import { advertisingEventSummary, campaignRun } from '../services/advertisingTelemetry.service.js';
import { assertRecordAccess, getRecordScopeContext } from '../services/recordAccess.service.js';
import { assertDirectDeleteAllowed, executeDirectSoftDelete } from '../services/recordDeleteApproval.service.js';
import { diffAuditFields, recordDomainAudit } from '../services/auditDiff.service.js';

export function advertisingRouter(admin = false) {
  const router = express.Router();
  router.use(protect);
  if (admin) router.use(requireAdmin, advertisingPermission('advertising_review', 'advertising_configure', 'advertising_finance', 'advertising_reconcile','advertising_refund'));
  else router.use((req, _res, next) => {
    if (req.userType !== 'user' || !req.user.roles?.includes('seller') || (req.tokenRole !== undefined && req.tokenRole !== 'seller')) throw httpError(403, 'An authenticated seller portal session is required');
    next();
  }, requireApprovedSeller);
  router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  const mutationLimit=rateLimit({windowMs:60000,limit:60,standardHeaders:'draft-7',legacyHeaders:false,
    message:{success:false,data:null,message:'Too many advertising changes',meta:{}}});
  router.use((req,res,next)=>req.method==='GET'?next():mutationLimit(req,res,next));
  router.get('/capabilities', (req, res) => ok(res, { ...advertisingCapabilities(), permissions: admin
    ? ['advertising_review', 'advertising_configure', 'advertising_finance', 'advertising_reconcile','advertising_refund'].filter(p => req.user.role === 'superAdmin' || req.user.permissions?.includes(p)) : [] }));
  // Financial evidence/reconciliation stays reachable after new sales are disabled.
  const financeRead=admin?[advertisingPermission('advertising_finance','advertising_reconcile','advertising_refund')]:[];
  const guardCampaignAccess = admin ? [asyncHandler(async (req, _res, next) => { await assertRecordAccess(req, 'advertising', req.params.id); next(); })] : [];
  router.get('/campaigns/:id/billing',...financeRead,...guardCampaignAccess,asyncHandler(async(req,res)=>ok(res,await billing.advertisingBillingStatus(req.params.id,admin?undefined:req.seller._id))));
  router.get('/campaigns/:id/analytics',...(admin?[advertisingPermission('advertising_review')]:[]),...guardCampaignAccess,asyncHandler(async(req,res)=>{
    const c=await advertisingCampaign(req.params.id,admin?undefined:req.seller._id);
    return ok(res,await advertisingEventSummary(c._id,req.query.from,req.query.to,campaignRun(c)));
  }));
  if(admin){
    router.post('/campaigns/:id/refund',advertisingPermission('advertising_refund'),...guardCampaignAccess,asyncHandler(async(req,res)=>ok(res,await billing.requestAdvertisingRefund(req.params.id,req.user._id,req.body))));
    router.get('/finance',...financeRead,asyncHandler(async(req,res)=>ok(res,await billing.advertisingFinanceReport(req.query))));
    router.get('/reconciliation',advertisingPermission('advertising_reconcile'),asyncHandler(async(req,res)=>ok(res,await billing.advertisingFinanceReport(req.query))));
    router.post('/campaigns/:id/reconcile',advertisingPermission('advertising_reconcile'),...guardCampaignAccess,asyncHandler(async(req,res)=>ok(res,await billing.reconcileAdvertisingPayment(req.params.id,req.user._id,req.body))));
    router.post('/campaigns/:id/refund-reconcile',advertisingPermission('advertising_reconcile'),...guardCampaignAccess,asyncHandler(async(req,res)=>ok(res,await billing.reconcileAdvertisingRefund(req.params.id,req.user._id,req.body))));
  }
  router.use(requireAdvertisingManagement);
  const scope = req => admin ? undefined : req.seller._id;
  const review = admin ? [advertisingPermission('advertising_review')] : [];
  const config = admin ? [advertisingPermission('advertising_configure')] : [];
  router.get('/campaigns', ...review, asyncHandler(async (req, res) => {
    const adScope = admin ? await getRecordScopeContext(req, 'advertising') : { scope: 'all' };
    if (adScope.scope === 'none' || (adScope.scope !== 'all' && !adScope.allowedIds?.length)) {
      return paginated(res, [], { page: Number(req.query.page) || 1, limit: Number(req.query.limit) || 20, total: 0 });
    }
    const { rows, ...meta } = await listAdvertisingCampaigns(scope(req), req.query, {
      allowedCampaignIds: adScope.scope === 'all' ? undefined : adScope.allowedIds,
    });
    return paginated(res, rows, meta);
  }));
  router.get('/campaigns/:id', ...review, ...guardCampaignAccess, asyncHandler(async (req, res) => {
    const row = await advertisingCampaign(req.params.id, scope(req));
    return ok(res, (await campaignViews([row], { admin }))[0]);
  }));
  router.get('/packages', ...config, asyncHandler(async (req, res) => {
    const { page, limit, skip } = advertisingPagination(req.query);
    const filter = { advertisingVersion: 2, isDeleted: { $ne: true }, ...(!admin ? { isActive: true, 'advertising.archivedAt': null } : {}) };
    const [rows, total] = await Promise.all([PromotionPackage.find(filter).sort({ _id: -1 }).skip(skip).limit(limit), PromotionPackage.countDocuments(filter)]);
    return paginated(res, rows.map(packageDTO), { page, limit, total });
  }));
  router.get('/packages/:id', ...config, asyncHandler(async (req, res) => {
    const row = await PromotionPackage.findOne({ _id: advertisingId(req.params.id), advertisingVersion: 2, isDeleted: { $ne: true },
      ...(!admin ? { isActive: true, 'advertising.archivedAt': null } : {}) });
    if (!row) throw httpError(404, 'Advertising package not found');
    return ok(res, packageDTO(row));
  }));
  // Rate limits are an additional process-local control, never a financial lock.
  if (admin) {
    const AD_PKG_FIELDS = ['name', 'module', 'durationDays', 'amountPaise', 'placement', 'maxProducts', 'isActive'];
    const AD_CAMP_FIELDS = ['title', 'module', 'status', 'advertising.review', 'advertising.funding', 'advertising.delivery', 'advertising.amountPaise'];
    const auditCampaignOp = async (req, opAction, fn) => {
      const before = await SellerPromotion.findById(req.params.id).select('title module status advertising.review advertising.funding advertising.delivery advertising.amountPaise').lean();
      try {
        const result = await fn();
        const after = await SellerPromotion.findById(req.params.id).select('title module status advertising.review advertising.funding advertising.delivery advertising.amountPaise').lean();
        const diff = diffAuditFields(before, after, AD_CAMP_FIELDS);
        await recordDomainAudit({
          req, module: 'advertising', action: opAction, recordType: 'advertising_campaign',
          recordId: req.params.id, recordName: after?.title || before?.title || String(req.params.id),
          before: diff.before, after: diff.after,
          reason: req.body?.reason,
          detail: `${opAction} for advertising campaign ${after?.title || req.params.id}`,
        });
        return result;
      } catch (err) {
        await recordDomainAudit({
          req, module: 'advertising', action: `${opAction}_failed`, recordType: 'advertising_campaign',
          recordId: req.params.id, recordName: before?.title || String(req.params.id),
          before: before ? { status: before.status, review: before.advertising?.review, funding: before.advertising?.funding } : undefined,
          outcome: 'failed', status: err?.status || 500, errorMessage: err?.message,
          reason: req.body?.reason, detail: `Failed ${opAction} for advertising campaign ${req.params.id}`,
        });
        throw err;
      }
    };
    router.post('/campaigns/:id/request-payment', advertisingPermission('advertising_review'), ...guardCampaignAccess, asyncHandler(async (req, res) => ok(res, await auditCampaignOp(req, 'advertising.payment_requested', () => requestAdvertisingPayment(req.params.id, req.body)))));
    router.post('/campaigns/:id/billing-authorize', advertisingPermission('advertising_finance'), ...guardCampaignAccess, asyncHandler(async (req, res) => ok(res, await auditCampaignOp(req, 'advertising.billing_authorized', () => billing.authorizeAdvertisingBilling(req.params.id, req.user._id, req.body)))));
    router.post('/campaigns/:id/recognize', advertisingPermission('advertising_finance'), ...guardCampaignAccess, asyncHandler(async (req, res) => ok(res, await auditCampaignOp(req, 'advertising.revenue_recognized', () => billing.recognizeAdvertisingRevenue(req.params.id, req.user._id, req.body)))));
    router.post('/campaigns/:id/cancel', advertisingPermission('advertising_review'), ...guardCampaignAccess, asyncHandler(async (req, res) => ok(res, await auditCampaignOp(req, 'advertising.campaign_cancelled', () => billing.cancelAdvertisingCampaign(req.params.id, undefined, req.user._id, req.body)))));
    router.post('/packages', ...config, asyncHandler(async (req, res) => {
      const dto = await saveAdvertisingPackage(req.user._id, req.body);
      await recordDomainAudit({
        req, module: 'advertising', action: 'advertising.package_created', recordType: 'advertising_package',
        recordId: dto.id, recordName: dto.name, before: null, after: dto, allowedFields: AD_PKG_FIELDS,
        detail: `Created advertising package "${dto.name}"`,
      });
      return created(res, dto);
    }));
    router.patch('/packages/:id', ...config, asyncHandler(async (req, res) => {
      const before = await PromotionPackage.findOne({ _id: advertisingId(req.params.id), advertisingVersion: 2 });
      const dto = await saveAdvertisingPackage(req.user._id, req.body, req.params.id);
      const diff = diffAuditFields(before ? packageDTO(before) : null, dto, AD_PKG_FIELDS);
      await recordDomainAudit({
        req, module: 'advertising', action: 'advertising.package_updated', recordType: 'advertising_package',
        recordId: dto.id, recordName: dto.name, before: diff.before, after: diff.after,
        detail: `Updated advertising package "${dto.name}"`,
      });
      return ok(res, dto);
    }));
    router.delete('/packages/:id', ...config, asyncHandler(async (req, res) => {
      const row = await PromotionPackage.findOne({ _id: advertisingId(req.params.id), advertisingVersion: 2 });
      if (!row) throw httpError(404, 'Advertising package not found');
      const gate = await assertDirectDeleteAllowed({ recordType: 'advertising_package', recordId: row._id, req, recordName: row.name });
      const out = await executeDirectSoftDelete({ recordType: 'advertising_package', recordId: row._id, req, gate });
      return ok(res, out, 'Advertising package moved to Recycle Bin.');
    }));
    for (const action of ['approve', 'request-changes', 'reject', 'suspend', 'pilot']) router.post(`/campaigns/:id/${action}`, ...review, ...guardCampaignAccess, asyncHandler(async (req, res) => ok(res, await auditCampaignOp(req, `advertising.campaign_${action.replace(/-/g, '_')}`, () => changeAdvertisingCampaign({ id: req.params.id, actorId: req.user._id, admin: true, input: req.body, action })))));
  } else {
    router.post('/payment-verification',asyncHandler(async(req,res)=>{
      if(!advertisingCapabilities().paymentsEnabled)advertisingUnavailable();
      const campaignId=advertisingId(req.body?.orderId);
      await advertisingCampaign(campaignId,req.seller._id);
      return ok(res,await billing.verifyAdvertisingPayment(campaignId,req.seller._id,req.body));
    }));
    router.post('/campaigns/:id/cancel',asyncHandler(async(req,res)=>ok(res,await billing.cancelAdvertisingCampaign(req.params.id,req.seller._id,req.user._id,req.body))));
    router.get('/products', asyncHandler(async (req, res) => {
      const { page, limit, skip } = advertisingPagination(req.query);
      const channel = advertisingChannel(req.query.module);
      const filter = { sellerId: req.seller._id, isDeleted: false, $and: [channelVisibility(channel), { $or: [{ type: channel }, { channels: { $elemMatch: { type: channel, isActive: { $ne: false } } } }] }] };
      // Optional search by name or SKU, and a category filter matching the category rule of campaigns.
      if (req.query.q !== undefined) {
        if (typeof req.query.q !== 'string' || req.query.q.length > 100) throw httpError(400, 'Invalid product search');
        const words = req.query.q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (words) filter.$and.push({ $or: [{ name: { $regex: words, $options: 'i' } }, { sku: { $regex: words, $options: 'i' } }] });
      }
      if (req.query.category !== undefined && String(req.query.category).trim() !== '') {
        const category = advertisingId(req.query.category);
        filter.$and.push({ $or: [{ type: channel, $or: [{ category }, { subCategory: category }] }, { channels: { $elemMatch: { type: channel, isActive: { $ne: false }, $or: [{ category }, { subCategory: category }] } } }] });
      }
      const [rows, total, storefrontCategories] = await Promise.all([Product.find(filter).select('name images sku price stock variants category subCategory channels type status isActive fulfillmentType')
        .sort({ _id: -1 }).skip(skip).limit(limit).lean(), Product.countDocuments(filter),
        Category.find({ type: channel, isDeleted: { $ne: true } }).select('name parent isActive type').lean()]);
      const categoryById = new Map(storefrontCategories.map(c => [String(c._id), c]));
      // A campaign category must be on, with every parent on, in this storefront: the same check the
      // server makes when the campaign is saved, so the screens never offer a category it refuses.
      const usable = id => {
        let c = categoryById.get(String(id));
        for (const seen = new Set(); c; c = categoryById.get(String(c.parent))) {
          if (c.isActive === false || seen.has(String(c._id)) || seen.size >= 20) return false;
          seen.add(String(c._id));
          if (!c.parent) return true;
        }
        return false;
      };
      const placements = p => [...(p.type === channel ? [p] : []), ...(p.channels || []).filter(c => c.type === channel && c.isActive !== false)];
      // Every category a campaign may use for this product (its category or sub-category in this
      // storefront), most specific first, each with its parent so the seller can merge groups.
      const adCategories = p => {
        const seen = new Map();
        for (const { category, subCategory } of placements(p)) for (const id of [subCategory, category]) if (id && !seen.has(String(id)) && usable(id)) {
          const c = categoryById.get(String(id)), parent = c.parent ? categoryById.get(String(c.parent)) : null;
          seen.set(String(id), { id: c._id, name: c.name, parentId: c.parent || null, parentName: parent?.name || '' });
        }
        return [...seen.values()];
      };
      // Campaigns in a storefront the store has not switched on are refused when saved, so say so here.
      const storefrontOn = (req.seller.salesChannels || []).includes(channel);
      const data = rows.map(p => {
        const hasStock = p.variants?.length ? p.variants.some(v => Number(v.stock) > 0) : Number(p.stock) > 0;
        const cats = adCategories(p);
        return {
          id: p._id, name: p.name, image: p.images?.[0], sku: p.sku,
          eligible: storefrontOn && p.status === 'approved' && p.isActive && p.fulfillmentType !== 'digital' && hasStock && cats.length > 0,
          reason: !storefrontOn ? `Turn on ${channel === 'grocery' ? 'Quick Commerce' : 'Shop All'} for your store first` : p.status !== 'approved' ? 'Product is not approved' : !p.isActive ? 'Product is inactive' : p.fulfillmentType === 'digital' ? 'Digital ads are outside this release' : !hasStock ? 'Out of stock' : !cats.length ? 'Its category is turned off' : '',
          categories: placements(p).map(c => categoryById.get(String(c.category))).filter(c => c && usable(c._id)).map(c => ({ id: c._id, name: c.name })),
          adCategories: cats,
          variants: (p.variants?.length ? p.variants : [{ name: 'Standard', price: p.price, stock: p.stock }]).map(v => ({ id: v._id, name: v.name, price: v.price, stock: v.stock })),
        };
      });
      return paginated(res, data, { page, limit, total });
    }));
    router.post('/campaigns', asyncHandler(async (req, res) => created(res, await createAdvertisingCampaign(req.seller._id, req.user._id, req.body))));
    router.patch('/campaigns/:id', asyncHandler(async (req, res) => ok(res, await changeAdvertisingCampaign({ id: req.params.id, sellerId: req.seller._id, actorId: req.user._id, input: req.body, action: 'edit' }))));
    router.post('/campaigns/:id/submit', asyncHandler(async (req, res) => ok(res, await changeAdvertisingCampaign({ id: req.params.id, sellerId: req.seller._id, actorId: req.user._id, input: req.body, action: 'submit' }))));
    router.post('/campaigns/:id/actions', asyncHandler(async (req, res) => {
      if (Object.keys(req.body).some(k => !['action', 'version', 'reason'].includes(k))) throw httpError(400, 'Unsupported advertising fields');
      const { action, ...input } = req.body;
      if (action !== 'cancel') {
        await advertisingCampaign(req.params.id, scope(req));
        if (['pause', 'resume', 'renew'].includes(action)) advertisingUnavailable();
        throw httpError(400, 'Unsupported campaign action');
      }
      return ok(res, await changeAdvertisingCampaign({ id: req.params.id, sellerId: req.seller._id, actorId: req.user._id, input, action }));
    }));
    router.post('/campaigns/:id/payment-attempts',asyncHandler(async(req,res)=>{
      await advertisingCampaign(req.params.id,req.seller._id);
      return ok(res,await billing.initiateAdvertisingPayment(req.params.id,req.seller._id,req.user._id,req.body));
    }));
    router.post('/campaigns/:id/payment-verification',asyncHandler(async(req,res)=>{
      await advertisingCampaign(req.params.id,req.seller._id);
      if(!advertisingCapabilities().paymentsEnabled)advertisingUnavailable();
      return ok(res,await billing.verifyAdvertisingPayment(req.params.id,req.seller._id,req.body));
    }));
  }
  return router;
}
