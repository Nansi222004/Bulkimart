import React, { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from './AppText';
import AppButton from './AppButton';
import { colors, radius, spacing, type } from '../theme';
import { formatIsoToDmy, todayIso } from '../utils/dateFormat';

/**
 * Pure-JS month-grid calendar picker (no native dependency, no gradle changes).
 * Displays DD-MM-YYYY; exchanges strict YYYY-MM-DD with `value` and `onChange`.
 */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const pad = (n) => String(n).padStart(2, '0');
const daysIn = (year, month) => new Date(year, month + 1, 0).getDate();
const parse = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  return m ? { y: Number(m[1]), m: Number(m[2]) - 1, d: Number(m[3]) } : null;
};
const toIso = ({ y, m, d }) => `${y}-${pad(m + 1)}-${pad(d)}`;
export const formatPickedDate = (s) => formatIsoToDmy(s);

function buildWeeks(year, month) {
  const firstDow = new Date(year, month, 1).getDay();
  const total = daysIn(year, month);
  const cells = [];
  for (let i = 0; i < firstDow; i += 1) cells.push(null);
  for (let d = 1; d <= total; d += 1) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

export default function DatePickerField({
  label,
  value,
  onChange,
  minDate,
  maxDate,
  required,
  hint,
  error,
  placeholder = 'DD-MM-YYYY',
  disabled,
  allowClear = false,
}) {
  const min = parse(minDate) || { y: 1920, m: 0, d: 1 };
  const max = parse(maxDate) || { y: new Date().getFullYear() + 40, m: 11, d: 31 };
  const minIso = toIso(min);
  const maxIso = toIso(max);
  const today = todayIso();

  const [open, setOpen] = useState(false);
  const [view, setView] = useState({ y: new Date().getFullYear(), m: new Date().getMonth() });
  const [yearMode, setYearMode] = useState(false);

  const years = useMemo(() => {
    const arr = [];
    for (let y = max.y; y >= min.y; y -= 1) arr.push(y);
    return arr;
  }, [min.y, max.y]);

  const start = () => {
    const base = parse(value) || parse(today) || min;
    const baseIso = toIso(base);
    const clamped = baseIso < minIso ? min : baseIso > maxIso ? max : base;
    setView({ y: clamped.y, m: clamped.m });
    setYearMode(false);
    setOpen(true);
  };

  const canPrev = view.y > min.y || (view.y === min.y && view.m > min.m);
  const canNext = view.y < max.y || (view.y === max.y && view.m < max.m);
  const shiftMonth = (delta) => {
    let m = view.m + delta;
    let y = view.y;
    if (m < 0) { m = 11; y -= 1; }
    if (m > 11) { m = 0; y += 1; }
    if (y < min.y || (y === min.y && m < min.m)) return;
    if (y > max.y || (y === max.y && m > max.m)) return;
    setView({ y, m });
  };

  const weeks = useMemo(() => buildWeeks(view.y, view.m), [view.y, view.m]);
  const display = formatPickedDate(value);

  return (
    <View style={styles.wrap}>
      {label ? <Text style={type.label}>{label}{required ? ' *' : ''}</Text> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label || 'Date'}: ${display || 'not chosen'}`}
        disabled={disabled}
        onPress={start}
        style={[styles.field, error && styles.fieldError, disabled && styles.disabled]}
      >
        <Text style={[styles.value, !display && styles.placeholder]} numberOfLines={1}>{display || placeholder}</Text>
        <Text style={styles.icon}>📅</Text>
      </Pressable>
      {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : hint ? <Text style={type.small}>{hint}</Text> : null}

      <Modal transparent visible={open} animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)} accessibilityLabel="Close calendar" />
        <View style={styles.card}>
          <View style={styles.header}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Previous month"
              disabled={!canPrev || yearMode}
              onPress={() => shiftMonth(-1)}
              style={[styles.navBtn, (!canPrev || yearMode) && styles.navDisabled]}
            >
              <Text style={styles.navText}>‹</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Toggle year selector"
              onPress={() => setYearMode((v) => !v)}
              style={styles.monthToggle}
            >
              <Text style={styles.monthTitle}>{MONTHS[view.m]} {view.y} ▾</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Next month"
              disabled={!canNext || yearMode}
              onPress={() => shiftMonth(1)}
              style={[styles.navBtn, (!canNext || yearMode) && styles.navDisabled]}
            >
              <Text style={styles.navText}>›</Text>
            </Pressable>
          </View>

          {yearMode ? (
            <View style={styles.jumpWrap}>
              <View style={styles.monthGrid}>
                {SHORT_MONTHS.map((name, idx) => {
                  const active = idx === view.m;
                  return (
                    <Pressable
                      key={name}
                      onPress={() => { setView((v) => ({ ...v, m: idx })); setYearMode(false); }}
                      style={[styles.monthChip, active && styles.chipActive]}
                    >
                      <Text style={[styles.chipText, active && styles.chipTextActive]}>{name}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <ScrollView style={styles.yearList} contentContainerStyle={styles.yearGrid} nestedScrollEnabled>
                {years.map((y) => {
                  const active = y === view.y;
                  return (
                    <Pressable
                      key={y}
                      onPress={() => { setView((v) => ({ ...v, y })); setYearMode(false); }}
                      style={[styles.yearChip, active && styles.chipActive]}
                    >
                      <Text style={[styles.chipText, active && styles.chipTextActive]}>{y}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          ) : (
            <>
              <View style={styles.weekRow}>
                {WEEKDAYS.map((w) => <Text key={w} style={styles.weekday}>{w}</Text>)}
              </View>
              <View style={styles.grid}>
                {weeks.map((week, wi) => (
                  <View key={wi} style={styles.weekRow}>
                    {week.map((day, di) => {
                      if (!day) return <View key={di} style={styles.dayCell} />;
                      const cellIso = toIso({ y: view.y, m: view.m, d: day });
                      const disallowed = cellIso < minIso || cellIso > maxIso;
                      const selected = cellIso === value;
                      const isToday = cellIso === today;
                      return (
                        <Pressable
                          key={di}
                          disabled={disallowed}
                          accessibilityRole="button"
                          accessibilityLabel={formatIsoToDmy(cellIso)}
                          accessibilityState={{ selected, disabled: disallowed }}
                          onPress={() => { onChange(cellIso); setOpen(false); }}
                          style={[
                            styles.dayCell,
                            isToday && !selected && styles.dayToday,
                            selected && styles.daySelected,
                          ]}
                        >
                          <Text style={[
                            styles.dayText,
                            disallowed && styles.dayDisabled,
                            selected && styles.dayTextSelected,
                          ]}>{day}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ))}
              </View>
            </>
          )}

          <View style={styles.footer}>
            {allowClear && value ? (
              <AppButton title="Clear" variant="outline" style={styles.flex} onPress={() => { onChange(''); setOpen(false); }} />
            ) : null}
            <AppButton title="Close" variant="outline" style={styles.flex} onPress={() => setOpen(false)} />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.xs, marginBottom: spacing.sm },
  field: { minHeight: 48, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: spacing.md, flexDirection: 'row', alignItems: 'center', backgroundColor: colors.white },
  fieldError: { borderColor: colors.error },
  disabled: { opacity: 0.55, backgroundColor: colors.surface },
  value: { flex: 1, fontSize: 15, color: colors.text },
  placeholder: { color: colors.textSecondary },
  icon: { fontSize: 18 },
  error: { fontSize: 13, color: colors.error },
  backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)' },
  card: { position: 'absolute', left: 16, right: 16, top: '18%', backgroundColor: colors.white, borderRadius: radius.lg, padding: spacing.lg, gap: spacing.sm, maxHeight: '72%', elevation: 8 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 },
  navBtn: { width: 40, height: 40, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  navDisabled: { opacity: 0.35 },
  navText: { fontSize: 22, fontWeight: '700', color: colors.text },
  monthToggle: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.sm, backgroundColor: colors.surface },
  monthTitle: { fontSize: 16, fontWeight: '800', color: colors.deepBlue },
  weekRow: { flexDirection: 'row', justifyContent: 'space-between' },
  weekday: { flex: 1, textAlign: 'center', fontSize: 12, fontWeight: '700', color: colors.textSecondary, paddingVertical: 4 },
  grid: { gap: 4 },
  dayCell: { flex: 1, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm, margin: 1 },
  dayToday: { borderWidth: 1.5, borderColor: colors.primary },
  daySelected: { backgroundColor: colors.primaryDark },
  dayText: { fontSize: 14, fontWeight: '600', color: colors.text },
  dayTextSelected: { color: colors.white, fontWeight: '800' },
  dayDisabled: { color: '#cbd5e1' },
  jumpWrap: { gap: spacing.sm },
  monthGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  monthChip: { width: '23%', paddingVertical: 8, alignItems: 'center', borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border },
  yearList: { maxHeight: 180 },
  yearGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  yearChip: { width: '23%', paddingVertical: 8, alignItems: 'center', borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border },
  chipActive: { backgroundColor: colors.aquaLight, borderColor: colors.primaryDark },
  chipText: { fontSize: 13, fontWeight: '600', color: colors.text },
  chipTextActive: { color: colors.deepBlue, fontWeight: '800' },
  footer: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  flex: { flex: 1 },
});
