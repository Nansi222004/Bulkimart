// Waiting, cancellation and parking charges for the sender (port of web components/parcels/ParcelCustomerCharges.jsx).
import React, { useEffect, useState } from 'react';
import { Linking, Pressable, View } from 'react-native';
import { Text } from '../ui';
import { boundedFetch } from '../../api/client';
import { openRazorpayCheckout } from '../../lib/razorpay';
import { PBtn, PCard } from './ParcelUI';
import { parcelHeaders, parcelMoney as money, parcelRequest } from './parcelLogic';

const STATUS_TEXT = { pending: 'Waiting for your approval', disputed: 'Our team is checking this', declined: 'Removed', approved: '' };
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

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

/** Waiting estimate at `now` from the server's rules (the server's figure is the one that counts). */
export function parcelWaitingNow(w, now = Date.now()) {
  if (!w) return null;
  const freeUntil = new Date(w.freeUntil).getTime();
  if (w.stopped || !Number.isFinite(freeUntil)) return { freeLeftMs: 0, amountPaise: w.amountPaise || 0, billing: (w.amountPaise || 0) > 0 };
  const freeLeftMs = freeUntil - now;
  if (freeLeftMs > 0) return { freeLeftMs, amountPaise: 0, billing: false };
  const minutes = Math.ceil(-freeLeftMs / 60000);
  return { freeLeftMs: 0, amountPaise: Math.max(Math.min(w.capPaise || Infinity, minutes * (w.ratePaise || 0)), w.amountPaise || 0), billing: true };
}

/**
 * Pays charges owed from earlier parcels: adds the amount to the Bulkimart wallet with Razorpay, then pays
 * the dues from the wallet. Returns true when nothing is owed any more.
 */
export async function payParcelDuesWithTopUp(duePaise, ask) {
  const rupees = Math.max(1, Math.ceil(duePaise / 100));
  if (!await ask({ title: `Pay ${money(duePaise)} pending charges?`, message: `This is from an earlier parcel (waiting, parking or cancellation charges). Pay ₹${rupees} with Razorpay; it goes to your Bulkimart wallet and clears the amount.`, confirmLabel: 'Pay now' })) return false;
  const headers = parcelHeaders();
  const res = await boundedFetch('/api/wallet/topup/initiate', { method: 'POST', headers, body: JSON.stringify({ amount: rupees }) });
  const topup = await res.json().catch(() => ({}));
  if (!res.ok || !topup.success) throw new Error(topup.message || 'Could not start the payment. Please try again.');
  const result = await openRazorpayCheckout(topup.data, headers);
  if (!(result.ok && result.verified)) throw new Error(result.message || 'The payment was not completed.');
  const paid = await parcelRequest('/dues/pay', { method: 'POST', body: '{}' });
  if (paid.data?.duePaise > 0) throw new Error(`${money(paid.data.duePaise)} is still pending. Please try again.`);
  return true;
}

/** The sender's view: waiting timer, parking waiting for approval, and charges added. Nothing when charges are off. */
export function ParcelCustomerCharges({ charges, busy, onDecide }) {
  const w = charges?.waiting;
  const running = Boolean(w && !w.stopped);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!running) return undefined; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [running]);
  if (!charges) return null;
  const live = parcelWaitingNow(w, now);
  const items = (charges.items || []).filter(i => i.status !== 'void');
  if (!w && !items.length && !(charges.duePaise > 0)) return null;
  const where = w?.stop === 'dropoff' ? 'drop point' : 'pickup point';
  return <PCard>
    {w && <View style={{ backgroundColor: '#fff8e6', borderColor: '#f3d58a', borderWidth: 1, borderRadius: 10, padding: 12, gap: 4, marginBottom: items.length ? 10 : 0 }} accessibilityLiveRegion="polite">
      <Text style={{ fontWeight: '800' }}>{w.stopped ? 'Waiting timer stopped' : `Your delivery partner is waiting at the ${where}`}</Text>
      {!w.stopped && live.freeLeftMs > 0 && <Text>Free waiting time left: <Text style={{ fontWeight: '800' }}>{clock(live.freeLeftMs)}</Text>. After that, {money(w.ratePaise)} per minute is added (up to {money(w.capPaise)}).</Text>}
      {live.billing && <Text>Waiting charge so far: <Text style={{ fontWeight: '800' }}>{money(live.amountPaise)}</Text>{!w.stopped ? ` · ${money(w.ratePaise)} per minute, up to ${money(w.capPaise)}` : ''}</Text>}
      {!w.stopped && <Text style={{ fontSize: 12.5, color: '#6b5a2a' }}>{w.stop === 'dropoff' ? 'Share the delivery code with the partner to finish quickly.' : 'Hand over the parcel and share the pickup code to stop the timer.'}</Text>}
    </View>}
    {items.map(i => <View key={i.id} style={{ paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#eef1f5', gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontWeight: '700' }}>{i.name}{i.minutes ? <Text style={{ fontWeight: '400', color: '#52647b' }}> · {i.minutes} min</Text> : null}</Text>
          {STATUS_TEXT[i.status] ? <Text style={{ fontSize: 12, color: i.status === 'disputed' ? '#b42318' : '#8a5a00' }}>{STATUS_TEXT[i.status]}</Text> : null}
          {i.due ? <Text style={{ fontSize: 12, color: '#b42318' }}>Pending payment</Text> : null}
        </View>
        <Text style={{ fontWeight: '800', ...(i.status === 'declined' ? { textDecorationLine: 'line-through', color: '#888' } : {}) }}>{money(i.amountPaise)}</Text>
      </View>
      {i.photoUrl ? <Pressable onPress={() => Linking.openURL(i.photoUrl).catch(() => {})} accessibilityRole="link" hitSlop={6}><Text style={{ color: '#1d4ed8', fontWeight: '700' }}>View receipt</Text></Pressable> : null}
      {i.status === 'pending' && onDecide ? <View style={{ flexDirection: 'row', gap: 8 }}>
        <PBtn title="Approve" disabled={busy} onPress={() => onDecide(i, 'approve')} style={{ flex: 1 }} />
        <PBtn variant="outline" title="Decline" disabled={busy} onPress={() => onDecide(i, 'decline')} style={{ flex: 1 }} />
      </View> : null}
    </View>)}
    {charges.duePaise > 0 && <Text style={{ color: '#9c243a', marginTop: 8 }}>{money(charges.duePaise)} from this parcel is still to be paid. Add money to your Bulkimart wallet; it is taken automatically before your next booking.</Text>}
  </PCard>;
}
