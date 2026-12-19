import { useEffect, useState } from 'react';
import { apiUrl } from '../../../utils/api';

// The offline fallback: the always-open built-in types. The live list comes from the server and includes Van and
// Mini truck while an admin has an Active parcel vehicle that uses them, plus any type the admin added under
// Parcel settings → Rider vehicle types (backend/utils/riderVehicles.js), so new types need no website update.
export const OPEN_RIDER_VEHICLE_TYPES = ['bicycle', 'bike', 'auto', 'car'];
const BUILT_IN_LABELS = { bicycle: 'Bicycle', bike: 'Bike', auto: 'Auto', car: 'Car', van: 'Van', truck: 'Mini truck' };
const defaultMotor = key => key !== 'bicycle';
const defaultNeedsLicence = key => Boolean(key) && key !== 'bicycle';

// One request per page load for every hook below.
let vehicleTypesRequest = null;
const loadVehicleTypes = () => {
  vehicleTypesRequest ||= fetch(apiUrl('/api/delivery/vehicle-types'), { headers: { Authorization: 'Bearer ' + localStorage.getItem('deliveryToken') } })
    .then(r => (r.ok ? r.json() : null))
    .then(body => (Array.isArray(body?.data) ? body.data : null))
    .catch(() => null)
    .then(list => { if (!list) vehicleTypesRequest = null; return list; });
  return vehicleTypesRequest;
};
const fallback = () => OPEN_RIDER_VEHICLE_TYPES.map(key => ({ key, label: BUILT_IN_LABELS[key], motor: defaultMotor(key), needsLicence: defaultNeedsLicence(key), parcelOnly: false, builtIn: true }));
const normalise = t => ({ ...t, label: t.label || BUILT_IN_LABELS[t.key] || t.key, motor: typeof t.motor === 'boolean' ? t.motor : defaultMotor(t.key), needsLicence: typeof t.needsLicence === 'boolean' ? t.needsLicence : defaultNeedsLicence(t.key) });

/**
 * Vehicle types this rider may choose now: [{ key, label, needsLicence, motor, parcelOnly, builtIn, imageUrl?, icon? }].
 * `keep` (the rider's own vehicle) stays in the list even if since closed; `keepInfo` (profile.vehicleTypeInfo) gives its rules.
 */
export function useRiderVehicleList(keep, keepInfo) {
  const [types, setTypes] = useState(fallback);
  useEffect(() => {
    let live = true;
    loadVehicleTypes().then(data => { const list = (data || []).filter(t => t?.key); if (live && list.length) setTypes(list.map(normalise)); });
    return () => { live = false; };
  }, []);
  if (!keep || types.some(t => t.key === keep)) return types;
  const motor = typeof keepInfo?.motor === 'boolean' ? keepInfo.motor : defaultMotor(keep);
  return [...types, { key: keep, label: keepInfo?.label || BUILT_IN_LABELS[keep] || keep, motor, needsLicence: keepInfo?.licence ? keepInfo.licence === 'required' : motor && defaultNeedsLicence(keep), ...(keepInfo?.imageUrl ? { imageUrl: keepInfo.imageUrl } : {}) }];
}

/** Vehicle type keys this rider may choose now. `keep` stays in the list (a rider keeps their own vehicle). */
export function useRiderVehicleTypes(keep) {
  return useRiderVehicleList(keep).map(t => t.key);
}

/**
 * needsLicence(type): whether that vehicle needs a driving licence, as the server says (the admin can make it
 * optional for bikes and for added types). Until it answers: every motor vehicle does, a bicycle does not.
 */
export function useRiderLicenceRule() {
  const list = useRiderVehicleList();
  return type => list.find(t => t.key === type)?.needsLicence ?? defaultNeedsLicence(type);
}

/** Whether a type is a motor vehicle (number plate, RC, insurance), from a useRiderVehicleList result. */
export const riderVehicleIsMotor = (list, type) => list.find(t => t.key === type)?.motor ?? defaultMotor(type);
/** Whether the rider's own vehicle carries a driving licence (profile.vehicleTypeInfo from /me when present). */
export const profileHasLicence = profile => (profile?.vehicleTypeInfo?.licence ? profile.vehicleTypeInfo.licence !== 'none' : defaultNeedsLicence(profile?.vehicleType));
