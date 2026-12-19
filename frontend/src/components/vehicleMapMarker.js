// The delivery partner on a Google tracking map, drawn as their vehicle's picture (the same pictures customers
// see when choosing a parcel vehicle). It glides between GPS fixes so it is seen moving and faces the way it is
// travelling. Used by quick-commerce order tracking (DeliveryMap) and parcel tracking (ParcelMap).
// Same behaviour as the customer app's mobile-user/src/components/VehicleMarker.jsx.
import { VEHICLE_PICTURES } from './parcels/vehiclePictures';

// A rider's own vehicle (DeliveryPartner.vehicleType) as one of those pictures. No cycle picture exists: a bike is closest.
const RIDER_VEHICLE_PICTURE = { bicycle: 'bike', bike: 'bike', auto: 'auto', car: 'car', van: 'van', truck: 'truck' };

/**
 * The standard picture for a trip: the booked parcel vehicle first, then the standard picture the admin chose for the
 * rider's vehicle type (`vehicleIcon`, types added under Rider vehicle types), then the built-in type, then a bike.
 */
export const vehiclePictureKey = ({ icon, vehicleIcon, vehicleType } = {}) =>
  (VEHICLE_PICTURES[icon] && icon) || (VEHICLE_PICTURES[vehicleIcon] && vehicleIcon) || RIDER_VEHICLE_PICTURE[vehicleType] || 'bike';
/** The picture URL: the admin's uploaded picture of the rider's vehicle type when there is one, else the standard one. */
export const vehiclePictureSrc = (v = {}) => v.imageUrl || VEHICLE_PICTURES[vehiclePictureKey(v)];

// The rider app sends a fix about every 5 s; gliding for slightly less than that keeps the vehicle moving
// continuously instead of jumping. A jump this large is a reconnect, not riding, so it is not animated.
const GLIDE_MS = 4500, TELEPORT_KM = 2, JITTER_KM = 0.005;

const rad = (d) => (d * Math.PI) / 180;
const km = (a, b) => {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
// Compass bearing from a to b, 0–360°.
const bearing = (a, b) => {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
};
const point = (p) => ({ lat: Number(p.lat), lng: Number(p.lng) });

/**
 * Places the vehicle on `map` and returns { moveTo(position), setVehicle({ imageUrl, icon, vehicleIcon, vehicleType }), remove() }.
 * An HTML overlay rather than a google.maps.Marker, so the picture can be mirrored to face its direction.
 */
export function createVehicleMarker(maps, map, { position, imageUrl, icon, vehicleIcon, vehicleType, title = 'Your delivery partner', zIndex = 999 }) {
  const el = document.createElement('div');
  el.title = title;
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', title);
  el.style.cssText = `position:absolute;width:50px;height:50px;margin:-25px 0 0 -25px;border-radius:50%;background:#fff;border:2.5px solid #2563eb;box-shadow:0 2px 8px rgba(15,23,42,.3);display:flex;align-items:center;justify-content:center;box-sizing:border-box;z-index:${zIndex};pointer-events:auto;`;
  const img = document.createElement('img');
  img.alt = '';
  img.style.cssText = 'width:42px;height:42px;object-fit:contain;transition:transform .3s;';
  el.appendChild(img);

  let current = point(position), frame = 0;
  // An uploaded picture that fails to load falls back to the standard one.
  const setVehicle = (v) => {
    const fallback = VEHICLE_PICTURES[vehiclePictureKey(v)], src = vehiclePictureSrc(v);
    img.onerror = src === fallback ? null : () => { img.onerror = null; img.src = fallback; };
    if (img.getAttribute('src') !== src) img.src = src;
  };
  setVehicle({ imageUrl, icon, vehicleIcon, vehicleType });

  const overlay = new maps.OverlayView();
  overlay.onAdd = () => overlay.getPanes().overlayMouseTarget.appendChild(el);
  overlay.draw = () => {
    const at = overlay.getProjection()?.fromLatLngToDivPixel(new maps.LatLng(current.lat, current.lng));
    if (at) { el.style.left = `${at.x}px`; el.style.top = `${at.y}px`; }
  };
  overlay.onRemove = () => el.remove();
  overlay.setMap(map);

  const moveTo = (next) => {
    const to = point(next);
    if (!Number.isFinite(to.lat) || !Number.isFinite(to.lng) || (to.lat === current.lat && to.lng === current.lng)) return;
    cancelAnimationFrame(frame);
    const from = { ...current }, distance = km(from, to);
    // The pictures face left; a vehicle heading east is mirrored to face right.
    if (distance > JITTER_KM) { const b = bearing(from, to); img.style.transform = b > 0 && b < 180 ? 'scaleX(-1)' : ''; }
    if (distance > TELEPORT_KM) { current = to; overlay.draw(); return; }
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / GLIDE_MS);
      current = { lat: from.lat + (to.lat - from.lat) * t, lng: from.lng + (to.lng - from.lng) * t };
      overlay.draw();
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  };
  const remove = () => { cancelAnimationFrame(frame); overlay.setMap(null); };
  return { moveTo, setVehicle, remove };
}
