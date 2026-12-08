import React, { useState } from 'react';
import { useAdmin } from '../context/AdminContext';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { adminPost, qs } from '../../../utils/adminApi';
import { Badge, Btn, CardHead, Refused, Table, useLoad, when, who } from './accessUi';
import { Departments, Roles, Staff } from './AccessStaffRoles';
import RecordAssignmentsTab from './RecordAssignmentsTab';
import { ApprovalConfigAndDashboardPanel, MaskingPolicyPanel, SecurityActivityPanel, SessionSettingsPanel } from './AccessPoliciesPanels';
import './FbbTab.css';

/**
 * Access & Security (RBAC Phase 0 – Phase 4) — Super Admin only (/api/admin/access, enforced by the server).
 */
const SECTIONS = [
  ['staff', 'Staff'],
  ['roles', 'Roles'],
  ['departments', 'Departments'],
  ['accounts', 'Account review'],
  ['assignments', 'Record assignment'],
  ['masking', 'Data masking'],
  ['approvals', 'Approvals'],
  ['sessions', 'Active sessions'],
  ['logins', 'Login history'],
  ['security', 'Security activity'],
  ['session-settings', 'Session settings'],
  ['activity', 'Activity log'],
  ['permissions', 'Permissions'],
];
/* ------------------------------------------------------------------ account review ----------------------------- */
const MIGRATION = { owner: ['is-good', 'Owner'], pending: ['is-warn', 'Review pending'], reviewed: ['is-info', 'Reviewed — move it to a role under Staff'], migrated: ['is-good', 'On a role'] };
export function Accounts() {
  const ui = useFeedback();
  const { triggerToast } = useAdmin();
  const { data, error, reload } = useLoad('/access/accounts');
  const review = (row) => ui.collect(`What should ${row.name} get in Phase 1? (e.g. "Order Executive, Orders department")`, {
    title: 'Review account', inputLabel: 'Review note', required: true, confirmLabel: 'Save review',
    action: async (note) => {
      try { const res = await adminPost(`/access/accounts/${row._id}/review`, { note }); triggerToast(res.message || 'Review saved'); await reload(); return true; }
      catch (e) { triggerToast(e.message, { type: 'error' }); return false; }
    },
  });
  const endSessions = async (row) => {
    const okToGo = await ui.ask({ title: `End all sessions of ${row.name}?`, message: 'They are signed out everywhere, including old sign-ins made before session tracking. They can sign in again unless the account is disabled.', confirmLabel: 'End all sessions', destructive: true });
    if (!okToGo) return;
    try { const res = await adminPost(`/access/accounts/${row._id}/end-sessions`); triggerToast(res.message); if (!res.data?.endedOwnSessions) await reload(); }
    catch (e) { triggerToast(e.message, { type: 'error' }); }
  };
  const rows = data?.rows || [];
  return (
    <section className="fbb-card">
      <CardHead title="Account review (Legacy Admin migration)">
        Accounts that still have their old access can reach almost every admin screen. They keep it until you move them to a role under
        Staff → Move to a role. Use the 30-day usage here to choose the role; any access the role would add must be confirmed, never granted silently.
        {data ? ` ${data.pendingMigration} account(s) still need review.` : ''}
      </CardHead>
      <Refused error={error} />
      <Table rows={rows} empty="No admin accounts." columns={[
        ['Account', (r) => <><strong>{r.name}</strong><div className="fbb-sub">{r.email} · {r.role}{r.isActive ? '' : ' · disabled'}</div></>],
        ['Holds explicitly', (r) => (r.explicitModules.includes('all') ? 'Everything (Super Admin)' : r.explicitModules.length ? r.explicitModules.join(', ') : 'Nothing explicit')],
        ['Only through Legacy Admin', (r) => (r.legacyBroadModules.length ? <>{r.legacyBroadModules.join(', ')}{r.legacyBroadUses30d ? <div className="fbb-sub">Used {r.legacyBroadUses30d}× in 30 days</div> : null}</> : '—')],
        ['Used (30 days)', (r) => (r.usage30d.length ? r.usage30d.slice(0, 4).map((u) => `${u.module}.${u.action} ×${u.count}`).join(', ') : 'No use recorded')],
        ['Sign-in', (r) => <>{when(r.lastLogin)}<div className="fbb-sub">{r.activeSessions} active session(s)</div></>],
        ['Status', (r) => { const [tone, label] = MIGRATION[r.migration.status] || MIGRATION.pending; return <><Badge tone={tone}>{label}</Badge>{r.lostCatalogAccess ? <div className="fbb-sub">Catalog settings now need manage_catalog</div> : null}{r.migration.note ? <div className="fbb-sub">{r.migration.note}</div> : null}</>; }],
        ['', (r) => <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {r.migration.status !== 'owner' && <Btn onClick={() => review(r)}>{r.migration.status === 'reviewed' ? 'Edit review' : 'Review'}</Btn>}
          <Btn onClick={() => endSessions(r)} disabled={!r.activeSessions && r.migration.status !== 'owner'}>End all sessions</Btn>
        </div>],
      ]} />
    </section>
  );
}

/* ------------------------------------------------------------------ sessions ----------------------------------- */
function Sessions() {
  const ui = useFeedback();
  const { triggerToast } = useAdmin();
  const [all, setAll] = useState(false);
  const { data, error, reload } = useLoad(`/access/sessions${qs({ status: all ? 'all' : undefined, limit: 100 })}`);
  const revoke = async (s) => {
    const okToGo = await ui.ask({ title: 'End this session?', message: `${who(s.adminId)} is signed out on ${s.device || 'this device'}.${s.current ? ' This is your current session — you will be signed out.' : ''}`, confirmLabel: 'End session', destructive: true });
    if (!okToGo) return;
    try { const res = await adminPost(`/access/sessions/${s._id}/revoke`); triggerToast(res.message); if (!s.current) await reload(); }
    catch (e) { triggerToast(e.message, { type: 'error' }); }
  };
  return (
    <section className="fbb-card">
      <CardHead title="Sessions" action={<Btn onClick={() => setAll((v) => !v)}>{all ? 'Show active only' : 'Show ended too'}</Btn>}>
        Every admin sign-in since session tracking started. Sign-ins made before it are not listed; “End all sessions” on Account review stops them too.
      </CardHead>
      <Refused error={error} />
      <Table rows={data || []} empty="No sessions." columns={[
        ['Account', (s) => <>{who(s.adminId)}{s.current ? <div className="fbb-sub">This session</div> : null}</>],
        ['Device', (s) => <>{s.device || '—'}<div className="fbb-sub">{s.ip || '—'}</div></>],
        ['Signed in', (s) => when(s.createdAt)],
        ['Last active', (s) => when(s.lastSeenAt)],
        ['State', (s) => (s.revokedAt ? <Badge tone="is-bad">Ended · {String(s.revokeReason || '').replace(/_/g, ' ')}</Badge> : new Date(s.expiresAt) < new Date() ? <Badge>Expired</Badge> : <Badge tone="is-good">Active</Badge>)],
        ['', (s) => (!s.revokedAt && new Date(s.expiresAt) > new Date() ? <Btn onClick={() => revoke(s)}>End session</Btn> : null)],
      ]} />
    </section>
  );
}

/* ------------------------------------------------------------------ login history / activity ------------------- */
function Logins() {
  const [failedOnly, setFailedOnly] = useState(false);
  const { data, error } = useLoad(`/access/login-history${qs({ outcome: failedOnly ? 'failed' : undefined, limit: 100 })}`);
  return (
    <section className="fbb-card">
      <CardHead title="Login history" action={<Btn onClick={() => setFailedOnly((v) => !v)}>{failedOnly ? 'Show all' : 'Failed only'}</Btn>}>Admin sign-ins and failed attempts, with device and IP. Passwords and typed emails are never stored.</CardHead>
      <Refused error={error} />
      <Table rows={data || []} empty="No sign-ins recorded yet." columns={[
        ['When', (e) => when(e.at)],
        ['Account', (e) => (e.actorId ? who(e.actorId) : 'Unknown account')],
        ['Result', (e) => (e.outcome === 'success' ? <Badge tone="is-good">Signed in</Badge> : <Badge tone="is-bad">Failed · {e.detail || ''}</Badge>)],
        ['Device', (e) => <>{e.userAgent ? e.userAgent.slice(0, 60) : '—'}<div className="fbb-sub">{e.ip || '—'}</div></>],
      ]} />
    </section>
  );
}

function Activity() {
  const [filter, setFilter] = useState({ outcome: '', coverage: '' });
  const { data, meta, error } = useLoad(`/access/activity${qs({ outcome: filter.outcome || undefined, coverage: filter.coverage || undefined, limit: 100 })}`);
  return (
    <section className="fbb-card">
      <CardHead title="Activity log" action={
        <div style={{ display: 'flex', gap: 6 }}>
          <select className="fbb-input" value={filter.outcome} onChange={(e) => setFilter((f) => ({ ...f, outcome: e.target.value }))} aria-label="Result">
            <option value="">All results</option><option value="success">Succeeded</option><option value="denied">Refused</option><option value="failed">Failed</option>
          </select>
          <select className="fbb-input" value={filter.coverage} onChange={(e) => setFilter((f) => ({ ...f, coverage: e.target.value }))} aria-label="Access">
            <option value="">Any access</option><option value="legacy_broad">Only through Legacy Admin</option>
          </select>
        </div>
      }>Every admin change, export and access action — who, what, which record, from where, and the result. Request contents are never stored.{meta?.total != null ? ` ${meta.total} entries.` : ''}</CardHead>
      <Refused error={error} />
      <Table rows={data || []} empty="No activity recorded yet." columns={[
        ['When', (e) => when(e.at)],
        ['Who', (e) => who(e.actorId)],
        ['Action', (e) => <><strong>{e.action}</strong><div className="fbb-sub">{[e.method, e.route].filter(Boolean).join(' ')}</div></>],
        ['Record', (e) => e.recordId || (e.targetAdminId ? who(e.targetAdminId) : '—')],
        ['Result', (e) => <Badge tone={e.outcome === 'success' ? 'is-good' : e.outcome === 'denied' ? 'is-warn' : 'is-bad'}>{e.outcome || '—'} {e.status || ''}</Badge>],
        ['Access', (e) => (e.coverage === 'legacy_broad' ? <Badge tone="is-warn">Legacy Admin</Badge> : e.coverage === 'explicit' ? 'Explicit' : '—')],
        ['From', (e) => e.ip || '—'],
      ]} />
    </section>
  );
}

/* ------------------------------------------------------------------ permission catalogue ----------------------- */
function Permissions() {
  const { data, error } = useLoad('/access/catalogue');
  return (
    <section className="fbb-card">
      <CardHead title="Permissions">Every API is declared under one module and one action (View, Create, Edit, Delete, Approve, Export, Assign, Manage). Undeclared APIs are refused for admin accounts. Roles (under Roles) are built from these; staff on a role reach only what it grants.</CardHead>
      <Refused error={error} />
      {data && <>
        <Table rows={data.modules.map((m) => ({ ...m, _id: m.key }))} columns={[
          ['Module', (m) => <><strong>{m.label}</strong><div className="fbb-sub">{m.key}</div></>],
          ['Department', (m) => (m.owner ? m.owner.replace(/_/g, ' ') : 'Everyone signed in')],
          ['Reachable through Legacy Admin', (m) => (data.legacyBroadModules.includes(m.key) ? <Badge tone="is-warn">Yes, temporarily</Badge> : 'Needs an explicit permission')],
        ]} />
        <h4 className="fbb-subhead">Route rules ({data.rules.length})</h4>
        <Table rows={data.rules.map((r, i) => ({ ...r, _id: i }))} columns={[
          ['Path', (r) => <code style={{ fontSize: 11 }}>{r.pattern}</code>],
          ['Methods', (r) => (r.methods ? r.methods.join(', ') : 'All')],
          ['Declared as', (r) => (r.audience === 'user' ? <Badge>Customer / seller / rider only</Badge> : `${r.module}${r.action ? `.${r.action}` : ' (action from method)'}`)],
        ]} />
      </>}
    </section>
  );
}

const VIEWS = {
  staff: Staff,
  roles: Roles,
  departments: Departments,
  accounts: Accounts,
  assignments: RecordAssignmentsTab,
  masking: MaskingPolicyPanel,
  approvals: ApprovalConfigAndDashboardPanel,
  sessions: Sessions,
  logins: Logins,
  security: SecurityActivityPanel,
  'session-settings': SessionSettingsPanel,
  activity: Activity,
  permissions: Permissions,
};

export default function AccessSecurityTab() {
  const [section, setSection] = useState('staff');
  const View = VIEWS[section];
  return (
    <div className="fbb-ws">
      <div className="fbb-ws-head">
        <h2 className="fbb-ws-title">Access &amp; Security</h2>
        <p className="fbb-ws-subtitle">Staff accounts, roles, departments, record assignments, masking, approvals, sessions and security activity. Super Admin only.</p>
      </div>
      <nav aria-label="Access & Security sections" className="fbb-tabs">
        {SECTIONS.map(([id, label]) => <button key={id} type="button" aria-current={section === id ? 'page' : undefined} className={`fbb-tab${section === id ? ' is-active' : ''}`} onClick={() => setSection(id)}>{label}</button>)}
      </nav>
      <View key={section} />
    </div>
  );
}
