import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, ToastAndroid, View } from 'react-native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import AppButton from '../../components/AppButton';
import { ErrorView, InlineNotice, LoadingView } from '../../components/StateViews';
import { getStoreCash, startStoreCashPayment } from '../../services/fulfillment.api';
import { openRazorpayCheckout } from '../../services/razorpay';
import { fullDate } from '../../utils/format';
import { colors, spacing, type } from '../../theme';

// COD the store collected on Quick orders it delivered itself (GET /api/sellers/store-cash). The store keeps the cash;
// Bulkimart's share (commission, taxes, COD fee) comes out of its next payouts, or it can pay it now with Razorpay.
const money = (rupees) => `₹${Number(rupees || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export default function StoreCashScreen() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [payError, setPayError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async (pull = false) => {
    if (pull) setRefreshing(true);
    setError('');
    try {
      const summary = await getStoreCash();
      if (!summary) throw new Error('Could not load your store cash');
      setData(summary);
    } catch (e) { setError(e.message || 'Could not load your store cash'); }
    finally { setRefreshing(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const pay = async () => {
    setBusy(true); setPayError('');
    try {
      const { checkout } = await startStoreCashPayment();
      const result = await openRazorpayCheckout(checkout);
      if (result.ok) ToastAndroid.show('Payment received. Thank you!', ToastAndroid.SHORT);
      else if (!result.cancelled) setPayError(result.message);
    } catch (e) {
      setPayError(e.message || 'The payment could not be started.');
    } finally {
      setBusy(false);
      load();
    }
  };

  if (!data && !error) return <LoadingView message="Loading store cash…" />;
  if (!data) return <ErrorView message={error} onRetry={() => load()} />;

  return (
    <Screen refreshing={refreshing} onRefresh={() => load(true)}>
      <Card title="Cash you collected">
        <Text style={type.small}>When your store delivers a cash-on-delivery order itself, you keep the cash. Bulkimart's share (commission, taxes and COD fee) is taken from your next payout. You never hand cash over.</Text>
        <View style={styles.row}><Text style={type.body}>Orders</Text><Text style={type.label}>{data.orders}</Text></View>
        <View style={styles.row}><Text style={type.body}>Cash kept by you</Text><Text style={type.label}>{money(data.cashKept)}</Text></View>
        <View style={styles.row}><Text style={type.body}>Bulkimart's share</Text><Text style={type.label}>{money(data.bulkimartShare)}</Text></View>
        {data.paidOnline > 0 ? <View style={styles.row}><Text style={type.body}>Paid online</Text><Text style={type.label}>{money(data.paidOnline)}</Text></View> : null}
        {data.coveredByEarnings > 0 ? <View style={styles.row}><Text style={type.body}>Comes out of your next payout</Text><Text style={type.label}>{money(data.coveredByEarnings)}</Text></View> : null}
      </Card>
      {data.owed > 0 ? (
        <Card title="Owed to Bulkimart now">
          <Text style={styles.owed}>{money(data.owed)}</Text>
          <Text style={type.small}>Your earnings don't cover this yet. It will come out of your future payouts, or you can pay it now (UPI, card or net banking).</Text>
          {payError ? <InlineNotice tone="error">{payError}</InlineNotice> : null}
          {data.canPayOnline ? <AppButton title={`Pay ${money(data.owed)} now`} loading={busy} onPress={pay} />
            : <InlineNotice tone="info">Online payment is not available right now. The amount will come out of your next payout.</InlineNotice>}
        </Card>
      ) : data.orders ? <InlineNotice tone="success">Nothing to pay now. Any share still due comes out of your next payout.</InlineNotice> : null}
      {data.recent?.length ? data.recent.map((row) => (
        <Card key={row._id}>
          <View style={styles.row}>
            <Text style={type.label}>{row.orderNo}</Text>
            <Text style={type.label}>{money(row.cash)}</Text>
          </View>
          <Text style={type.small}>{row.deliveredAt ? fullDate(row.deliveredAt) : ''}{row.recorded ? ` · Bulkimart's share ${money(row.share)}` : ' · being recorded by Bulkimart'}</Text>
        </Card>
      )) : <InlineNotice tone="info">No cash-on-delivery orders delivered by your store yet.</InlineNotice>}
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm, paddingVertical: 2 },
  owed: { fontSize: 28, fontWeight: '800', color: colors.primaryDark },
});
