import React, { useEffect, useState } from 'react';
import PasswordInput from './PasswordInput';
import RegistrationTerms from './RegistrationTerms';
import {
  forgotPasswordApi,
  loginEmailPasswordApi,
  registerEmailPasswordApi,
  resetPasswordApi,
  sendEmailOtpApi,
  verifyEmailOtpApi,
} from '../utils/emailPasswordAuth';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function EmailPasswordAuthPanel({
  portal = 'user',
  mode = 'login',
  initialView = 'password', // 'password' | 'email_otp' | 'forgot'
  prefillPhone = '',
  prefillEmail = '',
  referralCode = '',
  onSuccess,
  onBackToPhone,
}) {
  const isRegister = mode === 'register';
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
      // Allow phone lookup for fallback
    } else if (!EMAIL_RE.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (purpose === 'register' && cleanPhone.length !== 10) {
      setError('Please enter a valid 10-digit mobile number.');
      return;
    }
    setBusy(true);
    try {
      const data = purpose === 'reset_password'
        ? await forgotPasswordApi({ email: cleanEmail })
        : await sendEmailOtpApi({
          email: cleanEmail || undefined,
          phone: cleanPhone || undefined,
          portal,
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

  const handlePasswordSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setInfo('');
    if (!EMAIL_RE.test(cleanEmail)) return setError('Please enter a valid email address.');
    if (password.length < 8) return setError('Password must be at least 8 characters.');

    if (isRegister) {
      if (cleanPhone.length !== 10) return setError('Please enter a valid 10-digit mobile number.');
      if (password !== confirmPassword) return setError('Passwords do not match.');
      if (!agreeTerms) return setError('Please accept the Terms & Conditions to continue.');
      if (!otpSent) {
        await handleSendOtp('register');
        return;
      }
      if (!otp.trim()) return setError('Please enter the email verification code.');
    }

    setBusy(true);
    try {
      const data = isRegister
        ? await registerEmailPasswordApi({
          email: cleanEmail,
          phone: cleanPhone,
          name: name.trim(),
          password,
          otp: otp.trim(),
          portal,
          ...(referralCode ? { referralCode } : {}),
        })
        : await loginEmailPasswordApi({
          email: cleanEmail,
          password,
          portal,
        });
      await onSuccess?.(data);
    } catch (err) {
      setError(err.message || 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleEmailOtpVerify = async (e) => {
    e.preventDefault();
    setError('');
    if (!otp.trim()) return setError('Please enter the verification code.');
    setBusy(true);
    try {
      const data = await verifyEmailOtpApi({
        email: cleanEmail || undefined,
        phone: cleanPhone || undefined,
        otp: otp.trim(),
        portal,
        purpose: view === 'email_otp' && !cleanEmail && cleanPhone.length === 10 ? 'fallback' : 'login',
      });
      await onSuccess?.(data);
    } catch (err) {
      setError(err.message || 'Invalid verification code.');
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async (e) => {
    e.preventDefault();
    setError('');
    if (!EMAIL_RE.test(cleanEmail)) return setError('Please enter a valid email address.');
    if (!otp.trim()) return setError('Please enter the verification code.');
    if (password.length < 8) return setError('Password must be at least 8 characters.');
    if (password !== confirmPassword) return setError('Passwords do not match.');
    setBusy(true);
    try {
      const res = await resetPasswordApi({ email: cleanEmail, otp: otp.trim(), password });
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

  const inputCls = 'w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#d71d2b]/20 focus:border-[#d71d2b]';
  const primaryBtnCls = 'w-full py-3 rounded-xl bg-[#d71d2b] hover:bg-[#b71622] disabled:opacity-60 text-white font-semibold text-sm transition cursor-pointer';

  return (
    <div className="space-y-4">
      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-700 font-medium">
          {error}
        </div>
      )}
      {info && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs sm:text-sm text-emerald-700 font-medium">
          {info}
        </div>
      )}

      {view === 'forgot' && (
        <form onSubmit={handleResetPassword} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Registered Email</label>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className={inputCls} disabled={otpSent} />
          </div>

          {!otpSent ? (
            <button type="button" onClick={() => handleSendOtp('reset_password')} disabled={busy} className={primaryBtnCls}>
              {busy ? 'Sending code...' : 'Send Reset Code'}
            </button>
          ) : (
            <>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Email Verification Code</label>
                <input type="text" inputMode="numeric" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 8))} placeholder="6-digit code" className={inputCls} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">New Password</label>
                <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Min 8 characters" className={inputCls} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Confirm New Password</label>
                <PasswordInput value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="Re-enter password" className={inputCls} />
              </div>
              <button type="submit" disabled={busy} className={primaryBtnCls}>
                {busy ? 'Resetting...' : 'Reset Password'}
              </button>
              <div className="flex items-center justify-between text-xs text-slate-500">
                <button type="button" disabled={timer > 0 || busy} onClick={() => handleSendOtp('reset_password')} className="text-[#d71d2b] font-medium disabled:opacity-50">
                  {timer > 0 ? `Resend in ${timer}s` : 'Resend code'}
                </button>
                <button type="button" onClick={() => { setView('password'); setOtpSent(false); setOtp(''); }} className="hover:text-slate-800">
                  Back to Sign In
                </button>
              </div>
            </>
          )}
        </form>
      )}

      {view === 'email_otp' && (
        <form onSubmit={handleEmailOtpVerify} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Email Address</label>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className={inputCls} disabled={otpSent} />
            {!email && cleanPhone.length === 10 && (
              <p className="text-[11px] text-slate-500 mt-1">Or we can look up the email linked to +91 {cleanPhone}.</p>
            )}
          </div>

          {!otpSent ? (
            <button
              type="button"
              onClick={() => handleSendOtp(!cleanEmail && cleanPhone.length === 10 ? 'fallback' : 'login')}
              disabled={busy}
              className={primaryBtnCls}
            >
              {busy ? 'Sending code...' : 'Send Email Verification Code'}
            </button>
          ) : (
            <>
              <p className="text-xs text-slate-600">Enter the code sent to <strong>{maskedEmail || cleanEmail}</strong>.</p>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Verification Code</label>
                <input type="text" inputMode="numeric" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 8))} placeholder="6-digit code" className={inputCls} />
              </div>
              <button type="submit" disabled={busy} className={primaryBtnCls}>
                {busy ? 'Verifying...' : 'Verify & Sign In'}
              </button>
              <div className="flex items-center justify-between text-xs text-slate-500">
                <button
                  type="button"
                  disabled={timer > 0 || busy}
                  onClick={() => handleSendOtp(!cleanEmail && cleanPhone.length === 10 ? 'fallback' : 'login')}
                  className="text-[#d71d2b] font-medium disabled:opacity-50"
                >
                  {timer > 0 ? `Resend in ${timer}s` : 'Resend code'}
                </button>
                <button type="button" onClick={() => { setOtpSent(false); setOtp(''); }} className="hover:text-slate-800">
                  Change email
                </button>
              </div>
            </>
          )}
        </form>
      )}

      {view === 'password' && (
        <form onSubmit={handlePasswordSubmit} className="space-y-3.5">
          {isRegister && (
            <>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Full Name</label>
                <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" className={inputCls} disabled={otpSent} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">10-Digit Mobile Number</label>
                <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))} placeholder="9876543210" className={inputCls} disabled={otpSent} />
              </div>
            </>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Email Address</label>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className={inputCls} disabled={isRegister && otpSent} />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Password</label>
            <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} placeholder={isRegister ? 'Min 8 characters' : 'Enter your password'} className={inputCls} />
          </div>

          {isRegister && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Confirm Password</label>
              <PasswordInput value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="Re-enter password" className={inputCls} />
            </div>
          )}

          {isRegister && otpSent && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Email Verification Code</label>
              <input type="text" inputMode="numeric" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 8))} placeholder="6-digit code sent to your email" className={inputCls} />
              <div className="mt-1 flex justify-end">
                <button type="button" disabled={timer > 0 || busy} onClick={() => handleSendOtp('register')} className="text-xs text-[#d71d2b] font-medium disabled:opacity-50">
                  {timer > 0 ? `Resend in ${timer}s` : 'Resend code'}
                </button>
              </div>
            </div>
          )}

          {isRegister && (
            <RegistrationTerms checked={agreeTerms} onChange={setAgreeTerms} portal={portal === 'user' ? 'customer' : portal} />
          )}

          <button type="submit" disabled={busy} className={primaryBtnCls}>
            {busy
              ? 'Please wait...'
              : isRegister
                ? (otpSent ? 'Verify & Create Account' : 'Send Email Verification Code')
                : 'Sign In with Password'}
          </button>

          {!isRegister && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 pt-1">
              <button type="button" onClick={() => { setView('forgot'); setError(''); setInfo(''); }} className="text-[#d71d2b] font-medium hover:underline">
                Forgot password?
              </button>
              <button type="button" onClick={() => { setView('email_otp'); setError(''); setInfo(''); }} className="text-slate-700 font-medium hover:underline">
                Sign in with Email OTP instead
              </button>
            </div>
          )}
        </form>
      )}

      {onBackToPhone && (
        <div className="pt-2 border-t border-slate-100 text-center">
          <button type="button" onClick={onBackToPhone} className="text-xs font-semibold text-slate-600 hover:text-slate-900">
            Use Phone OTP instead →
          </button>
        </div>
      )}
    </div>
  );
}
