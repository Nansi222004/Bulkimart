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
  useEffect(() => {
    let live = true;
    getVehicleTypes()
      .then((list) => { const next = (list || []).map((t) => t?.key).filter(Boolean); if (live && next.length) setKeys(next); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  return VEHICLE_TYPES.filter((t) => keys.includes(t.key) || t.key === keep);
}
