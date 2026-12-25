import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, View } from 'react-native';
import { Text } from './AppText';
import AppButton from './AppButton';
import { InlineNotice } from './StateViews';
import { createCodQr, getCodQr } from '../services/delivery.api';
import { colors, radius, spacing, type } from '../theme';

const POLL_MS = 3000;
const rupees = (paise) => `₹${Math.round((Number(paise) || 0) / 100)}`;

/**
 * COD at the door: the rider picks "Cash" or "UPI QR". UPI shows a one-time Razorpay QR for exactly the amount due;
 * the screen asks the server every few seconds until Razorpay confirms the payment (the app never decides that).
 * `onPaidChange(true)` once paid: the order then completes with the customer's code only, no cash.
 *
 * Also used for cash parcels (screens/parcels): pass that booking's `createQr` / `getQr` calls and `payer`
 * ('sender' or 'recipient'); the default is a COD order (`orderId`) paid by its customer.
 */
export default function CodUpiQr({ orderId, mode, onModeChange, onPaidChange, createQr = createCodQr, getQr = getCodQr, payer = 'customer', doneHint }) {
  const [view, setView] = useState(null); // server view: { status, amountPaise, imageUrl?, closeBy? }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  // Another order on the same screen starts clean, and a late answer about the previous one is ignored.
  const showing = useRef(orderId);
  showing.current = orderId;
  useEffect(() => { setView(null); setError(''); setBusy(false); }, [orderId]);

  const apply = useCallback((next, forOrder) => {
    if (!alive.current || !next || forOrder !== showing.current) return;
    setView(next);
    onPaidChange(next.status === 'paid');
    if (next.status === 'paid') onModeChange('upi');
  }, [onModeChange, onPaidChange]);

  // On open (or after an app restart): is this order already paid by UPI, or is a QR still open?
  useEffect(() => {
    getQr(orderId).then((res) => { const next = res?.data; if (next && next.status !== 'none') apply(next, orderId); }).catch(() => {});
  }, [orderId, apply, getQr]);

  const showQr = useCallback(async () => {
    setBusy(true); setError('');
    try { apply((await createQr(orderId))?.data, orderId); }
    catch (e) {
      if (!alive.current || orderId !== showing.current) return;
      setError(e?.message || 'Online payment is not available right now. Collect cash instead.');
      onModeChange('cash');
    } finally { if (alive.current && orderId === showing.current) setBusy(false); }
  }, [orderId, apply, onModeChange, createQr]);

  // Poll only while an active QR is on screen.
  useEffect(() => {
    if (mode !== 'upi' || view?.status !== 'active') return undefined;
    const timer = setInterval(() => { getQr(orderId).then((res) => apply(res?.data, orderId)).catch(() => {}); }, POLL_MS);
    return () => clearInterval(timer);
  }, [mode, view?.status, orderId, apply, getQr]);

  const chooseUpi = () => { onModeChange('upi'); if (view?.status !== 'active' && view?.status !== 'paid') showQr(); };
  const paid = view?.status === 'paid';

  return (
    <View style={styles.wrap}>
      {!paid ? (
        <View style={styles.tabs} accessibilityRole="radiogroup">
          <Tab label="💵 Cash" on={mode === 'cash'} onPress={() => onModeChange('cash')} />
          <Tab label="📱 UPI QR" on={mode === 'upi'} onPress={chooseUpi} disabled={busy} />
        </View>
      ) : null}
      {error ? <InlineNotice tone="warning">{error}</InlineNotice> : null}

      {mode === 'upi' && !paid ? (
        <View style={styles.qrBox}>
          {busy ? <ActivityIndicator color={colors.primary} /> : null}
          {view?.status === 'active' && view.imageUrl ? (
            <>
              <Text style={type.label}>Ask the {payer} to scan with any UPI app</Text>
              <Image source={{ uri: view.imageUrl }} style={styles.qr} resizeMode="contain" accessibilityLabel={`UPI QR code for ${rupees(view.amountPaise)}`} />
              <Text style={styles.amount}>{rupees(view.amountPaise)}</Text>
              <View style={styles.waiting}><ActivityIndicator size="small" color={colors.primary} /><Text style={type.small}>  Waiting for payment… this updates by itself.</Text></View>
              <Text style={type.small}>Do not take cash while the QR is shown. If the {payer} wants to pay cash, tap Cash.</Text>
            </>
          ) : null}
          {['expired', 'closed'].includes(view?.status) && !busy ? (
            <>
              <InlineNotice tone="warning">This QR is no longer valid.</InlineNotice>
              <AppButton title="Show a new QR" variant="outline" onPress={showQr} />
            </>
          ) : null}
        </View>
      ) : null}

      {paid ? (
        <View style={styles.paid}>
          <Text style={styles.paidTitle}>✅ Payment received {rupees(view.amountPaise)}</Text>
          <Text style={type.small}>{doneHint || "The customer paid by UPI. Do not collect any cash. Enter the customer's code to complete."}</Text>
        </View>
      ) : null}
    </View>
  );
}

function Tab({ label, on, onPress, disabled }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="radio" accessibilityState={{ checked: on, disabled }}
      style={[styles.tab, on && styles.tabOn]}>
      <Text style={[type.label, on && styles.tabTextOn]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: spacing.sm },
  tabs: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.sm },
  tab: { flex: 1, paddingVertical: spacing.sm, borderRadius: radius.md, borderWidth: 1.5, borderColor: colors.border, alignItems: 'center', backgroundColor: colors.white },
  tabOn: { borderColor: colors.primary, backgroundColor: '#eaf9fe' },
  tabTextOn: { color: colors.primary },
  qrBox: { alignItems: 'center', paddingVertical: spacing.sm, gap: spacing.xs },
  qr: { width: 240, height: 240, backgroundColor: colors.white },
  amount: { fontSize: 26, fontWeight: '800', color: colors.text },
  waiting: { flexDirection: 'row', alignItems: 'center' },
  paid: { backgroundColor: '#dcfce7', borderRadius: radius.md, padding: spacing.md, gap: spacing.xs },
  paidTitle: { fontSize: 18, fontWeight: '800', color: '#166534' },
});
