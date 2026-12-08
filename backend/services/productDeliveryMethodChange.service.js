import mongoose from 'mongoose';
import Product from '../models/Product.js';
import DeliveryMethodChange from '../models/DeliveryMethodChange.js';
import { DELIVERY_METHOD, DELIVERY_METHODS } from '../constants/enums.js';
import { httpError } from '../utils/response.js';
import { LABELS, deliveryMethodApplies, resolveDeliveryMethodInput, assertFbbSellerEligible } from './deliveryMethod.service.js';
import { convertProductToFbb, fbbReadiness, currentChargeConfig } from './warehouse.service.js';
import { selfDeliveryAreaConfigured } from './selfDeliveryArea.service.js';
import { requireActiveFbbSubscription } from './fbbSubscription.service.js';

/**
 * "Change Delivery Method" on the seller's product list — one product or many.
 *
 * No new rules live here. Easy Ship ⇄ Self Delivery uses the same switch rules as the product edit
 * (deliveryMethod.service.js::resolveDeliveryMethodInput: FBB is one-way, the emergency switch, Self Delivery
 * needs a declared area); moving to FBB is the existing conversion (warehouse.service.js::convertProductToFbb:
 * pilot eligibility, readiness, accepted charge version, no open orders, seller stock set aside, transaction).
 *
 * Only the product changes. The seller's registered default (Seller.defaultDeliveryMethod) is never touched,
 * and orders already placed keep the method frozen on each line. Every change is written to the append-only
 * DeliveryMethodChange history in the same transaction as the product update. No admin notification is sent
 * for Easy Ship / Self Delivery changes.
 */

export const BULK_DELIVERY_METHOD_LIMIT = 200;

export const parseTargetDeliveryMethod = (raw) => {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!DELIVERY_METHODS.includes(value)) throw httpError(400, 'Choose Easy Ship, Self Delivery or Fulfilled by Bulkimart');
  return value;
};

/** Checks that hold for the whole request, so nothing is touched when the target itself is unavailable. */
export const assertTargetAvailable = async ({ seller, to, acceptedChargeVersion }) => {
  if (to === DELIVERY_METHOD.FBB) {
    assertFbbSellerEligible(seller);
    await requireActiveFbbSubscription(seller);
    const readiness = await fbbReadiness({ seller });
    if (!readiness.ready) throw httpError(409, `Fulfilled by Bulkimart is not available: ${readiness.blockers.join('; ')}`, { code: 'FBB_NOT_READY' });
    const config = await currentChargeConfig();
    if (config && Number(acceptedChargeVersion) !== config.version) throw httpError(409, 'The FBB charges changed. Review the current charges and confirm again.', { code: 'FBB_CHARGES_CHANGED' });
  }
  if (to === DELIVERY_METHOD.SELF_DELIVERY && !selfDeliveryAreaConfigured(seller)) {
    throw httpError(409, 'Add the pincodes or states you deliver to (Store profile → Self Delivery area) before choosing Self Delivery.', { code: 'SELF_DELIVERY_AREA_REQUIRED' });
  }
};

const inTransaction = async (work) => {
  const session = await mongoose.startSession();
  try { let result; await session.withTransaction(async (s) => { result = await work(s); }); return result; }
  finally { await session.endSession(); }
};

/**
 * Change one product's delivery method.
 * @returns {Promise<{ changed: boolean, from: string, to: string, product: object }>}
 */
export const changeProductDeliveryMethod = async ({ productId, seller, userId, to, acceptedChargeVersion, source = 'method_change' }) => {
  if (!mongoose.isValidObjectId(productId)) throw httpError(400, 'Invalid product');
  if (to === DELIVERY_METHOD.FBB) {
    const result = await convertProductToFbb({ productId, seller, userId, acceptedChargeVersion, source });
    return { changed: !result.alreadyConverted, from: result.alreadyConverted ? DELIVERY_METHOD.FBB : (result.product.fbb?.fromMethod || DELIVERY_METHOD.EASY_SHIP), to, product: result.product };
  }
  const product = await Product.findById(productId).select('name sellerId type fulfillmentType deliveryMethod isDeleted').lean();
  if (!product || product.isDeleted) throw httpError(404, 'Product not found', { code: 'PRODUCT_NOT_FOUND' });
  if (String(product.sellerId) !== String(seller._id)) throw httpError(403, 'You can only change your own products', { code: 'NOT_YOUR_PRODUCT' });
  if (!deliveryMethodApplies(product)) throw httpError(400, 'Delivery methods apply only to physical E-Commerce products', { code: 'DELIVERY_METHOD_NOT_APPLICABLE' });
  const from = product.deliveryMethod || DELIVERY_METHOD.EASY_SHIP;
  if (from === to) return { changed: false, from, to, product };
  // The existing switch rules: FBB never goes back; while switched off only Easy Ship stays reachable.
  resolveDeliveryMethodInput(to, product);
  if (to === DELIVERY_METHOD.SELF_DELIVERY && !selfDeliveryAreaConfigured(seller)) {
    throw httpError(409, 'Add the pincodes or states you deliver to (Store profile → Self Delivery area) before choosing Self Delivery.', { code: 'SELF_DELIVERY_AREA_REQUIRED' });
  }
  return inTransaction(async (session) => {
    // Conditional on the method read above, so a concurrent change (or a second click) cannot apply twice.
    const updated = await Product.findOneAndUpdate(
      { _id: product._id, sellerId: seller._id, isDeleted: { $ne: true }, deliveryMethod: from === DELIVERY_METHOD.EASY_SHIP ? { $in: [null, DELIVERY_METHOD.EASY_SHIP] } : from },
      to === DELIVERY_METHOD.EASY_SHIP ? { $unset: { deliveryMethod: 1 }, $inc: { __v: 1 } } : { $set: { deliveryMethod: to }, $inc: { __v: 1 } },
      { session, returnDocument: 'after', runValidators: true },
    ).lean();
    if (!updated) throw httpError(409, 'The product changed meanwhile. Refresh and try again.', { code: 'PRODUCT_CHANGED' });
    await DeliveryMethodChange.create([{ productId: product._id, sellerId: seller._id, from, to, actorType: 'seller', actorId: userId, source }], { session });
    return { changed: true, from, to, product: updated };
  });
};

// One bulk run per seller at a time on this server; each product's own conditional update keeps repeats safe anyway.
const running = new Set();

/**
 * Change many products. Eligible products are updated one by one, each independently (and transactionally);
 * ineligible ones are skipped with the reason. Product ids are explicit: "select all" on the seller's list
 * selects the applicable products currently loaded in the (filtered) list, never "everything on the server".
 * @returns {Promise<{ requested, target, updated: object[], skipped: object[] }>}
 */
export const bulkChangeProductDeliveryMethod = async ({ productIds, seller, userId, to, acceptedChargeVersion, onConverted }) => {
  if (!Array.isArray(productIds) || productIds.length === 0) throw httpError(400, 'Select at least one product');
  const ids = [...new Set(productIds.map((value) => String(value ?? '').trim()).filter(Boolean))];
  if (ids.length > BULK_DELIVERY_METHOD_LIMIT) throw httpError(400, `Select at most ${BULK_DELIVERY_METHOD_LIMIT} products at a time`);
  await assertTargetAvailable({ seller, to, acceptedChargeVersion });

  const key = String(seller._id);
  if (running.has(key)) throw httpError(409, 'A delivery method change is already running for your store. Wait for it to finish.', { code: 'BULK_CHANGE_RUNNING' });
  running.add(key);
  try {
    const valid = ids.filter((id) => mongoose.isValidObjectId(id));
    // Names only for this seller's own products; another store's product is reported as not found.
    const own = await Product.find({ _id: { $in: valid }, sellerId: seller._id }).select('name').lean();
    const names = new Map(own.map((p) => [String(p._id), p.name]));
    const updated = [], skipped = [];
    for (const productId of ids) {
      const name = names.get(productId) || null;
      if (!mongoose.isValidObjectId(productId) || !names.has(productId)) {
        skipped.push({ productId, name, code: 'PRODUCT_NOT_FOUND', reason: 'Product not found in your store' });
        continue;
      }
      try {
        const result = await changeProductDeliveryMethod({ productId, seller, userId, to, acceptedChargeVersion, source: 'bulk_method_change' });
        if (result.changed) {
          updated.push({ productId, name, from: result.from, to });
          if (to === DELIVERY_METHOD.FBB) onConverted?.(result.product);
        } else skipped.push({ productId, name, code: 'ALREADY_SET', reason: `Already ${LABELS[to]}` });
      } catch (error) {
        if (!error.status) console.error('[DELIVERY METHOD] bulk change failed for', productId, error.message);
        skipped.push({ productId, name, code: error.meta?.code || 'NOT_CHANGED', reason: error.status ? error.message : 'Could not change this product. Try again.' });
      }
    }
    return { requested: ids.length, target: to, updated, skipped };
  } finally {
    running.delete(key);
  }
};
