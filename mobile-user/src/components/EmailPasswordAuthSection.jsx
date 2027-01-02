import React, { useEffect, useState } from 'react';
import PasswordInput from './PasswordInput';
import { Pressable, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { request as apiRequest } from '../api/client';
import { Text, TextInput } from './ui';
import RegistrationTerms from './RegistrationTerms';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function EmailPasswordAuthSection({
  isLogin,
  initialView = 'password', // 'password' | 'email_otp' | 'forgot'
  prefillPhone = '',
  prefillEmail = '',
  referralCode = '',
  submitColors = ['#08b9e8', '#078ccb'],
  accentColor = '#08b9e8',
  onSuccess,
  onBackToPhone,
}) {
  const isRegister = !isLogin;
  const [view, setView] = useState(initialView);
  const [email, setEmail] = useState(prefillEmail);
  const [phone, setPhone] = useState(prefillPhone);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [maskedEmail, setMaskedEmail] = useState('');
  const [timer, setTimer] = useState(0);
  const [agreeTerms, setAgreeTerms] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  useEffect(() => {
    setView(initialView);
    setOtp('');
    setOtpSent(false);
    setError('');
    setInfo('');
  }, [initialView, isLogin]);

  useEffect(() => {
    if (timer <= 0) return;
    const id = setTimeout(() => setTimer((t) => t - 1), 1000);
    return () => clearTimeout(id);
  }, [timer]);

  const cleanEmail = email.trim().toLowerCase();
  const cleanPhone = phone.replace(/\D/g, '').slice(-10);

  const callApi = async (path, body) => {
    const { ok, body: data } = await apiRequest(path, { method: 'POST', auth: false, body });
    if (!ok) throw new Error(data?.message || 'Request failed');
    return data;
  };

  const handleSendOtp = async (purpose) => {
    setError('');
    setInfo('');
    if (purpose === 'fallback' && !cleanEmail && cleanPhone.length === 10) {
      // phone fallback
    } else if (!EMAIL_RE.test(cleanEmail)) {
      return setError('Please enter a valid email address.');
    }
    if (purpose === 'register' && cleanPhone.length !== 10) {
      return setError('Please enter a valid 10-digit mobile number.');
    }
    setBusy(true);
    try {
      const data = purpose === 'reset_password'
        ? await callApi('/api/auth/password/forgot', { email: cleanEmail })
        : await callApi('/api/auth/email/send-otp', {
          email: cleanEmail || undefined,
          phone: cleanPhone || undefined,
          portal: 'user',
          purpose,
          name: name.trim() || undefined,
        });
      setOtpSent(true);
      setMaskedEmail(data.maskedEmail || cleanEmail);
      setTimer(Number(data.resendAfter) || 30);
      setInfo(data.otp ? `Code sent (${data.otp})` : (data.message || 'Verification code sent to your email.'));
    } catch (err) {
      setError(err.message || 'Could not send email verification code.');
    } finally {
      setBusy(false);
    }
  };

  const handlePasswordSubmit = async () => {
    setError('');
    setInfo('');
    if (!EMAIL_RE.test(cleanEmail)) return setError('Please enter a valid email address.');
    if (password.length < 8) return setError('Password must be at least 8 characters.');

    if (isRegister) {
      if (!name.trim()) return setError('Please enter your full name.');
      if (cleanPhone.length !== 10) return setError('Please enter a valid 10-digit mobile number.');
      if (password !== confirmPassword) return setError('Passwords do not match.');
      if (!agreeTerms) return setError('Please accept the Terms & Conditions to continue.');
      if (!otpSent) return handleSendOtp('register');
      if (!otp.trim()) return setError('Please enter the email verification code.');
    }

    setBusy(true);
    try {
      const data = isRegister
        ? await callApi('/api/auth/email/register', {
          email: cleanEmail,
          phone: cleanPhone,
          name: name.trim(),
          password,
          otp: otp.trim(),
          portal: 'user',
          ...(referralCode ? { referralCode } : {}),
        })
        : await callApi('/api/auth/email/login', {
          email: cleanEmail,
          password,
          portal: 'user',
        });
      await onSuccess?.(data);
    } catch (err) {
      setError(err.message || 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleEmailOtpVerify = async () => {
    setError('');
    if (!otp.trim()) return setError('Please enter the verification code.');
    setBusy(true);
    try {
      const data = await callApi('/api/auth/email/verify-otp', {
        email: cleanEmail || undefined,
        phone: cleanPhone || undefined,
        otp: otp.trim(),
        portal: 'user',
        purpose: !cleanEmail && cleanPhone.length === 10 ? 'fallback' : 'login',
      });
      await onSuccess?.(data);
    } catch (err) {
      setError(err.message || 'Invalid verification code.');
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async () => {
    setError('');
    if (!EMAIL_RE.test(cleanEmail)) return setError('Please enter a valid email address.');
    if (!otp.trim()) return setError('Please enter the verification code.');
    if (password.length < 8) return setError('Password must be at least 8 characters.');
    if (password !== confirmPassword) return setError('Passwords do not match.');
    setBusy(true);
    try {
      const res = await callApi('/api/auth/password/reset', { email: cleanEmail, otp: otp.trim(), password });
      setInfo(res.message || 'Password updated. You can now sign in.');
      setView('password');
      setOtp('');
      setOtpSent(false);
      setPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError(err.message || 'Could not reset password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: 14 }}>
      {error ? <Text style={styles.errorBanner}>{error}</Text> : null}
      {info ? <Text style={styles.infoBanner}>{info}</Text> : null}

      {view === 'forgot' ? (
        <>
          <Text style={styles.label}>REGISTERED EMAIL</Text>
          <TextInput style={styles.input} value={email} onChangeText={setEmail} editable={!otpSent && !busy} keyboardType="email-address" autoCapitalize="none" placeholder="you@example.com" placeholderTextColor="#94a3b8" />
          {!otpSent ? (
            <Pressable disabled={busy} onPress={() => handleSendOtp('reset_password')}>
              <LinearGradient colors={submitColors} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.submit}>
                <Text style={styles.submitText}>{busy ? 'Sending...' : 'Send Reset Code'}</Text>
              </LinearGradient>
            </Pressable>
          ) : (
            <>
              <Text style={styles.label}>EMAIL VERIFICATION CODE</Text>
              <TextInput style={styles.input} value={otp} onChangeText={(v) => setOtp(v.replace(/\D/g, '').slice(0, 8))} keyboardType="number-pad" placeholder="6-digit code" placeholderTextColor="#94a3b8" />
              <Text style={styles.label}>NEW PASSWORD</Text>
              <PasswordInput style={styles.input} value={password} onChangeText={setPassword} placeholder="Min 8 characters" placeholderTextColor="#94a3b8" />
              <Text style={styles.label}>CONFIRM NEW PASSWORD</Text>
              <PasswordInput style={styles.input} value={confirmPassword} onChangeText={setConfirmPassword} placeholder="Re-enter password" placeholderTextColor="#94a3b8" />
              <Pressable disabled={busy} onPress={handleResetPassword}>
                <LinearGradient colors={submitColors} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.submit}>
                  <Text style={styles.submitText}>{busy ? 'Resetting...' : 'Reset Password'}</Text>
                </LinearGradient>
              </Pressable>
              <View style={styles.rowBetween}>
                <Pressable disabled={timer > 0 || busy} onPress={() => handleSendOtp('reset_password')}>
                  <Text style={[styles.link, { color: accentColor, opacity: timer > 0 ? 0.5 : 1 }]}>{timer > 0 ? `Resend in ${timer}s` : 'Resend code'}</Text>
                </Pressable>
                <Pressable onPress={() => { setView('password'); setOtpSent(false); setOtp(''); }}>
                  <Text style={[styles.link, { color: '#64748b' }]}>Back to Sign In</Text>
                </Pressable>
              </View>
            </>
          )}
        </>
      ) : view === 'email_otp' ? (
        <>
          <Text style={styles.label}>EMAIL ADDRESS</Text>
          <TextInput style={styles.input} value={email} onChangeText={setEmail} editable={!otpSent && !busy} keyboardType="email-address" autoCapitalize="none" placeholder="you@example.com" placeholderTextColor="#94a3b8" />
          {!email && cleanPhone.length === 10 ? <Text style={styles.hint}>Or we will look up the email linked to +91 {cleanPhone}.</Text> : null}
          {!otpSent ? (
            <Pressable disabled={busy} onPress={() => handleSendOtp(!cleanEmail && cleanPhone.length === 10 ? 'fallback' : 'login')}>
              <LinearGradient colors={submitColors} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.submit}>
                <Text style={styles.submitText}>{busy ? 'Sending...' : 'Send Email Code'}</Text>
              </LinearGradient>
            </Pressable>
          ) : (
            <>
              <Text style={styles.hint}>Enter the code sent to {maskedEmail || cleanEmail}</Text>
              <TextInput style={styles.input} value={otp} onChangeText={(v) => setOtp(v.replace(/\D/g, '').slice(0, 8))} keyboardType="number-pad" placeholder="6-digit code" placeholderTextColor="#94a3b8" />
              <Pressable disabled={busy} onPress={handleEmailOtpVerify}>
                <LinearGradient colors={submitColors} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.submit}>
                  <Text style={styles.submitText}>{busy ? 'Verifying...' : 'Verify & Sign In'}</Text>
                </LinearGradient>
              </Pressable>
              <View style={styles.rowBetween}>
                <Pressable disabled={timer > 0 || busy} onPress={() => handleSendOtp(!cleanEmail && cleanPhone.length === 10 ? 'fallback' : 'login')}>
                  <Text style={[styles.link, { color: accentColor, opacity: timer > 0 ? 0.5 : 1 }]}>{timer > 0 ? `Resend in ${timer}s` : 'Resend code'}</Text>
                </Pressable>
                <Pressable onPress={() => { setOtpSent(false); setOtp(''); }}>
                  <Text style={[styles.link, { color: '#64748b' }]}>Change email</Text>
                </Pressable>
              </View>
            </>
          )}
        </>
      ) : (
        <>
          {isRegister ? (
            <>
              <Text style={styles.label}>FULL NAME</Text>
              <TextInput style={styles.input} value={name} onChangeText={setName} editable={!otpSent && !busy} placeholder="Your name" placeholderTextColor="#94a3b8" />
              <Text style={styles.label}>10-DIGIT MOBILE NUMBER</Text>
              <TextInput style={styles.input} value={phone} onChangeText={(v) => setPhone(v.replace(/\D/g, '').slice(0, 10))} editable={!otpSent && !busy} keyboardType="phone-pad" placeholder="9876543210" placeholderTextColor="#94a3b8" />
            </>
          ) : null}
          <Text style={styles.label}>EMAIL ADDRESS</Text>
          <TextInput style={styles.input} value={email} onChangeText={setEmail} editable={!(isRegister && otpSent) && !busy} keyboardType="email-address" autoCapitalize="none" placeholder="you@example.com" placeholderTextColor="#94a3b8" />
          <Text style={styles.label}>PASSWORD</Text>
          <PasswordInput style={styles.input} value={password} onChangeText={setPassword} editable={!busy} placeholder={isRegister ? 'Min 8 characters' : 'Enter your password'} placeholderTextColor="#94a3b8" />
          {isRegister ? (
            <>
              <Text style={styles.label}>CONFIRM PASSWORD</Text>
              <PasswordInput style={styles.input} value={confirmPassword} onChangeText={setConfirmPassword} editable={!busy} placeholder="Re-enter password" placeholderTextColor="#94a3b8" />
            </>
          ) : null}
          {isRegister && otpSent ? (
            <>
              <Text style={styles.label}>EMAIL VERIFICATION CODE</Text>
              <TextInput style={styles.input} value={otp} onChangeText={(v) => setOtp(v.replace(/\D/g, '').slice(0, 8))} keyboardType="number-pad" placeholder="6-digit code" placeholderTextColor="#94a3b8" />
            </>
          ) : null}
          {isRegister ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Pressable onPress={() => setAgreeTerms((v) => !v)} style={[styles.checkbox, agreeTerms && { backgroundColor: accentColor, borderColor: accentColor }]}>
                {agreeTerms ? <Text style={{ color: '#fff', fontSize: 12, fontWeight: '900' }}>✓</Text> : null}
              </Pressable>
              <Text style={{ fontSize: 12.5, color: '#475569', flexShrink: 1 }}>I agree to the <RegistrationTerms audience="user" /></Text>
            </View>
          ) : null}
          <Pressable disabled={busy} onPress={handlePasswordSubmit}>
            <LinearGradient colors={submitColors} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.submit}>
              <Text style={styles.submitText}>
                {busy ? 'Please wait...' : isRegister ? (otpSent ? 'Verify & Register' : 'Send Email Code') : 'Sign In with Password'}
              </Text>
            </LinearGradient>
          </Pressable>
          {!isRegister ? (
            <View style={styles.rowBetween}>
              <Pressable onPress={() => { setView('forgot'); setError(''); setInfo(''); }}>
                <Text style={[styles.link, { color: accentColor }]}>Forgot password?</Text>
              </Pressable>
              <Pressable onPress={() => { setView('email_otp'); setError(''); setInfo(''); }}>
                <Text style={[styles.link, { color: '#475569' }]}>Use Email OTP</Text>
              </Pressable>
            </View>
          ) : null}
        </>
      )}

      {onBackToPhone ? (
        <Pressable onPress={onBackToPhone} style={{ alignItems: 'center', paddingTop: 6 }}>
          <Text style={[styles.link, { color: '#64748b' }]}>Use Phone OTP instead →</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 11, fontWeight: '700', color: '#475569', letterSpacing: 0.25 },
  input: { backgroundColor: '#fff', borderWidth: 1.5, borderColor: '#cbd5e1', borderRadius: 10, paddingVertical: 11, paddingHorizontal: 14, fontSize: 14, color: '#0f172a' },
  checkbox: { width: 20, height: 20, borderRadius: 4, borderWidth: 1.5, borderColor: '#94a3b8', alignItems: 'center', justifyContent: 'center' },
  submit: { borderRadius: 12, padding: 14, alignItems: 'center', marginTop: 4, elevation: 4 },
  submitText: { color: '#fff', fontSize: 14, fontWeight: '800' },
  errorBanner: { backgroundColor: 'rgba(239,68,68,0.12)', borderWidth: 1, borderColor: 'rgba(239,68,68,0.3)', borderRadius: 10, padding: 10, color: '#dc2626', fontSize: 12.5, textAlign: 'center' },
  infoBanner: { backgroundColor: 'rgba(16,185,129,0.12)', borderWidth: 1, borderColor: 'rgba(16,185,129,0.3)', borderRadius: 10, padding: 10, color: '#059669', fontSize: 12.5, textAlign: 'center' },
  hint: { fontSize: 12, color: '#64748b' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  link: { fontSize: 12.5, fontWeight: '700' },
});
