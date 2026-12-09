import React, { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from './AppText';
import AppButton from './AppButton';
import { colors, radius, spacing, type } from '../theme';

/**
 * A date field that opens a day / month / year picker instead of the keyboard (QA #53: typing a licence expiry
 * hid the field behind the keyboard and invited format mistakes). Pure JS, so no new native dependency.
 * value / onChange use 'YYYY-MM-DD'. minDate / maxDate ('YYYY-MM-DD') limit what can be chosen.
 */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');
const daysIn = (year, month) => new Date(year, month + 1, 0).getDate();
const parse = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  return m ? { y: Number(m[1]), m: Number(m[2]) - 1, d: Number(m[3]) } : null;
};
const iso = ({ y, m, d }) => `${y}-${pad(m + 1)}-${pad(d)}`;
export const formatPickedDate = (s) => { const p = parse(s); return p ? `${p.d} ${MONTHS[p.m]} ${p.y}` : ''; };

export default function DatePickerField({ label, value, onChange, minDate, maxDate, required, hint, error, placeholder = 'Choose a date', disabled }) {
  const min = parse(minDate) || { y: 1950, m: 0, d: 1 };
  const max = parse(maxDate) || { y: new Date().getFullYear() + 40, m: 11, d: 31 };
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(null);
  const years = useMemo(() => Array.from({ length: max.y - min.y + 1 }, (_, i) => min.y + i), [min.y, max.y]);

  const clamp = (p) => {
    const d = Math.min(p.d, daysIn(p.y, p.m));
    const v = iso({ ...p, d });
    if (v < iso(min)) return { ...min };
    if (v > iso(max)) return { ...max };
    return { ...p, d };
  };
  const start = () => { setDraft(clamp(parse(value) || { ...min })); setOpen(true); };
  const pick = (part, n) => setDraft((p) => clamp({ ...p, [part]: n }));
  const allowed = (p) => { const v = iso(p); return v >= iso(min) && v <= iso(max); };

  return (
    <View style={styles.wrap}>
      {label ? <Text style={type.label}>{label}{required ? ' *' : ''}</Text> : null}
      <Pressable accessibilityRole="button" accessibilityLabel={`${label || 'Date'}: ${formatPickedDate(value) || 'not chosen'}`} disabled={disabled}
        onPress={start} style={[styles.field, error && styles.fieldError]}>
        <Text style={[styles.value, !value && styles.placeholder]} numberOfLines={1}>{formatPickedDate(value) || placeholder}</Text>
        <Text style={styles.icon}>📅</Text>
      </Pressable>
      {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : hint ? <Text style={type.small}>{hint}</Text> : null}

      <Modal transparent visible={open} animationType="slide" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)} accessibilityLabel="Close date picker" />
        {draft ? <View style={styles.sheet}>
          <Text style={type.title}>{label || 'Choose a date'}</Text>
          <Text style={styles.preview}>{formatPickedDate(iso(draft))}</Text>
          <View style={styles.columns}>
            <Column title="Day" items={Array.from({ length: daysIn(draft.y, draft.m) }, (_, i) => i + 1)} selected={draft.d}
              label={(n) => String(n)} enabled={(n) => allowed({ ...draft, d: n })} onPick={(n) => pick('d', n)} />
            <Column title="Month" items={MONTHS.map((_, i) => i)} selected={draft.m} label={(n) => MONTHS[n]}
              enabled={(n) => allowed({ ...draft, m: n, d: Math.min(draft.d, daysIn(draft.y, n)) }) || allowed({ ...draft, m: n, d: 1 })} onPick={(n) => pick('m', n)} />
            <Column title="Year" items={years} selected={draft.y} label={(n) => String(n)} enabled={() => true} onPick={(n) => pick('y', n)} />
          </View>
          <View style={styles.row}>
            <AppButton title="Cancel" variant="outline" style={styles.flex} onPress={() => setOpen(false)} />
            <AppButton title="Done" style={styles.flex} onPress={() => { onChange(iso(draft)); setOpen(false); }} />
          </View>
        </View> : null}
      </Modal>
    </View>
  );
}

function Column({ title, items, selected, label, enabled, onPick }) {
  const index = Math.max(0, items.indexOf(selected));
  return (
    <View style={styles.column}>
      <Text style={styles.columnTitle}>{title}</Text>
      <ScrollView style={styles.list} contentOffset={{ x: 0, y: Math.max(0, index - 2) * ROW }} nestedScrollEnabled>
        {items.map((n) => {
          const active = n === selected, ok = enabled(n);
          return (
            <Pressable key={n} disabled={!ok} onPress={() => onPick(n)} accessibilityRole="radio" accessibilityState={{ selected: active, disabled: !ok }}
              style={[styles.item, active && styles.itemActive]}>
              <Text style={[styles.itemText, active && styles.itemTextActive, !ok && styles.itemDisabled]}>{label(n)}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const ROW = 44;
const styles = StyleSheet.create({
  wrap: { gap: spacing.xs, marginBottom: spacing.sm },
  field: { minHeight: 48, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: spacing.md, flexDirection: 'row', alignItems: 'center', backgroundColor: colors.white },
  fieldError: { borderColor: colors.error },
  value: { flex: 1, fontSize: 16, color: colors.text },
  placeholder: { color: colors.textSecondary },
  icon: { fontSize: 18 },
  error: { fontSize: 13, color: colors.error },
  backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)' },
  sheet: { backgroundColor: colors.white, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: spacing.lg, gap: spacing.sm },
  preview: { fontSize: 18, fontWeight: '800', color: colors.primaryDark },
  columns: { flexDirection: 'row', gap: spacing.sm },
  column: { flex: 1 },
  columnTitle: { fontSize: 12, fontWeight: '700', color: colors.textSecondary, textAlign: 'center', marginBottom: 4 },
  list: { height: ROW * 5, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md },
  item: { height: ROW, justifyContent: 'center', alignItems: 'center' },
  itemActive: { backgroundColor: colors.aquaLight },
  itemText: { fontSize: 16, color: colors.text },
  itemTextActive: { fontWeight: '800', color: colors.deepBlue },
  itemDisabled: { color: colors.border },
  row: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  flex: { flex: 1 },
});
