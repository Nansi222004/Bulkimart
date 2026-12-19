import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import Card from '../../components/Card';
import AppButton from '../../components/AppButton';
import AppInput from '../../components/AppInput';
import DocumentPhotoField from '../../components/DocumentPhotoField';
import { formatRupees } from '../../utils/money';
import { colors, radius, spacing, type } from '../../theme';

/**
 * Waiting, cancellation and parking for the rider on a parcel (backend parcelCharges.service.js).
 * Amounts are worked out by the server; the clocks here only count down between refreshes.
 */
const formatPaise = (paise) => formatRupees(Number(paise || 0) / 100);
const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// Same keys as backend PARCEL_RIDER_CANCEL_REASONS. photo: no strike with a photo; review: the team decides.
export const RIDER_CANCEL_REASONS = [
  { key: 'vehicle_breakdown', label: 'My vehicle broke down', rule: 'photo' },
  { key: 'accident_emergency', label: 'Accident or emergency', rule: 'review' },
  { key: 'prohibited_parcel', label: 'The parcel has an item that is not allowed', rule: 'photo' },
  { key: 'oversized_parcel', label: 'The parcel is too big or heavy for my vehicle', rule: 'photo' },
  { key: 'wrong_address', label: 'The pickup address is wrong or cannot be found', rule: 'review' },
  { key: 'customer_asked', label: 'The sender asked me to cancel', rule: 'none' },
  { key: 'personal', label: 'Personal reason or other', rule: 'yes' },
];
const RULE_TEXT = {
  photo: 'Add a photo as proof and this will not count against you. Without a photo it counts as a cancellation.',
  review: 'Our team checks this. Add a photo if you can.',
  none: 'This does not count against you. Bookings are checked for deals outside the app; taking a ride off the app can get your account blocked for good.',
  yes: 'This counts as a cancellation and lowers your rating. Many cancellations lead to suspension.',
};

function useTick(active) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!active) return undefined; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [active]);
  return now;
}

/** Waiting timer at the address, and "Customer not available" once the free time is over (pickup only). */
export function RiderWaitingCard({ charges, busy, onNotAvailable }) {
  const w = charges?.waiting;
  const now = useTick(Boolean(w && !w.stopped));
  if (!w) return null;
  const freeLeft = new Date(w.freeUntil).getTime() - now;
  const minutes = freeLeft < 0 ? Math.ceil(-freeLeft / 60000) : 0;
  const amount = w.stopped ? w.amountPaise : Math.max(w.amountPaise || 0, Math.min(w.capPaise || Infinity, minutes * (w.ratePaise || 0)));
  const notAvailableAt = charges.notAvailableFrom ? new Date(charges.notAvailableFrom).getTime() : null;
  return (
    <View style={styles.wait}>
      <Text style={type.heading}>{w.stopped ? (amount > 0 ? 'Waiting timer stopped' : 'Waiting timer stopped · no waiting charge') : freeLeft > 0 ? `Free waiting: ${clock(freeLeft)} left` : 'Waiting charge running'}</Text>
      {!w.stopped && freeLeft > 0 ? <Text style={type.small}>After that the customer pays {formatPaise(w.ratePaise)} per minute (up to {formatPaise(w.capPaise)}). You get your share of it.</Text> : null}
      {amount > 0 ? <Text style={type.body}>Waiting charge: {formatPaise(amount)}</Text> : null}
      {!w.stopped ? <Text style={type.small}>The timer stops when you send the {w.stop === 'pickup' ? 'pickup' : 'delivery'} code.</Text> : null}
      {notAvailableAt && onNotAvailable ? (now >= notAvailableAt
        ? <AppButton title="Sender not available" variant="danger" disabled={busy} onPress={onNotAvailable} />
        : <Text style={type.small}>If the sender does not come, call them. You can mark them not available after {clock(notAvailableAt - now)}.</Text>) : null}
    </View>
  );
}

/** Extra charges on this booking, with the rider's share. */
export function RiderChargesList({ charges }) {
  const items = (charges?.items || []).filter((i) => i.status !== 'void');
  if (!items.length) return null;
  const label = { pending: ' · waiting for the customer', disputed: ' · the team is checking', declined: ' · declined' };
  return (
    <Card title="Extra charges">
      {items.map((i) => (
        <View key={i.id} style={styles.itemRow}>
          <Text style={[type.body, styles.flex]}>{i.name}{i.minutes ? ` (${i.minutes} min)` : ''}{label[i.status] || ''}</Text>
          <Text style={type.label}>{formatPaise(i.amountPaise)}{i.driverPaise != null && i.status !== 'declined' ? ` · you get ${formatPaise(i.driverPaise)}` : ''}</Text>
        </View>
      ))}
    </Card>
  );
}

/** Parking paid by the rider at the pickup or drop point: amount and a receipt photo. */
export function RiderParkingForm({ charges, busy, onSubmit }) {
  const rules = charges?.rules;
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [photo, setPhoto] = useState(null);
  if (!rules?.parkingEnabled) return null;
  if (!open) return <AppButton title="Add parking charge" variant="outline" small disabled={busy} onPress={() => setOpen(true)} />;
  const paise = Math.round(Number(amount) * 100);
  const valid = Number.isFinite(paise) && paise >= 100 && paise <= rules.parkingMaxPaise && photo;
  return (
    <View style={styles.box}>
      <Text style={type.heading}>Parking charge</Text>
      <Text style={type.small}>Up to {formatPaise(rules.parkingMaxPaise)}. Up to {formatPaise(rules.parkingAutoApprovePaise)} is added at once; more needs the customer's approval.</Text>
      <AppInput label="Amount you paid (₹)" value={amount} onChangeText={(t) => setAmount(t.replace(/[^\d.]/g, '').slice(0, 7))} keyboardType="decimal-pad" placeholder="e.g. 20" />
      <DocumentPhotoField label="Parking receipt" value={photo} onChange={setPhoto} required />
      <View style={styles.row}>
        <AppButton title="Close" variant="ghost" style={styles.flex} disabled={busy} onPress={() => setOpen(false)} />
        <AppButton title="Add charge" style={styles.flex2} loading={busy} disabled={!valid} onPress={async () => { if (await onSubmit({ amountPaise: paise, photo })) { setOpen(false); setAmount(''); setPhoto(null); } }} />
      </View>
    </View>
  );
}

/** Cancel before pickup with a reason; some reasons need a note or a photo. */
export function RiderCancelForm({ busy, cancellations, onSubmit }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState(null);
  if (!open) return <AppButton title="Cancel this ride" variant="danger" small disabled={busy} onPress={() => setOpen(true)} />;
  const chosen = RIDER_CANCEL_REASONS.find((r) => r.key === reason);
  const valid = chosen && (reason !== 'personal' || note.trim());
  return (
    <View style={styles.box}>
      <Text style={type.heading}>Why are you cancelling?</Text>
      {cancellations ? <Text style={type.small}>Cancellations in the last {cancellations.windowDays} days: {cancellations.counted}. At {cancellations.suspendDayAt} you are suspended for a day, at {cancellations.suspendWeekAt} for a week.</Text> : null}
      {RIDER_CANCEL_REASONS.map((r) => (
        <Pressable key={r.key} onPress={() => setReason(r.key)} accessibilityRole="radio" accessibilityState={{ selected: reason === r.key }} style={[styles.option, reason === r.key && styles.optionOn]}>
          <Text style={type.body}>{reason === r.key ? '● ' : '○ '}{r.label}</Text>
        </Pressable>
      ))}
      {chosen ? <Text style={type.small}>{RULE_TEXT[chosen.rule]}</Text> : null}
      {chosen ? <AppInput label={reason === 'personal' ? 'Tell us briefly why' : 'Note (optional)'} required={reason === 'personal'} value={note} onChangeText={(t) => setNote(t.slice(0, 300))} multiline /> : null}
      {chosen && ['photo', 'review'].includes(chosen.rule) ? <DocumentPhotoField label="Photo as proof" value={photo} onChange={setPhoto} /> : null}
      <View style={styles.row}>
        <AppButton title="Keep ride" variant="ghost" style={styles.flex} disabled={busy} onPress={() => setOpen(false)} />
        <AppButton title="Cancel ride" variant="danger" style={styles.flex2} loading={busy} disabled={!valid} onPress={() => onSubmit({ reason, note: note.trim(), photo })} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  flex2: { flex: 2 },
  row: { flexDirection: 'row', gap: spacing.sm },
  wait: { backgroundColor: colors.orangeLight, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs || 4 },
  box: { gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  itemRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 4 },
  option: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.sm, borderRadius: radius.sm },
  optionOn: { backgroundColor: colors.aquaLight },
});
