import React, { useEffect, useRef, useState } from 'react';
import { Animated, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from './AppText';
import AppButton from './AppButton';
import { colors, radius, spacing, type } from '../theme';

/**
 * App-styled replacements for the plain Android system dialog.
 *
 * showAlert(title, message?, buttons?) takes exactly the arguments of React Native's Alert.alert, so any call can be
 * switched by changing the function name: buttons are [{ text, style: 'cancel' | 'destructive', onPress }].
 * showBanner({ title, body, onPress }) slides a tappable notice in at the top (used for notifications that arrive
 * while the app is open). Both render through <DialogHost />, mounted once in App.js.
 */
let host = null;
const queue = [];

export function showAlert(title, message, buttons) {
  const entry = { title: title || '', message: message || '', buttons: buttons?.length ? buttons : [{ text: 'OK' }] };
  if (host) host.alert(entry); else queue.push(['alert', entry]);
}

export function showBanner({ title, body, onPress }) {
  const entry = { title: title || '', body: body || '', onPress };
  if (host) host.banner(entry); else queue.push(['banner', entry]);
}

/** Promise form for new code: resolves true when the confirm button is pressed. */
export const confirmDialog = ({ title, message, confirmLabel = 'Continue', cancelLabel = 'Cancel', destructive = false }) => new Promise((resolve) => {
  showAlert(title, message, [
    { text: cancelLabel, style: 'cancel', onPress: () => resolve(false) },
    { text: confirmLabel, style: destructive ? 'destructive' : 'default', onPress: () => resolve(true) },
  ]);
});

export function DialogHost() {
  const [alerts, setAlerts] = useState([]); // shown one at a time, in order
  const [banner, setBanner] = useState(null);
  const slide = useRef(new Animated.Value(-160)).current;
  const hideTimer = useRef(null);
  const insets = useSafeAreaInsets();

  useEffect(() => {
    const hideBanner = () => Animated.timing(slide, { toValue: -160, duration: 200, useNativeDriver: true }).start(() => setBanner(null));
    host = {
      alert: (entry) => setAlerts((list) => [...list, entry]),
      banner: (entry) => {
        clearTimeout(hideTimer.current);
        setBanner(entry);
        Animated.spring(slide, { toValue: 0, useNativeDriver: true, bounciness: 4 }).start();
        hideTimer.current = setTimeout(hideBanner, 6000);
      },
      hideBanner,
    };
    queue.splice(0).forEach(([kind, entry]) => host[kind](entry));
    return () => { host = null; clearTimeout(hideTimer.current); };
  }, [slide]);

  const current = alerts[0];
  const close = (button) => {
    setAlerts((list) => list.slice(1));
    // Run the handler after the modal starts closing, so a handler that opens another dialog queues behind it.
    if (button?.onPress) setTimeout(button.onPress, 0);
  };
  const cancelButton = current?.buttons.find((b) => b.style === 'cancel');
  const actions = current ? current.buttons : [];

  return (
    <>
      <Modal visible={Boolean(current)} transparent animationType="fade" statusBarTranslucent
        onRequestClose={() => (cancelButton || current?.buttons.length === 1 ? close(cancelButton || current.buttons[0]) : null)}>
        <View style={styles.backdrop}>
          <View style={styles.card} accessibilityViewIsModal>
            {current?.title ? <Text style={type.heading} accessibilityRole="header">{current.title}</Text> : null}
            {current?.message ? (
              <ScrollView style={styles.messageBox} contentContainerStyle={styles.messageContent}>
                <Text style={styles.message}>{current.message}</Text>
              </ScrollView>
            ) : null}
            <View style={[styles.actions, actions.length > 2 && styles.actionsStacked]}>
              {actions.map((b, i) => (
                <AppButton key={`${b.text}-${i}`} title={b.text || 'OK'}
                  variant={b.style === 'cancel' ? 'outline' : b.style === 'destructive' ? 'danger' : 'primary'}
                  style={actions.length > 2 ? undefined : styles.flex} onPress={() => close(b)} />
              ))}
            </View>
          </View>
        </View>
      </Modal>

      {banner ? (
        <Animated.View pointerEvents="box-none" style={[styles.bannerWrap, { top: insets.top + spacing.sm, transform: [{ translateY: slide }] }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={`${banner.title}. ${banner.body}`} style={styles.banner}
            onPress={() => { host?.hideBanner(); banner.onPress?.(); }}>
            <View style={styles.bannerDot} />
            <View style={styles.flex}>
              <Text style={styles.bannerTitle} numberOfLines={1}>{banner.title}</Text>
              {banner.body ? <Text style={styles.bannerBody} numberOfLines={3}>{banner.body}</Text> : null}
              {banner.onPress ? <Text style={styles.bannerHint}>Tap to open</Text> : null}
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" hitSlop={12} onPress={() => host?.hideBanner()}>
              <Text style={styles.bannerClose}>✕</Text>
            </Pressable>
          </Pressable>
        </Animated.View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.45)', justifyContent: 'center', padding: spacing.lg },
  card: { backgroundColor: colors.white, borderRadius: radius.lg, padding: spacing.lg, gap: spacing.md, maxHeight: '80%' },
  messageBox: { flexGrow: 0 },
  messageContent: { paddingBottom: 2 },
  message: { fontSize: 15, lineHeight: 22, color: colors.textSecondary },
  actions: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.xs },
  actionsStacked: { flexDirection: 'column-reverse', gap: spacing.sm },
  flex: { flex: 1 },
  bannerWrap: { position: 'absolute', left: spacing.md, right: spacing.md, zIndex: 1000, elevation: 12 },
  banner: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, backgroundColor: colors.white, borderRadius: radius.md, padding: spacing.md,
    borderWidth: 1, borderColor: colors.border, shadowColor: '#0f172a', shadowOpacity: 0.18, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 12 },
  bannerDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primaryDark, marginTop: 5 },
  bannerTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  bannerBody: { fontSize: 13, lineHeight: 19, color: colors.textSecondary, marginTop: 2 },
  bannerHint: { fontSize: 12, fontWeight: '700', color: colors.primaryDark, marginTop: 4 },
  bannerClose: { fontSize: 16, color: colors.textMuted, paddingHorizontal: 2 },
});
