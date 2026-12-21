// Pure-JS month-grid calendar picker for mobile-user (no native module, no gradle changes).
// Displays DD-MM-YYYY; emits strict 'YYYY-MM-DD' (or '' if cleared) for the backend API.
import React, { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useAppTheme } from '../theme/ThemeContext';
import { Text } from './ui';
import { formatIsoToDmy, todayIso } from '../utils/dateFormat';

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

/**
 * `pastOnly` (e.g. date of birth) limits dates to today and earlier.
 */
export default function DateField({ value, onChange, disabled, pastOnly = false, minDate, maxDate, placeholder = 'DD-MM-YYYY', allowClear = false }) {
  const theme = useAppTheme();
  const today = todayIso();
  const nowYear = new Date().getFullYear();
  const min = parse(minDate) || { y: nowYear - 120, m: 0, d: 1 };
  const max = parse(maxDate) || (pastOnly ? parse(today) : { y: nowYear + 10, m: 11, d: 31 });
  const minIso = toIso(min);
  const maxIso = toIso(max);

  const [open, setOpen] = useState(false);
  const [view, setView] = useState({ y: nowYear, m: new Date().getMonth() });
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
  const display = formatIsoToDmy(value);

  return (
    <View>
      <Pressable
        disabled={disabled}
        onPress={start}
        accessibilityRole="button"
        accessibilityLabel={`Date: ${display || 'not chosen'}`}
        style={[styles.field, { borderColor: theme.border }, disabled && { opacity: 0.6 }]}
      >
        <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, color: display ? theme.textPrimary : '#94a3b8' }}>
          {display || placeholder}
        </Text>
        <Text style={{ fontSize: 16 }}>📅</Text>
      </Pressable>

      <Modal transparent visible={open} animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)} accessibilityLabel="Close calendar" />
        <View style={styles.card}>
          <View style={styles.header}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Previous month"
              disabled={!canPrev || yearMode}
              onPress={() => shiftMonth(-1)}
              style={[styles.navBtn, { borderColor: theme.border }, (!canPrev || yearMode) && { opacity: 0.35 }]}
            >
              <Text style={styles.navText}>‹</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Toggle year selector"
              onPress={() => setYearMode((v) => !v)}
              style={styles.monthToggle}
            >
              <Text style={[styles.monthTitle, { color: theme.primaryColor }]}>{MONTHS[view.m]} {view.y} ▾</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Next month"
              disabled={!canNext || yearMode}
              onPress={() => shiftMonth(1)}
              style={[styles.navBtn, { borderColor: theme.border }, (!canNext || yearMode) && { opacity: 0.35 }]}
            >
              <Text style={styles.navText}>›</Text>
            </Pressable>
          </View>

          {yearMode ? (
            <View style={{ gap: 8 }}>
              <View style={styles.wrapGrid}>
                {SHORT_MONTHS.map((name, idx) => {
                  const active = idx === view.m;
                  return (
                    <Pressable
                      key={name}
                      onPress={() => { setView((v) => ({ ...v, m: idx })); setYearMode(false); }}
                      style={[styles.chip, { borderColor: active ? theme.primaryColor : theme.border, backgroundColor: active ? theme.primaryLight : '#fff' }]}
                    >
                      <Text style={{ fontSize: 13, fontWeight: active ? '800' : '600', color: active ? theme.primaryColor : '#0f172a' }}>{name}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <ScrollView style={{ maxHeight: 180 }} contentContainerStyle={styles.wrapGrid} nestedScrollEnabled>
                {years.map((y) => {
                  const active = y === view.y;
                  return (
                    <Pressable
                      key={y}
                      onPress={() => { setView((v) => ({ ...v, y })); setYearMode(false); }}
                      style={[styles.chip, { borderColor: active ? theme.primaryColor : theme.border, backgroundColor: active ? theme.primaryLight : '#fff' }]}
                    >
                      <Text style={{ fontSize: 13, fontWeight: active ? '800' : '600', color: active ? theme.primaryColor : '#0f172a' }}>{y}</Text>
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
              <View style={{ gap: 4 }}>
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
                            isToday && !selected && { borderWidth: 1.5, borderColor: theme.primaryColor },
                            selected && { backgroundColor: theme.primaryColor },
                          ]}
                        >
                          <Text style={{ fontSize: 14, fontWeight: selected ? '800' : '600', color: selected ? '#fff' : disallowed ? '#cbd5e1' : '#0f172a' }}>{day}</Text>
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
              <Pressable onPress={() => { onChange(''); setOpen(false); }} style={[styles.btn, { borderColor: theme.border }]}>
                <Text style={{ fontWeight: '700', color: '#0f172a' }}>Clear</Text>
              </Pressable>
            ) : null}
            <Pressable onPress={() => setOpen(false)} style={[styles.btn, { borderColor: theme.border }]}>
              <Text style={{ fontWeight: '700', color: '#0f172a' }}>Close</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  field: { minHeight: 44, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, backgroundColor: '#fff', flexDirection: 'row', alignItems: 'center', gap: 8 },
  backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)' },
  card: { position: 'absolute', left: 16, right: 16, top: '18%', backgroundColor: '#fff', borderRadius: 14, padding: 16, gap: 10, maxHeight: '72%', elevation: 8 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  navBtn: { width: 38, height: 38, borderRadius: 8, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  navText: { fontSize: 22, fontWeight: '700', color: '#0f172a' },
  monthToggle: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, backgroundColor: '#f1f5f9' },
  monthTitle: { fontSize: 15, fontWeight: '800' },
  weekRow: { flexDirection: 'row', justifyContent: 'space-between' },
  weekday: { flex: 1, textAlign: 'center', fontSize: 12, fontWeight: '700', color: '#64748b', paddingVertical: 4 },
  dayCell: { flex: 1, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 8, margin: 1 },
  wrapGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { width: '23%', paddingVertical: 8, alignItems: 'center', borderRadius: 8, borderWidth: 1 },
  footer: { flexDirection: 'row', gap: 8, marginTop: 4 },
  btn: { flex: 1, minHeight: 40, borderWidth: 1, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
});
