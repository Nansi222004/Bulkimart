import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from './AppText';
import AppButton from './AppButton';
import AppInput from './AppInput';
import { InlineNotice } from './StateViews';
import {
  forgotDeliveryPassword,
  loginDeliveryEmailPassword,
  registerDeliveryEmailPassword,
  resetDeliveryPassword,
  sendDeliveryEmailOtp,
  verifyDeliveryEmailOtp,
} from '../services/delivery.api';
import { colors, spacing } from '../theme';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function EmailPasswordAuthSection({
  mode = 'login',
  initialView = 'password',
  prefillPhone = '',
  referralCode = '',
  onSuccess,
  onBackToPhone,
}) {
  const isRegister = mode === 'register';
  const [view, setView] = useState(initialView);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState(prefillPhone);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [timer, setTimer] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  useEffect(() => {
    setView(initialView);
    setOtp('');
    setOtpSent(false);
    setError('');
    setInfo('');
  }, [initialView, mode]);

  useEffect(() => {
    if (timer <= 0) return;
    const id = setTimeout(() => setTimer((t) => t - 1), 1000);
    return () => clearTimeout(id);
  }, [timer]);

  const cleanEmail = email.trim().toLowerCase();
  const cleanPhone = phone.replace(/\D/g, '').slice(-10);

  const handleSendOtp = async (purpose) => {
    setError('');
    setInfo('');
    if (purpose === 'fallback' && !cleanEmail && cleanPhone.length === 10) {
      // phone fallback
    } else if (!EMAIL_RE.test(cleanEmail)) {
      return setError('Enter a valid email address.');
    }
    if (purpose === 'register' && cleanPhone.length !== 10) {
      return setError('Enter a valid 10-digit mobile number.');
    }
    setBusy(true);
    try {
      const data = purpose === 'reset_password'
        ? await forgotDeliveryPassword({ email: cleanEmail })
        : await sendDeliveryEmailOtp({ email: cleanEmail || undefined, phone: cleanPhone || undefined, purpose, name: name.trim() || undefined });
      setOtpSent(true);
      setTimer(Number(data?.resendAfter) || 30);
      setInfo(data?.otp ? `Code sent (${data.otp})` : (data?.message || 'Verification code sent to your email.'));
    } catch (e) {
      setError(e?.message || 'Could not send verification code.');
    } finally {
      setBusy(false);
    }
  };

  const handlePasswordSubmit = async () => {
    setError('');
    setInfo('');
    if (!EMAIL_RE.test(cleanEmail)) return setError('Enter a valid email address.');
    if (password.length < 8) return setError('Password must be at least 8 characters.');
    if (isRegister) {
      if (name.trim().length < 2) return setError('Enter your full name.');
      if (cleanPhone.length !== 10) return setError('Enter a valid 10-digit mobile number.');
      if (password !== confirmPassword) return setError('Passwords do not match.');
      if (!otpSent) return handleSendOtp('register');
      if (!otp.trim()) return setError('Enter the email verification code.');
    }
    setBusy(true);
    try {
      const body = isRegister
        ? await registerDeliveryEmailPassword({
          email: cleanEmail,
          phone: cleanPhone,
          name: name.trim(),
          password,
          otp: otp.trim(),
          ...(referralCode ? { referralCode } : {}),
        })
        : await loginDeliveryEmailPassword({ email: cleanEmail, password });
      const res = await onSuccess?.(body, { intent: mode, name: name.trim() });
      if (res && !res.ok) setError(res.message || 'Sign-in failed.');
    } catch (e) {
      setError(e?.message || 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleEmailOtpVerify = async () => {
    setError('');
    if (!otp.trim()) return setError('Enter the verification code.');
    setBusy(true);
    try {
      const body = await verifyDeliveryEmailOtp({
        email: cleanEmail || undefined,
        phone: cleanPhone || undefined,
        otp: otp.trim(),
        purpose: !cleanEmail && cleanPhone.length === 10 ? 'fallback' : 'login',
      });
      const res = await onSuccess?.(body, { intent: 'login', name: body?.user?.name || '' });
      if (res && !res.ok) setError(res.message || 'Verification failed.');
    } catch (e) {
      setError(e?.message || 'Invalid verification code.');
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    setError('');
    if (!EMAIL_RE.test(cleanEmail)) return setError('Enter a valid email address.');
    if (!otp.trim()) return setError('Enter the verification code.');
    if (password.length < 8) return setError('Password must be at least 8 characters.');
    if (password !== confirmPassword) return setError('Passwords do not match.');
    setBusy(true);
    try {
      const res = await resetDeliveryPassword({ email: cleanEmail, otp: otp.trim(), password });
      setInfo(res?.message || 'Password updated. Sign in below.');
      setView('password');
      setOtp('');
      setOtpSent(false);
      setPassword('');
      setConfirmPassword('');
    } catch (e) {
      setError(e?.message || 'Could not reset password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: spacing.md }}>
      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
      {info ? <InlineNotice tone="success">{info}</InlineNotice> : null}

      {view === 'forgot' ? (
        <>
          <AppInput label="Registered email" value={email} onChangeText={setEmail} editable={!otpSent && !busy} keyboardType="email-address" autoCapitalize="none" placeholder="you@example.com" />
          {!otpSent ? (
            <AppButton title="Send reset code" onPress={() => handleSendOtp('reset_password')} loading={busy} />
          ) : (
            <>
              <AppInput label="Verification code" value={otp} onChangeText={(v) => setOtp(v.replace(/\D/g, '').slice(0, 8))} keyboardType="number-pad" placeholder="6-digit code" />
              <AppInput label="New password" value={password} onChangeText={setPassword} secureTextEntry placeholder="Min 8 characters" />
              <AppInput label="Confirm password" value={confirmPassword} onChangeText={setConfirmPassword} secureTextEntry placeholder="Re-enter password" />
              <AppButton title="Reset password" onPress={handleReset} loading={busy} />
              <View style={styles.row}>
                <AppButton small variant="ghost" title={timer > 0 ? `Resend in ${timer}s` : 'Resend code'} disabled={timer > 0 || busy} onPress={() => handleSendOtp('reset_password')} />
                <AppButton small variant="ghost" title="Back to Sign in" onPress={() => { setView('password'); setOtpSent(false); setOtp(''); }} />
              </View>
            </>
          )}
        </>
      ) : view === 'email_otp' ? (
        <>
          <AppInput label="Email address" value={email} onChangeText={setEmail} editable={!otpSent && !busy} keyboardType="email-address" autoCapitalize="none" placeholder="you@example.com" />
          {!email && cleanPhone.length === 10 ? <Text style={{ fontSize: 12, color: colors.textSecondary }}>Or we can use the email linked to +91 {cleanPhone}.</Text> : null}
          {!otpSent ? (
            <AppButton title="Send email code" onPress={() => handleSendOtp(!cleanEmail && cleanPhone.length === 10 ? 'fallback' : 'login')} loading={busy} />
          ) : (
            <>
              <AppInput label="Email verification code" value={otp} onChangeText={(v) => setOtp(v.replace(/\D/g, '').slice(0, 8))} keyboardType="number-pad" placeholder="6-digit code" />
              <AppButton title="Verify & sign in" onPress={handleEmailOtpVerify} loading={busy} />
              <View style={styles.row}>
                <AppButton small variant="ghost" title={timer > 0 ? `Resend in ${timer}s` : 'Resend code'} disabled={timer > 0 || busy} onPress={() => handleSendOtp(!cleanEmail && cleanPhone.length === 10 ? 'fallback' : 'login')} />
                <AppButton small variant="ghost" title="Change email" onPress={() => { setOtpSent(false); setOtp(''); }} />
              </View>
            </>
          )}
        </>
      ) : (
        <>
          {isRegister ? (
            <>
              <AppInput label="Full name" value={name} onChangeText={setName} editable={!otpSent && !busy} placeholder="As printed on your ID" />
              <AppInput label="10-digit mobile number" value={phone} onChangeText={(v) => setPhone(v.replace(/\D/g, '').slice(0, 10))} editable={!otpSent && !busy} keyboardType="phone-pad" placeholder="9876543210" />
            </>
          ) : null}
          <AppInput label="Email address" value={email} onChangeText={setEmail} editable={!(isRegister && otpSent) && !busy} keyboardType="email-address" autoCapitalize="none" placeholder="you@example.com" />
          <AppInput label="Password" value={password} onChangeText={setPassword} editable={!busy} secureTextEntry placeholder={isRegister ? 'Min 8 characters' : 'Enter password'} />
          {isRegister ? <AppInput label="Confirm password" value={confirmPassword} onChangeText={setConfirmPassword} editable={!busy} secureTextEntry placeholder="Re-enter password" /> : null}
          {isRegister && otpSent ? <AppInput label="Email verification code" value={otp} onChangeText={(v) => setOtp(v.replace(/\D/g, '').slice(0, 8))} keyboardType="number-pad" placeholder="6-digit code" /> : null}
          <AppButton title={isRegister ? (otpSent ? 'Verify & register' : 'Send email code') : 'Sign in with password'} onPress={handlePasswordSubmit} loading={busy} />
          {!isRegister ? (
            <View style={styles.row}>
              <AppButton small variant="ghost" title="Forgot password?" onPress={() => { setView('forgot'); setError(''); setInfo(''); }} />
              <AppButton small variant="ghost" title="Use Email OTP" onPress={() => { setView('email_otp'); setError(''); setInfo(''); }} />
            </View>
          ) : null}
        </>
      )}

      {onBackToPhone ? <AppButton small variant="ghost" title="Use Phone OTP instead →" onPress={onBackToPhone} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between' },
});
