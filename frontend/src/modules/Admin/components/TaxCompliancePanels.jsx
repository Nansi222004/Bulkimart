import React, { useEffect, useMemo, useState } from 'react';
import { adminGet, adminPost, adminPatch, adminDelete, qs } from '../../../utils/adminApi';
import DateInput from '../../../components/DateInput';
import ModalPortal from '../../../components/ModalPortal';
import { formatDateTime } from '../../../utils/dateFormat';

// Tax rules, the accounts team's entry screens and Bulkimart's own invoices (Admin → Reports → Tax reports → Setup /
// Accounts entries). Every save goes through the server, which validates it, keeps the history and enforces
// maker-checker: the person who enters or changes something can never approve it. Amounts are typed in rupees and
// stored by the server in paise. No browser pop-ups: confirmations and reasons use the in-app dialog below.

const istToday = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const fyOf = (day) => { const y = Number(day.slice(0, 4)), m = Number(day.slice(5, 7)); const s = m >= 4 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
const fyOptions = () => { const cur = Number(fyOf(istToday()).slice(0, 4)); return [1, 0, -1, -2, -3].map((i) => { const s = cur + i; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; }); };
const MONTHS = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];
const fyMonths = (fy) => { const s = Number(fy.slice(0, 4)); return MONTHS.map((label, i) => { const y = i < 9 ? s : s + 1; const m = ((i + 3) % 12) + 1; return { value: `${y}-${String(m).padStart(2, '0')}`, label: `${label} ${y}` }; }); };
const rupees = (p) => (typeof p === 'number' ? `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—');
const dmy = (iso) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '—');
const STATUS = { pending: ['Waiting for approval', 'amber'], approved: ['Approved', 'green'], rejected: ['Rejected', 'red'], withdrawn: ['Withdrawn', 'slate'], cancelled: ['Cancelled', 'slate'] };
const Chip = ({ status, text }) => { const [label, tone] = STATUS[status] || [text || status, 'slate']; return <span className={`sa-tax-chip is-${tone}`}>{text || label}</span>; };
const CA_LABEL = { pending_ca: 'Pending CA Review', ca_approved: 'CA approved' };

/** In-app dialog for a confirmation, optionally with a reason box. */
function ActionDialog({ title, text, reasonLabel, reasonRequired = false, confirmLabel, tone = 'primary', onConfirm, onClose }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const go = async () => {
    if (reasonRequired && reason.trim().length < 5) { setError('Give a reason (at least 5 characters).'); return; }
    setBusy(true); setError('');
    try { await onConfirm(reason.trim()); onClose(); } catch (err) { setError(err.message || 'That did not work.'); setBusy(false); }
  };
  return <ModalPortal className="admin-modal-overlay" role="dialog" aria-modal="true" aria-label={title}>
    <div className="admin-modal" style={{ maxWidth: 520 }}>
      <div className="admin-modal-header"><h3 className="admin-modal-title">{title}</h3><button type="button" className="admin-modal-close" onClick={onClose} aria-label="Close">✕</button></div>
      <div className="sa-tax-dialog">
        {text && <p>{text}</p>}
        {reasonLabel && <label>{reasonLabel}<textarea rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus /></label>}
        {error && <p className="sa-report-error" role="alert">{error}</p>}
        <div className="sa-report-actions">
          <button type="button" className={tone === 'danger' ? 'sa-report-danger' : 'sa-report-primary'} disabled={busy} aria-busy={busy} onClick={go}>{busy ? 'Working…' : confirmLabel}</button>
          <button type="button" className="sa-report-secondary" disabled={busy} onClick={onClose}>Back</button>
        </div>
      </div>
    </div>
  </ModalPortal>;
}

/* =============================================================================================== tax rules */

const KINDS = [['fee_gst', 'GST on Bulkimart\'s fees'], ['tcs', 'GST TCS (section 52)'], ['tds', 'Income-tax TDS']];
const EMPTY_RULE = { key: '', label: '', effectiveFrom: '', effectiveTo: '', caStatus: 'pending_ca', taxability: '', sac: '', ratePercent: '', priceMode: '', invoiceRequired: false, rcm: false, valuation: '',
  appliesTo: '', section: '', payeeType: '', transactionType: '', noPanRatePercent: '', base: '', threshold: '', thresholdBusinessTypes: [], notes: '', reason: '' };
const ruleToForm = (r) => ({ ...EMPTY_RULE, ...Object.fromEntries(Object.keys(EMPTY_RULE).filter((k) => r[k] !== undefined && r[k] !== null).map((k) => [k, r[k]])),
  ratePercent: r.ratePercent ?? '', noPanRatePercent: r.noPanRatePercent ?? '', threshold: typeof r.thresholdPaise === 'number' ? String(r.thresholdPaise / 100) : '', reason: '' });

function ruleDetails(r, streams) {
  if (r.kind === 'fee_gst') {
    const parts = [{ taxable: 'Taxable', exempt: 'Exempt', nil: 'Nil-rated', non_gst: 'Outside GST' }[r.taxability]];
    if (r.taxability === 'taxable') parts.push(`${r.ratePercent}%`, r.priceMode === 'inclusive' ? 'price includes GST' : 'GST added on top');
    if (r.sac) parts.push(`SAC ${r.sac}`);
    if (r.invoiceRequired) parts.push('invoice');
    if (r.rcm) parts.push('reverse charge');
    if (r.valuation) parts.push(r.valuation === 'margin' ? 'GST on Bulkimart\'s share only' : 'GST on the full fare');
    return { what: streams.find((s) => s.key === r.key)?.label || r.key, details: parts.join(' · ') };
  }
  if (r.kind === 'tcs') return { what: 'GST TCS', details: `${r.ratePercent}% · ${r.appliesTo === 'all' ? 'all sellers' : 'GST-registered sellers only'}` };
  return { what: `${r.section} · ${r.key}`, details: [`${r.payeeType}`, `${r.ratePercent}% with PAN`, r.noPanRatePercent != null ? `${r.noPanRatePercent}% without PAN` : '', r.base === 'gross' ? 'on amount with GST' : 'on amount without GST',
    typeof r.thresholdPaise === 'number' ? `yearly threshold ${rupees(r.thresholdPaise)}${r.thresholdBusinessTypes?.length ? ` for ${r.thresholdBusinessTypes.join(', ')}` : ''}` : '', r.transactionType].filter(Boolean).join(' · ') };
}

export function TaxRulesPanel() {
  const [kind, setKind] = useState('fee_gst');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(null); // { mode: 'new' | 'edit', id?, values }
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const [dialog, setDialog] = useState(null);

  useEffect(() => {
    let alive = true;
    adminGet('/tax-reports/rules').then((b) => { if (alive) setData(b.data); }).catch((err) => { if (alive) setError(err.message || 'Could not load the tax rules.'); });
    return () => { alive = false; };
  }, [reload]);

  if (error) return <div className="sa-report-card sa-report-error-card" role="alert"><strong>Tax rules could not be loaded.</strong><p>{error}</p></div>;
  if (!data) return <p className="sa-report-hint">Loading tax rules…</p>;
  const { access = {}, streams = [], businessTypes = [], payeeTypes = [] } = data;
  const rules = data.rules.filter((r) => r.kind === kind);
  const v = form?.values;
  const set = (k) => (e) => { const val = e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e; setForm((f) => ({ ...f, values: { ...f.values, [k]: val } })); };

  const save = async (event) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true); setMessage(null);
    try {
      const body = { ...v, kind };
      const res = form.mode === 'edit' ? await adminPatch(`/tax-reports/rules/${form.id}`, body) : await adminPost('/tax-reports/rules', body);
      setMessage({ ok: true, text: res.message || 'Saved.' }); setForm(null); setReload((n) => n + 1);
    } catch (err) { setMessage({ ok: false, text: err.message || 'Could not save the rule.' }); } finally { setSaving(false); }
  };
  const act = (rule, action) => {
    const conf = {
      approve: { title: 'Approve this rule', text: 'From its start date it will be used in the tax reports and invoices.', reasonLabel: 'Note (optional)', confirmLabel: 'Approve' },
      reject: { title: 'Reject this rule', reasonLabel: 'Why is it rejected?', reasonRequired: true, confirmLabel: 'Reject', tone: 'danger' },
      withdraw: { title: 'Withdraw this rule', reasonLabel: 'Why is it withdrawn? (optional)', confirmLabel: 'Withdraw', tone: 'danger' },
    }[action];
    setDialog({ ...conf, onConfirm: async (reason) => {
      const res = await adminPost(`/tax-reports/rules/${rule._id}/${action}`, action === 'withdraw' ? { reason } : { note: reason });
      setMessage({ ok: true, text: res.message || 'Done.' }); setReload((n) => n + 1);
    } });
  };

  return <div className="sa-report-card sa-tax-rules">
    <h3>Tax rules</h3>
    <p className="sa-report-hint">Rates, SAC codes, sections and thresholds are entered here, not built into the system. A rule added by the Super Admin applies at once; one added by other staff needs approval by a different admin first. Mark it "CA approved" only when Bulkimart's CA has confirmed it; until then reports label it "Pending CA Review". To change an approved rule, add a new version with its own start date. A new version with the same start date replaces the old one.</p>
    <div className="sa-tax-tabs" role="tablist">
      {KINDS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={kind === k} className={kind === k ? 'is-active' : ''} onClick={() => { setKind(k); setForm(null); setMessage(null); }}>{label}</button>)}
    </div>
    {access.rules && !form && <div className="sa-report-actions"><button type="button" className="sa-report-primary" onClick={() => setForm({ mode: 'new', values: { ...EMPTY_RULE, key: kind === 'tcs' ? 'gst_tcs' : '' } })}>Add rule</button></div>}
    {message && <p className={message.ok ? 'sa-report-success' : 'sa-report-error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}

    {form && <form className="sa-module-filters sa-tax-settings-form sa-tax-rule-form" onSubmit={save} noValidate>
      <h4 className="sa-tax-wide sa-tax-subhead">{form.mode === 'edit' ? 'Edit rule (still waiting for approval)' : 'New rule'}</h4>
      {kind === 'fee_gst' && <>
        <label>Fee<select value={v.key} disabled={form.mode === 'edit'} onChange={set('key')}><option value="">Choose…</option>{streams.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></label>
        <label>GST treatment<select value={v.taxability} onChange={set('taxability')}><option value="">Choose…</option><option value="taxable">Taxable</option><option value="exempt">Exempt</option><option value="nil">Nil-rated</option><option value="non_gst">Outside GST</option></select></label>
        <label>SAC<input value={v.sac} maxLength={8} inputMode="numeric" onChange={set('sac')} /></label>
        {v.taxability === 'taxable' && <>
          <label>GST rate %<input value={v.ratePercent} inputMode="decimal" onChange={set('ratePercent')} /></label>
          <label>Price<select value={v.priceMode} onChange={set('priceMode')}><option value="">Choose…</option><option value="inclusive">Includes GST</option><option value="exclusive">GST added on top</option></select></label>
        </>}
        {['parcel', 'legal', 'service_fee'].includes(v.key) && <label>GST on<select value={v.valuation} onChange={set('valuation')}><option value="">As booked</option><option value="full_fare">The full fare</option><option value="margin">Bulkimart's share only</option></select></label>}
        <label className="sa-tax-check"><input type="checkbox" checked={v.invoiceRequired} onChange={set('invoiceRequired')} /> Bulkimart issues an invoice</label>
        <label className="sa-tax-check"><input type="checkbox" checked={v.rcm} onChange={set('rcm')} /> Reverse charge</label>
      </>}
      {kind === 'tcs' && <>
        <label>TCS rate % (total)<input value={v.ratePercent} inputMode="decimal" onChange={set('ratePercent')} /></label>
        <label>Applies to<select value={v.appliesTo} onChange={set('appliesTo')}><option value="">Choose…</option><option value="registered">GST-registered sellers only</option><option value="all">All sellers</option></select></label>
      </>}
      {kind === 'tds' && <>
        <label>Short code<input value={v.key} maxLength={60} disabled={form.mode === 'edit'} placeholder="e.g. 194o_sellers" onChange={set('key')} /></label>
        <label>Section<input value={v.section} maxLength={20} onChange={set('section')} /></label>
        <label>Deducted from<select value={v.payeeType} onChange={set('payeeType')}><option value="">Choose…</option>{payeeTypes.map((p) => <option key={p} value={p}>{p}</option>)}</select></label>
        <label>Payment type<input value={v.transactionType} maxLength={120} onChange={set('transactionType')} /></label>
        <label>Rate % with PAN<input value={v.ratePercent} inputMode="decimal" onChange={set('ratePercent')} /></label>
        <label>Rate % without PAN<input value={v.noPanRatePercent} inputMode="decimal" onChange={set('noPanRatePercent')} /></label>
        <label>TDS on<select value={v.base} onChange={set('base')}><option value="">Choose…</option><option value="taxable">Amount without GST</option><option value="gross">Amount with GST</option></select></label>
        <label>Yearly threshold (₹)<input value={v.threshold} inputMode="decimal" onChange={set('threshold')} /></label>
        <fieldset className="sa-tax-wide sa-tax-fieldset"><legend>Threshold applies to (with PAN)</legend>
          {businessTypes.map((b) => <label key={b} className="sa-tax-check"><input type="checkbox" checked={v.thresholdBusinessTypes.includes(b)} onChange={(e) => set('thresholdBusinessTypes')(e.target.checked ? [...v.thresholdBusinessTypes, b] : v.thresholdBusinessTypes.filter((x) => x !== b))} /> {b}</label>)}
        </fieldset>
      </>}
      <label>Starts on<DateInput value={v.effectiveFrom} onChange={(e) => set('effectiveFrom')(e.target.value)} /></label>
      <label>Ends on (optional)<DateInput value={v.effectiveTo} onChange={(e) => set('effectiveTo')(e.target.value)} /></label>
      <label>CA status<select value={v.caStatus} onChange={set('caStatus')}><option value="pending_ca">Pending CA Review</option><option value="ca_approved">CA approved</option></select></label>
      <label>Name (optional)<input value={v.label} maxLength={120} onChange={set('label')} /></label>
      <label className="sa-tax-wide">Notes (e.g. notification or CA reference)<textarea rows={2} maxLength={1000} value={v.notes} onChange={set('notes')} /></label>
      {form.mode === 'edit' && <label className="sa-tax-wide">Reason for change<input value={v.reason} maxLength={500} onChange={set('reason')} /></label>}
      <div className="sa-report-actions">
        <button type="submit" className="sa-report-primary" disabled={saving} aria-busy={saving}>{saving ? 'Saving…' : 'Save'}</button>
        <button type="button" className="sa-report-secondary" disabled={saving} onClick={() => setForm(null)}>Cancel</button>
      </div>
    </form>}

    <div className="sa-report-table-wrap">
      <table className="sa-report-table">
        <thead><tr><th scope="col">For</th><th scope="col">Details</th><th scope="col">From</th><th scope="col">To</th><th scope="col">CA</th><th scope="col">Approval</th><th scope="col">Actions</th></tr></thead>
        <tbody>
          {rules.length ? rules.map((r) => {
            const d = ruleDetails(r, streams);
            const replaced = Boolean(r.supersededBy);
            return <tr key={r._id} className={replaced ? 'is-muted' : ''}>
              <td data-label="For">{d.what}{r.label ? <div className="sa-tax-sub">{r.label}</div> : null}</td>
              <td data-label="Details">{d.details}{r.notes ? <div className="sa-tax-sub">{r.notes}</div> : null}</td>
              <td data-label="From">{dmy(r.effectiveFrom)}</td>
              <td data-label="To">{r.effectiveTo ? dmy(r.effectiveTo) : 'Open'}</td>
              <td data-label="CA"><span className={`sa-tax-chip ${r.caStatus === 'ca_approved' ? 'is-green' : 'is-amber'}`}>{CA_LABEL[r.caStatus]}</span></td>
              <td data-label="Approval"><Chip status={replaced ? 'withdrawn' : r.approval?.status} text={replaced ? 'Replaced' : ''} />
                <div className="sa-tax-sub">By {r.approval?.makerName || '—'}{r.approval?.checkerName ? ` · ${r.approval.status === 'rejected' ? 'rejected' : 'approved'} by ${r.approval.checkerName}` : ''}</div>
                {r.approval?.status === 'rejected' && r.approval.note ? <div className="sa-tax-sub">“{r.approval.note}”</div> : null}</td>
              <td data-label="Actions" className="sa-tax-row-actions">
                {r.approval?.status === 'pending' && access.approve && <><button type="button" className="sa-report-secondary" onClick={() => act(r, 'approve')}>Approve</button><button type="button" className="sa-report-secondary" onClick={() => act(r, 'reject')}>Reject</button></>}
                {['pending', 'rejected'].includes(r.approval?.status) && access.rules && <><button type="button" className="sa-report-secondary" onClick={() => setForm({ mode: 'edit', id: r._id, values: ruleToForm(r) })}>Edit</button><button type="button" className="sa-report-secondary" onClick={() => act(r, 'withdraw')}>Withdraw</button></>}
                {r.approval?.status === 'approved' && !replaced && access.rules && <button type="button" className="sa-report-secondary" onClick={() => setForm({ mode: 'new', values: { ...ruleToForm(r), effectiveFrom: '', effectiveTo: '' } })}>New version</button>}
              </td>
            </tr>;
          }) : <tr><td colSpan={7} className="sa-report-empty">No rules yet. {kind === 'fee_gst' ? 'Until a fee has an approved rule it is left out of invoices and GST returns.' : 'Until a rule is approved, this tax is shown as 0.'}</td></tr>}
        </tbody>
      </table>
    </div>
    {dialog && <ActionDialog {...dialog} onClose={() => setDialog(null)} />}
  </div>;
}

/* =============================================================================================== accounts entries */

const toInput = (field, value) => {
  if (value === null || value === undefined) return field.type === 'bool' ? false : '';
  if (field.type === 'money') return String(value / 100);
  return value;
};

function FieldInput({ field, value, onChange, states }) {
  const common = { 'aria-required': field.required || undefined };
  switch (field.type) {
    case 'textarea': return <textarea rows={2} maxLength={1000} value={value} onChange={(e) => onChange(e.target.value)} {...common} />;
    case 'date': return <DateInput value={value} onChange={(e) => onChange(e.target.value)} />;
    case 'month': return <input type="month" value={value} onChange={(e) => onChange(e.target.value)} {...common} />;
    case 'money': return <input inputMode="decimal" value={value} placeholder="₹" onChange={(e) => onChange(e.target.value)} {...common} />;
    case 'percent': return <input inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} {...common} />;
    case 'bool': return <input type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} />;
    case 'select': return <select value={value} onChange={(e) => onChange(e.target.value)} {...common}><option value="">Choose…</option>{field.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
    case 'state': return <select value={value} onChange={(e) => onChange(e.target.value)}><option value="">—</option>{states.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}</select>;
    case 'fy': return <select value={value} onChange={(e) => onChange(e.target.value)} {...common}><option value="">Choose…</option>{fyOptions().map((fy) => <option key={fy} value={fy}>FY {fy}</option>)}</select>;
    case 'quarter': return <select value={value} onChange={(e) => onChange(e.target.value)} {...common}><option value="">Choose…</option>{['Q1', 'Q2', 'Q3', 'Q4'].map((q) => <option key={q} value={q}>{q}</option>)}</select>;
    case 'gstin': case 'pan': case 'tan': return <input value={value} maxLength={field.type === 'gstin' ? 15 : 10} onChange={(e) => onChange(e.target.value.toUpperCase())} {...common} />;
    default: return <input value={value} maxLength={200} onChange={(e) => onChange(e.target.value)} {...common} />;
  }
}

const displayValue = (field, value, states) => {
  if (value === null || value === undefined || value === '') return '—';
  if (field.type === 'money') return rupees(value);
  if (field.type === 'bool') return value ? 'Yes' : 'No';
  if (field.type === 'date') return dmy(value);
  if (field.type === 'select') return field.options.find((o) => o.value === value)?.label || value;
  if (field.type === 'state') return states.find((s) => s.code === value)?.name || value;
  if (field.type === 'percent') return `${value}%`;
  return String(value);
};

export function TaxEntriesPanel({ type }) {
  const [filters, setFilters] = useState({ status: '', fy: fyOf(istToday()), month: '', search: '' });
  const [draft, setDraft] = useState(filters);
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const [states, setStates] = useState([]);
  const [form, setForm] = useState(null); // { id?, values, wasApproved }
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  const [open, setOpen] = useState(null); // entry shown in the detail dialog
  const [dialog, setDialog] = useState(null);

  useEffect(() => { adminGet('/tax-reports/settings').then((b) => setStates((b.data.states || []).filter((s) => s.code))).catch(() => {}); }, []);
  useEffect(() => {
    let alive = true;
    setLoading(true); setError('');
    adminGet(`/tax-reports/entries/${type}${qs({ ...filters, page })}`)
      .then((b) => { if (alive) { setData(b.data); setOpen((o) => (o ? b.data.items.find((x) => x._id === o._id) || o : o)); } })
      .catch((err) => { if (alive) setError(err.message || 'Could not load the records.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [type, JSON.stringify(filters), page, reload]);

  const fields = data?.spec?.fields || [];
  const access = data?.access || {};
  const amountField = useMemo(() => fields.find((f) => f.type === 'money' && f.required), [fields]);
  const refresh = () => setReload((n) => n + 1);

  const startNew = () => { setMessage(null); setOpen(null); setForm({ values: Object.fromEntries(fields.map((f) => [f.key, f.type === 'bool' ? false : ''])), wasApproved: false }); };
  const startEdit = (e) => { setMessage(null); setOpen(null); setForm({ id: e._id, values: { ...Object.fromEntries(fields.map((f) => [f.key, toInput(f, e.data[f.key])])), reason: '' }, wasApproved: e.status === 'approved' }); };
  const save = async (event) => {
    event.preventDefault();
    if (saving) return;
    const missing = fields.find((f) => f.required && f.type !== 'bool' && String(form.values[f.key] ?? '').trim() === '');
    if (missing) { setMessage({ ok: false, text: `${missing.label} is required.` }); return; }
    if (form.wasApproved && String(form.values.reason || '').trim().length < 5) { setMessage({ ok: false, text: 'Give a reason for correcting an approved record (at least 5 characters).' }); return; }
    setSaving(true); setMessage(null);
    try {
      const res = form.id ? await adminPatch(`/tax-reports/entries/${type}/${form.id}`, form.values) : await adminPost(`/tax-reports/entries/${type}`, form.values);
      setMessage({ ok: true, text: res.message || 'Saved.' }); setForm(null); setOpen(res.data); refresh();
    } catch (err) { setMessage({ ok: false, text: err.message || 'Could not save.' }); } finally { setSaving(false); }
  };
  const act = (entry, action) => {
    const conf = {
      approve: { title: 'Approve this record', text: 'It will count in the tax reports.', reasonLabel: 'Note (optional)', confirmLabel: 'Approve' },
      reject: { title: 'Reject this record', reasonLabel: 'Why is it rejected?', reasonRequired: true, confirmLabel: 'Reject', tone: 'danger' },
      cancel: { title: 'Cancel this record', text: 'It stays in the history but no longer counts anywhere.', reasonLabel: 'Why is it cancelled?', reasonRequired: true, confirmLabel: 'Cancel record', tone: 'danger' },
    }[action];
    setDialog({ ...conf, onConfirm: async (reason) => {
      const res = await adminPost(`/tax-reports/entries/${type}/${entry._id}/${action}`, action === 'cancel' ? { reason } : { note: reason });
      setMessage({ ok: true, text: res.message || 'Done.' }); setOpen(res.data); refresh();
    } });
  };
  const upload = async (entry, file) => {
    if (!file) return;
    const body = new FormData();
    body.append('file', file);
    setMessage(null);
    try { const res = await adminPost(`/tax-reports/entries/${type}/${entry._id}/attachments`, body); setOpen(res.data); setMessage({ ok: true, text: 'Document attached.' }); refresh(); }
    catch (err) { setMessage({ ok: false, text: err.message || 'Could not attach the document.' }); }
  };
  const removeDoc = (entry, att) => setDialog({ title: `Remove “${att.name}”`, text: entry.status === 'approved' ? 'The record goes back for approval because its evidence changed.' : '', reasonLabel: 'Why is it removed?', reasonRequired: true, confirmLabel: 'Remove', tone: 'danger',
    onConfirm: async (reason) => { const res = await adminDelete(`/tax-reports/entries/${type}/${entry._id}/attachments/${att._id}`, { reason }); setOpen(res.data); refresh(); } });

  if (error && !data) return <div className="sa-report-card sa-report-error-card" role="alert"><strong>Records could not be loaded.</strong><p>{error}</p></div>;
  if (!data) return <p className="sa-report-hint">Loading…</p>;

  return <div className="sa-report-card sa-tax-entries">
    <h3>{data.spec.label}</h3>
    <p className="sa-report-hint">Used in report{data.spec.reports.length > 1 ? 's' : ''} {data.spec.reports.join(', ')}. Records entered by the Super Admin count at once; records entered by other staff count after a different admin approves them. Corrections keep every earlier version; nothing is deleted.</p>
    <form className="sa-report-custom sa-module-filters" onSubmit={(e) => { e.preventDefault(); setPage(1); setFilters({ ...draft, search: draft.search.trim() }); }}>
      <label>Status<select value={draft.status} onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value }))}><option value="">All except cancelled</option><option value="pending">Waiting for approval</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="cancelled">Cancelled</option></select></label>
      <label>Financial year<select value={draft.fy} onChange={(e) => setDraft((d) => ({ ...d, fy: e.target.value, month: '' }))}>{fyOptions().map((fy) => <option key={fy} value={fy}>FY {fy}</option>)}</select></label>
      <label>Month<select value={draft.month} onChange={(e) => setDraft((d) => ({ ...d, month: e.target.value }))}><option value="">Whole year</option>{fyMonths(draft.fy).map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}</select></label>
      <label className="sa-module-search">Search<input type="search" value={draft.search} maxLength={80} onChange={(e) => setDraft((d) => ({ ...d, search: e.target.value }))} /></label>
      <div className="sa-report-actions">
        <button type="submit" className="sa-report-primary">Apply</button>
        {access.enter && !form && <button type="button" className="sa-report-secondary" onClick={startNew}>Add record</button>}
      </div>
    </form>
    {message && <p className={message.ok ? 'sa-report-success' : 'sa-report-error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}

    {form && <form className="sa-module-filters sa-tax-settings-form" onSubmit={save} noValidate>
      <h4 className="sa-tax-wide sa-tax-subhead">{form.id ? 'Correct record' : 'New record'}</h4>
      {fields.map((f) => <label key={f.key} className={f.type === 'textarea' ? 'sa-tax-wide' : f.type === 'bool' ? 'sa-tax-check' : ''}>
        {f.type === 'bool' ? <><FieldInput field={f} value={form.values[f.key]} states={states} onChange={(val) => setForm((x) => ({ ...x, values: { ...x.values, [f.key]: val } }))} /> {f.label}</>
          : <>{f.label}{f.required ? ' *' : ''}<FieldInput field={f} value={form.values[f.key]} states={states} onChange={(val) => setForm((x) => ({ ...x, values: { ...x.values, [f.key]: val } }))} />{f.hint && <small className="sa-tax-sub">{f.hint}</small>}</>}
      </label>)}
      {form.id && <label className="sa-tax-wide">Reason for the correction{form.wasApproved ? ' *' : ''}<input value={form.values.reason || ''} maxLength={500} onChange={(e) => setForm((x) => ({ ...x, values: { ...x.values, reason: e.target.value } }))} /></label>}
      <div className="sa-report-actions">
        <button type="submit" className="sa-report-primary" disabled={saving} aria-busy={saving}>{saving ? 'Saving…' : 'Save'}</button>
        <button type="button" className="sa-report-secondary" disabled={saving} onClick={() => setForm(null)}>Cancel</button>
      </div>
    </form>}

    <div className="sa-report-table-wrap" aria-busy={loading}>
      <table className="sa-report-table">
        <thead><tr><th scope="col">Date</th><th scope="col">Record</th>{amountField && <th scope="col" className="is-number">{amountField.label}</th>}<th scope="col">Status</th><th scope="col">Entered by</th><th scope="col">Docs</th><th scope="col">Checks</th><th scope="col">Actions</th></tr></thead>
        <tbody>
          {data.items.length ? data.items.map((e) => <tr key={e._id}>
            <td data-label="Date">{dmy(new Date(new Date(e.date).getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10))}</td>
            <td data-label="Record"><button type="button" className="sa-tax-link" onClick={() => { setForm(null); setOpen(e); }}>{e.summary}</button>{e.version > 1 ? <span className="sa-tax-sub"> · v{e.version}</span> : null}</td>
            {amountField && <td data-label={amountField.label} className="is-number">{rupees(e.data[amountField.key])}</td>}
            <td data-label="Status"><Chip status={e.status} /></td>
            <td data-label="Entered by">{e.approval?.makerName || '—'}</td>
            <td data-label="Docs">{(e.attachments || []).length}</td>
            <td data-label="Checks">{e.warnings?.length ? <span className="sa-tax-warn">{e.warnings.join('; ')}</span> : '—'}</td>
            <td data-label="Actions" className="sa-tax-row-actions">
              {e.status === 'pending' && access.approve && <><button type="button" className="sa-report-secondary" onClick={() => act(e, 'approve')}>Approve</button><button type="button" className="sa-report-secondary" onClick={() => act(e, 'reject')}>Reject</button></>}
              {e.status !== 'cancelled' && access.enter && <button type="button" className="sa-report-secondary" onClick={() => startEdit(e)}>Correct</button>}
            </td>
          </tr>) : <tr><td colSpan={8} className="sa-report-empty">{loading ? 'Loading…' : 'No records for these filters.'}</td></tr>}
        </tbody>
      </table>
    </div>
    {data.pages > 1 && <div className="sa-report-pagination">
      <button type="button" className="sa-report-secondary" disabled={loading || page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
      <span>Page {data.page} of {data.pages}</span>
      <button type="button" className="sa-report-secondary" disabled={loading || page >= data.pages} onClick={() => setPage((p) => p + 1)}>Next</button>
    </div>}

    {open && <ModalPortal className="admin-modal-overlay" role="dialog" aria-modal="true" aria-label={open.summary}>
      <div className="admin-modal" style={{ maxWidth: 760 }}>
        <div className="admin-modal-header"><h3 className="admin-modal-title">{open.summary}</h3><button type="button" className="admin-modal-close" onClick={() => setOpen(null)} aria-label="Close">✕</button></div>
        <div className="sa-tax-dialog">
          <p><Chip status={open.status} /> <span className="sa-tax-sub">Version {open.version} · entered by {open.approval?.makerName || '—'}{open.approval?.checkerName ? ` · ${open.status === 'rejected' ? 'rejected' : 'approved'} by ${open.approval.checkerName}` : ''}</span></p>
          {open.approval?.status === 'rejected' && open.approval.note && <p className="sa-report-error">Rejected: {open.approval.note}</p>}
          {open.warnings?.length > 0 && <p className="sa-tax-warn">Check: {open.warnings.join('; ')}</p>}
          <dl className="sa-tax-facts">{fields.map((f) => <div key={f.key}><dt>{f.label}</dt><dd>{displayValue(f, open.data[f.key], states)}</dd></div>)}
            {open.type === 'purchase_bill' && <div><dt>Total</dt><dd>{rupees(open.data.totalValue)}</dd></div>}
            {open.type === 'payee_invoice' && <div><dt>Net payable</dt><dd>{rupees(open.data.netPayable)}</dd></div>}</dl>
          <h4 className="sa-tax-subhead">Documents</h4>
          {(open.attachments || []).length ? <ul className="sa-tax-docs">{open.attachments.map((a) => <li key={a._id}>
            {!String(a.ref).startsWith('media:') ? <a href={a.ref} target="_blank" rel="noreferrer">{a.name}</a> : <span>{a.name}</span>}
            <span className="sa-tax-sub"> · {a.byName} · {formatDateTime(a.at)}</span>
            {access.enter && open.status !== 'cancelled' && <button type="button" className="sa-tax-link" onClick={() => removeDoc(open, a)}>Remove</button>}
          </li>)}</ul> : <p className="sa-tax-sub">No documents attached.</p>}
          {access.enter && open.status !== 'cancelled' && <label className="sa-tax-upload">Attach a document (PDF, JPG, PNG or WEBP, up to 5 MB)<input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => { upload(open, e.target.files?.[0]); e.target.value = ''; }} /></label>}
          <h4 className="sa-tax-subhead">History</h4>
          <ul className="sa-tax-history-list">{[...(open.history || [])].reverse().map((h, i) => <li key={i}><strong>{h.action.replace(/_/g, ' ')}</strong> · {h.byName || '—'} · {formatDateTime(h.at)}{h.reason ? ` · ${h.reason}` : ''}
            {h.before && h.after && <div className="sa-tax-sub">Changed: {fields.filter((f) => JSON.stringify(h.before[f.key]) !== JSON.stringify(h.after[f.key])).map((f) => `${f.label} ${displayValue(f, h.before[f.key], states)} → ${displayValue(f, h.after[f.key], states)}`).join('; ') || 'calculated values only'}</div>}</li>)}</ul>
          <div className="sa-report-actions">
            {open.status === 'pending' && access.approve && <><button type="button" className="sa-report-primary" onClick={() => act(open, 'approve')}>Approve</button><button type="button" className="sa-report-secondary" onClick={() => act(open, 'reject')}>Reject</button></>}
            {open.status !== 'cancelled' && access.enter && <><button type="button" className="sa-report-secondary" onClick={() => startEdit(open)}>Correct</button><button type="button" className="sa-report-secondary" onClick={() => act(open, 'cancel')}>Cancel record</button></>}
          </div>
        </div>
      </div>
    </ModalPortal>}
    {dialog && <ActionDialog {...dialog} onClose={() => setDialog(null)} />}
  </div>;
}

/* =============================================================================================== Bulkimart invoices */

export function BulkimartInvoicesPanel() {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [fy, setFy] = useState(fyOf(istToday()));
  const [month, setMonth] = useState('');
  const [message, setMessage] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    adminGet('/tax-reports/invoices/status').then((b) => { if (alive) setStatus(b.data); }).catch((err) => { if (alive) setError(err.message || 'Could not load.'); });
    return () => { alive = false; };
  }, [reload]);

  if (error) return <div className="sa-report-card sa-report-error-card" role="alert"><strong>Could not load Bulkimart invoices.</strong><p>{error}</p></div>;
  if (!status) return <p className="sa-report-hint">Loading…</p>;
  const thisMonth = istToday().slice(0, 7);
  const months = fyMonths(fy).filter((m) => m.value < thisMonth);
  const issue = () => setDialog({
    title: `Issue invoices for ${months.find((m) => m.value === month)?.label}`,
    text: `Bulkimart's invoices and credit notes for that month will be numbered and issued (${status.mode === 'monthly' ? 'one per party per month' : 'one per transaction'}). Issued documents cannot be changed; a correction is a credit note. Income already invoiced is skipped.`,
    confirmLabel: 'Issue invoices',
    onConfirm: async () => { const res = await adminPost('/tax-reports/invoices/issue', { month }); setMessage({ ok: true, text: res.message }); setReload((n) => n + 1); },
  });

  return <div className="sa-report-card sa-tax-invoices">
    <h3>Bulkimart's own invoices</h3>
    <p className="sa-report-hint">Invoices for Bulkimart's fees (commission, parcel, ads, subscriptions…) under the approved GST rules that ask for an invoice. Report 11 shows what is issued and what is still to be invoiced; reports 13, 14 and 17 use them. FY {status.fy} so far: {status.invoices} invoice{status.invoices === 1 ? '' : 's'}, {status.creditNotes} credit note{status.creditNotes === 1 ? '' : 's'}.</p>
    {status.blockers.length > 0 && <p className="sa-tax-banner" role="note">{status.blockers.join(' ')}</p>}
    {status.access?.invoices ? <div className="sa-module-filters sa-report-custom">
      <label>Financial year<select value={fy} onChange={(e) => { setFy(e.target.value); setMonth(''); }}>{fyOptions().map((x) => <option key={x} value={x}>FY {x}</option>)}</select></label>
      <label>Month (completed)<select value={month} onChange={(e) => setMonth(e.target.value)}><option value="">Choose…</option>{months.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}</select></label>
      <div className="sa-report-actions"><button type="button" className="sa-report-primary" disabled={!month || status.blockers.length > 0} onClick={issue}>Issue invoices</button></div>
    </div> : <p className="sa-report-hint">You need Finance manage permission to issue invoices.</p>}
    {message && <p className={message.ok ? 'sa-report-success' : 'sa-report-error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
    {dialog && <ActionDialog {...dialog} onClose={() => setDialog(null)} />}
  </div>;
}
