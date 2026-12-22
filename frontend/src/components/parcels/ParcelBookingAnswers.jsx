/**
 * The customer's answers to the vehicle's booking questions (helpers, floors, loading, ...), frozen with the booking
 * as details.bookingFields: [{ key, label, value, display? }]. Older bookings have none and show nothing.
 * `charges` (optional) are the priced lines [{ label, feePaise }]: the customer and admin see what each added.
 * Never pass driver shares here: the customer page must not show them.
 */
export const bookingAnswerText = a => (a?.display != null && a.display !== '' ? String(a.display) : a?.value === true ? 'Yes' : a?.value === false ? 'No' : String(a?.value ?? ''));

// A file answer's reference is signed into a private link in API responses; a location answer opens in maps.
const fileLink = a => (typeof a?.value === 'string' && /^(https?:\/\/|\/)/.test(a.value) ? a.value : '');
const mapLink = a => (a?.value && typeof a.value === 'object' && Number.isFinite(Number(a.value.lat)) && Number.isFinite(Number(a.value.lng)) ? `https://www.google.com/maps/search/?api=1&query=${Number(a.value.lat)},${Number(a.value.lng)}` : '');
function AnswerValue({ a }) {
  const file = fileLink(a), map = mapLink(a);
  return <>{bookingAnswerText(a)}{file && <> · <a href={file} target="_blank" rel="noreferrer">Open file ↗</a></>}{map && <> · <a href={map} target="_blank" rel="noreferrer">Open map ↗</a></>}</>;
}

const rupees = paise => '₹' + (Number(paise || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });

export default function ParcelBookingAnswers({ fields, charges, title = 'Booking requests', className = '' }) {
  const list = Array.isArray(fields) ? fields.filter(a => a && a.label) : [];
  const priced = Array.isArray(charges) ? charges.filter(c => c && c.label && Number(c.feePaise) > 0) : [];
  if (!list.length && !priced.length) return null;
  return <div className={('parcel-booking-answers ' + className).trim()}>
    <strong>{title}</strong>
    {list.length > 0 && <dl>{list.map((a, i) => <div key={a.key || i}><dt>{a.label}</dt><dd><AnswerValue a={a}/></dd></div>)}</dl>}
    {priced.length > 0 && <p><small>Included in the fare: {priced.map(c => `${c.label} ${rupees(c.feePaise)}`).join(', ')}</small></p>}
  </div>;
}
