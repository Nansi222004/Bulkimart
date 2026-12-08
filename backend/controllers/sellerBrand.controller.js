import { asyncHandler } from '../middlewares/error.middleware.js';
import { created, httpError, ok } from '../utils/response.js';
import Seller from '../models/Seller.js';
import { listSellerBrands, submitBrand, withdrawBrand, approvedBrandNames, listBrandsForAdmin, decideBrand, brandDocument } from '../services/sellerBrand.service.js';

const sellerFor = async (req) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id }).select('_id businessName storeDetails.name status').lean();
  if (!seller) throw httpError(404, 'Seller profile not found');
  return seller;
};
const sendDocument = (res, { buffer, document, brandName }, kind) => {
  res.set({
    'Content-Type': document.format === 'pdf' ? 'application/pdf' : `image/${document.format === 'jpg' ? 'jpeg' : 'png'}`,
    'Content-Disposition': `inline; filename="${String(brandName).replace(/[^a-zA-Z0-9 _-]/g, '_')}-${kind}.${document.format}"`,
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
  });
  return res.send(buffer);
};
/** Multipart: a JSON `payload` field plus the files; plain JSON is accepted too (then refused for the missing proof). */
const payloadOf = (req) => {
  if (typeof req.body?.payload !== 'string') return req.body || {};
  try { return JSON.parse(req.body.payload); } catch { throw httpError(400, 'The brand details could not be read'); }
};

// @route GET /api/sellers/brands — my brand registrations, and the approved names usable in the product form
export const getMyBrands = asyncHandler(async (req, res) => {
  const seller = await sellerFor(req);
  const [rows, approved] = await Promise.all([listSellerBrands(seller._id), approvedBrandNames(seller._id)]);
  return ok(res, { rows, approved });
});

// @route POST /api/sellers/brands (multipart: payload, proof, authorisation?)
export const registerBrand = asyncHandler(async (req, res) => {
  const seller = await sellerFor(req);
  const brand = await submitBrand({ seller, input: payloadOf(req), files: req.files || {} });
  return created(res, brand, 'Brand sent for review. You will be notified when it is approved.');
});

// @route POST /api/sellers/brands/:id/withdraw
export const withdrawMyBrand = asyncHandler(async (req, res) => ok(res, await withdrawBrand({ seller: await sellerFor(req), brandId: req.params.id }), 'Registration withdrawn'));

// @route GET /api/sellers/brands/:id/documents/:kind
export const myBrandDocument = asyncHandler(async (req, res) => {
  const seller = await sellerFor(req);
  return sendDocument(res, await brandDocument({ brandId: req.params.id, kind: req.params.kind, sellerId: seller._id }), req.params.kind);
});

// @route GET /api/admin/sellers/brands?status=&search=
export const adminListBrands = asyncHandler(async (req, res) => ok(res, await listBrandsForAdmin({ status: req.query.status || 'pending', search: req.query.search || '' })));

// @route POST /api/admin/sellers/brands/:id/decision { decision: approve | reject | revoke, note }
export const adminDecideBrand = asyncHandler(async (req, res) => {
  const brand = await decideBrand({ brandId: req.params.id, decision: req.body?.decision, note: req.body?.note, adminId: req.user._id });
  return ok(res, brand, { approved: 'Brand approved; the seller has been notified', rejected: 'Registration rejected; the seller has been notified', revoked: 'Brand revoked; the seller has been notified' }[brand.status]);
});

// @route GET /api/admin/sellers/brands/:id/documents/:kind
export const adminBrandDocument = asyncHandler(async (req, res) => sendDocument(res, await brandDocument({ brandId: req.params.id, kind: req.params.kind }), req.params.kind));
