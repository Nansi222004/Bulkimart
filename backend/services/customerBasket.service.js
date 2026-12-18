import { summarizeProductGst } from './productGst.service.js';
import { createHash } from 'node:crypto';
import Cart from '../models/Cart.js';
import { buildFulfilmentGroups } from './fulfilmentGroups.service.js';
import { wholesaleQuoteHash } from './wholesaleQuote.service.js';
import { sumMoney } from '../utils/money.js';
import { httpError } from '../utils/response.js';
import { checkoutCodFees, resolveCodChargeSetting } from './codCharge.service.js';
import { resolveWholesaleSetting, wholesaleMinimumState } from './wholesaleMinimum.service.js';
import { codAvailabilityFor } from './deliveryMethod.service.js';

// Aggregate the existing documents. No fourth cart, migration or client prices.
export const buildCustomerBasket = async ({ userId, user, destination, session, preview = false, couponCode }) => {
  let query = Cart.find({ userId, channel: { $in: ['grocery', 'ecommerce', 'wholesale'] } });
  if (session) query = query.session(session);
  const carts = await query.lean();
  const couponCart = carts.filter(cart => cart.items?.length);
  const canQuoteCoupon = couponCart.length === 1 && couponCart[0].channel !== 'wholesale';
  const groups = [], warnings = [];
  let wholesaleHash = null;
  for (const mode of ['retail', 'wholesale']) {
    const selected = carts.filter(cart => (cart.channel === 'wholesale') === (mode === 'wholesale') && cart.items?.length);
    if (!selected.length) continue;
    try {
      // Preview: a store that cannot serve the address blocks only its own items (with the reason on them), not the
      // whole basket. Placing the order (preview off) still refuses while any such item remains.
      const part = await buildFulfilmentGroups({ userId, user, destination, purchaseMode: mode, session, includeDigital: preview, isolateGroupErrors: preview });
      if (mode === 'wholesale') wholesaleHash = wholesaleQuoteHash(part);
      groups.push(...part.groups.map(group => ({ ...group, key: `${mode}:${group.key}`, salesChannel: mode })));
      for (const group of part.groups) if (group.blocked && group.unavailableReason && !warnings.includes(group.unavailableReason)) warnings.push(group.unavailableReason);
    } catch (error) {
      if (!preview || ![400, 409].includes(error.status)) throw error;
      warnings.push(error.message);
      // Preserve invalid lines for review/removal; never present cached money as a quote.
      for (const cart of selected) groups.push({ key: `invalid:${cart._id}`, salesChannel: mode,
        channel: cart.channel, valid: false, seller: null,
        items: cart.items.map(item => ({ itemId: item._id, productId: item.productId, variantId: item.variantId,
          name: item.name, variantName: item.variantName, qty: item.qty, available: false,
          additionalMessage: item.additionalMessage })), total: null });
    }
  }
  // Only a single delivery can redeem a coupon at checkout. Quote it under
  // exactly that condition, so the basket never advertises an unusable saving.
  if (preview && couponCode && canQuoteCoupon && groups.length === 1 && groups[0].valid !== false) {
    const quoted = await buildFulfilmentGroups({ userId, user, destination, purchaseMode: 'retail', session, includeDigital: true, couponCode });
    if (quoted.groups.length === 1) groups[0] = { ...quoted.groups[0], key: `retail:${quoted.groups[0].key}`, salesChannel: 'retail' };
  }
  if (!preview && groups.some(group => group.items.some(item => item.fulfillmentType === 'digital'))) throw httpError(400, 'Digital products require their existing digital checkout');
  if (!preview && groups.some(group => group.requestedMode === 'same_day' && group.deliveryMode !== 'same_day')) throw httpError(409, 'Same-day delivery is no longer available. Review your basket.');
  const items = groups.flatMap(group => group.items);
  const demand = new Map();
  for (const item of items) {
    if (item.fulfillmentType === 'digital') continue;
    const key = `${item.productId}:${item.variantId || 'root'}`;
    demand.set(key, (demand.get(key) || 0) + item.qty);
  }
  for (const item of items) {
    if (item.stock != null && item.fulfillmentType !== 'digital' && demand.get(`${item.productId}:${item.variantId || 'root'}`) > item.stock) {
      item.available = false;
      item.unavailableReason = item.unavailableReason || (item.stock > 0 ? `Only ${item.stock} left. Lower the quantity or remove this item.` : 'Out of stock. Remove this item to continue.');
      if (preview) warnings.push(`Combined quantity exceeds available stock for ${item.name}.`);
    }
  }
  if (preview && items.some(item => item.fulfillmentType === 'digital') && items.some(item => item.fulfillmentType !== 'digital')) warnings.push('Digital and physical products require separate checkout.');
  if (preview && groups.some(group => group.requestedMode === 'same_day' && group.deliveryMode !== 'same_day')) warnings.push('Same-day delivery is no longer available. Choose Scheduled or review your basket.');
  const valid = !warnings.length && groups.every(group => group.items.every(item => item.available !== false));
  // Retail and Wholesale were priced separately above; the COD fee is once for the whole basket.
  // Cash on Delivery is refused for the whole basket when any delivery is Self Delivery (prepaid only).
  const cod = codAvailabilityFor(groups.map(group => group.deliveryMethod));
  if (valid && cod.available) { const codSetting = await resolveCodChargeSetting(); checkoutCodFees(groups, codSetting).forEach((fee, index) => { groups[index].codFee = fee; }); }
  const totals = valid ? groups.reduce((total, group) => ({
    subtotal: sumMoney(total.subtotal, group.subtotal), deliveryCharge: sumMoney(total.deliveryCharge, group.deliveryCharge),
    sameDayPremium: sumMoney(total.sameDayPremium, group.sameDayFee || 0, group.sellerIncentive || 0),
    couponDiscount: sumMoney(total.couponDiscount, group.couponDiscount || 0), totalAmount: sumMoney(total.totalAmount, group.total),
    // Extra payable only if the customer picks Cash on Delivery (see codCharge.service.js).
    codFeeTotal: sumMoney(total.codFeeTotal, group.codFee?.codFeeTotal || 0),
    itemCount: total.itemCount + group.items.reduce((n, item) => n + item.qty, 0),
  }), { subtotal: 0, deliveryCharge: 0, sameDayPremium: 0, couponDiscount: 0, totalAmount: 0, codFeeTotal: 0, itemCount: 0 }) : null;
  if (totals) totals.productTax = summarizeProductGst(groups.flatMap(group => group.productTax.lines));
  if (totals) { totals.codFeeDescription = groups.find(group => group.codFee)?.codFee.codFeeDescription; totals.codFeeOrders = groups.filter(group => group.codFee).length; }
  // Wholesale minimum order value: only the Wholesale deliveries count; retail never has one.
  if (totals) totals.wholesaleMinimum = wholesaleMinimumState(groups, await resolveWholesaleSetting(), 'basket');
  const basketHash = valid ? createHash('sha256').update(JSON.stringify(groups.map(group => ({
    key: group.key, quote: wholesaleQuoteHash({ groups: [group] }),
    requestedMode: group.requestedMode,
    lines: group.items.map(item => String(item.itemId)),
  })))).digest('hex') : null;
  return { groups, items: groups.flatMap(group => group.items), totals, valid, warnings,
    purchaseMode: 'basket', quoteHash: wholesaleHash, basketHash, needsDeliveryChoice: false, payment: { cod },
    cartSnapshots: carts.filter(cart => cart.items?.length).map(cart => ({ id: cart._id, version: cart.__v ?? 0, channel: cart.channel })) };
};
