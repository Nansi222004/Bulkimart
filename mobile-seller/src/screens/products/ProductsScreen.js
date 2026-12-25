import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Image, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import { useFocusEffect } from '@react-navigation/native';
import AppInput from '../../components/AppInput';
import ChipRow from '../../components/ChipRow';
import DeliveryDefaultCard from '../../components/DeliveryDefaultCard';
import { EmptyView, ErrorView, LoadingView } from '../../components/StateViews';
import useApiResource from '../../hooks/useApiResource';
import useSellerChannel, { CHANNEL_LABEL } from '../../hooks/useSellerChannel';
import { listMyProducts } from '../../services/product.api';
import { isDigital, isWholesaleOnly, productStatus } from '../../utils/productForm';
import { DELIVERY_LABELS, currentDeliveryMethod, deliveryMethodChangeable, selectAllShown } from '../../utils/deliveryMethod';
import { colors, radius, spacing, type } from '../../theme';

// Port of ProductsTab.jsx (retail list). Rows come from GET /api/products/seller/mine for one storefront.
const STATUS_FILTERS = ['All', 'Active', 'Draft', 'Pending Approval', 'Rejected', 'Inactive'];
const STATUS_COLOR = {
  Active: [colors.successLight, '#166534'], 'Pending Approval': [colors.warningLight, '#92400e'],
  Rejected: ['#fee2e2', '#b91c1c'], Inactive: ['#f1f5f9', '#475569'], Draft: ['#ede9fe', '#5b21b6'],
};

function ProductRow({ product, onPress, selecting, selected, selectable }) {
  const status = productStatus(product);
  const [bg, fg] = STATUS_COLOR[status] || STATUS_COLOR.Inactive;
  const shopAllPhysical = product.type === 'ecommerce' && !isDigital(product);
  return (
    <Pressable accessibilityRole={selecting ? 'checkbox' : 'button'} accessibilityLabel={product.name}
      accessibilityState={selecting ? { checked: selected, disabled: !selectable } : undefined} disabled={selecting && !selectable} onPress={onPress}
      android_ripple={{ color: 'rgba(0,0,0,0.05)' }} style={[styles.row, selected && styles.rowSelected, selecting && !selectable && styles.rowLocked]}>
      {selecting ? <View style={[styles.check, selected && styles.checkOn]}><Text style={styles.checkMark}>{selected ? '✓' : ''}</Text></View> : null}
      {product.images?.[0]
        ? <Image source={{ uri: product.images[0] }} style={styles.thumb} accessibilityIgnoresInvertColors />
        : <View style={[styles.thumb, styles.noThumb]}><Text style={type.small}>No photo</Text></View>}
      <View style={styles.flex}>
        <Text style={type.label} numberOfLines={2}>{product.name}</Text>
        <Text style={type.small} numberOfLines={1}>{product.category?.name || '—'}</Text>
        <Text style={styles.price}>₹{product.price}{product.variants?.length > 1 ? ` · ${product.variants.length} variants` : ''}</Text>
        <View style={styles.badges}>
          <Text style={[styles.badge, { backgroundColor: bg, color: fg }]}>{status}</Text>
          <Text style={styles.stock}>Stock: {product.stock ?? '—'}</Text>
          {isDigital(product) ? <Text style={styles.tag}>E-book</Text> : null}
          {isWholesaleOnly(product) ? <Text style={styles.tag}>Wholesale</Text> : null}
          {shopAllPhysical ? <Text style={styles.tag}>{DELIVERY_LABELS[currentDeliveryMethod(product)]}{product.deliveryMethod === 'fbb' ? ' 🔒' : ''}</Text> : null}
        </View>
      </View>
    </Pressable>
  );
}

export default function ProductsScreen({ navigation }) {
  const { channels, channel, setChannel, isHybrid } = useSellerChannel();
  const [status, setStatus] = useState('All');
  const [search, setSearch] = useState('');
  // Change Delivery Method selection (Shop All only). "Select all" = every changeable product shown after the
  // filters; the list is not paginated, so nothing hidden by a filter is included.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState([]);

  const loader = useCallback(() => listMyProducts(channel), [channel]);
  const { data, error, loading, refreshing, refresh, reload } = useApiResource(loader, [loader]);

  // Re-read after returning from add/edit/delete.
  const firstFocus = useRef(true);
  useFocusEffect(useCallback(() => {
    if (firstFocus.current) { firstFocus.current = false; return; }
    refresh();
  }, [refresh]));

  const products = useMemo(() => data || [], [data]);
  // Selection follows the list: a storefront switch clears it; products gone or now FBB drop out after a refresh.
  useEffect(() => { setSelecting(false); setSelected([]); }, [channel]);
  useEffect(() => { setSelected((ids) => ids.filter((id) => products.some((p) => String(p._id) === id && deliveryMethodChangeable(p)))); }, [products]);
  const counts = useMemo(() => Object.fromEntries(STATUS_FILTERS.map((s) => [s, s === 'All' ? products.length : products.filter((p) => productStatus(p) === s).length])), [products]);
  const shown = useMemo(() => {
    const q = search.toLowerCase().trim();
    return products.filter((p) => (status === 'All' || productStatus(p) === status)
      && (!q || (p.name || '').toLowerCase().includes(q) || [p.sku, ...(p.variants || []).map((v) => v.sku)].some((s) => (s || '').toLowerCase().includes(q))));
  }, [products, status, search]);

  const canSelect = channel === 'ecommerce';
  const selectableShown = canSelect ? shown.filter(deliveryMethodChangeable) : [];
  const toggle = (id) => setSelected((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  const stopSelecting = () => { setSelecting(false); setSelected([]); };
  const selectedProducts = products.filter((p) => selected.includes(String(p._id)));

  const header = (
    <View style={styles.header}>
      {isHybrid ? <ChipRow accessibilityLabel="Storefront" value={channel} onChange={setChannel}
        options={channels.map((c) => ({ value: c, label: CHANNEL_LABEL[c] }))} /> : null}
      <ChipRow accessibilityLabel="Product status" value={status} onChange={setStatus}
        options={STATUS_FILTERS.map((s) => ({ value: s, label: s, count: counts[s] }))} />
      {channel === 'ecommerce' ? <DeliveryDefaultCard compact /> : null}
      <AppInput placeholder="Search name or SKU" value={search} onChangeText={setSearch} autoCorrect={false} returnKeyType="search" />
      <Pressable accessibilityRole="button" accessibilityLabel="Bulk upload products from Excel" onPress={() => navigation.navigate('BulkUpload', { channel })} style={styles.bulkLink}>
        <Text style={styles.bulkLinkText}>⇪ Bulk upload from Excel</Text>
      </Pressable>
      {canSelect ? (
        selecting ? (
          <View style={styles.selectBar}>
            <Text style={type.label}>{selected.length} selected</Text>
            <View style={styles.selectActions}>
              <Pressable accessibilityRole="button" onPress={() => setSelected((ids) => selectAllShown(shown, ids))} disabled={!selectableShown.length} style={styles.selectBtn}>
                <Text style={styles.bulkLinkText}>Select all {selectableShown.length} shown</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => setSelected([])} disabled={!selected.length} style={styles.selectBtn}>
                <Text style={styles.bulkLinkText}>Clear selection</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={stopSelecting} style={styles.selectBtn}>
                <Text style={styles.bulkLinkText}>Done</Text>
              </Pressable>
            </View>
            <Pressable accessibilityRole="button" accessibilityState={{ disabled: !selected.length }} disabled={!selected.length}
              onPress={() => navigation.navigate('ChangeDeliveryMethod', { products: selectedProducts })} style={[styles.changeBtn, !selected.length && styles.changeBtnOff]}>
              <Text style={styles.changeBtnText}>Change delivery method</Text>
            </Pressable>
            <Text style={type.small}>Fulfilled by Bulkimart products cannot be changed and are not selectable.</Text>
          </View>
        ) : (
          <Pressable accessibilityRole="button" accessibilityLabel="Select products to change their delivery method" onPress={() => setSelecting(true)} style={styles.bulkLink}>
            <Text style={styles.bulkLinkText}>☑ Select products · Change delivery method</Text>
          </Pressable>
        )
      ) : null}
    </View>
  );

  return (
    <View style={styles.fill}>
      {loading && !data ? <LoadingView message="Loading your products…" />
        : error && !data ? <ErrorView message={error} onRetry={reload} />
          : (
            <FlatList
              data={shown}
              keyExtractor={(item) => String(item._id)}
              renderItem={({ item }) => (
                <ProductRow product={item} selecting={selecting} selected={selected.includes(String(item._id))} selectable={deliveryMethodChangeable(item)}
                  onPress={() => (selecting ? toggle(String(item._id)) : navigation.navigate('ProductDetail', { product: item, channel }))} />
              )}
              extraData={[selecting, selected]}
              ListHeaderComponent={header}
              ListEmptyComponent={<EmptyView title="No products" message={products.length ? 'No products match this filter.' : `You have no ${CHANNEL_LABEL[channel]} listings yet.`} />}
              contentContainerStyle={styles.content}
              refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} colors={[colors.primaryDark]} />}
              keyboardShouldPersistTaps="handled"
              initialNumToRender={10}
              windowSize={7}
            />
          )}
      <Pressable accessibilityRole="button" accessibilityLabel="Add product" onPress={() => navigation.navigate('ProductForm', { channel })} style={styles.fab}>
        <Text style={styles.fabText}>＋ Add product</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.surface },
  content: { padding: spacing.lg, gap: spacing.md, paddingBottom: 96 },
  header: { gap: spacing.md },
  bulkLink: { alignSelf: 'flex-start', borderWidth: 1, borderColor: colors.primaryDark, borderRadius: radius.pill, paddingHorizontal: spacing.lg, minHeight: 40, justifyContent: 'center' },
  bulkLinkText: { color: colors.primaryDark, fontWeight: '800', fontSize: 13 },
  row: { flexDirection: 'row', gap: spacing.md, backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: spacing.md },
  rowSelected: { borderColor: colors.primaryDark, backgroundColor: colors.aquaLight },
  rowLocked: { opacity: 0.55 },
  check: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', alignSelf: 'center' },
  checkOn: { borderColor: colors.primaryDark, backgroundColor: colors.primaryDark },
  checkMark: { color: colors.white, fontWeight: '900', fontSize: 14 },
  selectBar: { gap: spacing.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, backgroundColor: colors.card },
  selectActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  selectBtn: { borderWidth: 1, borderColor: colors.primaryDark, borderRadius: radius.pill, paddingHorizontal: spacing.md, minHeight: 36, justifyContent: 'center' },
  changeBtn: { backgroundColor: colors.primaryDark, borderRadius: radius.pill, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  changeBtnOff: { opacity: 0.5 },
  changeBtnText: { color: colors.white, fontWeight: '800', fontSize: 14 },
  thumb: { width: 72, height: 72, borderRadius: radius.sm, backgroundColor: colors.surface },
  noThumb: { alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1, gap: 3 },
  price: { fontSize: 14, fontWeight: '800', color: colors.text },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  badge: { fontSize: 11, fontWeight: '700', paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill, overflow: 'hidden' },
  stock: { fontSize: 12, color: colors.textSecondary },
  tag: { fontSize: 11, color: colors.deepBlue, backgroundColor: colors.aquaLight, paddingHorizontal: 6, borderRadius: 4, overflow: 'hidden' },
  fab: { position: 'absolute', right: spacing.lg, bottom: spacing.lg, backgroundColor: colors.orange, borderRadius: radius.pill, paddingHorizontal: spacing.xl, minHeight: 52, justifyContent: 'center', elevation: 4 },
  fabText: { color: colors.white, fontWeight: '800', fontSize: 15 },
});
