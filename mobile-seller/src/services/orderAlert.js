import { NativeModules, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Ringing for new Quick Commerce orders (native module: android/app/src/main/java/.../alert/OrderAlertModule.kt).
 * A new Quick order rings with ringOrder(orderId, until) until the seller accepts or rejects it, it is cancelled
 * (stopOrderRing) or its accept deadline passes (QA #51). ring() is the older pop-up form: it rings until the function
 * it returns is called. The sound keeps looping while anything is still ringing.
 * The seller can switch ringing off in Notifications ("Ring for Quick Commerce orders"); with the app closed the
 * Android channel's own sound applies (openOfferSoundSettings).
 */
const Native = Platform.OS === 'android' ? NativeModules.BulkimartOrderAlert ?? null : null;
const KEY = 'bulkimart-seller:ring-quick-orders';

let enabled = true;
let open = 0;
const orders = new Map(); // orderId -> deadline timer
const MAX_RING_MS = 10 * 60 * 1000;
const ringing = () => open > 0 || orders.size > 0;
let loaded = AsyncStorage.getItem(KEY).then((v) => { enabled = v !== 'off'; }).catch(() => {});

export const ringingSupported = () => Boolean(Native);

export async function isRingingEnabled() {
  await loaded;
  return enabled;
}

export async function setRingingEnabled(value) {
  enabled = Boolean(value);
  loaded = Promise.resolve();
  try { await AsyncStorage.setItem(KEY, enabled ? 'on' : 'off'); } catch { /* kept in memory for this session */ }
  if (!enabled) { try { Native?.stop(); } catch { /* not playing */ } }
  else if (ringing()) { try { Native?.start(); } catch { /* sound unavailable */ } }
}

/** Starts ringing for one open pop-up; returns a function that ends it. */
export function ring() {
  open += 1;
  let ended = false;
  loaded.then(() => {
    if (!ended && enabled && ringing()) { try { Native?.start(); } catch { /* sound unavailable */ } }
  });
  return () => {
    if (ended) return;
    ended = true;
    open = Math.max(0, open - 1);
    if (!ringing()) { try { Native?.stop(); } catch { /* already stopped */ } }
  };
}

/**
 * Rings for one new Quick order until stopOrderRing(orderId) or the deadline (epoch ms, from the push's ringUntil;
 * 5 minutes when missing). Ringing the same order again only moves its deadline. A push that arrives after the
 * deadline does not ring. Returns whether the order is ringing.
 */
export function ringOrder(orderId, until) {
  const key = String(orderId || '');
  if (!key) return false;
  const deadline = Number(until);
  if (isRingExpired(until)) { stopOrderRing(key); return false; }
  const ms = Number.isFinite(deadline) && deadline > 0 ? Math.min(deadline - Date.now(), MAX_RING_MS) : 5 * 60 * 1000;
  clearTimeout(orders.get(key));
  orders.set(key, setTimeout(() => stopOrderRing(key), ms));
  loaded.then(() => {
    if (orders.has(key) && enabled) { try { Native?.start(); } catch { /* sound unavailable */ } }
  });
  return true;
}

/** The accept deadline (epoch ms) is known and already past. */
export const isRingExpired = (until) => { const deadline = Number(until); return Number.isFinite(deadline) && deadline > 0 && deadline <= Date.now(); };

export const isOrderRinging = (orderId) => orders.has(String(orderId || ''));

/** The order was accepted, rejected or cancelled: stop its in-app ring and its closed-app alert at once. */
export function stopOrderRing(orderId) {
  const key = String(orderId || '');
  if (!key) return;
  try { Native?.stopOrder(key); } catch { /* no closed-app alert */ }
  if (!orders.has(key)) return;
  clearTimeout(orders.get(key));
  orders.delete(key);
  if (!ringing()) { try { Native?.stop(); } catch { /* already stopped */ } }
}

/** The Quick order whose closed-app alert the seller tapped to open the app (read once), or null. */
export async function takeLaunchOrderId() {
  try { return (await Native?.takeLaunchOrderId?.()) || null; } catch { return null; }
}

/**
 * The new Quick order that opened the app by itself or from its notification (read once), or null:
 * { orderId, popup, ringUntil (epoch ms string), title, body, orderType }. Older builds only had takeLaunchOrderId.
 */
export async function takeLaunchOrder() {
  try {
    if (Native?.takeLaunchOrder) return (await Native.takeLaunchOrder()) || null;
    const orderId = await takeLaunchOrderId();
    return orderId ? { orderId, popup: false } : null;
  } catch { return null; }
}

/**
 * The app is open for a ringing Quick order: ring with the app's own player (keeps going when the notification shade
 * is pulled down, unlike a notification's sound) and clear the closed-app notification, which would ring as well.
 */
export function takeOverOrderRing(orderId, until) {
  ringOrder(orderId, until);
  try { Native?.stopOrder(String(orderId || '')); } catch { /* no closed-app alert */ }
}

/** { overlay, fullScreen }: whether a new Quick order can open the pop-up over other apps / the lock screen. */
export async function popupPermissions() {
  try { return (await Native?.popupPermissions?.()) || { overlay: true, fullScreen: true }; } catch { return { overlay: true, fullScreen: true }; }
}

export function openOverlaySettings() {
  try { Native?.openOverlaySettings?.(); } catch { /* settings unavailable */ }
}

export function openFullScreenSettings() {
  try { Native?.openFullScreenSettings?.(); } catch { /* settings unavailable */ }
}

/** Android's settings page for the "Quick Commerce orders" channel (sound / volume with the app closed). */
export function openOfferSoundSettings() {
  try { Native?.openChannelSettings(); } catch { /* settings unavailable */ }
}

/** Silences the tray ringtone and clears Quick Commerce order notifications (the seller opened the order). */
export function stopRingingNow() {
  if (ringing()) return; // a Quick order is still waiting for the seller; it stops on accept, cancel or deadline
  try { Native?.stop(); } catch { /* not playing */ }
}

/**
 * "Order … is delayed" while the app is open: a short ring, then the words aloud (native DelaySpeaker, Android
 * text-to-speech). Nothing when the seller switched Quick order ringing off. A new order that is still ringing
 * keeps its ring; this only adds the spoken reminder.
 */
export function announceDelay(text) {
  loaded.then(() => {
    if (!enabled || !Native) return;
    const quiet = !ringing();
    if (quiet) { try { Native.start(); } catch { /* sound unavailable */ } }
    setTimeout(() => { if (quiet && !ringing()) { try { Native.stop(); } catch { /* already stopped */ } } }, 2200);
    try { Native.speak?.(String(text || 'A Quick order is delayed.'), true); } catch { /* speech unavailable */ }
  });
}
