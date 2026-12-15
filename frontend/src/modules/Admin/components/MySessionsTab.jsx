import React, { useState } from 'react';
import { useAdmin } from '../context/AdminContext';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { adminPost, qs } from '../../../utils/adminApi';
import { Badge, Btn, CardHead, Refused, Table, useLoad, when } from './accessUi';
import './FbbTab.css';

// Plain-English wording for the security log (event codes come from backend audit actions).
const EVENTS = {
  'auth.login': ['Signed in', 'is-good', 'You signed in to the admin panel.'],
  'auth.login_failed': ['Sign-in failed', 'is-bad', 'Someone tried to sign in with a wrong password or code.'],
  'auth.password_set': ['Password changed', 'is-info', 'The password for your account was set or changed.'],
  'security.new_device_login': ['Signed in from a new device', 'is-warn', 'First sign-in from this browser or device. If this was not you, change your password.'],
  'security.failed_login_alert': ['Several failed sign-ins', 'is-bad', 'Repeated wrong attempts on your account. If this was not you, change your password.'],
  'security.session_idle_timeout': ['Signed out (inactive)', 'is-info', 'You were signed out automatically after a period of no activity.'],
  'security.session_expired_lifetime': ['Signed out (session expired)', 'is-info', 'Sessions end automatically after the maximum allowed time. Sign in again to continue.'],
  'security.own_session_revoked': ['Device signed out', 'is-info', 'You signed out one of your sessions.'],
  'security.other_sessions_revoked': ['Other devices signed out', 'is-info', 'You signed out all your other sessions.'],
  'security.config_updated': ['Security settings changed', 'is-warn', 'Admin security settings were updated.'],
};
const titleCase = (s) => String(s || '').replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase());
const eventInfo = (action) => {
  const known = EVENTS[action];
  if (known) return { label: known[0], tone: known[1], help: known[2] };
  return { label: titleCase(String(action || 'Activity').split('.').pop()), tone: 'is-info', help: '' };
};
// Result shown next to the event: "Allowed" / "Blocked" only where it means something.
const outcomeText = (e) => {
  if (['security.session_idle_timeout', 'security.session_expired_lifetime', 'security.own_session_revoked', 'security.other_sessions_revoked', 'auth.password_set', 'security.config_updated'].includes(e.action)) return 'Done';
  if (e.outcome === 'success') return 'Allowed';
  if (['denied', 'failed', 'rejected'].includes(e.outcome)) return 'Blocked';
  return titleCase(e.outcome || '—');
};
// "Chrome on Android" from the browser's user-agent text.
export const deviceName = (ua) => {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet'
    : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /okhttp|ReactNative/i.test(ua) ? 'Bulkimart app' : 'Browser';
  const os = /Android/.test(ua) ? 'Android phone' : /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Windows/.test(ua) ? 'Windows PC'
    : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux PC' : 'device';
  return `${browser} on ${os}`;
};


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
            ['What happened', (e) => { const info = eventInfo(e.action); return <><strong>{info.label}</strong>{info.help ? <div className="fbb-sub">{info.help}</div> : null}</>; }],
            ['Result', (e) => <Badge tone={eventInfo(e.action).tone}>{outcomeText(e)}</Badge>],
            ['Device', (e) => <><span title={e.userAgent || ''}>{deviceName(e.userAgent)}</span><div className="fbb-sub">IP {e.ip || '—'}</div></>],
          ]}
        />
      </section>
    </div>
  );
}
