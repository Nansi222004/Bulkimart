/**
 * What an app build can do with a push, as it reports when registering its token (User.pushTokens[].capabilities).
 *
 * seller_quick_ring_v2: the seller app (mobile-seller .../alert/QuickOrderMessagingService.kt) builds the Quick order
 * alert itself and keeps it ringing (FLAG_INSISTENT) until the seller accepts, the order is cancelled
 * ('quick_order_ring_stop') or the acceptance deadline `ringUntil` passes (QA #51). Older builds get the plain
 * notification, which Android plays once.
 *
 * seller_delay_voice_v1: the seller app also understands 'quick_order_delayed': it rings and speaks
 * "Order … is delayed" aloud (Android text-to-speech), also with the app closed. Builds without it get the plain
 * ringing notification instead, because a data-only message they do not know would show nothing.
 */
export const SELLER_NATIVE_RING_CAPABILITY = 'seller_quick_ring_v2';
export const SELLER_DELAY_VOICE_CAPABILITY = 'seller_delay_voice_v1';
export const PUSH_CAPABILITIES = Object.freeze([SELLER_NATIVE_RING_CAPABILITY, SELLER_DELAY_VOICE_CAPABILITY]);

/** A Quick order the seller accepted but has not packed in time (services/quickOrderDelay.service.js). */
export const isSellerDelayAlert = (data) => data?.audience === 'seller' && data?.event === 'QUICK_ORDER_DELAYED';

/**
 * Sellers: a NEW QUICK COMMERCE order rings (owner decision 2026-12-09), and so does the reminder for a Quick order
 * that is running late (client request 2026-12-13); test pushes ring too.
 */
export const isSellerQuickRing = (data) => data?.audience === 'seller'
  && ((data?.event === 'ORDER_CREATED' && data?.orderType === 'grocery') || isSellerDelayAlert(data) || data?.test === 'true');

/** The capability a token needs for the app-built (data-only) form of this ringing push. */
export const nativeRingCapability = (data) => (isSellerDelayAlert(data) ? SELLER_DELAY_VOICE_CAPABILITY : SELLER_NATIVE_RING_CAPABILITY);
