import React, { forwardRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { Text, TextInput } from './AppText';
import { colors, radius, spacing, type } from '../theme';

const EyeIcon = ({ hidden }) => (
  <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={colors.textSecondary} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <Path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
    <Circle cx="12" cy="12" r="3" />
    {hidden ? <Path d="M2 2l20 20" /> : null}
  </Svg>
);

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
          style={[styles.input, isPassword && styles.inputWithEye, props.multiline && styles.multiline, error && styles.inputError, props.editable === false && styles.disabled]}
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
            style={styles.eyeBtn}
          >
            <EyeIcon hidden={hidden} />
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
  input: { minHeight: 48, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: spacing.md, fontSize: 15, color: colors.text, backgroundColor: colors.white },
  inputWithEye: { paddingRight: 44 },
  eyeBtn: { position: 'absolute', right: 12, padding: 4, justifyContent: 'center', alignItems: 'center' },
  multiline: { minHeight: 96, paddingTop: spacing.md, textAlignVertical: 'top' },
  inputError: { borderColor: colors.error },
  disabled: { backgroundColor: colors.surface, color: colors.textSecondary },
  error: { fontSize: 12, color: colors.error },
});
