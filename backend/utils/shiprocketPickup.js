/**
 * Whether Shiprocket will collect from a pickup address, from its row in GET settings/company/pickup.
 *
 * Read from the live account on 2026-12-24: the account's primary address has status 2, every other address that is
 * switched on has status 1, and `phone_verified` is 1 only once its phone number is verified in the panel. So
 * `phone_verified` is what decides; any other status is treated as not usable.
 */
const ACTIVE_STATUSES = [1, 2];
export const pickupRowActive = row => ACTIVE_STATUSES.includes(Number(row?.status));
export const pickupRowPhoneVerified = row => Number(row?.phone_verified) === 1;

/**
 * Did Shiprocket accept the pickup request? Some couriers schedule the pickup while the AWB is assigned; asking
 * again is then refused as "already in pickup queue", which means it is scheduled.
 * `settled` is one Promise.allSettled entry of schedulePickup().
 */
export const pickupRequestAccepted = (settled) => {
  const body = settled?.status === 'fulfilled' ? settled.value : settled?.reason?.response?.data;
  if (settled?.status === 'fulfilled' && Number(body?.pickup_status) === 1) return true;
  const said = [body?.message, body?.response?.data, body?.response].filter((value) => typeof value === 'string').join(' ');
  return /already[^.]*pick\s?up|pick\s?up[^.]*(already|scheduled|queued|generated)/i.test(said) && !/\b(not|fail\w*|unable|error)\b/i.test(said);
};
/** Shown to the seller until Shiprocket confirms the pickup; removed by the first pickup scan (courierTracking.service.js). */
export const PICKUP_UNCONFIRMED = 'Courier booked. Waiting for Shiprocket to confirm the pickup; keep the parcel packed. Do not book again.';
export const isPickupNotice = (message) => message === PICKUP_UNCONFIRMED || /^Waybill created; label or pickup/.test(message || '');
