import React, { useEffect, useMemo, useRef, useState } from 'react';
import { adminGet, adminGetBlob, qs } from '../../../utils/adminApi';
import DateInput from '../../../components/DateInput';
import useUrlState from '../../../utils/useUrlState';

// Phase 4 — module reports. The server (/api/admin/module-reports) lists only the modules this admin may view,
// filters by record scope, masks phone/email the same way as the screens, and builds the Excel file.
// Dates are India-time days (YYYY-MM-DD); amounts in report rows are already in rupees.

const istToday = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const EMPTY_FILTERS = { from: '', to: '', status: 'all', extra: 'all', search: '' };
const rupees = (v) => (typeof v === 'number' ? `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : '—');
const cell = (value, type) => {
  if (type === 'rupees') return rupees(value);
  if (type === 'number') return typeof value === 'number' ? value.toLocaleString('en-IN') : '—';
  return value === '' || value === null || value === undefined ? '—' : String(value);
};

/** Saves a private admin file to the device (blob URL only, never a public link). */
export const downloadAdminFile = async (path) => {
  const { blob, filename } = await adminGetBlob(path);
  if (!blob.size) throw new Error('The file was empty. Please retry.');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
};

/** Turns an export failure into words an admin can act on. */
export const exportErrorText = (err) => {
  if (err?.code === 'APPROVAL_REQUIRED') return 'Excel downloads need approval for your role. Ask a Super Admin to download this report, or to turn off export approval for your role.';
  if (err?.code === 'EXPORT_TOO_LARGE' || err?.status === 413) return err.message || 'This report is too large to download. Narrow the date range or filters.';
  if (err?.status === 403) return err.message || 'You do not have permission to download this report.';
  return err?.message || 'The download failed. Please retry.';
};

export default function ModuleReports() {
  const [catalogue, setCatalogue] = useState(null);
  const [catalogueError, setCatalogueError] = useState('');
  const [moduleKey, setModuleKey] = useUrlState('rmodule', '');
  const [reportKey, setReportKey] = useUrlState('rkey', '');
  const [draft, setDraft] = useState(EMPTY_FILTERS);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [filterError, setFilterError] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(25);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [message, setMessage] = useState(null);
  const generation = useRef(0);

  useEffect(() => {
    let alive = true;
    adminGet('/module-reports')
      .then((body) => { if (alive) setCatalogue(Array.isArray(body.data) ? body.data : []); })
      .catch((err) => { if (alive) setCatalogueError(err.message || 'Could not load the report list.'); });
    return () => { alive = false; };
  }, []);

  const mod = useMemo(() => catalogue?.find((m) => m.module === moduleKey) || catalogue?.[0] || null, [catalogue, moduleKey]);
  const report = useMemo(() => mod?.reports.find((r) => r.key === reportKey) || mod?.reports[0] || null, [mod, reportKey]);

  // A new report starts with clean filters so a status from another report is never sent.
  useEffect(() => { setDraft(EMPTY_FILTERS); setFilters(EMPTY_FILTERS); setFilterError(''); setPage(1); setMessage(null); }, [mod?.module, report?.key]);

  const query = useMemo(() => ({ ...filters, page, limit }), [filters, page, limit]);
  useEffect(() => {
    if (!mod || !report) return undefined;
    const request = ++generation.current;
    const controller = new AbortController();
    setLoading(true); setError('');
    adminGet(`/module-reports/${mod.module}/${report.key}${qs(query)}`, { signal: controller.signal })
      .then((body) => { if (request === generation.current) setData({ ...body.data, key: `${mod.module}/${report.key}` }); })
      .catch((err) => {
        if (request === generation.current && err.name !== 'AbortError') { setError(err.message || 'Could not load the report.'); setData(null); }
      })
      .finally(() => { if (request === generation.current) setLoading(false); });
    return () => controller.abort();
  }, [mod?.module, report?.key, query]);

  const apply = (event) => {
    event.preventDefault();
    if (draft.from && draft.to && draft.from > draft.to) { setFilterError('"From" date cannot be after "To" date.'); return; }
    setFilterError(''); setMessage(null); setPage(1); setFilters({ ...draft, search: draft.search.trim() });
  };
  const clear = () => { setDraft(EMPTY_FILTERS); setFilters(EMPTY_FILTERS); setFilterError(''); setPage(1); setMessage(null); };

  const runExport = async () => {
    if (!mod || !report || exporting) return;
    setExporting(true); setMessage(null);
    try {
      const filename = await downloadAdminFile(`/module-reports/${mod.module}/${report.key}/export${qs(filters)}`);
      setMessage({ ok: true, text: `Downloaded ${filename}` });
    } catch (err) {
      setMessage({ ok: false, text: exportErrorText(err) });
    } finally { setExporting(false); }
  };

  if (catalogueError) return <div className="sa-report-card sa-report-error-card" role="alert"><strong>Reports could not be loaded.</strong><p>{catalogueError}</p></div>;
  if (!catalogue) return <p className="sa-report-hint">Loading reports…</p>;
  if (!catalogue.length) return <div className="sa-report-card"><p className="sa-report-empty">No module reports are available for your role. Ask a Super Admin for view access to a module.</p></div>;

  const current = data && data.key === `${mod.module}/${report.key}` ? data : null;
  const canExport = current ? current.canExport : mod.canExport;
  const filtered = Object.entries(filters).some(([k, v]) => v && v !== 'all' && k !== 'search') || Boolean(filters.search);

  return <div className="sa-module-reports">
    <div className="sa-module-pickers">
      <label>Module
        <select value={mod.module} onChange={(e) => { setModuleKey(e.target.value); setReportKey(''); }}>
          {catalogue.map((m) => <option key={m.module} value={m.module}>{m.label}</option>)}
        </select>
      </label>
      <label>Report
        <select value={report?.key || ''} onChange={(e) => setReportKey(e.target.value)}>
          {mod.reports.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
        </select>
      </label>
    </div>
    {report?.description && <p className="sa-report-hint">{report.description}</p>}

    <form className="sa-report-custom sa-module-filters" onSubmit={apply} noValidate>
      <label>From<DateInput value={draft.from} max={istToday()} onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))} /></label>
      <label>To<DateInput value={draft.to} max={istToday()} onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))} /></label>
      {report?.statusOptions?.length > 0 && <label>Status
        <select value={draft.status} onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value }))}>
          <option value="all">All</option>
          {report.statusOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>}
      {report?.extraFilter && <label>{report.extraFilter.label}
        <select value={draft.extra} onChange={(e) => setDraft((d) => ({ ...d, extra: e.target.value }))}>
          <option value="all">All</option>
          {report.extraFilter.options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>}
      {report?.searchable && <label className="sa-module-search">Search
        <input type="search" value={draft.search} maxLength={100} placeholder="Name, number, phone…" onChange={(e) => setDraft((d) => ({ ...d, search: e.target.value }))} />
      </label>}
      <div className="sa-report-actions">
        <button type="submit" className="sa-report-primary">Apply</button>
        {filtered && <button type="button" className="sa-report-secondary" onClick={clear}>Clear</button>}
        {canExport && <button type="button" className="sa-report-primary" disabled={exporting || loading} aria-busy={exporting} onClick={runExport}>{exporting ? 'Preparing Excel…' : 'Download Excel'}</button>}
      </div>
      {filterError && <p className="sa-report-error" role="alert">{filterError}</p>}
    </form>
    <p className="sa-report-hint">Dates use India time. Leave them empty for all dates. Downloads hold up to 20,000 rows.</p>
    {message && <p className={message.ok ? 'sa-report-success' : 'sa-report-error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}

    {error ? <div className="sa-report-card sa-report-error-card" role="alert">
        <strong>The report could not be loaded.</strong><p>{error}</p>
        <button type="button" className="sa-report-secondary" onClick={() => setFilters((f) => ({ ...f }))}>Try again</button>
      </div>
      : <div className="sa-report-card" aria-busy={loading}>
        <p className="sa-report-period">{current ? `${current.total.toLocaleString('en-IN')} row${current.total === 1 ? '' : 's'}` : 'Loading…'}</p>
        <div className="sa-report-table-wrap">
          <table className="sa-report-table">
            <thead><tr>{(current?.columns || report?.columns || []).map((c) => <th key={c.label} scope="col" className={c.type === 'rupees' || c.type === 'number' ? 'is-number' : ''}>{c.label}</th>)}</tr></thead>
            <tbody>
              {current?.rows.length ? current.rows.map((row, i) => <tr key={i}>{row.map((v, j) => {
                const type = current.columns[j]?.type;
                return <td key={j} data-label={current.columns[j]?.label} className={type === 'rupees' || type === 'number' ? 'is-number' : ''}>{cell(v, type)}</td>;
              })}</tr>)
                : <tr><td colSpan={(current?.columns || report?.columns || []).length || 1} className="sa-report-empty">{loading ? 'Loading…' : filtered ? 'No rows match these filters.' : 'No rows yet.'}</td></tr>}
            </tbody>
          </table>
        </div>
        {current && current.pages > 1 && <div className="sa-report-pagination">
          <button type="button" className="sa-report-secondary" disabled={loading || page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
          <span>Page {current.page} of {current.pages}</span>
          <button type="button" className="sa-report-secondary" disabled={loading || page >= current.pages} onClick={() => setPage((p) => p + 1)}>Next</button>
          <label>Rows<select value={limit} onChange={(e) => { setLimit(Number(e.target.value)); setPage(1); }}>{[25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
        </div>}
      </div>}
  </div>;
}
