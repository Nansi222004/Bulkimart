// Parcel availability (GET /capabilities) and catalogue (GET /catalogue: vehicles, areas, categories),
// shared by the Services page's Parcel panel (services/ServicesHub.jsx) and the booking page (ParcelDelivery.jsx).
//
// - While booking is on, both requests run at the same time instead of one after the other.
// - One download serves every caller: the Parcel panel and the booking page opened from it share it.
// - The last good answer is kept in this browser, so the next visit shows vehicles and the Book button at
//   once (and still works offline) while a fresh copy loads. It is only for display: quotes and bookings
//   are always priced and checked by the server against its current policy.
import { parcelRequest } from './parcelApi';
import { parcelBookingEnabled } from './parcelAvailability';

const SAVED_KEY = 'bulkimart:parcel-catalogue';
export const PARCEL_CATALOGUE_EVENT = 'bulkimart:parcel-catalogue';
// Booking types (Send Parcel, Home Shifting …): each has its own catalogue (?bookingType=code). '' = Send Parcel,
// which is also what the Services page shows. Each type's answer is saved under its own key.
const keyFor = type => (type ? `${SAVED_KEY}:${type}` : SAVED_KEY);
const pathFor = type => (type ? `/catalogue?bookingType=${encodeURIComponent(type)}` : '/catalogue');
const validPolicy = p => Boolean(p && Array.isArray(p.areas) && Array.isArray(p.categories) && Array.isArray(p.prohibitedItems));

/** The last answer saved in this browser: { flags, policy } (policy is null while booking is switched off), or null. */
export function savedParcelCatalogue(bookingType = '') {
  try {
    const saved = JSON.parse(localStorage.getItem(keyFor(bookingType)));
    if (typeof saved?.flags?.catalogue !== 'boolean') return null;
    return { flags: saved.flags, policy: validPolicy(saved.policy) ? saved.policy : null };
  } catch { return null; }
}

const pending = new Map();
/** A fresh { flags, policy } from the server (shared while in flight); saved for the next visit. */
export function loadParcelCatalogue(bookingType = '') {
  if (pending.has(bookingType)) return pending.get(bookingType);
  const work = (async () => {
    // Booking was on last time (the usual case): ask for both at once. Otherwise the catalogue is only
    // requested once availability says booking is on, so a switched-off service is never asked for it.
    const wasOn = parcelBookingEnabled((savedParcelCatalogue(bookingType) || savedParcelCatalogue())?.flags);
    const early = wasOn ? parcelRequest('customer', pathFor(bookingType)).catch(error => ({ error })) : null;
    const capabilities = await parcelRequest('customer', '/capabilities');
    const flags = capabilities.data;
    if (typeof flags?.catalogue !== 'boolean') throw new Error('Unable to check parcel availability. Please try again.');
    const enabled = parcelBookingEnabled(flags);
    const catalogue = enabled ? await (early || parcelRequest('customer', pathFor(bookingType)).catch(error => ({ error }))) : null;
    // The catalogue only matters while booking is on; a failure then is a failed load.
    if (enabled && catalogue.error) throw catalogue.error;
    const result = { flags, policy: enabled && validPolicy(catalogue?.data) ? catalogue.data : null };
    try { localStorage.setItem(keyFor(bookingType), JSON.stringify(result)); } catch { /* storage is optional */ }
    // Screens that show the service name (Services tab, bottom bar) refresh it.
    if (!bookingType) try { window.dispatchEvent(new Event(PARCEL_CATALOGUE_EVENT)); } catch { /* not in a browser */ }
    return result;
  })().finally(() => { pending.delete(bookingType); });
  pending.set(bookingType, work);
  return work;
}
/** The service's own name (admin setting), from the saved catalogue; "Parcel" until it loads. */
export const parcelServiceName = (policy = savedParcelCatalogue()?.policy) => policy?.service?.name || 'Parcel';
export const parcelServiceShortName = (policy = savedParcelCatalogue()?.policy) => policy?.service?.shortName || policy?.service?.name || 'Parcel';
