import { PermissionsAndroid, Platform } from 'react-native';
import Geolocation from '@react-native-community/geolocation';
import { roundCoord } from '../utils/location';
import { queuePermission } from './permissionQueue';
import { discloseLocation } from './disclosure';

/**
 * Location in JavaScript is foreground only: asked when the rider goes on duty, starts a trip, or taps
 * "Use current location", and every watcher stops when the app is backgrounded (see DutyContext). In the
 * background the native on-duty service sends the location (android/.../location/TripLocationService.kt);
 * "Allow all the time" is asked by the go-on-duty checks (services/dutySetup.js).
 */
Geolocation.setRNConfiguration({ skipPermissionRequests: true, locationProvider: 'auto' });

export const LOCATION_ERRORS = {
  denied: 'Location permission is off. Allow location for Bulkimart Delivery in phone settings, then retry.',
  unavailable: 'Your location is unavailable right now. Turn on GPS and retry.',
  timeout: 'Getting your location is taking too long. Move to open sky and retry.',
  generic: 'Could not read your location. Retry in a moment.',
};

const errorKey = (code) => ({ 1: 'denied', 2: 'unavailable', 3: 'timeout' }[code] || 'generic');

export async function hasLocationPermission() {
  if (Platform.OS !== 'android') return true;
  return PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
}

// True when the last request stopped because the rider tapped "No thanks" on our disclosure (no Android prompt).
let declinedByRider = false;
export const locationDeclinedByRider = () => declinedByRider;

export async function requestLocationPermission() {
  declinedByRider = false;
  if (Platform.OS !== 'android') return true;
  if (await hasLocationPermission()) return true;
  // Queued so it never collides with the notification prompt (see permissionQueue.js). Fine and coarse are
  // requested together, as Android 12+ expects; deliveries need the precise one.
  return queuePermission(async () => {
    if (await hasLocationPermission()) return true;
    // Play policy: our own disclosure, agreed to, immediately before the Android prompt.
    if (!(await discloseLocation())) { declinedByRider = true; return false; }
    const { ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION } = PermissionsAndroid.PERMISSIONS;
    const result = await PermissionsAndroid.requestMultiple([ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION]);
    return result[ACCESS_FINE_LOCATION] === PermissionsAndroid.RESULTS.GRANTED;
  });
}

const readOnce = (options) => new Promise((resolve) => {
  Geolocation.getCurrentPosition(
    (pos) => resolve({ ok: true, point: { lat: roundCoord(pos.coords.latitude), lng: roundCoord(pos.coords.longitude), accuracy: Math.round(pos.coords.accuracy || 0) } }),
    (err) => { const reason = errorKey(err?.code); resolve({ ok: false, reason, message: LOCATION_ERRORS[reason] }); },
    options,
  );
});

/**
 * One fresh location fix. Resolves { ok, point } or { ok:false, reason, message }. Never throws.
 * GPS first; indoors GPS often cannot get a fix, so on a timeout or "unavailable" it asks once more
 * for a fresh network (Wi-Fi / cell) fix. Both are new readings — an old cached position is never reused.
 */
export async function getCurrentPoint({ timeout = 15000, ask = true } = {}) {
  const allowed = ask ? await requestLocationPermission() : await hasLocationPermission();
  if (!allowed) return { ok: false, reason: 'denied', message: LOCATION_ERRORS.denied };
  const gps = await readOnce({ enableHighAccuracy: true, timeout, maximumAge: 0 });
  if (gps.ok || gps.reason === 'denied') return gps;
  const network = await readOnce({ enableHighAccuracy: false, timeout: 10000, maximumAge: 0 });
  return network.ok ? network : gps;
}

/** Continuous fixes while a trip is live. Returns a stop function. */
export function watchPoint(onPoint, onError) {
  const watchId = Geolocation.watchPosition(
    (pos) => onPoint({ lat: roundCoord(pos.coords.latitude), lng: roundCoord(pos.coords.longitude), accuracy: Math.round(pos.coords.accuracy || 0) }),
    (err) => onError?.(LOCATION_ERRORS[errorKey(err?.code)]),
    { enableHighAccuracy: true, distanceFilter: 10, interval: 5000, fastestInterval: 5000, timeout: 20000, maximumAge: 5000 },
  );
  return () => Geolocation.clearWatch(watchId);
}
