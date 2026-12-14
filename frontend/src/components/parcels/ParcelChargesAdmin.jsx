import React, { useEffect, useState } from 'react';
import { parcelRequest as request, parcelMoney as money } from './parcelApi';
import { adminDate } from './parcelAdminText';

/**
 * Admin views for waiting, cancellation and parking charges, possible off-app deals and riders' cancellations
 * (backend services/parcelCharges.service.js).
 */
const CHARGE_STATUS = { approved: 'Approved', pending: 'Waiting for the customer', disputed: 'Declined by the customer — decide below', declined: 'Declined', void: 'Cancelled (rider cancelled the ride)' };
const SIGNALS = {
  customer_asked_to_cancel: 'The rider said the sender asked them to cancel',
  long_wait_before_cancel: 'The rider waited a long time at the pickup before cancelling',
  repeat_pair: 'This sender and rider have cancelled together before',
  rider_went_to_drop: 'The rider went to the drop point after cancelling',
};
const STRIKE_STATUS = { counted: 'Counts', excused: 'Excused (proof given)', pending_review: 'Waiting for your decision', waived: 'Waived' };
const RIDER_REASONS = { vehicle_breakdown: 'Vehicle broke down', accident_emergency: 'Accident or emergency', prohibited_parcel: 'Banned item in the parcel', oversized_parcel: 'Parcel too big or heavy', wrong_address: 'Wrong pickup address', customer_asked: 'Sender asked to cancel', personal: 'Personal reason or other' };
const stopName = s => (s === 'pickup' ? 'pickup' : 'drop');
const arrivalText = a => !a ? 'Not reached yet' : a.verified ? `Reached ${adminDate(a.at)}, confirmed by GPS${a.distanceMetres != null ? ` (${a.distanceMetres} m away)` : ''}` : `Reached ${adminDate(a.at)}, not confirmed${a.distanceMetres != null ? ` (${a.distanceMetres} m away)` : ''}${a.forced ? ' — rider said "I am here"' : ''}. No waiting or cancellation charges.`;

/** Arrival, waiting and charges on one booking; a disputed or pending parking charge can be decided here. */
export function ParcelChargesCard({ booking, busy, onAction }) {
  const c = booking.charges, arrival = booking.arrival;
  if (!c && !arrival) return null;
  const decide = (item, decision) => {
    const reason = decision === 'approve' ? 'Receipt checked, parking charge approved' : 'Parking charge removed after checking the receipt';
    onAction('charge_decision', { chargeId: item.id, decision, reason });
  };
  return <section className="parcel-admin-card"><h2>Waiting, cancellation and parking</h2>
    <dl className="parcel-admin-payment-summary">
      <dt>Pickup</dt><dd>{arrivalText(arrival?.pickup)}</dd>
      <dt>Drop</dt><dd>{arrivalText(arrival?.dropoff)}</dd>
      {c?.waiting && <><dt>Waiting now</dt><dd>{c.waiting.waitedMinutes} min at the {stopName(c.waiting.stop)} ({c.waiting.freeMinutes} free){c.waiting.amountPaise ? ` · ${money(c.waiting.amountPaise)} so far` : ''}{c.waiting.stopped ? ' · stopped' : ''}</dd></>}
      {booking.cancellation?.chargePaise > 0 && <><dt>Cancellation charge</dt><dd>{money(booking.cancellation.chargePaise)}{booking.finance?.chargesKeptPaise ? ` · ${money(booking.finance.chargesKeptPaise)} kept from the refund` : ''}</dd></>}
      {c?.duePaise > 0 && <><dt>Still owed by the customer</dt><dd>{money(c.duePaise)} (they must pay it before booking again)</dd></>}
    </dl>
    {c?.items?.length > 0 ? <ul className="parcel-admin-request-list">{c.items.map(item => <li key={item.id}>
      <div><strong>{item.name}{item.stop ? ` · ${stopName(item.stop)}` : ''}{item.minutes ? ` · ${item.minutes} min` : ''}</strong><span>{money(item.amountPaise)} · rider {money(item.driverPaise)}</span></div>
      <small>{CHARGE_STATUS[item.status] || item.status}{item.billing === 'fare' ? ' · collected with the cash fare' : item.settledAt ? ` · paid from ${item.settledFrom === 'refund' ? 'the refund' : 'the wallet'} ${adminDate(item.settledAt)}` : item.due ? ' · owed by the customer' : item.status === 'approved' ? ' · paid when the booking ends' : ''}</small>
      {item.photoUrl && <a href={item.photoUrl} target="_blank" rel="noreferrer">View receipt / photo ↗</a>}
      {['disputed', 'pending'].includes(item.status) && <div className="parcel-admin-inline-actions"><button type="button" className="parcel-admin-primary" disabled={busy} onClick={() => decide(item, 'approve')}>Approve charge</button><button type="button" className="parcel-admin-secondary" disabled={busy} onClick={() => decide(item, 'decline')}>Remove charge</button></div>}
    </li>)}</ul> : <p className="parcel-admin-empty">No extra charges on this booking.</p>}
  </section>;
}

/** A cancelled booking flagged as a possible off-app deal: the signs, the rider's movements, and the decision. */
export function ParcelFraudCard({ booking, busy, onAction, drivers = [] }) {
  const f = booking.fraud, watches = booking.fraudWatches || [];
  const [decision, setDecision] = useState('');
  if (!f && !watches.length) return null;
  const riderName = id => drivers.find(p => String(p._id) === String(id))?.name || 'Delivery partner';
  return <section className="parcel-admin-card"><h2>{f?.status === 'open' ? 'Possible off-app deal — your decision needed' : 'Checks after cancellation'}</h2>
    {f && <p className={f.status === 'open' ? 'parcel-admin-alert error' : 'parcel-admin-help'}>{f.status === 'open' ? `Flagged ${adminDate(f.flaggedAt)}. The rider and the sender are on hold until you decide.` : `Reviewed ${adminDate(f.decidedAt)}: ${f.decision}${f.note ? ' — ' + f.note : ''}`}</p>}
    {f?.signals?.length > 0 && <ul>{f.signals.map(s => <li key={s}>{SIGNALS[s] || s}</li>)}</ul>}
    {watches.length > 0 && <ul className="parcel-admin-request-list">{watches.map((w, i) => {
      const last = w.trail?.at(-1);
      return <li key={i}><div><strong>{riderName(w.partnerId)}</strong><span>{({ watching: 'Being watched', clear: 'Nothing found', flagged: 'Flagged', closed: 'Closed' })[w.status] || w.status}</span></div>
        <small>Cancelled by {w.by === 'driver' ? 'the rider' : 'the customer'} {adminDate(w.cancelledAt)}{w.reason ? ` (${RIDER_REASONS[w.reason] || w.reason.replace(/_/g, ' ')})` : ''} · watched until {adminDate(w.until)} · {w.trail?.length || 0} positions recorded</small>
        {last && <a target="_blank" rel="noreferrer" href={`https://www.google.com/maps/dir/?api=1&origin=${last.lat},${last.lng}&destination=${booking.details?.dropoff?.lat},${booking.details?.dropoff?.lng}`}>Last position vs drop point ↗</a>}</li>;
    })}</ul>}
    {f?.status === 'open' && <form onSubmit={e => { e.preventDefault(); const d = new FormData(e.currentTarget); onAction('fraud_decision', { decision, reason: d.get('reason'), ...(decision === 'suspend_rider' ? { days: Number(d.get('days')) } : {}) }); }}>
      <label>Decision<select required value={decision} disabled={busy} onChange={e => setDecision(e.target.value)}><option value="">Choose a decision</option>
        <option value="clear">Nothing wrong — lift both holds</option>
        <option value="warn">Warn — lift both holds</option>
        <option value="suspend_rider">Suspend the rider for some days</option>
        <option value="ban_rider">Suspend the rider permanently</option>
        <option value="ban_customer">Stop the sender booking parcels</option>
        <option value="ban_both">Suspend the rider permanently and stop the sender booking parcels</option></select></label>
      {decision === 'suspend_rider' && <label>Days<input name="days" type="number" min="1" max="365" defaultValue="7" required disabled={busy} /></label>}
      <label>Note for your team<textarea name="reason" required maxLength={500} disabled={busy} placeholder="What you checked (calls, map trail) and why" /></label>
      <button className="parcel-admin-primary" disabled={busy || !decision}>{busy ? 'Saving…' : 'Save decision'}</button>
    </form>}
  </section>;
}

/** Riders with recent parcel cancellations: confirm or waive each one, and lift suspensions. */
export function ParcelRiderCancellations() {
  const [rows, setRows] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  useEffect(() => { let alive = true; request('admin', '/rider-cancellations').then(r => { if (alive) setRows(r.data || []); }).catch(e => { if (alive) setError(e.message); }); return () => { alive = false; }; }, []);
  const act = (rider, body, done) => { if (busy) return; setBusy(true); setError(''); setNotice('');
    request('admin', `/riders/${rider._id}/cancellations`, { method: 'POST', body: JSON.stringify(body) }).then(r => { setRows(r.data || []); setNotice(done); }).catch(e => setError(e.message)).finally(() => setBusy(false)); };
  if (error && !rows) return <section className="parcel-admin-card" role="alert">Could not load rider cancellations: {error}</section>;
  if (!rows) return <section className="parcel-admin-card" role="status">Loading rider cancellations…</section>;
  return <>
    <section className="parcel-admin-card"><h2>Riders who cancelled parcels</h2><p>Riders with cancellations in the last 30 days, ones waiting for your decision, and current suspensions. A counted cancellation lowers the rider's rating like a 1-star rating; waiving it gives that back.</p>
      {error && <p role="alert" className="parcel-admin-alert error">{error}</p>}{notice && <p role="status" className="parcel-admin-alert success">{notice}</p>}</section>
    {!rows.length ? <section className="parcel-admin-card parcel-admin-empty"><h2>No rider cancellations</h2><p>Nothing to review.</p></section> : rows.map(r => <section key={r._id} className="parcel-admin-card">
      <div className="parcel-admin-section-heading"><div><h2>{r.name}</h2><p>{[r.phone, r.vehicleType, r.rating != null ? `rating ${r.rating}★` : '', r.status !== 'approved' ? `account ${r.status}` : ''].filter(Boolean).join(' · ')}</p></div></div>
      {r.suspension && <p className="parcel-admin-alert error">{r.suspension.kind === 'fraud_review' ? 'On hold while a cancelled parcel is reviewed (decide it under Possible off-app deals).' : `Suspended until ${adminDate(r.suspension.until)}: ${r.suspension.reason || ''}`} {r.suspension.kind !== 'fraud_review' && <button type="button" className="parcel-admin-secondary" disabled={busy} onClick={() => act(r, { action: 'lift_suspension', reason: 'Lifted by admin' }, 'Suspension lifted.')}>Lift suspension</button>}</p>}
      {r.cancelReview && <p className="parcel-admin-help">Reached {r.cancelReview.count} counted cancellations — check this rider. To suspend them permanently, change their status in Delivery partners.</p>}
      <ul className="parcel-admin-request-list">{r.strikes.map(s => <li key={s._id}>
        <div><strong>{RIDER_REASONS[s.reason] || s.reason}{s.reference ? ` · #${String(s.reference).slice(-6).toUpperCase()}` : ''}</strong><span>{STRIKE_STATUS[s.status] || s.status}</span></div>
        <small>{adminDate(s.at)}{s.note ? ` · "${s.note}"` : ''}{s.decisionNote ? ` · decision: ${s.decisionNote}` : ''}</small>
        {s.photoUrl && <a href={s.photoUrl} target="_blank" rel="noreferrer">View photo ↗</a>}
        <div className="parcel-admin-inline-actions">
          {s.status !== 'counted' && <button type="button" className="parcel-admin-secondary" disabled={busy} onClick={() => act(r, { action: 'confirm', strikeId: s._id, reason: 'Reason not accepted' }, 'Cancellation counted.')}>Count it</button>}
          {s.status !== 'waived' && s.status !== 'excused' && <button type="button" className="parcel-admin-secondary" disabled={busy} onClick={() => act(r, { action: 'waive', strikeId: s._id, reason: 'Reason accepted' }, 'Cancellation waived.')}>Waive</button>}
        </div></li>)}</ul>
    </section>)}
  </>;
}
