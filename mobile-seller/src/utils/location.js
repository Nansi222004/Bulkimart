import { PermissionsAndroid, Platform } from 'react-native';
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

// By default this library uses Android's raw GPS provider when high accuracy is asked for:
// indoors GPS rarely gets a fix in time, so the tap timed out. Google's fused provider mixes
// GPS, Wi-Fi and cell towers and answers indoors in a few seconds. On phones without Play
// Services the library keeps the plain Android provider by itself.
Geolocation.setRNConfiguration({ skipPermissionRequests: true, locationProvider: 'playServices' });

function getPosition(options) {
  return new Promise((resolve, reject) => {
    Geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }),
      reject,
      options,
    );
  });
}

/** A precise fix first; if that times out, a Wi-Fi/cell fix (or one up to a minute old) instead of an error. */
export async function currentPosition() {
  await ensureLocationPermission();
  try {
    return await getPosition({ enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
  } catch (err) {
    if (err?.code === 1) throw new LocationError('Allow location access to pin your store. Your typed address stays as it is.');
    if (err?.code !== 2 && err?.code !== 3) throw new LocationError('Could not get your location.');
  }
  try {
    return await getPosition({ enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 });
  } catch (err) {
    throw new LocationError(err?.code === 3 ? 'Getting your location took too long. Move near a window and try again.'
      : err?.code === 2 ? 'Location is unavailable. Turn on location services and try again.'
        : 'Could not get your location.');
  }
}
