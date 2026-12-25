import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Linking, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import { useFocusEffect } from '@react-navigation/native';
import AppInput from '../../components/AppInput';
import StatusPill from '../../components/StatusPill';
import { EmptyView, ErrorView, LoadingView } from '../../components/StateViews';
import LoadOlderOrders from '../../components/LoadOlderOrders';
import usePagedSellerOrders from '../../hooks/usePagedSellerOrders';
import { useAuth } from '../../context/AuthContext';
import { ORDER_LABEL, ORDER_TABS, matchesOrderTab, sellerOrderTotal } from '../../utils/orderAmounts';
import { dateTime, orderMoney } from '../../utils/format';
import { bulkSelectable, canBulkAccept, canBulkPrepare, canPick, describeBulkResult, selectAllOrders } from '../../utils/bulkOrders';
import { bulkUpdateOrderStatus, getPicklist, getPicklistPrintLink } from '../../services/seller.api';
import { API_BASE_URL } from '../../config/env';
import { colors, radius, spacing, type } from '../../theme';
import { showAlert } from '../../components/AppDialog';
import { formatTime12h } from '../../utils/dateFormat';

// Port of frontend/src/modules/Seller/components/OrdersTab.jsx (list part).
// The server returns only this seller's lines from each order.
// All statuses are loaded once and the tabs filter locally, as on web.
const SCOPES = [
  { value: 'all', label: 'All storefronts' },
  { value: 'ecommerce', label: 'Shop All' },
  { value: 'grocery', label: 'Quick Commerce' },
];

const Chip = ({ label, active, onPress, count }) => (
  <Pressable accessibilityRole="tab" accessibilityState={{ selected: active }} onPress={onPress}
    style={[styles.chip, active && styles.chipActive]}>
    <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}{count != null ? ` (${count})` : ''}</Text>
  </Pressable>
);

function OrderCard({ order, onPress, selecting, selected, selectable }) {
  const total = sellerOrderTotal(order);
  const returnReason = order.returnReason || order.returnRequest?.reason;
  return (
    <Pressable accessibilityRole={selecting ? 'checkbox' : 'button'} accessibilityLabel={`Order ${order.orderNo}`}
      accessibilityState={selecting ? { checked: selected, disabled: !selectable } : undefined} disabled={selecting && !selectable} onPress={onPress}
      android_ripple={{ color: 'rgba(0,0,0,0.05)' }} style={[styles.card, selected && styles.cardSelected, selecting && !selectable && styles.cardLocked]}>
      <View style={styles.rowBetween}>
        {selecting ? <View style={[styles.check, selected && styles.checkOn]}><Text style={styles.checkMark}>{selected ? '✓' : ''}</Text></View> : null}
        <Text style={styles.orderNo}>{order.orderNo}{order.salesChannel === 'wholesale' ? ' · Wholesale' : ''}</Text>
        <StatusPill status={order.status} label={order.displayStatus || ORDER_LABEL[order.status] || order.status} />
      </View>
      <View style={styles.rowBetween}>
        <View style={styles.flex}>
          <Text style={type.label}>{order.customer?.name || 'Customer'}</Text>
          <Text style={type.small}>
            {dateTime(order.placedAt)} • {order.itemCount} item{order.itemCount === 1 ? '' : 's'}{order.customer?.city ? ` • ${order.customer.city}` : ''}
          </Text>
        </View>
        <View style={styles.amountBox}>
          <Text style={type.small}>{total.label}</Text>
          <Text style={styles.amount}>{orderMoney(total.value)}</Text>
          {order.sellerAmounts?.totalDiscount > 0 ? <Text style={type.small}>Discount: {orderMoney(order.sellerAmounts.totalDiscount)}</Text> : null}
        </View>
      </View>
      {order.deliveryMode === 'same_day' ? (
        <Text style={styles.sameDay}>⚡ Same-day — a rider collects this{order.promisedBy ? ` · by ${formatTime12h(order.promisedBy)}` : ''}</Text>
      ) : null}
      {order.shiprocket?.awb ? <Text style={type.small}>📦 {order.shiprocket.courier} • {order.shiprocket.awb}</Text> : null}
      {(returnReason || order.returnDescription || order.returnRequest) ? (
        <Text style={styles.returnNote}>↩️ Return requested: {String(returnReason || '').replace(/_/g, ' ')}</Text>
      ) : null}
    </Pressable>
  );
}

export default function OrdersScreen({ navigation, route }) {
  const { salesChannels } = useAuth();
  const isHybrid = salesChannels.includes('ecommerce') && salesChannels.includes('grocery');
  const [tab, setTab] = useState(route.params?.tab || 'all');
  const [scope, setScope] = useState('all');
  const [search, setSearch] = useState('');
  // Shop All bulk processing (Accept / Start preparing / Pick list). Quick Commerce keeps its one-by-one flow.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState([]);
  const [bulkBusy, setBulkBusy] = useState(false);

  // The dashboard deep-links here with a tab.
  useEffect(() => { if (route.params?.tab) setTab(route.params.tab); }, [route.params?.tab]);

  // The first 100 orders load here; older ones load page by page with "Load older orders".
  const paged = usePagedSellerOrders(scope === 'all' ? undefined : scope);
  const { data: orders, error, loading, refreshing, refresh, reload, list, total: totalOrders } = paged;

  // Re-read when coming back from an order detail, where the status may have changed.
  const firstFocus = useRef(true);
  useFocusEffect(useCallback(() => {
    if (firstFocus.current) { firstFocus.current = false; return; }
    refresh();
  }, [refresh]));

  const counts = useMemo(() => ({
    pending: list.filter((o) => ['placed', 'confirmed', 'preparing'].includes(o.status)).length,
    delivered: list.filter((o) => o.status === 'delivered').length,
  }), [list]);
  const shown = useMemo(() => {
    const query = search.toLowerCase().trim();
    return list.filter((o) => matchesOrderTab(o, tab)
      && (!query || (o.orderNo || '').toLowerCase().includes(query) || (o.customer?.name || '').toLowerCase().includes(query)));
  }, [list, tab, search]);

  // Ticked orders that disappear (refresh, tab, search) or stop being selectable drop out.
  useEffect(() => { setSelected((ids) => ids.filter((id) => shown.some((o) => String(o._id) === id && bulkSelectable(o)))); }, [shown]);
  const canSelect = salesChannels.includes('ecommerce') && scope !== 'grocery';
  const selectedOrders = shown.filter((o) => selected.includes(String(o._id)));
  const toAccept = selectedOrders.filter(canBulkAccept);
  const toPrepare = selectedOrders.filter(canBulkPrepare);
  const toPick = selectedOrders.filter(canPick);
  const toggle = (id) => setSelected((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  const stopSelecting = () => { setSelecting(false); setSelected([]); };

  const runBulk = (chosen, status) => {
    const accept = status === 'confirmed';
    showAlert(accept ? `Accept ${chosen.length} order${chosen.length === 1 ? '' : 's'}?` : `Start preparing ${chosen.length} order${chosen.length === 1 ? '' : 's'}?`,
      'Each order is checked on its own. Orders that cannot change are listed afterwards. Nothing is packed or shipped.', [
        { text: 'Cancel', style: 'cancel' },
        { text: accept ? 'Accept' : 'Start preparing', onPress: async () => {
          setBulkBusy(true);
          try {
            const body = await bulkUpdateOrderStatus(chosen.map((o) => String(o._id)), status);
            showAlert('Done', describeBulkResult(body?.data, accept ? 'accepted' : 'moved to Preparing'));
            setSelected([]);
            refresh();
          } catch (e) { showAlert('Not changed', e.message || 'Try again.'); } finally { setBulkBusy(false); }
        } },
      ]);
  };
  const openPicklist = async () => {
    setBulkBusy(true);
    try {
      const body = await getPicklist(toPick.map((o) => String(o._id)));
      const data = body?.data || {};
      const lines = (data.lines || []).map((l) => `• ${l.name}${l.variantName ? ` (${l.variantName})` : ''} × ${l.quantity}`).join('\n');
      const skipped = (data.skipped || []).length ? `\n\nNot included:\n${data.skipped.map((s) => `• ${s.orderNo || 'Unknown'}: ${s.reason}`).join('\n')}` : '';
      showAlert(`Pick list — ${data.slips?.length || 0} orders, ${data.totalUnits || 0} units`, `${lines || 'Nothing to pick.'}${skipped}`, [
        { text: 'Close', style: 'cancel' },
        ...(data.slips?.length ? [{ text: 'Print / Save PDF', onPress: async () => {
          try {
            const link = await getPicklistPrintLink(data.slips.map((s) => String(s.orderId)));
            if (!link?.data?.path) throw new Error('The pick list could not be prepared. Please try again.');
            await Linking.openURL(`${API_BASE_URL}${link.data.path}`);
          } catch (e) { showAlert('Could not open', e.message || 'Try again.'); }
        } }] : []),
      ]);
    } catch (e) { showAlert('Pick list', e.message || 'Try again.'); } finally { setBulkBusy(false); }
  };

  const header = (
    <View style={styles.header}>
      <View style={styles.summary}>
        <View style={styles.summaryItem}><Text style={styles.summaryValue}>{totalOrders}</Text><Text style={type.small}>Total</Text></View>
        <View style={styles.summaryItem}><Text style={[styles.summaryValue, { color: colors.orange }]}>{counts.pending}</Text><Text style={type.small}>Pending</Text></View>
        <View style={styles.summaryItem}><Text style={[styles.summaryValue, { color: colors.success }]}>{counts.delivered}</Text><Text style={type.small}>Delivered</Text></View>
      </View>
      {isHybrid ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {SCOPES.map((s) => <Chip key={s.value} label={s.label} active={scope === s.value} onPress={() => setScope(s.value)} />)}
        </ScrollView>
      ) : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} accessibilityRole="tablist">
        {ORDER_TABS.map((t) => <Chip key={t.value} label={t.label} active={tab === t.value} onPress={() => setTab(t.value)} />)}
      </ScrollView>
      <AppInput placeholder="Search order number or customer" value={search} onChangeText={setSearch} returnKeyType="search" autoCorrect={false} />
      {canSelect ? (selecting ? (
        <View style={styles.bulkBar}>
          <Text style={type.label}>{selected.length} selected</Text>
          <View style={styles.bulkRow}>
            <Chip label={`Select all ${shown.filter(bulkSelectable).length} shown`} onPress={() => setSelected((ids) => selectAllOrders(shown, ids))} />
            <Chip label="Clear" onPress={() => setSelected([])} />
            <Chip label="Done" onPress={stopSelecting} />
          </View>
          <View style={styles.bulkRow}>
            <Pressable accessibilityRole="button" disabled={bulkBusy || !toAccept.length} onPress={() => runBulk(toAccept, 'confirmed')} style={[styles.bulkBtn, (!toAccept.length || bulkBusy) && styles.bulkBtnOff]}>
              <Text style={styles.bulkBtnText}>Accept ({toAccept.length})</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={bulkBusy || !toPrepare.length} onPress={() => runBulk(toPrepare, 'preparing')} style={[styles.bulkBtn, (!toPrepare.length || bulkBusy) && styles.bulkBtnOff]}>
              <Text style={styles.bulkBtnText}>Start preparing ({toPrepare.length})</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={bulkBusy || !toPick.length} onPress={openPicklist} style={[styles.bulkBtn, (!toPick.length || bulkBusy) && styles.bulkBtnOff]}>
              <Text style={styles.bulkBtnText}>Pick list ({toPick.length})</Text>
            </Pressable>
          </View>
          <Text style={type.small}>Shop All orders only. "Select all" covers the orders shown (loaded, and matching the tab and search). FBB orders and orders waiting for payment cannot be selected.</Text>
        </View>
      ) : (
        <Chip label="☑ Select orders (accept · prepare · pick list)" onPress={() => setSelecting(true)} />
      )) : null}
    </View>
  );

  if (loading && !orders) return <LoadingView message="Loading your orders…" />;
  if (error && !orders) return <ErrorView message={error} onRetry={reload} />;

  return (
    <FlatList
      data={shown}
      keyExtractor={(item) => String(item._id)}
      renderItem={({ item }) => (
        <OrderCard order={item} selecting={selecting} selected={selected.includes(String(item._id))} selectable={bulkSelectable(item)}
          onPress={() => (selecting ? toggle(String(item._id)) : navigation.navigate('OrderDetail', { id: item._id, orderNo: item.orderNo }))} />
      )}
      extraData={[selecting, selected]}
      ListHeaderComponent={header}
      ListFooterComponent={<LoadOlderOrders paged={paged} note={search || tab !== 'all' ? '(search and tabs cover loaded orders)' : ''} />}
      ListEmptyComponent={<EmptyView title="No orders" message={list.length ? 'No orders match this filter.' : 'New orders will appear here.'} />}
      contentContainerStyle={styles.listContent}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} colors={[colors.primaryDark]} />}
      keyboardShouldPersistTaps="handled"
      initialNumToRender={10}
      windowSize={7}
      style={styles.list}
    />
  );
}

const styles = StyleSheet.create({
  list: { backgroundColor: colors.surface },
  listContent: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  header: { gap: spacing.md },
  summary: { flexDirection: 'row', gap: spacing.sm },
  summaryItem: { flex: 1, backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, padding: spacing.md, alignItems: 'center' },
  summaryValue: { fontSize: 20, fontWeight: '800', color: colors.text },
  chips: { gap: spacing.sm },
  chip: { paddingHorizontal: 14, minHeight: 36, justifyContent: 'center', borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.white },
  chipActive: { borderColor: colors.primaryDark, backgroundColor: colors.aquaLight },
  chipText: { fontSize: 13, color: colors.textSecondary, fontWeight: '600' },
  chipTextActive: { color: colors.primaryDark },
  card: { backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: spacing.lg, gap: spacing.sm },
  cardSelected: { borderColor: colors.primaryDark, backgroundColor: colors.aquaLight },
  cardLocked: { opacity: 0.55 },
  check: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  checkOn: { borderColor: colors.primaryDark, backgroundColor: colors.primaryDark },
  checkMark: { color: colors.white, fontWeight: '900', fontSize: 14 },
  bulkBar: { gap: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, backgroundColor: colors.card },
  bulkRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  bulkBtn: { backgroundColor: colors.primaryDark, borderRadius: radius.pill, minHeight: 40, paddingHorizontal: spacing.lg, justifyContent: 'center' },
  bulkBtnOff: { opacity: 0.45 },
  bulkBtnText: { color: colors.white, fontWeight: '800', fontSize: 13 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: spacing.sm },
  flex: { flex: 1 },
  orderNo: { fontSize: 14, fontWeight: '800', color: colors.deepBlue, flexShrink: 1 },
  amountBox: { alignItems: 'flex-end' },
  amount: { fontSize: 16, fontWeight: '800', color: colors.text },
  sameDay: { fontSize: 12, color: '#166534', fontWeight: '800' },
  returnNote: { fontSize: 12, color: '#c2410c', backgroundColor: '#fff7ed', padding: 8, borderRadius: radius.sm },
});
