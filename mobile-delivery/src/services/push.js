import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { queuePermission } from './permissionQueue';
import { discloseNotifications } from './disclosure';
import AsyncStorage from '@react-native-async-storage/async-storage';
import messaging from '@react-native-firebase/messaging';
import { v4 as uuidv4 } from 'uuid';
import { api } from './apiClient';

/**
 * FCM push for the rider app. Backend contract (controllers/notification.controller.js):
 *   POST   /api/notifications/tokens { token, platform, deviceId } -> stored for the JWT's session role ('delivery')
 *   DELETE /api/notifications/tokens/:token -> removes this device's token (sign-out)
 * Firebase Android client com.Bulkimart.delivery exists in the project's google-services.json,
 * which is copied into android/app on the build machine and never committed.
 * The web portal registers push for every approved rider, independent of the duty toggle; so does this app.
 */
const KEYS = { deviceId: 'bulkimart-delivery:device-id', token: 'bulkimart-delivery:push-token', declined: 'bulkimart-delivery:push-declined', last: 'bulkimart-delivery:push-last' };

// The outcome of the latest registration attempt, so Profile can show why notifications are not set up.
async function remember(result) {
  try { await AsyncStorage.setItem(KEYS.last, JSON.stringify({ ...result, at: new Date().toISOString() })); } catch { /* best effort */ }
  return result;
}
export async function lastPushResult() {
  try { return JSON.parse((await AsyncStorage.getItem(KEYS.last)) || 'null'); } catch { return null; }
}

/**
 * This phone's id for push registration and the referral same-phone check: Android's ANDROID_ID when available
 * (survives a reinstall), else a random id kept in storage (older builds and failures).
 */
export async function getDeviceId() {
  try {
    const androidId = Platform.OS === 'android' ? await NativeModules.BulkimartDutySetup?.getAndroidId?.() : null;
    if (androidId) return `android-id:${androidId}`;
  } catch { /* fall back to the stored id */ }
  let deviceId = await AsyncStorage.getItem(KEYS.deviceId);
  if (!deviceId) { deviceId = `android-${uuidv4()}`; await AsyncStorage.setItem(KEYS.deviceId, deviceId); }
  return deviceId;
}

// Android 13+ asks for POST_NOTIFICATIONS at runtime.
export async function requestPushPermission() {
  if (Platform.OS !== 'android' || Platform.Version < 33) return true;
  // Queued so it never collides with the location prompt (see permissionQueue.js).
  // Play policy: our own disclosure, agreed to, immediately before the Android prompt.
  const result = await queuePermission(async () => {
    if (await hasPushPermission()) return PermissionsAndroid.RESULTS.GRANTED;
    if (!(await discloseNotifications())) return PermissionsAndroid.RESULTS.DENIED;
    return PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  });
  return result === PermissionsAndroid.RESULTS.GRANTED;
}

export async function hasPushPermission() {
  if (Platform.OS !== 'android' || Platform.Version < 33) return true;
  return PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
}

async function sendToken(token) {
  const deviceId = await getDeviceId();
  await api.post('/api/notifications/tokens', { token, platform: 'android', deviceId });
  await AsyncStorage.setItem(KEYS.token, token);
}

/** Register this device for an approved rider. Returns { ok, reason? }. Never throws. */
export async function registerPush({ askPermission = true } = {}) {
  try {
    const granted = askPermission ? await requestPushPermission() : await hasPushPermission();
    if (!granted) { await AsyncStorage.setItem(KEYS.declined, 'true'); return remember({ ok: false, reason: 'permission' }); }
    await AsyncStorage.removeItem(KEYS.declined);
    await messaging().registerDeviceForRemoteMessages();
    const token = await messaging().getToken();
    if (!token) return remember({ ok: false, reason: 'token', message: 'Firebase gave this phone no push token.' });
    await sendToken(token);
    return remember({ ok: true });
  } catch (e) {
    // Kept (without any token) so the Notifications card can say what went wrong.
    return remember({ ok: false, reason: 'error', message: String(e?.message || e?.code || 'Registration failed').slice(0, 200) });
  }
}

export const pushWasDeclined = async () => (await AsyncStorage.getItem(KEYS.declined)) === 'true';

/** Remove this device's token. The session token is passed explicitly because this runs during sign-out. */
export async function deregisterPush(sessionToken) {
  const token = await AsyncStorage.getItem(KEYS.token);
  if (token && sessionToken) {
    try {
      await api.delete(`/api/notifications/tokens/${encodeURIComponent(token)}`, {
        skipAuth: true, skipUnauthorizedHandler: true, timeout: 5000, headers: { Authorization: `Bearer ${sessionToken}` },
      });
    } catch { /* Sign-out never depends on the network. */ }
  }
  await AsyncStorage.removeItem(KEYS.token);
  // The Firebase token itself is kept. Deleting it here made the next sign-in ask Firebase for a brand-new
  // token straight away, which can fail; the rider then had no push registration at all. Removing it from
  // this account on the server is enough: the next sign-in registers the same token to the new account,
  // and the server takes it away from every other account (services/notification.service.js).
}

/** Asks the server whether THIS phone's current token is registered for the rider app. */
export async function pushServerStatus() {
  let token = null;
  try { token = await messaging().getToken(); } catch { /* reported as not registered */ }
  const data = await api.post('/api/notifications/tokens/status', { token });
  return { ...(data?.data || data || {}), hasLocalToken: Boolean(token) };
}

/** Sends a test notification to this rider's registered phones; returns { sent, failed, errors }. */
export async function sendTestPush() {
  const data = await api.post('/api/notifications/tokens/test', {});
  return data?.data || data || {};
}

export function onTokenRefresh() {
  return messaging().onTokenRefresh(async (token) => {
    try { await sendToken(token); } catch { /* retried on next start */ }
  });
}
