import React, { useEffect, useState } from 'react';
import { portalRequest, clearPortalRequests } from '../utils/portalRequests';
import { AdminAccessContext } from '../modules/Admin/context/AdminAccessContext';
import { DEFAULT_ACCESS } from '../modules/Admin/utils/adminAccess';

export default function AdminSessionGate({ token, onInvalid, children }) {
  const [state, setState] = useState({ loading: true });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setState({ loading: true });
    portalRequest('admin', token, '/api/auth/me', { cacheMs: 60000, fresh: retry > 0 })
      .then(async response => {
        const body = await response.json();
        if (!active || token !== localStorage.getItem('adminToken')) return;
        if ([401,403].includes(response.status) || response.ok && (body.userType !== 'admin' || !body.profile?._id)) {
          // Tell the sign-in page why (revoked, timed out); it shows this once.
          if (response.status === 401 && body.message) {
            const text = String(body.message).replace(/^Not authorized\s*[—-]\s*/i, '');
            try { sessionStorage.setItem('adminSignedOutReason', text.charAt(0).toUpperCase() + text.slice(1)); } catch { /* storage unavailable */ }
          }
          clearPortalRequests('admin'); onInvalid(); return;
        }
        if (!response.ok || !body.success) throw new Error();
        // Keep localStorage adminUser synced with the live server profile (including avatar).
        try {
          const prev = JSON.parse(localStorage.getItem('adminUser') || '{}');
          const next = {
            ...prev,
            _id: body.profile._id,
            name: body.profile.name || prev.name,
            email: body.profile.email || prev.email,
            role: body.profile.role || prev.role,
            avatar: body.profile.avatar || null,
          };
          localStorage.setItem('adminUser', JSON.stringify(next));
          window.dispatchEvent(new Event('bulkimart:admin-profile-updated'));
        } catch { /* storage unavailable */ }
        // RBAC Phase 1: what this account may open (sidebar and typed URLs). The server checks every request anyway.
        setState({ token, verified: true, access: body.access || DEFAULT_ACCESS });
      }).catch(() => { if (active) setState({ error: 'Unable to verify the admin session. Check your connection and retry.' }); });
    return () => { active = false; };
  }, [token, retry]);
  if (state.error) return <div role="alert">{state.error}<button type="button" onClick={() => setRetry(value => value + 1)}>Retry verification</button></div>;
  if (!state.verified || state.token !== token) return <p role="status">Verifying admin session…</p>;
  return <AdminAccessContext.Provider value={state.access || DEFAULT_ACCESS}>{children}</AdminAccessContext.Provider>;
}
