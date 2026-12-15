import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from './AppText';
import Card from './Card';
import AppButton from './AppButton';
import { InlineNotice } from './StateViews';
import * as deliveryApi from '../services/delivery.api';
import { formatDateTime } from '../utils/format';
import { formatRupees } from '../utils/money';
import { colors, spacing, type } from '../theme';

// Same rupee style as the rest of the app (₹1,100 / ₹1,079.60).
const rupees = (paise) => formatRupees((Number(paise) || 0) / 100);
const LABEL = { parcel_earning: 'Parcel earning', parcel_cash_due: 'COD parcel cash', rider_cash_payment: 'Paid to Bulkimart', delivery_earning: 'Order earning', payout_reservation: 'Payout to bank', payout_settlement: 'Payout returned', joining_fee_instalment: 'Joining fee', referral_reward: 'Referral reward', referral_reward_reversal: 'Referral reward reversed' };

/**
 * Wallet for COD parcels: the rider keeps their earning from the cash and owes Bulkimart
 * the rest. Later earnings clear it automatically; otherwise the rider pays by UPI or cash
 * through Deposit to Bulkimart (screens/earnings/DepositScreen.js). `compact` is the short version for the Home screen.
 */
export default function WalletCard({ navigation, compact = false, reloadKey }) {
  const [wallet, setWallet] = useState(null);
  const [error, setError] = useState('');
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    try { setWallet(await deliveryApi.getWallet()); setError(''); }
    catch (e) { setError(e.message || 'Could not load your wallet'); }
  }, []);
  useEffect(() => { load(); }, [load, reloadKey]);
  useEffect(() => navigation?.addListener?.('focus', load), [navigation, load]);

  if (compact) {
    if (!wallet?.owedPaise) return null;
    return (
      <Card title="You owe Bulkimart" onPress={() => navigation.navigate('Earnings')} style={styles.owingCard}
        right={<Text style={styles.owedSmall}>{rupees(wallet.owedPaise)}</Text>}>
        <Text style={type.body}>From COD parcel cash (after your earning). Your next earnings clear it, or pay by UPI / cash.</Text>
        {wallet.cashParcelsBlocked ? <InlineNotice tone="error">Limit reached: no new cash parcels until you pay or earn it back. Online parcels and orders still come.</InlineNotice> : null}
        <Text style={styles.link}>Open wallet ›</Text>
      </Card>
    );
  }

  if (!wallet) return <Card title="Wallet">{error ? <InlineNotice tone="error">{error}</InlineNotice> : <Text style={type.small}>Loading…</Text>}</Card>;
  const owes = wallet.owedPaise > 0;
  const lastRejected = wallet.payments.find((p) => p.status === 'rejected' && !wallet.pendingPayment);
  const rows = showAll ? wallet.statement : wallet.statement.slice(0, 5);

  return (
    <Card title="Wallet" style={owes ? styles.owingCard : undefined}>
      <Text style={[styles.big, owes ? styles.negative : styles.positive]}>{owes ? `−${rupees(wallet.owedPaise)}` : rupees(wallet.balancePaise)}</Text>
      <Text style={type.small}>{owes ? `You owe Bulkimart ${rupees(wallet.owedPaise)} from COD parcel cash. It clears automatically from your next earnings, or pay it now.` : 'Your earnings after COD parcel cash. No parcel cash is owed.'}</Text>
      {/* QA #52: shop-order COD cash is Bulkimart's money the rider holds; it is not part of the wallet above. */}
      {wallet.orderCodCashPaise > 0 ? <InlineNotice tone="warning">Separately, you hold {rupees(wallet.orderCodCashPaise)} COD cash from shop orders. That is Bulkimart's money, not your earnings: deposit it to Bulkimart. Withdrawals open once it is cleared.</InlineNotice> : null}
      {wallet.cashParcelsBlocked ? <InlineNotice tone="error">You reached the {rupees(wallet.debtLimitPaise)} limit, so you get no new cash parcels until it comes down. Online parcels and orders still come.</InlineNotice> : null}

      {wallet.pendingPayment ? (
        <InlineNotice tone="info">Waiting for approval: {rupees(wallet.pendingPayment.amountPaise)} by {wallet.pendingPayment.method === 'upi' ? 'UPI' : 'cash'} (ref {wallet.pendingPayment.reference}), sent {formatDateTime(wallet.pendingPayment.createdAt)}.</InlineNotice>
      ) : lastRejected ? (
        <InlineNotice tone="warning">Your payment of {rupees(lastRejected.amountPaise)} was not approved: {lastRejected.rejectReason}</InlineNotice>
      ) : null}

      {/* Paying back goes through Deposit to Bulkimart (UPI counted at once, cash with a receipt), shop COD first. */}
      {owes || wallet.orderCodCashPaise > 0 ? <AppButton title="Deposit to Bulkimart" onPress={() => navigation?.navigate?.('Deposit')} /> : null}
      {rows.length ? (
        <View style={styles.statement}>
          <Text style={type.label}>Recent activity</Text>
          {rows.map((s) => (
            <View key={s._id} style={styles.row}>
              <View style={styles.flex}>
                <Text style={styles.rowTitle}>{LABEL[s.type] || s.type}{s.onHold ? ' (on hold)' : ''}</Text>
                <Text style={type.small}>{formatDateTime(s.at)} · {s.description}</Text>
              </View>
              <Text style={[styles.amount, s.amountPaise < 0 ? styles.negative : styles.positive]}>{s.amountPaise < 0 ? '−' : '+'}{rupees(Math.abs(s.amountPaise))}</Text>
            </View>
          ))}
          {wallet.statement.length > 5 ? <AppButton small variant="ghost" title={showAll ? 'Show less' : 'Show all'} onPress={() => setShowAll((v) => !v)} /> : null}
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  owingCard: { borderWidth: 2, borderColor: '#fca5a5', backgroundColor: colors.errorLight },
  owedSmall: { fontSize: 18, fontWeight: '800', color: colors.error },
  big: { fontSize: 30, fontWeight: '800' },
  negative: { color: colors.error },
  positive: { color: '#166534' },
  link: { fontSize: 15, fontWeight: '700', color: colors.primaryDark },
  statement: { marginTop: spacing.sm, gap: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border },
  rowTitle: { fontSize: 14, fontWeight: '700', color: colors.text },
  amount: { fontSize: 15, fontWeight: '800' },
});
