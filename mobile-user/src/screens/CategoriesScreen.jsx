// Port of modules/User/pages/CategoriesPage.jsx.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, FlatList, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Image } from 'expo-image';
import { useUser } from '../context/UserContext';
import { useAppTheme } from '../theme/ThemeContext';
import { alpha } from '../theme';
import { descendantIds, useCategoryTree } from '../hooks/useCategoryTree';
import { useProducts } from '../hooks/useProducts';
import { mediaUrl } from '../api/client';
import { CustomerPage, useNavPadding } from '../components/Shell';
import { CategoryArtwork, SponsoredCategoryBlock } from '../components/home/HomeSections';
import WishlistHeartButton from '../components/WishlistHeartButton';
import { ChevronLeft, SearchIcon } from '../components/icons';
import { Text, TextInput } from '../components/ui';
import { formatCurrency } from '../components/home/ProductCards';
import CategoryFilterBar from '../components/CategoryFilterBar';

const customerRoots = tree => (tree || []).flatMap(category => (category.isSystem ? category.children || [] : [category]));
const branchMatches = (category, query) => !query || String(category.name || '').toLowerCase().includes(query) || (category.children || []).some(child => branchMatches(child, query));
const parentOf = (nodes, id, parent = null) => {
  for (const category of nodes || []) {
    if (category._id === id) return parent;
    const found = parentOf(category.children, id, category);
    if (found !== undefined) return found;
  }
  return undefined;
};

function Skeleton({ style }) { return <View style={[{ backgroundColor: '#eef2f6', borderRadius: 16 }, style]} />; }

export default function CategoriesScreen() {
  const theme = useAppTheme();
  const { width: windowWidth } = useWindowDimensions();
  // 12px padding on each side (24px) + 12px gap between columns = 36px total offset
  const columnWidth = Math.max(140, Math.floor((windowWidth - 36) / 2));
  // Category cards: three across, so the catalogue reads as a compact menu rather than big tiles.
  const categoryWidth = Math.max(96, Math.floor((windowWidth - 24 - 2 * 10) / 3));
  const { activeMode, setActiveMode, addToCart, setSelectedProduct, selectedCategoryFilter, setSelectedCategoryFilter } = useUser();
  const channel = activeMode === 'shop-all' ? 'ecommerce' : 'grocery';
  const { tree, loading, error, retry } = useCategoryTree(channel);
  const [query, setQuery] = useState('');
  // The open category, worked out while rendering: opening one shows its own page from the first frame,
  // never the full category grid for a moment first.
  const target = selectedCategoryFilter?.slug || selectedCategoryFilter?._id || selectedCategoryFilter?.id;
  const targetName = selectedCategoryFilter?.name?.toLowerCase();
  const selected = useMemo(() => {
    if (!target) return null;
    const find = nodes => {
      for (const category of nodes || []) {
        if (category.slug === target || String(category._id) === String(target) || String(category.id) === String(target) || (targetName && category.name?.toLowerCase() === targetName)) return category;
        const child = find(category.children);
        if (child) return child;
      }
      return null;
    };
    return find(tree);
  }, [tree, target, targetName]);
  // A category was asked for but the category list is still on its way.
  const opening = Boolean(target) && !selected && loading;
  const [sponsoredIds, setSponsoredIds] = useState([]);
  const [sponsoredSettled, setSponsoredSettled] = useState(false); // grid waits so sponsored cards do not jump out of it
  // Another category or storefront starts clean, so the last one's sponsored products are not hidden from its grid.
  const sponsoredKey = `${channel}:${selected?._id || ''}`;
  const [sponsoredFor, setSponsoredFor] = useState(sponsoredKey);
  if (sponsoredFor !== sponsoredKey) { setSponsoredFor(sponsoredKey); setSponsoredIds([]); setSponsoredSettled(false); }
  const openedFromGrid = useRef([]);
  const bottom = useNavPadding(18);
  const categoryIds = selected ? descendantIds(selected).join(',') : null;
  // Category filters (Size, Colour, RAM …) as configured by Admin for this category; cleared when it changes.
  const [attrs, setAttrs] = useState({});
  const [page, setPage] = useState(1);
  useEffect(() => { setAttrs({}); setPage(1); }, [selected?._id, channel]);
  const categoryLimit = 24;
  const { products, total: categoryTotal, loading: productsLoading, error: productsError, retry: retryProducts } = useProducts({ type: channel, category: categoryIds, page, limit: categoryLimit, attrs, enabled: selected?.type === channel && !loading });
  const totalPages = Math.max(1, Math.ceil((categoryTotal || 0) / categoryLimit));
  const roots = useMemo(() => customerRoots(tree).filter(category => branchMatches(category, query.trim().toLowerCase())), [tree, query]);

  useEffect(() => { openedFromGrid.current = []; }, [channel]);
  const openCategory = category => { openedFromGrid.current.push(selected); setSelectedCategoryFilter(category); };
  const parent = selected ? parentOf(tree, selected._id) : null;
  const shownParent = parent && !parent.isSystem ? parent : null;
  // Back follows how the shopper arrived; a deep link steps up to the parent, then the grid (web closeCategory).
  const closeCategory = useCallback(() => {
    if (openedFromGrid.current.length) { const previous = openedFromGrid.current.pop(); setSelectedCategoryFilter(previous || null); return; }
    if (shownParent) { setSelectedCategoryFilter(shownParent); return; }
    setSelectedCategoryFilter(null);
  }, [shownParent, setSelectedCategoryFilter]);
  useFocusEffect(useCallback(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { if (!selected) return false; closeCategory(); return true; });
    return () => sub.remove();
  }, [selected, closeCategory]));

  if (opening) return <CustomerPage background={theme.pageBackground}>
    <View style={[styles.detailHeader, { borderBottomColor: theme.border, backgroundColor: theme.pageBackground }]}>
      <Text style={[styles.detailTitle, { color: theme.brandDeepBlue }]}>{selectedCategoryFilter?.name || 'Loading…'}</Text>
    </View>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, padding: 12 }} accessibilityLabel="Loading category">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} style={{ width: columnWidth, height: 240 }} />)}</View>
  </CustomerPage>;

  if (selected) {
    const listed = page === 1 ? products.filter(product => !sponsoredIds.includes(String(product._id))) : products;
    return <CustomerPage background={theme.pageBackground}>
      <View style={[styles.detailHeader, { borderBottomColor: theme.border, backgroundColor: theme.pageBackground }]}>
        <Pressable onPress={closeCategory} accessibilityLabel={`Back to ${shownParent ? shownParent.name : 'all categories'}`} style={[styles.detailBack, { borderColor: theme.border, backgroundColor: theme.cardBackground }]}><ChevronLeft size={20} width={2.4} color={theme.textPrimary} /></Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[styles.eyebrow, { color: theme.brandPrimaryDark }]}>{shownParent ? shownParent.name : 'Categories'}</Text>
          <Text style={[styles.detailTitle, { color: theme.brandDeepBlue }]}>{selected.name}</Text>
        </View>
      </View>
      <FlatList
        data={productsLoading || productsError || !sponsoredSettled ? [] : listed}
        keyExtractor={p => String(p._id)}
        numColumns={2}
        columnWrapperStyle={styles.columnWrapper}
        contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: bottom, gap: 12 }}
        ListHeaderComponent={<View>
          {selected.children?.length > 0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 8 }} accessibilityLabel={`Subcategories of ${selected.name}`}>
            {selected.children.map(child => <Pressable key={child._id} onPress={() => openCategory(child)} style={[styles.chip, { borderColor: theme.border, backgroundColor: theme.cardBackground }]}>
              <View style={styles.chipArt}><CategoryArtwork category={child} fit="contain" radius={17} /></View>
              <Text style={{ fontSize: 13, fontWeight: '700' }}>{child.name}</Text>
            </Pressable>)}
          </ScrollView>}
          <View style={[styles.results, { borderTopColor: theme.border }]}>
            <CategoryFilterBar categoryId={selected._id} value={attrs} onChange={(next) => { setAttrs(next); setPage(1); }} />
            {!productsLoading && !productsError && (categoryTotal || products.length) > 0 && (
              <View style={styles.countRow}>
                <Text style={[styles.countText, { color: theme.textSecondary }]}>
                  {categoryTotal || products.length} {(categoryTotal || products.length) === 1 ? 'product' : 'products'}
                </Text>
              </View>
            )}
            <SponsoredCategoryBlock key={`${channel}:${selected._id}`} channel={channel} categoryId={selected._id} ready={!productsLoading && !productsError} onShown={setSponsoredIds} onSettled={setSponsoredSettled} />
            {productsLoading || (!productsError && !sponsoredSettled) ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} style={{ width: columnWidth, height: 240 }} />)}</View>
              : productsError ? <View style={[styles.state, styles.compact, { borderColor: theme.border }]} accessibilityRole="alert"><Text style={{ color: theme.textSecondary }}>{productsError}</Text><Pressable onPress={retryProducts} style={[styles.stateBtn, { backgroundColor: theme.primary }]}><Text style={styles.stateBtnText}>Retry</Text></Pressable></View>
                : products.length === 0 ? (Object.values(attrs).some((v) => (Array.isArray(v) ? v.length : v))
                  // A filter is hiding the products, not an empty category.
                  ? <View style={[styles.state, styles.compact, { borderColor: theme.border }]}><Text style={{ fontWeight: '700' }}>No products match these filters</Text><Text style={{ color: theme.textSecondary, textAlign: 'center' }}>Try removing a filter.</Text><Pressable onPress={() => { setAttrs({}); setPage(1); }} accessibilityRole="button" style={{ marginTop: 8 }}><Text style={{ color: theme.primary, fontWeight: '700' }}>Clear filters</Text></Pressable></View>
                  : <View style={[styles.state, styles.compact, { borderColor: theme.border }]}><Text style={{ fontWeight: '700' }}>No available products</Text><Text style={{ color: theme.textSecondary, textAlign: 'center' }}>This category is active but currently has no published stock.</Text></View>) : null}
          </View>
        </View>}
        renderItem={({ item: product }) => {
          const discountPercent = product.mrp && product.mrp > product.price
            ? Math.round(((product.mrp - product.price) / product.mrp) * 100)
            : 0;
          const subtitle = product.unit || product.brandName || product.sellerName || null;
          return (
            <View style={[styles.resultCard, { width: columnWidth, maxWidth: columnWidth, borderColor: theme.border }]}>
              <View style={styles.resultImgContainer}>
                <Pressable onPress={() => setSelectedProduct(product)} accessibilityRole="button" accessibilityLabel={product.name} style={StyleSheet.absoluteFill}>
                  <View style={styles.resultImg}>
                    {product.images?.[0] ? (
                      <Image source={{ uri: mediaUrl(product.images[0]) }} style={StyleSheet.absoluteFill} contentFit="contain" />
                    ) : null}
                  </View>
                </Pressable>
                {discountPercent > 0 && (
                  <View style={[styles.discountBadge, { backgroundColor: theme.badge || '#16a34a' }]}>
                    <Text style={[styles.discountBadgeText, { color: theme.badgeText || '#fff' }]}>{discountPercent}% OFF</Text>
                  </View>
                )}
                <View style={styles.heartWrapper}>
                  <WishlistHeartButton productId={product._id} size={13} />
                </View>
              </View>
              <Pressable onPress={() => setSelectedProduct(product)} accessibilityRole="button" accessibilityLabel={product.name} style={styles.resultBody}>
                {subtitle ? (
                  <Text numberOfLines={1} style={[styles.resultSubtitle, { color: theme.textSecondary }]}>{subtitle}</Text>
                ) : null}
                <Text numberOfLines={2} style={[styles.resultName, { color: theme.textPrimary }]}>{product.name}</Text>
                <View style={styles.priceRow}>
                  <Text style={[styles.resultPrice, { color: theme.brandDeepBlue }]}>{formatCurrency(product.price)}</Text>
                  {product.mrp && product.mrp > product.price ? (
                    <Text style={[styles.resultMrp, { color: theme.textSecondary }]}>{formatCurrency(product.mrp)}</Text>
                  ) : null}
                </View>
              </Pressable>
              <Pressable onPress={() => addToCart(product)} style={[styles.resultAdd, { borderColor: theme.primary, backgroundColor: theme.highlight }]} accessibilityRole="button" accessibilityLabel={`Add ${product.name} to cart`}>
                <Text style={[styles.resultAddText, { color: theme.brandPrimaryDark }]}>+ ADD</Text>
              </Pressable>
            </View>
          );
        }}
        ListFooterComponent={!productsLoading && !productsError && totalPages > 1 ? (
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12 }}>
            <Pressable disabled={page <= 1} onPress={() => setPage((p) => Math.max(1, p - 1))} style={[styles.detailBack, { borderColor: theme.border, backgroundColor: theme.cardBackground, opacity: page <= 1 ? 0.45 : 1, paddingHorizontal: 14, width: 'auto' }]}>
              <Text style={{ fontWeight: '700', color: theme.textPrimary }}>Previous</Text>
            </Pressable>
            <Text style={{ fontSize: 12, fontWeight: '700', color: theme.textSecondary }}>Page {page} of {totalPages}</Text>
            <Pressable disabled={page >= totalPages} onPress={() => setPage((p) => Math.min(totalPages, p + 1))} style={[styles.detailBack, { borderColor: theme.border, backgroundColor: theme.cardBackground, opacity: page >= totalPages ? 0.45 : 1, paddingHorizontal: 14, width: 'auto' }]}>
              <Text style={{ fontWeight: '700', color: theme.textPrimary }}>Next</Text>
            </Pressable>
          </View>
        ) : null}
      />
    </CustomerPage>;
  }

  return <CustomerPage cartBar background={theme.pageBackground}>
    <FlatList
      data={loading || error ? [] : roots}
      keyExtractor={c => String(c._id)}
      numColumns={3}
      columnWrapperStyle={styles.categoryRow}
      contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: bottom, gap: 12 }}
      stickyHeaderIndices={[0]}
      keyboardShouldPersistTaps="handled"
      ListHeaderComponent={<View style={{ backgroundColor: theme.pageBackground, paddingTop: 16, paddingBottom: 12, gap: 11 }}>
        <View>
          <Text style={[styles.eyebrow, { color: theme.brandPrimaryDark }]}>BULKIMART CATALOGUE</Text>
          <Text style={[styles.title, { color: theme.brandDeepBlue }]}>Categories</Text>
          <Text style={{ marginTop: 5, color: theme.textSecondary, fontSize: 13 }}>Explore all categories</Text>
        </View>
        <View style={[styles.search, { borderColor: theme.border }]}>
          <SearchIcon size={19} color={theme.textSecondary} />
          <TextInput value={query} onChangeText={setQuery} placeholder="Find a category" placeholderTextColor="#94a3b8" accessibilityLabel="Find a category" style={[styles.searchInput, { color: theme.textPrimary }]} />
        </View>
        <View style={[styles.tabs, { borderColor: theme.border }]} accessibilityRole="tablist">
          {[['grocery', '⚡ Quick', 'quick'], ['ecommerce', 'ShopAll', 'shop-all']].map(([value, label, mode]) => {
            const active = channel === value;
            return <Pressable key={value} onPress={() => setActiveMode(mode)} accessibilityRole="tab" accessibilityState={{ selected: active }}
              style={[styles.tab, active && { backgroundColor: theme.highlight, borderWidth: 1, borderColor: alpha(theme.primary, 0.25) }]}>
              <Text style={{ fontSize: 12, fontWeight: '800', color: active ? theme.brandPrimaryDark : theme.textSecondary }}>{label}</Text>
            </Pressable>;
          })}
        </View>
      </View>}
      ListEmptyComponent={loading ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} style={{ width: categoryWidth, height: 128 }} />)}</View>
        : error ? <View style={[styles.state, { borderColor: theme.border }]} accessibilityRole="alert"><Text style={{ fontWeight: '700' }}>Categories could not be loaded</Text><Text style={{ color: theme.textSecondary }}>{error}</Text><Pressable onPress={retry} style={[styles.stateBtn, { backgroundColor: theme.primary }]}><Text style={styles.stateBtnText}>Try again</Text></Pressable></View>
          : <View style={[styles.state, { borderColor: theme.border }]}><Text style={{ fontWeight: '700' }}>{query ? 'No matching categories' : 'No categories are published yet'}</Text><Text style={{ color: theme.textSecondary, textAlign: 'center' }}>{query ? 'Try a different search.' : 'Active admin-managed categories will appear here.'}</Text></View>}
      renderItem={({ item: category }) => (
        <Pressable onPress={() => openCategory(category)} style={[styles.card, { width: categoryWidth, maxWidth: categoryWidth, borderColor: theme.border }]} accessibilityRole="button" accessibilityLabel={category.name}>
          <View style={[styles.art, { backgroundColor: '#f8fafc' }]}>
            <CategoryArtwork category={category} fit="contain" radius={12} />
          </View>
          <Text numberOfLines={2} style={[styles.cardName, { color: theme.textPrimary }]}>{category.name}</Text>
          <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 10.5, fontWeight: '600' }}>
            {category.children?.length ? `${category.children.length} subcategor${category.children.length === 1 ? 'y' : 'ies'}` : 'Browse'}
          </Text>
        </Pressable>
      )}
    />
  </CustomerPage>;
}

const styles = StyleSheet.create({
  eyebrow: { fontSize: 11, fontWeight: '900', letterSpacing: 1.1, marginBottom: 3 },
  title: { fontSize: 25, fontWeight: '700', lineHeight: 28 },
  search: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, borderWidth: 1, borderRadius: 12, backgroundColor: '#fff' },
  searchInput: { flex: 1, minWidth: 0, fontSize: 15 },
  tabs: { flexDirection: 'row', padding: 4, borderWidth: 1, borderRadius: 12, backgroundColor: '#fff' },
  tab: { flex: 1, minHeight: 38, paddingVertical: 7, paddingHorizontal: 12, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  columnWrapper: { gap: 12, justifyContent: 'flex-start' },
  categoryRow: { gap: 10, justifyContent: 'flex-start' },
  card: { alignItems: 'center', gap: 5, paddingVertical: 8, paddingHorizontal: 6, borderWidth: 1, borderRadius: 16, backgroundColor: '#fff', elevation: 2, shadowColor: '#000', shadowOpacity: 0.04, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } },
  art: { width: '100%', height: 64, borderRadius: 10, padding: 6, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#f1f5f9' },
  cardName: { fontSize: 12.5, fontWeight: '700', lineHeight: 16, textAlign: 'center' },
  state: { marginVertical: 48, padding: 28, alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 16, backgroundColor: '#fff' },
  compact: { marginVertical: 12, padding: 20 },
  stateBtn: { marginTop: 5, paddingVertical: 9, paddingHorizontal: 15, borderRadius: 9 },
  stateBtnText: { color: '#fff', fontWeight: '800' },
  detailHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 16, paddingHorizontal: 12, paddingBottom: 12, borderBottomWidth: 1 },
  detailBack: { width: 44, height: 44, borderWidth: 1, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  detailTitle: { fontSize: 22, fontWeight: '700', lineHeight: 26 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingVertical: 4, paddingLeft: 4, paddingRight: 14, borderWidth: 1, borderRadius: 999 },
  chipArt: { width: 34, height: 34, borderRadius: 17, overflow: 'hidden', backgroundColor: '#f8fafc' },
  results: { marginTop: 14, paddingTop: 14, borderTopWidth: 1, marginBottom: 4 },
  countRow: { marginBottom: 10 },
  countText: { fontSize: 12.5, fontWeight: '600' },
  resultCard: { padding: 10, borderWidth: 1, borderRadius: 16, backgroundColor: '#fff', elevation: 2, shadowColor: '#000', shadowOpacity: 0.04, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, justifyContent: 'space-between' },
  resultImgContainer: { width: '100%', aspectRatio: 1, position: 'relative', marginBottom: 8 },
  resultImg: { width: '100%', height: '100%', borderRadius: 12, overflow: 'hidden', backgroundColor: '#ffffff', alignItems: 'center', justifyContent: 'center' },
  heartWrapper: { position: 'absolute', top: 6, right: 6, width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(255,255,255,0.92)', alignItems: 'center', justifyContent: 'center', elevation: 2, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 3, shadowOffset: { width: 0, height: 1 } },
  discountBadge: { position: 'absolute', top: 6, left: 6, paddingVertical: 2, paddingHorizontal: 6, borderRadius: 4, elevation: 1 },
  discountBadgeText: { fontSize: 9.5, fontWeight: '800' },
  resultBody: { flex: 1, minHeight: 68 },
  resultSubtitle: { fontSize: 11, fontWeight: '600', marginBottom: 2 },
  resultName: { fontSize: 13, lineHeight: 17, fontWeight: '700', minHeight: 34, marginBottom: 4 },
  priceRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6, marginTop: 'auto' },
  resultPrice: { fontSize: 15, fontWeight: '900' },
  resultMrp: { fontSize: 11.5, textDecorationLine: 'line-through', fontWeight: '500' },
  resultAdd: { marginTop: 8, paddingVertical: 8, paddingHorizontal: 12, borderWidth: 1, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  resultAddText: { fontWeight: '900', fontSize: 12, letterSpacing: 0.5 },
});
