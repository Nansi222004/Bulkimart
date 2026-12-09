import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Dimensions, Keyboard, KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors, spacing } from '../theme';

const FIELD_MARGIN = 24; // space kept between a focused field and the top of the keyboard

/**
 * Android keyboard avoidance for scrolling screens. The app is edge-to-edge (targetSdk 36), so Android no longer
 * shrinks the window for the keyboard (adjustResize has no effect) and a field low on the form ends up under the
 * keyboard. This measures how much of the screen the keyboard actually covers, pads the content by that much and
 * scrolls the focused field into view. Measuring the overlap (not assuming the keyboard height) keeps it correct
 * on devices where the window does still resize: there the overlap is 0 and nothing is added.
 */
function useAndroidKeyboardInset(enabled) {
  const boxRef = useRef(null);
  const scrollRef = useRef(null);
  const scrollY = useRef(0);
  const keyboardTop = useRef(null);
  const [inset, setInset] = useState(0);

  const revealFocusedField = useCallback(() => {
    const input = TextInput.State.currentlyFocusedInput?.();
    if (!input || keyboardTop.current == null || !scrollRef.current) return;
    input.measureInWindow((x, y, w, h) => {
      const hiddenBy = y + h + FIELD_MARGIN - keyboardTop.current;
      if (hiddenBy > 0) scrollRef.current?.scrollTo({ y: scrollY.current + hiddenBy, animated: true });
    });
  }, []);

  const measure = useCallback(() => {
    if (keyboardTop.current == null || !boxRef.current) { setInset(0); return; }
    boxRef.current.measureInWindow((x, y, w, h) => {
      setInset(Math.max(0, Math.round(y + h - keyboardTop.current)));
      setTimeout(revealFocusedField, 50); // after the padding is laid out, so there is room to scroll
    });
  }, [revealFocusedField]);

  useEffect(() => {
    if (!enabled) return undefined;
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      const end = e?.endCoordinates || {};
      keyboardTop.current = end.screenY > 0 ? end.screenY : Dimensions.get('screen').height - (end.height || 0);
      measure();
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => { keyboardTop.current = null; setInset(0); });
    return () => { show.remove(); hide.remove(); };
  }, [enabled, measure]);

  return {
    boxRef,
    scrollRef,
    inset,
    onLayout: () => { if (keyboardTop.current != null) measure(); }, // window resized after all: re-measure
    onScroll: (e) => { scrollY.current = e.nativeEvent.contentOffset.y; },
  };
}

// Standard screen container: safe area, keyboard avoidance, optional pull-to-refresh.
export default function Screen({ children, scroll = true, refreshing = false, onRefresh, edges = ['bottom'], contentStyle }) {
  const android = Platform.OS === 'android' && scroll;
  const kb = useAndroidKeyboardInset(android);
  const body = scroll ? (
    <ScrollView
      ref={kb.scrollRef}
      onScroll={android ? kb.onScroll : undefined}
      scrollEventThrottle={android ? 32 : undefined}
      contentContainerStyle={[styles.content, contentStyle]}
      keyboardShouldPersistTaps="handled"
      refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[colors.primaryDark]} /> : undefined}
    >
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.fill, contentStyle]}>{children}</View>
  );
  return (
    <SafeAreaView style={styles.safe} edges={edges}>
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {android ? (
          <View ref={kb.boxRef} collapsable={false} onLayout={kb.onLayout} style={[styles.fill, { paddingBottom: kb.inset }]}>{body}</View>
        ) : body}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.surface },
  fill: { flex: 1 },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.md },
});
