import React, { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from './AppText';
import AppButton from './AppButton';
import { colors, radius, spacing, type } from '../theme';
import { formatTime12h, parseTime12h, toTime12hParts } from '../utils/dateFormat';

const HOURS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

/**
 * Pure-JS 12-hour AM/PM time picker. Displays "hh:mm AM/PM";
 * exchanges 24-hour "HH:mm" with `value` and `onChange`.
 */
export default function TimePickerField({
  label,
  value = '09:00',
  onChange,
  required,
  hint,
  error,
  disabled,
  placeholder = 'Choose time',
  style,
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => {
    const p = toTime12hParts(value || '09:00');
    return { hour: p.hour || '09', minute: p.minute || '00', period: p.period || 'AM' };
  });

  const start = () => {
    const p = toTime12hParts(value || '09:00');
    setDraft({ hour: p.hour || '09', minute: p.minute || '00', period: p.period || 'AM' });
    setOpen(true);
  };

  const display = value ? formatTime12h(value, { fallback: '' }) : '';

  return (
    <View style={[styles.wrap, style]}>
      {label ? <Text style={type.label}>{label}{required ? ' *' : ''}</Text> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label || 'Time'}: ${display || 'not chosen'}`}
        disabled={disabled}
        onPress={start}
        style={[styles.field, error && styles.fieldError, disabled && styles.disabled]}
      >
        <Text style={[styles.value, !display && styles.placeholder]} numberOfLines={1}>{display || placeholder}</Text>
        <Text style={styles.icon}>🕒</Text>
      </Pressable>
      {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : hint ? <Text style={type.small}>{hint}</Text> : null}

      <Modal transparent visible={open} animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)} accessibilityLabel="Close time picker" />
        <View style={styles.card}>
          <Text style={type.heading}>{label || 'Choose time'}</Text>
          <Text style={styles.preview}>{draft.hour}:{draft.minute} {draft.period}</Text>
          <View style={styles.periods}>
            {['AM', 'PM'].map((p) => {
              const active = draft.period === p;
              return (
                <Pressable
                  key={p}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                  onPress={() => setDraft((d) => ({ ...d, period: p }))}
                  style={[styles.periodBtn, active && styles.periodActive]}
                >
                  <Text style={[styles.periodText, active && styles.periodTextActive]}>{p}</Text>
                </Pressable>
              );
            })}
          </View>
          <View style={styles.columns}>
            <View style={styles.col}>
              <Text style={styles.colTitle}>Hour</Text>
              <ScrollView style={styles.list} nestedScrollEnabled>
                {HOURS.map((h) => {
                  const active = draft.hour === h;
                  return (
                    <Pressable key={h} onPress={() => setDraft((d) => ({ ...d, hour: h }))} style={[styles.item, active && styles.itemActive]}>
                      <Text style={[styles.itemText, active && styles.itemTextActive]}>{h}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
            <View style={styles.col}>
              <Text style={styles.colTitle}>Minute</Text>
              <ScrollView style={styles.list} nestedScrollEnabled>
                {MINUTES.map((m) => {
                  const active = draft.minute === m;
                  return (
                    <Pressable key={m} onPress={() => setDraft((d) => ({ ...d, minute: m }))} style={[styles.item, active && styles.itemActive]}>
                      <Text style={[styles.itemText, active && styles.itemTextActive]}>{m}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </View>
          </View>
          <View style={styles.footer}>
            <AppButton title="Cancel" variant="outline" style={styles.flex} onPress={() => setOpen(false)} />
            <AppButton
              title="Done"
              style={styles.flex}
              onPress={() => {
                const hhmm = parseTime12h(draft);
                if (hhmm) onChange(hhmm);
                setOpen(false);
              }}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.xs },
  field: { minHeight: 48, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: spacing.md, flexDirection: 'row', alignItems: 'center', backgroundColor: colors.white },
  fieldError: { borderColor: colors.error },
  disabled: { opacity: 0.55, backgroundColor: colors.surface },
  value: { flex: 1, fontSize: 15, color: colors.text },
  placeholder: { color: colors.textMuted },
  icon: { fontSize: 17 },
  error: { fontSize: 12, color: colors.error },
  backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)' },
  card: { position: 'absolute', left: 20, right: 20, top: '20%', backgroundColor: colors.white, borderRadius: radius.lg, padding: spacing.lg, gap: spacing.sm, elevation: 8 },
  preview: { fontSize: 22, fontWeight: '800', color: colors.primaryDark, textAlign: 'center' },
  periods: { flexDirection: 'row', gap: spacing.sm },
  periodBtn: { flex: 1, minHeight: 40, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  periodActive: { backgroundColor: colors.primaryDark, borderColor: colors.primaryDark },
  periodText: { fontSize: 14, fontWeight: '700', color: colors.text },
  periodTextActive: { color: colors.white },
  columns: { flexDirection: 'row', gap: spacing.sm },
  col: { flex: 1 },
  colTitle: { fontSize: 12, fontWeight: '700', color: colors.textSecondary, textAlign: 'center', marginBottom: 4 },
  list: { height: 180, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm },
  item: { height: 38, alignItems: 'center', justifyContent: 'center' },
  itemActive: { backgroundColor: colors.aquaLight },
  itemText: { fontSize: 15, fontWeight: '600', color: colors.text },
  itemTextActive: { color: colors.deepBlue, fontWeight: '800' },
  footer: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
  flex: { flex: 1 },
});
