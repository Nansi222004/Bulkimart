import mongoose from 'mongoose';
import Product from '../models/Product.js';
import StockMovement from '../models/StockMovement.js';
import { httpError } from '../utils/response.js';

const hasVariants = (product) => Array.isArray(product?.variants) && product.variants.length > 0;

/**
 * Persist subdocument IDs that Mongoose generated while hydrating legacy
 * products whose stored variants pre-date variant identity.
 *
 * Without this repair, every read invents a different `_id`: the catalogue
 * sends one ID, the detail endpoint sends another, and add-to-cart hydrates a
 * third before correctly rejecting the first two as foreign. The guarded,
 * per-index update never changes price or stock and loses a race harmlessly if
 * another request has already repaired that variant.
 */
export const persistLegacyVariantIds = async (product) => {
  if (!product?._id || !hasVariants(product)) return product;

  // Fast path (no database read): a hydrated Mongoose document records which
  // variant `_id`s were generated as defaults during this load. When none were,
  // every stored variant already has its durable ID and there is nothing to
  // repair. Plain objects (no $isDefault) still take the full check below.
  const canTell = product.variants.every((variant) => typeof variant?.$isDefault === 'function');
  if (canTell && !product.variants.some((variant) => variant.$isDefault('_id'))) return product;

  const stored = await Product.collection.findOne(
    { _id: product._id },
    { projection: { variants: 1 } },
  );
  if (!stored?.variants?.length) return product;

  // A variant ID this load made up (or any ID, when the caller passed a plain object).
  const generatedHere = (index) => !canTell || product.variants[index]?.$isDefault('_id');

  let raced = false;
  for (let index = 0; index < stored.variants.length; index += 1) {
    const storedId = stored.variants[index]?._id;
    if (storedId) {
      // Already durable — possibly saved by a concurrent request between this
      // document's load and the read above. Return the stored ID, never the
      // one invented here, or this response would carry an ID the cart rejects.
      if (product.variants[index] && generatedHere(index)) product.variants[index]._id = storedId;
      continue;
    }
    const generatedId = product.variants[index]?._id;
    if (!generatedId) continue;
    const result = await Product.collection.updateOne(
      { _id: product._id, [`variants.${index}._id`]: { $exists: false } },
      { $set: { [`variants.${index}._id`]: generatedId } },
    );
    if (result.modifiedCount !== 1) raced = true;
  }

  // If another request won a repair race, copy the winner's durable IDs onto
  // this already-populated document. Refetching through the model here would
  // discard any category/seller populations the calling endpoint requested.
  if (raced) {
    const repaired = await Product.collection.findOne(
      { _id: product._id },
      { projection: { variants: 1 } },
    );
    repaired?.variants?.forEach((variant, index) => {
      if (variant?._id && product.variants[index]) product.variants[index]._id = variant._id;
    });
  }
  return product;
};

/** Resolve authoritative identity, price and stock. Missing variant IDs are
 * tolerated only for a single-variant product; multi-variant products require
 * explicit selection. Public product reads repair legacy missing IDs before a
 * shopper can select them; the standalone backfill remains available for bulk
 * maintenance. */
export const resolveInventoryItem = (product, variantId, { allowLegacyPrimary = false } = {}) => {
  if (!product) throw httpError(404, 'Product not found');
  if (!hasVariants(product)) {
    if (variantId) throw httpError(400, 'This product does not have selectable variants');
    return { productId: product._id, variantId: null, price: product.price, mrp: product.mrp, stock: product.stock, sku: product.sku, unit: product.unit, attributes: [] };
  }

  let variant;
  if (variantId) {
    if (!mongoose.isValidObjectId(variantId)) throw httpError(400, 'Invalid product variant');
    variant = product.variants.find((entry) => String(entry._id) === String(variantId));
    if (!variant) throw httpError(400, 'The selected variant does not belong to this product');
  } else if (product.variants.length === 1 || allowLegacyPrimary) {
    [variant] = product.variants;
  } else {
    throw httpError(400, 'Please select a product variant');
  }
  if (!variant._id) throw httpError(409, 'Product variants require an identifier migration before they can be purchased');
  return {
    productId: product._id, variantId: variant._id, price: variant.price,
    mrp: variant.mrp, stock: variant.stock, sku: variant.sku, variantName: variant.name,
    unit: variant.unit, weight: variant.weight,
    attributes: Array.isArray(variant.attributes) ? variant.attributes : [],
  };
};

/** Atomic stock mutation. Must be called within the caller's transaction.
 * Root stock is a sum projection for variant products and is never decremented
 * independently. For legacy no-variant documents root stock is canonical. */
export const mutateInventory = async ({ productId, variantId = null, quantity, session, restore = false, note, actorType = 'system', actorId,
  deliveryMethod, warehouseId, fbbHandedOver = false, reference, fbbExcludeWarehouseIds }) => {
  const delta = restore ? Number(quantity) : -Number(quantity);
  if (!Number.isInteger(Math.abs(delta)) || delta === 0) throw httpError(400, 'Invalid inventory quantity');

  /**
   * FBB lines (by the order line's frozen method, never the product's current one) move warehouse stock:
   * a sale reserves it, a cancellation before hand-off releases it, and a unit that already left the
   * warehouse comes back only as an inspected return (services/warehouse.service.js).
   */
  if (deliveryMethod === 'fbb') {
    const { warehouseStockOp } = await import('./warehouse.service.js');
    const op = !restore ? 'reserve' : fbbHandedOver ? 'return_restock' : 'release';
    if (!variantId) throw httpError(409, 'This FBB line has no variant; reconciliation is required');
    let sellerId;
    if (op === 'return_restock') sellerId = (await Product.findById(productId).select('sellerId').session(session || null).lean())?.sellerId;
    return warehouseStockOp({ op, productId, variantId, qty: Number(quantity), warehouseId, sellerId, session, actorType, actorId, note, excludeWarehouseIds: fbbExcludeWarehouseIds,
      reference: reference || {} });
  }

  /**
   * A seller-fulfilled line whose product has since moved to FBB: its units belong to the seller's shop,
   * not the warehouse, so a restore never inflates the warehouse mirror (it is recorded as seller-held) and
   * a new sale cannot draw on the mirror (the filters below exclude FBB products).
   */
  if (restore) {
    const current = await Product.findById(productId).session(session || null).select('deliveryMethod sellerId').lean();
    if (current?.deliveryMethod === 'fbb') {
      await recordStockMovements([{ productId, variantId, delta, reason: 'restock', note: 'Returned to seller-held stock (product is now FBB; warehouse stock unchanged)', actorType, actorId }], session);
      return {};
    }
  }
  // A legacy variant-less order can only be resolved by reading the current
  // product; its pre-variant deduction used the primary variant projection.
  if (!variantId && restore) {
    const current = await Product.findById(productId).session(session || null).select('_id variants stock');
    if (!current) throw httpError(409, 'The product is no longer available');
    if (hasVariants(current)) variantId = current.variants[0]?._id;
  }

  if (!variantId) {
    const filter = { _id: productId, $or: [{ variants: { $exists: false } }, { variants: { $size: 0 } }] };
    if (!restore) { filter.stock = { $gte: quantity }; filter.deliveryMethod = { $ne: 'fbb' }; }
    const result = await Product.updateOne(filter, { $inc: { stock: delta, __v: 1 } }, { session });
    if (result.modifiedCount !== 1) throw httpError(409, 'There is not enough stock available');
    await recordStockMovements([{ productId, delta, reason: restore ? 'restock' : 'sale', note, actorType, actorId }], session);
    return;
  }

  if (!variantId || !mongoose.isValidObjectId(variantId)) throw httpError(409, 'The selected product variant is unavailable');
  // Never sell an FBB product's mirrored stock as if it were the seller's own (see the FBB branch above).
  const filter = { _id: productId, ...(restore ? {} : { deliveryMethod: { $ne: 'fbb' } }), variants: { $elemMatch: { _id: variantId, ...(restore ? {} : { stock: { $gte: quantity } }) } } };
  const result = await Product.updateOne(filter, { $inc: { 'variants.$.stock': delta, __v: 1 } }, { session });
  if (result.modifiedCount !== 1) throw httpError(409, 'The selected variant does not have enough stock');

  // Projection recomputation is in the same transaction. Concurrent mutations
  // to the product document serialize/retry under MongoDB transaction rules.
  await Product.updateOne(
    { _id: productId },
    [{ $set: { stock: { $sum: { $map: { input: '$variants', as: 'variant', in: '$$variant.stock' } } }, __v: { $add: ['$__v', 1] } } }],
    { session, updatePipeline: true }
  );
  await recordStockMovements([{ productId, variantId, delta, reason: restore ? 'restock' : 'sale', note, actorType, actorId }], session);
  return {};
};

/**
 * Adds rows to the stock history (models/StockMovement.js). Fills in seller, variant name and the stock after the
 * change from the product. Inside a transaction it is part of it; otherwise a failed log never undoes the stock change.
 */
export const recordStockMovements = async (rows, session = null) => {
  const list = (rows || []).filter((r) => r && r.productId && Number(r.delta));
  if (!list.length) return;
  try {
    const ids = [...new Set(list.map((r) => String(r.productId)))];
    const products = await Product.find({ _id: { $in: ids } }).select('sellerId stock variants._id variants.name variants.stock').session(session || null).lean();
    const byId = new Map(products.map((p) => [String(p._id), p]));
    await StockMovement.insertMany(list.map((r) => {
      const p = byId.get(String(r.productId));
      const v = r.variantId ? p?.variants?.find((x) => String(x._id) === String(r.variantId)) : null;
      return {
        productId: r.productId, variantId: r.variantId || undefined, variantName: r.variantName || v?.name,
        sellerId: p?.sellerId, delta: Number(r.delta), stockAfter: v ? v.stock : p?.stock,
        reason: r.reason, note: r.note ? String(r.note).slice(0, 200) : undefined, actorType: r.actorType || 'system', actorId: r.actorId,
      };
    }), { session: session || undefined });
  } catch (err) {
    if (session) throw err; // inside a transaction the stock change and its log stand or fall together
    console.error('[STOCK] history write failed:', err.message);
  }
};

/** An e-book without a seller copy limit never runs out; one with a limit uses variant stock. */
export const isUnlimitedDigital = (product) => product?.fulfillmentType === 'digital' && !product?.digital?.stockTracked;

export const inventoryIdentityKey =({ productId, variantId }) => `${String(productId)}:${variantId ? String(variantId) : 'root'}`;
