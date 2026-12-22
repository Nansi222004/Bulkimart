// Parcel availability (GET /capabilities) and catalogue (GET /catalogue: vehicles, areas, categories),
// shared by the Parcel page (services/ServicesHub.jsx) and the booking screen (screens/ParcelDeliveryScreen.jsx).
//
// - While booking is on, both requests run at the same time instead of one after the other.
// - One download serves every caller: the Parcel page and the booking screen opened from it share it.
// - The last good answer is kept on the phone, so the next visit shows vehicles and the Book button at
//   once (and still works offline) while a fresh copy loads. It is only for display: quotes and bookings
//   are always priced and checked by the server against its current policy.
import { local, readJSON } from '../../lib/storage';
import { parcelBookingEnabled } from '../services/ServiceEntries';
import { parcelRequest } from './parcelLogic';

const SAVED_KEY = 'bulkimart:parcel-catalogue';
// Booking types (Send Parcel, Home Shifting …): each has its own catalogue (?bookingType=code). '' = Send Parcel,
// which is also what the Parcel page shows. Each type's answer is saved under its own key.
const keyFor = type => (type ? `${SAVED_KEY}:${type}` : SAVED_KEY);
const pathFor = type => (type ? `/catalogue?bookingType=${encodeURIComponent(type)}` : '/catalogue');
const listeners = new Set();
/** Called with the fresh Send Parcel answer (the service name and booking types live there). */
export const onParcelCatalogue = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const validPolicy = p => Boolean(p && Array.isArray(p.areas) && Array.isArray(p.categories) && Array.isArray(p.prohibitedItems));

/** The last answer saved on this phone: { flags, policy } (policy is null while booking is switched off), or null. */
export function savedParcelCatalogue(bookingType = '') {
  const saved = readJSON(local, keyFor(bookingType));
  if (typeof saved?.flags?.catalogue !== 'boolean') return null;
  return { flags: saved.flags, policy: validPolicy(saved.policy) ? saved.policy : null };
}

const pending = new Map();
/** A fresh { flags, policy } from the server (shared while in flight); saved for the next visit. */
export function loadParcelCatalogue(bookingType = '') {
  if (pending.has(bookingType)) return pending.get(bookingType);
  const work = (async () => {
    // Booking was on last time (the usual case): ask for both at once. Otherwise the catalogue is only
    // requested once availability says booking is on, so a switched-off service is never asked for it.
    const wasOn = parcelBookingEnabled((savedParcelCatalogue(bookingType) || savedParcelCatalogue())?.flags);
    const early = wasOn ? parcelRequest(pathFor(bookingType)).catch(error => ({ error })) : null;
    const capabilities = await parcelRequest('/capabilities');
    const flags = capabilities.data;
    if (typeof flags?.catalogue !== 'boolean') throw new Error('Unable to check parcel availability. Please try again.');
    const enabled = parcelBookingEnabled(flags);
    const catalogue = enabled ? await (early || parcelRequest(pathFor(bookingType)).catch(error => ({ error }))) : null;
    // The catalogue only matters while booking is on; a failure then is a failed load.
    if (enabled && catalogue.error) throw catalogue.error;
    const result = { flags, policy: enabled && validPolicy(catalogue?.data) ? catalogue.data : null };
    try { local.setItem(keyFor(bookingType), JSON.stringify(result)); } catch { /* optional cache */ }
    if (!bookingType) for (const fn of listeners) { try { fn(result); } catch { /* a screen's own problem */ } }
    return result;
  })().finally(() => { pending.delete(bookingType); });
  pending.set(bookingType, work);
  return work;
}
/** The service's own name (admin setting), from the saved catalogue; "Parcel" until it loads. */
export const parcelServiceName = (policy = savedParcelCatalogue()?.policy) => policy?.service?.name || 'Parcel';
export const parcelServiceShortName = (policy = savedParcelCatalogue()?.policy) => policy?.service?.shortName || policy?.service?.name || 'Parcel';
