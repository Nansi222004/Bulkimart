import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import StatusPill from '../../components/StatusPill';
import { EmptyView, ErrorView, LoadingView } from '../../components/StateViews';
import AppButton from '../../components/AppButton';
import { RateCustomerSheet } from '../../components/RateCustomer';
import * as deliveryApi from '../../services/delivery.api';
import { HISTORY_TONE, HISTORY_TYPES, historyLabel } from '../../utils/status';
import { formatDateTime } from '../../utils/format';
import { formatRupees } from '../../utils/money';
import { colors, radius, spacing, type } from '../../theme';

/**
 * Trip history (web RiderHistoryPage): GET /api/delivery/orders/history?type&page.
 * Filtering and paging are done by the server; pages load as the rider scrolls.
 */
export default function HistoryScreen() {
  const [filter, setFilter] = useState('ALL');
  const [rows, setRows] = useState([]);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const retryPage = useRef(1); // the page that failed
  const [rating, setRating] = useState(null); // { kind, id, label } being rated

  const load = useCallback(async (p, type) => {
    const g = ++generation.current;
    retryPage.current = p;
    setLoading(true); setError('');
    try {
      const body = await deliveryApi.getHistory({ type, page: p });
      if (g !== generation.current) return;
      const data = Array.isArray(body?.data) ? body.data : [];
      setRows((prev) => (p === 1 ? data : [...prev, ...data]));
      setPage(p);
      setPages(body?.meta?.pages || Math.ceil((body?.meta?.total || 0) / (body?.meta?.limit || 20)) || 1);
    } catch (e) {
      if (g === generation.current) setError(e.message || 'Could not load history');
    } finally {
      if (g === generation.current) setLoading(false);
    }
  }, []);

  // Another filter starts empty, so the previous filter's trips are never shown under it.
  useEffect(() => { setRows([]); setPage(1); setPages(1); load(1, filter); }, [filter, load]);

  const header = (
    <View style={styles.filters}>
      {HISTORY_TYPES.map((t) => (
        <Pressable key={t.key} onPress={() => setFilter(t.key)} accessibilityRole="button" accessibilityState={{ selected: filter === t.key }}
          style={[styles.chip, filter === t.key && styles.chipOn]}>
          <Text style={[styles.chipText, filter === t.key && styles.chipTextOn]}>{t.label}</Text>
        </Pressable>
      ))}
    </View>
  );

  if (error && !rows.length) return <View style={styles.fill}>{header}<ErrorView message={error} onRetry={() => load(1, filter)} /></View>;

  return (
    <>
    <RateCustomerSheet job={rating} onClose={() => { setRating(null); load(1, filter); }} />
    <FlatList
      style={styles.fill}
      contentContainerStyle={styles.list}
      data={rows}
      keyExtractor={(item, i) => `${item.orderId || item.orderNo}-${item.type}-${item.timestamp}-${i}`}
      ListHeaderComponent={header}
      refreshControl={<RefreshControl refreshing={loading && page === 1 && rows.length > 0} onRefresh={() => load(1, filter)} colors={[colors.primaryDark]} />}
      onEndReachedThreshold={0.4}
      onEndReached={() => { if (!loading && !error && page < pages) load(page + 1, filter); }}
      ListEmptyComponent={loading ? <LoadingView /> : <EmptyView title="Nothing here yet" message="Finished, cancelled and missed trips appear here." />}
      ListFooterComponent={error ? <ErrorView message={error} onRetry={() => load(retryPage.current, filter)} /> : rows.length && page < pages ? <AppButton small variant="ghost" title={loading ? 'Loading…' : 'Load more'} onPress={() => load(page + 1, filter)} /> : null}
      renderItem={({ item }) => (
        <View style={styles.row}>
          <View style={styles.flex}>
            <Text style={type.label}>{item.orderNo || 'Order'}{item.kind === 'return_pickup' ? ' · Return pickup' : item.kind === 'parcel' ? ' · Parcel' : ''}</Text>
            <Text style={type.small}>{formatDateTime(item.timestamp)}{item.merchantName ? ` · ${item.merchantName}` : ''}</Text>
            {item.amount !== undefined ? <Text style={type.small}>Earned {formatRupees(item.amount)}{item.tip > 0 ? ` (incl. ${formatRupees(item.tip)} tip)` : ''}</Text> : null}
            {item.customerRated ? <Text style={type.small}>{`You rated the customer ${'★'.repeat(item.customerRated)}`}</Text> : null}
            {item.rateCustomer ? <AppButton small variant="outline" title="Rate customer" style={styles.rateBtn} onPress={() => setRating({ ...item.rateCustomer, label: item.orderNo })} /> : null}
          </View>
          <StatusPill tone={HISTORY_TONE[item.type] || 'neutral'} label={historyLabel(item.type)} />
        </View>
      )}
    />
    </>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.surface },
  list: { padding: spacing.lg, gap: spacing.sm },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginBottom: spacing.sm },
  chip: { minHeight: 40, paddingHorizontal: spacing.md, justifyContent: 'center', borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.white },
  chipOn: { backgroundColor: colors.primaryDark, borderColor: colors.primaryDark },
  chipText: { fontSize: 14, fontWeight: '600', color: colors.text },
  chipTextOn: { color: colors.white },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: colors.white, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: spacing.md },
  flex: { flex: 1, gap: 2 },
  rateBtn: { alignSelf: 'flex-start', marginTop: spacing.xs },
});
