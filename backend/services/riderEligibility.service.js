import { distanceKm } from '../utils/geo.js';
import { CHANNEL } from '../constants/enums.js';
import { activeGoTo, goToIneligibility } from './goTo.service.js';
import { riderVehicleNeedsLicence, riderVehicleTakesShopOrder } from '../utils/riderVehicles.js';

const position = location => location?.point?.coordinates?.length === 2
  ? { lat: location.point.coordinates[1], lng: location.point.coordinates[0] } : location;

const validPosition = location => Number.isFinite(location?.lat) && Number.isFinite(location?.lng)
  && Math.abs(location.lat) <= 90 && Math.abs(location.lng) <= 180;

// A rider can be on duty away from home, or have registered a base address
// without coordinates. Use the same valid position for discovery and acceptance.
export const riderPickupPosition = rider => {
  const current = position(rider.currentLocation);
  if (validPosition(current)) return current;
  const base = position(rider.baseLocation);
  return validPosition(base) ? base : undefined;
};

// Admin switch (Parcel settings → Compliance → "Driving licence required for bikes"). Off = bike riders need no
// licence, so a missing or lapsed one never holds them back. Cached here because licenceExpired is synchronous;
// refreshed from the policy every sweeper minute and on each settings save (refreshRiderLicenceRule in
// vehicleCompliance.service.js). Until the first refresh it is "required", exactly as before the switch existed.
let bikeLicenceOptional = false;
export const setBikeLicenceOptional = (value) => { bikeLicenceOptional = Boolean(value); };
export const isBikeLicenceOptional = () => bikeLicenceOptional;

// A rider whose vehicle needs a driving licence may not take work once it has expired. The licence is
// valid through its expiry date, so it counts as expired from the next day. Bicycles need no licence, bikes
// none while the admin has made the bike licence optional, and an admin-added type none when its licence switch
// is off (utils/riderVehicles.js, from the cached parcel settings).
export const licenceExpired = (rider, now = new Date()) => {
  if (!rider || rider.vehicleType === 'bicycle' || (rider.vehicleType === 'bike' && bikeLicenceOptional)) return false;
  if (rider.vehicleType && !riderVehicleNeedsLicence(rider.vehicleType)) return false;
  const expiry = rider.drivingLicense?.expiryDate ? new Date(rider.drivingLicense.expiryDate) : null;
  if (!expiry || Number.isNaN(expiry.getTime())) return false;
  return expiry.getTime() + 24 * 60 * 60 * 1000 <= now.getTime();
};

// Order-specific operational checks shared by availability and actual offers.
// Approval grants membership; it does not turn on the rider's duty switch.
// ignoreCoverage: skip the rider's own service pincodes and radius and the Same-Day pickup radius — used when
// nobody nearer is there and the order may go to any rider within the dispatch cap (riderDispatch.service.js).
export function riderIneligibility(rider, user, order, pickup, { requireDuty = true, ignoreCoverage = false } = {}) {
  if (order.fulfillment?.requestedRiderId && String(order.fulfillment.requestedRiderId) !== String(rider._id)) return 'another_rider_requested';
  if (rider.parcelReservation?.bookingId) return 'parcel_reserved';
  if (rider.status !== 'approved') return 'not_approved';
  // Van and mini-truck riders carry parcels only; an admin-added type takes Quick and/or normal shop orders only
  // when the admin has switched them on for it.
  if (!riderVehicleTakesShopOrder(rider.vehicleType, order?.type)) return 'parcel_only_vehicle';
  if (licenceExpired(rider)) return 'licence_expired';
  if (!user?.isActive || !user.roles?.includes('delivery')) return 'inactive_account';
  if (requireDuty && !rider.isAvailable) return 'off_duty';
  // Go To mode: only orders along the rider's route, in their direction, replace the usual
  // zone and radius rules (the route rules bound the distance instead).
  if (activeGoTo(rider)) return goToIneligibility(rider, position(pickup), order.shippingAddress);
  if (ignoreCoverage) return null;
  const zones = (rider.zones || []).map(String);
  if (zones.length && !zones.includes(String(pickup.pincode)) && !zones.includes(String(order.shippingAddress?.pincode))) return 'outside_coverage';
  const pickupDistance = distanceKm(riderPickupPosition(rider), position(pickup));
  if (order.type === CHANNEL.ECOM && (pickupDistance === undefined || pickupDistance > (Number(process.env.PICKUP_RADIUS_METERS) || 5000) * 3 / 1000)) return 'outside_pickup_radius';
  if (rider.deliveryRadiusKm != null) {
    if (pickupDistance === undefined || pickupDistance > rider.deliveryRadiusKm) return 'outside_rider_radius';
  }
  return null;
}
