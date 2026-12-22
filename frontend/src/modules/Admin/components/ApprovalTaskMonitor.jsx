import React, { useState } from 'react';
import DateInput from '../../../components/DateInput';
import { qs } from '../../../utils/adminApi';
import { canDo } from '../utils/adminAccess';
import { useAdminAccess } from '../context/AdminAccessContext';
import { Badge, Btn, CardHead, Refused, Table, useLoad, when } from './accessUi';
import { downloadAdminFile, exportErrorText } from './ModuleReports';
import { STATUS_TONE, statusText } from './ApprovalRequestDetail';

// Read-only Task monitor (approval chains Phase 4): what is waiting, at which step and for how long; what is late;
// what finished. Backend: GET /api/admin/approvals/monitor (+ /export for Excel). Shows only tasks from modules the
// viewer can view; a Reporting Manager also sees everything raised by the people who report to them.

const VIEWS = [
  ['pending', 'Pending'],
  ['overdue', 'Overdue'],
  ['completed', 'Completed'],
  ['failed', 'Failed / needs review'],
  ['all', 'All'],
];
const money = (v) => (v == null ? '' : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
const waited = (since, now = Date.now()) => {
  if (!since) return '';
  const h = Math.max(0, Math.floor((now - new Date(since).getTime()) / 3600000));
  return h < 24 ? `${h} h` : `${Math.floor(h / 24)} d ${h % 24} h`;
};

function Tile({ label, value, tone, active, onClick }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      style={{ textAlign: 'left', padding: 12, borderRadius: 10, border: `1px solid ${active ? '#0f172a' : '#e2e8f0'}`, background: active ? '#f1f5f9' : '#fff', cursor: 'pointer' }}>
      <div className="fbb-sub">{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: tone || '#0f172a' }}>{value ?? '—'}</div>
    </button>
  );
}

export default function ApprovalTaskMonitor({ onOpen }) {
  const access = useAdminAccess();
  const canExport = canDo(access, 'reports.export');
  const [view, setView] = useState('pending');
  const [module, setModule] = useState('all');
  const [staff, setStaff] = useState('all');
  const [team, setTeam] = useState('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState(null);
  const badDates = Boolean(from && to && from > to);
  const query = qs({ view, module, staff, team: team === 'mine' ? 'mine' : undefined, from: from || undefined, to: to || undefined });
  const monitor = useLoad(badDates ? null : `/approvals/monitor${query}`);
  const m = monitor.data;

  const download = async () => {
    if (exporting || badDates) return;
    setExporting(true);
    setNotice(null);
    try {
      const filename = await downloadAdminFile(`/approvals/monitor/export${query}`);
      setNotice({ ok: true, text: `Downloaded ${filename}` });
    } catch (err) {
      setNotice({ ok: false, text: exportErrorText(err) });
    } finally {
      setExporting(false);
    }
  };

  const clear = () => { setModule('all'); setStaff('all'); setTeam('all'); setFrom(''); setTo(''); };

  return (
    <section className="fbb-card" aria-label="Task monitor">
      <CardHead
        title="Task monitor"
        action={(
          <div style={{ display: 'flex', gap: 8 }}>
            {canExport && <Btn primary onClick={download} disabled={exporting || badDates || !m} aria-busy={exporting}>{exporting ? 'Preparing…' : 'Download Excel'}</Btn>}
            <Btn onClick={monitor.reload}>Refresh</Btn>
          </div>
        )}
      >
        Read-only view of approval tasks: what is waiting and with whom, what is late, and what is finished. You see tasks from the modules you can view{m?.myTeamSize ? `, including everything raised by the ${m.myTeamSize} ${m.myTeamSize === 1 ? 'person' : 'people'} who report to you` : ''}.
      </CardHead>

      <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', marginBottom: 12 }}>
        <Tile label="Pending" value={m?.summary.pending} active={view === 'pending'} onClick={() => setView('pending')} />
        <Tile label="Overdue" value={m?.summary.overdue} tone={m?.summary.overdue ? '#b42318' : undefined} active={view === 'overdue'} onClick={() => setView('overdue')} />
        <Tile label="Completed" value={m?.summary.completed} tone="#027a48" active={view === 'completed'} onClick={() => setView('completed')} />
        <Tile label="Failed / needs review" value={m?.summary.failed} tone={m?.summary.failed ? '#b42318' : undefined} active={view === 'failed'} onClick={() => setView('failed')} />
        <Tile label="All" value={m?.summary.total} active={view === 'all'} onClick={() => setView('all')} />
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end', marginBottom: 10 }}>
        <label className="fbb-field"><span className="fbb-field-label">Show</span>
          <select className="fbb-input" value={view} onChange={(e) => setView(e.target.value)} aria-label="Show">
            {VIEWS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select></label>
        <label className="fbb-field"><span className="fbb-field-label">Module</span>
          <select className="fbb-input" value={module} onChange={(e) => setModule(e.target.value)} aria-label="Module">
            <option value="all">All modules</option>
            {(m?.modules || []).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
          </select></label>
        <label className="fbb-field"><span className="fbb-field-label">Requested by</span>
          <select className="fbb-input" value={staff} onChange={(e) => setStaff(e.target.value)} aria-label="Requested by">
            <option value="all">All staff</option>
            {(m?.staffOptions || []).map((s) => <option key={s._id} value={s._id}>{s.name || s.email}</option>)}
          </select></label>
        {m?.myTeamSize > 0 && (
          <label className="fbb-field"><span className="fbb-field-label">Team</span>
            <select className="fbb-input" value={team} onChange={(e) => setTeam(e.target.value)} aria-label="Team">
              <option value="all">Everyone I can see</option>
              <option value="mine">Only my team</option>
            </select></label>
        )}
        <div className="fbb-field"><span className="fbb-field-label">From</span><DateInput value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" /></div>
        <div className="fbb-field"><span className="fbb-field-label">To</span><DateInput value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" /></div>
        <Btn onClick={clear}>Clear filters</Btn>
      </div>

      {badDates && <p role="alert" className="fbb-sub" style={{ color: '#b42318' }}>The From date is after the To date.</p>}
      {notice && <p role={notice.ok ? 'status' : 'alert'} className="fbb-sub" style={{ color: notice.ok ? '#027a48' : '#b42318' }}>{notice.text}</p>}
      {m?.truncated && <p className="fbb-sub" role="status">Only the newest 2,000 requests were checked. Narrow the dates to see older ones.</p>}
      <Refused error={monitor.error} />

      {(view === 'pending' || view === 'overdue') && (m?.byStep || []).length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <strong style={{ fontSize: 13 }}>Waiting by step</strong>
          <Table
            rows={m.byStep}
            columns={[
              ['Step', (s) => <>Step {s.step}: {s.name}<div className="fbb-sub">{s.approver}</div></>],
              ['Waiting', (s) => s.count],
              ['Overdue', (s) => (s.overdue ? <Badge tone="is-bad">{s.overdue}</Badge> : '0')],
              ['Oldest', (s) => <>{waited(s.oldest)}<div className="fbb-sub">since {when(s.oldest)}</div></>],
            ]}
          />
        </div>
      )}

      <Table
        rows={m?.rows || []}
        empty={m ? 'No tasks match these filters.' : 'Loading…'}
        columns={[
          ['Request', (r) => <><strong>{r.requestNo}</strong><div className="fbb-sub">{r.task} · {r.moduleLabel}</div></>],
          ['Record', (r) => <>{r.record || '—'}{r.amount != null ? <div className="fbb-sub">{money(r.amount)}</div> : null}</>],
          ['Requested by', (r) => <>{r.requester?.name || '—'}<div className="fbb-sub">{when(r.submittedAt)}</div></>],
          ['Status', (r) => <>{r.overdue ? <Badge tone="is-bad">Overdue</Badge> : <Badge tone={STATUS_TONE[r.status] || ''}>{statusText(r.status)}</Badge>}</>],
          ['Step / waiting with', (r) => (r.step
            ? <>Step {r.step.index + 1} of {r.step.total}: {r.step.name}<div className="fbb-sub">{r.step.approver}</div><div className="fbb-sub">Waiting {waited(r.step.waitingSince)}{r.step.dueAt ? ` · due ${when(r.step.dueAt)}` : ''}</div></>
            : <>{r.stepsDone ? `${r.stepsDone} step${r.stepsDone === 1 ? '' : 's'} approved` : '—'}{r.decidedBy ? <div className="fbb-sub">By {r.decidedBy}</div> : null}{r.completedAt ? <div className="fbb-sub">{when(r.completedAt)}</div> : null}</>)],
          ['', (r) => (onOpen ? <Btn onClick={() => onOpen(String(r._id))}>View</Btn> : null)],
        ]}
      />
    </section>
  );
}
