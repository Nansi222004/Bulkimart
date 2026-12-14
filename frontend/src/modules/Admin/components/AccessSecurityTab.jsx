import React, { useState } from 'react';
import { useAdmin } from '../context/AdminContext';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { adminPost, qs } from '../../../utils/adminApi';
import { Badge, Btn, CardHead, PageControls, Refused, Table, useLoad, when, who } from './accessUi';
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
  const [page, setPage] = useState(1);
  const { data, meta, error, reload } = useLoad(`/access/sessions${qs({ status: all ? 'all' : undefined, page, limit: 100 })}`);
  const revoke = async (s) => {
    const okToGo = await ui.ask({ title: 'End this session?', message: `${who(s.adminId)} is signed out on ${s.device || 'this device'}.${s.current ? ' This is your current session — you will be signed out.' : ''}`, confirmLabel: 'End session', destructive: true });
    if (!okToGo) return;
    try { const res = await adminPost(`/access/sessions/${s._id}/revoke`); triggerToast(res.message); if (!s.current) await reload(); }
    catch (e) { triggerToast(e.message, { type: 'error' }); }
  };
  return (
    <section className="fbb-card">
      <CardHead title="Sessions" action={<Btn onClick={() => { setAll((v) => !v); setPage(1); }}>{all ? 'Show active only' : 'Show ended too'}</Btn>}>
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
      <PageControls meta={meta} onPage={setPage} />
    </section>
  );
}

/* ------------------------------------------------------------------ login history / activity ------------------- */
function Logins() {
  const [failedOnly, setFailedOnly] = useState(false);
  const [page, setPage] = useState(1);
  const { data, meta, error } = useLoad(`/access/login-history${qs({ outcome: failedOnly ? 'failed' : undefined, page, limit: 100 })}`);
  return (
    <section className="fbb-card">
      <CardHead title="Login history" action={<Btn onClick={() => { setFailedOnly((v) => !v); setPage(1); }}>{failedOnly ? 'Show all' : 'Failed only'}</Btn>}>Admin sign-ins and failed attempts, with device and IP. Passwords and typed emails are never stored.</CardHead>
      <Refused error={error} />
      <Table rows={data || []} empty="No sign-ins recorded yet." columns={[
        ['When', (e) => when(e.at)],
        ['Account', (e) => (e.actorId ? who(e.actorId) : 'Unknown account')],
        ['Result', (e) => (e.outcome === 'success' ? <Badge tone="is-good">Signed in</Badge> : <Badge tone="is-bad">Failed · {e.detail || ''}</Badge>)],
        ['Device', (e) => <>{e.userAgent ? e.userAgent.slice(0, 60) : '—'}<div className="fbb-sub">{e.ip || '—'}</div></>],
      ]} />
      <PageControls meta={meta} onPage={setPage} />
    </section>
  );
}

/* Plain-language wording for audit entries ("Approved a seller" instead of "sellers.approve PATCH /…/approve"). */
const AREA = {
  self: 'own account', access: 'Access & Security', dashboard: 'dashboard', reports: 'reports', customers: 'a customer', customer_wallets: 'a customer wallet',
  sellers: 'a seller', products: 'a product', catalog: 'catalog settings', inventory_fbb: 'FBB warehouse', orders: 'an order', returns: 'a return or refund',
};
const VERB = { view: 'Viewed', create: 'Added', edit: 'Changed', delete: 'Deleted', approve: 'Approved', export: 'Exported', assign: 'Assigned', manage: 'Managed' };
// The last word of the route says more than the permission (PATCH …/reject is checked as "approve").
const ROUTE_VERB = { approve: 'Approved', reject: 'Rejected', suspend: 'Suspended', activate: 'Activated', deactivate: 'Deactivated', cancel: 'Cancelled', revoke: 'Revoked', 'end-sessions': 'Ended sessions of', 'reset-password': 'Reset the password of' };
function describe(e) {
  if (e.module === 'self' && /notifications\/tokens/.test(e.route || '')) return e.method === 'DELETE' ? 'Turned off notifications on a device' : 'Turned on notifications on a device';
  const [module = e.module, action] = String(e.action || '').split('.');
  const last = String(e.route || '').split('/').filter((s) => s && s !== ':id').pop();
  const verb = ROUTE_VERB[last] || VERB[action] || (action ? action.replace(/_/g, ' ') : 'Used');
  const area = AREA[module] || String(module || '').replace(/_/g, ' ');
  return `${verb.charAt(0).toUpperCase()}${verb.slice(1)} ${area}`.trim();
}
const RESULT = { success: ['is-good', 'Done'], denied: ['is-warn', 'Blocked (no permission)'], failed: ['is-bad', 'Failed'] };
const dateOnly = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const timeOnly = (d) => (d ? new Date(d).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '');

function Activity() {
  const [filter, setFilter] = useState({ kind: 'changes', outcome: '', coverage: '' });
  const [technical, setTechnical] = useState(false);
  const [page, setPage] = useState(1);
  const { data, meta, error } = useLoad(`/access/activity${qs({ kind: filter.kind || undefined, outcome: filter.outcome || undefined, coverage: filter.coverage || undefined, page, limit: 100 })}`);
  const set = (key) => (e) => { setFilter((f) => ({ ...f, [key]: e.target.value })); setPage(1); };
  return (
    <section className="fbb-card">
      <CardHead title="Activity log">
        What each admin did, on which record, and whether it worked. {filter.kind === 'changes' ? 'Page views and notification set-up are hidden; choose “Everything” to see them.' : ''}
        {meta?.total != null ? ` ${meta.total} entries.` : ''}
      </CardHead>
      <div className="access-filters">
        <select className="fbb-input" value={filter.kind} onChange={set('kind')} aria-label="Show">
          <option value="changes">Changes only</option><option value="">Everything (including page views)</option>
        </select>
        <select className="fbb-input" value={filter.outcome} onChange={set('outcome')} aria-label="Result">
          <option value="">Any result</option><option value="success">Done</option><option value="denied">Blocked</option><option value="failed">Failed</option>
        </select>
        <select className="fbb-input" value={filter.coverage} onChange={set('coverage')} aria-label="Access">
          <option value="">Any access</option><option value="legacy_broad">Only through old (Legacy Admin) access</option>
        </select>
        <Btn onClick={() => setTechnical((v) => !v)}>{technical ? 'Hide technical details' : 'Show technical details'}</Btn>
      </div>
      <Refused error={error} />
      <Table rows={data || []} empty={filter.kind === 'changes' ? 'No changes recorded yet.' : 'No activity recorded yet.'} columns={[
        ['When', (e) => <span style={{ whiteSpace: 'nowrap' }}>{dateOnly(e.at)}<div className="fbb-sub">{timeOnly(e.at)}</div></span>],
        ['Who', (e) => <>{e.actorId?.name || who(e.actorId)}{e.coverage === 'legacy_broad' ? <div><Badge tone="is-warn">Used old access</Badge></div> : null}</>],
        ['What happened', (e) => <><strong>{describe(e)}</strong>{e.reason || e.detail ? <div className="fbb-sub">{e.reason || e.detail}</div> : null}</>],
        ['Record', (e) => e.recordLabel || (e.targetAdminId ? who(e.targetAdminId) : e.recordId ? <span className="fbb-sub" title={e.recordId}>ID …{String(e.recordId).slice(-6)}</span> : '—')],
        ['Result', (e) => { const [tone, label] = RESULT[e.outcome] || ['', '—']; return <Badge tone={tone}>{label}</Badge>; }],
        ...(technical ? [['Technical', (e) => <span className="fbb-sub" style={{ wordBreak: 'break-all' }}>{e.action}<br />{[e.method, e.route].filter(Boolean).join(' ')}{e.status ? ` · HTTP ${e.status}` : ''}{e.recordId ? <><br />{e.recordId}</> : null}<br />IP {e.ip || '—'}</span>]] : []),
      ]} />
      <PageControls meta={meta} onPage={setPage} />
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
