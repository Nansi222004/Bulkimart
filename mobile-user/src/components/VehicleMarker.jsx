// The delivery partner on a tracking map, drawn as their vehicle's picture (the same pictures customers see when
// choosing a parcel vehicle). It glides between GPS fixes so it is seen moving, faces the way it is travelling,
// and an arrow around it points the heading. Used by quick-commerce order tracking and parcel tracking.
import React, { useEffect, useRef, useState } from 'react';
import { Easing, Image, StyleSheet, View } from 'react-native';
import { AnimatedRegion, MarkerAnimated } from 'react-native-maps';
import { bearingDeg, distanceKm } from '../lib/deliveryEta';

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

// The rider app sends a fix about every 5 s; gliding for slightly less than that keeps the vehicle moving
// continuously instead of jumping. A jump this large is a reconnect, not riding, so it is not animated.
const GLIDE_MS = 4500, TELEPORT_KM = 2, JITTER_KM = 0.005;

// The pictures face left; a vehicle heading east (bearing 0–180°) is mirrored to face right.
const facesRight = heading => heading !== null && heading > 0 && heading < 180;

// A marker's picture is captured as a snapshot; it must keep updating until the image has loaded or Android shows it blank.
function VehicleBadge({ picture, mirrored, onReady }) {
  return <View style={styles.badge}>
    <Image source={VEHICLE_MAP_PICTURES[picture]} style={[styles.picture, mirrored && styles.mirrored]} resizeMode="contain" onLoad={onReady} onError={onReady} fadeDuration={0} />
  </View>;
}

export default function VehicleMarker({ point, icon, vehicleType, title = 'Your delivery partner', zIndex = 999 }) {
  const coordinate = useRef(new AnimatedRegion({ latitude: point.lat, longitude: point.lng, latitudeDelta: 0, longitudeDelta: 0 })).current;
  const last = useRef(point);
  const [heading, setHeading] = useState(null);
  const [loadedKey, setLoadedKey] = useState('');
  useEffect(() => {
    const previous = last.current;
    if (previous.lat === point.lat && previous.lng === point.lng) return;
    const km = distanceKm(previous, point) ?? 0;
    if (km > JITTER_KM) setHeading(bearingDeg(previous, point));
    last.current = point;
    coordinate.timing({ latitude: point.lat, longitude: point.lng, duration: km > TELEPORT_KM ? 0 : GLIDE_MS, easing: Easing.linear, useNativeDriver: false }).start();
  }, [point.lat, point.lng]); // eslint-disable-line react-hooks/exhaustive-deps
  const picture = vehiclePictureKey({ icon, vehicleType });
  const mirrored = facesRight(heading);
  const key = `${picture}:${mirrored ? 'r' : 'l'}`;
  return <>
    {heading !== null && <MarkerAnimated coordinate={coordinate} anchor={{ x: 0.5, y: 0.5 }} flat rotation={heading} zIndex={zIndex - 1} tracksViewChanges={false} tappable={false}>
      <View style={styles.headingRing}><View style={styles.headingArrow} /></View>
    </MarkerAnimated>}
    <MarkerAnimated key={key} coordinate={coordinate} title={title} anchor={{ x: 0.5, y: 0.5 }} zIndex={zIndex} tracksViewChanges={loadedKey !== key}>
      <VehicleBadge picture={picture} mirrored={mirrored} onReady={() => setLoadedKey(key)} />
    </MarkerAnimated>
  </>;
}

const styles = StyleSheet.create({
  badge: { width: 50, height: 50, borderRadius: 25, backgroundColor: '#ffffff', borderWidth: 2.5, borderColor: '#2563eb', alignItems: 'center', justifyContent: 'center' },
  picture: { width: 42, height: 42 },
  mirrored: { transform: [{ scaleX: -1 }] },
  // Wide enough that the arrow clears the vehicle badge in every direction.
  headingRing: { width: 84, height: 84, alignItems: 'center' },
  headingArrow: { width: 0, height: 0, borderLeftWidth: 8, borderRightWidth: 8, borderBottomWidth: 12, borderLeftColor: 'transparent', borderRightColor: 'transparent', borderBottomColor: '#2563eb' },
});
