import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from './AppText';
import AppButton from './AppButton';
import { confirmAutostart, enableDutySetting, readDutySetup } from '../services/dutySetup';
import { colors, radius, spacing, type } from '../theme';

/**
 * "Before you go on duty" bottom sheet. One row per phone setting, each with an Enable button that opens the
 * right Android page. Rows are checked again whenever the rider comes back to the app. When every row is green
 * it calls onReady() (the duty screen then goes on duty) and closes.
 *
 * mode 'duty': opened by the duty switch; mode 'fix': opened from the "you may miss orders" banner.
 */
export default function DutySetupSheet({ visible, mode = 'duty', onReady, onClose }) {
  const insets = useSafeAreaInsets();
  const [rows, setRows] = useState(null);
  const [busyKey, setBusyKey] = useState('');
  const [autostartOpened, setAutostartOpened] = useState(false);
  // "Draw over apps" was opened but is still off: on Android 13+ an app installed from an APK file (not the Play
  // Store) has that switch greyed out until "Allow restricted settings" is chosen on its App info page.
  const [overlayTried, setOverlayTried] = useState(false);
  const readyCalled = useRef(false);

  const refresh = useCallback(async () => {
    const result = await readDutySetup();
    setRows(result.rows);
    if (result.ready && !readyCalled.current) { readyCalled.current = true; onReady?.(); }
  }, [onReady]);

  useEffect(() => {
    if (!visible) { readyCalled.current = false; setRows(null); setAutostartOpened(false); setOverlayTried(false); return undefined; }
    refresh();
    const sub = AppState.addEventListener('change', (next) => { if (next === 'active') refresh(); });
    return () => sub.remove();
  }, [visible, refresh]);

  const enable = async (key) => {
    setBusyKey(key);
    try {
      await enableDutySetting(key);
      if (key === 'autostart') setAutostartOpened(true);
      if (key === 'overlay') setOverlayTried(true);
    } finally {
      setBusyKey('');
      refresh();
    }
  };

  const done = async () => { await confirmAutostart(); refresh(); };
  const left = rows ? rows.filter((r) => !r.ok).length : 0;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
        <View style={[styles.sheet, { paddingBottom: insets.bottom + spacing.lg }]}>
          <View style={styles.handle} />
          <Text style={type.heading}>{mode === 'fix' ? 'Fix these to keep getting orders' : 'Before you go on duty'}</Text>
          <Text style={[type.small, styles.intro]}>
            These settings keep the app working when it is minimised or the phone is locked, so you do not miss orders.
          </Text>
          {!rows ? <ActivityIndicator color={colors.primary} style={styles.loading} /> : (
            <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
              {rows.map((row) => (
                <View key={row.key} style={styles.row}>
                  <View style={[styles.dot, row.ok ? styles.dotOk : styles.dotMissing]}>
                    <Text style={styles.dotText}>{row.ok ? '✓' : '!'}</Text>
                  </View>
                  <View style={styles.rowText}>
                    <Text style={type.label}>{row.title}</Text>
                    <Text style={type.small}>{row.body}</Text>
                    {row.key === 'overlay' && !row.ok && overlayTried ? (
                      <Text style={[type.small, styles.hint]}>
                        Switch greyed out or “App was denied access”? Tap App info, then ⋮ (top right) → “Allow restricted settings”, then tap Enable again.
                      </Text>
                    ) : null}
                  </View>
                  {row.ok ? <Text style={styles.okText}>On</Text>
                    : row.key === 'autostart' && autostartOpened
                      ? <AppButton small title="Done" onPress={done} />
                      : row.key === 'overlay' && overlayTried
                        ? (
                          <View style={styles.buttons}>
                            <AppButton small variant="outline" title="App info" disabled={Boolean(busyKey)} onPress={() => enableDutySetting('appinfo')} />
                            <AppButton small title="Enable" loading={busyKey === row.key} disabled={Boolean(busyKey)} onPress={() => enable(row.key)} />
                          </View>
                        )
                        : <AppButton small title="Enable" loading={busyKey === row.key} disabled={Boolean(busyKey)} onPress={() => enable(row.key)} />}
                </View>
              ))}
            </ScrollView>
          )}
          <Text style={[type.small, styles.footer]}>
            {rows && left ? `${left} left. ${mode === 'fix' ? 'Fix them to stay reachable.' : 'You go on duty as soon as all are on.'}` : ' '}
          </Text>
          <AppButton variant="outline" title="Not now" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(15, 23, 42, 0.45)' },
  sheet: { backgroundColor: colors.white, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, maxHeight: '88%' },
  handle: { alignSelf: 'center', width: 44, height: 5, borderRadius: radius.pill, backgroundColor: colors.border, marginBottom: spacing.md },
  intro: { marginTop: spacing.xs, marginBottom: spacing.md },
  loading: { marginVertical: spacing.xl },
  list: { flexGrow: 0 },
  listContent: { gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  rowText: { flex: 1, gap: 2 },
  dot: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  dotOk: { backgroundColor: colors.success },
  dotMissing: { backgroundColor: colors.warning },
  dotText: { color: colors.white, fontWeight: '800' },
  okText: { color: colors.success, fontWeight: '700' },
  hint: { marginTop: spacing.xs, color: colors.warning },
  buttons: { gap: spacing.xs },
  footer: { marginVertical: spacing.md, textAlign: 'center' },
});
