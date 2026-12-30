import React, { useState } from 'react';
import { View } from 'react-native';
import { Card, SectionTitle } from './Card';
import AppButton from './AppButton';
import AppInput from './AppInput';
import { InlineNotice } from './StateViews';
import { sendSellerEmailOtp, setSellerAccountPassword } from '../services/auth.api';
import { spacing } from '../theme';

export default function AccountPasswordCard({ user, onUpdated }) {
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
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return setError('Enter a valid email address.');
    setBusy(true);
    try {
      const res = await sendSellerEmailOtp({ email: clean, purpose: 'verify_email', userId: user?._id, name: user?.name });
      setOtpSent(true);
      setSuccess(res?.otp ? `Code sent (${res.otp})` : (res?.message || 'Verification code sent.'));
    } catch (e) {
      setError(e?.message || 'Could not send verification code.');
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async () => {
    setError('');
    setSuccess('');
    if (hasPassword && !currentPassword) return setError('Enter your current password.');
    if (password.length < 8) return setError('Password must be at least 8 characters.');
    if (password !== confirmPassword) return setError('Passwords do not match.');
    if (needsEmailVerify && !emailOtp.trim()) return setError('Verify your email address with the OTP code first.');

    setBusy(true);
    try {
      const res = await setSellerAccountPassword({
        password,
        ...(hasPassword ? { currentPassword } : {}),
        ...(needsEmailVerify ? { email: email.trim().toLowerCase(), emailOtp: emailOtp.trim() } : {}),
      });
      setSuccess(res?.message || 'Password saved.');
      setCurrentPassword('');
      setPassword('');
      setConfirmPassword('');
      setEmailOtp('');
      setOtpSent(false);
      onUpdated?.(res?.user);
    } catch (e) {
      setError(e?.message || 'Could not save password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <SectionTitle icon="lock" title={hasPassword ? 'Change password & email' : 'Set password & email fallback'} />
      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
      {success ? <InlineNotice tone="success">{success}</InlineNotice> : null}
      <View style={{ gap: spacing.sm }}>
        <AppInput label="Email address" value={email} onChangeText={(v) => { setEmail(v); setOtpSent(false); }} keyboardType="email-address" autoCapitalize="none" placeholder="you@example.com" />
        {needsEmailVerify ? (
          <AppButton small variant="secondary" title={otpSent ? 'Resend verification code' : 'Send email verification code'} onPress={handleSendCode} loading={busy} />
        ) : null}
        {needsEmailVerify && otpSent ? (
          <AppInput label="Email verification code" value={emailOtp} onChangeText={(v) => setEmailOtp(v.replace(/\D/g, '').slice(0, 8))} keyboardType="number-pad" placeholder="6-digit code" />
        ) : null}
        {hasPassword ? <AppInput label="Current password" value={currentPassword} onChangeText={setCurrentPassword} secureTextEntry placeholder="Current password" /> : null}
        <AppInput label={hasPassword ? 'New password' : 'Password'} value={password} onChangeText={setPassword} secureTextEntry placeholder="Min 8 characters" />
        <AppInput label="Confirm password" value={confirmPassword} onChangeText={setConfirmPassword} secureTextEntry placeholder="Re-enter password" />
        <AppButton title={hasPassword ? 'Update password' : 'Save password'} onPress={handleSave} loading={busy} />
      </View>
    </Card>
  );
}
