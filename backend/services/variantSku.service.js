import Product from '../models/Product.js';
import { httpError } from '../utils/response.js';

/** Seller-entered SKU: letters, digits, space, dot, underscore, slash and hyphen; at most 40 characters. */
const SKU_RX = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,39}$/;
export const isValidSku = (sku) => SKU_RX.test(sku);
export const SKU_RULE = 'can use letters, numbers, space, dot, / - and _ only (up to 40 characters)';

/** Which of these SKU IDs the seller's other (not deleted) products already use: Map(sku → product name). */
export async function findUsedSkus(skus, { sellerId, productId = null } = {}) {
  const used = new Map();
  if (!sellerId || !skus.length) return used;
  const products = await Product.find({ sellerId, ...(productId ? { _id: { $ne: productId } } : {}), isDeleted: { $ne: true }, $or: [{ 'variants.sku': { $in: skus } }, { sku: { $in: skus } }] })
    .select('name sku variants.sku').lean();
  for (const product of products) {
    const own = new Set([product.sku, ...(product.variants || []).map((v) => v.sku)]);
    for (const sku of skus) if (own.has(sku) && !used.has(sku)) used.set(sku, product.name);
  }
  return used;
}

/**
 * Checks the SKU IDs a seller typed on the variants and returns the variants ready to save.
 *  - `sku` not sent for a saved variant: its current SKU is kept (older apps never send it).
 *  - `sku` empty: Product.js assigns one automatically.
 *  - a new or changed SKU must be well formed, and unique in this product and the seller's other products.
 */
export async function applyVariantSkus(variants, { sellerId, productId = null, existing = [] } = {}) {
  const saved = new Map(existing.filter((v) => v._id).map((v) => [String(v._id), v.sku]));
  const changed = new Set();
  const out = variants.map((variant, i) => {
    const { sku: raw, ...rest } = variant;
    const current = variant._id ? saved.get(String(variant._id)) : undefined;
    if (raw === undefined) return current ? { ...rest, sku: current } : rest;
    const sku = String(raw ?? '').trim();
    if (!sku) return rest;
    if (sku !== current) {
      if (!isValidSku(sku)) throw httpError(400, `"${variant.name || `Variant ${i + 1}`}" SKU ID ${SKU_RULE}`);
      changed.add(sku);
    }
    return { ...rest, sku };
  });
  if (!changed.size) return out;
  for (const sku of changed) {
    if (out.filter((v) => v.sku && v.sku.toLowerCase() === sku.toLowerCase()).length > 1) throw httpError(400, `SKU ID "${sku}" is used on more than one variant. Each variant needs its own SKU ID`);
  }
  const [used, name] = (await findUsedSkus([...changed], { sellerId, productId })).entries().next().value || [];
  if (used) throw httpError(409, `SKU ID "${used}" is already used on your product "${name}"`);
  return out;
}
