/**
 * The customer's answers to a parcel vehicle's booking questions (details.bookingFields on the job,
 * bookingFields on an offer): [{ key, label, value, display? }]. Older bookings have none.
 */
export const bookingAnswerText = (a) => (a?.display != null && a.display !== '' ? String(a.display) : a?.value === true ? 'Yes' : a?.value === false ? 'No' : String(a?.value ?? ''));
export const bookingAnswerList = (fields) => (Array.isArray(fields) ? fields.filter((a) => a && a.label) : []);
