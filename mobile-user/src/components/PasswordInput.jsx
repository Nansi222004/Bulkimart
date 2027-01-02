import React, { useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

export default function PasswordInput({ style, ...props }) {
  const [hidden, setHidden] = useState(true);
  return (
    <View style={styles.wrap}>
      <TextInput
        {...props}
        secureTextEntry={hidden}
        style={[style, styles.inputWithEye]}
      />
      <Pressable
        onPress={() => setHidden((v) => !v)}
        accessibilityRole="button"
        accessibilityLabel={hidden ? 'Show password' : 'Hide password'}
        hitSlop={8}
        style={styles.eyeBtn}
      >
        <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="#64748b" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
          <Path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
          <Circle cx="12" cy="12" r="3" />
          {hidden ? <Path d="M2 2l20 20" /> : null}
        </Svg>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'relative', justifyContent: 'center' },
  inputWithEye: { paddingRight: 44 },
  eyeBtn: { position: 'absolute', right: 12, padding: 4, justifyContent: 'center', alignItems: 'center' },
});
