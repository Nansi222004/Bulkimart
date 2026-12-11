import { useEffect, useState } from 'react';
import { apiUrl } from '../../../utils/api';

// Always open; Van and Mini truck are added by the server only while an admin has an Active parcel
// vehicle that uses them (backend/utils/riderVehicles.js).
export const OPEN_RIDER_VEHICLE_TYPES = ['bicycle', 'bike', 'auto', 'car'];

/** Vehicle types this rider may choose now. `keep` stays in the list (a rider keeps their own vehicle). */
export function useRiderVehicleTypes(keep) {
  const [types, setTypes] = useState(OPEN_RIDER_VEHICLE_TYPES);
  useEffect(() => {
    let live = true;
    fetch(apiUrl('/api/delivery/vehicle-types'), { headers: { Authorization: 'Bearer ' + localStorage.getItem('deliveryToken') } })
      .then(r => (r.ok ? r.json() : null))
      .then(body => { const list = Array.isArray(body?.data) ? body.data.map(t => t.key).filter(Boolean) : null; if (live && list?.length) setTypes(list); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  return keep && !types.includes(keep) ? [...types, keep] : types;
}
