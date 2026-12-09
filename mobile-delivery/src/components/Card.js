import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from './AppText';
import { colors, radius, spacing, type } from '../theme';

export default function Card({ title, right, children, onPress, style, accessibilityLabel }) {
  const content = (
    <>
      {(title || right) ? (
        <View style={styles.header}>
          {title ? <Text style={[type.heading, styles.title]}>{title}</Text> : <View style={styles.title} />}
          {right ? <View style={styles.right}>{right}</View> : null}
        </View>
      ) : null}
      {children}
    </>
  );
  if (onPress) {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel || title} onPress={onPress}
        android_ripple={{ color: 'rgba(0,0,0,0.05)' }} style={[styles.card, style]}>
        {content}
      </Pressable>
    );
  }
  return <View style={[styles.card, style]}>{content}</View>;
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: spacing.lg, gap: spacing.sm },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  // Long titles wrap and a long badge shrinks, so nothing is cut off at the card edge.
  title: { flex: 1, flexShrink: 1 },
  right: { flexShrink: 1, maxWidth: '60%', alignItems: 'flex-end' },
});
