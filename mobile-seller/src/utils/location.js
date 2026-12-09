import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import Geolocation from '@react-native-community/geolocation';

export class LocationError extends Error {}

// Asked only when the seller taps "Use my current location" (never at start-up).
async function ensureLocationPermission() {
  if (Platform.OS !== 'android') return;
  const { ACCESS_FINE_LOCATION: FINE, ACCESS_COARSE_LOCATION: COARSE } = PermissionsAndroid.PERMISSIONS;
  const { GRANTED, NEVER_ASK_AGAIN } = PermissionsAndroid.RESULTS;
  if (await PermissionsAndroid.check(FINE)) return;
  // Android 12+ ignores a request for FINE on its own; both must be asked together.
  const results = await PermissionsAndroid.requestMultiple([FINE, COARSE]);
  if (results[FINE] === GRANTED) return;
  if (results[COARSE] === GRANTED) {
    throw new LocationError('Bulkimart Seller needs your precise location to pin the store. Choose "Precise" in the permission prompt or in Android Settings.');
  }
  const result = results[FINE];
  throw new LocationError(result === NEVER_ASK_AGAIN
    ? 'Location permission is turned off for Bulkimart Seller. Allow it in Android Settings to pin your store.'
    : 'Allow location access to pin your store. Your typed address stays as it is.');
}

/**
 * The fix itself comes from our own native module (android/.../location/StoreLocationModule.kt): Google's fused
 * provider (GPS + Wi-Fi + cell towers) via getCurrentLocation, with a hard time limit, so it works indoors and never
 * hangs. A precise fix first, then a quicker Wi-Fi/cell one; a fix from the last two minutes is accepted if neither
 * answers. Phones without Google Play services (or an app build without the module) use the community library.
 */
const Native = Platform.OS === 'android' ? NativeModules.BulkimartStoreLocation ?? null : null;

const MESSAGES = {
  OFF: 'Your phone\'s Location is switched off. Turn it on (pull down from the top of the screen and tap Location), then tap "Use my current location" again.',
  TIMEOUT: 'Getting your location took too long. Move near a window or step outside and try again, or type the address below.',
  DENIED: 'Allow location access to pin your store. Your typed address stays as it is.',
  FAILED: 'Could not get your location. Try again, or type the address below.',
};
const toPoint = (pos) => ({ lat: pos.latitude, lng: pos.longitude, accuracy: pos.accuracy });

async function nativeFix() {
  try {
    return toPoint(await Native.getCurrentPosition(true, 12000));
  } catch (err) {
    if (err?.code === 'NO_PLAY_SERVICES') return null; // use the library instead
    // Location switched off: open the phone's Location settings so the seller can turn it on straight away.
    if (err?.code === 'OFF') { openLocationSettings(); throw new LocationError(MESSAGES.OFF); }
    if (err?.code === 'DENIED') throw new LocationError(MESSAGES.DENIED);
  }
  try {
    return toPoint(await Native.getCurrentPosition(false, 10000));
  } catch (err) {
    if (err?.code === 'NO_PLAY_SERVICES') return null;
    throw new LocationError(MESSAGES[err?.code] || MESSAGES.FAILED);
  }
}

// Library fallback (Android's own GPS / network providers), each try capped so the button never spins forever.
function libraryPosition(options) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject({ code: 3 }), options.timeout + 3000);
    Geolocation.getCurrentPosition(
      (pos) => { clearTimeout(timer); resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }); },
      (err) => { clearTimeout(timer); reject(err); },
      options,
    );
  });
}

async function libraryFix() {
  try {
    return await libraryPosition({ enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
  } catch (err) {
    if (err?.code === 1) throw new LocationError(MESSAGES.DENIED);
  }
  try {
    return await libraryPosition({ enableHighAccuracy: false, timeout: 15000, maximumAge: 120000 });
  } catch (err) {
    throw new LocationError(err?.code === 3 ? MESSAGES.TIMEOUT : err?.code === 2 ? MESSAGES.OFF : MESSAGES.FAILED);
  }
}

/** One location fix for pinning the store: { lat, lng, accuracy }. Throws LocationError with a message to show. */
export async function currentPosition() {
  await ensureLocationPermission();
  if (Native) {
    const point = await nativeFix();
    if (point) return point;
  }
  return libraryFix();
}

/** Opens the phone's Location settings (used when Location is switched off). */
export function openLocationSettings() {
  try { Native?.openLocationSettings(); } catch { /* not available */ }
}
