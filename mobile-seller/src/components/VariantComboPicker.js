import React, { useState } from 'react';
import { Pressable, StyleSheet, ToastAndroid, View } from 'react-native';
import { Text } from './AppText';
import AppInput from './AppInput';
import AppButton from './AppButton';
import CategoryField from './CategoryField';
import { InlineNotice } from './StateViews';
import { addVariantCombos, comboFields } from '../utils/variantCombos';
import { colors, radius, spacing, type } from '../theme';

/** Tick several sizes (and colours) and add them all as variants in one go. Shown when the category has such lists. */
export default function VariantComboPicker({ fields, variants, onChange, disabled, stockLocked }) {
  const lists = comboFields(fields);
  const [picks, setPicks] = useState({});
  const [base, setBase] = useState({ price: '', mrp: '', stock: '' });
  const [error, setError] = useState('');
  if (!lists.length) return null;
  const names = lists.map((f) => f.label.toLowerCase()).join(' and ');
  const count = lists.reduce((n, f) => n * (picks[f.code]?.length || 1), lists.some((f) => picks[f.code]?.length) ? 1 : 0);
  const setPick = (code, list) => { setError(''); setPicks((p) => ({ ...p, [code]: list })); };
  const setPrice = (key, rx) => (t) => setBase((b) => ({ ...b, [key]: t.replace(rx, '') }));
  const add = () => {
    const result = addVariantCombos(variants, fields, picks, base);
    setError(result.error);
    if (result.error) return;
    onChange(result.variants);
    setPicks({});
    ToastAndroid.show(`${result.added} variant${result.added === 1 ? '' : 's'} added${result.skipped ? `, ${result.skipped} already there` : ''}.`, ToastAndroid.LONG);
  };
  return (
    <View style={styles.box}>
      <Text style={type.label}>Add many at once</Text>
      <Text style={type.small}>Tick every {names} you sell. One variant is made for each combination; you can change its price and stock below.</Text>
      {lists.map((f) => {
        const all = f.options.length === (picks[f.code]?.length || 0);
        return (
          <View key={f.code} style={styles.field}>
            <CategoryField field={{ ...f, fieldType: 'multiselect', helpText: '' }} value={picks[f.code] || []} disabled={disabled} onChange={(list) => setPick(f.code, list)} />
            <Pressable accessibilityRole="button" disabled={disabled} style={styles.all} onPress={() => setPick(f.code, all ? [] : f.options.map((o) => o.value))}>
              <Text style={styles.link}>{all ? 'Clear' : 'Select all'}</Text>
            </Pressable>
          </View>
        );
      })}
      <View style={styles.row}>
        <AppInput style={styles.cell} label="Price (₹)" keyboardType="decimal-pad" value={base.price} editable={!disabled} onChangeText={setPrice('price', /[^0-9.]/g)} />
        <AppInput style={styles.cell} label="MRP (₹)" keyboardType="decimal-pad" value={base.mrp} editable={!disabled} onChangeText={setPrice('mrp', /[^0-9.]/g)} />
        {stockLocked ? null : <AppInput style={styles.cell} label="Stock" keyboardType="number-pad" value={base.stock} editable={!disabled} onChangeText={setPrice('stock', /\D/g)} />}
      </View>
      <Text style={type.small}>Used for each new variant. Left empty, they are copied from Variant 1.</Text>
      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
      <AppButton title={count ? `Add ${count} variant${count === 1 ? '' : 's'}` : 'Add variants'} variant="outline" disabled={disabled || !count} onPress={add} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm },
  field: { gap: 2 },
  all: { minHeight: 36, justifyContent: 'center', alignSelf: 'flex-start' },
  link: { color: colors.primaryDark, fontWeight: '700', fontSize: 13 },
  row: { flexDirection: 'row', gap: spacing.sm },
  cell: { flex: 1 },
});
