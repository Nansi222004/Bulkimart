import React, { useCallback, useEffect, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { Text } from './AppText';
import AppButton from './AppButton';
import { openFullScreenSettings, openOverlaySettings, popupPermissions, ringingSupported } from '../services/orderAlert';
import { colors, radius, spacing, type } from '../theme';

/** Re-reads the two phone settings whenever the seller comes back from Android's settings. */
function usePopupPermissions() {
  const [state, setState] = useState(null);
  const read = useCallback(() => { popupPermissions().then(setState).catch(() => {}); }, []);
  useEffect(() => {
    read();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') read(); });
    return () => sub.remove();
  }, [read]);
  return state;
}

const ROWS = [
  { key: 'overlay', title: 'Display over other apps', body: 'Opens the new order pop-up by itself while you use other apps, and keeps it ringing.', open: openOverlaySettings },
  { key: 'fullScreen', title: 'Show orders on lock screen', body: 'Turn on "Full screen notifications", so a new order opens even when the phone is locked.', open: openFullScreenSettings },
];

/**
 * Phone settings for the new Quick order pop-up with the app minimised or closed (alert/QuickOrderLauncher.kt),
 * like the delivery app's "Before you go on duty" list.
 * - variant 'rows' (Notifications): both settings with their state.
 * - variant 'banner' (Dashboard): only while one is off, with a button for the first missing one.
 */
export default function OrderPopupSetup({ variant = 'rows' }) {
  const state = usePopupPermissions();
  if (!ringingSupported() || !state) return null;
  const missing = ROWS.filter((r) => state[r.key] === false);

  if (variant === 'banner') {
    if (!missing.length) return null;
    const next = missing[0];
    return (
      <View style={styles.banner}>
        <Text style={styles.bannerTitle}>🔔 Allow the new order pop-up</Text>
        <Text style={type.small}>Turn on "{next.title}" so new Quick orders open and ring even when the app is closed.</Text>
        <AppButton small title={`Allow ${next.title.toLowerCase()}`} onPress={next.open} />
      </View>
    );
  }

  return (
    <View style={styles.rows}>
      <Text style={type.label}>New order pop-up with the app closed</Text>
      {ROWS.map((r) => (
        <View key={r.key} style={styles.row}>
          <View style={styles.text}>
            <Text style={type.label}>{r.title}</Text>
            <Text style={type.small}>{r.body}</Text>
          </View>
          {state[r.key] ? <Text style={styles.on}>On</Text> : <AppButton small title="Allow" onPress={r.open} />}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  rows: { gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 48 },
  text: { flex: 1 },
  on: { color: colors.success, fontWeight: '700' },
  banner: { backgroundColor: colors.warningLight, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm },
  bannerTitle: { ...type.label, color: '#92400e' },
});
