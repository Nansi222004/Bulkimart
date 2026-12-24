import { getRadiusSetting } from './radiusSetting.service.js';
import { QUICK_DELIVERY_CEILING_KM } from './radius.service.js';
import { httpError } from '../utils/response.js';

/** The highest Quick Commerce radius a store may have: the admin's seller maximum, never above the 100 km Quick ceiling. */
export const quickRadiusMaxKm = () => Math.min(Number(getRadiusSetting().sellerServiceMaxRadiusKm) || QUICK_DELIVERY_CEILING_KM, QUICK_DELIVERY_CEILING_KM);

/** A Quick Commerce radius typed by the seller or an admin: 0.5 km up to the maximum, one decimal. */
export const parseQuickRadiusKm = (raw) => {
  const n = Number(raw), max = quickRadiusMaxKm();
  if (raw === '' || raw === null || !Number.isFinite(n) || n < 0.5) throw httpError(400, 'Quick Commerce delivery radius must be at least 0.5 km');
  if (n > max) throw httpError(400, `Quick Commerce delivery radius cannot be more than ${max} km`);
  return Math.round(n * 10) / 10;
};
