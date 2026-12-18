import { checkoutCodFees, resolveCodChargeSetting } from './codCharge.service.js';
import { resolveWholesaleSetting, wholesaleMinimumState } from './wholesaleMinimum.service.js';
import { easyReturnOrderFields, priceWithReturnOption, resolveReturnOption } from './easyReturns.service.js';
import { summarizeProductGst } from './productGst.service.js';
import { channelAllowed } from '../utils/productChannels.js';
import Cart from '../models/Cart.js';
import { lineMoney, sumMoney } from '../utils/money.js';
import Product from '../models/Product.js';
import Seller from '../models/Seller.js';
import { priceOrder, resolveDeliveryType } from './pricing.service.js';
import { checkCartSameDayEligibility } from './sameDay.service.js';
import { applyCouponCode } from './coupon.service.js';
import { CHANNEL, CHANNELS, DELIVERY_MODE, DELIVERY_METHOD } from '../constants/enums.js';
import { effectiveDeliveryMethod, fulfillmentOwnerFor, codAvailabilityFor, fbbSellableFor } from './deliveryMethod.service.js';
import { selfDeliveryServes, selfDeliveryUnavailableMessage } from './selfDeliveryArea.service.js';
import { resolveCampaignPricesForProducts, campaignUnitPrice } from './campaign.service.js';
import { resolveInventoryItem, isUnlimitedDigital } from './inventory.service.js';
import { isWithinRadius, quickDeliveryDistanceKm } from './radius.service.js';
import { httpError } from '../utils/response.js';
import { DELIVERY_MODES } from '../constants/enums.js';
import { quoteWholesaleVariant } from './wholesaleEligibility.service.js';

/**
 * One basket, several journeys.
 *
 * A shopper filling a unified cart does not care that groceries come by rider in
 * half an hour and a speaker comes by courier in three days. The system has to,
 * because those are different fulfilments: different pickup, different carrier,
 * different lifecycle, and — downstream — different orders. Seven places in the
 * delivery controller read "the first item with a seller" as *the* pickup, so an
 * order can only ever have one.
 *
 * This splits the basket along exactly those lines and prices each piece with
 * the functions that already price orders. It writes nothing and decides
 * nothing: checkout will create one order per group, and until then this is a
 * reading of what the basket would become.
 */

/**
 * What makes two lines the same journey.
 *
 * Seller, because pickup is per shop. Channel, because Quick and Shop All are
 * fulfilled differently and are already separate carts. Mode, because a customer
 * may want one thing today and another whenever, and those are two rider trips
 * even from the same shop.
 */
const groupKeyFor = (line) =>
  [line.channel, String(line.sellerId || line.shgStoreId || 'none'), line.deliveryMode || 'default',
    // Delivery method, because Easy Ship, Self Delivery and FBB are fulfilled differently even from
    // one seller. Easy Ship adds nothing, so every basket that existed before keeps its exact key.
    ...(line.deliveryMethod && line.deliveryMethod !== DELIVERY_METHOD.EASY_SHIP ? [line.deliveryMethod] : []),
    ...(line.fulfillmentType === 'digital' ? ['digital'] : [])].join(':');

/**
 * The mode a line is grouped under.
 *
 * Quick has no customer mode. Ordinary Shop All uses its regular service
 * promise without choosing a carrier. Explicit Same-Day is a separate promise
 * and is revalidated at placement.
 */
const modeFor = (line) => {
  if (line.channel !== CHANNEL.ECOM) return null;
  return line.deliveryMode || DELIVERY_MODE.SCHEDULED;
};

/**
 * Every line the shopper is holding, across all their carts.
 *
 * Reads the carts that already exist rather than a fourth store of its own.
 * Nothing is written, nothing is migrated, and the per-channel carts stay the
 * single place a line lives — which is what keeps add-to-cart's guarantee
 * (`channel = product.type`) meaningful.
 */
const loadLines = async (userId, purchaseMode, session) => {
  let query = Cart.find({ userId, channel: purchaseMode === 'wholesale' ? 'wholesale' : { $in: CHANNELS } });
  if (session) query = query.session(session);
  const carts = await query.lean();
  const lines = [];
  for (const cart of carts) {
    for (const item of cart.items || []) {
      lines.push({ ...item, channel: cart.channel, cartId: cart._id });
    }
  }
  return lines;
};

/**
 * Compose the basket into priced, grouped fulfilments.
 *
 * @param {object} args
 * @param {ObjectId} args.userId
 * @param {{lat,lng}} [args.destination]  where it is going; without it Same-Day
 *                                        cannot be answered and is reported as
 *                                        unknown rather than unavailable
 * @param {object} [args.user]            retained for downstream pricing context
 */
/**
 * A store's group that cannot be served (basket preview only): its items, the store and live prices for display,
 * marked unavailable with the reason, and no charges. Never turned into an order.
 */
const unavailableGroup = ({ key, groupLines, seller, purchaseMode, reason }) => {
  const first = groupLines[0];
  return {
    key, salesChannel: purchaseMode, fulfillmentType: first.fulfillmentType, channel: first.channel, deliveryMethod: first.deliveryMethod,
    blocked: true, valid: false, unavailableReason: reason,
    seller: seller ? { _id: seller._id, name: seller.storeDetails?.name || seller.businessName, city: seller.storeDetails?.city } : null,
    deliveryMode: first.channel === CHANNEL.ECOM ? DELIVERY_MODE.SCHEDULED : null, requestedMode: first.deliveryMode, modeChosen: first.modeChosen,
    productTax: { lines: [] },
    items: groupLines.map((l) => ({
      itemId: l._id, productId: l.productId, variantId: l.inventory?.variantId || l.variantId || null,
      variantName: l.inventory?.variantName || l.variantName, variantAttributes: l.inventory?.attributes || [], unitSnapshot: l.inventory?.unit,
      name: l.product?.name || l.name, image: l.product?.images?.[0] || l.image, qty: l.qty,
      price: l.price, lineTotal: Number.isFinite(Number(l.price)) ? Number((Number(l.price) * l.qty).toFixed(2)) : null,
      available: false, unavailableReason: reason, fulfillmentType: l.fulfillmentType, deliveryMethod: l.deliveryMethod,
      stock: l.inventory?.stock, type: l.product?.type || l.channel, sellerId: l.product?.sellerId || l.sellerId,
      additionalMessage: l.additionalMessage || '',
    })),
    itemCount: groupLines.reduce((n, l) => n + l.qty, 0),
    subtotal: null, couponDiscount: 0, deliveryCharge: null, total: null, codFee: null, sameDayOption: null, scheduledAvailable: false,
  };
};

export const buildFulfilmentGroups = async ({ userId, destination, user, couponCode, purchaseMode = 'retail', session, includeDigital = false, isolateGroupErrors = false }) => {
  if (!['retail', 'wholesale'].includes(purchaseMode)) throw httpError(400, 'Invalid purchase mode');
  const lines = await loadLines(userId, purchaseMode, session);

  if (lines.length === 0) {
    return {
      groups: [],
      items: [],
      totals: { subtotal: 0, deliveryCharge: 0, sameDayPremium: 0, totalAmount: 0, itemCount: 0 },
      needsDeliveryChoice: false,
      payment: { cod: { available: true } },
    };
  }

  /**
   * Two queries for the whole basket, not two per line.
   *
   * A ten-item cart from three shops was otherwise ten product reads and ten
   * seller reads. The products are needed live because a cart line is a snapshot
   * — its price and stock were true when it was added and may not be now.
   */
  const productIds = [...new Set(lines.map((l) => String(l.productId)))];
  let productQuery = Product.find({ _id: { $in: productIds } }).select('name price stock sku unit variants type category fulfillmentType deliveryMethod sellerId shgStoreId sameDay images isActive isDeleted status sellingChannels gstRate gstPriceType easyReturns');
  if (purchaseMode === 'wholesale') productQuery = Product.find({ _id: { $in: productIds } }).select('+variants.wholesalePricing').populate('category', 'name isActive');
  if (session) productQuery = productQuery.session(session);
  const products = new Map((await productQuery.lean()).map((p) => [String(p._id), p]));

  // Sellers are keyed off the LIVE product's sellerId, never the cart line's
  // own stored one — a line written before the product had one, or from a
  // stale add-to-cart path, would otherwise never resolve a pickup and group
  // as if it belonged to nobody (see groupKeyFor's "none" fallback), which
  // silently drops Same-Day eligibility for that line without ever answering
  // "why" to the shopper.
  const sellerIds = [...new Set(
    [...products.values()].map((p) => String(p.sellerId)).filter((id) => id && id !== 'undefined')
  )];
  let sellerQuery = Seller.find({ _id: { $in: sellerIds } }).select('businessName storeDetails status sameDay serviceRadiusKm quickRadiusKm selfDelivery fbbPilot');
  if (purchaseMode === 'wholesale') sellerQuery = sellerQuery.select('salesChannels wholesaleChannel userId').populate('userId', 'isActive');
  if (session) sellerQuery = sellerQuery.session(session);
  const sellers = new Map((await sellerQuery.lean()).map((s) => [String(s._id), s]));

  // One batched lookup for the whole basket — never one per line.
  const campaignPrices = purchaseMode === 'wholesale' ? new Map() : await resolveCampaignPricesForProducts(productIds);

  // ---- split -------------------------------------------------------------
  const buckets = new Map();
  for (const line of lines) {
    let wholesaleQuote;
    if (purchaseMode === 'wholesale') {
      const product = products.get(String(line.productId));
      if (!product?.category) throw httpError(409, 'Wholesale category is unavailable');
      wholesaleQuote = quoteWholesaleVariant(product, sellers.get(String(product.sellerId)), line.variantId, line.qty);
      line.channel = product.type;
    }
    if (line.deliveryMode != null && (!DELIVERY_MODES.includes(line.deliveryMode) || line.channel !== CHANNEL.ECOM)) {
      throw httpError(400, 'This cart contains an invalid delivery mode. Please review your cart.');
    }
    const product = products.get(String(line.productId));
    const deal = campaignPrices.get(String(line.productId));
    let inventory = null;
    try { if (product) inventory = resolveInventoryItem(product, line.variantId, { allowLegacyPrimary: !line.variantId }); } catch { /* rendered as unavailable below */ }
    // Easy Returns is a retail option; the charge is added on top of the live (campaign) price.
    const returnOption = purchaseMode === 'wholesale' ? undefined : resolveReturnOption(product, line.returnOption);
    const basePrice = wholesaleQuote?.unitPrice ?? (inventory ? (deal ? campaignUnitPrice(inventory.price, deal.discountValue) : inventory.price) : line.price);
    const enriched = {
      ...line,
      // Whose pickup this actually is, per the live product — not whatever
      // was stored on the cart line when it was added. See the note above
      // sellerIds: a stale/missing stored sellerId must not silently orphan
      // the line into a seller-less group.
      sellerId: product?.sellerId ?? line.sellerId,
      shgStoreId: product?.shgStoreId ?? line.shgStoreId,
      deliveryMode: modeFor(line),
      // Ordinary delivery needs no customer-selected carrier. Same-Day, when
      // explicitly requested, is still revalidated before checkout.
      modeChosen: true,
      product,
      inventory,
      fulfillmentType: product?.fulfillmentType || 'physical',
      // The product's delivery method now (Easy Ship when unset); frozen onto the order line at placement.
      deliveryMethod: effectiveDeliveryMethod(product),
      // The live figures (or a live, currently-active campaign price), so
      // a group is priced on what the item is now rather than what it was
      // when it went into the basket — never a cached deal.
      price: returnOption ? priceWithReturnOption(basePrice, product, returnOption) : basePrice,
      basePrice,
      returnOption,
      wholesaleSnapshot: wholesaleQuote?.wholesaleSnapshot,
      originalPrice: inventory?.price,
      campaignId: deal ? deal.campaignId : undefined,
      available: Boolean(product && (purchaseMode === 'wholesale' || channelAllowed(product, line.channel)) && product.type === line.channel && product.type !== 'shg' && !product.shgStoreId
        && (includeDigital || product.fulfillmentType !== 'digital') && product.isActive && !product.isDeleted
        && product.status === 'approved' && inventory && (includeDigital && product.fulfillmentType === 'digital' ? line.qty === 1 && (isUnlimitedDigital(product) || inventory.stock >= 1) : inventory.stock >= line.qty)
        // FBB stock is sold only while FBB (and its charging) is switched on (stock is the warehouse's verified sellable units).
        && (effectiveDeliveryMethod(product) !== DELIVERY_METHOD.FBB || fbbSellableFor(sellers.get(String(product.sellerId))))),
    };

    const key = groupKeyFor(enriched);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(enriched);
  }

  // ---- price and check each group ----------------------------------------
  const groups = [];
  // COD handling fee preview (once per checkout, see checkoutCodFees); orders recompute it from the live setting.
  const codSetting = await resolveCodChargeSetting();
  for (const [key, groupLines] of buckets) {
    try {
      const first = groupLines[0];
      const seller = sellers.get(String(first.sellerId));
      if (!seller || seller.status !== 'approved') throw httpError(409, 'A store in your basket is unavailable. Please review your cart.');
      // An FBB parcel leaves from Bulkimart's warehouse, not the shop, so the shop's radius does not apply.
      const fromWarehouse = first.deliveryMethod === DELIVERY_METHOD.FBB;
      if (first.fulfillmentType !== 'digital' && !fromWarehouse && !isWithinRadius(seller.storeDetails, destination, seller.serviceRadiusKm)) {
        throw httpError(409, `${seller.businessName || 'This store'} does not deliver to this address. Please review your cart.`);
      }
      /**
       * Self Delivery reaches only the seller's declared area (services/selfDeliveryArea.service.js).
       * Checkout always knows the pincode, so it is enforced there; a preview without one reports
       * "unknown" (null) rather than "unavailable".
       */
      let selfDeliveryServiceable;
      if (first.deliveryMethod === DELIVERY_METHOD.SELF_DELIVERY) {
        selfDeliveryServiceable = selfDeliveryServes(seller, destination || {});
        if (selfDeliveryServiceable === false) {
          throw httpError(409, selfDeliveryUnavailableMessage(seller.storeDetails?.name || seller.businessName, destination), { code: 'SELF_DELIVERY_NOT_SERVICEABLE' });
        }
      }
      const isSameDay = first.deliveryMode === DELIVERY_MODE.SAME_DAY;

      /**
       * Same-Day is asked of the existing service, per group.
       *
       * A group is one seller by construction, so the single-seller rule that
       * service enforces can never fire here — which is the point: the rule was
       * only ever a symptom of one order having one pickup, and grouping removes
       * the conflict rather than the rule.
       *
       * Asked for any Shop All group, not only ones already marked Same-Day, so
       * checkout knows whether it can offer the switch.
       */
      let sameDay = null;
      // Same-Day is a shop-to-door promise; FBB does not offer it.
      if (first.fulfillmentType !== 'digital' && !fromWarehouse && first.channel === CHANNEL.ECOM && destination?.lat !== undefined && destination?.lng !== undefined) {
        sameDay = await checkCartSameDayEligibility({
          lines: groupLines.map((l) => ({ product: l.product, seller, qty: l.qty })),
          destination,
        });
      }

      // Same-Day is only priced in when it is actually on offer. A line marked
      // same_day whose eligibility has since lapsed is priced as Scheduled and
      // reported as such, rather than being charged for a promise we cannot keep.
      const sameDayApplies = isSameDay && sameDay?.available === true;

      /**
       * The distance this group's delivery charge is priced against.
       *
       * A Same-Day group already had its distance computed by the eligibility
       * check just above — reused, not recomputed. A Grocery group (always our
       * own rider) is measured fresh from this group's own seller to the
       * destination. Anything else (a non-Same-Day Ecommerce group, courier-
       * carried) is left undefined — priceOrder() falls back to the flat
       * admin fee there, since there is no rider leg to price.
       */
      const groupDistanceKm = sameDayApplies
        ? sameDay.distanceKm
        : (first.channel === CHANNEL.GROCERY ? quickDeliveryDistanceKm(seller, destination) : undefined);

      let groupCoupon = null;
      if (couponCode) {
        const base = priceOrder(groupLines, user, null, null, groupDistanceKm);
        const applied = await applyCouponCode(couponCode, {
          items: groupLines.map(l => ({ ...l, type: l.channel, categoryId: l.product?.category })),
          subtotal: base.subtotal,
          user,
          deliveryCharge: base.deliveryCharge
        });
        if (applied.ok) {
          groupCoupon = applied;
        }
      }
      let pricing = priceOrder(groupLines, user, groupCoupon, sameDayApplies ? sameDay : null, groupDistanceKm);
      if (first.fulfillmentType === 'digital') pricing = { ...pricing, deliveryCharge: 0, standardFee: 0, sameDayFee: 0, sameDayIncentive: 0, totalAmount: pricing.subtotal - pricing.couponDiscount };
      if (purchaseMode === 'wholesale') {
        const cents = groupLines.reduce((sum, line) => sum + Math.round(line.price * 100) * line.qty, 0);
        if (!Number.isSafeInteger(cents) || !Number.isSafeInteger(Math.round(pricing.totalAmount * 100))) throw httpError(400, 'Wholesale total exceeds the supported limit');
      }

      groups.push({
        key,
        salesChannel: purchaseMode,
        fulfillmentType: first.fulfillmentType,
        channel: first.channel,
        // One method per group by construction (see groupKeyFor). Undefined for Quick and digital.
        deliveryMethod: first.deliveryMethod,
        fulfillmentOwner: fulfillmentOwnerFor(first.deliveryMethod),
        // Self Delivery: true = the address is inside the seller's area; null = no pincode yet.
        ...(selfDeliveryServiceable !== undefined ? { selfDeliveryServiceable } : {}),
        seller: seller ? {
          _id: seller._id,
          name: seller.storeDetails?.name || seller.businessName,
          phone: seller.storeDetails?.phone || '',
          address: [
            seller.storeDetails?.address,
            seller.storeDetails?.city,
            seller.storeDetails?.state,
            seller.storeDetails?.pincode,
          ].filter(Boolean).join(', '),
          city: seller.storeDetails?.city,
        } : null,

        deliveryMode: sameDayApplies ? DELIVERY_MODE.SAME_DAY
          : (first.channel === CHANNEL.ECOM ? DELIVERY_MODE.SCHEDULED : null),
        // What was asked for, which is not always what can be given.
        requestedMode: first.deliveryMode,
        modeChosen: first.modeChosen,
        deliveryType: resolveDeliveryType(groupLines.map(line => ({ type: line.channel })), sameDayApplies ? DELIVERY_MODE.SAME_DAY : null),

        /**
         * Each line already in the shape an Order stores.
         *
         * Checkout turns a group straight into an order, and the two extra fields
         * here — who sells it and which storefront it came from — are the only
         * ones an Order needs that a cart line does not already carry. Adding them
         * once, from the products already loaded above, is what lets checkout
         * create N orders without going back to the database per line.
         */
        productTax: pricing.productTax,
        items: groupLines.map((l, index) => ({
          // The cart line's own id — what PUT /api/cart/:itemId needs when the
          // shopper changes this group's delivery mode.
          itemId: l._id,
          productId: l.productId,
          variantId: l.inventory?.variantId || null,
          sku: l.inventory?.sku,
          variantName: l.inventory?.variantName,
          variantAttributes: l.inventory?.attributes || [],
          unitSnapshot: l.inventory?.unit,
          weightSnapshot: l.inventory?.weight,
          name: l.product?.name || l.name,
          image: l.product?.images?.[0] || l.image,
          qty: l.qty,
          price: l.price,
          wholesaleSnapshot: l.wholesaleSnapshot,
          campaignId: l.campaignId,
          lineTotal: pricing.productTax.lines[index].grossPaise / 100,
          productTax: { ...pricing.productTax.lines[index], version: pricing.productTax.version },
          available: l.available,
          fulfillmentType: l.fulfillmentType,
          deliveryMethod: l.deliveryMethod,
          // A retail cart line stores the list price it was added at, so it is compared with today's
          // list price. Comparing it with the campaign price flagged every item on a deal as
          // "Price changed" the moment it was added (QA #3).
          priceChanged: l.product?.fulfillmentType === 'digital' || purchaseMode === 'wholesale'
            ? Number(l.basePrice ?? l.price) !== Number(l.product?.fulfillmentType === 'digital' ? l.price : lines.find(line => String(line._id) === String(l._id))?.price)
            : Number(l.originalPrice ?? l.basePrice ?? l.price) !== Number(lines.find(line => String(line._id) === String(l._id))?.price),
          stock: l.inventory?.stock,
          type: l.product?.type || l.channel,
          sellerId: l.product?.sellerId || l.sellerId,
          shgStoreId: l.shgStoreId,
          additionalMessage: l.additionalMessage || '',
          // Frozen Easy Returns terms; createOrdersFromGroups applies easyReturnPolicy to the order item.
          ...(l.returnOption ? (({ returnPolicy, ...fields }) => ({ ...fields, easyReturnPolicy: returnPolicy }))(easyReturnOrderFields(l.product, l.returnOption, l.price)) : {}),
          // What the basket needs to offer switching options (display only; the server re-prices on change).
          ...(l.returnOption ? { easyReturnsOffer: { extraCharge: l.product.easyReturns.extraCharge, windowDays: l.product.easyReturns.windowDays } } : {}),
        })),
        itemCount: groupLines.reduce((n, l) => n + l.qty, 0),

        subtotal: pricing.subtotal,
        couponDiscount: pricing.couponDiscount,
        standardFee: pricing.standardFee,
        sameDayFee: pricing.sameDayFee,
        sellerIncentive: pricing.sameDayIncentive,
        deliveryCharge: pricing.deliveryCharge,
        total: pricing.totalAmount,
        // What Cash on Delivery would add to this delivery (null = no fee). Not part of `total`.
        // Set below by checkoutCodFees: the fee is charged once for the whole checkout.
        codFee: null,

        /**
         * Both options for this group, with the reason behind the refused one.
         * Null when there is no address yet — "we cannot say" is a different thing
         * from "not available", and a cart must not show the second when it means
         * the first.
         */
        sameDayOption: first.channel === CHANNEL.ECOM ? sameDay : null,
        scheduledAvailable: first.channel === CHANNEL.ECOM,
      });
    } catch (error) {
      // Basket preview: a store that cannot serve this address (out of range, not approved, outside its Self
      // Delivery area) blocks only its own items, with the reason on each one, so the customer sees what to
      // remove. Placing an order (isolateGroupErrors off) still refuses the whole checkout.
      if (!isolateGroupErrors || ![400, 409].includes(error.status)) throw error;
      groups.push(unavailableGroup({ key, groupLines, seller: sellers.get(String(groupLines[0].sellerId)), purchaseMode, reason: error.message }));
    }
  }

  // Cash on Delivery for the whole checkout: refused when any group is Self Delivery (prepaid only).
  // Blocked stores (basket preview only) are left out of every figure below.
  const priced = groups.filter((g) => !g.blocked);
  const cod = codAvailabilityFor(priced.map((g) => g.deliveryMethod));
  if (cod.available) checkoutCodFees(priced, codSetting).forEach((fee, index) => { priced[index].codFee = fee; });

  /**
   * Charged per group, not per basket.
   *
   * Two shops are two trips, two riders and two payouts; folding them into one
   * fee would mean the platform quietly funding the second. Each group ran
   * through the same `priceOrder` an ordinary order runs through, so the
   * threshold and any coupon applied to it exactly as they would have.
   */
  const totals = priced.reduce((t, g) => ({
    subtotal: sumMoney(t.subtotal, g.subtotal),
    deliveryCharge: sumMoney(t.deliveryCharge, g.deliveryCharge),
    sameDayPremium: sumMoney(t.sameDayPremium, g.sameDayFee || 0, g.sellerIncentive || 0),
    couponDiscount: sumMoney(t.couponDiscount, g.couponDiscount || 0),
    totalAmount: sumMoney(t.totalAmount, g.total),
    codFeeTotal: sumMoney(t.codFeeTotal, g.codFee?.codFeeTotal || 0),
    itemCount: t.itemCount + g.itemCount,
  }), { subtotal: 0, deliveryCharge: 0, sameDayPremium: 0, couponDiscount: 0, totalAmount: 0, codFeeTotal: 0, itemCount: 0 });

  for (const k of Object.keys(totals)) totals[k] = Number(totals[k].toFixed(2));
  if (purchaseMode === 'wholesale' && !Number.isSafeInteger(Math.round(totals.totalAmount * 100))) throw httpError(400, 'Wholesale total exceeds the supported limit');

  totals.productTax = summarizeProductGst(priced.flatMap(group => group.productTax.lines));
  totals.codFeeDescription = priced.find(group => group.codFee)?.codFee.codFeeDescription;
  totals.codFeeOrders = priced.filter(group => group.codFee).length;
  // Wholesale minimum order value (products only); checkout keeps Place Order disabled until met.
  if (purchaseMode === 'wholesale') totals.wholesaleMinimum = wholesaleMinimumState(priced, await resolveWholesaleSetting(), purchaseMode);
  return {
    groups,
    items: groups.flatMap((g) => g.items),
    totals,
    // Checkout keeps Place Order disabled while this is true.
    needsDeliveryChoice: false,
    // Which payment methods this basket allows, with the reason when COD is not one of them.
    payment: { cod },
  };
};

export default buildFulfilmentGroups;
