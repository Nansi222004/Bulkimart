import { vendorTransitions, COURIER_DELIVERY_TYPES } from '../constants/enums.js';
/** A courier cancellation is open or running: the parcel must not be handed over meanwhile. */
export const cancellationPending = order => ['requested', 'cancelling', 'awaiting_provider', 'uncertain', 'confirmed'].includes(order?.shiprocket?.cancellation?.state);

export const shipmentLocked = order => Boolean(order.shiprocket?.orderId || order.shiprocket?.shipmentId
  || ['creating', 'assigning', 'reconciliation_required'].includes(order.shiprocket?.status));

/**
 * Sent to Bulkimart riders but no rider holds it yet (still searching, or nobody took it / the rider gave it
 * back): the store may still cancel it with a reason. `deliveryId` must already be cleared for a trip the rider
 * released (see the seller order list). Once a rider accepts, the claim sets deliveryPartnerId and this is false.
 */
export const unclaimedRiderDispatch = order => order.status === 'dispatched'
  && !COURIER_DELIVERY_TYPES.includes(order.deliveryType) && !order.externalShipment
  && !order.deliveryPartnerId && !order.deliveryId && !shipmentLocked(order);

export function sellerOrderActions(order, paymentReady = true) {
  // Fulfilled by Bulkimart: view only for the seller.
  if (order.fulfillmentOwner === 'bulkimart') return [];
  if (['creating', 'assigning', 'reconciliation_required'].includes(order.shiprocket?.status)) return [];
  const actions = [];
  const transitions = vendorTransitions(order.deliveryType)[order.status] || [];
  const locked = shipmentLocked(order) || Boolean(order.deliveryId || order.deliveryPartnerId);
  if (!paymentReady) return [];
  if (order.status === 'dispatched' && !COURIER_DELIVERY_TYPES.includes(order.deliveryType) && !order.deliveryPartnerId && !order.deliveryId) {
    actions.push({ setup: true, label: 'Reassign delivery partner' });
  }
  if (transitions.includes('confirmed')) actions.push({ to: 'confirmed', label: 'Accept order' });
  if (order.status === 'confirmed' && order.vendorDecision?.status !== 'accepted') actions.push({ to: 'confirmed', label: 'Accept order' });
  if (transitions.includes('preparing') && order.vendorDecision?.status === 'accepted' && paymentReady) actions.push({ to: 'preparing', label: 'Start preparing' });
  if (order.status === 'preparing' && order.vendorDecision?.status === 'accepted' && paymentReady) {
    if (cancellationPending(order)) { /* being cancelled: never offer the hand-off */ }
    else if (order.deliveryType === 'shiprocket' && order.shiprocket?.awb && order.shiprocket?.courier) actions.push({ to: 'dispatched', label: 'Confirm courier hand-off' });
    else if (!order.fulfillment?.readyAt && !order.fulfillment?.method) actions.push({ to: 'ready_for_pickup', label: 'Ready for pickup' });
    else if (!order.fulfillment?.method) actions.push({ setup: true, label: 'Choose delivery' });
    else if (!COURIER_DELIVERY_TYPES.includes(order.deliveryType)) actions.push({ to: 'dispatched', label: 'Offer to Bulkimart riders' });
    else if (order.shiprocket?.awb && order.shiprocket?.courier) actions.push({ to: 'dispatched', label: 'Confirm courier hand-off' });
  }
  // Existing courier reporting policy remains; internal delivery is rider-only.
  if (transitions.includes('out_for_delivery')) actions.push({ to: 'out_for_delivery', label: 'Out for delivery' });
  // A Shiprocket-booked shipment is marked delivered by Shiprocket's confirmation (courierTracking.service.js),
  // so sellers only get the button for couriers outside Shiprocket.
  const shiprocketBooked = order.deliveryType === 'shiprocket' && order.shiprocket?.orderId && order.shiprocket?.shipmentId;
  // The store delivering a Quick order itself completes it only with the customer's code (selfDeliver action).
  const storeDelivering = order.externalShipment?.kind === 'seller_self';
  if (storeDelivering && order.status === 'out_for_delivery') actions.push({ selfDeliver: true, label: 'Enter delivery code' });
  else if (transitions.includes('delivered') && !shiprocketBooked) actions.push({ to: 'delivered', label: 'Mark delivered' });
  // Booked with Shiprocket and not picked up yet: the store can cancel. The courier booking is cancelled
  // first, automatically (shipmentCancellation.service.js cancelByStore). Hidden while a cancellation is open.
  const cancellation = order.shiprocket?.cancellation?.state;
  const canRequestShipmentCancel = order.deliveryType === 'shiprocket' && order.shiprocket?.orderId && order.status === 'preparing'
    && (order.shiprocket?.trackingRank ?? -1) < 2 && !['open', 'resolving'].includes(order.shiprocket?.exception?.status)
    && !['requested', 'cancelling', 'awaiting_provider', 'uncertain', 'confirmed', 'completed'].includes(cancellation)
    && !order.deliveryId && !order.deliveryPartnerId;
  if (transitions.includes('cancelled') && !locked) actions.push({ to: 'cancelled', label: order.vendorDecision?.status === 'accepted' ? 'Cancel order' : 'Reject', reject: true });
  else if (canRequestShipmentCancel) actions.push({ to: 'cancelled', label: 'Cancel order', reject: true, request: true });
  else if (unclaimedRiderDispatch(order)) actions.push({ to: 'cancelled', label: 'Cancel order', reject: true });
  return actions;
}

