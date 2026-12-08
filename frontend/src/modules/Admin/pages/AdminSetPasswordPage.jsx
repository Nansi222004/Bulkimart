import React, { useEffect, useState } from 'react';
import { apiUrl } from '../../../utils/api';
import BrandLogo from '../../../components/BrandLogo';
import './AdminLoginPage.css';

/**
 * RBAC Phase 1 — /admin/set-password?token=… from the email a new staff member (or a password reset) receives.
 * The token is read from the address bar, removed from it at once (so it is not left in history or shared by
 * a copied URL), checked, and used once. Choosing a password ends every existing session of the account.
 */
const field = { display: 'grid', gap: 6, fontSize: 14, fontWeight: 600, color: '#172b4d' };
const input = { padding: '12px 14px', borderRadius: 10, border: '1px solid #cbd5e1', fontSize: 15 };
const button = { padding: '12px 16px', borderRadius: 10, border: 0, background: '#d71d2b', color: '#fff', fontWeight: 700, fontSize: 15, cursor: 'pointer' };
const note = { margin: 0, fontSize: 13, color: '#64748b', lineHeight: 1.5 };

export const passwordProblem = (password, confirm) => {
  if (password.length < 10) return 'Use at least 10 characters.';
  if (password.length > 128) return 'Use 128 characters or fewer.';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'Use letters and numbers.';
  if (confirm !== password) return 'The two passwords do not match.';
  return null;
};

const post = async (path, body) => {
  const response = await fetch(apiUrl(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || 'Something went wrong. Try again.');
  return data;
};

export default function AdminSetPasswordPage() {
  const [token] = useState(() => new URLSearchParams(window.location.search).get('token') || '');
  const [state, setState] = useState({ loading: true });
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    window.history.replaceState(null, '', '/admin/set-password');
    if (!token) { setState({ invalid: 'This link is incomplete. Open the link from your email again.' }); return; }
    post('/api/auth/admin/password-link/check', { token })
      .then((res) => setState({ account: res.data }))
      .catch((e) => setState({ invalid: e.message }));
  }, [token]);

  const problem = passwordProblem(password, confirm);
  const submit = async (event) => {
    event.preventDefault();
    if (problem) { setError(problem); return; }
    setBusy(true); setError('');
    try {
      const res = await post('/api/auth/admin/password-link', { token, password });
      setState({ done: res.message || 'Password saved.' });
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const goToSignIn = () => { window.location.assign('/admin'); };

  return (
    <div className="admin-auth-page">
      <div className="admin-auth-card" style={{ display: 'grid', gap: 16 }}>
        <div className="admin-auth-header"><BrandLogo variant="full" /><h2 style={{ margin: '8px 0 0' }}>{state.account?.purpose === 'reset' ? 'Reset your password' : 'Set your password'}</h2></div>
        {state.loading && <p role="status" style={note}>Checking your link…</p>}
        {state.invalid && <><p role="alert" style={{ ...note, color: '#b42318' }}>{state.invalid}</p><button type="button" style={button} onClick={goToSignIn}>Go to sign in</button></>}
        {state.done && <><p role="status" style={{ ...note, color: '#166534' }}>{state.done}</p><button type="button" style={button} onClick={goToSignIn}>Sign in</button></>}
        {state.account && (
          <form onSubmit={submit} style={{ display: 'grid', gap: 14 }} noValidate>
            <p style={note}>Hi {state.account.name}. Choose a password for <b>{state.account.email}</b>. Do not share it with anyone; Bulkimart staff will never ask for it.</p>
            <label style={field}>New password
              <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} style={input} disabled={busy} required minLength={10} maxLength={128} />
            </label>
            <label style={field}>Type it again
              <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} style={input} disabled={busy} required />
            </label>
            <p style={note}>At least 10 characters, with letters and numbers. Do not use your email name.</p>
            {error && <p role="alert" style={{ ...note, color: '#b42318' }}>{error}</p>}
            <button type="submit" style={{ ...button, opacity: busy ? 0.7 : 1 }} disabled={busy}>{busy ? 'Saving…' : 'Save password'}</button>
          </form>
        )}
      </div>
    </div>
  );
}
