// In-app replacement for a native Alert with several choices (for example Camera / Photos / Files).
// chooseOne({ title, message, options: [{ label, value }] }) resolves with the chosen value, or null when dismissed.
import React, { useSyncExternalStore } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from './ui';

let current = null;
const listeners = new Set();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };
const snapshot = () => current;

export function chooseOne({ title, message, options }) {
  current?.resolve(null);
  return new Promise((resolve) => { current = { title, message, options, resolve }; emit(); });
}
const finish = (value) => { const req = current; current = null; emit(); req?.resolve(value); };

export default function ChoiceSheetHost() {
  const req = useSyncExternalStore(subscribe, snapshot, snapshot);
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={Boolean(req)} transparent animationType="slide" statusBarTranslucent onRequestClose={() => finish(null)}>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => finish(null)} accessibilityLabel="Close" />
        {req && (
          <View style={[styles.sheet, { paddingBottom: Math.max(16, insets.bottom + 8) }]} accessibilityViewIsModal>
            <View style={styles.handle} />
            {req.title ? <Text style={styles.title}>{req.title}</Text> : null}
            {req.message ? <Text style={styles.message}>{req.message}</Text> : null}
            {req.options.map((o) => (
              <Pressable key={String(o.value)} accessibilityRole="button" onPress={() => finish(o.value)} style={({ pressed }) => [styles.option, pressed && styles.pressed]}>
                <Text style={styles.optionText}>{o.label}</Text>
              </Pressable>
            ))}
            <Pressable accessibilityRole="button" onPress={() => finish(null)} style={({ pressed }) => [styles.option, styles.cancel, pressed && styles.pressed]}>
              <Text style={[styles.optionText, styles.cancelText]}>Cancel</Text>
            </Pressable>
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(15,23,42,0.45)' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 16, paddingTop: 8 },
  handle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: '#cbd5e1', marginBottom: 12 },
  title: { fontSize: 17, fontWeight: '800', color: '#0f172a', textAlign: 'center' },
  message: { fontSize: 13, color: '#64748b', textAlign: 'center', marginTop: 4, marginBottom: 8 },
  option: { minHeight: 50, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: '#f1f5f9', marginTop: 8 },
  pressed: { opacity: 0.7 },
  optionText: { fontSize: 15, fontWeight: '700', color: '#073b78' },
  cancel: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#e2e8f0' },
  cancelText: { color: '#475569' },
});
