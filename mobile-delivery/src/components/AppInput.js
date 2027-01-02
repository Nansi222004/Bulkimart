import React, { forwardRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text, TextInput } from './AppText';
import { colors, radius, spacing, type } from '../theme';

const AppInput = forwardRef(function AppInput({ label, error, hint, required, style, secureTextEntry, ...props }, ref) {
  const [hidden, setHidden] = useState(true);
  const isPassword = Boolean(secureTextEntry);

  return (
    <View style={[styles.wrap, style]}>
      {label ? <Text style={type.label}>{label}{required ? ' *' : ''}</Text> : null}
      <View style={styles.inputBox}>
        <TextInput
          ref={ref}
          placeholderTextColor={colors.textMuted}
          style={[styles.input, isPassword && styles.inputWithToggle, props.multiline && styles.multiline, error && styles.inputError, props.editable === false && styles.disabled]}
          accessibilityLabel={label}
          secureTextEntry={isPassword ? hidden : false}
          {...props}
        />
        {isPassword ? (
          <Pressable
            onPress={() => setHidden((v) => !v)}
            accessibilityRole="button"
            accessibilityLabel={hidden ? `Show ${label || 'password'}` : `Hide ${label || 'password'}`}
            hitSlop={8}
            style={styles.toggleBtn}
          >
            <Text style={styles.toggleText}>{hidden ? 'Show' : 'Hide'}</Text>
          </Pressable>
        ) : null}
      </View>
      {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : hint ? <Text style={type.small}>{hint}</Text> : null}
    </View>
  );
});

export default AppInput;

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  inputBox: { position: 'relative', justifyContent: 'center' },
  input: { minHeight: 52, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: spacing.md, fontSize: 17, color: colors.text, backgroundColor: colors.white },
  inputWithToggle: { paddingRight: 64 },
  toggleBtn: { position: 'absolute', right: 12, paddingHorizontal: 6, paddingVertical: 4, justifyContent: 'center', alignItems: 'center' },
  toggleText: { fontSize: 13, fontWeight: '700', color: colors.textSecondary },
  multiline: { minHeight: 96, paddingTop: spacing.md, textAlignVertical: 'top' },
  inputError: { borderColor: colors.error },
  disabled: { backgroundColor: colors.surface, color: colors.textSecondary },
  error: { fontSize: 12, color: colors.error },
});
