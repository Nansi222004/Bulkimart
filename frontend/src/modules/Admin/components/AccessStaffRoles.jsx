import React, { useMemo, useRef, useState } from 'react';
import { useAdmin } from '../context/AdminContext';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { adminDelete, adminPost, adminPut, qs } from '../../../utils/adminApi';
import DateInput from '../../../components/DateInput';
import { formatDateTime } from '../../../utils/dateFormat';
import AdminAvatar, { ADMIN_AVATAR_ACCEPT, validateAdminAvatarFile } from './AdminAvatar';
import { Badge, Btn, CardHead, Refused, Table, day, useLoad, when } from './accessUi';
import { Drawer } from './FbbTab';

/**
 * RBAC Phase 1 — Access & Security → Staff, Roles, Departments (Super Admin only; the server enforces every rule).
 *   Staff        add staff on one role (+ extra permissions that expire); they get an emailed set-password link and the
 *                password is never shown. Edit, disable (signs them out everywhere), enable, send a new link. Existing
 *                accounts keep their old access until moved to a role; any access the move adds must be confirmed.
 *   Roles        the guide's 16 templates and custom roles, as a module × action grid. Never deleted; disabled.
 *   Departments  departments and who they report to. Never deleted; disabled.
 */
const ACTION_LABEL = { view: 'View', create: 'Create', edit: 'Edit', delete: 'Delete', approve: 'Approve', export: 'Export', assign: 'Assign', manage: 'Manage' };
const permText = (key, modules) => {
  const [m, a] = String(key).split('.');
  return `${modules?.find((x) => x.key === m)?.label || m} · ${ACTION_LABEL[a] || a}`;
};
const endOfDayIst = (iso) => (iso ? new Date(`${iso}T23:59:59+05:30`).toISOString() : '');
const isoDay = (date) => (date ? new Date(new Date(date).getTime() + 330 * 60000).toISOString().slice(0, 10) : '');
const todayIso = () => isoDay(new Date());
const plusDaysIso = (n) => isoDay(new Date(Date.now() + n * 86400000));
const field = { display: 'grid', gap: 4, fontSize: 13, fontWeight: 600 };
const Field = ({ label, hint, children }) => <label style={field}>{label}{children}{hint ? <span className="fbb-sub" style={{ fontWeight: 400 }}>{hint}</span> : null}</label>;
const row = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end' };
// "More ▾" row menu (native <details>, so it works with keyboard and needs no extra state).
const MORE = {
  wrap: { position: 'relative' },
  summary: { listStyle: 'none', cursor: 'pointer', padding: '8px 12px', border: '1px solid #d0d5dd', borderRadius: 8, fontWeight: 600, whiteSpace: 'nowrap', userSelect: 'none' },
  menu: { position: 'absolute', right: 0, top: 'calc(100% + 4px)', zIndex: 20, display: 'flex', flexDirection: 'column', gap: 6, padding: 8, minWidth: 200,
    background: '#fff', border: '1px solid #e4e7ec', borderRadius: 10, boxShadow: '0 8px 24px rgba(16,24,40,.12)' },
};
// "Today, 10:52 AM" / "DD-MM-YYYY 10:52 AM" — consistent DD-MM-YYYY + 12h AM/PM display.
const shortWhen = (value) => {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return formatDateTime(d);
};
const grid = { display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' };
const stack = { display: 'grid', gap: 14 }; // content of a popup
const box = { display: 'grid', gap: 12, padding: 16, border: '1px solid #e2e8f0', borderRadius: 12, background: '#f8fafc', margin: '12px 0' };
const roleGrid = { display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' };
const roleCard = { display: 'grid', gap: 6, padding: 12, borderRadius: 10, background: '#fff', border: '1px solid #cbd5e1' };
const SensitiveMark = () => <span title="Sensitive: delete, export, financial approval or settings" aria-label="sensitive" style={{ color: '#b42318', fontWeight: 800 }}>!</span>;

/** Runs an action with a toast for its result; returns true when it worked. */
function useRun() {
  const { triggerToast } = useAdmin();
  return async (fn, after) => {
    try { const res = await fn(); triggerToast(res?.message || 'Saved'); await after?.(res); return true; }
    catch (e) { triggerToast(e.message, { type: 'error' }); return false; }
  };
}

/* ------------------------------------------------------------------ permission grid ------------------------------ */

/** Module × action checkboxes. `value` is a list of 'module.action'. */
export function PermissionGrid({ catalogue, value, onChange, disabled }) {
  const set = new Set(value);
  const sensitive = new Set(catalogue.sensitive);
  const toggle = (key) => { const next = new Set(set); if (next.has(key)) next.delete(key); else next.add(key); onChange([...next].sort()); };
  const toggleRow = (module) => {
    const keys = catalogue.actions.map((a) => `${module}.${a}`).filter((k) => !sensitive.has(k));
    const on = keys.every((k) => set.has(k));
    const next = new Set(set); keys.forEach((k) => (on ? next.delete(k) : next.add(k)));
    onChange([...next].sort());
  };
  return (
    <div className="fbb-table-wrap">
      <table className="fbb-table" aria-label="Permissions">
        <thead><tr><th>Module</th>{catalogue.actions.map((a) => <th key={a} style={{ textAlign: 'center' }}>{ACTION_LABEL[a]}</th>)}<th /></tr></thead>
        <tbody>
          {catalogue.modules.map((m) => (
            <tr key={m.key}>
              <td><strong>{m.label}</strong><div className="fbb-sub">{m.key}</div></td>
              {catalogue.actions.map((a) => {
                const key = `${m.key}.${a}`;
                return (
                  <td key={a} style={{ textAlign: 'center', background: sensitive.has(key) ? '#fff7f7' : undefined }}>
                    <input type="checkbox" checked={set.has(key)} disabled={disabled} onChange={() => toggle(key)} aria-label={`${m.label}: ${ACTION_LABEL[a]}${sensitive.has(key) ? ' (sensitive)' : ''}`} />
                    {sensitive.has(key) ? <> <SensitiveMark /></> : null}
                  </td>
                );
              })}
              <td><Btn disabled={disabled} onClick={() => toggleRow(m.key)} title="Tick or clear every non-sensitive action">Row</Btn></td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="fbb-sub" style={{ margin: '6px 0 0' }}><SensitiveMark /> = sensitive (delete, export, financial approval, settings): tick these only when the job needs them; the row button never ticks them. {catalogue.notGrantable?.map((n) => n.reason).join('. ')}.</p>
    </div>
  );
}

/* ------------------------------------------------------------------ roles ---------------------------------------- */

export function RoleForm({ catalogue, departments, role, onDone, onCancel }) {
  const ui = useFeedback();
  const run = useRun();
  const [form, setForm] = useState(() => ({
    name: role?.name || '', description: role?.description || '', level: role?.level || 'executive', departmentId: role?.departmentId || '', permissions: role?.permissions || [],
    recordScopes: role?.recordScopes || {}, unmaskedFields: role?.unmaskedFields || [],
  }));
  const [busy, setBusy] = useState(false);
  const [avatarUrl, setAvatarUrl] = useState(account?.avatar || null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const avatarFileRef = useRef(null);
  const uploadAvatar = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !editing) return;
    const problem = validateAdminAvatarFile(file);
    if (problem) { ui.notify(problem, { type: 'error' }); return; }
    setAvatarBusy(true);
    try {
      const fd = new FormData();
      fd.append('avatar', file);
      const res = await adminPost(`/access/staff/${account._id}/avatar`, fd);
      setAvatarUrl(res.data?.avatar || null);
      ui.notify(res.message || 'Profile picture updated.');
    } catch (err) {
      ui.notify(err.message || 'Could not upload profile picture.', { type: 'error' });
    } finally {
      setAvatarBusy(false);
    }
  };
  const removeAvatar = async () => {
    if (!editing) return;
    setAvatarBusy(true);
    try {
      const res = await adminDelete(`/access/staff/${account._id}/avatar`);
      setAvatarUrl(null);
      ui.notify(res.message || 'Profile picture removed.');
    } catch (err) {
      ui.notify(err.message || 'Could not remove profile picture.', { type: 'error' });
    } finally {
      setAvatarBusy(false);
    }
  };
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setScope = (mod, scope) => setForm((f) => {
    const next = { ...(f.recordScopes || {}) };
    if (!scope) delete next[mod];
    else next[mod] = scope;
    return { ...f, recordScopes: next };
  });
  const toggleUnmasked = (key) => setForm((f) => {
    const cur = new Set(f.unmaskedFields || []);
    if (cur.has(key)) cur.delete(key); else cur.add(key);
    return { ...f, unmaskedFields: [...cur].sort() };
  });
  const fromTemplate = (code) => {
    const t = catalogue.templates.find((x) => x.code === code);
    if (t) setForm((f) => ({ ...f, level: t.level, permissions: [...t.permissions].sort(), recordScopes: t.recordScopes || {}, unmaskedFields: t.unmaskedFields || [], departmentId: departments.find((d) => d.code === t.department)?._id || f.departmentId, name: f.name || `${t.name} (custom)` }));
  };
  const roleDiff = useMemo(() => {
    if (!role) return null;
    const before = new Set(role.permissions || []);
    const after = new Set(form.permissions || []);
    return {
      added: [...after].filter((p) => !before.has(p)).sort(),
      removed: [...before].filter((p) => !after.has(p)).sort(),
      unchanged: [...after].filter((p) => before.has(p)).sort(),
    };
  }, [role, form.permissions]);
  const save = async () => {
    if (form.name.trim().length < 2) return;
    const sensitive = form.permissions.filter((p) => catalogue.sensitive.includes(p));
    if (role && (roleDiff.added.length || roleDiff.removed.length)) {
      const ok = await ui.ask({
        title: `Confirm permission changes for ${role.name}?`,
        confirmLabel: 'Save role',
        message: `${role.holders || 0} active staff account(s) hold this role. Added (${roleDiff.added.length}): ${roleDiff.added.slice(0, 6).map((p) => permText(p, catalogue.modules)).join(', ') || 'none'}${roleDiff.added.length > 6 ? '…' : ''}. Removed (${roleDiff.removed.length}): ${roleDiff.removed.slice(0, 6).map((p) => permText(p, catalogue.modules)).join(', ') || 'none'}${roleDiff.removed.length > 6 ? '…' : ''}.`,
      });
      if (!ok) return;
    } else if (sensitive.length && !role) {
      const ok = await ui.ask({ title: 'Create a role with sensitive permissions?', confirmLabel: 'Create role', message: `It includes: ${sensitive.map((p) => permText(p, catalogue.modules)).join(', ')}.` });
      if (!ok) return;
    }
    setBusy(true);
    const body = { ...form, departmentId: form.departmentId || null };
    const done = await run(() => (role ? adminPut(`/access/roles/${role._id}`, body) : adminPost('/access/roles', body)), onDone);
    if (!done) setBusy(false);
  };
  return (
    <Drawer wide onClose={onCancel} title={role ? `Edit role: ${role.name}` : 'New role'} subtitle="Tick what this role may do. Every change is logged with the permissions before and after.">
      <div style={stack}>
      {!role && (
        <Field label="Start from a template (optional)" hint="Copies the guide's permissions; change anything before saving.">
          <select className="fbb-input" defaultValue="" onChange={(e) => fromTemplate(e.target.value)} disabled={busy}>
            <option value="">Blank role</option>{catalogue.templates.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}
          </select>
        </Field>
      )}
      <div style={grid}>
        <Field label="Role name"><input className="fbb-input" value={form.name} maxLength={60} onChange={(e) => set('name', e.target.value)} disabled={busy} /></Field>
        <Field label="Level"><select className="fbb-input" value={form.level} onChange={(e) => set('level', e.target.value)} disabled={busy}>
          {catalogue.levels.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}</select></Field>
        <Field label="Department" hint="Staff on this role must be in this department. Leave empty for a cross-department role such as Report Viewer.">
          <select className="fbb-input" value={form.departmentId || ''} onChange={(e) => set('departmentId', e.target.value)} disabled={busy}>
            <option value="">No department</option>{departments.filter((d) => d.status === 'active' || d._id === form.departmentId).map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}
          </select></Field>
      </div>
      <Field label="Description"><input className="fbb-input" value={form.description} maxLength={400} onChange={(e) => set('description', e.target.value)} disabled={busy} /></Field>
      <PermissionGrid catalogue={catalogue} value={form.permissions} onChange={(p) => set('permissions', p)} disabled={busy} />
      {catalogue.assignableModules?.length > 0 && (
        <details style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, padding: 10 }}>
          <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>Record-level access scopes &amp; sensitive data visibility</summary>
          <div style={{ display: 'grid', gap: 12, marginTop: 10 }}>
            <div>
              <div className="fbb-sub" style={{ marginBottom: 6 }}>Choose which records this role can see within each permitted module.</div>
              <div style={grid}>
                {catalogue.assignableModules.map((mod) => (
                  <Field key={mod} label={catalogue.modules.find((m) => m.key === mod)?.label || mod}>
                    <select className="fbb-input" value={form.recordScopes?.[mod] || ''} onChange={(e) => setScope(mod, e.target.value)} disabled={busy}>
                      <option value="">Default ({form.level === 'executive' ? 'Assigned records only' : 'All records'})</option>
                      {(catalogue.recordScopes || []).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                    </select>
                  </Field>
                ))}
              </div>
            </div>
            {catalogue.maskingFields?.length > 0 && (
              <div>
                <div className="fbb-sub" style={{ marginBottom: 6 }}>Unmasked sensitive data access (leave unticked to keep masked by default):</div>
                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                  {catalogue.maskingFields.map((f) => (
                    <label key={f.key} style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                      <input type="checkbox" checked={(form.unmaskedFields || []).includes(f.key)} onChange={() => toggleUnmasked(f.key)} disabled={busy} />
                      {f.label} <SensitiveMark />
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        </details>
      )}
      {roleDiff && (roleDiff.added.length > 0 || roleDiff.removed.length > 0) && (
        <div style={{ padding: 10, borderRadius: 8, background: '#fff', border: '1px solid #cbd5e1', fontSize: 12, display: 'grid', gap: 4 }}>
          <strong>Preview of permission changes ({role.holders || 0} staff affected)</strong>
          <div style={{ color: '#15803d' }}><b>Gained ({roleDiff.added.length}):</b> {roleDiff.added.map((p) => permText(p, catalogue.modules)).join(', ') || 'None'}</div>
          <div style={{ color: '#b42318' }}><b>Removed ({roleDiff.removed.length}):</b> {roleDiff.removed.map((p) => permText(p, catalogue.modules)).join(', ') || 'None'}</div>
          <div className="fbb-sub"><b>Unchanged:</b> {roleDiff.unchanged.length} permission(s)</div>
        </div>
      )}
      <div style={row}>
        <Btn primary onClick={save} disabled={busy || form.name.trim().length < 2}>{busy ? 'Saving…' : role ? 'Save role' : 'Create role'}</Btn>
        <Btn onClick={onCancel} disabled={busy}>Cancel</Btn>
        <span className="fbb-sub">{form.permissions.length} permission(s) ticked</span>
      </div>
      </div>
    </Drawer>
  );
}

export function Roles() {
  const ui = useFeedback();
  const run = useRun();
  const { data, error, reload } = useLoad('/access/roles');
  const departments = useLoad('/access/departments');
  const [editing, setEditing] = useState(null); // null | 'new' | role
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [levelFilter, setLevelFilter] = useState('all');
  const [deptFilter, setDeptFilter] = useState('all');
  const catalogue = data?.catalogue;
  const rows = useMemo(() => (data?.rows || []).filter((r) => {
    if (statusFilter !== 'all' && r.status !== statusFilter) return false;
    if (levelFilter !== 'all' && r.level !== levelFilter) return false;
    if (deptFilter !== 'all' && (r.departmentId || 'none') !== deptFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      if (!r.name.toLowerCase().includes(q) && !(r.description || '').toLowerCase().includes(q)) return false;
    }
    return true;
  }), [data, search, statusFilter, levelFilter, deptFilter]);
  const toggleStatus = async (r) => {
    const disable = r.status === 'active';
    const ok = await ui.ask({ title: `${disable ? 'Disable' : 'Enable'} ${r.name}?`, confirmLabel: disable ? 'Disable role' : 'Enable role', destructive: disable,
      message: disable ? 'It can no longer be given to staff. Roles are never deleted, so the history keeps it.' : 'It can be given to staff again.' });
    if (ok) await run(() => adminPut(`/access/roles/${r._id}`, { status: disable ? 'disabled' : 'active' }), reload);
  };
  const close = async () => { setEditing(null); await reload(); };
  return (
    <section className="fbb-card">
      <CardHead title="Roles" action={catalogue ? <Btn primary onClick={() => setEditing('new')}>New role</Btn> : null}>
        A role is what a staff member may do: each module and action is a separate permission. The 16 roles from the Super Admin guide, plus Reporting Manager, are ready to use;
        edit them to match how Bulkimart works before giving them to staff. Every change is logged with the permissions before and after.
      </CardHead>
      <Refused error={error || departments.error} />
      {editing && catalogue && departments.data && <RoleForm catalogue={catalogue} departments={departments.data} role={editing === 'new' ? null : editing} onDone={close} onCancel={() => setEditing(null)} />}
      <div className="access-filters" style={{ marginBottom: 8 }}>
        <input className="fbb-input" placeholder="Search roles…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search roles" style={{ flex: '1 1 180px', minWidth: 0 }} />
        <select className="fbb-input" value={levelFilter} onChange={(e) => setLevelFilter(e.target.value)} aria-label="Filter by level">
          <option value="all">All levels</option>{(catalogue?.levels || []).map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
        </select>
        <select className="fbb-input" value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)} aria-label="Filter by department">
          <option value="all">All departments</option><option value="none">Cross-department</option>{(departments.data || []).map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}
        </select>
        <select className="fbb-input" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
          <option value="all">All statuses</option><option value="active">Active</option><option value="disabled">Disabled</option>
        </select>
      </div>
      <Table rows={rows} empty="No roles match." columns={[
        ['Role', (r) => <><strong>{r.name}</strong><div className="fbb-sub">{r.levelLabel}{r.templateCode ? ' · from the guide' : ''} · v{r.version}</div></>],
        ['Department', (r) => r.department?.name || 'Any'],
        ['Permissions', (r) => <>{r.permissions.length ? `${r.permissions.length} permission(s)` : <Badge tone="is-warn">None</Badge>}{r.sensitive.length ? <div className="fbb-sub" style={{ color: '#b42318' }}>{r.sensitive.length} sensitive</div> : null}
          {r.permissions.length ? <details><summary className="fbb-sub">Show</summary><div className="fbb-sub">{r.permissions.map((p) => permText(p, catalogue?.modules)).join(', ')}</div></details> : null}</>],
        ['Staff', (r) => r.holders],
        ['Status', (r) => <Badge tone={r.status === 'active' ? 'is-good' : 'is-bad'}>{r.status === 'active' ? 'Active' : 'Disabled'}</Badge>],
        ['', (r) => <div style={row}><Btn onClick={() => setEditing(r)} disabled={Boolean(editing)}>Edit</Btn><Btn onClick={() => toggleStatus(r)} disabled={r.status === 'active' && r.holders > 0} title={r.holders ? 'Give its staff another role first' : ''}>{r.status === 'active' ? 'Disable' : 'Enable'}</Btn></div>],
      ]} />
    </section>
  );
}

/* ------------------------------------------------------------------ departments ---------------------------------- */

export function Departments() {
  const ui = useFeedback();
  const run = useRun();
  const { data, error, reload } = useLoad('/access/departments');
  const [form, setForm] = useState(null); // null | { _id?, name, description, parentId }
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const allRows = data || [];
  const rows = useMemo(() => allRows.filter((d) => {
    if (statusFilter !== 'all' && d.status !== statusFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      if (!d.name.toLowerCase().includes(q) && !(d.description || '').toLowerCase().includes(q) && !(d.code || '').toLowerCase().includes(q)) return false;
    }
    return true;
  }), [allRows, search, statusFilter]);
  const nameOf = (id) => allRows.find((d) => d._id === id)?.name || '—';
  const save = async () => {
    setBusy(true);
    const body = { name: form.name, description: form.description, parentId: form.parentId || null };
    await run(() => (form._id ? adminPut(`/access/departments/${form._id}`, body) : adminPost('/access/departments', body)), async () => { setForm(null); await reload(); });
    setBusy(false);
  };
  const toggleStatus = async (d) => {
    const disable = d.status === 'active';
    const ok = await ui.ask({ title: `${disable ? 'Disable' : 'Enable'} ${d.name}?`, confirmLabel: disable ? 'Disable department' : 'Enable department', destructive: disable,
      message: disable ? 'Only possible when no active staff or roles use it. Departments are never deleted.' : 'Roles and staff can be placed in it again.' });
    if (ok) await run(() => adminPut(`/access/departments/${d._id}`, { status: disable ? 'disabled' : 'active' }), reload);
  };
  return (
    <section className="fbb-card">
      <CardHead title="Departments" action={!form ? <Btn primary onClick={() => setForm({ name: '', description: '', parentId: '' })}>New department</Btn> : null}>
        The guide's eight departments are ready to use. Add more (for example Legal or IT) when needed, and set who each one reports to.
      </CardHead>
      <Refused error={error} />
      {form && (
        <Drawer onClose={() => setForm(null)} title={form._id ? `Edit ${form.name || 'department'}` : 'New department'} subtitle="Set its name and who it reports to.">
          <div style={stack}>
          <div style={grid}>
            <Field label="Name"><input className="fbb-input" value={form.name} maxLength={60} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} disabled={busy} /></Field>
            <Field label="Reports to"><select className="fbb-input" value={form.parentId || ''} onChange={(e) => setForm((f) => ({ ...f, parentId: e.target.value }))} disabled={busy}>
              <option value="">Nobody (top level)</option>{allRows.filter((d) => d._id !== form._id && d.status === 'active').map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}</select></Field>
          </div>
          <Field label="Description"><input className="fbb-input" value={form.description} maxLength={300} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} disabled={busy} /></Field>
          <div style={row}><Btn primary onClick={save} disabled={busy || form.name.trim().length < 2}>{busy ? 'Saving…' : 'Save department'}</Btn><Btn onClick={() => setForm(null)} disabled={busy}>Cancel</Btn></div>
          </div>
        </Drawer>
      )}
      <div style={{ ...row, marginBottom: 8 }}>
        <input className="fbb-input" placeholder="Search departments…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search departments" />
        <select className="fbb-input" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter departments">
          <option value="all">All statuses</option><option value="active">Active</option><option value="disabled">Disabled</option>
        </select>
      </div>
      <Table rows={rows} empty="No departments match." columns={[
        ['Department', (d) => <><strong>{d.name}</strong><div className="fbb-sub">{d.description}</div>
          {(d.roleList?.length > 0 || d.staffList?.length > 0) && (
            <details style={{ marginTop: 4 }}>
              <summary className="fbb-sub">View associated roles ({d.roleList?.length || 0}) &amp; staff ({d.staffList?.length || 0})</summary>
              <div className="fbb-sub" style={{ display: 'grid', gap: 2, marginTop: 4 }}>
                {d.roleList?.length > 0 && <div><b>Roles:</b> {d.roleList.map((r) => `${r.name}${r.status === 'disabled' ? ' (disabled)' : ''}`).join(', ')}</div>}
                {d.staffList?.length > 0 && <div><b>Staff:</b> {d.staffList.map((s) => `${s.name}${s.roleName ? ` — ${s.roleName}` : ''}${!s.isActive ? ' (disabled)' : ''}`).join(', ')}</div>}
              </div>
            </details>
          )}</>],
        ['Reports to', (d) => (d.parentId ? nameOf(d.parentId) : '—')],
        ['Roles', (d) => d.roles], ['Staff', (d) => d.staff],
        ['Status', (d) => <Badge tone={d.status === 'active' ? 'is-good' : 'is-bad'}>{d.status === 'active' ? 'Active' : 'Disabled'}</Badge>],
        ['', (d) => <div style={row}><Btn onClick={() => setForm({ _id: d._id, name: d.name, description: d.description, parentId: d.parentId || '' })} disabled={Boolean(form)}>Edit</Btn>
          <Btn onClick={() => toggleStatus(d)} disabled={d.status === 'active' && (d.staff > 0 || d.roles > 0)} title={d.staff || d.roles ? 'Move its staff and roles first' : ''}>{d.status === 'active' ? 'Disable' : 'Enable'}</Btn></div>],
      ]} />
    </section>
  );
}

/* ------------------------------------------------------------------ staff ---------------------------------------- */

/** Extra permissions with an expiry date (end of that day, India time). */
function ExtraGrants({ catalogue, value, onChange, rolePermissions, disabled }) {
  const add = () => onChange([...value, { permission: '', expiresOn: plusDaysIso(7), note: '' }]);
  const set = (i, k, v) => onChange(value.map((g, j) => (j === i ? { ...g, [k]: v } : g)));
  const options = catalogue.modules.flatMap((m) => catalogue.actions.map((a) => `${m.key}.${a}`)).filter((k) => !rolePermissions.includes(k));
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <strong style={{ fontSize: 13 }}>Extra permissions (optional, temporary)</strong>
      <span className="fbb-sub">For short-term cover, e.g. “export Reports until month end”. Each one stops working at the end of its expiry day and is then removed automatically. For lasting access, change the role instead.</span>
      {value.map((g, i) => (
        <div key={i} style={row}>
          <Field label="Permission"><select className="fbb-input" value={g.permission} onChange={(e) => set(i, 'permission', e.target.value)} disabled={disabled}>
            <option value="">Choose…</option>{options.map((k) => <option key={k} value={k}>{permText(k, catalogue.modules)}{catalogue.sensitive.includes(k) ? ' (sensitive)' : ''}</option>)}</select></Field>
          <Field label="Until (end of day)"><DateInput value={g.expiresOn} min={todayIso()} max={plusDaysIso(365)} onChange={(e) => set(i, 'expiresOn', e.target.value)} disabled={disabled} aria-label="Expiry date" /></Field>
          <Field label="Why (optional)"><input className="fbb-input" value={g.note} maxLength={200} onChange={(e) => set(i, 'note', e.target.value)} disabled={disabled} /></Field>
          <Btn onClick={() => onChange(value.filter((_, j) => j !== i))} disabled={disabled}>Remove</Btn>
        </div>
      ))}
      <div><Btn onClick={add} disabled={disabled}>+ Add extra permission</Btn></div>
    </div>
  );
}

export function StaffForm({ account, roles, departments, catalogue, accounts = [], onDone, onCancel }) {
  const ui = useFeedback();
  const run = useRun();
  const editing = Boolean(account);
  const [form, setForm] = useState(() => ({
    name: account?.name || '', email: account?.email || '', mobile: account?.staff?.mobile || '', employeeId: account?.staff?.employeeId || '',
    roleId: account?.staff?.role?._id || '', departmentId: account?.staff?.department?._id || '',
    reportsTo: account?.staff?.reportsTo ? String(account.staff.reportsTo) : '',
    recordScopes: account?.staff?.recordScopes || {},
    unmaskedFields: account?.staff?.unmaskedFields || [],
    extraGrants: (account?.staff?.extraGrants || []).filter((g) => !g.expired).map((g) => ({ permission: g.permission, expiresOn: isoDay(g.expiresAt), note: g.note || '', expiresAt: g.expiresAt })),
  }));
  const [busy, setBusy] = useState(false);
  const [avatarUrl, setAvatarUrl] = useState(account?.avatar || null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const avatarFileRef = useRef(null);
  const uploadAvatar = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !editing) return;
    const problem = validateAdminAvatarFile(file);
    if (problem) { ui.notify(problem, { type: 'error' }); return; }
    setAvatarBusy(true);
    try {
      const fd = new FormData();
      fd.append('avatar', file);
      const res = await adminPost(`/access/staff/${account._id}/avatar`, fd);
      setAvatarUrl(res.data?.avatar || null);
      ui.notify(res.message || 'Profile picture updated.');
    } catch (err) {
      ui.notify(err.message || 'Could not upload profile picture.', { type: 'error' });
    } finally {
      setAvatarBusy(false);
    }
  };
  const removeAvatar = async () => {
    if (!editing) return;
    setAvatarBusy(true);
    try {
      const res = await adminDelete(`/access/staff/${account._id}/avatar`);
      setAvatarUrl(null);
      ui.notify(res.message || 'Profile picture removed.');
    } catch (err) {
      ui.notify(err.message || 'Could not remove profile picture.', { type: 'error' });
    } finally {
      setAvatarBusy(false);
    }
  };
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setStaffScope = (mod, val) => setForm((f) => {
    const next = { ...(f.recordScopes || {}) };
    if (!val) delete next[mod]; else next[mod] = val;
    return { ...f, recordScopes: next };
  });
  const toggleStaffUnmasked = (field) => setForm((f) => {
    const cur = new Set(f.unmaskedFields || []);
    if (cur.has(field)) cur.delete(field); else cur.add(field);
    return { ...f, unmaskedFields: [...cur].sort() };
  });
  const role = roles.find((r) => r._id === form.roleId);
  const activeRoles = roles.filter((r) => r.status === 'active' && (!form.departmentId || !r.departmentId || r.departmentId === form.departmentId));
  // Roles grouped by department (cross-department roles such as Report Viewer last), so the list reads like an org chart.
  const roleGroups = useMemo(() => {
    const groups = new Map();
    for (const r of activeRoles) {
      const label = r.department?.name || 'Any department';
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(r);
    }
    return [...groups.entries()]
      .map(([label, list]) => [label, list.sort((a, b) => a.name.localeCompare(b.name))])
      .sort(([a], [b]) => (a === 'Any department') - (b === 'Any department') || a.localeCompare(b));
  }, [activeRoles]);
  const pickRole = (id) => { const r = roles.find((x) => x._id === id); setForm((f) => ({ ...f, roleId: id, departmentId: r?.departmentId || f.departmentId })); };
  // A role that belongs to another department no longer fits: clear it instead of leaving a hidden choice.
  const pickDepartment = (id) => setForm((f) => {
    const current = roles.find((x) => x._id === f.roleId);
    const fits = !current || !current.departmentId || !id || current.departmentId === id;
    return { ...f, departmentId: id, roleId: fits ? f.roleId : '' };
  });
  const roleSummary = useMemo(() => {
    if (!role) return [];
    const byModule = new Map();
    for (const p of role.permissions || []) {
      const [m, a] = String(p).split('.');
      const label = catalogue?.modules?.find((x) => x.key === m)?.label || m;
      if (!byModule.has(label)) byModule.set(label, []);
      byModule.get(label).push(ACTION_LABEL[a] || a);
    }
    return [...byModule.entries()];
  }, [role, catalogue]);
  const departmentName = departments.find((d) => d._id === form.departmentId)?.name;
  // Possible managers: active accounts other than this person (the server also refuses circular chains).
  const managerOptions = useMemo(() => accounts.filter((a) => (a.isActive || String(a._id) === form.reportsTo) && String(a._id) !== String(account?._id || ''))
    .sort((a, b) => String(a.name).localeCompare(String(b.name))), [accounts, account, form.reportsTo]);
  const missing = form.name.trim().length < 2 ? 'Enter the name.' : !editing && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim()) ? 'Enter a valid email.'
    : !form.roleId ? 'Choose a role.' : !form.departmentId ? 'Choose a department.' : form.extraGrants.some((g) => !g.permission || !g.expiresOn) ? 'Finish or remove the extra permission.' : null;
  const editDiff = useMemo(() => {
    if (!editing) return null;
    const currentRole = account?.staff?.role || null;
    const currentDept = account?.staff?.department || null;
    const proposedDept = departments.find((d) => d._id === form.departmentId) || null;
    const beforePerms = new Set(account?.staff?.permissions || []);
    const afterPerms = new Set([...(role?.permissions || []), ...form.extraGrants.map((g) => g.permission).filter(Boolean)]);
    const gained = [...afterPerms].filter((p) => !beforePerms.has(p)).sort();
    const removed = [...beforePerms].filter((p) => !afterPerms.has(p)).sort();
    const unchanged = [...afterPerms].filter((p) => beforePerms.has(p)).sort();
    const roleChanged = String(currentRole?._id || '') !== String(role?._id || '');
    const deptChanged = String(currentDept?._id || '') !== String(proposedDept?._id || '');
    return {
      currentRole, proposedRole: role || null, currentDept, proposedDept,
      roleChanged, deptChanged, gained, removed, unchanged,
      hasAccessChange: roleChanged || deptChanged || gained.length > 0 || removed.length > 0,
    };
  }, [editing, account, role, form.departmentId, form.extraGrants, departments]);
  const save = async () => {
    const grants = form.extraGrants.map((g) => ({ permission: g.permission, note: g.note,
      // An unchanged date keeps its exact expiry, so the grant keeps who gave it and when.
      expiresAt: g.expiresAt && isoDay(g.expiresAt) === g.expiresOn ? g.expiresAt : endOfDayIst(g.expiresOn) }));
    const sensitive = [...(role?.sensitive || []), ...grants.map((g) => g.permission).filter((p) => catalogue.sensitive.includes(p))];
    if (!editing) {
      const ok = await ui.ask({ title: `Create ${form.name.trim()}'s account?`, confirmLabel: 'Create and email link',
        message: `Role: ${role?.name}. ${sensitive.length ? `Includes sensitive access: ${[...new Set(sensitive)].map((p) => permText(p, catalogue.modules)).join(', ')}. ` : ''}A one-time set-password link is emailed to ${form.email.trim()}; nobody else sees the password.` });
      if (!ok) return;
    } else if (editDiff?.hasAccessChange) {
      const ok = await ui.ask({
        title: `Confirm role / access change for ${account.name}?`,
        confirmLabel: 'Confirm & save changes',
        message: `Role: ${editDiff.currentRole?.name || '—'} → ${editDiff.proposedRole?.name || '—'} · Department: ${editDiff.currentDept?.name || '—'} → ${editDiff.proposedDept?.name || '—'}. Gained (${editDiff.gained.length}): ${editDiff.gained.map((p) => permText(p, catalogue.modules)).join(', ') || 'none'}. Removed (${editDiff.removed.length}): ${editDiff.removed.map((p) => permText(p, catalogue.modules)).join(', ') || 'none'}. Unchanged: ${editDiff.unchanged.length}.`,
      });
      if (!ok) return;
    }
    setBusy(true);
    const body = {
      name: form.name,
      mobile: form.mobile,
      employeeId: form.employeeId,
      roleId: form.roleId,
      departmentId: form.departmentId,
      extraGrants: grants,
      ...(editing && form.reportsTo !== (account?.staff?.reportsTo ? String(account.staff.reportsTo) : '') ? { reportsTo: form.reportsTo || null } : {}),
      ...(editing || Object.keys(form.recordScopes || {}).length ? { recordScopes: form.recordScopes } : {}),
      ...(editing || (form.unmaskedFields || []).length ? { unmaskedFields: form.unmaskedFields } : {}),
    };
    const done = await run(() => (editing ? adminPut(`/access/staff/${account._id}`, body) : adminPost('/access/staff', { ...body, email: form.email })), onDone);
    if (!done) setBusy(false);
  };
  return (
    <Drawer wide onClose={onCancel} title={editing ? `Edit ${account.name}` : 'Add staff'} subtitle={editing ? account.email : 'They get an email with a one-time link to choose their own password.'}>
      <div style={stack}>
      {editing && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', padding: '10px 12px', border: '1px solid #e2e8f0', borderRadius: 10, background: '#f8fafc' }}>
          <AdminAvatar src={avatarUrl} name={form.name || account.name} size={52} />
          <div style={{ display: 'grid', gap: 4 }}>
            <strong style={{ fontSize: 13 }}>Profile picture</strong>
            <span className="fbb-sub">JPEG, PNG or WebP · max 2 MB · stored on our server.</span>
            <input ref={avatarFileRef} type="file" accept={ADMIN_AVATAR_ACCEPT} style={{ display: 'none' }} onChange={uploadAvatar} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Btn onClick={() => avatarFileRef.current?.click()} disabled={avatarBusy}>{avatarBusy ? 'Saving…' : avatarUrl ? 'Change photo' : 'Upload photo'}</Btn>
              {avatarUrl && <Btn onClick={removeAvatar} disabled={avatarBusy}>Remove</Btn>}
            </div>
          </div>
        </div>
      )}
      <div style={grid}>
        <Field label="Full name"><input className="fbb-input" value={form.name} maxLength={80} onChange={(e) => set('name', e.target.value)} disabled={busy} /></Field>
        <Field label="Work email" hint={editing ? 'The sign-in email cannot be changed.' : 'The set-password link is sent here.'}><input className="fbb-input" type="email" value={form.email} maxLength={120} onChange={(e) => set('email', e.target.value)} disabled={busy || editing} /></Field>
        <Field label="Mobile (optional)"><input className="fbb-input" value={form.mobile} maxLength={15} inputMode="tel" onChange={(e) => set('mobile', e.target.value)} disabled={busy} /></Field>
        <Field label="Employee ID (optional)"><input className="fbb-input" value={form.employeeId} maxLength={40} onChange={(e) => set('employeeId', e.target.value)} disabled={busy} /></Field>
      </div>
      <div style={roleGrid}>
        <Field label="Department" hint="Step 1 — choose this first: the role list then shows only this department’s roles.">
          <select className="fbb-input" value={form.departmentId} onChange={(e) => pickDepartment(e.target.value)} disabled={busy}>
            <option value="">Choose a department…</option>{departments.filter((d) => d.status === 'active').map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}
          </select>
        </Field>
        <Field label="Role" hint={departmentName ? `Step 2 — ${activeRoles.length} role(s) for ${departmentName}, plus roles that work in any department. One role per person.` : 'Step 2 — one role per person. Roles are grouped by department.'}>
          <select className="fbb-input" value={form.roleId} onChange={(e) => pickRole(e.target.value)} disabled={busy}>
            <option value="">{activeRoles.length ? 'Choose a role…' : 'No active role for this department'}</option>
            {roleGroups.map(([label, list]) => (
              <optgroup key={label} label={label}>
                {list.map((r) => <option key={r._id} value={r._id}>{r.name}{r.levelLabel ? ` · ${r.levelLabel}` : ''}</option>)}
              </optgroup>
            ))}
          </select>
        </Field>
      </div>
      {editing && (
        <Field label="Reports to (optional)" hint="Their manager. Used when an approval chain has a “Requester’s manager” level; if empty, that level goes to Super Admin.">
          <select className="fbb-input" value={form.reportsTo} onChange={(e) => set('reportsTo', e.target.value)} disabled={busy} aria-label="Reports to">
            <option value="">No manager</option>
            {managerOptions.map((a) => <option key={a._id} value={String(a._id)}>{a.name}{a.role === 'superAdmin' ? ' · Super Admin' : a.staff?.role?.name ? ` · ${a.staff.role.name}` : ''}</option>)}
          </select>
        </Field>
      )}
      {role && (
        <div style={roleCard}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <strong>{role.name}</strong>
            {role.levelLabel && <Badge>{role.levelLabel}</Badge>}
            <span className="fbb-sub">{role.department?.name || 'Any department'}</span>
          </div>
          {role.description && <span className="fbb-sub">{role.description}</span>}
          {roleSummary.length > 0 && <span style={{ fontSize: 12.5, fontWeight: 600 }}>{role.name} allows:</span>}
          {roleSummary.length ? (
            <div style={{ display: 'grid', gap: 4, gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}>
              {roleSummary.map(([mod, actions]) => <div key={mod} style={{ fontSize: 12.5 }}><b>{mod}:</b> {actions.join(', ')}</div>)}
            </div>
          ) : <span className="fbb-sub">This role allows nothing yet. Edit the role under Roles first.</span>}
        </div>
      )}
      <ExtraGrants catalogue={catalogue} value={form.extraGrants} onChange={(g) => set('extraGrants', g)} rolePermissions={role?.permissions || []} disabled={busy} />
      <details style={{ padding: '6px 0' }}>
        <summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 600 }}>Staff record scope & masking overrides (optional)</summary>
        <div style={{ marginTop: 8, display: 'grid', gap: 10 }}>
          {catalogue?.assignableModules?.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 8 }}>
              {catalogue.assignableModules.map((mod) => (
                <label key={mod} style={{ display: 'grid', gap: 3, fontSize: 11.5 }}>
                  <span>{catalogue.modules?.find((m) => m.key === mod)?.label || mod}</span>
                  <select className="fbb-input" value={form.recordScopes?.[mod] || ''} onChange={(e) => setStaffScope(mod, e.target.value)} disabled={busy}>
                    <option value="">Inherit role default</option>
                    {(catalogue.recordScopes || []).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </select>
                </label>
              ))}
            </div>
          )}
          {Array.isArray(catalogue?.maskingFields) && catalogue.maskingFields.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              {catalogue.maskingFields.map((f) => (
                <label key={f.key} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
                  <input type="checkbox" checked={(form.unmaskedFields || []).includes(f.key)} onChange={() => toggleStaffUnmasked(f.key)} disabled={busy} />
                  <span>Unmask {f.label}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      </details>
      {editDiff?.hasAccessChange && (
        <div style={{ padding: 10, borderRadius: 8, background: '#fff', border: '1px solid #cbd5e1', fontSize: 12, display: 'grid', gap: 4 }}>
          <strong>Access change preview (confirmation required)</strong>
          <div><b>Current:</b> {editDiff.currentRole?.name || '—'} · {editDiff.currentDept?.name || '—'}</div>
          <div><b>Proposed:</b> {editDiff.proposedRole?.name || '—'} · {editDiff.proposedDept?.name || '—'}</div>
          <div style={{ color: '#15803d' }}><b>Permissions gained ({editDiff.gained.length}):</b> {editDiff.gained.map((p) => permText(p, catalogue.modules)).join(', ') || 'None'}</div>
          <div style={{ color: '#b42318' }}><b>Permissions removed ({editDiff.removed.length}):</b> {editDiff.removed.map((p) => permText(p, catalogue.modules)).join(', ') || 'None'}</div>
          <div className="fbb-sub"><b>Permissions unchanged ({editDiff.unchanged.length}):</b> {editDiff.unchanged.slice(0, 8).map((p) => permText(p, catalogue.modules)).join(', ') || 'None'}{editDiff.unchanged.length > 8 ? '…' : ''}</div>
        </div>
      )}
      {missing && <p className="fbb-sub" style={{ margin: 0 }}>To continue: {missing}</p>}
      <div style={row}><Btn primary onClick={save} disabled={busy || Boolean(missing)}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Create account'}</Btn><Btn onClick={onCancel} disabled={busy}>Cancel</Btn></div>
      </div>
    </Drawer>
  );
}

/** Move an account with old (Legacy Admin) access to a role: preview what changes, confirm any new access. */
export function MoveToRole({ account, roles, departments, catalogue, onDone, onCancel }) {
  const run = useRun();
  const [roleId, setRoleId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [preview, setPreview] = useState(null);
  const [confirmGains, setConfirmGains] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pick = (id) => { const r = roles.find((x) => x._id === id); setRoleId(id); setDepartmentId(r?.departmentId || departmentId); setPreview(null); setConfirmGains(false); };
  const body = { roleId, departmentId: departmentId || undefined };
  const load = async () => {
    setBusy(true); setError('');
    try { setPreview((await adminPost(`/access/staff/${account._id}/migration/preview`, body)).data); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const gains = preview ? [...preview.gains, ...preview.tagsGained] : [];
  const apply = async () => { setBusy(true); const done = await run(() => adminPost(`/access/staff/${account._id}/migration`, { ...body, confirmGains }), onDone); if (!done) setBusy(false); };
  return (
    <Drawer wide onClose={onCancel} title={`Move ${account.name} to a role`}>
      <div style={stack}>
      <span className="fbb-sub">Today this account uses its old access. After the move, every admin action is checked against the role. It stays signed in. You can move it back if the role was wrong.</span>
      <div style={grid}>
        <Field label="Role"><select className="fbb-input" value={roleId} onChange={(e) => pick(e.target.value)} disabled={busy}>
          <option value="">Choose…</option>{roles.filter((r) => r.status === 'active').map((r) => <option key={r._id} value={r._id}>{r.name}{r.department ? ` (${r.department.name})` : ''}</option>)}</select></Field>
        <Field label="Department"><select className="fbb-input" value={departmentId} onChange={(e) => { setDepartmentId(e.target.value); setPreview(null); }} disabled={busy}>
          <option value="">Choose…</option>{departments.filter((d) => d.status === 'active').map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}</select></Field>
      </div>
      {account.usage30d?.length ? <span className="fbb-sub">Used in the last 30 days: {account.usage30d.slice(0, 8).map((u) => `${u.module}.${u.action} ×${u.count}`).join(', ')}</span> : null}
      {error && <p role="alert" className="fbb-sub" style={{ color: '#b42318', margin: 0 }}>{error}</p>}
      {preview && (
        <div style={{ display: 'grid', gap: 6, fontSize: 13 }}>
          <div><b>Reaches today:</b> {preview.todayModules.join(', ') || '—'}</div>
          <div><b>Keeps:</b> {preview.keepsModules.join(', ') || '—'}</div>
          <div style={{ color: preview.losesModules.length ? '#b45309' : undefined }}><b>Loses:</b> {preview.losesModules.join(', ') || 'nothing'}{preview.tagsLost.length ? ` (and the ${preview.tagsLost.join(', ')} permission)` : ''}</div>
          <div style={{ color: gains.length ? '#b42318' : undefined }}><b>New access it does not have today:</b> {preview.gains.length ? preview.gains.map((p) => permText(p, catalogue.modules)).join(', ') : 'none'}{preview.tagsGained.length ? ` (adds ${preview.tagsGained.join(', ')})` : ''}</div>
          {gains.length > 0 && <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" checked={confirmGains} onChange={(e) => setConfirmGains(e.target.checked)} disabled={busy} /> I confirm {account.name} should get this new access.</label>}
        </div>
      )}
      <div style={row}>
        {!preview ? <Btn primary onClick={load} disabled={busy || !roleId}>{busy ? 'Checking…' : 'Show what changes'}</Btn>
          : <Btn primary onClick={apply} disabled={busy || (gains.length > 0 && !confirmGains)}>{busy ? 'Moving…' : 'Move to this role'}</Btn>}
        <Btn onClick={onCancel} disabled={busy}>Cancel</Btn>
      </div>
      </div>
    </Drawer>
  );
}

function StaffDetailPanel({ account, catalogue, onClose, onChanged }) {
  const ui = useFeedback();
  const logins = useLoad(`/access/login-history${qs({ adminId: account._id, limit: 20 })}`);
  const activity = useLoad(`/access/activity${qs({ adminId: account._id, limit: 20 })}`);
  const [avatarUrl, setAvatarUrl] = useState(account.avatar || null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const fileRef = useRef(null);
  const canManageAvatar = account.staff?.accessModel !== 'owner';
  const uploadAvatar = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const problem = validateAdminAvatarFile(file);
    if (problem) { ui.notify(problem, { type: 'error' }); return; }
    setAvatarBusy(true);
    try {
      const fd = new FormData();
      fd.append('avatar', file);
      const res = await adminPost(`/access/staff/${account._id}/avatar`, fd);
      setAvatarUrl(res.data?.avatar || null);
      ui.notify(res.message || 'Profile picture updated.');
      onChanged?.();
    } catch (err) {
      ui.notify(err.message || 'Could not upload profile picture.', { type: 'error' });
    } finally {
      setAvatarBusy(false);
    }
  };
  const removeAvatar = async () => {
    setAvatarBusy(true);
    try {
      const res = await adminDelete(`/access/staff/${account._id}/avatar`);
      setAvatarUrl(null);
      ui.notify(res.message || 'Profile picture removed.');
      onChanged?.();
    } catch (err) {
      ui.notify(err.message || 'Could not remove profile picture.', { type: 'error' });
    } finally {
      setAvatarBusy(false);
    }
  };
  const permissions = account.staff?.permissions || [];
  return (
    <Drawer wide onClose={onClose} title={account.name} subtitle={account.email}>
      <div style={stack}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', padding: '10px 12px', border: '1px solid #e2e8f0', borderRadius: 10, background: '#f8fafc' }}>
        <AdminAvatar src={avatarUrl} name={account.name} size={60} />
        <div style={{ display: 'grid', gap: 4 }}>
          <strong style={{ fontSize: 13 }}>{account.name}</strong>
          <span className="fbb-sub">{account.email}</span>
          {canManageAvatar && (
            <>
              <input ref={fileRef} type="file" accept={ADMIN_AVATAR_ACCEPT} style={{ display: 'none' }} onChange={uploadAvatar} />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 }}>
                <Btn onClick={() => fileRef.current?.click()} disabled={avatarBusy}>{avatarBusy ? 'Saving…' : avatarUrl ? 'Change photo' : 'Upload photo'}</Btn>
                {avatarUrl && <Btn onClick={removeAvatar} disabled={avatarBusy}>Remove</Btn>}
              </div>
            </>
          )}
        </div>
      </div>
      <div style={grid}>
        <div><div className="fbb-sub">Employee ID</div><div>{account.staff?.employeeId || '—'}</div></div>
        <div><div className="fbb-sub">Mobile</div><div>{account.staff?.mobile || '—'}</div></div>
        <div><div className="fbb-sub">Department</div><div>{account.staff?.department?.name || '—'}</div></div>
        <div><div className="fbb-sub">Role</div><div>{account.staff?.role?.name || (account.staff?.accessModel === 'owner' ? 'Super Admin' : 'Legacy Admin')}</div></div>
        <div><div className="fbb-sub">Active sessions</div><div>{account.activeSessions || 0}</div></div>
        <div><div className="fbb-sub">Last sign-in</div><div>{when(account.lastLogin)}</div></div>
      </div>
      <div>
        <strong style={{ fontSize: 13 }}>Effective permissions ({account.staff?.accessModel === 'rbac' ? permissions.length : 'All'})</strong>
        <div className="fbb-sub" style={{ marginTop: 4 }}>
          {account.staff?.accessModel === 'owner' ? 'Super Admin — unrestricted access'
            : account.staff?.accessModel !== 'rbac' ? 'Legacy Admin — keeps pre-migration access until moved to a role'
              : permissions.length ? permissions.map((p) => permText(p, catalogue?.modules)).join(', ') : 'No permissions granted'}
        </div>
      </div>
      <div style={grid}>
        <div>
          <strong style={{ fontSize: 13 }}>Recent login history</strong>
          <Refused error={logins.error} />
          <div className="fbb-sub" style={{ display: 'grid', gap: 4, marginTop: 4 }}>
            {(logins.data || []).slice(0, 8).map((l) => (
              <div key={l._id}>{when(l.at)} · {l.outcome === 'success' ? 'Signed in' : `Failed (${l.detail || 'error'})`} · {l.ip || '—'}</div>
            ))}
            {logins.data && logins.data.length === 0 && <div>No login history recorded.</div>}
          </div>
        </div>
        <div>
          <strong style={{ fontSize: 13 }}>Recent audit activity</strong>
          <Refused error={activity.error} />
          <div className="fbb-sub" style={{ display: 'grid', gap: 4, marginTop: 4 }}>
            {(activity.data || []).slice(0, 8).map((a) => (
              <div key={a._id}>{when(a.at)} · {a.action} · {a.outcome} {a.status || ''}</div>
            ))}
            {activity.data && activity.data.length === 0 && <div>No audit activity recorded.</div>}
          </div>
        </div>
      </div>
      </div>
    </Drawer>
  );
}

const ACCESS_BADGE = { owner: ['is-good', 'Super Admin'], legacy: ['is-warn', 'Old access'], rbac: ['is-info', 'Role'] };
export function Staff() {
  const ui = useFeedback();
  const run = useRun();
  const accounts = useLoad('/access/accounts');
  const roles = useLoad('/access/roles');
  const departments = useLoad('/access/departments');
  const [panel, setPanel] = useState(null); // { kind: 'new' | 'edit' | 'move' | 'detail', account? }
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const ready = roles.data && departments.data;
  const catalogue = roles.data?.catalogue;
  const reload = async () => { setPanel(null); await accounts.reload(); };
  const rows = useMemo(() => (accounts.data?.rows || []).filter((r) => {
    if (filter && (filter === 'disabled' ? r.isActive : !(r.isActive && r.staff?.accessModel === filter))) return false;
    if (deptFilter && r.staff?.department?._id !== deptFilter) return false;
    if (roleFilter && r.staff?.role?._id !== roleFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const hit = (r.name || '').toLowerCase().includes(q)
        || (r.email || '').toLowerCase().includes(q)
        || (r.staff?.employeeId || '').toLowerCase().includes(q);
      if (!hit) return false;
    }
    return true;
  }), [accounts.data, filter, search, deptFilter, roleFilter]);
  const disable = (r) => ui.collect(`${r.name} is signed out everywhere at once and cannot sign in until enabled again. The account and its history are kept.`, {
    title: `Disable ${r.name}?`, inputLabel: 'Reason', required: true, destructive: true, confirmLabel: 'Disable and sign out',
    action: async (reason) => run(() => adminPost(`/access/staff/${r._id}/disable`, { reason }), reload),
  });
  const enable = async (r) => { if (await ui.ask({ title: `Enable ${r.name}?`, message: 'They can sign in again with their password.', confirmLabel: 'Enable' })) await run(() => adminPost(`/access/staff/${r._id}/enable`), reload); };
  const sendLink = async (r) => {
    const invite = r.staff?.passwordPending;
    if (await ui.ask({ title: invite ? `Send ${r.name} a new set-password link?` : `Reset ${r.name}'s password?`, confirmLabel: 'Email the link',
      message: `A one-time link is emailed to ${r.email}. ${invite ? 'Any earlier link stops working.' : 'Their current password keeps working until they use the link; using it signs them out everywhere.'} The link is never shown here.` })) {
      await run(() => adminPost(`/access/staff/${r._id}/password-link`), reload);
    }
  };
  const revert = (r) => ui.collect(`${r.name} gets back exactly the access they had before the move (${(r.staff?.role?.name) || 'role'} is removed).`, {
    title: 'Move back to old access?', inputLabel: 'Reason', required: true, confirmLabel: 'Move back',
    action: async (reason) => run(() => adminPost(`/access/staff/${r._id}/migration/revert`, { reason }), reload),
  });
  const statusOf = (r) => (!r.isActive ? <><Badge tone="is-bad">Disabled</Badge>{r.staff?.disabled?.reason ? <div className="fbb-sub">{r.staff.disabled.reason}</div> : null}</>
    : r.staff?.passwordPending ? <><Badge tone="is-warn">Waiting for password</Badge><div className="fbb-sub">Link expires {when(r.staff.passwordLinkExpiresAt)}</div></>
      : <Badge tone="is-good">Active</Badge>);
  const pending = (accounts.data?.rows || []).filter((r) => r.staff?.accessModel === 'legacy').length;
  return (
    <section className="fbb-card">
      <CardHead title="Staff accounts" action={ready ? <Btn primary onClick={() => setPanel({ kind: 'new' })}>Add staff</Btn> : null}>
        Each person gets one role and, if needed, extra permissions that expire. New staff choose their own password from an emailed one-time link.
        {pending ? ` ${pending} existing account(s) still use their old access: use “Move to a role”.` : ''}
      </CardHead>
      <Refused error={accounts.error || roles.error || departments.error} />
      {panel && panel.kind === 'detail' && <StaffDetailPanel account={panel.account} catalogue={catalogue} onClose={() => setPanel(null)} onChanged={() => accounts.reload()} />}
      {panel && panel.kind !== 'detail' && ready && (panel.kind === 'move'
        ? <MoveToRole account={panel.account} roles={roles.data.rows} departments={departments.data} catalogue={catalogue} onDone={reload} onCancel={() => setPanel(null)} />
        : <StaffForm account={panel.account} roles={roles.data.rows} departments={departments.data} catalogue={catalogue} accounts={accounts.data?.rows || []} onDone={reload} onCancel={() => setPanel(null)} />)}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8, marginBottom: 12 }}>
        <input className="fbb-input" placeholder="Search name, email, employee ID…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search staff" />
        <select className="fbb-input" value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)} aria-label="Filter by department">
          <option value="">All departments</option>{(departments.data || []).map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}
        </select>
        <select className="fbb-input" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} aria-label="Filter by role">
          <option value="">All roles</option>{(roles.data?.rows || []).map((r) => <option key={r._id} value={r._id}>{r.name}</option>)}
        </select>
        <select className="fbb-input" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Show">
          <option value="">Everyone</option><option value="rbac">On a role</option><option value="legacy">Old access</option><option value="disabled">Disabled</option>
        </select>
      </div>
      <div className="access-staff-table">
      <Table rows={rows} empty="No accounts match." columns={[
        ['Person', (r) => <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <AdminAvatar src={r.avatar} name={r.name} size={34} />
          <div style={{ minWidth: 0 }}><strong>{r.name}</strong><div className="fbb-sub">{r.email}{r.staff?.employeeId ? ` · ${r.staff.employeeId}` : ''}</div></div>
        </div>],
        ['Access', (r) => { const [tone, label] = ACCESS_BADGE[r.staff?.accessModel] || ACCESS_BADGE.legacy; return <><Badge tone={tone}>{r.staff?.accessModel === 'rbac' ? r.staff.role?.name || 'No role' : label}</Badge>
          {r.staff?.department ? <div className="fbb-sub">{r.staff.department.name}</div> : null}{r.staff?.role?.status === 'disabled' ? <div className="fbb-sub" style={{ color: '#b42318' }}>Role disabled</div> : null}</>; }],
        ['Extra perms', (r) => (r.staff?.extraGrants?.length ? r.staff.extraGrants.map((g) => <div key={g.permission} className="fbb-sub" style={g.expired ? { textDecoration: 'line-through' } : undefined}>{permText(g.permission, catalogue?.modules)} · until {day(g.expiresAt)}</div>) : '—')],
        ['Last sign-in', (r) => <span style={{ whiteSpace: 'nowrap' }}>{r.lastLogin ? shortWhen(r.lastLogin) : 'Never'}
          <div className="fbb-sub">{r.activeSessions ? `Signed in on ${r.activeSessions} device${r.activeSessions === 1 ? '' : 's'}` : 'Not signed in now'}</div></span>],
        ['Status', statusOf],
        ['', (r) => (r.staff?.accessModel === 'owner' ? <span className="fbb-sub">Managed by the owner only</span> : (
          <div style={{ ...row, gap: 6, flexWrap: 'nowrap', alignItems: 'center' }}>
            <Btn onClick={() => setPanel({ kind: 'detail', account: r })} disabled={Boolean(panel)}>Details</Btn>
            {r.staff?.accessModel === 'rbac' && <Btn onClick={() => setPanel({ kind: 'edit', account: r })} disabled={!ready || Boolean(panel)}>Edit</Btn>}
            {r.staff?.accessModel === 'legacy' && r.isActive && <Btn primary onClick={() => setPanel({ kind: 'move', account: r })} disabled={!ready || Boolean(panel)}>Move to a role</Btn>}
            {/* Less frequent actions sit in a small menu so each row keeps one line of buttons. */}
            <details style={MORE.wrap}>
              <summary style={{ ...MORE.summary, padding: '6px 10px', fontSize: 12.5 }} aria-label={`More actions for ${r.name}`}>More ▾</summary>
              <div style={MORE.menu} onClick={(e) => e.currentTarget.parentElement.removeAttribute('open')}>
                {r.isActive && <Btn onClick={() => sendLink(r)}>{r.staff?.passwordPending ? 'Resend set-password link' : 'Reset password'}</Btn>}
                {r.staff?.canRevert && <Btn onClick={() => revert(r)}>Move back to old access</Btn>}
                {r.isActive ? <Btn onClick={() => disable(r)}>Disable account</Btn> : <Btn onClick={() => enable(r)}>Enable account</Btn>}
              </div>
            </details>
          </div>
        ))],
      ]} />
      </div>
    </section>
  );
}
