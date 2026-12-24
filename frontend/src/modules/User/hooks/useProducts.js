import { useEffect, useState } from 'react';
import { apiUrl } from '../../../utils/api';
import { boundedFetch } from '../../../utils/portalRequests';

const catalogRequests = new Map();
/** Forget the short-lived shared catalog responses, so the next read goes to the server (pull-down refresh). */
export const clearCatalogCache = () => catalogRequests.clear();
// Share identical public catalog requests across merchandising sections.
export async function readCatalogPage(url, fresh = false) {
  const existing = catalogRequests.get(url);
  if (existing && (!fresh || !existing.done) && (!existing.done || existing.until > Date.now())) return existing.promise;
  const entry = { done: false, until: 0 };
  entry.promise = boundedFetch(url).then(async res => {
    const body = await res.json();
    if (!res.ok) throw new Error(body.message || `Products unavailable (${res.status})`);
    const rows = body.products || body.data;
    if (!Array.isArray(rows)) throw new Error('Products returned an invalid response');
    const items = rows.map(normalizeProduct);
    entry.done = true; entry.until = Date.now() + 15000;
    return {
      products: items,
      total: Number(body.total ?? body.meta?.total ?? items.length),
      page: Number(body.page ?? body.meta?.page ?? 1),
      limit: Number(body.limit ?? body.meta?.limit ?? items.length),
    };
  }).catch(error => { if (catalogRequests.get(url) === entry) catalogRequests.delete(url); throw error; });
  catalogRequests.set(url, entry);
  if (catalogRequests.size > 50) catalogRequests.delete(catalogRequests.keys().next().value);
  return entry.promise;
}

export async function readCatalog(url, fresh = false) {
  const { products } = await readCatalogPage(url, fresh);
  return products;
}

/**
 * Real product data for the customer app.
 *
 * The landing-page sections used to render hardcoded demo arrays from
 * constants/index.js. They now read live listings, so a section is empty until a
 * seller actually publishes into it — which is the honest behaviour.
 *
 * The API shape differs from the old mock shape, so results are normalised once
 * here and every section keeps rendering the same fields it always did.
 */

/** API product → the shape the existing cards expect. */
export const normalizeProduct = (p) => {
  if (!p) return null;
  const rawVariants = Array.isArray(p.variants) ? p.variants : Array.isArray(p.raw?.variants) ? p.raw.variants : [];
  // A live campaign deal (sent by the server with the listing) is the price the cart charges, so every card shows it,
  // struck against the seller's own price (QA #1, #2, #23). listPrice/listMrp keep the seller's figures for the product page.
  const listPrice = p.listPrice ?? p.price;
  const listMrp = p.listMrp !== undefined ? p.listMrp : p.mrp;
  const deal = Number(p.campaignPrice) > 0 && Number(p.campaignPrice) < Number(listPrice) ? Number(p.campaignPrice) : null;
  return {
    id: String(p.id || p._id || ''),
    _id: String(p._id || p.id || ''),
    name: p.name || '',
    description: p.description || '',
    brandName: p.brandName || '',
    sku: p.sku || '',
    detailSource: p.detailSource,
    retailAvailable: p.retailAvailable,
    image: p.matchedImageUrl || p.image || p.images?.[0] || '',
    images: Array.isArray(p.images) && p.images.length ? p.images : p.image ? [p.image] : [],
    // Product videos (MP4 on Bulkimart's server), shown after the photos on the product page.
    videos: Array.isArray(p.videos) ? p.videos.filter((v) => typeof v === 'string' && v.startsWith('https://')) : [],
    price: deal ?? listPrice,
    mrp: deal != null ? listPrice : listMrp,
    listPrice,
    listMrp,
    campaignPrice: deal,
    campaignTitle: deal != null ? p.campaignTitle || '' : '',
    discountPercent: deal != null ? Math.round((Number(listPrice) - deal) / Number(listPrice) * 100) : p.discountPercent,
    unit: p.unit || 'piece',
    // E-books without a seller copy limit never run out.
    stock: p.fulfillmentType === 'digital' && !p.digital?.stockTracked ? 1 : p.stock,
    variants: rawVariants.map((variant) => ({
      id: String(variant._id || variant.id || ''),
      _id: String(variant._id || variant.id || ''),
      name: variant.name || 'Default',
      price: variant.price,
      mrp: variant.mrp,
      stock: variant.stock,
      sku: variant.sku,
      unit: variant.unit,
      weight: variant.weight,
      attributes: variant.attributes || [],
      options: Array.isArray(variant.options) ? variant.options : [],
      images: Array.isArray(variant.images) ? variant.images.filter(Boolean) : [],
    })),
    // The store name shown under the product name on cards.
    sellerName: p.sellerName || p.sellerId?.storeDetails?.name || p.sellerId?.businessName || '',
    category: p.category?.name || (typeof p.category === 'string' ? p.category : ''),
    categoryId: p.category?._id || (typeof p.category === 'string' ? p.category : p.categoryId),
    type: p.type,
    fulfillmentType: p.fulfillmentType || 'physical',
    digital: p.digital ? {
      author: p.digital.author,
      language: p.digital.language,
      licenseTerms: p.digital.licenseTerms,
      format: p.digital.format,
      stockTracked: Boolean(p.digital.stockTracked),
    } : null,
    rating: p.ratings?.average || 0,
    // Category details (Fabric, RAM, Purity …) and listing details, labelled and ordered by the server
    // for the product page. Without these the Product Info tab cannot show what the seller entered.
    specifications: Array.isArray(p.specifications) ? p.specifications : [],
    countryOfOrigin: p.countryOfOrigin || '',
    dispatchDays: p.dispatchDays,
    raw: p.raw || p,
  };
};

/**
 * @param {object} options
 *   type      - 'ecommerce' | 'grocery'
 *   category  - category _id
 *   limit     - how many to fetch (default 12)
 *   featured  - only featured products
 */
export const useProducts = ({ type, category, page = 1, limit = 12, featured, maxPrice, lat, lng, attrs, enabled = true } = {}) => {
  // Category filters chosen by the customer: { size: ['m'], ram: ['8'] }. Compared as text so a new
  // object with the same choices does not refetch.
  const attrsKey = JSON.stringify(attrs || {});
  const [products, setProducts] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retryToken, setRetryToken] = useState(0);
  // Which question the answer in state belongs to. A new question counts as loading from its very first frame, so
  // "no products" (or the previous category's products) never flashes before the request has even started.
  const requestKey = JSON.stringify([type, category, page, limit, featured, maxPrice, lat, lng, attrsKey, retryToken]);
  const [answeredKey, setAnsweredKey] = useState('');

  useEffect(() => {
    if (!enabled) { setProducts([]); setTotal(0); setLoading(false); return; }
    let cancelled = false;

    (async () => {
      setLoading(true);
      setError('');
      try {
        const qs = new URLSearchParams();
        if (type) qs.set('type', type);
        if (category) qs.set('category', category);
        if (featured) qs.set('isFeatured', 'true');
        if (maxPrice !== undefined) qs.set('maxPrice', String(maxPrice));
        if (lat !== undefined && lat !== null) qs.set('lat', String(lat));
        if (lng !== undefined && lng !== null) qs.set('lng', String(lng));
        if (page > 1) qs.set('page', String(page));
        qs.set('limit', String(limit));
        for (const [code, values] of Object.entries(JSON.parse(attrsKey))) if (values?.length) qs.set(`attr.${code}`, values.join(','));

        const res = await readCatalogPage(apiUrl(`/api/products?${qs.toString()}`), retryToken > 0);
        if (cancelled) return;
        setProducts(res.products);
        setTotal(res.total);
      } catch (err) {
        if (!cancelled) { setError(err.message); setProducts([]); setTotal(0); }
      } finally {
        if (!cancelled) { setLoading(false); setAnsweredKey(requestKey); }
      }
    })();

    return () => { cancelled = true; };
  }, [type, category, page, limit, featured, maxPrice, lat, lng, retryToken, enabled, attrsKey]);

  const retry = () => setRetryToken((value) => value + 1);

  return { products, total, page, limit, loading: enabled ? loading || answeredKey !== requestKey : false, error, retry };
};

export default useProducts;
