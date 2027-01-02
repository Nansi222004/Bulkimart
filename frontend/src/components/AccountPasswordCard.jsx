import React, { useState } from 'react';
import PasswordInput from './PasswordInput';
import { sendEmailOtpApi, setAccountPasswordApi } from '../utils/emailPasswordAuth';

export default function AccountPasswordCard({ user, token, portal = 'user', onUpdated }) {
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

  const handleSendVerifyOtp = async () => {
    setError('');
    setSuccess('');
    const clean = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      setError('Please enter a valid email address.');
      return;
    }
    setBusy(true);
    try {
      const res = await sendEmailOtpApi({
        email: clean,
        portal,
        purpose: 'verify_email',
        userId: user?._id,
        name: user?.name,
      });
      setOtpSent(true);
      setSuccess(res.otp ? `Verification code sent (${res.otp})` : (res.message || 'Verification code sent to your email.'));
    } catch (err) {
      setError(err.message || 'Failed to send verification code.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (hasPassword && !currentPassword) return setError('Please enter your current password.');
    if (password.length < 8) return setError('New password must be at least 8 characters.');
    if (password !== confirmPassword) return setError('Passwords do not match.');
    if (needsEmailVerify && !emailOtp.trim()) return setError('Please verify your email address with the OTP code first.');

    setBusy(true);
    try {
      const res = await setAccountPasswordApi(token, {
        password,
        ...(hasPassword ? { currentPassword } : {}),
        ...(needsEmailVerify ? { email: email.trim().toLowerCase(), emailOtp: emailOtp.trim() } : {}),
      });
      setSuccess(res.message || 'Password saved successfully.');
      setCurrentPassword('');
      setPassword('');
      setConfirmPassword('');
      setEmailOtp('');
      setOtpSent(false);
      if (res.user) onUpdated?.(res.user);
    } catch (err) {
      setError(err.message || 'Could not update password.');
    } finally {
      setBusy(false);
    }
  };

  const inputCls = 'w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#d71d2b]/20 focus:border-[#d71d2b]';

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 space-y-4">
      <div>
        <h3 className="text-base font-bold text-slate-900">
          {hasPassword ? 'Change Password & Email' : 'Set Password & Email Fallback'}
        </h3>
        <p className="text-xs text-slate-500 mt-0.5">
          {hasPassword
            ? 'Update your account password or verified fallback email.'
            : 'Add a password and verified email so you can sign in even if SMS OTP is unavailable.'}
        </p>
      </div>

      {error && <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium">{error}</div>}
      {success && <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-700 font-medium">{success}</div>}

      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            Email Address {isVerified && email.trim().toLowerCase() === currentUserEmail.toLowerCase() ? '(Verified)' : '(Verification required)'}
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input type="email" value={email} onChange={(e) => { setEmail(e.target.value); setOtpSent(false); }} placeholder="you@example.com" className={inputCls} />
            {needsEmailVerify && (
              <button
                type="button"
                onClick={handleSendVerifyOtp}
                disabled={busy}
                className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold whitespace-nowrap disabled:opacity-60"
              >
                {otpSent ? 'Resend Code' : 'Verify Email'}
              </button>
            )}
          </div>
        </div>

        {needsEmailVerify && otpSent && (
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Email Verification Code</label>
            <input type="text" inputMode="numeric" value={emailOtp} onChange={(e) => setEmailOtp(e.target.value.replace(/\D/g, '').slice(0, 8))} placeholder="Enter 6-digit code" className={inputCls} />
          </div>
        )}

        {hasPassword && (
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Current Password</label>
            <PasswordInput value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} placeholder="Enter current password" className={inputCls} />
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">{hasPassword ? 'New Password' : 'Password'}</label>
            <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Min 8 characters" className={inputCls} />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Confirm Password</label>
            <PasswordInput value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} placeholder="Re-enter password" className={inputCls} />
          </div>
        </div>

        <button
          type="submit"
          disabled={busy}
          className="px-5 py-2.5 rounded-xl bg-[#d71d2b] hover:bg-[#b71622] text-white text-sm font-semibold disabled:opacity-60"
        >
          {busy ? 'Saving...' : (hasPassword ? 'Update Password' : 'Save Password')}
        </button>
      </form>
    </div>
  );
}
