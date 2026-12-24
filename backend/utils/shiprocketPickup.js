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
