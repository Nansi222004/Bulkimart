// Icons for booking types and the service (backend PARCEL_BOOKING_TYPE_ICONS). An uploaded picture replaces them.
// Same map in mobile-user/src/components/parcels/bookingTypeIcons.js.
export const BOOKING_TYPE_EMOJI = { parcel: '📦', box: '🗃️', home: '🏠', store: '🏬', truck: '🚚', van: '🚐', bike: '🏍️', scooter: '🛵', auto: '🛺', car: '🚗' };
export const bookingTypeEmoji = icon => BOOKING_TYPE_EMOJI[icon] || BOOKING_TYPE_EMOJI.parcel;
