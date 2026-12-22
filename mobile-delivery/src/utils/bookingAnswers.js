/**
 * The customer's answers to a parcel vehicle's booking questions (details.bookingFields on the job,
 * bookingFields on an offer): [{ key, label, value, display? }]. Older bookings have none.
 */
export const bookingAnswerText = (a) => (a?.display != null && a.display !== '' ? String(a.display) : a?.value === true ? 'Yes' : a?.value === false ? 'No' : String(a?.value ?? ''));
/** A link to open for a file answer (signed private link) or a map location answer; '' otherwise. */
export const bookingAnswerLink = (a) => {
  if (typeof a?.value === 'string' && /^https?:\/\//.test(a.value)) return a.value;
  const v = a?.value;
  if (v && typeof v === 'object' && Number.isFinite(Number(v.lat)) && Number.isFinite(Number(v.lng))) return `https://www.google.com/maps/search/?api=1&query=${Number(v.lat)},${Number(v.lng)}`;
  return '';
};
export const bookingAnswerList = (fields) => (Array.isArray(fields) ? fields.filter((a) => a && a.label) : []);
