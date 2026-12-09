import React, { useEffect } from 'react';
import { Modal, StyleSheet, Vibration, View } from 'react-native';
import { Text } from './AppText';
import AppButton from './AppButton';
import { colors, radius, spacing, type } from '../theme';

/**
 * Shown while the app is open when a new Quick Commerce order arrives (PushManager). The ring itself belongs to the
 * order (services/orderAlert ringOrder): it keeps going after this pop-up closes, until the seller accepts or rejects
 * the order, it is cancelled or its accept deadline passes (QA #51). Shop All orders never open this.
 */
export default function QuickOrderAlert({ alert, onView, onClose }) {
  useEffect(() => {
    if (!alert) return undefined;
    Vibration.vibrate([0, 600, 400, 600]);
    return () => Vibration.cancel();
  }, [alert]);

  if (!alert) return null;
  return (
    <Modal transparent animationType="fade" visible onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.box}>
          <Text style={styles.badge}>QUICK COMMERCE</Text>
          <Text style={type.title}>{alert.title || 'New Quick order received!'}</Text>
          {alert.body ? <Text style={[type.body, styles.gap]}>{alert.body}</Text> : null}
          <Text style={[type.small, styles.gap]}>The alert keeps ringing until you accept or reject this order.</Text>
          <View style={styles.row}>
            <AppButton title="Close" variant="outline" onPress={onClose} style={styles.flex} />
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
