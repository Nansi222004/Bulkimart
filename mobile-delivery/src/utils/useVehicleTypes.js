import { useEffect, useState } from 'react';
import { getVehicleTypes } from '../services/delivery.api';
import { VEHICLE_TYPES, OPEN_VEHICLE_TYPES } from './riderDocuments';

/**
 * The vehicles a rider may choose now. Bicycle, bike, auto and car are always open; Van and Mini truck
 * only while an admin has an Active parcel vehicle that uses them. `keep` (the rider's own vehicle)
 * stays in the list even if it has since been closed.
 */
export default function useVehicleTypes(keep) {
  const [keys, setKeys] = useState(OPEN_VEHICLE_TYPES);
  // Whether each vehicle needs a driving licence, as the server says (the admin can make it optional for bikes).
  const [licence, setLicence] = useState({});
  useEffect(() => {
    let live = true;
    getVehicleTypes()
      .then((list) => {
        const next = (list || []).map((t) => t?.key).filter(Boolean);
        if (live && next.length) { setKeys(next); setLicence(Object.fromEntries((list || []).filter((t) => t?.key && typeof t.needsLicence === 'boolean').map((t) => [t.key, t.needsLicence]))); }
      })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  return VEHICLE_TYPES.filter((t) => keys.includes(t.key) || t.key === keep).map((t) => ({ ...t, needsLicence: licence[t.key] ?? defaultNeedsLicence(t.key) }));
}

/** Until the server answers: every motor vehicle needs a licence, a bicycle none. */
export const defaultNeedsLicence = (key) => Boolean(key) && key !== 'bicycle';
/** Whether this vehicle type needs a licence, from the list useVehicleTypes returned. */
export const vehicleNeedsLicence = (types, key) => (types || []).find((t) => t.key === key)?.needsLicence ?? defaultNeedsLicence(key);
