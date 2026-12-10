import Notification from '../models/Notification.js';
import { notifyAllAdmins, notifySeller, notifyRider, NOTIFICATION_EVENT } from './notification.service.js';

/**
 * Bell + push alerts for the Bulkimart warehouse team (FBB). Each alert has a dedupe key, so a retry or the
 * order sweep never sends it twice. The route opens the matching section of Admin → FBB Warehouse & Orders.
 * Alerts are best effort: a failure is logged and never fails the seller's or customer's action.
 */
const route = (section) => `/admin/fbb?section=${section}`;
const logFailure = (what) => (error) => console.error(`[NOTIFICATION] FBB ${what} alert failed:`, error.message);

/** A seller listed a new FBB product, or moved an existing one to FBB: their stock is on its way to the warehouse. */
export const alertAdminsNewFbbProduct = (product, { sellerName, converted = false } = {}) => notifyAllAdmins({
  event: NOTIFICATION_EVENT.SYSTEM,
  dedupeKey: `fbb-product:${product._id}`,
  title: converted ? 'Product moved to FBB' : 'New FBB product',
  message: `${sellerName || product.sellerName || 'A seller'} ${converted ? 'moved' : 'listed'} "${product.name}" for Fulfilled by Bulkimart. When their stock arrives, count it under Receiving.`,
  metadata: { productId: product._id, sellerId: product.sellerId },
  route: route('products'),
}).catch(logFailure('product'));

/** An FBB order is placed (and paid, if online): the warehouse must accept, pick and pack it. */
export const alertAdminsNewFbbOrder = async (order) => {
  if (order?.fbb?.status !== 'awaiting_acceptance') return;
  const dedupeKey = `fbb-order:${order._id}`;
  // notifyAllAdmins stores one row per admin as `<key>:<adminId>`; skip the work once any exists (the sweep re-runs).
  if (await Notification.exists({ dedupeKey: { $regex: `^${dedupeKey}:` } })) return;
  await notifyAllAdmins({
    event: NOTIFICATION_EVENT.SYSTEM,
    dedupeKey,
    title: 'New FBB order to fulfil',
    message: `Order ${order.orderNo} must ship from the Bulkimart warehouse. Accept it, then pick and pack.`,
    metadata: { orderId: order._id },
    route: route('orders'),
  }).catch(logFailure('order'));
};

/* ------------------------------------------------------------------ seller side ---------------------------------- */
const sellerRoute = '/seller/fbb';
const units = (receipt, k) => (receipt.lines || []).reduce((sum, l) => sum + (Number(l[k]) || 0), 0);

/** The warehouse counted the seller's delivery (draft receipt): tell the seller it arrived and is being checked. */
export const alertSellerStockArrived = (receipt) => notifySeller(receipt.sellerId, {
  event: NOTIFICATION_EVENT.SYSTEM,
  dedupeKey: `fbb-receipt-arrived:${receipt._id}`,
  title: 'Your stock reached the warehouse',
  message: `Delivery ${receipt.receiptNo}: ${units(receipt, 'receivedQty')} units received and being checked. They go on sale once verified.`,
  route: sellerRoute,
}).catch(logFailure('seller arrival'));

/** The receipt is posted: accepted units are on sale. Mentions damaged / rejected / missing units, if any. */
export const alertSellerStockPosted = (receipt) => {
  const problems = [['damagedQty', 'damaged'], ['rejectedQty', 'rejected'], ['missingQty', 'missing']]
    .map(([k, label]) => [units(receipt, k), label]).filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`);
  return notifySeller(receipt.sellerId, {
    event: NOTIFICATION_EVENT.SYSTEM,
    dedupeKey: `fbb-receipt-posted:${receipt._id}`,
    title: 'Your FBB stock is on sale',
    message: `Delivery ${receipt.receiptNo}: ${units(receipt, 'acceptedQty')} units accepted and now on sale${problems.length ? ` (${problems.join(', ')})` : ''}.`,
    route: sellerRoute,
  }).catch(logFailure('seller posted'));
};

/** A seller says stock is on its way to the warehouse ("I've sent stock"). */
export const alertAdminsShipmentSent = (shipment, { sellerName, warehouseName } = {}) => {
  const units = (shipment.lines || []).reduce((n, l) => n + (Number(l.qty) || 0), 0);
  const via = [shipment.courier, shipment.trackingNo && `tracking ${shipment.trackingNo}`].filter(Boolean).join(', ');
  return notifyAllAdmins({
    event: NOTIFICATION_EVENT.SYSTEM,
    dedupeKey: `fbb-shipment:${shipment._id}`,
    title: 'FBB stock on the way',
    message: `${sellerName || 'A seller'} sent ${units} units (${shipment.lines.length} product${shipment.lines.length === 1 ? '' : 's'}) to ${warehouseName || 'the warehouse'}${via ? ` via ${via}` : ''}. Shipment ${shipment.shipmentNo}.`,
    metadata: { sellerId: shipment.sellerId },
    route: route('receiving'),
  }).catch(logFailure('shipment'));
};

/* ------------------------------------------------------------------ Bulkimart Pickup -------------------------- */
// Pickup requests (models/FbbShipment.js, pickupMode bulkimart_pickup) and pickup subscriptions. Each alert
// is best effort and deduped; a status that can repeat (rescheduling) keys on the time it happened.
const SLOT = { '09-12': '9 AM – 12 PM', '12-15': '12 PM – 3 PM', '15-18': '3 PM – 6 PM', '18-21': '6 PM – 9 PM' };
const unitCount = (shipment) => (shipment.lines || []).reduce((n, l) => n + (Number(l.qty) || 0), 0);
const stamp = (d) => new Date(d || Date.now()).getTime();
const dispatchText = (d) => (d?.method === 'courier' ? `Courier ${d.courierName} (AWB ${d.awbNumber})` : d ? `${d.method === 'rider' ? 'Rider' : 'Driver'} ${d.driverName}${d.driverPhone ? ` (${d.driverPhone})` : ''}${d.vehicleNo ? `, vehicle ${d.vehicleNo}` : ''}` : '');

/** A seller asked Bulkimart to collect stock: the warehouse team must schedule it. */
export const alertAdminsPickupRequested = (shipment, { sellerName, warehouseName } = {}) => notifyAllAdmins({
  event: NOTIFICATION_EVENT.SYSTEM,
  dedupeKey: `fbb-pickup-requested:${shipment._id}`,
  title: 'New stock pickup request',
  message: `${sellerName || 'A seller'} requested a pickup of ${unitCount(shipment)} units (${shipment.packageDetails?.boxes || '?'} boxes, about ${shipment.packageDetails?.totalWeightKg || '?'} kg) for ${warehouseName || 'the warehouse'}, preferred ${shipment.preferredPickupDate} ${SLOT[shipment.preferredSlot] || ''}. Pickup ${shipment.shipmentNo}.`,
  metadata: { sellerId: shipment.sellerId, shipmentId: shipment._id },
  route: route('pickups'),
}).catch(logFailure('pickup request'));

export const alertSellerPickupRequested = (shipment) => notifySeller(shipment.sellerId, {
  event: NOTIFICATION_EVENT.SYSTEM,
  dedupeKey: `fbb-pickup-submitted:${shipment._id}`,
  title: 'Pickup requested',
  message: `We received pickup request ${shipment.shipmentNo}. Bulkimart will schedule the collection and tell you the date, time and rider.`,
  route: sellerRoute,
}).catch(logFailure('seller pickup request'));

export const alertSellerPickupScheduled = (shipment, { changed = false } = {}) => notifySeller(shipment.sellerId, {
  event: NOTIFICATION_EVENT.SYSTEM,
  dedupeKey: `fbb-pickup-scheduled:${shipment._id}:${stamp(shipment.scheduledAt)}`,
  title: changed ? 'Pickup schedule changed' : 'Pickup scheduled',
  message: `Pickup ${shipment.shipmentNo}: ${shipment.pickupDispatch?.pickupDate} ${SLOT[shipment.pickupDispatch?.slot] || ''}. ${dispatchText(shipment.pickupDispatch)} will collect it. Keep the boxes and invoice ready.`,
  route: sellerRoute,
}).catch(logFailure('seller pickup scheduled'));

export const alertSellerPickupCollected = (shipment) => notifySeller(shipment.sellerId, {
  event: NOTIFICATION_EVENT.SYSTEM,
  dedupeKey: `fbb-pickup-collected:${shipment._id}`,
  title: 'Stock collected',
  message: `Pickup ${shipment.shipmentNo}: your stock was collected and is on its way to the warehouse. You will be told when it is counted.`,
  route: sellerRoute,
}).catch(logFailure('seller pickup collected'));

export const alertSellerPickupCancelled = (shipment, { byAdmin = false, restored = false } = {}) => notifySeller(shipment.sellerId, {
  event: NOTIFICATION_EVENT.SYSTEM,
  dedupeKey: `fbb-pickup-cancelled:${shipment._id}`,
  title: 'Pickup cancelled',
  message: `Pickup ${shipment.shipmentNo} was cancelled${byAdmin ? ' by Bulkimart' : ''}${shipment.cancellation?.reason ? `: ${shipment.cancellation.reason}` : ''}.${restored ? ' The pickup was added back to your package.' : ''}`,
  route: sellerRoute,
}).catch(logFailure('seller pickup cancelled'));

export const alertAdminsPickupCancelledBySeller = (shipment, { sellerName } = {}) => notifyAllAdmins({
  event: NOTIFICATION_EVENT.SYSTEM,
  dedupeKey: `fbb-pickup-seller-cancelled:${shipment._id}`,
  title: 'Pickup cancelled by seller',
  message: `${sellerName || 'A seller'} cancelled pickup ${shipment.shipmentNo}${shipment.cancellation?.reason ? `: ${shipment.cancellation.reason}` : ''}. If a rider or driver was booked, tell them.`,
  metadata: { sellerId: shipment.sellerId, shipmentId: shipment._id },
  route: route('pickups'),
}).catch(logFailure('seller pickup cancellation'));

export const alertRiderPickupAssigned = (partnerId, shipment, { changed = false } = {}) => notifyRider(partnerId, {
  event: NOTIFICATION_EVENT.SYSTEM,
  dedupeKey: `fbb-pickup-rider:${shipment._id}:${partnerId}:${stamp(shipment.scheduledAt)}`,
  title: changed ? 'Stock pickup updated' : 'Stock pickup assigned',
  message: `Collect ${shipment.packageDetails?.boxes || ''} boxes from ${shipment.pickupAddress?.storeName || 'the seller'}, ${[shipment.pickupAddress?.line, shipment.pickupAddress?.city, shipment.pickupAddress?.pincode].filter(Boolean).join(', ')} (${shipment.pickupAddress?.phone || ''}) on ${shipment.pickupDispatch?.pickupDate} ${SLOT[shipment.pickupDispatch?.slot] || ''} and bring them to the Bulkimart warehouse. Pickup ${shipment.shipmentNo}.`,
  metadata: { shipmentId: shipment._id },
  route: '/delivery/dashboard',
}).catch(logFailure('rider pickup'));

export const alertRiderPickupReleased = (partnerId, shipment) => notifyRider(partnerId, {
  event: NOTIFICATION_EVENT.SYSTEM,
  dedupeKey: `fbb-pickup-rider-released:${shipment._id}:${partnerId}:${stamp(shipment.updatedAt)}`,
  title: 'Stock pickup cancelled',
  message: `You no longer need to collect pickup ${shipment.shipmentNo}.`,
  metadata: { shipmentId: shipment._id },
  route: '/delivery/dashboard',
}).catch(logFailure('rider pickup release'));

/** An FBB Service Subscription was paid (or granted): it is active now or queued after the current one. */
export const alertSellerSubscriptionActive = (sub, { granted = false } = {}) => {
  const starts = sub.startsAt ? new Date(sub.startsAt) : null;
  const ends = sub.expiresAt ? new Date(new Date(sub.expiresAt).getTime() - 1) : null;
  const day = (d) => (d ? d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const later = starts && starts.getTime() > Date.now() + 60 * 1000;
  return notifySeller(sub.sellerId, {
    event: NOTIFICATION_EVENT.SYSTEM,
    dedupeKey: `fbb-subscription-active:${sub._id}`,
    title: granted ? 'FBB subscription added' : 'FBB subscription active',
    message: `${sub.planSnapshot?.name || 'Your FBB Service Subscription'} ${later ? `starts on ${day(starts)} (after your current subscription) and` : 'is active and'} runs until ${day(ends)}. ${sub.pickupsIncluded == null ? 'Unlimited stock pickups included.' : `${sub.pickupsIncluded} stock pickups included.`}`,
    route: sellerRoute,
  }).catch(logFailure('seller subscription'));
};

export const alertSellerSubscriptionCancelled = (sub) => notifySeller(sub.sellerId, {
  event: NOTIFICATION_EVENT.SYSTEM,
  dedupeKey: `fbb-subscription-cancelled:${sub._id}`,
  title: 'FBB subscription cancelled',
  message: `Bulkimart cancelled your FBB Service Subscription ${sub.subscriptionNo}${sub.cancelReason ? `: ${sub.cancelReason}` : ''}. Pickups already requested continue. Contact support with any questions.`,
  route: sellerRoute,
}).catch(logFailure('seller subscription cancelled'));
