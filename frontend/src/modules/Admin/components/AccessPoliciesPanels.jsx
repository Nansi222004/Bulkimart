import React, { useEffect, useState } from 'react';
import { useAdmin } from '../context/AdminContext';
import { adminPut, qs } from '../../../utils/adminApi';
import { Badge, Btn, CardHead, PageControls, Refused, Table, useLoad, when, who } from './accessUi';
import ApprovalsTab from './ApprovalsTab';
import ApprovalChainsPanel from './ApprovalChainsPanel';

export function MaskingPolicyPanel() {
  const { triggerToast } = useAdmin();
  const { data, error, reload } = useLoad('/access/masking-policy');
  const [enabled, setEnabled] = useState(true);
  const [rules, setRules] = useState({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!data) return;
    setEnabled(Boolean(data.enabled));
    setRules(data.rules || {});
  }, [data]);

  const setRule = (key, patch) => setRules((prev) => ({ ...prev, [key]: { ...(prev[key] || {}), ...patch } }));

  const save = async () => {
    if (note.trim().length < 5) {
      triggerToast('Enter a change reason (at least 5 characters)', { type: 'error' });
      return;
    }
    setBusy(true);
    try {
      const res = await adminPut('/access/masking-policy', { enabled, rules, note: note.trim() });
      triggerToast(res.message || 'Data masking policy saved');
      setNote('');
      await reload();
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="fbb-card">
      <CardHead title="Data Masking Policies">
        Controls server-side masking of customer, seller and delivery contact/bank details for staff who do not have explicit unmasked access on their role. Super Admin always sees complete data.
      </CardHead>
      <Refused error={error} />
      {data && (
        <div style={{ display: 'grid', gap: 12 }}>
          <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center', fontWeight: 600, fontSize: 13 }}>
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={busy} />
            Enable server-side sensitive data masking globally (revision {data.revision})
          </label>
          <Table
            rows={data.fields || []}
            columns={[
              ['Sensitive field category', (f) => <strong>{f.label}</strong>],
              ['Mask by default', (f) => (
                <input
                  type="checkbox"
                  checked={Boolean(rules[f.key]?.enabled)}
                  onChange={(e) => setRule(f.key, { enabled: e.target.checked })}
                  disabled={busy || !enabled}
                  aria-label={`Mask ${f.label}`}
                />
              )],
              ['Visible trailing digits (phones / accounts)', (f) => (
                ['customer_phone', 'seller_contact', 'seller_bank', 'delivery_contact', 'delivery_bank'].includes(f.key) ? (
                  <input
                    className="fbb-input"
                    type="number"
                    min="0"
                    max="6"
                    style={{ width: 80 }}
                    value={rules[f.key]?.showLastDigits ?? 4}
                    onChange={(e) => setRule(f.key, { showLastDigits: Number(e.target.value) })}
                    disabled={busy || !enabled}
                  />
                ) : <span className="fbb-sub">Partial format</span>
              )],
            ]}
          />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600, flex: '1 1 260px' }}>
              Change reason (required)
              <input className="fbb-input" value={note} maxLength={500} placeholder="Why are you updating masking policy?" onChange={(e) => setNote(e.target.value)} disabled={busy} />
            </label>
            <Btn primary onClick={save} disabled={busy || note.trim().length < 5}>{busy ? 'Saving…' : 'Save masking policy'}</Btn>
          </div>
        </div>
      )}
    </section>
  );
}

export function ApprovalConfigAndDashboardPanel() {
  const { triggerToast } = useAdmin();
  const { data, error, reload } = useLoad('/approvals/config');
  const [enabled, setEnabled] = useState(true);
  const [rules, setRules] = useState({});
  const [moduleRules, setModuleRules] = useState({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!data) return;
    setEnabled(Boolean(data.enabled));
    setRules(data.rules || {});
    setModuleRules(data.moduleRules || {});
  }, [data]);

  const setRule = (op, patch) => setRules((prev) => ({ ...prev, [op]: { ...(prev[op] || {}), ...patch } }));
  const setModuleRule = (mod, op, val) => setModuleRules((prev) => ({
    ...prev,
    [mod]: { ...(prev[mod] || {}), [op]: val },
  }));

  const save = async () => {
    if (note.trim().length < 5) {
      triggerToast('Enter a change reason (at least 5 characters)', { type: 'error' });
      return;
    }
    setBusy(true);
    try {
      const res = await adminPut('/approvals/config', { enabled, rules, moduleRules, note: note.trim() });
      triggerToast(res.message || 'Approval policy saved');
      setNote('');
      await reload();
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const financialOps = (data?.operations || []).filter((op) => !['record_delete', 'record_restore', 'record_permanent_delete'].includes(op.key));

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <section className="fbb-card">
        <CardHead title="Maker-Checker Approval Configuration">
          Configure which sensitive operations require approval before execution. Only genuine Super Admins can approve delete, restore, and permanent-delete requests (Deputy Super Admins and staff cannot approve).
          {data?.activeSuperAdminCount != null ? ` Active Super Admins: ${data.activeSuperAdminCount}.` : ''}
        </CardHead>
        <Refused error={error} />
        {data && (
          <div style={{ display: 'grid', gap: 16 }}>
            <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center', fontWeight: 600, fontSize: 13 }}>
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={busy} />
              Enable Maker-Checker approvals globally (revision {data.revision})
            </label>
            <Table
              rows={financialOps}
              columns={[
                ['Operation', (op) => <><strong>{op.label}</strong><div className="fbb-sub">Required approver permission: {op.requiredPermission}</div></>],
                ['Require 2-person approval', (op) => (
                  <input
                    type="checkbox"
                    checked={Boolean(rules[op.key]?.required)}
                    onChange={(e) => setRule(op.key, { required: e.target.checked })}
                    disabled={busy || !enabled}
                    aria-label={`Require approval for ${op.label}`}
                  />
                )],
                ['Minimum amount (INR, 0 = all)', (op) => (
                  op.key !== 'sensitive_export' ? (
                    <input
                      className="fbb-input"
                      type="number"
                      min="0"
                      style={{ width: 120 }}
                      value={rules[op.key]?.minAmount ?? 0}
                      onChange={(e) => setRule(op.key, { minAmount: Number(e.target.value) })}
                      disabled={busy || !enabled}
                    />
                  ) : 'N/A'
                )],
              ]}
            />
            <div>
              <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Per-Module Delete / Restore / Permanent Delete Policies</h4>
              <p className="fbb-sub" style={{ margin: '0 0 10px' }}>
                Defaults: Delete approval ON · Restore approval OFF · Permanent delete approval ON (Super Admin only).
              </p>
              <Table
                rows={data.recordModules || []}
                columns={[
                  ['Module', (m) => <><strong>{m.label}</strong><div className="fbb-sub">{m.key}</div></>],
                  ['Delete approval', (m) => (
                    <input
                      type="checkbox"
                      checked={Boolean(moduleRules[m.key]?.record_delete ?? true)}
                      onChange={(e) => setModuleRule(m.key, 'record_delete', e.target.checked)}
                      disabled={busy || !enabled}
                      aria-label={`Require delete approval for ${m.label}`}
                    />
                  )],
                  ['Restore approval', (m) => (
                    <input
                      type="checkbox"
                      checked={Boolean(moduleRules[m.key]?.record_restore ?? false)}
                      onChange={(e) => setModuleRule(m.key, 'record_restore', e.target.checked)}
                      disabled={busy || !enabled}
                      aria-label={`Require restore approval for ${m.label}`}
                    />
                  )],
                  ['Permanent delete approval', (m) => (
                    <input
                      type="checkbox"
                      checked={Boolean(moduleRules[m.key]?.record_permanent_delete ?? true)}
                      onChange={(e) => setModuleRule(m.key, 'record_permanent_delete', e.target.checked)}
                      disabled={busy || !enabled}
                      aria-label={`Require permanent delete approval for ${m.label}`}
                    />
                  )],
                ]}
              />
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
              <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600, flex: '1 1 260px' }}>
                Change reason (required)
                <input className="fbb-input" value={note} maxLength={500} placeholder="Why are you updating approval rules?" onChange={(e) => setNote(e.target.value)} disabled={busy} />
              </label>
              <Btn primary onClick={save} disabled={busy || note.trim().length < 5}>{busy ? 'Saving…' : 'Save approval configuration'}</Btn>
            </div>
          </div>
        )}
      </section>
      <ApprovalChainsPanel policy={data} onPolicySaved={reload} />
      <ApprovalsTab />
    </div>
  );
}

export function SecurityActivityPanel() {
  const [outcome, setOutcome] = useState('');
  const [action, setAction] = useState('');
  const [page, setPage] = useState(1);
  const { data, meta, error, reload } = useLoad(`/access/security-activity${qs({ outcome: outcome || undefined, action: action || undefined, page, limit: 100 })}`);

  return (
    <section className="fbb-card">
      <CardHead
        title="Security Activity"
        action={
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <select className="fbb-input" value={outcome} onChange={(e) => { setOutcome(e.target.value); setPage(1); }} aria-label="Filter outcome">
              <option value="">All outcomes</option>
              <option value="success">Success</option>
              <option value="failed">Failed</option>
              <option value="denied">Denied</option>
            </select>
            <select className="fbb-input" value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} aria-label="Filter event">
              <option value="">All security events</option>
              <option value="auth.login">Successful logins</option>
              <option value="auth.login_failed">Failed logins</option>
              <option value="security.failed_login_alert">Failed login alerts</option>
              <option value="security.new_device_login">New device/browser alerts</option>
              <option value="auth.password_set">Password changes</option>
              <option value="access.password_reset_sent">Password reset requests</option>
              <option value="access.staff_disabled">Account disablement</option>
              <option value="access.staff_enabled">Account reactivation</option>
              <option value="access.session_revoked">Admin session revocations</option>
              <option value="security.other_sessions_revoked">Other sessions ended</option>
              <option value="security.config_updated">Security setting changes</option>
            </select>
            <Btn onClick={reload}>Refresh</Btn>
          </div>
        }
      >
        Successful logins, failed attempts, password resets, account disablement/reactivation, session revocations and security changes.{meta?.total != null ? ` ${meta.total} events.` : ''}
      </CardHead>
      <Refused error={error} />
      <Table
        rows={data || []}
        empty="No security events recorded yet."
        columns={[
          ['When', (e) => when(e.at)],
          ['Actor', (e) => (e.actorId ? who(e.actorId) : 'Unknown')],
          ['Affected account', (e) => (e.targetAdminId ? who(e.targetAdminId) : '—')],
          ['Event', (e) => <><strong>{e.action}</strong><div className="fbb-sub">{e.detail || '—'}</div></>],
          ['Outcome', (e) => <Badge tone={e.outcome === 'success' ? 'is-good' : e.outcome === 'denied' ? 'is-warn' : 'is-bad'}>{e.outcome}</Badge>],
          ['Device / IP', (e) => <>{e.userAgent ? e.userAgent.slice(0, 50) : '—'}<div className="fbb-sub">{e.ip || '—'}</div></>],
        ]}
      />
      <PageControls meta={meta} onPage={setPage} />
    </section>
  );
}

export function SessionSettingsPanel() {
  const { triggerToast } = useAdmin();
  const { data, error, reload } = useLoad('/access/security-config');
  const [form, setForm] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!data) return;
    setForm({
      idleTimeoutMinutes: data.idleTimeoutMinutes,
      maxLifetimeHours: data.maxLifetimeHours,
      loginAlertsEnabled: data.loginAlertsEnabled,
      failedLoginThreshold: data.failedLoginThreshold,
      alertCooldownMinutes: data.alertCooldownMinutes,
      alertOnNewDevice: data.alertOnNewDevice,
      alertOnPasswordReset: data.alertOnPasswordReset,
      alertOnPasswordChange: data.alertOnPasswordChange,
      alertOnAccountDisable: data.alertOnAccountDisable,
    });
  }, [data]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    if (note.trim().length < 5) {
      triggerToast('Enter a change reason (at least 5 characters)', { type: 'error' });
      return;
    }
    setBusy(true);
    try {
      const res = await adminPut('/access/security-config', { ...form, note: note.trim() });
      triggerToast(res.message || 'Session settings saved');
      setNote('');
      await reload();
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="fbb-card">
      <CardHead title="Basic Session &amp; Login Alert Settings">
        Configure global admin session idle timeout, maximum session lifetime and email alert thresholds. Super Admin only.
      </CardHead>
      <Refused error={error} />
      {form && (
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
              Session idle timeout (minutes, 0 = off)
              <input className="fbb-input" type="number" min="0" max="43200" value={form.idleTimeoutMinutes} onChange={(e) => set('idleTimeoutMinutes', Number(e.target.value))} disabled={busy} />
            </label>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
              Maximum session lifetime (hours)
              <input className="fbb-input" type="number" min="1" max="8760" value={form.maxLifetimeHours} onChange={(e) => set('maxLifetimeHours', Number(e.target.value))} disabled={busy} />
            </label>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
              Failed login alert threshold (attempts)
              <input className="fbb-input" type="number" min="2" max="20" value={form.failedLoginThreshold} onChange={(e) => set('failedLoginThreshold', Number(e.target.value))} disabled={busy} />
            </label>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
              Alert deduplication cooldown (minutes)
              <input className="fbb-input" type="number" min="1" max="1440" value={form.alertCooldownMinutes} onChange={(e) => set('alertCooldownMinutes', Number(e.target.value))} disabled={busy} />
            </label>
          </div>

          <div style={{ display: 'grid', gap: 8 }}>
            <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center', fontSize: 13, fontWeight: 600 }}>
              <input type="checkbox" checked={form.loginAlertsEnabled} onChange={(e) => set('loginAlertsEnabled', e.target.checked)} disabled={busy} />
              Enable security &amp; login email alerts
            </label>
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', paddingLeft: 18 }}>
              <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                <input type="checkbox" checked={form.alertOnNewDevice} onChange={(e) => set('alertOnNewDevice', e.target.checked)} disabled={busy || !form.loginAlertsEnabled} />
                New browser / device sign-in
              </label>
              <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                <input type="checkbox" checked={form.alertOnPasswordReset} onChange={(e) => set('alertOnPasswordReset', e.target.checked)} disabled={busy || !form.loginAlertsEnabled} />
                Password reset requests
              </label>
              <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                <input type="checkbox" checked={form.alertOnPasswordChange} onChange={(e) => set('alertOnPasswordChange', e.target.checked)} disabled={busy || !form.loginAlertsEnabled} />
                Successful password changes
              </label>
              <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                <input type="checkbox" checked={form.alertOnAccountDisable} onChange={(e) => set('alertOnAccountDisable', e.target.checked)} disabled={busy || !form.loginAlertsEnabled} />
                Account disablement
              </label>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600, flex: '1 1 260px' }}>
              Change reason (required)
              <input className="fbb-input" value={note} maxLength={500} placeholder="Why are you changing session settings?" onChange={(e) => setNote(e.target.value)} disabled={busy} />
            </label>
            <Btn primary onClick={save} disabled={busy || note.trim().length < 5}>{busy ? 'Saving…' : 'Save session settings'}</Btn>
          </div>
        </div>
      )}
    </section>
  );
}
