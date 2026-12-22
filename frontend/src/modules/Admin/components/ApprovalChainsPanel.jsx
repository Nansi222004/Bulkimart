import React, { useMemo, useState } from 'react';
import { useAdmin } from '../context/AdminContext';
import { adminPost, adminPut } from '../../../utils/adminApi';
import { Badge, Btn, CardHead, Refused, Table, useLoad } from './accessUi';

// Super Admin setup for multi-level approvals (backend: services/approval.service.js): approval teams, and a chain of
// up to 3 levels per task. A task without a chain keeps its single-step rule from the table above.

const MAX_LEVELS = 3;
const DIRECTOR_OPS = ['record_delete', 'record_restore', 'record_permanent_delete', 'vehicle_config_change', 'vehicle_version_restore', 'compliance_blocking_change'];
const MONEY_OPS = ['customer_refund', 'cod_settlement', 'refund_recovery', 'seller_payout', 'rider_payout', 'financial_adjustment'];
const APPROVER_TYPES = [
  ['team', 'Approval team'],
  ['role', 'Staff role'],
  ['requester_manager', "Requester's manager"],
  ['super_admin', 'Super Admin'],
];
const typeLabel = (t) => APPROVER_TYPES.find(([k]) => k === t)?.[1] || t;
const permText = (p) => (p === 'superAdmin' ? 'Super Admin' : String(p || '').split('.').map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join(' '));
const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`;
const codeFrom = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^([^a-z])/, 't_$1').slice(0, 40);
const blankLevel = (i, type = 'team') => ({ key: `level_${i + 1}`, name: `Level ${i + 1}`, approverType: type, teamId: '', roleId: '', minAmount: 0, reminderAfterHours: 24, escalateAfterHours: 48 });

function ReasonField({ value, onChange, disabled, placeholder }) {
  return (
    <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600, flex: '1 1 260px' }}>
      Change reason (required)
      <input className="fbb-input" value={value} maxLength={500} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} disabled={disabled} />
    </label>
  );
}

/* ------------------------------------------------------------------ teams ------------------------------------ */

function TeamEditor({ team, accounts, onDone, onCancel }) {
  const { triggerToast } = useAdmin();
  const [name, setName] = useState(team?.name || '');
  const [description, setDescription] = useState(team?.description || '');
  const [members, setMembers] = useState((team?.memberAdminIds || []).map(String));
  const [status, setStatus] = useState(team?.status || 'active');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const active = accounts.filter((a) => a.isActive || members.includes(String(a._id)));
  const shown = active.filter((a) => !search.trim() || `${a.name} ${a.email}`.toLowerCase().includes(search.trim().toLowerCase()));
  const toggle = (id) => setMembers((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]));
  const problem = name.trim().length < 2 ? 'Enter a team name.' : status === 'active' && !members.length ? 'An active team needs at least one member.' : reason.trim().length < 5 ? 'Enter a change reason (at least 5 characters).' : '';

  const save = async () => {
    if (problem) { triggerToast(problem, { type: 'error' }); return; }
    setBusy(true);
    try {
      const body = { name: name.trim(), code: team?.code || codeFrom(name), description: description.trim(), memberAdminIds: members, status, reason: reason.trim() };
      const res = team ? await adminPut(`/approvals/teams/${team._id}`, body) : await adminPost('/approvals/teams', body);
      triggerToast(res.message || 'Approval team saved');
      await onDone();
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
      setBusy(false);
    }
  };

  return (
    <div className="fbb-card" style={{ background: '#f8fafc', display: 'grid', gap: 12 }} aria-label={team ? `Edit team ${team.name}` : 'New approval team'}>
      <h4 style={{ margin: 0, fontSize: 14 }}>{team ? `Edit ${team.name}` : 'New approval team'}</h4>
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
        <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>Team name
          <input className="fbb-input" value={name} maxLength={80} placeholder="e.g. Finance approvers" onChange={(e) => setName(e.target.value)} disabled={busy} /></label>
        <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>Description (optional)
          <input className="fbb-input" value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} disabled={busy} /></label>
        {team && <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>Status
          <select className="fbb-input" value={status} onChange={(e) => setStatus(e.target.value)} disabled={busy}>
            <option value="active">Active</option><option value="disabled">Disabled</option>
          </select></label>}
      </div>
      {team && status === 'disabled' && team.status === 'active' && <p className="fbb-sub" role="status">Disabling the team moves its waiting approval steps to Super Admin.</p>}
      <div style={{ display: 'grid', gap: 6 }}>
        <strong style={{ fontSize: 12 }}>Members ({members.length})</strong>
        <input className="fbb-input" type="search" placeholder="Search staff by name or email" value={search} onChange={(e) => setSearch(e.target.value)} disabled={busy} />
        <div style={{ maxHeight: 220, overflow: 'auto', display: 'grid', gap: 4, border: '1px solid #e2e8f0', borderRadius: 8, padding: 8, background: '#fff' }}>
          {shown.map((a) => (
            <label key={a._id} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" checked={members.includes(String(a._id))} onChange={() => toggle(String(a._id))} disabled={busy || (!a.isActive && !members.includes(String(a._id)))} />
              <span>{a.name} <span className="fbb-sub">· {a.role === 'superAdmin' ? 'Super Admin' : a.staff?.role?.name || 'Old access'}{a.isActive ? '' : ' · disabled'}</span></span>
            </label>
          ))}
          {!shown.length && <span className="fbb-sub">No staff match.</span>}
        </div>
        {team && <p className="fbb-sub">Removing someone takes away their waiting approval steps at once; they move to the rest of the team, or to Super Admin.</p>}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
        <ReasonField value={reason} onChange={setReason} disabled={busy} placeholder="Why are you changing this team?" />
        <Btn primary onClick={save} disabled={busy || Boolean(problem)}>{busy ? 'Saving…' : 'Save team'}</Btn>
        <Btn onClick={onCancel} disabled={busy}>Cancel</Btn>
      </div>
      {problem && <p className="fbb-sub" role="status">{problem}</p>}
    </div>
  );
}

function TeamsCard({ teams, accounts, error, reload }) {
  const [editing, setEditing] = useState(null); // 'new' | team
  const nameOf = useMemo(() => new Map(accounts.map((a) => [String(a._id), a.name])), [accounts]);
  return (
    <section className="fbb-card">
      <CardHead title="Approval teams" action={!editing && <Btn primary onClick={() => setEditing('new')}>New team</Btn>}>
        A team is a named group of staff who can approve a level. Any one member approves for the team.
      </CardHead>
      <Refused error={error} />
      {editing && <TeamEditor team={editing === 'new' ? null : editing} accounts={accounts} onCancel={() => setEditing(null)} onDone={async () => { setEditing(null); await reload(); }} />}
      <Table
        rows={teams}
        empty="No approval teams yet."
        columns={[
          ['Team', (t) => <><strong>{t.name}</strong>{t.description && <div className="fbb-sub">{t.description}</div>}</>],
          ['Members', (t) => (t.memberAdminIds || []).map((id) => nameOf.get(String(id)) || 'Unknown').join(', ') || '—'],
          ['Status', (t) => <Badge tone={t.status === 'active' ? 'is-good' : 'is-warn'}>{t.status === 'active' ? 'Active' : 'Disabled'}</Badge>],
          ['', (t) => <Btn onClick={() => setEditing(t)} disabled={Boolean(editing)}>Edit</Btn>],
        ]}
      />
    </section>
  );
}

/* ------------------------------------------------------------------ chains ----------------------------------- */

const defaultRuleText = (op, rule) => {
  if (!rule?.required) return 'No approval needed (switched off above)';
  const who = DIRECTOR_OPS.includes(op.key) || op.requiredPermission === 'superAdmin' ? 'Super Admin' : `anyone with ${permText(op.requiredPermission)} permission`;
  return `One step: ${who}${rule.minAmount > 0 ? ` (from ${money(rule.minAmount)})` : ''}`;
};

function ChainSummary({ levels, teams, roles }) {
  const teamName = (id) => teams.find((t) => String(t._id) === String(id))?.name || 'Team';
  const roleName = (id) => roles.find((r) => String(r._id) === String(id))?.name || 'Role';
  return (
    <ol style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 2 }}>
      {levels.map((l, i) => (
        <li key={l.key || i} style={{ fontSize: 13 }}>
          <strong>{l.name || `Level ${i + 1}`}</strong>: {l.approverType === 'team' ? teamName(l.teamId) : l.approverType === 'role' ? roleName(l.roleId) : typeLabel(l.approverType)}
          {i > 0 && Number(l.minAmount) > 0 ? ` · from ${money(l.minAmount)}` : ''}
          <span className="fbb-sub"> · reminder {l.reminderAfterHours || 24} h, moves up after {l.escalateAfterHours || 48} h</span>
        </li>
      ))}
    </ol>
  );
}

function ChainEditor({ op, saved, teams, roles, onDone, onCancel }) {
  const { triggerToast } = useAdmin();
  const director = DIRECTOR_OPS.includes(op.key);
  const [levels, setLevels] = useState(() => (saved?.length
    ? saved.map((l) => ({ ...blankLevel(0), ...l, teamId: l.teamId ? String(l.teamId) : '', roleId: l.roleId ? String(l.roleId) : '' }))
    : director ? [{ ...blankLevel(0, 'super_admin'), name: 'Director approval' }] : [blankLevel(0)]));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const activeTeams = teams.filter((t) => t.status === 'active' && t.memberAdminIds?.length);
  const activeRoles = roles.filter((r) => r.status === 'active');
  const setLevel = (i, patch) => setLevels((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const addLevel = () => setLevels((ls) => {
    if (ls.length >= MAX_LEVELS) return ls;
    // Director tasks keep Super Admin as the last level: new levels go in before it.
    if (director && ls.at(-1)?.approverType === 'super_admin') return [...ls.slice(0, -1), blankLevel(ls.length - 1), ls.at(-1)].map((l, i) => ({ ...l, key: `level_${i + 1}` }));
    return [...ls, blankLevel(ls.length)];
  });
  const removeLevel = (i) => setLevels((ls) => ls.filter((_, j) => j !== i).map((l, j) => ({ ...l, key: `level_${j + 1}`, minAmount: j === 0 ? 0 : l.minAmount })));
  const move = (i, d) => setLevels((ls) => { const next = [...ls]; [next[i], next[i + d]] = [next[i + d], next[i]]; return next.map((l, j) => ({ ...l, key: `level_${j + 1}`, minAmount: j === 0 ? 0 : l.minAmount })); });

  const problem = (() => {
    if (!levels.length) return 'Add at least one level.';
    for (const [i, l] of levels.entries()) {
      if (l.approverType === 'team' && !l.teamId) return `Choose the team for level ${i + 1}.`;
      if (l.approverType === 'role' && !l.roleId) return `Choose the role for level ${i + 1}.`;
      const r = Number(l.reminderAfterHours); const e = Number(l.escalateAfterHours);
      if (![r, e].every((h) => Number.isInteger(h) && h >= 1 && h <= 168)) return `Level ${i + 1}: hours must be whole numbers from 1 to 168.`;
    }
    if (director && levels.at(-1)?.approverType !== 'super_admin') return 'This task must end with Super Admin (Director) approval.';
    if (reason.trim().length < 5) return 'Enter a change reason (at least 5 characters).';
    return '';
  })();

  const send = async (chain) => {
    setBusy(true);
    try {
      const res = await adminPut('/approvals/config', { chains: { [op.key]: chain }, note: reason.trim() });
      triggerToast(res.message || (chain ? 'Approval chain saved' : 'Task set back to its default rule'));
      await onDone();
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
      setBusy(false);
    }
  };
  const save = () => {
    if (problem) { triggerToast(problem, { type: 'error' }); return; }
    void send(levels.map((l, i) => ({ key: `level_${i + 1}`, name: String(l.name || `Level ${i + 1}`).trim(), approverType: l.approverType,
      ...(l.approverType === 'team' ? { teamId: l.teamId } : {}), ...(l.approverType === 'role' ? { roleId: l.roleId } : {}),
      minAmount: i === 0 || !MONEY_OPS.includes(op.key) ? 0 : Math.max(0, Number(l.minAmount) || 0),
      reminderAfterHours: Number(l.reminderAfterHours), escalateAfterHours: Number(l.escalateAfterHours) })));
  };
  const useDefault = () => {
    if (reason.trim().length < 5) { triggerToast('Enter a change reason (at least 5 characters).', { type: 'error' }); return; }
    void send(null);
  };

  return (
    <div className="fbb-card" style={{ background: '#f8fafc', display: 'grid', gap: 12 }} aria-label={`Approval chain for ${op.label}`}>
      <h4 style={{ margin: 0, fontSize: 14 }}>Approval chain: {op.label}</h4>
      <p className="fbb-sub" style={{ margin: 0 }}>
        Levels are approved in order; a different person must approve each level, and nobody approves their own request.
        {director ? ' This task always ends with Super Admin (Director) approval.' : ''}
        {' '}If a level waits too long it moves up to the next level, then to Super Admin.
      </p>
      {levels.map((l, i) => (
        <div key={i} style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: 10, background: '#fff', display: 'grid', gap: 8 }} aria-label={`Level ${i + 1}`}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 13 }}>Level {i + 1}</strong>
            <span style={{ flex: 1 }} />
            <Btn onClick={() => move(i, -1)} disabled={busy || i === 0} aria-label={`Move level ${i + 1} up`}>↑</Btn>
            <Btn onClick={() => move(i, 1)} disabled={busy || i === levels.length - 1} aria-label={`Move level ${i + 1} down`}>↓</Btn>
            <Btn onClick={() => removeLevel(i)} disabled={busy || levels.length === 1}>Remove</Btn>
          </div>
          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>Step name
              <input className="fbb-input" value={l.name} maxLength={80} placeholder="e.g. Finance review" onChange={(e) => setLevel(i, { name: e.target.value })} disabled={busy} /></label>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>Who approves
              <select className="fbb-input" value={l.approverType} onChange={(e) => setLevel(i, { approverType: e.target.value })} disabled={busy}>
                {APPROVER_TYPES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select></label>
            {l.approverType === 'team' && <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>Team
              <select className="fbb-input" value={l.teamId} onChange={(e) => setLevel(i, { teamId: e.target.value })} disabled={busy}>
                <option value="">{activeTeams.length ? 'Choose a team…' : 'Create a team first'}</option>
                {activeTeams.map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}
              </select></label>}
            {l.approverType === 'role' && <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>Role
              <select className="fbb-input" value={l.roleId} onChange={(e) => setLevel(i, { roleId: e.target.value })} disabled={busy}>
                <option value="">Choose a role…</option>
                {activeRoles.map((r) => <option key={r._id} value={r._id}>{r.name}{r.department?.name ? ` (${r.department.name})` : ''}</option>)}
              </select></label>}
            {i > 0 && MONEY_OPS.includes(op.key) && <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>Only from amount (₹, 0 = always)
              <input className="fbb-input" type="number" min="0" value={l.minAmount} onChange={(e) => setLevel(i, { minAmount: e.target.value })} disabled={busy} /></label>}
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>Reminder after (hours)
              <input className="fbb-input" type="number" min="1" max="168" value={l.reminderAfterHours} onChange={(e) => setLevel(i, { reminderAfterHours: e.target.value })} disabled={busy} /></label>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>Move up after (hours)
              <input className="fbb-input" type="number" min="1" max="168" value={l.escalateAfterHours} onChange={(e) => setLevel(i, { escalateAfterHours: e.target.value })} disabled={busy} /></label>
          </div>
          {l.approverType === 'requester_manager' && <p className="fbb-sub" style={{ margin: 0 }}>Uses the “Reports to” set on the requester’s staff record. If none is set, this level goes to Super Admin.</p>}
          {l.approverType === 'role' && <p className="fbb-sub" style={{ margin: 0 }}>Everyone holding this role when the request is sent can approve.</p>}
        </div>
      ))}
      {levels.length < MAX_LEVELS && <div><Btn onClick={addLevel} disabled={busy}>Add level</Btn></div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
        <ReasonField value={reason} onChange={setReason} disabled={busy} placeholder="Why are you changing this approval chain?" />
        <Btn primary onClick={save} disabled={busy || Boolean(problem)}>{busy ? 'Saving…' : 'Save chain'}</Btn>
        {saved?.length > 0 && <Btn onClick={useDefault} disabled={busy}>Use default rule instead</Btn>}
        <Btn onClick={onCancel} disabled={busy}>Cancel</Btn>
      </div>
      {problem && <p className="fbb-sub" role="status">{problem}</p>}
      <p className="fbb-sub" style={{ margin: 0 }}>Saving applies to new requests only. Requests already waiting keep the steps they started with.</p>
    </div>
  );
}

function ChainsCard({ policy, teams, roles, onSaved }) {
  const [editing, setEditing] = useState(null);
  const chains = policy?.chains || {};
  const operations = policy?.operations || [];
  return (
    <section className="fbb-card">
      <CardHead title="Approval chains">
        Give a task up to {MAX_LEVELS} approval levels (for example review → manager → Super Admin). A task with a chain always needs approval, whatever the on/off switch and minimum amount above say. Tasks without a chain keep their default rule.
      </CardHead>
      {editing && <ChainEditor key={editing.key} op={editing} saved={chains[editing.key]} teams={teams} roles={roles}
        onCancel={() => setEditing(null)} onDone={async () => { setEditing(null); await onSaved(); }} />}
      <Table
        rows={operations}
        columns={[
          ['Task', (op) => <strong>{op.label}</strong>],
          ['Approval', (op) => (chains[op.key]?.length
            ? <ChainSummary levels={chains[op.key]} teams={teams} roles={roles} />
            : <span className="fbb-sub">Default · {defaultRuleText(op, policy.rules?.[op.key])}</span>)],
          ['', (op) => <Btn onClick={() => setEditing(op)} disabled={Boolean(editing)}>{chains[op.key]?.length ? 'Edit chain' : 'Set up chain'}</Btn>],
        ]}
      />
    </section>
  );
}

export default function ApprovalChainsPanel({ policy, onPolicySaved }) {
  const teams = useLoad('/approvals/teams');
  const accounts = useLoad('/access/accounts');
  const roles = useLoad('/access/roles');
  const teamRows = Array.isArray(teams.data) ? teams.data : [];
  const accountRows = accounts.data?.rows || [];
  const roleRows = roles.data?.rows || [];
  return (
    <>
      <TeamsCard teams={teamRows} accounts={accountRows} error={teams.error || accounts.error} reload={teams.reload} />
      {policy && <ChainsCard policy={policy} teams={teamRows} roles={roleRows} onSaved={onPolicySaved} />}
    </>
  );
}
