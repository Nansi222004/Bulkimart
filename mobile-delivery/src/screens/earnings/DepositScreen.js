import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import AppButton from '../../components/AppButton';
import AppInput from '../../components/AppInput';
import DocumentPhotoField from '../../components/DocumentPhotoField';
import { ErrorView, InlineNotice, LoadingView } from '../../components/StateViews';
import { useToast } from '../../components/Toast';
import { useAuth } from '../../context/AuthContext';
import * as deliveryApi from '../../services/delivery.api';
import { openRazorpayCheckout } from '../../services/razorpay';
import { formatDateTime } from '../../utils/format';
import { formatRupees } from '../../utils/money';
import { colors, radius, spacing, type } from '../../theme';

const rupees = (paise) => formatRupees((Number(paise) || 0) / 100);
const toPaise = (text) => { const n = Number(String(text || '').replace(/,/g, '')); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0; };
const asInput = (paise) => (paise % 100 ? (paise / 100).toFixed(2) : String(paise / 100));
const METHODS = [['upi', 'UPI'], ['cash', 'Cash'], ['both', 'Both']];
const STATUS = {
  paid: ['Received', colors.success], confirmed: ['Confirmed', colors.success], pending_confirmation: ['Waiting for confirmation', colors.orangeDark],
  rejected: ['Not confirmed', colors.error], failed: ['Payment failed', colors.error], pending_payment: ['Not paid', colors.textSecondary],
};

/**
 * Deposit to Bulkimart (backend services/riderDeposit.service.js). One place to pay back shop-order COD cash and the
 * parcel wallet debt: shop COD is cleared first (whole orders, oldest first), then parcel debt.
 *   - UPI: Razorpay, counted as soon as the server verifies it, so the COD limit unblocks at once.
 *   - Cash: handed over in person with a receipt photo; it counts only after Bulkimart confirms it.
 *   - Both: the cash part is sent for confirmation and the UPI part is paid now.
 */
export default function DepositScreen({ navigation }) {
  const toast = useToast();
  const { refreshProfile } = useAuth();
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [method, setMethod] = useState('upi');
  const [upi, setUpi] = useState('');
  const [cash, setCash] = useState('');
  const [place, setPlace] = useState({ location: '', receiverName: '', note: '' });
  const [receipt, setReceipt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try { setState(await deliveryApi.getDeposits()); setError(''); }
    catch (e) { setError(e.message || 'Could not load what you owe'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => navigation.addListener('focus', load), [navigation, load]);

  const onlineOk = state?.onlineAvailable !== false;
  const cashBlocked = Boolean(state?.pendingCash);
  // A rider with cash already waiting can still pay by UPI; online off means cash only.
  const methods = useMemo(() => METHODS.filter(([key]) => (key === 'upi' ? onlineOk : key === 'cash' ? !cashBlocked : onlineOk && !cashBlocked)), [onlineOk, cashBlocked]);
  useEffect(() => { if (methods.length && !methods.some(([key]) => key === method)) setMethod(methods[0][0]); }, [methods, method]);

  const usesUpi = method === 'upi' || method === 'both';
  const usesCash = method === 'cash' || method === 'both';
  const upiPaise = usesUpi ? toPaise(upi) : 0;
  const cashPaise = usesCash ? toPaise(cash) : 0;
  const totalPaise = upiPaise + cashPaise;
  const max = state?.maxDepositPaise || 0;

  const preset = (paise) => {
    setFormError('');
    if (method === 'cash') setCash(asInput(paise)); else if (method === 'upi') setUpi(asInput(paise));
    else { const c = Math.min(toPaise(cash), paise); setCash(c ? asInput(c) : ''); setUpi(paise - c > 0 ? asInput(paise - c) : ''); }
  };

  const problem = () => {
    if (!totalPaise) return 'Enter an amount.';
    if (totalPaise > max) return `You can deposit up to ${rupees(max)} now.`;
    if ((usesUpi && upi && upiPaise < 100) || (usesCash && cash && cashPaise < 100)) return 'Each part must be at least ₹1.';
    if (method === 'both' && (!upiPaise || !cashPaise)) return 'Enter both the UPI and the cash amount, or choose one method.';
    if (usesCash) {
      if (place.location.trim().length < 3) return 'Enter where you deposited the cash.';
      if (place.receiverName.trim().length < 2) return 'Enter who received the cash.';
      if (!receipt) return 'Add a photo of the deposit receipt.';
    }
    return '';
  };

  const submit = async () => {
    const p = problem();
    if (p) { setFormError(p); return; }
    setBusy(true); setFormError('');
    const groupRef = method === 'both' ? `G${Date.now().toString(36)}` : undefined;
    try {
      if (cashPaise) {
        await deliveryApi.createCashDeposit({ amount: cashPaise / 100, location: place.location.trim(), receiverName: place.receiverName.trim(), note: place.note.trim(), groupRef, receipt });
        toast.show(`Cash ${rupees(cashPaise)} sent. It counts once Bulkimart confirms it.`, 'success');
        setCash(''); setReceipt(null); setPlace({ location: '', receiverName: '', note: '' });
      }
      if (upiPaise) {
        const { checkout } = await deliveryApi.startOnlineDeposit(upiPaise / 100, groupRef);
        const result = await openRazorpayCheckout(checkout);
        if (result.ok) { toast.show(`${rupees(upiPaise)} received. Thank you!`, 'success'); setUpi(''); }
        else if (result.cancelled) toast.show('UPI payment cancelled. Nothing was taken.', 'info');
        else setFormError(result.message);
      }
    } catch (e) {
      setFormError(e.message || 'The deposit could not be sent.');
    } finally {
      setBusy(false);
      load(); refreshProfile?.();
    }
  };

  if (!state) return <Screen>{error ? <ErrorView message={error} onRetry={load} /> : <LoadingView />}</Screen>;

  const owes = state.totalPaise > 0;
  return (
    <Screen refreshing={loading} onRefresh={() => { load(); refreshProfile?.(); }}>
      <Card title="You owe Bulkimart" right={<Text style={[styles.badge, state.codBlocked && styles.badgeBlocked]}>{state.codBlocked ? 'COD BLOCKED' : 'ACTIVE'}</Text>}>
        <Row label="Shop-order COD cash" value={rupees(state.shopCodPaise)} />
        <Row label="Parcel debt" value={rupees(state.parcelDebtPaise)} />
        <View style={styles.divider} />
        <Row label="Total outstanding" value={rupees(state.totalPaise)} strong />
        {state.codBlocked ? <InlineNotice tone="error">COD orders are blocked above {rupees(state.codLimitPaise)}. Deposit at least {rupees(state.unblockPaise)} by UPI to get orders again now.</InlineNotice> : null}
        {state.pendingCash ? <InlineNotice tone="info">Cash {rupees(state.pendingCash.amountPaise)} at {state.pendingCash.cash?.location} is waiting for confirmation. It is not counted until Bulkimart confirms it.</InlineNotice> : null}
        {state.creditPaise > 0 ? <Text style={type.small}>{rupees(state.creditPaise)} already deposited is counted and will settle your next order in full.</Text> : null}
        <Text style={type.small}>Shop-order COD is cleared first, oldest order first, then parcel debt.</Text>
      </Card>

      {owes && max > 0 ? (
        <Card title="Deposit to Bulkimart">
          <View style={styles.methods} accessibilityRole="radiogroup">
            {methods.map(([key, label]) => (
              <Pressable key={key} onPress={() => { setMethod(key); setFormError(''); }} accessibilityRole="radio" accessibilityState={{ selected: method === key }}
                style={[styles.method, method === key && styles.methodOn]}>
                <Text style={[styles.methodText, method === key && styles.methodTextOn]}>{label}</Text>
              </Pressable>
            ))}
          </View>
          <View style={styles.chips}>
            {state.unblockPaise > 0 && state.unblockPaise < max ? <Chip label={`Unblock ${rupees(state.unblockPaise)}`} onPress={() => preset(state.unblockPaise)} /> : null}
            {state.shopCodPaise > 0 && state.shopCodPaise < max ? <Chip label={`Shop COD ${rupees(state.shopCodPaise)}`} onPress={() => preset(state.shopCodPaise)} /> : null}
            <Chip label={`All ${rupees(max)}`} onPress={() => preset(max)} />
          </View>
          {usesUpi ? <AppInput label="UPI amount (₹)" keyboardType="decimal-pad" value={upi} onChangeText={(v) => { setUpi(v); setFormError(''); }} hint="Paid now with any UPI app. Counted at once." /> : null}
          {usesCash ? (
            <>
              <AppInput label="Cash amount (₹)" keyboardType="decimal-pad" value={cash} onChangeText={(v) => { setCash(v); setFormError(''); }} hint="Counted only after Bulkimart confirms it received the cash." />
              <AppInput label="Where did you deposit it?" value={place.location} onChangeText={(v) => setPlace((f) => ({ ...f, location: v }))} hint="Hub, office or address" />
              <AppInput label="Who received it?" value={place.receiverName} onChangeText={(v) => setPlace((f) => ({ ...f, receiverName: v }))} />
              <AppInput label="Note (optional)" value={place.note} onChangeText={(v) => setPlace((f) => ({ ...f, note: v }))} />
              <DocumentPhotoField label="Deposit receipt" required value={receipt} onChange={setReceipt} hint="A clear photo of the receipt or deposit slip." />
            </>
          ) : null}
          <Text style={type.small}>You can deposit up to {rupees(max)}.{state.pendingCashPaise ? ` (${rupees(state.pendingCashPaise)} cash is waiting.)` : ''}</Text>
          {formError ? <InlineNotice tone="error">{formError}</InlineNotice> : null}
          <AppButton
            title={totalPaise ? (method === 'both' ? `Deposit ${rupees(totalPaise)} (UPI ${rupees(upiPaise)} + cash ${rupees(cashPaise)})` : method === 'upi' ? `Pay ${rupees(totalPaise)} by UPI` : `Send cash deposit ${rupees(totalPaise)}`) : 'Enter an amount'}
            loading={busy} disabled={busy || !totalPaise} onPress={submit} />
        </Card>
      ) : !owes ? (
        <Card><InlineNotice tone="success">You do not owe Bulkimart anything right now.</InlineNotice></Card>
      ) : null}

      {state.deposits?.length ? (
        <Card title="Your deposits">
          {state.deposits.map((d) => {
            const [label, color] = STATUS[d.status] || [d.status, colors.textSecondary];
            const counted = ['paid', 'confirmed'].includes(d.status);
            return (
              <View key={d._id} style={styles.row}>
                <View style={styles.flex}>
                  <Text style={styles.rowTitle}>{d.method === 'cash' ? 'Cash' : 'UPI'} · {rupees(counted ? d.receivedPaise : d.amountPaise)}</Text>
                  <Text style={type.small}>{formatDateTime(d.createdAt)}{d.method === 'cash' && d.cash?.location ? ` · ${d.cash.location}` : ''}</Text>
                  {counted && d.receivedPaise < d.amountPaise ? <Text style={type.small}>Bulkimart received {rupees(d.receivedPaise)} of {rupees(d.amountPaise)}.</Text> : null}
                  {d.allocations?.length ? <Text style={type.small}>Applied to {d.allocations.map((a) => (a.kind === 'shop_cod' ? a.orderNo : 'parcel debt')).join(', ')}</Text> : null}
                  {d.status === 'rejected' && d.rejectReason ? <Text style={[type.small, styles.reject]}>{d.rejectReason}</Text> : null}
                </View>
                <Text style={[styles.status, { color }]}>{label}</Text>
              </View>
            );
          })}
        </Card>
      ) : null}
    </Screen>
  );
}

function Row({ label, value, strong }) {
  return (
    <View style={styles.kv}>
      <Text style={strong ? type.label : type.body}>{label}</Text>
      <Text style={[styles.kvValue, strong && styles.kvStrong]}>{value}</Text>
    </View>
  );
}

function Chip({ label, onPress }) {
  return <Pressable onPress={onPress} accessibilityRole="button" style={styles.chip}><Text style={styles.chipText}>{label}</Text></Pressable>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  badge: { fontSize: 12, fontWeight: '800', color: colors.white, backgroundColor: colors.success, paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill, overflow: 'hidden' },
  badgeBlocked: { backgroundColor: colors.error },
  kv: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 2 },
  kvValue: { fontSize: 16, fontWeight: '700', color: colors.text },
  kvStrong: { fontSize: 20, fontWeight: '800', color: colors.error },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: spacing.xs },
  methods: { flexDirection: 'row', gap: spacing.sm },
  method: { flex: 1, paddingVertical: spacing.md, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border, alignItems: 'center', backgroundColor: colors.white },
  methodOn: { borderColor: colors.primaryDark, backgroundColor: colors.primaryDark },
  methodText: { fontSize: 15, fontWeight: '700', color: colors.text },
  methodTextOn: { color: colors.white },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: { paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.primaryDark, backgroundColor: colors.aquaLight },
  chipText: { fontSize: 13, fontWeight: '700', color: colors.primaryDark },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border },
  rowTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  status: { fontSize: 13, fontWeight: '800', maxWidth: 120, textAlign: 'right' },
  reject: { color: colors.error },
});
