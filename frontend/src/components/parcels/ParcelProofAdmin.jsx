import React, { useState } from 'react';
import { parcelRequest as request } from './parcelApi';

// Admin booking details → Pickup and delivery checks (backend/services/parcelProof.service.js):
// what this booking needs, how each step was confirmed, the delivery photo, "require" buttons for this booking,
// and strict checks for the assigned rider (both OTPs + a photo on every parcel they take).
const yesNo = v => (v ? 'Yes' : 'No');
const METHOD = { code: 'with OTP', no_code: 'without OTP (not required)' };

export default function ParcelProofCard({ booking: b, busy, onAction, drivers = [], onChanged }) {
  const plan = b.proofChecks || {};
  const rider = drivers.find(d => String(d._id) === String(b.partnerId));
  const closed = ['delivered', 'cancelled'].includes(b.status);
  const pickedUp = Boolean(b.proof?.pickupVerifiedAt);
  const [reason, setReason] = useState(''), [saving, setSaving] = useState(false), [msg, setMsg] = useState(''), [err, setErr] = useState('');
  const because = [plan.because?.highValue && 'high-value fare', plan.because?.strictRider && 'rider on strict checks', plan.because?.randomPhoto && 'picked at random for a photo', plan.admin && 'required by an admin'].filter(Boolean);
  const strict = async on => {
    if (on && !reason.trim()) { setErr('Write why this rider needs strict checks.'); return; }
    setSaving(true); setErr(''); setMsg('');
    try {
      const r = await request('admin', `/riders/${rider._id}/strict-checks`, { method: 'POST', body: JSON.stringify({ on, reason: reason.trim() }) });
      setMsg(on ? `Strict checks are on for ${rider.name}.${r.data?.currentBooking ? ' Their current parcel now needs both OTPs and a photo.' : ''}` : `Strict checks are off for ${rider.name}.`);
      setReason(''); onChanged?.();
    } catch (e) { setErr(e.message); } finally { setSaving(false); }
  };
  const require = what => onAction('require_proof', { ...what, reason: 'Admin required an extra check' });
  return <section className="parcel-admin-card"><h2>Pickup and delivery checks</h2>
    {plan.legacy ? <p className="parcel-admin-help">Accepted before these settings existed: both OTPs, no photo.</p>
      : !b.partnerId ? <p className="parcel-admin-help">Decided when a rider accepts this booking.</p> : null}
    <dl className="parcel-admin-payment-summary">
      <dt>Pickup OTP</dt><dd>{yesNo(plan.pickupOtp)}{b.proof?.pickupVerifiedAt ? ` · picked up ${METHOD[b.proof.pickupMethod] || ''}` : ''}</dd>
      <dt>Delivery OTP</dt><dd>{yesNo(plan.deliveryOtp)}{b.proof?.deliveryVerifiedAt ? ` · delivered ${METHOD[b.proof.deliveryMethod] || ''}` : ''}</dd>
      <dt>Delivery photo</dt><dd>{yesNo(plan.photo)}</dd>
    </dl>
    {because.length > 0 && <p className="parcel-admin-help">Because: {because.join(', ')}.</p>}
    {b.proof?.deliveryPhotoUrl && <p><a href={b.proof.deliveryPhotoUrl} target="_blank" rel="noreferrer">View delivery photo ↗</a></p>}
    {!closed && b.partnerId && <div className="parcel-admin-inline-actions">
      {!plan.pickupOtp && !pickedUp && <button type="button" className="parcel-admin-secondary" disabled={busy} onClick={() => require({ pickupOtp: true })}>Require pickup OTP</button>}
      {!plan.deliveryOtp && <button type="button" className="parcel-admin-secondary" disabled={busy} onClick={() => require({ deliveryOtp: true })}>Require delivery OTP</button>}
      {!plan.photo && <button type="button" className="parcel-admin-secondary" disabled={busy} onClick={() => require({ photo: true })}>Require delivery photo</button>}
    </div>}
    {rider && <div className="parcel-admin-strict">
      <h3>Strict checks for {rider.name}</h3>
      {rider.strictChecks?.on
        ? <p className="parcel-admin-alert error">On{rider.strictChecks.byName ? ` (by ${rider.strictChecks.byName})` : ''}: {rider.strictChecks.reason}. Every parcel they accept needs both OTPs and a delivery photo.</p>
        : <p className="parcel-admin-help">Off. Turn it on if this rider looks suspicious: every parcel they accept will need both OTPs and a delivery photo, including the one they carry now.</p>}
      {!rider.strictChecks?.on && <label>Reason (kept in the history)<input maxLength={300} value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Customer says parcel not received" /></label>}
      <button type="button" className="parcel-admin-secondary" disabled={saving || busy} onClick={() => strict(!rider.strictChecks?.on)}>{rider.strictChecks?.on ? 'Turn off strict checks' : 'Turn on strict checks'}</button>
      {err && <p role="alert" className="parcel-admin-alert error">{err}</p>}{msg && <p role="status" className="parcel-admin-alert success">{msg}</p>}
    </div>}
  </section>;
}
