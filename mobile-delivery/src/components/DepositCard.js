import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from './AppText';
import Card from './Card';
import AppButton from './AppButton';
import { InlineNotice } from './StateViews';
import * as deliveryApi from '../services/delivery.api';
import { formatRupees } from '../utils/money';
import { colors, radius, spacing, type } from '../theme';

const rupees = (paise) => formatRupees((Number(paise) || 0) / 100);

/**
 * Duty screen card: what the rider owes Bulkimart (shop-order COD cash + parcel debt) with the
 * "Deposit to Bulkimart" button (screens/earnings/DepositScreen.js). Hidden when nothing is owed.
 * `codBlocked` comes from DutyContext so the card reloads when the block changes.
 */
export default function DepositCard({ navigation, codBlocked }) {
  const [s, setS] = useState(null);
  const load = useCallback(() => { deliveryApi.getDeposits().then(setS).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load, codBlocked]);
  useEffect(() => navigation.addListener('focus', load), [navigation, load]);

  if (!s || (!s.totalPaise && !s.pendingCash)) return null;
  return (
    <Card title="Deposit to Bulkimart" onPress={() => navigation.navigate('Deposit')} style={s.codBlocked ? styles.blocked : undefined}
      right={s.codBlocked ? <Text style={styles.badge}>COD BLOCKED</Text> : null}>
      <View style={styles.kv}><Text style={type.body}>Shop-order COD</Text><Text style={styles.value}>{rupees(s.shopCodPaise)}</Text></View>
      <View style={styles.kv}><Text style={type.body}>Parcel debt</Text><Text style={styles.value}>{rupees(s.parcelDebtPaise)}</Text></View>
      <View style={styles.kv}><Text style={type.label}>Total outstanding</Text><Text style={styles.total}>{rupees(s.totalPaise)}</Text></View>
      {s.pendingCash ? <InlineNotice tone="info">Cash {rupees(s.pendingCash.amountPaise)} is waiting for confirmation.</InlineNotice> : null}
      {s.codBlocked ? <Text style={type.small}>Pay {rupees(s.unblockPaise)} by UPI to get COD orders again now.</Text> : null}
      {s.cashParcelsBlocked ? <InlineNotice tone="error">Parcel debt limit reached: no new cash parcels until it comes down. Online parcels and orders still come.</InlineNotice> : null}
      {s.totalPaise > 0 ? <AppButton title="Deposit to Bulkimart · UPI / Cash" onPress={() => navigation.navigate('Deposit')} /> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  blocked: { borderWidth: 2, borderColor: '#fca5a5', backgroundColor: colors.errorLight },
  badge: { fontSize: 12, fontWeight: '800', color: colors.white, backgroundColor: colors.error, paddingHorizontal: 8, paddingVertical: 3, borderRadius: radius.pill, overflow: 'hidden' },
  kv: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm },
  value: { fontSize: 16, fontWeight: '700', color: colors.text },
  total: { fontSize: 20, fontWeight: '800', color: colors.error },
});
