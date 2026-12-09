import React, { useEffect } from 'react';
import { Modal, StyleSheet, Vibration, View } from 'react-native';
import { Text } from './AppText';
import AppButton from './AppButton';
import { ring } from '../services/orderAlert';
import { colors, radius, spacing, type } from '../theme';

/**
 * Shown while the app is open when a new Quick Commerce order arrives (PushManager). Rings and vibrates until the
 * seller taps "View order" or "Later". Shop All orders never open this; they keep the quiet top banner.
 */
export default function QuickOrderAlert({ alert, onView, onClose }) {
  useEffect(() => {
    if (!alert) return undefined;
    Vibration.vibrate([0, 600, 400, 600]);
    const stopRing = ring();
    return () => { Vibration.cancel(); stopRing(); };
  }, [alert]);

  if (!alert) return null;
  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.box}>
          <Text style={styles.badge}>QUICK COMMERCE</Text>
          <Text style={type.title}>New order received</Text>
          {alert.body ? <Text style={[type.body, styles.gap]}>{alert.body}</Text> : null}
          <Text style={[type.small, styles.gap]}>Accept and pack it quickly: the customer expects fast delivery.</Text>
          <View style={styles.row}>
            <AppButton title="Later" variant="outline" onPress={onClose} style={styles.flex} />
            <AppButton title="View order" variant="accent" onPress={onView} style={styles.flex} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'center', padding: spacing.lg },
  box: { backgroundColor: colors.white, borderRadius: radius.lg, padding: spacing.lg },
  badge: { alignSelf: 'flex-start', backgroundColor: colors.orangeLight, color: colors.orangeDark, fontWeight: '800', fontSize: 11, paddingHorizontal: spacing.sm, paddingVertical: 2, borderRadius: radius.sm, marginBottom: spacing.sm },
  gap: { marginTop: spacing.xs },
  row: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.lg },
  flex: { flex: 1 },
});
