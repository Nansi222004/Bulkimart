import Category from '../models/Category.js';
import { httpError } from '../utils/response.js';
import { PRODUCT_GST_RATES, validateProductGstInput } from './productGst.service.js';

/**
 * Which GST rate a product is created with (QA #16, owner decision 2026-12-09):
 *   1. the rate the seller chose for this product;
 *   2. otherwise the default GST rate Admin set on its category (the nearest one: subcategory, then its parents,
 *      then the main category and its parents) — Admin → Category Fields;
 *   3. otherwise the product is refused. It is never saved as 0% just because nothing was chosen.
 * The product records where its rate came from (gstRateSource). Existing products are never changed.
 */
const MAX_DEPTH = 6;

export async function categoryDefaultGstRate(...categoryIds) {
  for (const start of categoryIds.filter(Boolean)) {
    let id = start;
    for (let depth = 0; id && depth < MAX_DEPTH; depth += 1) {
      const category = await Category.findById(id).select('name parent defaultGstRate').lean();
      if (!category) break;
      if (PRODUCT_GST_RATES.includes(category.defaultGstRate)) {
        return { gstRate: category.defaultGstRate, categoryId: String(category._id), categoryName: category.name };
      }
      id = category.parent;
    }
  }
  return null;
}

const chosen = (rate) => rate !== undefined && rate !== null && String(rate).trim() !== '';

export const MISSING_GST_MESSAGE = 'Select the product GST rate: this category has no default GST rate';

export async function resolveNewProductGst({ gstRate, gstPriceType = 'inclusive', fulfillmentType = 'physical', category, subCategory }) {
  if (fulfillmentType === 'digital' || chosen(gstRate)) {
    return { ...validateProductGstInput({ gstRate: chosen(gstRate) ? gstRate : 0, gstPriceType, fulfillmentType }), gstRateSource: 'seller' };
  }
  const fallback = await categoryDefaultGstRate(subCategory, category);
  if (!fallback) throw httpError(400, MISSING_GST_MESSAGE);
  return { ...validateProductGstInput({ gstRate: fallback.gstRate, gstPriceType, fulfillmentType }), gstRateSource: 'category_default' };
}
