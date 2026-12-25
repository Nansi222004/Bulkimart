import React, { useEffect, useMemo, useRef, useState } from 'react';
import { adminGet, adminPut, qs } from '../../../utils/adminApi';
import DateInput from '../../../components/DateInput';
import useUrlState from '../../../utils/useUrlState';
import { formatDateTime } from '../../../utils/dateFormat';
import { downloadAdminFile, exportErrorText } from './ModuleReports';
import { TaxRulesPanel, TaxEntriesPanel, BulkimartInvoicesPanel } from './TaxCompliancePanels';

// Tax reports (/api/admin/tax-reports): all 30 reports, Bulkimart's tax settings, tax rules, the accounts team's entry
// screens and Bulkimart's own invoices. The server builds the rows, totals, notes and the Excel / CSV / PDF files. Dates are India-time days (YYYY-MM-DD in state,
// shown DD-MM-YYYY). Amounts in rows are rupees; totals are paise.

const istToday = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
/** "2026-27" for the financial year a YYYY-MM-DD day falls in. */
export const fyOf = (day) => { const y = Number(day.slice(0, 4)), m = Number(day.slice(5, 7)); const s = m >= 4 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
const fyOptions = () => { const cur = Number(fyOf(istToday()).slice(0, 4)); return [0, 1, 2, 3].map((i) => { const s = cur - i; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; }); };
const MONTHS = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];
/** The 12 months of a financial year as YYYY-MM, April first. */
export const fyMonths = (fy) => { const s = Number(fy.slice(0, 4)); return MONTHS.map((label, i) => { const y = i < 9 ? s : s + 1; const m = ((i + 3) % 12) + 1; return { value: `${y}-${String(m).padStart(2, '0')}`, label: `${label} ${y}` }; }); };

const EMPTY = { period: 'fy', fy: '', month: '', from: '', to: '', stream: '', gst: '', kind: '', missing: '', section: '', search: '' };
const rupees = (v) => (typeof v === 'number' ? `₹${v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—');
const paise = (p) => (typeof p === 'number' ? rupees(p / 100) : '—');
const cell = (value, type) => {
  if (type === 'rupees') return rupees(value);
  if (type === 'number') return typeof value === 'number' ? value.toLocaleString('en-IN') : '—';
  return value === '' || value === null || value === undefined ? '—' : String(value);
};
const TOTAL_LABELS = { taxablePaise: 'Taxable value', gstPaise: 'GST', totalPaise: 'Total', ownIncomePaise: 'Bulkimart\'s share', grossPaise: 'Gross sales', netPaise: 'Net sales',
  commissionPaise: 'Commission', earnedPaise: 'Earned', paidPaise: 'Paid / deposited', payablePaise: 'Payable', salesPaise: 'Seller sales', payoutsPaise: 'Payouts',
  itcPaise: 'Eligible ITC', tcsPaise: 'TCS', tdsPaise: 'TDS', basePaise: 'Amount paid / credited', revenuePaise: 'Revenue', costPaise: 'Costs & expenses', profitPaise: 'Profit / loss' };
const COUNT_LABELS = { overdue: 'Overdue', dueSoon: 'Due within 7 days', records: 'Records', missingDocs: 'Without a document', missingGstin: 'No GSTIN', missingPan: 'No PAN' };

/** The query the server gets for the chosen filters (only the filters this report uses). */
export const taxQuery = (f, report) => {
  const uses = (k) => report?.filters?.includes(k);
  const q = {};
  if (uses('period')) {
    if (f.period === 'custom') { q.from = f.from; q.to = f.to; } else { q.fy = f.fy; if (f.month) q.month = f.month; }
  }
  if (uses('fy')) q.fy = f.fy; // whole financial year only (report 30)
  if (uses('stream') && f.stream) q.stream = f.stream;
  if (uses('gst') && f.gst) q.gst = f.gst;
  if (uses('kind') && f.kind) q.kind = f.kind;
  if (uses('missing') && f.missing) q.missing = f.missing;
  if (uses('section') && f.section) q.section = f.section;
  if (uses('search') && f.search) q.search = f.search;
  return q;
};

export default function TaxReports() {
  const [catalogue, setCatalogue] = useState(null);
  const [catalogueError, setCatalogueError] = useState('');
  const [reportKey, setReportKey] = useUrlState('tax', '');
  const [draft, setDraft] = useState(() => ({ ...EMPTY, fy: fyOf(istToday()) }));
  const [filters, setFilters] = useState(() => ({ ...EMPTY, fy: fyOf(istToday()) }));
  const [filterError, setFilterError] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(50);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState(null);
  const [reload, setReload] = useState(0);
  const generation = useRef(0);

  useEffect(() => {
    let alive = true;
    adminGet('/tax-reports')
      .then((body) => { if (alive) setCatalogue(body.data || { reports: [], access: {} }); })
      .catch((err) => { if (alive) setCatalogueError(err.status === 403 ? 'You need Finance view permission to see tax reports.' : err.message || 'Could not load the tax reports.'); });
    return () => { alive = false; };
  }, []);

  const setup = reportKey === 'settings' || reportKey === 'rules' || reportKey === 'invoices' || reportKey.startsWith('entries:') ? reportKey : '';
  const isSettings = Boolean(setup);
  const entries = setup.startsWith('entries:');
  // "Reports" goes back to the report that was open before a setup page.
  const lastReport = useRef('');
  if (!isSettings) lastReport.current = reportKey;
  const report = useMemo(() => (isSettings ? null : catalogue?.reports.find((r) => r.key === reportKey) || catalogue?.reports[0] || null), [catalogue, reportKey, isSettings]);

  // A new report keeps the period but drops filters it does not use.
  useEffect(() => { setPage(1); setMessage(null); setFilterError(''); }, [report?.key]);

  const query = useMemo(() => (report ? { ...taxQuery(filters, report), page, limit } : null), [filters, report, page, limit]);
  useEffect(() => {
    if (!report || !query) return undefined;
    const request = ++generation.current;
    const controller = new AbortController();
    setLoading(true); setError('');
    adminGet(`/tax-reports/${report.key}${qs(query)}`, { signal: controller.signal })
      .then((body) => { if (request === generation.current) setData({ ...body.data, key: report.key }); })
      .catch((err) => { if (request === generation.current && err.name !== 'AbortError') { setError(err.message || 'Could not load the report.'); setData(null); } })
      .finally(() => { if (request === generation.current) setLoading(false); });
    return () => controller.abort();
  }, [report?.key, JSON.stringify(query), reload]);

  const apply = (event) => {
    event.preventDefault();
    if (draft.period === 'custom') {
      if (!draft.from || !draft.to) { setFilterError('Choose both a From and a To date.'); return; }
      if (draft.from > draft.to) { setFilterError('"From" date cannot be after "To" date.'); return; }
    }
    setFilterError(''); setMessage(null); setPage(1); setFilters({ ...draft, search: draft.search.trim() });
  };
  const clear = () => { const base = { ...EMPTY, fy: fyOf(istToday()) }; setDraft(base); setFilters(base); setFilterError(''); setPage(1); setMessage(null); };

  const download = async (kind) => {
    if (busy) return;
    setBusy(kind); setMessage(null);
    try {
      const path = kind === 'annual' ? `/tax-reports/annual/export${qs({ fy: filters.fy })}`
        : kind === 'audit' ? `/tax-reports/audit/export${qs(taxQuery(filters, report))}`
          : `/tax-reports/${report.key}/export${qs({ ...taxQuery(filters, report), format: kind })}`;
      const filename = await downloadAdminFile(path);
      setMessage({ ok: true, text: `Downloaded ${filename}` });
    } catch (err) {
      setMessage({ ok: false, text: exportErrorText(err) });
    } finally { setBusy(''); }
  };

  if (catalogueError) return <div className="sa-report-card sa-report-error-card" role="alert"><strong>Tax reports could not be loaded.</strong><p>{catalogueError}</p></div>;
  if (!catalogue) return <p className="sa-report-hint">Loading tax reports…</p>;

  const access = catalogue.access || {};
  const current = data && report && data.key === report.key ? data : null;
  const uses = (k) => report?.filters?.includes(k);
  const entryTypes = catalogue.entryTypes || [];

  return <div className="sa-module-reports sa-tax-reports">
    <p className="sa-tax-banner" role="note">Figures come from Bulkimart's financial ledger, the approved tax rules and the accounts team's approved records, for your CA to review. Bulkimart sells no goods of its own: its own income is its service fees. Sellers' sales are shown separately and are not Bulkimart's turnover.</p>
    {catalogue.draft && <p className="sa-tax-banner sa-tax-draft" role="note"><strong>Draft – Pending CA Review.</strong> Reports and downloads are marked as drafts until a Super Admin records the CA's approval under Tax settings. Do not file returns from them before that.</p>}
    <div className="sa-tax-tabs sa-tax-views" role="group" aria-label="Tax section">
      {[['reports', 'Reports', !isSettings, lastReport.current],
        ...(entryTypes.length ? [['entries', 'Accounts entries', entries, entries ? setup : `entries:${entryTypes[0].key}`]] : []),
        ['settings', 'Tax settings', setup === 'settings', 'settings'],
        ['rules', 'Tax rules', setup === 'rules', 'rules'],
        ['invoices', 'Bulkimart invoices', setup === 'invoices', 'invoices'],
      ].map(([key, label, active, target]) => <button key={key} type="button" aria-pressed={active} className={active ? 'is-active' : ''} onClick={() => setReportKey(target)}>{label}</button>)}
    </div>
    {(!isSettings || entries) && <div className="sa-module-pickers">
      {entries
        ? <label>Accounts entry
          <select value={setup} onChange={(e) => setReportKey(e.target.value)}>{entryTypes.map((t) => <option key={t.key} value={`entries:${t.key}`}>{t.label}</option>)}</select>
        </label>
        : <label>Report
          <select value={report?.key || ''} onChange={(e) => setReportKey(e.target.value)}>
            {[...catalogue.reports].sort((a, b) => a.number - b.number).map((r) => <option key={r.key} value={r.key}>{r.number}. {r.label}</option>)}
          </select>
        </label>}
    </div>}

    {setup === 'settings' ? <TaxSettingsPanel />
      : setup === 'rules' ? <TaxRulesPanel />
        : setup === 'invoices' ? <BulkimartInvoicesPanel />
          : entries ? <TaxEntriesPanel key={setup} type={setup.slice(8)} />
            : <>
      {report?.description && <p className="sa-report-hint">{report.description}</p>}
      <form className="sa-report-custom sa-module-filters" onSubmit={apply} noValidate>
        {uses('period') && <>
          <label>Period
            <select value={draft.period} onChange={(e) => setDraft((d) => ({ ...d, period: e.target.value }))}>
              <option value="fy">Financial year / month</option>
              <option value="custom">Custom dates</option>
            </select>
          </label>
          {draft.period === 'fy' ? <>
            <label>Financial year
              <select value={draft.fy} onChange={(e) => setDraft((d) => ({ ...d, fy: e.target.value, month: '' }))}>
                {fyOptions().map((fy) => <option key={fy} value={fy}>FY {fy}</option>)}
              </select>
            </label>
            <label>Month
              <select value={draft.month} onChange={(e) => setDraft((d) => ({ ...d, month: e.target.value }))}>
                <option value="">Whole year</option>
                {fyMonths(draft.fy).map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </label>
          </> : <>
            <label>From<DateInput value={draft.from} max={istToday()} onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))} /></label>
            <label>To<DateInput value={draft.to} max={istToday()} onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))} /></label>
          </>}
        </>}
        {uses('fy') && <label>Financial year
          <select value={draft.fy} onChange={(e) => setDraft((d) => ({ ...d, fy: e.target.value, month: '' }))}>
            {fyOptions().map((fy) => <option key={fy} value={fy}>FY {fy}</option>)}
          </select>
        </label>}
        {uses('stream') && report.streams.length > 1 && <label>Income type
          <select value={draft.stream} onChange={(e) => setDraft((d) => ({ ...d, stream: e.target.value }))}>
            <option value="">All</option>
            {report.streams.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </label>}
        {uses('gst') && <label>GST
          <select value={draft.gst} onChange={(e) => setDraft((d) => ({ ...d, gst: e.target.value }))}>
            <option value="">All</option><option value="recorded">GST booked</option><option value="not_recorded">GST not booked</option>
          </select>
        </label>}
        {uses('kind') && <label>Entries
          <select value={draft.kind} onChange={(e) => setDraft((d) => ({ ...d, kind: e.target.value }))}>
            <option value="">All</option><option value="earned">Earned</option><option value="reversed">Refunds / reversals</option>
          </select>
        </label>}
        {uses('missing') && <label>Show
          <select value={draft.missing} onChange={(e) => setDraft((d) => ({ ...d, missing: e.target.value }))}>
            <option value="">All sellers</option><option value="any">Any detail missing or wrong</option><option value="gstin">GSTIN missing or wrong</option><option value="pan">PAN missing or wrong</option>
          </select>
        </label>}
        {uses('section') && report.sections?.length > 0 && <label>Table
          <select value={draft.section} onChange={(e) => setDraft((d) => ({ ...d, section: e.target.value }))}>
            <option value="">All tables</option>
            {report.sections.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </label>}
        {uses('search') && <label className="sa-module-search">Search
          <input type="search" value={draft.search} maxLength={80} placeholder="Name, GSTIN, PAN, reference…" onChange={(e) => setDraft((d) => ({ ...d, search: e.target.value }))} />
        </label>}
        <div className="sa-report-actions">
          <button type="submit" className="sa-report-primary">Apply</button>
          <button type="button" className="sa-report-secondary" onClick={clear}>Clear</button>
          <button type="button" className="sa-report-secondary" disabled={loading} onClick={() => setReload((n) => n + 1)}>{loading ? 'Loading…' : 'Refresh'}</button>
        </div>
        {filterError && <p className="sa-report-error" role="alert">{filterError}</p>}
      </form>
      {access.export && <div className="sa-report-actions sa-tax-downloads">
        <button type="button" className="sa-report-primary" disabled={!!busy || loading || !current} aria-busy={busy === 'xlsx'} onClick={() => download('xlsx')}>{busy === 'xlsx' ? 'Preparing Excel…' : 'Download Excel'}</button>
        <button type="button" className="sa-report-secondary" disabled={!!busy || loading || !current} aria-busy={busy === 'csv'} onClick={() => download('csv')}>{busy === 'csv' ? 'Preparing CSV…' : 'Download CSV'}</button>
        <button type="button" className="sa-report-secondary" disabled={!!busy || loading || !current} aria-busy={busy === 'pdf'} onClick={() => download('pdf')}>{busy === 'pdf' ? 'Preparing PDF…' : 'Download PDF'}</button>
        {report?.key === 'audit_index' && <button type="button" className="sa-report-secondary" disabled={!!busy} aria-busy={busy === 'audit'} onClick={() => download('audit')}>{busy === 'audit' ? 'Preparing workbook…' : 'Download audit workbook'}</button>}
        <button type="button" className="sa-report-secondary" disabled={!!busy} aria-busy={busy === 'annual'} onClick={() => download('annual')}>{busy === 'annual' ? 'Preparing workbook…' : `Annual CA workbook (FY ${filters.fy})`}</button>
      </div>}
      {message && <p className={message.ok ? 'sa-report-success' : 'sa-report-error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}

      {error ? <div className="sa-report-card sa-report-error-card" role="alert">
          <strong>The report could not be loaded.</strong><p>{error}</p>
          <button type="button" className="sa-report-secondary" onClick={() => setReload((n) => n + 1)}>Try again</button>
        </div>
        : <div className="sa-report-card" aria-busy={loading}>
          <p className="sa-report-period">{current ? `${current.total.toLocaleString('en-IN')} row${current.total === 1 ? '' : 's'}` : 'Loading…'}</p>
          {current?.totals && <dl className="sa-tax-totals">
            {Object.entries(current.totals).filter(([k]) => TOTAL_LABELS[k]).map(([k, v]) => <div key={k}><dt>{TOTAL_LABELS[k]}</dt><dd>{paise(v)}</dd></div>)}
            {Object.entries(current.totals).filter(([k]) => COUNT_LABELS[k]).map(([k, v]) => <div key={k}><dt>{COUNT_LABELS[k]}</dt><dd>{Number(v).toLocaleString('en-IN')}</dd></div>)}
          </dl>}
          {current?.notes?.length > 0 && <ul className="sa-tax-notes">{current.notes.filter((n) => !n.startsWith('DRAFT')).map((n) => <li key={n}>{n}</li>)}</ul>}
          <div className="sa-report-table-wrap">
            <table className="sa-report-table">
              <thead><tr>{(current?.columns || []).map((c) => <th key={c.label} scope="col" className={c.type === 'rupees' || c.type === 'number' ? 'is-number' : ''}>{c.label}</th>)}</tr></thead>
              <tbody>
                {current?.rows.length ? current.rows.map((row, i) => <tr key={i}>{row.map((v, j) => {
                  const type = current.columns[j]?.type;
                  return <td key={j} data-label={current.columns[j]?.label} className={type === 'rupees' || type === 'number' ? 'is-number' : ''}>{cell(v, type)}</td>;
                })}</tr>)
                  : <tr><td colSpan={(current?.columns || []).length || 1} className="sa-report-empty">{loading ? 'Loading…' : 'Nothing booked for these filters.'}</td></tr>}
              </tbody>
            </table>
          </div>
          {current && current.pages > 1 && <div className="sa-report-pagination">
            <button type="button" className="sa-report-secondary" disabled={loading || page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
            <span>Page {current.page} of {current.pages}</span>
            <button type="button" className="sa-report-secondary" disabled={loading || page >= current.pages} onClick={() => setPage((p) => p + 1)}>Next</button>
            <label>Rows<select value={limit} onChange={(e) => { setLimit(Number(e.target.value)); setPage(1); }}>{[50, 100, 200].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
          </div>}
        </div>}
    </>}

  </div>;
}

/** "2024-04-01" → "01-04-2024" for the date box, and back. */
const toDmy = (iso) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '');

/**
 * Bulkimart's own registration and invoice series. Everyone with Finance view can read it; only a Super Admin can
 * change it. Nothing here is pre-filled: every value is typed in from the company's own documents.
 */
export function TaxSettingsPanel() {
  const [settings, setSettings] = useState(null);
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  const load = (body) => {
    const s = body.data;
    setSettings(s);
    setForm({ legalName: s.legalName || '', gstin: s.gstin || '', pan: s.pan || '', tan: s.tan || '', panDate: s.panDate || '', stateCode: s.stateCode || '', address: s.address || '',
      invoicePrefix: s.invoicePrefix || '', creditNotePrefix: s.creditNotePrefix || '', invoiceMode: s.invoiceMode || '',
      b2clThreshold: typeof s.b2clThresholdPaise === 'number' ? String(s.b2clThresholdPaise / 100) : '', caApprovedForFiling: Boolean(s.caApprovedForFiling), caApprovalNote: s.caApprovalNote || '', reason: '' });
  };
  useEffect(() => {
    let alive = true;
    adminGet('/tax-reports/settings').then((body) => { if (alive) load(body); }).catch((err) => { if (alive) setError(err.message || 'Could not load the tax settings.'); });
    return () => { alive = false; };
  }, []);

  if (error) return <div className="sa-report-card sa-report-error-card" role="alert"><strong>Tax settings could not be loaded.</strong><p>{error}</p></div>;
  if (!settings || !form) return <p className="sa-report-hint">Loading tax settings…</p>;

  const UPPER = ['gstin', 'pan', 'tan', 'invoicePrefix', 'creditNotePrefix'];
  const set = (k) => (e) => {
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    setForm((f) => ({ ...f, [k]: UPPER.includes(k) ? String(v).toUpperCase() : v }));
  };
  const save = async (event) => {
    event.preventDefault();
    if (saving) return;
    if (form.reason.trim().length < 5) { setMessage({ ok: false, text: 'Give a reason for the change (at least 5 characters).' }); return; }
    if (form.caApprovedForFiling && form.caApprovalNote.trim().length < 5) { setMessage({ ok: false, text: 'Say how the CA approved filing (for example the CA\'s name and the date).' }); return; }
    setSaving(true); setMessage(null);
    try {
      const body = await adminPut('/tax-reports/settings', { ...form, baseVersion: settings.version || 0 });
      load(body);
      setMessage({ ok: true, text: 'Tax settings saved.' });
    } catch (err) {
      setMessage({ ok: false, text: err.message || 'Could not save the tax settings.' });
    } finally { setSaving(false); }
  };
  const ro = !settings.canEdit;
  const sample = form.invoicePrefix ? `${form.invoicePrefix.replace('{FY}', fyOf(istToday()).slice(2))}00001` : '';

  return <div className="sa-report-card sa-tax-settings">
    <h3>Bulkimart tax registration</h3>
    <p className="sa-report-hint">Enter these from Bulkimart's own registration documents. They are printed on reports, the CA workbooks and Bulkimart's invoices, and decide CGST + SGST (same state) or IGST (other state). {ro ? 'Only a Super Admin can change these.' : 'Every change is versioned and written to the audit log.'}</p>
    <form className="sa-module-filters sa-tax-settings-form" onSubmit={save} noValidate>
      <label>Legal name<input value={form.legalName} maxLength={200} disabled={ro} onChange={set('legalName')} /></label>
      <label>GSTIN<input value={form.gstin} maxLength={15} placeholder="Leave blank until confirmed" disabled={ro} onChange={set('gstin')} /></label>
      <label>PAN<input value={form.pan} maxLength={10} disabled={ro} onChange={set('pan')} /></label>
      <label>TAN<input value={form.tan} maxLength={10} disabled={ro} onChange={set('tan')} /></label>
      <label>PAN / formation date<DateInput value={form.panDate} disabled={ro} max={istToday()} onChange={(e) => setForm((f) => ({ ...f, panDate: e.target.value }))} /></label>
      <label>State
        <select value={form.stateCode} disabled={ro} onChange={set('stateCode')}>
          <option value="">Not set</option>
          {(settings.states || []).filter((s) => s.code).map((s) => <option key={s.code} value={s.code}>{s.name} ({s.code})</option>)}
        </select>
      </label>
      <label className="sa-tax-wide">Registered / principal business address<textarea value={form.address} maxLength={500} rows={2} disabled={ro} onChange={set('address')} /></label>

      <h4 className="sa-tax-wide sa-tax-subhead">Bulkimart's own invoices</h4>
      <p className="sa-tax-wide sa-report-hint">Set these once Bulkimart's CA confirms the series. Invoices cannot be issued until the GSTIN, both prefixes and the mode are set. Put <code>{'{FY}'}</code> in a prefix for the financial year{sample ? ` (first invoice: ${sample})` : ''}.</p>
      <label>Invoice prefix<input value={form.invoicePrefix} maxLength={12} disabled={ro} onChange={set('invoicePrefix')} /></label>
      <label>Credit note prefix<input value={form.creditNotePrefix} maxLength={12} disabled={ro} onChange={set('creditNotePrefix')} /></label>
      <label>Invoice mode
        <select value={form.invoiceMode} disabled={ro} onChange={set('invoiceMode')}>
          <option value="">Not set</option><option value="transaction">One invoice per transaction</option><option value="monthly">One invoice per party per month</option>
        </select>
      </label>
      <label>GSTR-1 B2CL threshold (₹)<input value={form.b2clThreshold} inputMode="decimal" disabled={ro} placeholder="As per current GST law" onChange={set('b2clThreshold')} /></label>

      <h4 className="sa-tax-wide sa-tax-subhead">CA approval</h4>
      <label className="sa-tax-wide sa-tax-check"><input type="checkbox" checked={form.caApprovedForFiling} disabled={ro} onChange={set('caApprovedForFiling')} /> The CA has reviewed the tax rules and reconciliation and approved using these reports for filing</label>
      {form.caApprovedForFiling && <label className="sa-tax-wide">How the CA approved (name, date, reference)<input value={form.caApprovalNote} maxLength={500} disabled={ro} onChange={set('caApprovalNote')} /></label>}

      {!ro && <label className="sa-tax-wide">Reason for change<input value={form.reason} maxLength={500} placeholder="e.g. GST registration received" onChange={set('reason')} /></label>}
      {!ro && <div className="sa-report-actions"><button type="submit" className="sa-report-primary" disabled={saving} aria-busy={saving}>{saving ? 'Saving…' : 'Save'}</button></div>}
    </form>
    {message && <p className={message.ok ? 'sa-report-success' : 'sa-report-error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
    {settings.panDate && <p className="sa-report-hint">PAN / formation date on file: {toDmy(settings.panDate)}</p>}
    {settings.history?.length > 0 && <details className="sa-tax-history">
      <summary>Change history</summary>
      <ul>{settings.history.map((h) => <li key={h.version}>Version {h.version} · {formatDateTime(h.at)} · {h.byName || 'Super Admin'} · {h.reason}</li>)}</ul>
    </details>}
  </div>;
}
