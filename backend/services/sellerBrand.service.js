/**
 * Seller brand registration (owner decisions 2026-12-08). A seller with a trademark registers the brand with proof;
 * an admin approves it; then only sellers with an approved registration of that brand can list under it. Sellers
 * without a trademark keep "Generic / Unbranded" from the common Brand list (Category Fields).
 */
import mongoose from 'mongoose';
import SellerBrand, { brandKey } from '../models/SellerBrand.js';
import { httpError } from '../utils/response.js';
import { storeServiceFiles, removeServiceFiles, readServiceFile } from './serviceStorage.service.js';
import { notifyAllAdmins, notifySeller, NOTIFICATION_EVENT } from './notification.service.js';

const text = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');
const GENERIC = new Set(['generic', 'unbranded', 'generic / unbranded', 'generic/unbranded', 'no brand', 'none', 'na', 'n/a', 'local']);
const STATUSES = ['pending', 'approved', 'rejected', 'revoked', 'withdrawn'];

/** What a seller or admin sees of a registration (the private file ids and hashes stay on the server). */
export const brandView = (b) => {
  if (!b) return b;
  const doc = (d) => (d ? { name: d.name, format: d.format, sizeBytes: d.sizeBytes, uploadedAt: d.uploadedAt } : undefined);
  const { documents, nameKey, ...rest } = b.toObject ? b.toObject() : b;
  return { ...rest, documents: { proof: doc(documents?.proof), authorisation: doc(documents?.authorisation) } };
};

/** The approved brand names of one seller, for the product form's Brand list. */
export async function approvedBrandNames(sellerId) {
  if (!sellerId) return [];
  const rows = await SellerBrand.find({ sellerId, status: 'approved' }).select('name').sort({ name: 1 }).lean();
  return rows.map((r) => r.name);
}

/**
 * The category fields with the seller's own approved brands added to the "brand" dropdown. The value stored on
 * the product is the brand name, so product pages, search and invoices show it even if the brand is revoked later.
 * Another seller's brand is never added, so it is refused as "Choose a valid Brand".
 */
export async function withSellerBrands(fields, sellerId) {
  if (!sellerId || !fields?.some((f) => f.code === 'brand' && f.fieldType === 'select')) return fields;
  const names = await approvedBrandNames(sellerId);
  if (!names.length) return fields;
  return fields.map((f) => {
    if (f.code !== 'brand' || f.fieldType !== 'select') return f;
    const taken = new Set((f.options || []).map((o) => String(o.value).toLowerCase()));
    const own = names.filter((n) => !taken.has(n.toLowerCase())).map((n, i) => ({ value: n, label: n, isActive: true, sortOrder: -1000 + i, sellerBrand: true }));
    return { ...f, options: [...own, ...(f.options || [])] };
  });
}

/**
 * A brand typed as free text (categories without a Brand dropdown) must not be another seller's registered brand.
 * The seller's own approved brands and unregistered names are allowed.
 */
export async function assertBrandNameAllowed(sellerId, brandName) {
  const key = brandKey(brandName);
  if (!key || GENERIC.has(key)) return;
  const owners = await SellerBrand.find({ nameKey: key, status: 'approved' }).select('sellerId').lean();
  if (owners.length && !owners.some((o) => String(o.sellerId) === String(sellerId))) {
    throw httpError(403, `“${text(brandName, 60)}” is a registered brand of another seller. Choose your own brand, or register it with your trademark proof under Brands.`, { code: 'BRAND_NOT_YOURS' });
  }
}

/* ------------------------------------------------------------------ seller ------------------------------------- */

export async function listSellerBrands(sellerId) {
  const rows = await SellerBrand.find({ sellerId }).sort({ createdAt: -1 }).lean();
  return rows.map(brandView);
}

/**
 * Register a brand. `files.proof` (certificate or application receipt) is required; `files.authorisation` is
 * required when the seller is not the trademark owner. Files go to private storage before the record is written
 * and are removed again if the write fails.
 */
export async function submitBrand({ seller, input = {}, files = {} }) {
  const name = text(input.name, 60).replace(/\s+/g, ' ');
  const key = brandKey(name);
  if (name.length < 2) throw httpError(400, 'Enter the brand name (at least 2 characters)');
  if (GENERIC.has(key)) throw httpError(400, 'Choose “Generic / Unbranded” in the product form for products without a brand; it does not need registering');
  const relation = input.relation === 'authorised' ? 'authorised' : input.relation === 'owner' ? 'owner' : null;
  if (!relation) throw httpError(400, 'Say whether you own the trademark or are authorised by the owner');
  const trademarkStatus = ['registered', 'applied'].includes(input.trademarkStatus) ? input.trademarkStatus : null;
  if (!trademarkStatus) throw httpError(400, 'Say whether the trademark is registered (®) or applied for (TM)');
  const trademarkNumber = text(input.trademarkNumber, 30);
  if (!/^[A-Za-z0-9/-]{4,30}$/.test(trademarkNumber)) throw httpError(400, `Enter the trademark ${trademarkStatus === 'applied' ? 'application' : 'registration'} number (4–30 letters or digits)`);
  const cls = input.trademarkClass === undefined || input.trademarkClass === '' || input.trademarkClass === null ? undefined : Number(input.trademarkClass);
  if (cls !== undefined && !(Number.isInteger(cls) && cls >= 1 && cls <= 45)) throw httpError(400, 'Trademark class must be a number from 1 to 45');
  const holderName = text(input.holderName, 120);
  if (holderName.length < 2) throw httpError(400, 'Enter the trademark holder’s name as written on the certificate or application');
  const proof = files.proof?.[0] || files.proof;
  const authorisation = files.authorisation?.[0] || files.authorisation;
  if (!proof?.buffer) throw httpError(400, `Attach the trademark ${trademarkStatus === 'applied' ? 'application receipt' : 'registration certificate'} (PDF, JPG or PNG, up to 5 MB)`);
  if (relation === 'authorised' && !authorisation?.buffer) throw httpError(400, 'Attach the authorisation letter from the trademark owner (PDF, JPG or PNG, up to 5 MB)');
  if (await SellerBrand.exists({ sellerId: seller._id, nameKey: key, status: { $in: ['pending', 'approved'] } })) {
    throw httpError(409, `You have already registered “${name}”. Check its status under My brands.`, { code: 'BRAND_DUPLICATE' });
  }

  const stored = await storeServiceFiles([proof, ...(relation === 'authorised' ? [authorisation] : [])], 'seller_brand_document');
  const docRef = (s) => ({ fileId: s.fileId, name: s.name, format: s.format, sizeBytes: s.sizeBytes, sha256: s.sha256, uploadedAt: s.uploadedAt });
  let created;
  try {
    created = await SellerBrand.create({
      sellerId: seller._id, name, nameKey: key, relation, trademarkStatus, trademarkNumber, trademarkClass: cls, holderName, note: text(input.note, 500) || undefined,
      documents: { proof: docRef(stored[0]), ...(stored[1] ? { authorisation: docRef(stored[1]) } : {}) },
      history: [{ status: 'pending', actorType: 'seller', actorId: seller._id, note: 'Submitted' }],
    });
  } catch (error) {
    await removeServiceFiles(stored).catch(() => {});
    if (error?.code === 11000) throw httpError(409, `You have already registered “${name}”. Check its status under My brands.`, { code: 'BRAND_DUPLICATE' });
    throw error;
  }
  const others = await SellerBrand.countDocuments({ nameKey: key, status: 'approved', sellerId: { $ne: seller._id } });
  try {
    await notifyAllAdmins({ event: NOTIFICATION_EVENT.SYSTEM, title: 'Brand registration to review',
      message: `${seller.storeDetails?.name || seller.businessName || 'A seller'} registered the brand “${name}”${others ? ` (already approved for ${others} other seller${others === 1 ? '' : 's'})` : ''}. Check the trademark proof and approve or reject it.`,
      route: '/admin/seller-brands', metadata: { sellerBrandId: String(created._id) } });
  } catch (e) { console.error('[NOTIFICATION] brand registration:', e.message); }
  return brandView(created);
}

/** A pending registration can be withdrawn by the seller (for example to correct it and submit again). */
export async function withdrawBrand({ seller, brandId }) {
  if (!mongoose.isValidObjectId(brandId)) throw httpError(400, 'Invalid brand');
  const updated = await SellerBrand.findOneAndUpdate({ _id: brandId, sellerId: seller._id, status: 'pending' },
    { $set: { status: 'withdrawn' }, $push: { history: { status: 'withdrawn', actorType: 'seller', actorId: seller._id, note: 'Withdrawn by the seller' } } }, { new: true }).lean();
  if (!updated) throw httpError(409, 'Only a registration waiting for review can be withdrawn');
  return brandView(updated);
}

/* ------------------------------------------------------------------ admin -------------------------------------- */

export async function listBrandsForAdmin({ status = 'pending', search = '' } = {}) {
  const filter = {};
  if (status && status !== 'all') {
    if (!STATUSES.includes(status)) throw httpError(400, 'Unknown status');
    filter.status = status;
  }
  const q = text(search, 60);
  if (q) filter.nameKey = { $regex: brandKey(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') };
  const rows = await SellerBrand.find(filter).sort({ status: 1, createdAt: -1 }).limit(300)
    .populate('sellerId', 'businessName storeDetails.name').populate('reviewedBy', 'name').lean();
  // Other sellers approved for the same brand name, so the reviewer sees an exclusive-brand clash at once.
  const keys = [...new Set(rows.map((r) => r.nameKey))];
  const approved = await SellerBrand.find({ nameKey: { $in: keys }, status: 'approved' }).select('nameKey sellerId').populate('sellerId', 'businessName storeDetails.name').lean();
  const counts = await SellerBrand.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]);
  return {
    rows: rows.map((r) => ({
      ...brandView(r),
      seller: r.sellerId ? { _id: r.sellerId._id, name: r.sellerId.storeDetails?.name || r.sellerId.businessName || 'Seller' } : null,
      sellerId: r.sellerId?._id || r.sellerId,
      alsoApprovedFor: approved.filter((a) => a.nameKey === r.nameKey && String(a.sellerId?._id || a.sellerId) !== String(r.sellerId?._id || r.sellerId))
        .map((a) => a.sellerId?.storeDetails?.name || a.sellerId?.businessName || 'Seller'),
    })),
    counts: Object.fromEntries(counts.map((c) => [c._id, c.n])),
  };
}

/** approve (pending), reject (pending) or revoke (approved). A reason is required to reject or revoke. */
export async function decideBrand({ brandId, decision, note, adminId }) {
  if (!mongoose.isValidObjectId(brandId)) throw httpError(400, 'Invalid brand');
  const from = { approve: 'pending', reject: 'pending', revoke: 'approved' }[decision];
  if (!from) throw httpError(400, 'Choose approve, reject or revoke');
  const reason = text(note, 500);
  if (decision !== 'approve' && reason.length < 5) throw httpError(400, `Give the seller a reason to ${decision} (at least 5 characters)`);
  const status = { approve: 'approved', reject: 'rejected', revoke: 'revoked' }[decision];
  const updated = await SellerBrand.findOneAndUpdate({ _id: brandId, status: from }, {
    $set: { status, reviewNote: reason || undefined, reviewedBy: adminId, reviewedAt: new Date() },
    $push: { history: { status, actorType: 'admin', actorId: adminId, note: reason || 'Approved' } },
  }, { new: true }).lean();
  if (!updated) throw httpError(409, decision === 'revoke' ? 'Only an approved brand can be revoked' : 'This registration was already reviewed; reload the list');
  try {
    await notifySeller(updated.sellerId, { event: NOTIFICATION_EVENT.SYSTEM, route: '/seller/brands',
      title: { approve: 'Brand approved', reject: 'Brand registration not approved', revoke: 'Brand approval withdrawn' }[decision],
      message: decision === 'approve' ? `“${updated.name}” is approved. You can now choose it as the Brand when you add a product.`
        : decision === 'reject' ? `“${updated.name}” was not approved: ${reason}. You can register it again with the correct proof.`
          : `“${updated.name}” can no longer be used for new products: ${reason}.` });
  } catch (e) { console.error('[NOTIFICATION] brand decision:', e.message); }
  return brandView(updated);
}

/** A proof or authorisation file: the owning seller (sellerId given) or an admin. */
export async function brandDocument({ brandId, kind, sellerId }) {
  if (!mongoose.isValidObjectId(brandId)) throw httpError(400, 'Invalid brand');
  if (!['proof', 'authorisation'].includes(kind)) throw httpError(400, 'Unknown document');
  const doc = await SellerBrand.findOne({ _id: brandId, ...(sellerId ? { sellerId } : {}) }).select(`documents.${kind} name`).lean();
  const file = doc?.documents?.[kind];
  if (!file?.fileId) throw httpError(404, 'Document not found');
  return { buffer: await readServiceFile(file), document: file, brandName: doc.name };
}

/** Name keys of brands approved for other sellers but not for this one (bulk upload checks typed brands against it). */
export async function blockedBrandKeysFor(sellerId) {
  const rows = await SellerBrand.find({ status: 'approved' }).select('nameKey sellerId').lean();
  const own = new Set(rows.filter((r) => String(r.sellerId) === String(sellerId)).map((r) => r.nameKey));
  return new Set(rows.filter((r) => !own.has(r.nameKey)).map((r) => r.nameKey));
}
