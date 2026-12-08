import React, { useState } from 'react';
import { useAdmin } from '../context/AdminContext';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { adminPost, qs } from '../../../utils/adminApi';
import { Badge, Btn, CardHead, Refused, Table, useLoad, when } from './accessUi';
import './FbbTab.css';

export default function MySessionsTab({ onLogout }) {
  const ui = useFeedback();
  const { triggerToast } = useAdmin();
  const [showAll, setShowAll] = useState(false);
  const sessions = useLoad(`/security/sessions${qs({ status: showAll ? 'all' : undefined })}`);
  const logins = useLoad('/security/login-history?limit=50');

  const revokeOne = async (s) => {
    const ok = await ui.ask({
      title: s.current ? 'Sign out of this session?' : 'Revoke this session?',
      message: s.current
        ? 'This is your current browser session. You will be signed out immediately.'
        : `Sign out ${s.device || 'this device'} (${s.ip || 'unknown IP'}) immediately.`,
      confirmLabel: s.current ? 'Sign out' : 'Revoke session',
      destructive: true,
    });
    if (!ok) return;
    try {
      const res = await adminPost(`/security/sessions/${s._id}/revoke`, {});
      triggerToast(res.message || 'Session ended');
      if (s.current || res.data?.revokedCurrent) {
        onLogout?.();
        return;
      }
      await Promise.all([sessions.reload(), logins.reload()]);
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
    }
  };

  const revokeOthers = async () => {
    const ok = await ui.ask({
      title: 'Log out from all other sessions?',
      message: 'Every other active browser and device session for your account will be signed out immediately. Your current session stays signed in.',
      confirmLabel: 'Log out other sessions',
      destructive: true,
    });
    if (!ok) return;
    try {
      const res = await adminPost('/security/sessions/revoke-others', {});
      triggerToast(res.message || 'Other sessions ended');
      await Promise.all([sessions.reload(), logins.reload()]);
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
    }
  };

  const sessionRows = sessions.data || [];
  const otherActiveCount = sessionRows.filter((s) => !s.current && !s.revokedAt && new Date(s.expiresAt) > new Date()).length;

  return (
    <div className="fbb-ws">
      <div className="fbb-ws-head">
        <h2 className="fbb-ws-title">My Active Sessions &amp; Login History</h2>
        <p className="fbb-ws-subtitle">View where your admin account is signed in, revoke individual sessions, or sign out all other devices.</p>
      </div>

      <section className="fbb-card" style={{ marginBottom: 16 }}>
        <CardHead
          title="Active Sessions"
          action={
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Btn onClick={() => setShowAll((v) => !v)}>{showAll ? 'Active only' : 'Show ended too'}</Btn>
              <Btn primary onClick={revokeOthers} disabled={!otherActiveCount}>Log out all other sessions ({otherActiveCount})</Btn>
              {onLogout && <Btn onClick={() => onLogout()}>Log out current session</Btn>}
            </div>
          }
        >
          Every active sign-in for your account, including browser/device, IP address, login time and last activity.
        </CardHead>
        <Refused error={sessions.error} />
        <Table
          rows={sessionRows}
          empty="No sessions found."
          columns={[
            ['Device / Browser', (s) => <><strong>{s.device || 'Unknown device'}</strong>{s.current ? <div className="fbb-sub" style={{ color: '#0284c7', fontWeight: 700 }}>Current session</div> : null}<div className="fbb-sub">{s.ip || '—'}</div></>],
            ['Signed in', (s) => when(s.createdAt)],
            ['Last activity', (s) => when(s.lastSeenAt)],
            ['Expires', (s) => when(s.expiresAt)],
            ['State', (s) => (s.revokedAt ? <Badge tone="is-bad">Ended · {String(s.revokeReason || '').replace(/_/g, ' ')}</Badge> : new Date(s.expiresAt) < new Date() ? <Badge>Expired</Badge> : <Badge tone="is-good">Active</Badge>)],
            ['', (s) => (!s.revokedAt && new Date(s.expiresAt) > new Date()
              ? <Btn onClick={() => revokeOne(s)}>{s.current ? 'Sign out' : 'Revoke'}</Btn>
              : null)],
          ]}
        />
      </section>

      <section className="fbb-card">
        <CardHead title="My Recent Login &amp; Security Activity">
          Recent sign-ins, failed attempts, password changes and session revocations on your account.
        </CardHead>
        <Refused error={logins.error} />
        <Table
          rows={logins.data || []}
          empty="No login history recorded yet."
          columns={[
            ['When', (e) => when(e.at)],
            ['Event', (e) => <strong>{e.action}</strong>],
            ['Outcome', (e) => <Badge tone={e.outcome === 'success' ? 'is-good' : 'is-bad'}>{e.outcome}{e.detail ? ` · ${e.detail}` : ''}</Badge>],
            ['Device / IP', (e) => <>{e.userAgent ? e.userAgent.slice(0, 60) : '—'}<div className="fbb-sub">{e.ip || '—'}</div></>],
          ]}
        />
      </section>
    </div>
  );
}
