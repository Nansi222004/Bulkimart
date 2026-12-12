// Full-screen view for the tracking maps (shop orders and parcels), like delivery apps: an expand button on the
// small map opens the same live map over the whole screen, with a close button (or the phone's Back button) and a
// re-centre button that brings the view back to the rider and the next stop after the customer has panned.
import React from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LocateFixed, Maximize2, X } from 'lucide-react-native';
import { Text } from './ui';

/** The round "open full map" button drawn in the top-right corner of a small map. */
export function ExpandMapButton({ onPress }) {
  return <Pressable onPress={onPress} hitSlop={8} accessibilityRole="button" accessibilityLabel="Open full map" style={[styles.round, { top: 10, right: 10 }]}>
    <Maximize2 size={18} color="#0f172a" />
  </Pressable>;
}

/** "Re-centre": shown on the full map, top right, below the status bar. */
export function RecentreButton({ onPress }) {
  const insets = useSafeAreaInsets();
  return <Pressable onPress={onPress} hitSlop={8} accessibilityRole="button" accessibilityLabel="Re-centre the map" style={[styles.pill, { top: insets.top + 12, right: 12 }]}>
    <LocateFixed size={16} color="#2563eb" />
    <Text style={styles.pillText}>Re-centre</Text>
  </Pressable>;
}

/** The full-screen sheet. children is the map itself, drawn to fill the screen. */
export default function FullMapModal({ visible, onClose, children }) {
  const insets = useSafeAreaInsets();
  return <Modal visible={visible} animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
    <View style={styles.sheet}>
      {visible ? children : null}
      <Pressable onPress={onClose} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close full map" style={[styles.round, styles.close, { top: insets.top + 12, left: 12 }]}>
        <X size={22} color="#0f172a" />
      </Pressable>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  sheet: { flex: 1, backgroundColor: '#f1f5f9' },
  round: { position: 'absolute', width: 38, height: 38, borderRadius: 19, backgroundColor: '#ffffff', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#e2e8f0', elevation: 4 },
  close: { width: 44, height: 44, borderRadius: 22 },
  pill: { position: 'absolute', flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#ffffff', borderRadius: 22, paddingHorizontal: 14, height: 44, borderWidth: 1, borderColor: '#e2e8f0', elevation: 4 },
  pillText: { fontSize: 13, fontWeight: '700', color: '#0f172a' },
});
