import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import { ErrorView, InlineNotice, LoadingView } from '../../components/StateViews';
import { getSellerCancelStanding } from '../../services/fulfillment.api';
import { fullDate } from '../../utils/format';
import { colors, radius, spacing, type } from '../../theme';

// The store's cancellations of accepted orders over the counting window (GET /api/sellers/cancel-standing).
// Rejecting a new order before accepting it is not counted. Excused cancellations are shown but do not count.
const STATUS = {
  warning: ['Warning', '#92400e', '#fef3c7'],
  not_charged: ['Over the limit', '#b45309', '#ffedd5'],
  charged: ['Penalty charged', '#b91c1c', '#fee2e2'],
  excused: ['Excused · not counted', '#475569', '#f1f5f9'],
  reversed: ['Penalty reversed', '#475569', '#f1f5f9'],
};
const rupees = (paise) => `₹${Math.round(Number(paise || 0) / 100)}`;

export default function CancellationHistoryScreen() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async (pull = false) => {
    if (pull) setRefreshing(true);
    setError('');
    try {
      const standing = await getSellerCancelStanding();
      if (!standing) throw new Error('Could not load your cancellations');
      setData(standing);
    } catch (e) { setError(e.message || 'Could not load your cancellations'); }
    finally { setRefreshing(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!data && !error) return <LoadingView message="Loading cancellations…" />;
  if (!data) return <ErrorView message={error} onRetry={() => load()} />;

  const left = Math.max(0, data.freeCancels - data.cancelledInWindow);
  return (
    <Screen refreshing={refreshing} onRefresh={() => load(true)}>
      <Card title={`Last ${data.windowDays} days`}>
        <View style={styles.countRow}>
          <Text style={styles.count}>{data.cancelledInWindow}</Text>
          <Text style={[type.label, styles.flex]}>accepted {data.cancelledInWindow === 1 ? 'order' : 'orders'} cancelled</Text>
        </View>
        <Text style={type.small}>
          {left > 0 ? `${left} more ${left === 1 ? 'cancellation is' : 'cancellations are'} a warning only.`
            : data.penaltyEnabled ? `Each further cancellation costs ${rupees(data.penaltyPaise)}, taken from your payable earnings.`
              : 'You are over the limit. Our team is alerted on each further cancellation; penalties may apply.'}
        </Text>
        <Text style={type.small}>Only orders you cancel after accepting them count. Rejecting a new order does not. If a cancellation was a genuine emergency, contact support: our team can excuse it.</Text>
      </Card>
      {data.history?.length ? data.history.map((row) => {
        const [label, fg, bg] = STATUS[row.status] || [row.status, colors.text, '#f1f5f9'];
        return (
          <Card key={row._id}>
            <View style={styles.head}>
              <Text style={type.label}>{row.reference || 'Order'}</Text>
              <Text style={[styles.pill, { color: fg, backgroundColor: bg }]}>{label}</Text>
            </View>
            <Text style={type.small}>{fullDate(row.createdAt)}{row.countNo ? ` · cancellation ${row.countNo}` : ''}{row.amountPaise ? ` · ${rupees(row.amountPaise)}` : ''}</Text>
            {row.reason ? <Text style={type.body}>Reason: {row.reason}</Text> : null}
            {row.review?.note ? <Text style={type.small}>Our team: {row.review.note}</Text> : null}
          </Card>
        );
      }) : <InlineNotice tone="success">No cancellations in the last {data.windowDays} days.</InlineNotice>}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  countRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  count: { fontSize: 32, fontWeight: '800', color: colors.primaryDark, minWidth: 44 },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm },
  pill: { fontSize: 11, fontWeight: '800', paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill || 999, overflow: 'hidden' },
});
