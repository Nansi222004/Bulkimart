/**
 * Vehicles a delivery partner can register with.
 *
 * Bicycle, bike, auto and car are always open. Van and mini truck are for parcels only (owner decision
 * 2026-12-11): a rider can register with one only while the admin has an ACTIVE parcel vehicle that those
 * riders carry (Admin → Parcel policy → Vehicles), and such riders never receive shop orders or return pickups.
 */
export const RIDER_VEHICLE_TYPES = ['bicycle', 'bike', 'auto', 'car', 'van', 'truck'];
export const ALWAYS_OPEN_RIDER_VEHICLES = ['bicycle', 'bike', 'auto', 'car'];
export const PARCEL_ONLY_RIDER_VEHICLES = ['van', 'truck'];
export const RIDER_VEHICLE_LABELS = { bicycle: 'Bicycle', bike: 'Bike', auto: 'Auto', car: 'Car', van: 'Van', truck: 'Mini truck' };

/** A parcel vehicle's state: 'active' | 'inactive' | 'hidden' (older policies only had enabled true/false). */
export const parcelVehicleStatus = (v) => (['active', 'inactive', 'hidden'].includes(v?.status) ? v.status : v?.enabled === false ? 'hidden' : 'active');

/** Rider vehicle types open for registration under a parcel policy config. */
export const registerableRiderVehicles = (config) => {
  const carried = new Set((config?.vehicles || []).filter((v) => parcelVehicleStatus(v) === 'active').flatMap((v) => v.riderVehicleTypes || []));
  return [...ALWAYS_OPEN_RIDER_VEHICLES, ...PARCEL_ONLY_RIDER_VEHICLES.filter((t) => carried.has(t))];
};
