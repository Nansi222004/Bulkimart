// The road from the delivery partner to their next stop, for the customer's parcel tracking map: the blue line
// and the "Pickup in 9 mins" ETA. Before pickup the stop is the pickup; after pickup it is the drop.
//
// The customer's tracking screen refreshes about every 10 s, and every refresh would otherwise be a paid Google
// Routes call. So the route is kept per trip and asked again only when the stop changes, or the rider has moved
// a meaningful distance and the last answer is at least ROUTE_REFRESH_MS old. Between refreshes the ETA is
// scaled down by how much closer the rider has come, so it still counts down.
import { getRoute } from './maps.service.js';
import { distanceKm } from '../utils/geo.js';

const BEFORE_PICKUP = new Set(['driver_assigned', 'driver_arriving']);
const AFTER_PICKUP = new Set(['picked_up', 'in_transit']);
const ROUTE_REFRESH_MS = 60 * 1000;
const MOVED_KM = 0.15;
const FAILED_RETRY_MS = 60 * 1000;
const MAX_TRIPS = 2000;
const cache = new Map();

const point = p => (Number.isFinite(Number(p?.lat)) && Number.isFinite(Number(p?.lng)) ? { lat: Number(p.lat), lng: Number(p.lng) } : null);

/** Which stop the rider is heading to, or null when no route line belongs on the map (arrived, delivered…). */
export const parcelRiderStop = status => (BEFORE_PICKUP.has(status) ? 'pickup' : AFTER_PICKUP.has(status) ? 'dropoff' : null);

function remember(key, entry) {
  if (cache.size >= MAX_TRIPS) cache.delete(cache.keys().next().value);
  cache.set(key, entry);
}

/**
 * { to, polyline, durationMin, distanceKm } for the trip, or null. Never throws: a missing route only means the
 * map shows no line and the status card no ETA.
 */
export async function parcelRiderRoute(booking, riderLocation, options = {}) {
  const to = parcelRiderStop(booking?.status);
  return riderRouteTo({ key: String(booking?._id), to, origin: riderLocation, destination: to && booking.details?.[to] }, options);
}

/**
 * The same cached road route for any trip: `key` names the trip, `to` the stop it is heading to (a change of stop
 * always asks again). Used by parcels and by shop-order (Quick) tracking. Never throws; null when unknown.
 */
export async function riderRouteTo({ key, to, origin: from, destination: stop }, { now = Date.now(), route = getRoute } = {}) {
  const origin = point(from);
  const destination = point(stop);
  if (!key || !to || !origin || !destination) return null;
  const hit = cache.get(key);
  const moved = hit ? distanceKm(hit.origin, origin) ?? 0 : Infinity;
  const fresh = hit && hit.to === to && (hit.failed ? now - hit.at < FAILED_RETRY_MS : moved < MOVED_KM || now - hit.at < ROUTE_REFRESH_MS);
  if (fresh) {
    if (hit.failed) return null;
    // Count the ETA down between Google calls by the share of the straight-line distance already covered.
    const left = distanceKm(origin, destination) ?? 0, before = distanceKm(hit.origin, destination) ?? 0;
    const share = before > 0 ? Math.min(1, left / before) : 1;
    return { to, polyline: hit.polyline, durationMin: Math.max(1, Math.round(hit.durationMin * share)), distanceKm: Number((hit.distanceKm * share).toFixed(2)) };
  }
  try {
    const r = await route(origin, destination);
    remember(key, { to, origin, at: now, polyline: r.polyline || null, durationMin: r.durationMin, distanceKm: r.distanceKm });
    return { to, polyline: r.polyline || null, durationMin: Math.max(1, Math.round(r.durationMin)), distanceKm: Number(r.distanceKm.toFixed(2)) };
  } catch {
    remember(key, { to, origin, at: now, failed: true });
    return null;
  }
}

/** For tests. */
export const clearParcelRiderRoutes = () => cache.clear();
