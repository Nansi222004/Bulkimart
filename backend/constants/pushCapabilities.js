/**
 * What an app build can do with a push, as it reports when registering its token (User.pushTokens[].capabilities).
 *
 * seller_quick_ring_v2: the seller app (mobile-seller .../alert/QuickOrderMessagingService.kt) builds the Quick order
 * alert itself and keeps it ringing (FLAG_INSISTENT) until the seller accepts, the order is cancelled
 * ('quick_order_ring_stop') or the acceptance deadline `ringUntil` passes (QA #51). Older builds get the plain
 * notification, which Android plays once.
 */
export const SELLER_NATIVE_RING_CAPABILITY = 'seller_quick_ring_v2';
export const PUSH_CAPABILITIES = Object.freeze([SELLER_NATIVE_RING_CAPABILITY]);

/** Sellers: only a NEW QUICK COMMERCE order rings (owner decision 2026-12-09); test pushes ring too. */
export const isSellerQuickRing = (data) => data?.audience === 'seller'
  && ((data?.event === 'ORDER_CREATED' && data?.orderType === 'grocery') || data?.test === 'true');
