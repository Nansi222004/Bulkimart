/**
 * The customer's answers to the vehicle's booking questions (helpers, floors, loading, ...), frozen with the booking
 * as details.bookingFields: [{ key, label, value, display? }]. Older bookings have none and show nothing.
 * `charges` (optional) are the priced lines [{ label, feePaise }]: the customer and admin see what each added.
 * Never pass driver shares here: the customer page must not show them.
 */
export const bookingAnswerText = a => (a?.display != null && a.display !== '' ? String(a.display) : a?.value === true ? 'Yes' : a?.value === false ? 'No' : String(a?.value ?? ''));

const rupees = paise => '₹' + (Number(paise || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });

export default function ParcelBookingAnswers({ fields, charges, title = 'Booking requests', className = '' }) {
  const list = Array.isArray(fields) ? fields.filter(a => a && a.label) : [];
  const priced = Array.isArray(charges) ? charges.filter(c => c && c.label && Number(c.feePaise) > 0) : [];
  if (!list.length && !priced.length) return null;
  return <div className={('parcel-booking-answers ' + className).trim()}>
    <strong>{title}</strong>
    {list.length > 0 && <dl>{list.map((a, i) => <div key={a.key || i}><dt>{a.label}</dt><dd>{bookingAnswerText(a)}</dd></div>)}</dl>}
    {priced.length > 0 && <p><small>Included in the fare: {priced.map(c => `${c.label} ${rupees(c.feePaise)}`).join(', ')}</small></p>}
  </div>;
}
