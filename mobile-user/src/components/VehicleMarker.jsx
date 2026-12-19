// The delivery partner on a tracking map, drawn as a small top-view vehicle (like ride-hailing apps) that turns
// to face the way it is travelling and glides between GPS fixes so it is seen moving. Used by quick-commerce
// order tracking and parcel tracking. The side-view pictures below are for cards (e.g. the rider card).
import React, { useEffect, useRef, useState } from 'react';
import { Easing, Image, View } from 'react-native';
import { AnimatedRegion, MarkerAnimated } from 'react-native-maps';
import Svg, { Circle, Ellipse, G, Path, Rect } from 'react-native-svg';
import { bearingDeg, distanceKm } from '../lib/deliveryEta';
import { mediaUrl } from '../api/client';

// Keys are the parcel policy's vehicle `icon` values (backend PARCEL_VEHICLE_ICONS).
export const VEHICLE_MAP_PICTURES = {
  bike: require('../../assets/images/vehicles/bike.webp'),
  scooter: require('../../assets/images/vehicles/scooter.webp'),
  auto: require('../../assets/images/vehicles/three_wheeler.webp'),
  car: require('../../assets/images/vehicles/car.webp'),
  van: require('../../assets/images/vehicles/eeco.webp'),
  truck: require('../../assets/images/vehicles/tata_ace.webp'),
};
// A rider's own vehicle (DeliveryPartner.vehicleType) as one of those pictures. No cycle picture exists: a bike is closest.
const RIDER_VEHICLE_PICTURE = { bicycle: 'bike', bike: 'bike', auto: 'auto', car: 'car', van: 'van', truck: 'truck' };

/** The picture for a trip: the booked parcel vehicle first, then the rider's own vehicle, then a bike. */
export const vehiclePictureKey = ({ icon, vehicleType } = {}) =>
  (VEHICLE_MAP_PICTURES[icon] && icon) || RIDER_VEHICLE_PICTURE[vehicleType] || 'bike';

// Top-view drawings on a 48×48 canvas, nose pointing up (north); the map rotates them to the heading.
const SHADOW = <Ellipse cx="25" cy="26" rx="11" ry="20" fill="rgba(0,0,0,0.18)" />;
const TOP_VIEWS = {
  bike: <G>
    <Ellipse cx="25" cy="26" rx="6" ry="18" fill="rgba(0,0,0,0.18)" />
    <Rect x="21.5" y="5" width="5" height="9" rx="2.5" fill="#1f2937" />
    <Rect x="21.5" y="34" width="5" height="9" rx="2.5" fill="#1f2937" />
    <Rect x="14" y="13" width="20" height="3" rx="1.5" fill="#374151" />
    <Rect x="19" y="14" width="10" height="22" rx="5" fill="#2563eb" stroke="#fff" strokeWidth="1.5" />
    <Circle cx="24" cy="22" r="5.5" fill="#f59e0b" stroke="#fff" strokeWidth="1.5" />
  </G>,
  scooter: <G>
    <Ellipse cx="25" cy="26" rx="7" ry="18" fill="rgba(0,0,0,0.18)" />
    <Rect x="21.5" y="5" width="5" height="8" rx="2.5" fill="#1f2937" />
    <Rect x="21.5" y="35" width="5" height="8" rx="2.5" fill="#1f2937" />
    <Rect x="15" y="12" width="18" height="3" rx="1.5" fill="#374151" />
    <Rect x="18" y="13" width="12" height="25" rx="6" fill="#0ea5e9" stroke="#fff" strokeWidth="1.5" />
    <Circle cx="24" cy="23" r="5" fill="#f59e0b" stroke="#fff" strokeWidth="1.5" />
  </G>,
  car: <G>
    {SHADOW}
    <Rect x="14" y="4" width="20" height="40" rx="7" fill="#facc15" stroke="#fff" strokeWidth="1.5" />
    <Path d="M16.5 14 Q24 10 31.5 14 L30 19 Q24 17.5 18 19 Z" fill="#1f2937" />
    <Path d="M18 34 Q24 35.5 30 34 L31 38 Q24 40.5 17 38 Z" fill="#1f2937" />
    <Rect x="18" y="20" width="12" height="13" rx="2" fill="#eab308" />
  </G>,
  auto: <G>
    {SHADOW}
    <Rect x="22" y="3" width="4" height="6" rx="2" fill="#1f2937" />
    <Path d="M24 7 L33 18 L33 42 Q24 45 15 42 L15 18 Z" fill="#16a34a" stroke="#fff" strokeWidth="1.5" />
    <Rect x="17" y="20" width="14" height="20" rx="3" fill="#facc15" />
    <Path d="M18.5 16 L24 10 L29.5 16 Z" fill="#1f2937" />
  </G>,
  van: <G>
    {SHADOW}
    <Rect x="14" y="3" width="20" height="42" rx="5" fill="#f8fafc" stroke="#475569" strokeWidth="1.5" />
    <Path d="M16.5 10 Q24 7 31.5 10 L30.5 15 Q24 13.5 17.5 15 Z" fill="#1f2937" />
    <Rect x="17" y="18" width="14" height="24" rx="2" fill="#e2e8f0" />
  </G>,
  truck: <G>
    {SHADOW}
    <Rect x="14" y="3" width="20" height="12" rx="4" fill="#2563eb" stroke="#fff" strokeWidth="1.5" />
    <Path d="M16.5 8 Q24 5.5 31.5 8 L31 11 Q24 9.5 17 11 Z" fill="#1f2937" />
    <Rect x="13" y="16" width="22" height="29" rx="2" fill="#94a3b8" stroke="#fff" strokeWidth="1.5" />
    <Path d="M16 21 H32 M16 27 H32 M16 33 H32 M16 39 H32" stroke="#64748b" strokeWidth="1.2" />
  </G>,
};
// The rider's own vehicle type maps the same way; a bicycle is drawn as a bike.
// `vehicleIcon` is the standard picture the admin chose for a rider vehicle type they added (Rider vehicle types).
const topViewKey = ({ icon, vehicleIcon, vehicleType } = {}) => (TOP_VIEWS[icon] && icon) || (TOP_VIEWS[vehicleIcon] && vehicleIcon) || RIDER_VEHICLE_PICTURE[vehicleType] || 'bike';

// The rider app sends a fix about every 5 s; gliding for slightly less than that keeps the vehicle moving
// continuously instead of jumping. A jump this large is a reconnect, not riding, so it is not animated.
const GLIDE_MS = 4500, TELEPORT_KM = 2, JITTER_KM = 0.005;

/**
 * The vehicle faces the way it actually moved between fixes (on the road line, that follows the road). `heading`
 * (the road's direction at the rider, or the first stretch of the route) is used only until the rider has moved.
 */
export default function VehicleMarker({ point, imageUrl, icon, vehicleIcon, vehicleType, heading: hint = null, title = 'Your delivery partner', zIndex = 999 }) {
  const coordinate = useRef(new AnimatedRegion({ latitude: point.lat, longitude: point.lng, latitudeDelta: 0, longitudeDelta: 0 })).current;
  const last = useRef(point);
  const [moved, setMoved] = useState(null);
  // The admin's uploaded picture of the rider's vehicle type, shown upright in a circle; if it cannot load, the
  // standard top-view drawing is used instead.
  const [photoFailed, setPhotoFailed] = useState(false);
  useEffect(() => { setPhotoFailed(false); }, [imageUrl]);
  const photo = Boolean(imageUrl) && !photoFailed;
  const key = photo ? `photo:${imageUrl}` : topViewKey({ icon, vehicleIcon, vehicleType });
  // Android snapshots a marker's drawing: let it redraw briefly after the vehicle changes, then freeze it.
  // Turning is done by the map (rotation), so the drawing itself never needs redrawing.
  const [drawing, setDrawing] = useState(true);
  // A photo is given longer: it has to download before the snapshot is taken.
  useEffect(() => { setDrawing(true); const t = setTimeout(() => setDrawing(false), photo ? 4000 : 600); return () => clearTimeout(t); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const previous = last.current;
    if (previous.lat === point.lat && previous.lng === point.lng) return;
    const km = distanceKm(previous, point) ?? 0;
    if (km > JITTER_KM) setMoved(bearingDeg(previous, point));
    last.current = point;
    coordinate.timing({ latitude: point.lat, longitude: point.lng, duration: km > TELEPORT_KM ? 0 : GLIDE_MS, easing: Easing.linear, useNativeDriver: false }).start();
  }, [point.lat, point.lng]); // eslint-disable-line react-hooks/exhaustive-deps
  if (photo) {
    return <MarkerAnimated key={key} coordinate={coordinate} title={title} anchor={{ x: 0.5, y: 0.5 }} zIndex={zIndex} tracksViewChanges={drawing}>
      <View style={{ width: 50, height: 50, borderRadius: 25, backgroundColor: '#fff', borderWidth: 2.5, borderColor: '#2563eb', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
        <Image source={{ uri: mediaUrl(imageUrl) }} style={{ width: 40, height: 40 }} resizeMode="contain" onError={() => setPhotoFailed(true)} />
      </View>
    </MarkerAnimated>;
  }
  return <MarkerAnimated key={key} coordinate={coordinate} title={title} anchor={{ x: 0.5, y: 0.5 }} flat rotation={(moved ?? hint) ?? 0}
    zIndex={zIndex} tracksViewChanges={drawing}>
    <Svg width={48} height={48} viewBox="0 0 48 48">{TOP_VIEWS[key]}</Svg>
  </MarkerAnimated>;
}
