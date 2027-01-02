import React, { useState } from 'react';
import PasswordInput from './PasswordInput';
import { Pressable, StyleSheet, View } from 'react-native';
import { request as apiRequest } from '../api/client';
import { Text, TextInput } from './ui';

export default function AccountPasswordSection({ user, onUpdated }) {
  const hasPassword = Boolean(user?.hasPassword);
  const currentUserEmail = user?.email || '';
  const isVerified = Boolean(user?.emailVerified);

  const [email, setEmail] = useState(currentUserEmail);
  const [emailOtp, setEmailOtp] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const needsEmailVerify = !currentUserEmail || !isVerified || email.trim().toLowerCase() !== currentUserEmail.toLowerCase();

  const handleSendCode = async () => {
    setError('');
    setSuccess('');
    const clean = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return setError('Please enter a valid email address.');
    setBusy(true);
    try {
      const { ok, body } = await apiRequest('/api/auth/email/send-otp', {
        method: 'POST',
        auth: false,
        body: { email: clean, portal: 'user', purpose: 'verify_email', userId: user?._id, name: user?.name },
      });
      if (!ok) throw new Error(body?.message || 'Could not send verification code.');
      setOtpSent(true);
      setSuccess(body.otp ? `Code sent (${body.otp})` : (body.message || 'Verification code sent to your email.'));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async () => {
    setError('');
    setSuccess('');
    if (hasPassword && !currentPassword) return setError('Please enter your current password.');
    if (password.length < 8) return setError('Password must be at least 8 characters.');
    if (password !== confirmPassword) return setError('Passwords do not match.');
    if (needsEmailVerify && !emailOtp.trim()) return setError('Please verify your email address with the OTP code first.');

    setBusy(true);
    try {
      const { ok, body } = await apiRequest('/api/auth/password/set', {
        method: 'POST',
        body: {
          password,
          ...(hasPassword ? { currentPassword } : {}),
          ...(needsEmailVerify ? { email: email.trim().toLowerCase(), emailOtp: emailOtp.trim() } : {}),
        },
      });
      if (!ok) throw new Error(body?.message || 'Could not update password.');
      setSuccess(body.message || 'Password saved.');
      setCurrentPassword('');
      setPassword('');
      setConfirmPassword('');
      setEmailOtp('');
      setOtpSent(false);
      if (body.user) onUpdated?.(body.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.card}>
      <Text style={styles.title}>{hasPassword ? 'Change Password & Email' : 'Set Password & Email Fallback'}</Text>
      <Text style={styles.sub}>
        {hasPassword ? 'Update your password or verified fallback email.' : 'Set a password and verified email so you can sign in even if SMS OTP is unavailable.'}
      </Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {success ? <Text style={styles.success}>{success}</Text> : null}
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        <TextInput style={[styles.input, { flex: 1 }]} value={email} onChangeText={(v) => { setEmail(v); setOtpSent(false); }} keyboardType="email-address" autoCapitalize="none" placeholder="you@example.com" placeholderTextColor="#94a3b8" />
        {needsEmailVerify ? (
          <Pressable disabled={busy} onPress={handleSendCode} style={styles.verifyBtn}>
            <Text style={styles.verifyBtnText}>{otpSent ? 'Resend' : 'Verify'}</Text>
          </Pressable>
        ) : null}
      </View>
      {needsEmailVerify && otpSent ? (
        <TextInput style={styles.input} value={emailOtp} onChangeText={(v) => setEmailOtp(v.replace(/\D/g, '').slice(0, 8))} keyboardType="number-pad" placeholder="6-digit email verification code" placeholderTextColor="#94a3b8" />
      ) : null}
      {hasPassword ? (
        <PasswordInput style={styles.input} value={currentPassword} onChangeText={setCurrentPassword} placeholder="Current password" placeholderTextColor="#94a3b8" />
      ) : null}
      <PasswordInput style={styles.input} value={password} onChangeText={setPassword} placeholder={hasPassword ? 'New password (min 8 chars)' : 'Password (min 8 chars)'} placeholderTextColor="#94a3b8" />
      <PasswordInput style={styles.input} value={confirmPassword} onChangeText={setConfirmPassword} placeholder="Confirm password" placeholderTextColor="#94a3b8" />
      <Pressable disabled={busy} onPress={handleSave} style={styles.saveBtn}>
        <Text style={styles.saveBtnText}>{busy ? 'Saving...' : (hasPassword ? 'Update Password' : 'Save Password')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginTop: 20, backgroundColor: '#fff', borderRadius: 16, borderWidth: 1, borderColor: '#e2e8f0', padding: 16, gap: 10 },
  title: { fontSize: 15, fontWeight: '800', color: '#0f172a' },
  sub: { fontSize: 12, color: '#64748b' },
  input: { backgroundColor: '#fff', borderWidth: 1.2, borderColor: '#cbd5e1', borderRadius: 10, paddingVertical: 10, paddingHorizontal: 12, fontSize: 13.5, color: '#0f172a' },
  verifyBtn: { backgroundColor: '#0f172a', paddingHorizontal: 14, paddingVertical: 11, borderRadius: 10 },
  verifyBtnText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  saveBtn: { backgroundColor: '#d71d2b', paddingVertical: 12, borderRadius: 10, alignItems: 'center', marginTop: 4 },
  saveBtnText: { color: '#fff', fontSize: 13.5, fontWeight: '700' },
  error: { color: '#dc2626', fontSize: 12, fontWeight: '600' },
  success: { color: '#15803d', fontSize: 12, fontWeight: '600' },
});
