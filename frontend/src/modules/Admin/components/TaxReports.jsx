import React, { useEffect, useMemo, useRef, useState } from 'react';
import { adminGet, adminPut, qs } from '../../../utils/adminApi';
import DateInput from '../../../components/DateInput';
import useUrlState from '../../../utils/useUrlState';
import { formatDateTime } from '../../../utils/dateFormat';
import { downloadAdminFile, exportErrorText } from './ModuleReports';

// Tax reports, Phase 1 (/api/admin/tax-reports). Every figure comes from Bulkimart's financial ledger, as booked; the
// server builds the rows, totals, notes and the Excel / CSV files. Dates are India-time days (YYYY-MM-DD in state,
// shown DD-MM-YYYY). Amounts in rows are rupees; totals are paise.

const istToday = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
/** "2026-27" for the financial year a YYYY-MM-DD day falls in. */
export const fyOf = (day) => { const y = Number(day.slice(0, 4)), m = Number(day.slice(5, 7)); const s = m >= 4 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
const fyOptions = () => { const cur = Number(fyOf(istToday()).slice(0, 4)); return [0, 1, 2, 3].map((i) => { const s = cur - i; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; }); };
const MONTHS = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];
/** The 12 months of a financial year as YYYY-MM, April first. */
export const fyMonths = (fy) => { const s = Number(fy.slice(0, 4)); return MONTHS.map((label, i) => { const y = i < 9 ? s : s + 1; const m = ((i + 3) % 12) + 1; return { value: `${y}-${String(m).padStart(2, '0')}`, label: `${label} ${y}` }; }); };

const EMPTY = { period: 'fy', fy: '', month: '', from: '', to: '', stream: '', gst: '', kind: '', missing: '', search: '' };
const rupees = (v) => (typeof v === 'number' ? `₹${v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—');
const paise = (p) => (typeof p === 'number' ? rupees(p / 100) : '—');
const cell = (value, type) => {
  if (type === 'rupees') return rupees(value);
  if (type === 'number') return typeof value === 'number' ? value.toLocaleString('en-IN') : '—';
  return value === '' || value === null || value === undefined ? '—' : String(value);
};
const TOTAL_LABELS = { taxablePaise: 'Taxable value', gstPaise: 'GST', totalPaise: 'Total', ownIncomePaise: 'Bulkimart\'s share', grossPaise: 'Gross sales', netPaise: 'Net sales',
  commissionPaise: 'Commission', earnedPaise: 'Earned', paidPaise: 'Paid out', payablePaise: 'Payable at period end', salesPaise: 'Seller sales', payoutsPaise: 'Payouts' };

/** The query the server gets for the chosen filters (only the filters this report uses). */
export const taxQuery = (f, report) => {
  const uses = (k) => report?.filters?.includes(k);
  const q = {};
  if (uses('period')) {
    if (f.period === 'custom') { q.from = f.from; q.to = f.to; } else { q.fy = f.fy; if (f.month) q.month = f.month; }
  }
  if (uses('stream') && f.stream) q.stream = f.stream;
  if (uses('gst') && f.gst) q.gst = f.gst;
  if (uses('kind') && f.kind) q.kind = f.kind;
  if (uses('missing') && f.missing) q.missing = f.missing;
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

  const isSettings = reportKey === 'settings';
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
      const path = kind === 'annual' ? `/tax-reports/annual/export${qs({ fy: filters.fy })}` : `/tax-reports/${report.key}/export${qs({ ...taxQuery(filters, report), format: kind })}`;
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
  const own = catalogue.reports.filter((r) => r.group === 'own');
  const market = catalogue.reports.filter((r) => r.group === 'marketplace');

  return <div className="sa-module-reports sa-tax-reports">
    <p className="sa-tax-banner" role="note">Figures are exactly as booked in Bulkimart's financial ledger, for your CA to review. Bulkimart sells no goods of its own: its own income is its service fees. Sellers' sales are shown separately and are not Bulkimart's turnover.</p>
    <div className="sa-module-pickers">
      <label>Report
        <select value={isSettings ? 'settings' : report?.key || ''} onChange={(e) => setReportKey(e.target.value)}>
          <optgroup label="Bulkimart's own income">{own.map((r) => <option key={r.key} value={r.key}>{r.number}. {r.label}</option>)}</optgroup>
          <optgroup label="Sellers (marketplace)">{market.map((r) => <option key={r.key} value={r.key}>{r.number}. {r.label}</option>)}</optgroup>
          <optgroup label="Setup"><option value="settings">Bulkimart tax settings (GSTIN, PAN, state)</option></optgroup>
        </select>
      </label>
    </div>

    {isSettings ? <TaxSettingsPanel /> : <>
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
          </dl>}
          {current?.notes?.length > 0 && <ul className="sa-tax-notes">{current.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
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

    {catalogue.pending?.length > 0 && <details className="sa-report-card sa-tax-pending">
      <summary>Reports not built yet, and why</summary>
      <ul>{catalogue.pending.map((p) => <li key={p.label}><strong>Reports {p.numbers.join(', ')}: {p.label}.</strong> {p.reason}</li>)}</ul>
    </details>}
  </div>;
}

/** Bulkimart's own GSTIN / PAN / state. Everyone with Finance view can read it; only a Super Admin can change it. */
export function TaxSettingsPanel() {
  const [settings, setSettings] = useState(null);
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  const load = (body) => {
    const s = body.data;
    setSettings(s);
    setForm({ legalName: s.legalName || '', gstin: s.gstin || '', pan: s.pan || '', stateCode: s.stateCode || '', address: s.address || '', reason: '' });
  };
  useEffect(() => {
    let alive = true;
    adminGet('/tax-reports/settings').then((body) => { if (alive) load(body); }).catch((err) => { if (alive) setError(err.message || 'Could not load the tax settings.'); });
    return () => { alive = false; };
  }, []);

  if (error) return <div className="sa-report-card sa-report-error-card" role="alert"><strong>Tax settings could not be loaded.</strong><p>{error}</p></div>;
  if (!settings || !form) return <p className="sa-report-hint">Loading tax settings…</p>;

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: k === 'gstin' || k === 'pan' ? e.target.value.toUpperCase() : e.target.value }));
  const save = async (event) => {
    event.preventDefault();
    if (saving) return;
    if (form.reason.trim().length < 5) { setMessage({ ok: false, text: 'Give a reason for the change (at least 5 characters).' }); return; }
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

  return <div className="sa-report-card sa-tax-settings">
    <h3>Bulkimart tax registration</h3>
    <p className="sa-report-hint">Used to split GST into CGST + SGST (same state) or IGST (other state) and printed on the annual CA workbook. {ro ? 'Only a Super Admin can change these.' : 'Every change is versioned and written to the audit log.'}</p>
    <form className="sa-module-filters sa-tax-settings-form" onSubmit={save} noValidate>
      <label>Legal name<input value={form.legalName} maxLength={200} disabled={ro} onChange={set('legalName')} /></label>
      <label>GSTIN<input value={form.gstin} maxLength={15} placeholder="27ABCDE1234F1Z5" disabled={ro} onChange={set('gstin')} /></label>
      <label>PAN<input value={form.pan} maxLength={10} placeholder="ABCDE1234F" disabled={ro} onChange={set('pan')} /></label>
      <label>State
        <select value={form.stateCode} disabled={ro} onChange={set('stateCode')}>
          <option value="">Not set</option>
          {(settings.states || []).filter((s) => s.code).map((s) => <option key={s.code} value={s.code}>{s.name} ({s.code})</option>)}
        </select>
      </label>
      <label className="sa-tax-wide">Registered address<textarea value={form.address} maxLength={500} rows={2} disabled={ro} onChange={set('address')} /></label>
      {!ro && <label className="sa-tax-wide">Reason for change<input value={form.reason} maxLength={500} placeholder="e.g. GST registration received" onChange={set('reason')} /></label>}
      {!ro && <div className="sa-report-actions"><button type="submit" className="sa-report-primary" disabled={saving} aria-busy={saving}>{saving ? 'Saving…' : 'Save'}</button></div>}
    </form>
    {message && <p className={message.ok ? 'sa-report-success' : 'sa-report-error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
    {settings.history?.length > 0 && <details className="sa-tax-history">
      <summary>Change history</summary>
      <ul>{settings.history.map((h) => <li key={h.version}>Version {h.version} · {formatDateTime(h.at)} · {h.byName || 'Super Admin'} · {h.reason}</li>)}</ul>
    </details>}
  </div>;
}
