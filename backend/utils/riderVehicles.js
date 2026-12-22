/**
 * Vehicles a delivery partner can register with.
 *
 * Six built-in types, plus any type the admin adds (Admin → Parcel settings → Rider vehicle types, stored in the
 * parcel policy as `config.riderVehicleTypes`). Every rule about a rider's vehicle — whether it is open for new
 * registrations, needs a driving licence, is a motor vehicle (RC + insurance), which licence classes and documents
 * it needs, and whether its riders take Quick or normal shop orders — comes from these settings.
 *
 * Built-in defaults: bicycle, bike, auto and car always open and take shop orders; van and mini truck are for
 * parcels only (owner decision 2026-12-11) and open only while the admin has an ACTIVE parcel vehicle that they
 * carry. Since vehicle records (2026-12-21) the admin may change a built-in type's name, Quick / normal shop-order
 * switches and registration (open / with a parcel vehicle / closed), plus its picture, licence classes and documents.
 * Legal rules stay in code: bicycle is not a motor vehicle, the others are and need a licence (bike: the
 * "Driving licence required for bikes" switch).
 *
 * Added types (owner decisions 2026-12-19): shop orders OFF by default (separate Quick / normal switches), driving
 * licence required by default (switch), licence classes and documents per type, open or closed for new
 * registrations, never deleted while a rider uses them (checked when the settings are saved).
 */
export const RIDER_VEHICLE_TYPES = ['bicycle', 'bike', 'auto', 'car', 'van', 'truck'];
export const ALWAYS_OPEN_RIDER_VEHICLES = ['bicycle', 'bike', 'auto', 'car'];
export const PARCEL_ONLY_RIDER_VEHICLES = ['van', 'truck'];
export const RIDER_VEHICLE_LABELS = { bicycle: 'Bicycle', bike: 'Bike', auto: 'Auto', car: 'Car', van: 'Van', truck: 'Mini truck' };
export const RIDER_VEHICLE_KEY = /^[a-z0-9][a-z0-9_-]{0,39}$/;
// When a built-in type is open for new riders: always, only while an active parcel vehicle carries it, or never.
export const BUILT_IN_REGISTRATIONS = ['open', 'parcel_vehicle', 'closed'];
/** The built-in rules as they are with no admin changes (what the six types did before vehicle records). */
export const builtInRiderVehicleDefaults = (key) => ({
  name: RIDER_VEHICLE_LABELS[key],
  quickOrders: !PARCEL_ONLY_RIDER_VEHICLES.includes(key), normalOrders: !PARCEL_ONLY_RIDER_VEHICLES.includes(key),
  registration: PARCEL_ONLY_RIDER_VEHICLES.includes(key) ? 'parcel_vehicle' : 'open',
});
/** The cached policy config this process last saw (compliance switches are read from it synchronously). */
export const cachedRiderVehicleConfig = () => cachedConfig;

/** A parcel vehicle's state: 'active' | 'inactive' | 'hidden' (older policies only had enabled true/false). */
export const parcelVehicleStatus = (v) => (['active', 'inactive', 'hidden'].includes(v?.status) ? v.status : v?.enabled === false ? 'hidden' : 'active');

const builtIn = (key) => ({
  key, name: RIDER_VEHICLE_LABELS[key], builtIn: true,
  motor: key !== 'bicycle',
  // Bike: see licenceRequired() (follows the bike switch).
  licenceRequired: key !== 'bicycle',
  quickOrders: !PARCEL_ONLY_RIDER_VEHICLES.includes(key), normalOrders: !PARCEL_ONLY_RIDER_VEHICLES.includes(key),
  // 'open' always; 'parcel_vehicle': open only while an active parcel vehicle carries it.
  registration: PARCEL_ONLY_RIDER_VEHICLES.includes(key) ? 'parcel_vehicle' : 'open',
  licenceClasses: [], requiredDocuments: [],
});

// The last policy config seen by this process (refreshed every sweeper minute and on each settings save, see
// vehicleCompliance.refreshRiderLicenceRule). Synchronous checks (shop-order eligibility, licence expiry) read it.
let cachedConfig = null;
export const setRiderVehicleConfig = (config) => { cachedConfig = config ? { riderVehicleTypes: config.riderVehicleTypes || [], compliance: config.compliance || {}, vehicles: config.vehicles || [] } : null; };
const configOr = (config) => (Array.isArray(config?.riderVehicleTypes) ? config : cachedConfig ? { ...cachedConfig, ...(config?.compliance ? { compliance: config.compliance } : {}), ...(config?.vehicles ? { vehicles: config.vehicles } : {}) } : config || {});

/** Every rider vehicle type (built-in first, then added ones) with its rules, for this config (or the cached one). */
export function riderVehicleTypes(config) {
  const c = configOr(config);
  const rows = Array.isArray(c.riderVehicleTypes) ? c.riderVehicleTypes : [];
  const byKey = new Map(rows.filter((r) => r && typeof r.key === 'string').map((r) => [r.key, r]));
  const bikeOptional = c.compliance?.bikeLicenceRequired === false;
  const builtIns = RIDER_VEHICLE_TYPES.map((key) => {
    const b = builtIn(key), o = byKey.get(key) || {};
    // Admin overrides (vehicle records, 2026-12-21). Absent = today's rules. Motor vehicle and licence stay legal
    // rules in code (bike: the licence switch).
    const registration = BUILT_IN_REGISTRATIONS.includes(o.registration) ? o.registration : b.registration;
    return { ...b, name: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : b.name,
      licenceRequired: key === 'bike' ? !bikeOptional : b.licenceRequired, imageUrl: o.imageUrl || '',
      quickOrders: typeof o.quickOrders === 'boolean' ? o.quickOrders : b.quickOrders,
      normalOrders: typeof o.normalOrders === 'boolean' ? o.normalOrders : b.normalOrders,
      registration, status: registration === 'closed' ? 'closed' : 'open',
      licenceClasses: Array.isArray(o.licenceClasses) ? o.licenceClasses : [], requiredDocuments: Array.isArray(o.requiredDocuments) ? o.requiredDocuments : [] };
  });
  const added = rows.filter((r) => r && RIDER_VEHICLE_KEY.test(r.key || '') && !RIDER_VEHICLE_TYPES.includes(r.key)).map((r) => {
    const motor = r.motor !== false;
    return { key: r.key, name: r.name || r.key, builtIn: false, motor, licenceRequired: motor && r.licenceRequired !== false,
      quickOrders: r.quickOrders === true, normalOrders: r.normalOrders === true, registration: r.status === 'closed' ? 'closed' : 'open',
      status: r.status === 'closed' ? 'closed' : 'open', imageUrl: r.imageUrl || '', icon: r.icon || '',
      licenceClasses: Array.isArray(r.licenceClasses) ? r.licenceClasses : [], requiredDocuments: Array.isArray(r.requiredDocuments) ? r.requiredDocuments : [] };
  });
  return [...builtIns, ...added];
}
/** One rider vehicle type's rules, or null for a key nobody defines. */
export const riderVehicleType = (key, config) => riderVehicleTypes(config).find((t) => t.key === key) || null;
export const isRiderVehicleKey = (key, config) => Boolean(riderVehicleType(key, config));
export const riderVehicleLabel = (key, config) => riderVehicleType(key, config)?.name || RIDER_VEHICLE_LABELS[key] || String(key || '');
/** Whether this rider vehicle is a motor vehicle (RC + insurance needed). Unknown keys count as motor vehicles. */
export const isMotorRiderVehicle = (key, config) => Boolean(key) && (riderVehicleType(key, config)?.motor ?? true);
/** Whether a rider with this vehicle must hold a driving licence. Unknown keys: yes (the safe side). */
export const riderVehicleNeedsLicence = (key, config) => Boolean(key) && (riderVehicleType(key, config)?.licenceRequired ?? true);
/** Whether riders with this vehicle take this shop order: Quick (grocery) or normal (ecommerce and the rest). */
export const riderVehicleTakesShopOrder = (key, orderType, config) => {
  const t = riderVehicleType(key, config);
  if (!t) return !key; // no vehicle on file: the older checks decide; an unknown key takes nothing
  return orderType === 'grocery' ? t.quickOrders : t.normalOrders;
};
/** Rider vehicles that take no Quick orders (Quick return pickups skip them). */
export const noQuickRiderVehicles = (config) => riderVehicleTypes(config).filter((t) => !t.quickOrders).map((t) => t.key);

/** Rider vehicle types open for registration under a parcel policy config. */
export const registerableRiderVehicles = (config) => {
  const carried = new Set((config?.vehicles || []).filter((v) => parcelVehicleStatus(v) === 'active').flatMap((v) => v.riderVehicleTypes || []));
  return riderVehicleTypes(config).filter((t) => t.registration === 'open' || (t.registration === 'parcel_vehicle' && carried.has(t.key))).map((t) => t.key);
};

/**
 * How a customer's tracking map draws this rider: the type's name, its uploaded picture, and for an added type the
 * standard picture to use when there is no upload (the apps fall back to a plain marker for anything else).
 */
export const riderVehicleDisplay = (key, config) => {
  if (!key) return {};
  const t = riderVehicleType(key, config);
  return { vehicleLabel: riderVehicleLabel(key, config), ...(t?.imageUrl ? { vehicleImageUrl: t.imageUrl } : {}), ...(t && !t.builtIn && t.icon ? { vehicleIcon: t.icon } : {}) };
};
