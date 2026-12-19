import { useEffect, useState } from 'react';
import { apiUrl } from '../../../utils/api';

// Always open; Van and Mini truck are added by the server only while an admin has an Active parcel
// vehicle that uses them (backend/utils/riderVehicles.js).
export const OPEN_RIDER_VEHICLE_TYPES = ['bicycle', 'bike', 'auto', 'car'];

// One request per page load for both hooks below.
let vehicleTypesRequest = null;
const loadVehicleTypes = () => {
  vehicleTypesRequest ||= fetch(apiUrl('/api/delivery/vehicle-types'), { headers: { Authorization: 'Bearer ' + localStorage.getItem('deliveryToken') } })
    .then(r => (r.ok ? r.json() : null))
    .then(body => (Array.isArray(body?.data) ? body.data : null))
    .catch(() => null)
    .then(list => { if (!list) vehicleTypesRequest = null; return list; });
  return vehicleTypesRequest;
};

/** Vehicle types this rider may choose now. `keep` stays in the list (a rider keeps their own vehicle). */
export function useRiderVehicleTypes(keep) {
  const [types, setTypes] = useState(OPEN_RIDER_VEHICLE_TYPES);
  useEffect(() => {
    let live = true;
    loadVehicleTypes().then(data => { const list = data ? data.map(t => t.key).filter(Boolean) : null; if (live && list?.length) setTypes(list); });
    return () => { live = false; };
  }, []);
  return keep && !types.includes(keep) ? [...types, keep] : types;
}

/**
 * needsLicence(type): whether that vehicle needs a driving licence, as the server says (the admin can make it
 * optional for bikes). Until it answers: every motor vehicle does, a bicycle does not.
 */
export function useRiderLicenceRule() {
  const [rules, setRules] = useState({});
  useEffect(() => {
    let live = true;
    loadVehicleTypes().then(data => { if (live && data) setRules(Object.fromEntries(data.filter(t => t?.key && typeof t.needsLicence === 'boolean').map(t => [t.key, t.needsLicence]))); });
    return () => { live = false; };
  }, []);
  return type => (rules[type] ?? (Boolean(type) && type !== 'bicycle'));
}
