import { ecommerceOrderRow } from './ecommerceOrderDisplay';
import { orderStatusLabel } from './adminOrderText';

const minutesText = minutes => minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;

/** "Delivered in 7 min", "Open 12 min", or "—" (cancelled, returned or no placement time). */
export function timeTaken(order, now = Date.now()) {
  const placed = new Date(order.createdAt || order.timeline?.find(t => t.status === 'placed')?.timestamp || NaN).getTime();
  if (Number.isNaN(placed)) return '—';
  if (order.status === 'delivered') {
    const done = new Date(order.timeline?.find(t => t.status === 'delivered')?.timestamp || NaN).getTime();
    return Number.isNaN(done) ? '—' : `Delivered in ${minutesText(Math.max(0, Math.round((done - placed) / 60000)))}`;
  }
  if (['placed', 'confirmed', 'preparing', 'dispatched', 'out_for_delivery'].includes(order.status)) {
    const minutes = Math.max(0, Math.round((now - placed) / 60000));
    return minutes >= 24 * 60 ? `Open ${Math.floor(minutes / 1440)} days` : `Open ${minutesText(minutes)}`;
  }
  return '—';
}

export function quickCommerceOrderRow(order) {
  const stores = [...new Set((order.items || []).map(item => item.sellerId?.storeDetails?.name || item.sellerId?.businessName).filter(Boolean))];
  const rider = order.deliveryPartnerId?.userId;
  return {
    id: order.orderNo || order._id,
    customer: order.shippingAddress?.name || order.userId?.name || order.userId?.phone || 'Customer',
    hub: stores.join(', ') || 'Store not recorded',
    rider: rider?.name || rider?.phone || (order.deliveryPartnerId ? 'Rider name not recorded' : 'Not assigned'),
    // QA #66: no delivery time is promised for Quick orders (checkout says "arranged after store acceptance"),
    // so the column shows how long the order took, or how long an open order has been waiting.
    eta: timeTaken(order),
    amount: ecommerceOrderRow(order).amount,
    status: orderStatusLabel(order.status, 'grocery'),
  };
}
