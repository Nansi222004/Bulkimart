// Ports of frontend/src/modules/Seller/utils/{sellerOrderAmounts,sellerTimeline}.js and OrdersTab helpers.
// These pick which server field to show. They never compute amounts.

export function sellerOrderTotal(order) {
  if (Number.isFinite(order.pricing?.totalAmount)) return { label: 'Order total', value: order.pricing.totalAmount };
  if (Number.isFinite(order.sellerAmounts?.customerItemsTotal)) return { label: 'Your items after discounts', value: order.sellerAmounts.customerItemsTotal };
  return { label: 'Item subtotal', value: order.subtotal ?? order.pricing?.subtotal };
}

export function sellerPricingRows(order) {
  const amounts = order.sellerAmounts;
  const pricing = order.pricing;
  if (amounts?.totalDiscount != null) {
    return [
      ['Items subtotal', amounts.subtotal], ['Item discount', amounts.discount], ['Coupon discount', amounts.couponDiscount],
      ['CDS discount', amounts.cdsDiscount], ['Coin discount', amounts.coinDiscount],
      ...(pricing ? [['Delivery charge', pricing.deliveryCharge], ['Tax', pricing.tax ?? pricing.taxAmount], ['Tip', pricing.tipAmount], ['COD handling fee', pricing.codFeeTotal]] : []),
      [pricing ? 'Order total' : 'Your items after discounts', pricing?.totalAmount ?? amounts.customerItemsTotal],
    ].filter(([label, value]) => value != null && ((!label.toLowerCase().includes('discount') && label !== 'COD handling fee') || value > 0));
  }
  const labels = {
    subtotal: 'Items subtotal', discount: 'Item discount', couponDiscount: 'Coupon discount', cdsDiscount: 'CDS discount',
    coinDiscount: 'Coin discount', deliveryCharge: 'Delivery charge', tax: 'Tax', taxAmount: 'Tax', totalAmount: 'Order total', tipAmount: 'Tip', codFeeTotal: 'COD handling fee',
  };
  return pricing
    ? Object.entries(pricing).filter(([key, value]) => labels[key] && (key !== 'codFeeTotal' || value > 0)).map(([key, value]) => [labels[key], value])
    : [['Seller items subtotal', order.subtotal]];
}

export const sellerTimeline = (timeline) => (timeline || []).filter((event) =>
  !(event.status === 'placed' && /^online payment verified\.?$/i.test(String(event.note || '').trim())));

// Actions come from the authorized order API. Missing data shows no buttons (fail closed).
export const actionsFor = (order) => (Array.isArray(order?.permittedActions) ? order.permittedActions : []);

const rupees = (paise) => `₹${Math.round(Number(paise || 0) / 100)}`;
// Before cancelling an accepted order: where the seller stands (GET /cancel-standing). Only accepted orders count.
export const cancelWarning = (s) => {
  if (!s) return 'Cancelling an accepted order is counted against your store. Our team is alerted.';
  const next = s.cancelledInWindow + 1;
  if (!s.nextOverLimit) return `This will be cancellation ${next} of ${s.freeCancels} allowed in ${s.windowDays} days (a warning, no charge). Our team is alerted and may call you.`;
  return s.nextPenaltyPaise > 0
    ? `You have already cancelled ${s.cancelledInWindow} accepted orders in ${s.windowDays} days. This one costs ${rupees(s.nextPenaltyPaise)}, taken from your payable earnings.`
    : `You have already cancelled ${s.cancelledInWindow} accepted orders in ${s.windowDays} days. Our team is alerted; penalties may apply.`;
};

export const byCourier = (order) =>
  order.deliveryType ? order.deliveryType === 'shiprocket' : order.channel === 'ecommerce';

export const ORDER_LABEL = {
  placed: 'New', confirmed: 'Confirmed', preparing: 'Preparing', dispatched: 'Dispatched',
  out_for_delivery: 'Out for delivery', delivered: 'Delivered', cancelled: 'Cancelled',
  return_requested: 'Return requested', returned: 'Returned', refunded: 'Refunded',
};

// Stages: New → Accepted → Preparing → Ready to ship → Shipped → Delivered (and Cancelled / Returns).
export const ORDER_TABS = [
  { label: 'All', value: 'all' },
  { label: 'Pending', value: 'pending' },
  { label: 'New', value: 'placed' },
  { label: 'Accepted', value: 'confirmed' },
  { label: 'Preparing', value: 'preparing' },
  { label: 'Ready to ship', value: 'ready' },
  { label: 'Shipped', value: 'dispatched' },
  { label: 'Delivered', value: 'delivered' },
  { label: 'Cancelled', value: 'cancelled' },
  { label: 'Returns', value: 'returns' },
];

/** Packed and waiting for its pickup: marked ready, delivery chosen, or a courier waybill booked. */
export const isReadyToShip = (order) => order.status === 'preparing' && Boolean(order.fulfillment?.readyAt || order.fulfillment?.method || order.shiprocket?.awb);

// Same tab matching as web OrdersTab.
export const matchesOrderTab = (order, tab) => {
  if (tab === 'all') return true;
  if (tab === 'pending') return ['placed', 'confirmed', 'preparing'].includes(order.status);
  if (tab === 'returns') return ['return_requested', 'returned', 'refunded'].includes(order.status);
  if (tab === 'preparing') return order.status === 'preparing' && !isReadyToShip(order);
  if (tab === 'ready') return isReadyToShip(order);
  if (tab === 'dispatched') return ['dispatched', 'out_for_delivery'].includes(order.status);
  return order.status === tab;
};
