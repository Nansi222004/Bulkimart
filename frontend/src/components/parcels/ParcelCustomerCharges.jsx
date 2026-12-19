import React, { useEffect, useState } from 'react';
import { parcelRequest, parcelMoney as money, parcelHeaders } from './parcelApi';
import { apiUrl } from '../../utils/api';
import { boundedFetch } from '../../utils/portalRequests';
import { openRazorpayCheckout } from '../../utils/razorpayCheckout';

/** The booking rules for waiting, cancellation and parking, as short lines (empty when charges are off). */
export function parcelChargeTermLines(charges, vehicleId) {
  if (!charges) return [];
  const r = { ...charges, ...((charges.vehicles || []).find(v => v.id === vehicleId) || {}) };
  return [
    `Free waiting: ${r.freeWaitMinutes} min at pickup and at drop. After that ${money(r.waitPerMinutePaise)} per minute, up to ${money(r.waitCapPaise)} at each stop.`,
    `Cancel free until your delivery partner reaches the pickup point. After that a ${money(r.dryRunFeePaise)} cancellation fee applies, plus any waiting charge.`,
    ...(charges.parkingEnabled ? ['If the partner has to pay for parking, it is added to your fare with the receipt. Larger amounts need your approval.'] : []),
  ];
}

/**
 * Pays charges owed from earlier parcels: adds the amount to the Bulkimart wallet with Razorpay, then pays
 * the dues from the wallet. Returns true when nothing is owed any more.
 */
export async function payParcelDuesWithTopUp(duePaise, ask) {
  const rupees = Math.max(1, Math.ceil(duePaise / 100));
  if (!await ask({ title: `Pay ${money(duePaise)} pending charges?`, message: `This is from an earlier parcel (waiting, parking or cancellation charges). Pay ₹${rupees} with Razorpay; it goes to your Bulkimart wallet and clears the amount.`, confirmLabel: 'Pay now' })) return false;
  const headers = { ...parcelHeaders('customer'), 'Content-Type': 'application/json' };
  const r = await boundedFetch(apiUrl('/api/wallet/topup/initiate'), { method: 'POST', headers, body: JSON.stringify({ amount: rupees }) });
  const topup = await r.json().catch(() => ({}));
  if (!r.ok || !topup.success) throw new Error(topup.message || 'Could not start the payment. Please try again.');
  const result = await openRazorpayCheckout(topup.data, headers);
  if (!(result.ok && result.verified)) throw new Error(result.message || 'The payment was not completed.');
  const paid = await parcelRequest('customer', '/dues/pay', { method: 'POST', body: '{}' });
  if (paid.data?.duePaise > 0) throw new Error(`${money(paid.data.duePaise)} is still pending. Please try again.`);
  return true;
}

const STATUS_TEXT = { pending: 'Waiting for your approval', disputed: 'Our team is checking this', declined: 'Removed', approved: '' };

/** Ticks once a second while a waiting timer runs, so the clock and amount move without a refresh. */
function useNow(active) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!active) return undefined; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [active]);
  return now;
}
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** Waiting estimate at `now` from the server's rules (the server's figure is the one that counts). */
export function parcelWaitingNow(w, now = Date.now()) {
  if (!w) return null;
  const freeUntil = new Date(w.freeUntil).getTime();
  if (w.stopped || !Number.isFinite(freeUntil)) return { freeLeftMs: 0, amountPaise: w.amountPaise || 0, billing: (w.amountPaise || 0) > 0 };
  const freeLeftMs = freeUntil - now;
  if (freeLeftMs > 0) return { freeLeftMs, amountPaise: 0, billing: false };
  const minutes = Math.ceil(-freeLeftMs / 60000);
  const amountPaise = Math.min(w.capPaise || Infinity, minutes * (w.ratePaise || 0));
  return { freeLeftMs: 0, amountPaise: Math.max(amountPaise, w.amountPaise || 0), billing: true, minutes };
}

/**
 * The sender's view of extra charges on a booking: the waiting timer while the rider waits, parking
 * waiting for approval, and the list of charges added. Nothing shows when charges are off.
 */
export default function ParcelCustomerCharges({ charges, busy, onDecide }) {
  const w = charges?.waiting;
  const now = useNow(Boolean(w && !w.stopped));
  if (!charges) return null;
  const live = parcelWaitingNow(w, now);
  const items = (charges.items || []).filter(i => i.status !== 'void');
  if (!w && !items.length && !(charges.duePaise > 0)) return null;
  const where = w?.stop === 'dropoff' ? 'drop point' : 'pickup point';
  return <section className="parcel-card parcel-charges-card" aria-label="Waiting and extra charges">
    {w && <div className="parcel-waiting" role="status">
      <strong>{w.stopped ? 'Waiting timer stopped' : `Your delivery partner is waiting at the ${where}`}</strong>
      {!w.stopped && live.freeLeftMs > 0 && <p>Free waiting time left: <b>{clock(live.freeLeftMs)}</b>. After that, {money(w.ratePaise)} per minute is added (up to {money(w.capPaise)}).</p>}
      {live.billing && <p>Waiting charge so far: <b>{money(live.amountPaise)}</b>{!w.stopped && ` · ${money(w.ratePaise)} per minute, up to ${money(w.capPaise)}`}</p>}
      {!w.stopped && <small>{w.stop === 'dropoff' ? 'Share the delivery code with the partner to finish quickly.' : 'Hand over the parcel and share the pickup code to stop the timer.'}</small>}
    </div>}
    {items.length > 0 && <ul className="parcel-charge-list">
      {items.map(i => <li key={i.id}>
        <span><strong>{i.name}</strong>{i.minutes ? <small> · {i.minutes} min</small> : null}{STATUS_TEXT[i.status] ? <small className={'parcel-charge-status ' + i.status}>{STATUS_TEXT[i.status]}</small> : null}{i.due ? <small className="parcel-charge-status due">Pending payment</small> : null}</span>
        <b className={i.status === 'declined' ? 'parcel-charge-struck' : ''}>{money(i.amountPaise)}</b>
        {i.photoUrl && <a href={i.photoUrl} target="_blank" rel="noreferrer">View receipt</a>}
        {i.status === 'pending' && onDecide && <div className="parcel-inline-actions">
          <button type="button" className="parcel-primary" disabled={busy} onClick={() => onDecide(i, 'approve')}>Approve</button>
          <button type="button" className="parcel-outline-button" disabled={busy} onClick={() => onDecide(i, 'decline')}>Decline</button>
        </div>}
      </li>)}
    </ul>}
    {charges.duePaise > 0 && <p className="parcel-error">{money(charges.duePaise)} from this parcel is still to be paid. Add money to your Bulkimart wallet; it is taken automatically before your next booking.</p>}
  </section>;
}
