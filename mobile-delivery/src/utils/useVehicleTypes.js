import { useEffect, useState } from 'react';
import { getVehicleTypes } from '../services/delivery.api';
import { VEHICLE_TYPES, OPEN_VEHICLE_TYPES } from './riderDocuments';

/**
 * The vehicles a rider may choose now, straight from the server (GET /api/delivery/vehicle-types), so a
 * type the admin adds (Parcel settings → Rider vehicle types) shows up without an app update. Each entry:
 * { key, label, needsLicence, motor, imageUrl?, icon? }. Until the server answers (or offline) the four
 * always-open built-in types are offered. `keep` (the rider's own vehicle) stays in the list even if it has
 * since been closed; `keepInfo` (profile.vehicleTypeInfo) gives its label and rules then.
 */
export default function useVehicleTypes(keep, keepInfo) {
  const [list, setList] = useState(null);
  useEffect(() => {
    let live = true;
    getVehicleTypes()
      .then((rows) => { const next = (rows || []).filter((t) => t?.key && t?.label); if (live && next.length) setList(next); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  const types = list
    ? list.map((t) => ({ ...t, needsLicence: typeof t.needsLicence === 'boolean' ? t.needsLicence : defaultNeedsLicence(t.key), motor: typeof t.motor === 'boolean' ? t.motor : defaultMotor(t.key) }))
    : VEHICLE_TYPES.filter((t) => OPEN_VEHICLE_TYPES.includes(t.key)).map((t) => ({ ...t, needsLicence: defaultNeedsLicence(t.key), motor: defaultMotor(t.key) }));
  if (keep && !types.some((t) => t.key === keep)) {
    const builtIn = VEHICLE_TYPES.find((t) => t.key === keep);
    const motor = typeof keepInfo?.motor === 'boolean' ? keepInfo.motor : defaultMotor(keep);
    types.push({ key: keep, label: keepInfo?.label || builtIn?.label || keep, motor, needsLicence: keepInfo?.licence ? keepInfo.licence === 'required' : motor && defaultNeedsLicence(keep), ...(keepInfo?.imageUrl ? { imageUrl: keepInfo.imageUrl } : {}) });
  }
  return types;
}

/** Until the server answers: every motor vehicle needs a licence, a bicycle none. */
export const defaultNeedsLicence = (key) => Boolean(key) && key !== 'bicycle';
/** Until the server answers: everything but a bicycle is a motor vehicle (number plate, RC, insurance). */
export const defaultMotor = (key) => key !== 'bicycle';
/** Whether this vehicle type needs a licence, from the list useVehicleTypes returned. */
export const vehicleNeedsLicence = (types, key) => (types || []).find((t) => t.key === key)?.needsLicence ?? defaultNeedsLicence(key);
/** Whether this vehicle type is a motor vehicle, from the list useVehicleTypes returned. */
export const vehicleIsMotor = (types, key) => (types || []).find((t) => t.key === key)?.motor ?? defaultMotor(key);
/** "Vehicle number" for motor vehicles, "<Name> identifier" (e.g. "Bicycle identifier") for the rest. */
export const vehicleNumberLabel = (types, key) => {
  if (!key || vehicleIsMotor(types, key)) return 'Vehicle number';
  return `${(types || []).find((t) => t.key === key)?.label || 'Vehicle'} identifier`;
};
/** Whether the rider's own vehicle (profile.vehicleTypeInfo from /me) carries a driving licence. */
export const profileHasLicence = (p) => {
  const info = p?.vehicleTypeInfo;
  if (info?.licence) return info.licence !== 'none';
  return defaultNeedsLicence(p?.vehicleType);
};
