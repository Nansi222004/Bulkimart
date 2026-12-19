// Port of components/DeliveryMap.jsx with react-native-maps (Google provider): store, home and rider pins, the
// route, leg framing (only when the leg changes) and the "Assigning a delivery partner" / rider cards.
// The web asks Google Directions (JS) for the road; the app draws the route the backend stored for the trip
// (`track.route.polyline`). Addresses without coordinates are located through the backend's /api/geo/forward.
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Image, Linking, Pressable, StyleSheet, View } from 'react-native';
import Constants from 'expo-constants';
import MapView, { Marker, Polyline, PROVIDER_GOOGLE } from 'react-native-maps';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { request } from '../api/client';
import { formatEta, liveEtaMinutes, quickEtaMinutes, snapToRoute } from '../lib/deliveryEta';
import VehicleMarker, { VEHICLE_MAP_PICTURES, vehiclePictureKey } from './VehicleMarker';
import { Text } from './ui';
import FullMapModal, { ExpandMapButton, RecentreButton } from './FullMapModal';

const MAPS_CONFIGURED = Boolean(Constants.expoConfig?.extra?.mapsConfigured);

const STAGE_TEXT = {
  accepted: { title: 'Partner assigned', sub: 'Getting ready to go to the store' },
  heading_to_store: { title: 'Partner on the way', sub: 'Heading to the store for your order' },
  arrived_at_store: { title: 'At the store', sub: 'Collecting your order' },
  picked_up: { title: 'Order collected', sub: 'On the way to you' },
  in_transit: { title: 'On the way to you', sub: null },
  arrived_at_customer: { title: 'Arrived at your address', sub: 'Please come to collect it' },
  delivered: { title: 'Delivered', sub: null },
};

/** Google encoded polyline → [{ latitude, longitude }]. */
export function decodePolyline(encoded) {
  if (typeof encoded !== 'string' || !encoded) return [];
  const points = [];
  let index = 0, lat = 0, lng = 0;
  while (index < encoded.length) {
    for (const axis of [0, 1]) {
      let result = 0, shift = 0, byte;
      do { byte = encoded.charCodeAt(index++) - 63; result |= (byte & 0x1f) << shift; shift += 5; } while (byte >= 0x20 && index < encoded.length);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (axis === 0) lat += delta; else lng += delta;
    }
    points.push({ latitude: lat / 1e5, longitude: lng / 1e5 });
  }
  return points;
}

// The road line, the same blue as the parcel map.
const ROUTE_BLUE = '#2563eb';
// The store-to-home part of the trip, before the rider has the order: lighter, so the rider's own way stands out.
const TRIP_BLUE = '#93c5fd';
const hasPoint = p => typeof p?.lat === 'number' && typeof p?.lng === 'number';
const toLatLng = p => ({ latitude: p.lat, longitude: p.lng });

/**
 * Centre and span covering the points with a margin (at least ~900 m across), or null with none.
 * coveredBelow is the share of the map's height hidden by a card along its bottom, and coveredAbove the share
 * kept free at the top for the stop chips drawn above their dots: the view is stretched by those shares, so the
 * points sit in the visible part instead of under the card or with their label cut off.
 */
export function regionAround(points, { coveredBelow = 0, coveredAbove = 0 } = {}) {
  if (!points.length) return null;
  const lats = points.map(p => p.lat), lngs = points.map(p => p.lng);
  const span = (lo, hi) => Math.max(0.008, (hi - lo) * 1.8);
  const latSpan = span(Math.min(...lats), Math.max(...lats));
  const top = (Math.min(...lats) + Math.max(...lats)) / 2 + latSpan / 2;
  const below = Math.min(Math.max(coveredBelow, 0), 0.5), above = Math.min(Math.max(coveredAbove, 0), 0.3);
  const latitudeDelta = latSpan / (1 - below - above);
  return { latitude: top + latitudeDelta * above - latitudeDelta / 2, longitude: (Math.min(...lngs) + Math.max(...lngs)) / 2,
    latitudeDelta, longitudeDelta: span(Math.min(...lngs), Math.max(...lngs)) };
}

/**
 * A labelled stop, the same as the parcel map: a chip ("Store", "Home") above a ring dot. Android snapshots a
 * marker's drawing, so it is allowed to draw for a moment before being frozen (frozen at once, the label and
 * icon came out blank and only a coloured circle showed).
 */
function StopMarker({ point, label, title, color }) {
  const [drawing, setDrawing] = useState(true);
  useEffect(() => { const t = setTimeout(() => setDrawing(false), 600); return () => clearTimeout(t); }, []);
  return <Marker coordinate={toLatLng(point)} title={title} anchor={{ x: 0.5, y: 1 }} tracksViewChanges={drawing}>
    <View style={{ alignItems: 'center' }}>
      <View style={styles.stopChip}><Text style={styles.stopChipText}>{label}</Text></View>
      <View style={[styles.stopDot, { borderColor: color }]}><View style={[styles.stopDotInner, { backgroundColor: color }]} /></View>
    </View>
  </Marker>;
}

function useGeocoded(point) {
  const [geo, setGeo] = useState(null);
  useEffect(() => {
    if (hasPoint(point) || !point?.address) return undefined;
    let cancelled = false;
    request(`/api/geo/forward?q=${encodeURIComponent(point.address)}`).then(({ ok, body }) => {
      if (!cancelled && ok && hasPoint(body.data)) setGeo({ ...point, lat: body.data.lat, lng: body.data.lng });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [point?.address, point?.lat, point?.lng]); // eslint-disable-line react-hooks/exhaustive-deps
  return hasPoint(point) ? point : geo;
}

function Pulse() {
  const value = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([Animated.timing(value, { toValue: 0.25, duration: 600, useNativeDriver: true }), Animated.timing(value, { toValue: 1, duration: 600, useNativeDriver: true })]));
    loop.start();
    return () => loop.stop();
  }, [value]);
  return <Animated.View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: '#facc15', opacity: value }} />;
}

/**
 * fullScreen draws the map filling its parent (inside FullMapModal) with a re-centre button; the small map has an
 * expand button that opens that full view of the same order.
 */
export default function DeliveryMap(props) {
  const { pickup, drop, rider, status, stage, etaMin, routePolyline, tripPolyline, roadMin = null, height = 260, fullScreen = false } = props;
  const map = useRef(null);
  const framedFor = useRef(undefined);
  const [ready, setReady] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const insets = useSafeAreaInsets();
  const shop = useGeocoded(pickup);
  const home = useGeocoded(drop);
  const here = hasPoint(rider?.location) ? rider.location : null;
  const destination = rider?.leg === 'to_customer' ? home : shop;
  const fullRoute = decodePolyline(routePolyline);
  // The rider drawn on the road (road behind them trimmed), or a dotted link to the road when GPS is off it.
  const onRoute = here ? snapToRoute(here, fullRoute) : null;
  const route = onRoute ? onRoute.line : fullRoute;
  // Before pickup: the store-to-home road as well (the rest of the trip), so a line shows even when the rider is
  // already at the store. With no road route at all, a dashed straight line to the next stop instead of nothing.
  const tripRoute = rider && rider.leg !== 'to_customer' ? decodePolyline(tripPolyline) : [];
  const straightLine = here && destination && route.length < 2 ? [toLatLng(here), toLatLng(destination)] : null;
  const routeError = here && !destination ? `No ${rider?.leg === 'to_customer' ? 'customer' : 'store'} coordinates on this order` : '';
  // Recomputed from the rider's live position on every fix, so it counts down as they get closer.
  // Falls back to the trip's stored estimate until the first fix arrives.
  const liveEta = rider ? liveEtaMinutes({ rider: { ...rider, location: here }, shop, home, stage, roadMin }) : null;
  // No ETA once the rider is at the door ("Arrived · Arriving in 2 min" contradicted itself, QA #68).
  const arrivingIn = stage === 'arrived_at_customer' ? null : liveEta ?? (rider?.leg === 'to_customer' && etaMin ? etaMin : null);
  const usualEta = quickEtaMinutes(shop, home);

  /**
   * What the map shows, worked out from the points themselves like the parcel map: before a rider, the store and
   * the home; with a rider, the rider and the stop they are heading to. It refits only when that set changes
   * (an address is found, the rider appears, the leg changes), not on every move, so the customer can pan.
   * The old version framed nothing until a rider was assigned and opened on the whole country.
   */
  const framePoints = (here ? [here, destination] : [shop, home]).filter(Boolean);
  const assigning = !rider && ['confirmed', 'preparing', 'dispatched'].includes(status);
  // On the full map the status card covers its bottom; keep the rider and stops above it, and room at the top for
  // the stop chips (and the close/re-centre buttons). On the small map the card sits below the map, not on it.
  const cardShare = (rider || assigning) && fullScreen ? 0.15 : 0;
  const region = regionAround(framePoints, { coveredBelow: cardShare, coveredAbove: fullScreen ? 0.15 : 0.12 });
  const frameKey = `${shop ? 's' : ''}${home ? 'h' : ''}${here ? 'r' : ''}|${rider?.leg || ''}`;
  useEffect(() => {
    if (!ready || !map.current || !region || framedFor.current === frameKey) return;
    framedFor.current = frameKey;
    map.current.animateToRegion(region, 300);
  }, [ready, frameKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!MAPS_CONFIGURED) {
    return <View style={[styles.unavailable, { height }]}>
      <Text style={{ fontSize: 24 }}>🗺️</Text>
      <Text style={{ fontSize: 12, fontWeight: '700', color: '#475569' }}>Map unavailable</Text>
      <Text style={{ fontSize: 11, color: '#94a3b8', textAlign: 'center' }}>The map is unavailable. Search or enter the address instead.</Text>
    </View>;
  }
  // Full map: the card floats over the bottom. Small map: it is drawn under the map so it never hides the route.
  const cardPlace = fullScreen ? [styles.cardFloat, { bottom: insets.bottom + 16 }] : styles.cardBelow;
  return <View style={fullScreen ? styles.fullWrap : styles.wrap}>
    <MapView ref={map} provider={PROVIDER_GOOGLE} style={fullScreen ? { flex: 1 } : { height, width: '100%' }} onMapReady={() => setReady(true)} userInterfaceStyle="light"
      initialRegion={region || { latitude: 22.5937, longitude: 78.9629, latitudeDelta: 22, longitudeDelta: 22 }}
      showsPointsOfInterest={false} showsBuildings={false} toolbarEnabled={false} zoomControlEnabled={!fullScreen} rotateEnabled={false}>
      {shop && <StopMarker point={shop} label="Store" title={shop.name || 'Store'} color="#16a34a" />}
      {home && <StopMarker point={home} label="Home" title={home.name || 'Your address'} color="#dc2626" />}
      {onRoute?.connector && <Polyline coordinates={onRoute.connector} strokeColor={ROUTE_BLUE} strokeWidth={2} lineDashPattern={[6, 6]} />}
      {here && <VehicleMarker point={onRoute?.point || here} heading={onRoute?.heading ?? null} onRoad={!!onRoute?.snapped} imageUrl={rider?.vehicleImageUrl} vehicleIcon={rider?.vehicleIcon} vehicleType={rider?.vehicleType} title={rider?.name || 'Delivery partner'} zIndex={3} />}
      {tripRoute.length > 1 && <Polyline coordinates={tripRoute} strokeColor={TRIP_BLUE} strokeWidth={4} lineCap="round" lineJoin="round" />}
      {route.length > 1 && <Polyline coordinates={route} strokeColor={ROUTE_BLUE} strokeWidth={5} lineCap="round" lineJoin="round" />}
      {straightLine && <Polyline coordinates={straightLine} strokeColor={ROUTE_BLUE} strokeWidth={3} lineDashPattern={[8, 6]} />}
    </MapView>
    {!ready && <View style={[StyleSheet.absoluteFill, styles.loading]}><Text style={{ fontSize: 12, fontWeight: '700', color: '#64748b' }}>Loading map…</Text></View>}
    {ready && routeError ? <View style={[styles.routeError, fullScreen ? { top: insets.top + 66 } : { right: 58 }]}><Text style={{ color: '#fff', fontSize: 11, fontWeight: '700' }}>⚠️ {routeError}</Text></View> : null}
    {ready && assigning && <View style={[styles.card, cardPlace]}>
      <Pulse />
      <View style={{ flex: 1 }}><Text style={styles.cardTitle}>Assigning a delivery partner</Text><Text style={styles.cardSub}>{status === 'dispatched' ? 'Your order is packed and waiting for pickup' : 'The store is preparing your order'}{usualEta ? ` · Usually arrives in ${formatEta(usualEta)}` : ''}</Text></View>
    </View>}
    {ready && rider && <View style={[styles.card, cardPlace]}>
      <View style={styles.cardVehicle}><Image source={VEHICLE_MAP_PICTURES[vehiclePictureKey({ vehicleType: rider.vehicleType })]} style={{ width: 30, height: 30 }} resizeMode="contain" /></View>
      <View style={{ flex: 1 }}>
        <Text style={styles.cardTitle}>{STAGE_TEXT[stage]?.title || (rider.leg === 'to_customer' ? 'On the way to you' : 'Heading to the store')}{arrivingIn ? <Text style={{ color: '#facc15' }}> · Arriving in {formatEta(arrivingIn)}</Text> : null}</Text>
        <Text style={styles.cardSub}>{rider.name || 'Your delivery partner'}{rider.vehicleNo ? ` · ${rider.vehicleNo}` : ''}{STAGE_TEXT[stage]?.sub ? ` · ${STAGE_TEXT[stage].sub}` : ''}</Text>
      </View>
      {rider.phone ? <Pressable onPress={() => Linking.openURL(`tel:${rider.phone}`).catch(() => {})} style={styles.call}><Text style={{ color: '#fff', fontSize: 11, fontWeight: '800' }}>📞 Call</Text></Pressable> : null}
    </View>}
    {ready && fullScreen && region ? <RecentreButton onPress={() => map.current?.animateToRegion(region, 300)} /> : null}
    {ready && !fullScreen ? <ExpandMapButton onPress={() => setExpanded(true)} /> : null}
    {!fullScreen && <FullMapModal visible={expanded} onClose={() => setExpanded(false)}>
      <DeliveryMap {...props} fullScreen />
    </FullMapModal>}
  </View>;
}

const styles = StyleSheet.create({
  fullWrap: { flex: 1 },
  wrap: { borderRadius: 12, overflow: 'hidden', borderWidth: 1.5, borderColor: '#e2e8f0' },
  unavailable: { borderRadius: 12, backgroundColor: '#f8fafc', borderWidth: 1.5, borderStyle: 'dashed', borderColor: '#cbd5e1', alignItems: 'center', justifyContent: 'center', gap: 6, padding: 20 },
  loading: { backgroundColor: '#f1f5f9', alignItems: 'center', justifyContent: 'center' },
  routeError: { position: 'absolute', top: 10, left: 12, right: 12, backgroundColor: 'rgba(180,83,9,0.94)', borderRadius: 8, paddingVertical: 7, paddingHorizontal: 11 },
  cardFloat: { position: 'absolute', left: 12, right: 12 },
  cardBelow: { borderRadius: 0 },
  card: { backgroundColor: 'rgba(15,23,42,0.92)', borderRadius: 10, paddingVertical: 10, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 10 },
  cardTitle: { color: '#fff', fontSize: 12, fontWeight: '800' },
  cardSub: { color: '#fff', fontSize: 10, opacity: 0.75 },
  cardVehicle: { width: 36, height: 36, borderRadius: 18, backgroundColor: '#ffffff', alignItems: 'center', justifyContent: 'center' },
  call: { backgroundColor: '#1b7a37', borderRadius: 8, paddingVertical: 6, paddingHorizontal: 10 },
  stopChip: { backgroundColor: '#ffffff', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5, marginBottom: 3, borderWidth: 1, borderColor: '#e2e8f0', elevation: 3 },
  stopChipText: { fontSize: 13, fontWeight: '700', color: '#0f172a' },
  stopDot: { width: 20, height: 20, borderRadius: 10, borderWidth: 3, backgroundColor: '#ffffff', alignItems: 'center', justifyContent: 'center' },
  stopDotInner: { width: 8, height: 8, borderRadius: 4 },
});
