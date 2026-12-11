import { NativeModules, Platform } from 'react-native';
import { API_BASE_URL } from '../config/env';

// Background trip location (android/.../location/TripLocationService.kt). Keeps sending the rider's position
// to the trip's location endpoint while the app is in the background (Google Maps open, phone locked).
// Without the native module (an older build) every call is a no-op and the app keeps sending from JavaScript.
const Native = Platform.OS === 'android' ? NativeModules.BulkimartTripLocation ?? null : null;

const id = (value) => encodeURIComponent(String(value));

// Same endpoints the app uses in the foreground (services/delivery.api.js).
const TRIP_ENDPOINTS = {
  order: (tripId) => ({ path: `/api/delivery/orders/${id(tripId)}/location`, method: 'PUT', what: 'order' }),
  return: (tripId) => ({ path: `/api/delivery/return-pickups/${id(tripId)}/location`, method: 'PUT', what: 'return pickup' }),
  parcel: (tripId) => ({ path: `/api/delivery/parcels/bookings/${id(tripId)}/location`, method: 'POST', what: 'parcel' }),
};

/**
 * Starts (or switches) background sharing for one trip. Resolves true when the service is sharing,
 * false when it could not start (no native module, no permission, or the app is not on screen).
 */
export async function startTripLocation({ kind, tripId, token }) {
  const endpoint = TRIP_ENDPOINTS[kind]?.(tripId);
  if (!Native || !endpoint || !token || !/^https:\/\//.test(API_BASE_URL || '')) return false;
  try {
    return Boolean(await Native.start({
      url: API_BASE_URL.replace(/\/$/, '') + endpoint.path,
      method: endpoint.method,
      token,
      title: 'Sharing your live location',
      text: `The customer can see you on the map until this ${endpoint.what} is finished.`,
    }));
  } catch {
    return false;
  }
}

export function stopTripLocation() {
  try { Native?.stop(); } catch { /* nothing running */ }
}

/** Whether the background service is sharing right now (it stops itself when the server says the trip is over). */
export async function tripLocationRunning() {
  try { return Boolean(await Native?.isRunning()); } catch { return false; }
}

/**
 * On duty (same native service): the "You're on duty" notification, location to /api/delivery/presence every
 * minute, and the floating bubble while the app is minimised. Call while the app is on screen. Resolves true
 * when the service is running.
 */
export async function startDutyService({ token }) {
  if (!Native?.startDuty || !token || !/^https:\/\//.test(API_BASE_URL || '')) return false;
  try {
    return Boolean(await Native.startDuty({ url: API_BASE_URL.replace(/\/$/, '') + '/api/delivery/presence', token }));
  } catch {
    return false;
  }
}

export function stopDutyService() {
  try { Native?.stopDuty?.(); } catch { /* nothing running */ }
}
