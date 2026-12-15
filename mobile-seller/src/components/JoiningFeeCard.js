import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, ToastAndroid, View } from 'react-native';
import { Text } from './AppText';
import Card from './Card';
import AppButton from './AppButton';
import { InlineNotice } from './StateViews';
import { getJoiningFee, chooseJoiningFee, startJoiningFeeCheckout } from '../services/onboarding.api';
import { openRazorpayCheckout } from '../services/razorpay';
import { paiseMoney } from '../utils/format';
import { colors, radius, spacing, type } from '../theme';

const rupees = (paise) => paiseMoney(Number(paise) || 0);

/**
 * New sellers' joining fee (backend services/sellerJoiningFee.service.js; same as the website's SellerJoiningFeeCard).
 *
 * mode 'register' (Review & submit): before the details are saved it shows the terms; after that the seller chooses
 *   "Pay now" (online, Razorpay) or "Pay from earnings" (a share of each order earning after the return window).
 *   onState({ required }) tells the screen whether Submit must wait.
 * mode 'earnings' (Earnings screen): what is still owed, with "Pay the rest now". Hidden when nothing is owed.
 */
export default function JoiningFeeCard({ mode = 'register', onState, reloadKey }) {
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await getJoiningFee();
      setState(next); setError('');
      onState?.({ required: Boolean(next?.required), loaded: true, registered: next?.registered !== false });
    } catch (e) {
      setError(e.message || 'Could not load the joining fee');
      // The server still checks it on Submit; do not block the seller on a failed read.
      onState?.({ required: false, loaded: false, registered: true });
    }
  }, [onState]);
  useEffect(() => { load(); }, [load, reloadKey]);

  const fee = state?.fee;
  const terms = state?.terms;
  useEffect(() => { if (fee?.choice && !picked && ['due', 'pending_payment'].includes(fee.status)) setPicked(fee.choice); }, [fee?.choice, fee?.status, picked]);

  const pay = async () => {
    setBusy(true); setError('');
    try {
      if (mode === 'register' && !(fee?.choice === 'pay_now' && fee.status === 'pending_payment')) await chooseJoiningFee('pay_now');
      const { checkout } = await startJoiningFeeCheckout();
      const result = await openRazorpayCheckout(checkout);
      if (result.ok) ToastAndroid.show('Payment received. Thank you!', ToastAndroid.SHORT);
      else if (!result.cancelled) setError(result.message);
    } catch (e) {
      setError(e.message || 'The payment could not be started.');
    } finally {
      setBusy(false);
      load();
    }
  };

  const chooseEarnings = async () => {
    setBusy(true); setError('');
    try {
      await chooseJoiningFee('from_earnings');
      ToastAndroid.show('Saved: the joining fee will come from your earnings', ToastAndroid.SHORT);
    } catch (e) {
      setError(e.message || 'Could not save your choice.');
    } finally {
      setBusy(false);
      load();
    }
  };

  if (!state) return error ? <InlineNotice tone="error">{error}</InlineNotice> : null;

  // ---------------------------------------------------------------- Earnings screen
  if (mode === 'earnings') {
    if (!fee || !['due', 'pending_payment'].includes(fee.status) || !(fee.remainingPaise > 0)) return null;
    const done = Math.min(1, fee.collectedPaise / Math.max(1, fee.totalPaise));
    return (
      <Card title="Joining fee">
        <Text style={type.body}>{rupees(fee.remainingPaise)} left of {rupees(fee.totalPaise)}</Text>
        <View style={styles.bar}><View style={[styles.barFill, { width: `${Math.round(done * 100)}%` }]} /></View>
        <Text style={type.small}>
          {fee.deductionPercent}% of each order earning goes to the fee when it becomes available after the return window, until the fee is paid.
          Paid so far {rupees(fee.collectedPaise)}. Your payouts are not stopped.
        </Text>
        <AppButton title={`Pay ${rupees(fee.remainingPaise)} now`} variant="outline" loading={busy} onPress={pay} />
        {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
      </Card>
    );
  }

  // ---------------------------------------------------------------- Registration
  if (!terms && !fee) return null; // no joining fee right now
  if (fee && ['paid', 'waived'].includes(fee.status)) {
    return (
      <Card title="Joining fee">
        <InlineNotice tone="success">
          {fee.status === 'paid' ? `Joining fee paid: ${rupees(fee.totalPaise)}. Thank you!` : 'No joining fee to pay.'}
        </InlineNotice>
      </Card>
    );
  }

  const payNowPaise = terms?.payNowPaise ?? fee?.totalPaise ?? 0;
  const fullPaise = terms?.feePaise ?? fee?.totalPaise ?? 0;
  const percent = terms?.deductionPercent ?? fee?.deductionPercent ?? 0;

  // Details not saved yet: the terms now, the choice right after tapping Submit.
  if (state.registered === false) {
    return (
      <Card title="Joining fee">
        <Text style={type.body}>
          A one-time joining fee applies to new sellers: pay {rupees(payNowPaise)} online now{payNowPaise < fullPaise ? ` (instead of ${rupees(fullPaise)})` : ''},
          or pay {rupees(fullPaise)} from your earnings ({percent}% of each order earning after the return window).
        </Text>
        <InlineNotice tone="info">When you tap Submit, your details are saved first and then you choose how to pay.</InlineNotice>
      </Card>
    );
  }

  const canChange = state.canChange !== false;
  const chosenEarnings = fee?.choice === 'from_earnings' && fee.status === 'due';

  return (
    <Card title="Joining fee">
      <Text style={type.body}>A one-time joining fee applies to new sellers. Choose how you want to pay it.</Text>
      <Option
        selected={picked === 'pay_now'} disabled={!canChange || busy} onPress={() => setPicked('pay_now')}
        title="Pay now" price={rupees(payNowPaise)} oldPrice={payNowPaise < fullPaise ? rupees(fullPaise) : null}
        body="Pay online with UPI, card or net banking. Your full earnings are yours from the first order."
      />
      <Option
        selected={picked === 'from_earnings'} disabled={!canChange || busy} onPress={() => setPicked('from_earnings')}
        title="Pay from earnings" price={rupees(fullPaise)}
        body={`Nothing to pay now. ${percent}% of each order earning goes to the fee when it becomes available after the return window, until ${rupees(fullPaise)} is paid. Payouts continue, and you can pay the rest any time.`}
      />
      {picked === 'pay_now' ? (
        <AppButton title={`Pay ${rupees(payNowPaise)} now`} loading={busy} onPress={pay} />
      ) : null}
      {picked === 'from_earnings' && !chosenEarnings ? (
        <AppButton title="I agree, pay from my earnings" loading={busy} onPress={chooseEarnings} />
      ) : null}
      {chosenEarnings ? (
        <InlineNotice tone="success">Chosen: {percent}% of each order earning until {rupees(fee.totalPaise)} is paid. You can send your application now.</InlineNotice>
      ) : null}
      {!picked ? <Text style={type.small}>Choose an option to continue.</Text> : null}
      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
    </Card>
  );
}

function Option({ selected, disabled, onPress, title, price, oldPrice, body }) {
  return (
    <Pressable
      onPress={onPress} disabled={disabled} accessibilityRole="radio" accessibilityState={{ selected, disabled }}
      style={[styles.option, selected && styles.optionSelected, disabled && !selected && styles.optionDisabled]}
    >
      <View style={styles.optionHead}>
        <View style={[styles.radio, selected && styles.radioOn]}>{selected ? <View style={styles.radioDot} /> : null}</View>
        <Text style={[type.label, styles.optionTitle]}>{title}</Text>
        {oldPrice ? <Text style={styles.oldPrice}>{oldPrice}</Text> : null}
        <Text style={styles.price}>{price}</Text>
      </View>
      <Text style={type.small}>{body}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  option: { gap: spacing.xs, padding: spacing.md, borderRadius: radius.md, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.white },
  optionSelected: { borderColor: colors.primaryDark, backgroundColor: colors.aquaLight },
  optionDisabled: { opacity: 0.6 },
  optionHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  optionTitle: { flex: 1 },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  radioOn: { borderColor: colors.primaryDark },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primaryDark },
  price: { fontSize: 17, fontWeight: '800', color: colors.deepBlue },
  oldPrice: { fontSize: 14, color: colors.textSecondary, textDecorationLine: 'line-through' },
  bar: { height: 8, borderRadius: radius.pill, backgroundColor: colors.border, overflow: 'hidden' },
  barFill: { height: 8, backgroundColor: colors.success },
});
