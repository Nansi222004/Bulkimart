import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, ToastAndroid, View } from 'react-native';
import { Text } from '../../components/AppText';
import { v4 as uuidv4 } from 'uuid';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import AppInput from '../../components/AppInput';
import AppButton from '../../components/AppButton';
import ChipRow from '../../components/ChipRow';
import OptionPicker from '../../components/OptionPicker';
import DatePickerField from '../../components/DatePickerField';
import TimePickerField from '../../components/TimePickerField';
import { todayIso } from '../../utils/dateFormat';
import { InlineNotice, LoadingView } from '../../components/StateViews';
import { createCampaign, listAdvertisingPackages, listAdvertisingProducts, updateCampaign } from '../../services/advertising.api';
import { getCategoryTree } from '../../services/product.api';

const STOREFRONT_TYPE = { ECOMMERCE: 'ecommerce', QUICK: 'grocery' };
// Every switched-on category of a storefront (the tree leaves out children of switched-off parents).
const flattenTree = (nodes, parent = null) => (nodes || []).flatMap((n) => [
  { value: String(n._id), label: parent ? `${parent} › ${n.name}` : n.name },
  ...flattenTree(n.children, parent ? `${parent} › ${n.name}` : n.name),
]);
import { MODULE_LABEL, adMoney, istToIso, isoToIstParts } from '../../utils/advertising';
import { colors, radius, spacing, type } from '../../theme';
import { showAlert } from '../../components/AppDialog';

// Create or edit a sponsored-category campaign draft (CampaignBuilder.jsx). The server re-validates
// products, category, package limits and the start date; the app only pre-checks the same rules.
export default function CampaignBuilderScreen({ route, navigation }) {
  const existing = route.params?.campaign || null;
  const start = isoToIstParts(existing?.requestedStartAt);
  const [module, setModule] = useState(existing?.module || 'ECOMMERCE');
  const [name, setName] = useState(existing?.name || '');
  const [packageId, setPackageId] = useState(existing?.packageId ? String(existing.packageId) : '');
  const [selected, setSelected] = useState(() => (existing?.products || []).map((p) => String(p.id)));
  // productId -> variantId. The server needs the variant (size, colour…) of every product that has variants;
  // without it a new campaign was refused (409, shown as "changed elsewhere").
  const [variantOf, setVariantOf] = useState(() => Object.fromEntries((existing?.items || []).filter((i) => i.variantId).map((i) => [String(i.productId), String(i.variantId)])));
  const [categoryId, setCategoryId] = useState(existing?.category?.id ? String(existing.category.id) : '');
  const [date, setDate] = useState(start.date);
  const [time, setTime] = useState(start.time || '09:00');
  const [packages, setPackages] = useState(null);
  const [products, setProducts] = useState(null);
  const [search, setSearch] = useState('');
  // Picked products stay known after a search or filter replaces the list, so the Sponsored category
  // picker keeps its choices instead of going blank.
  const [picked, setPicked] = useState({});
  const [filter, setFilter] = useState('');
  const [filterOptions, setFilterOptions] = useState([]);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const requestKey = useRef(`seller-ad-${uuidv4()}`); // retried saves return the same draft
  useEffect(() => { navigation.setOptions({ title: existing ? 'Edit campaign' : 'New campaign' }); }, [navigation, existing]);

  const loadProducts = useCallback(async (q) => {
    setLoadError('');
    try { setProducts(await listAdvertisingProducts(module, q, filter)); } catch (e) { setProducts([]); setLoadError(e.message || 'Could not load your products'); }
  }, [module, filter]);
  useEffect(() => { listAdvertisingPackages().then(setPackages).catch((e) => { setPackages([]); setLoadError(e.message); }); }, []);
  useEffect(() => { setProducts(null); loadProducts(search.trim()); }, [loadProducts]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let alive = true;
    setFilterOptions([]);
    getCategoryTree(STOREFRONT_TYPE[module]).then((tree) => alive && setFilterOptions(flattenTree(tree))).catch(() => {});
    return () => { alive = false; };
  }, [module]);
  useEffect(() => {
    const fresh = (products || []).filter((p) => selected.includes(String(p.id)));
    if (fresh.length) setPicked((current) => ({ ...current, ...Object.fromEntries(fresh.map((p) => [String(p.id), p])) }));
  }, [products, selected]);

  // Products already in a draft (or saved without a variant) get their first in-stock variant once the list loads.
  useEffect(() => {
    const missing = (products || []).filter((p) => selected.includes(String(p.id)) && !variantOf[String(p.id)])
      .map((p) => [String(p.id), (p.variants || []).find((v) => v.id && v.stock > 0)]).filter(([, v]) => v);
    if (missing.length) setVariantOf((current) => ({ ...current, ...Object.fromEntries(missing.map(([id, v]) => [id, String(v.id)])) }));
  }, [products, selected, variantOf]);

  const modulePackages = useMemo(() => (packages || []).filter((p) => p.module === module), [packages, module]);
  const pkg = modulePackages.find((p) => String(p.id) === packageId) || null;
  const chosen = useMemo(() => selected.map((id) => picked[id] || (products || []).find((p) => String(p.id) === id)).filter(Boolean), [products, selected, picked]);
  const allKnown = chosen.length === selected.length;
  // Categories every selected product can advertise in (server-provided adCategories).
  // Keep every shared category visible in the Sponsored category picker even when a package
  // targets a parent category (or restricts categories) so the picker never goes blank or hidden.
  const categoryOptions = useMemo(() => {
    const option = (c) => ({ value: String(c.id), parentId: c.parentId ? String(c.parentId) : null, label: c.parentName ? `${c.parentName} › ${c.name}` : c.name });
    let common = chosen.length ? (chosen[0].adCategories || []) : [];
    for (const p of chosen.slice(1)) { const ids = new Set((p.adCategories || []).map((c) => String(c.id))); common = common.filter((c) => ids.has(String(c.id))); }
    const list = common.map(option);
    // An edited campaign keeps its saved category while some of its products are not in the list yet.
    const saved = existing?.category?.id ? option(existing.category) : null;
    if (saved && !allKnown && !list.some((o) => o.value === saved.value) && chosen.every((p) => (p.adCategories || []).some((c) => String(c.id) === saved.value))) list.unshift(saved);
    return list;
  }, [chosen, allKnown, existing]);
  const selectedCategoryOption = categoryOptions.find((o) => o.value === categoryId) || null;
  const packageSupportsCategory = !pkg?.categories?.length || !selectedCategoryOption || (() => {
    const allowed = new Set(pkg.categories.map(String));
    return allowed.has(selectedCategoryOption.value) || (selectedCategoryOption.parentId && allowed.has(selectedCategoryOption.parentId));
  })();
  // A choice that no longer fits the picked products is cleared; one that is the only fit, or the
  // category chosen in the product filter, is picked for the seller.
  useEffect(() => {
    if (categoryId && !categoryOptions.some((o) => o.value === categoryId)) { setCategoryId(''); return; }
    if (!categoryId && categoryOptions.length) {
      const auto = categoryOptions.length === 1 ? categoryOptions[0].value : categoryOptions.find((o) => o.value === filter)?.value;
      if (auto) setCategoryId(auto);
    }
  }, [categoryOptions, categoryId, filter]);

  const toggle = (p) => {
    if (!p.eligible) return;
    const id = String(p.id);
    if (selected.includes(id)) { setSelected(selected.filter((x) => x !== id)); return; }
    setPicked((current) => ({ ...current, [id]: p }));
    const firstInStock = (p.variants || []).find((v) => v.id && v.stock > 0);
    const max = pkg?.maxProducts || 20;
    if (selected.length >= max) { showAlert('Products', `This package allows up to ${max} ${max === 1 ? 'product' : 'products'} per ad.`); return; }
    if (firstInStock && !variantOf[id]) setVariantOf({ ...variantOf, [id]: String(firstInStock.id) });
    setSelected([...selected, id]);
  };

  const save = async () => {
    setError('');
    const iso = istToIso(date, time);
    const issues = [
      !name.trim() && 'Enter a campaign name.',
      !pkg && 'Choose an advertising package.',
      !selected.length && 'Select at least one product.',
      !categoryId && 'Choose the category to sponsor.',
      !packageSupportsCategory && 'The selected package does not cover this category. Choose another package or category.',
      !iso && 'Choose a start date and time (IST).',
      iso && new Date(iso) <= new Date() && 'Choose a start date and time in the future.',
    ].filter(Boolean);
    if (issues.length) { setError(issues.join('\n')); return; }
    const input = { name: name.trim(), packageId, categoryId, items: selected.map((productId) => ({ productId, ...(variantOf[productId] ? { variantId: variantOf[productId] } : {}) })), requestedStartAt: iso };
    setBusy(true);
    try {
      const body = existing
        ? await updateCampaign(existing.id, { ...input, version: existing.version })
        : await createCampaign({ ...input, module, requestKey: requestKey.current });
      ToastAndroid.show(existing ? 'Campaign saved' : 'Draft created', ToastAndroid.SHORT);
      const id = body?.data?.id || existing?.id;
      if (id) navigation.replace('CampaignDetail', { id, title: input.name }); else navigation.goBack();
    } catch (e) {
      // The server says why (out of stock, wrong category…). Only an edit can clash with a change made elsewhere.
      const changed = existing && e.status === 409 && /changed/i.test(e.message || '');
      setError(changed ? 'This campaign changed elsewhere. Go back and open it again.' : e.message || 'Could not save the campaign');
    }
    finally { setBusy(false); }
  };

  if (!packages) return <LoadingView message="Loading advertising packages…" />;

  return (
    <Screen>
      <Card title="Campaign">
        <AppInput label="Campaign name" required maxLength={200} value={name} editable={!busy} onChangeText={setName} />
        {existing ? <Text style={type.small}>Storefront: {MODULE_LABEL[module]}</Text> : (
          <ChipRow value={module} accessibilityLabel="Storefront" options={[{ value: 'ECOMMERCE', label: 'Shop All' }, { value: 'QUICK', label: 'Quick Commerce' }]}
            onChange={(m) => { setModule(m); setPackageId(''); setSelected([]); setPicked({}); setCategoryId(''); setFilter(''); }} />
        )}
      </Card>

      <Card title="Package">
        {modulePackages.length ? modulePackages.map((p) => {
          const active = String(p.id) === packageId;
          return (
            <Pressable key={p.id} accessibilityRole="radio" accessibilityState={{ checked: active }} disabled={busy} onPress={() => setPackageId(String(p.id))}
              style={[styles.option, active && styles.optionOn]}>
              <Text style={type.label}>{p.name}</Text>
              <Text style={type.small}>{p.durationDays} days · up to {p.maxProducts} products · {p.billingQuote ? `${adMoney(p.billingQuote.totalPaise)} incl. GST` : adMoney(p.amountPaise)}</Text>
              {p.description ? <Text style={type.small}>{p.description}</Text> : null}
            </Pressable>
          );
        }) : <InlineNotice tone="warning">No advertising packages are available for {MODULE_LABEL[module]} right now.</InlineNotice>}
        <Text style={type.small}>Run dates and any refund follow the package rules set by Bulkimart.</Text>
      </Card>

      <Card title={`Products (${selected.length}${pkg ? `/${pkg.maxProducts}` : ''})`}>
        <View style={styles.searchRow}>
          <AppInput style={styles.flex} placeholder="Search name or SKU" value={search} onChangeText={setSearch} returnKeyType="search" onSubmitEditing={() => loadProducts(search.trim())} />
          <AppButton small variant="outline" title="Search" onPress={() => loadProducts(search.trim())} />
        </View>
        <OptionPicker label="Show products from" value={filter} placeholder="All categories" disabled={busy}
          options={[{ value: '', label: 'All categories' }, ...filterOptions]} onChange={setFilter} />
        {loadError ? <InlineNotice tone="error">{loadError}</InlineNotice> : null}
        {products && !products.length && !loadError ? <Text style={type.small}>No products found{filter ? ' in this category' : ''} in {MODULE_LABEL[module]}.</Text> : null}
        {!products ? <Text style={type.small}>Loading products…</Text> : products.map((p) => {
          const id = String(p.id);
          const on = selected.includes(id);
          const choices = (p.variants || []).filter((v) => v.id);
          return (
            <View key={p.id} style={styles.productWrap}>
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: on, disabled: !p.eligible }} onPress={() => toggle(p)}
                style={[styles.product, on && styles.optionOn, !p.eligible && styles.disabled]}>
                {p.image ? <Image source={{ uri: p.image }} style={styles.thumb} /> : <View style={styles.thumb} />}
                <View style={styles.flex}>
                  <Text style={type.label} numberOfLines={2}>{p.name}</Text>
                  <Text style={type.small}>{p.eligible ? (p.sku || '') : p.reason}</Text>
                </View>
                <Text style={styles.check}>{on ? '✓' : ''}</Text>
              </Pressable>
              {/* Which variant the ad shows (the same choice as the seller website). */}
              {on && choices.length > 1 ? (
                <View style={styles.variants}>
                  <Text style={type.small}>Variant to advertise</Text>
                  <View style={styles.variantRow}>
                    {choices.map((v) => {
                      const isPicked = variantOf[id] === String(v.id);
                      const out = !(v.stock > 0);
                      return (
                        <Pressable key={v.id} accessibilityRole="radio" accessibilityState={{ checked: isPicked, disabled: out }} disabled={out}
                          onPress={() => setVariantOf({ ...variantOf, [id]: String(v.id) })} style={[styles.variant, isPicked && styles.optionOn, out && styles.disabled]}>
                          <Text style={[type.small, isPicked && styles.variantOn]}>{v.name || 'Variant'}{out ? ' · out of stock' : ''}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}
            </View>
          );
        })}
      </Card>

      <Card title="Category and start">
        <OptionPicker label="Sponsored category" required value={categoryId} options={categoryOptions} disabled={busy || !categoryOptions.length}
          placeholder={selected.length ? (categoryOptions.length ? 'Choose a category' : 'The selected products share no category') : 'Select products first'} onChange={setCategoryId} />
        {selected.length > 1 && allKnown && !categoryOptions.length ? <InlineNotice tone="warning">One campaign shows products from one category. Keep only products from the same category, or make a separate campaign for each category.</InlineNotice> : null}
        {!packageSupportsCategory ? <InlineNotice tone="warning">The chosen package does not cover this category. Pick a package that covers it or choose its parent category.</InlineNotice> : null}
        <View style={styles.searchRow}>
          <DatePickerField style={styles.flex} label="Start date (IST)" value={date} minDate={todayIso()} disabled={busy} onChange={setDate} required />
          <TimePickerField style={styles.flex} label="Start time (IST)" value={time} disabled={busy} onChange={setTime} required />
        </View>
        <Text style={type.small}>This is the start you request. Bulkimart sets the actual run after approval and payment.</Text>
      </Card>

      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
      <AppButton title={existing ? 'Save changes' : 'Save draft'} variant="accent" loading={busy} onPress={save} />
      <Text style={type.small}>Saving keeps the campaign as a draft. Submit it for review from the campaign screen.</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  option: { borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: 2 },
  optionOn: { borderColor: colors.primaryDark, backgroundColor: colors.aquaLight },
  disabled: { opacity: 0.5 },
  product: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.sm },
  productWrap: { gap: spacing.xs },
  variants: { gap: spacing.xs, paddingLeft: spacing.sm },
  variantRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  variant: { borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.pill, paddingVertical: 6, paddingHorizontal: spacing.md },
  variantOn: { color: colors.primaryDark, fontWeight: '700' },
  thumb: { width: 44, height: 44, borderRadius: radius.sm, backgroundColor: colors.surface },
  flex: { flex: 1 },
  check: { width: 20, fontWeight: '900', color: colors.primaryDark },
  searchRow: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-end' },
});
