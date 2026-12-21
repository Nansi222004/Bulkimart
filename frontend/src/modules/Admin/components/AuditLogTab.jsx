import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { adminGet } from '../../../utils/adminApi';
import { formatDateTime } from '../../../utils/dateFormat';
import DateInput from '../../../components/DateInput';
import { downloadAdminFile, exportErrorText } from './ModuleReports';

const ACTION_OPTIONS = [
  ['', 'All Actions'],
  ['create', 'Create'],
  ['update', 'Update'],
  ['status_change', 'Status Change'],
  ['hide', 'Hide'],
  ['show', 'Show'],
  ['delete_request', 'Delete Request'],
  ['delete_approve', 'Delete Approved'],
  ['delete_reject', 'Delete Rejected'],
  ['soft_delete', 'Soft Delete'],
  ['restore', 'Restore'],
  ['permanent_delete', 'Permanent Delete'],
  ['settings_update', 'Settings Update'],
];

const OUTCOME_OPTIONS = [
  ['', 'All Outcomes'],
  ['success', 'Success'],
  ['denied', 'Denied'],
  ['failed', 'Failed'],
];

const SORT_OPTIONS = [
  ['newest', 'Newest First'],
  ['oldest', 'Oldest First'],
];

const outcomeBadgeClass = (outcome) => {
  if (outcome === 'success') return 'bg-emerald-100 text-emerald-800';
  if (outcome === 'denied') return 'bg-amber-100 text-amber-800';
  if (outcome === 'failed') return 'bg-rose-100 text-rose-800';
  return 'bg-slate-100 text-slate-700';
};

const outcomeLabel = (outcome) => {
  if (outcome === 'success') return 'Success';
  if (outcome === 'denied') return 'Denied';
  if (outcome === 'failed') return 'Failed';
  return outcome || 'Unknown';
};

const formatValue = (val) => {
  if (val === undefined) return '—';
  if (val === null) return 'null';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'number') return String(val);
  if (typeof val === 'string') return val === '' ? '(empty)' : val;
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
};

const valuesEqual = (a, b) => {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return a === b;
  if (typeof a !== typeof b) return false;
  if (typeof a === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
};

export function buildDiffRows(before, after) {
  const b = before && typeof before === 'object' && !Array.isArray(before) ? before : {};
  const a = after && typeof after === 'object' && !Array.isArray(after) ? after : {};
  const keys = Array.from(new Set([...Object.keys(b), ...Object.keys(a)]));
  return keys.map((key) => ({
    field: key,
    before: Object.prototype.hasOwnProperty.call(b, key) ? b[key] : undefined,
    after: Object.prototype.hasOwnProperty.call(a, key) ? a[key] : undefined,
    changed: !valuesEqual(b[key], a[key]),
  }));
}

export default function AuditLogTab({ module: fixedModule = '', embedded = false, recordId: fixedRecordId = '' }) {
  const [moduleFilter, setModuleFilter] = useState(fixedModule || 'all');
  const [actionFilter, setActionFilter] = useState('');
  const [actorIdFilter, setActorIdFilter] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [sort, setSort] = useState('newest');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const [rows, setRows] = useState([]);
  const [metaInfo, setMetaInfo] = useState({ total: 0, pages: 1, limit: 20 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);

  const [filterMeta, setFilterMeta] = useState({ modules: [], actors: [] });
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState(null);

  const [detailModal, setDetailModal] = useState({
    open: false,
    loading: false,
    error: '',
    entry: null,
  });

  useEffect(() => {
    setModuleFilter(fixedModule || 'all');
    setPage(1);
  }, [fixedModule]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch((prev) => {
        if (prev !== searchInput.trim()) {
          setPage(1);
          return searchInput.trim();
        }
        return prev;
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let active = true;
    adminGet('/audit-logs/meta')
      .then((res) => {
        if (!active) return;
        const data = res?.data || {};
        setFilterMeta({
          modules: Array.isArray(data.modules) ? data.modules : [],
          actors: Array.isArray(data.actors) ? data.actors : [],
        });
      })
      .catch((err) => {
        if (!active) return;
        if (err?.status === 403) {
          setForbidden(true);
          setError(err?.message || 'You do not have permission to view audit logs.');
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const moduleLabelMap = useMemo(() => {
    const map = {};
    for (const m of filterMeta.modules || []) {
      if (m?.key) map[m.key] = m.label || m.key;
    }
    return map;
  }, [filterMeta.modules]);

  const dateRangeInvalid = Boolean(fromDate && toDate && fromDate > toDate);

  // The same filters drive the list and the Excel download.
  const filterParams = () => {
    const params = new URLSearchParams();
    params.set('sort', sort);
    if (fixedModule) params.set('module', fixedModule);
    else if (moduleFilter && moduleFilter !== 'all') params.set('module', moduleFilter);
    if (fixedRecordId) params.set('recordId', fixedRecordId);
    if (actionFilter) params.set('action', actionFilter);
    if (actorIdFilter) params.set('actorId', actorIdFilter);
    if (outcomeFilter) params.set('outcome', outcomeFilter);
    if (fromDate) params.set('from', fromDate);
    if (toDate) params.set('to', toDate);
    if (search) params.set('search', search);
    return params;
  };

  const downloadExcel = async () => {
    if (exporting || dateRangeInvalid) return;
    setExporting(true);
    setExportMessage(null);
    try {
      const filename = await downloadAdminFile(`/audit-logs/export?${filterParams().toString()}`);
      setExportMessage({ ok: true, text: `Downloaded ${filename}` });
    } catch (err) {
      setExportMessage({ ok: false, text: exportErrorText(err) });
    } finally {
      setExporting(false);
    }
  };

  const loadLogs = useCallback(async () => {
    if (dateRangeInvalid) {
      setError('Start date (From) cannot be after End date (To).');
      setLoading(false);
      return;
    }

    setLoading(true);
    setError('');
    try {
      const params = filterParams();
      params.set('page', String(page));
      params.set('limit', '20');

      const res = await adminGet(`/audit-logs?${params.toString()}`);
      const list = Array.isArray(res?.data) ? res.data : [];
      const pagination = res?.meta || res?.pagination || {};
      setRows(list);
      setMetaInfo({
        total: Number(pagination.total ?? list.length),
        pages: Math.max(1, Number(pagination.pages ?? 1)),
        limit: Number(pagination.limit ?? 20),
      });
      setForbidden(false);
    } catch (err) {
      setRows([]);
      setMetaInfo({ total: 0, pages: 1, limit: 20 });
      if (err?.status === 403) {
        setForbidden(true);
      }
      setError(err?.message || 'Failed to load audit logs.');
    } finally {
      setLoading(false);
    }
  }, [
    page,
    sort,
    fixedModule,
    moduleFilter,
    fixedRecordId,
    actionFilter,
    actorIdFilter,
    outcomeFilter,
    fromDate,
    toDate,
    search,
    dateRangeInvalid,
  ]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  const openDetails = async (row) => {
    if (!row?._id) return;
    setDetailModal({ open: true, loading: true, error: '', entry: row });
    try {
      const res = await adminGet(`/audit-logs/${row._id}`);
      setDetailModal({
        open: true,
        loading: false,
        error: '',
        entry: res?.data || row,
      });
    } catch (err) {
      setDetailModal({
        open: true,
        loading: false,
        error: err?.message || 'Could not load full audit entry.',
        entry: row,
      });
    }
  };

  const resetFilters = () => {
    if (!fixedModule) setModuleFilter('all');
    setActionFilter('');
    setActorIdFilter('');
    setOutcomeFilter('');
    setFromDate('');
    setToDate('');
    setSort('newest');
    setSearchInput('');
    setSearch('');
    setPage(1);
  };

  const diffRows = useMemo(
    () => buildDiffRows(detailModal.entry?.before, detailModal.entry?.after),
    [detailModal.entry]
  );

  return (
    <div className={embedded ? 'space-y-4' : 'p-4 sm:p-6 space-y-5'}>
      {!embedded && (
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 break-words">
              Audit Log
            </h1>
            <p className="text-sm text-slate-500 mt-0.5 break-words">
              Read-only activity history across admin modules with old and new field changes.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-slate-100 text-slate-700 whitespace-nowrap">
              {metaInfo.total} {metaInfo.total === 1 ? 'Event' : 'Events'}
            </span>
            <button
              type="button"
              onClick={loadLogs}
              disabled={loading}
              className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            >
              Refresh
            </button>
            <button
              type="button"
              onClick={downloadExcel}
              disabled={exporting || loading || dateRangeInvalid}
              aria-busy={exporting}
              className="px-3 py-1.5 rounded-lg bg-slate-900 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              {exporting ? 'Preparing…' : 'Download Excel'}
            </button>
          </div>
        </div>
      )}
      {!embedded && exportMessage && (
        <p role={exportMessage.ok ? 'status' : 'alert'} className={`text-sm ${exportMessage.ok ? 'text-emerald-700' : 'text-red-700'}`}>
          {exportMessage.text}
        </p>
      )}

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 sm:p-4 space-y-3 shadow-sm">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {!fixedModule && (
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Module</label>
              <select
                value={moduleFilter}
                onChange={(e) => {
                  setModuleFilter(e.target.value);
                  setPage(1);
                }}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-500"
              >
                <option value="all">All Permitted Modules</option>
                {filterMeta.modules.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label || m.key}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Action</label>
            <select
              value={actionFilter}
              onChange={(e) => {
                setActionFilter(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-500"
            >
              {ACTION_OPTIONS.map(([val, label]) => (
                <option key={val || 'all'} value={val}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Actor / Staff</label>
            <select
              value={actorIdFilter}
              onChange={(e) => {
                setActorIdFilter(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-500"
            >
              <option value="">All Staff</option>
              {filterMeta.actors.map((a) => (
                <option key={a._id} value={a._id}>
                  {a.name || a._id} {a.role ? `(${a.role})` : ''}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Outcome</label>
            <select
              value={outcomeFilter}
              onChange={(e) => {
                setOutcomeFilter(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-500"
            >
              {OUTCOME_OPTIONS.map(([val, label]) => (
                <option key={val || 'all'} value={val}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">From Date</label>
            <DateInput
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
              aria-label="From Date"
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">To Date</label>
            <DateInput
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
              aria-label="To Date"
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Sort</label>
            <select
              value={sort}
              onChange={(e) => {
                setSort(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-500"
            >
              {SORT_OPTIONS.map(([val, label]) => (
                <option key={val} value={val}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex gap-2">
            <div className="flex-1 min-w-0">
              <label className="block text-xs font-medium text-slate-600 mb-1">Search</label>
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Record name, ID, action..."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>
            <button
              type="button"
              onClick={resetFilters}
              className="self-end px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
            >
              Reset
            </button>
          </div>
        </div>
      </div>

      {/* Error / Permission Denied */}
      {error && (
        <div
          role="alert"
          className={`rounded-xl border px-4 py-3 text-sm ${
            forbidden
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {error}
        </div>
      )}

      {/* Loading */}
      {loading && (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
          Loading audit log entries...
        </div>
      )}

      {/* Empty */}
      {!loading && !error && rows.length === 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
          <p className="text-sm font-medium text-slate-700">No audit log entries found</p>
          <p className="text-xs text-slate-500 mt-1">
            Try clearing filters or selecting a wider date range.
          </p>
        </div>
      )}

      {/* Desktop Table */}
      {!loading && rows.length > 0 && (
        <>
          <div className="hidden md:block bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600 uppercase tracking-wider">
                    <th className="py-3 px-4 whitespace-nowrap">Timestamp</th>
                    <th className="py-3 px-4 min-w-[140px]">Actor</th>
                    <th className="py-3 px-4 min-w-[110px]">Module</th>
                    <th className="py-3 px-4 min-w-[120px]">Action</th>
                    <th className="py-3 px-4 min-w-[160px]">Record</th>
                    <th className="py-3 px-4 whitespace-nowrap">Outcome</th>
                    <th className="py-3 px-4 min-w-[180px]">Reason / Summary</th>
                    <th className="py-3 px-4 text-right whitespace-nowrap">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm text-slate-700">
                  {rows.map((row) => (
                    <tr key={row._id} className="hover:bg-slate-50/70 align-top">
                      <td className="py-3 px-4 whitespace-nowrap text-xs text-slate-600">
                        {formatDateTime(row.at)}
                      </td>
                      <td className="py-3 px-4 break-words">
                        <div className="font-medium text-slate-900">
                          {row.actorName || row.actorId?.name || 'System'}
                        </div>
                        {row.actorRole && (
                          <div className="text-xs text-slate-500">{row.actorRole}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 break-words text-xs font-medium text-slate-700">
                        {moduleLabelMap[row.module] || row.module || '—'}
                      </td>
                      <td className="py-3 px-4 break-words">
                        <span className="inline-flex items-center px-2 py-0.5 rounded bg-slate-100 text-slate-800 text-xs font-mono">
                          {row.action}
                        </span>
                      </td>
                      <td className="py-3 px-4 break-words">
                        <div className="font-medium text-slate-900">
                          {row.recordName || row.recordType || '—'}
                        </div>
                        {row.recordId && (
                          <div className="text-xs text-slate-400 font-mono truncate max-w-[180px]">
                            {row.recordId}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${outcomeBadgeClass(
                            row.outcome
                          )}`}
                        >
                          {outcomeLabel(row.outcome)}
                        </span>
                      </td>
                      <td className="py-3 px-4 break-words text-xs text-slate-600 max-w-[260px]">
                        {row.reason || row.errorMessage || row.detail || '—'}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openDetails(row)}
                          className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs font-medium text-sky-700 hover:bg-sky-50 whitespace-nowrap"
                        >
                          View Details
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Cards */}
          <div className="md:hidden space-y-3">
            {rows.map((row) => (
              <div
                key={row._id}
                className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-2.5 shadow-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs text-slate-500">{formatDateTime(row.at)}</div>
                    <div className="font-semibold text-sm text-slate-900 break-words mt-0.5">
                      {row.recordName || row.recordType || row.action}
                    </div>
                  </div>
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap shrink-0 ${outcomeBadgeClass(
                      row.outcome
                    )}`}
                  >
                    {outcomeLabel(row.outcome)}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="min-w-0">
                    <span className="text-slate-400 block">Actor</span>
                    <span className="text-slate-800 font-medium break-words">
                      {row.actorName || row.actorId?.name || 'System'}
                    </span>
                    {row.actorRole && (
                      <span className="text-slate-500 block break-words">{row.actorRole}</span>
                    )}
                  </div>
                  <div className="min-w-0">
                    <span className="text-slate-400 block">Module & Action</span>
                    <span className="text-slate-800 font-medium break-words">
                      {moduleLabelMap[row.module] || row.module || '—'}
                    </span>
                    <span className="text-slate-600 font-mono block break-words">{row.action}</span>
                  </div>
                </div>

                {(row.reason || row.errorMessage || row.detail) && (
                  <div className="text-xs text-slate-600 bg-slate-50 rounded-lg p-2 break-words">
                    {row.reason || row.errorMessage || row.detail}
                  </div>
                )}

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => openDetails(row)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-sky-700 hover:bg-sky-50 whitespace-nowrap"
                  >
                    View Details
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Pagination */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl px-4 py-3 text-sm">
            <div className="text-xs text-slate-600">
              Page <span className="font-semibold text-slate-900">{page}</span> of{' '}
              <span className="font-semibold text-slate-900">{metaInfo.pages}</span> ({metaInfo.total}{' '}
              total)
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= metaInfo.pages || loading}
                onClick={() => setPage((p) => Math.min(metaInfo.pages, p + 1))}
                className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
              >
                Next
              </button>
            </div>
          </div>
        </>
      )}

      {/* Read-only Detail & Old vs New Comparison Modal */}
      {detailModal.open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Audit Entry Details"
        >
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-200">
              <div className="min-w-0">
                <h2 className="text-base sm:text-lg font-bold text-slate-900 break-words">
                  Audit Entry Details
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Read-only audit snapshot
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailModal({ open: false, loading: false, error: '', entry: null })}
                aria-label="Close audit details"
                className="px-2.5 py-1 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 text-sm font-medium shrink-0"
              >
                Close
              </button>
            </div>

            <div className="p-4 sm:p-6 overflow-y-auto space-y-5">
              {detailModal.loading && (
                <div className="text-sm text-slate-500">Loading full entry details...</div>
              )}

              {detailModal.error && (
                <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
                  {detailModal.error}
                </div>
              )}

              {detailModal.entry && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-xs">
                    <div>
                      <span className="text-slate-400 block">Timestamp</span>
                      <span className="font-medium text-slate-900">
                        {formatDateTime(detailModal.entry.at)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Outcome</span>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full font-medium mt-0.5 ${outcomeBadgeClass(
                          detailModal.entry.outcome
                        )}`}
                      >
                        {outcomeLabel(detailModal.entry.outcome)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Actor</span>
                      <span className="font-medium text-slate-900 break-words">
                        {detailModal.entry.actorName || detailModal.entry.actorId?.name || 'System'}
                        {detailModal.entry.actorRole ? ` (${detailModal.entry.actorRole})` : ''}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Module & Action</span>
                      <span className="font-medium text-slate-900 break-words">
                        {moduleLabelMap[detailModal.entry.module] || detailModal.entry.module || '—'} ·{' '}
                        <span className="font-mono">{detailModal.entry.action}</span>
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Record</span>
                      <span className="font-medium text-slate-900 break-words">
                        {detailModal.entry.recordName || detailModal.entry.recordType || '—'}
                      </span>
                      {detailModal.entry.recordId && (
                        <span className="text-slate-500 font-mono block break-all">
                          ID: {detailModal.entry.recordId}
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="text-slate-400 block">Request ID</span>
                      <span className="font-mono text-slate-700 break-all">
                        {detailModal.entry.requestId || '—'}
                      </span>
                    </div>
                    {(detailModal.entry.reason || detailModal.entry.detail || detailModal.entry.errorMessage) && (
                      <div className="sm:col-span-2">
                        <span className="text-slate-400 block">Reason / Summary</span>
                        <span className="text-slate-800 break-words">
                          {detailModal.entry.reason ||
                            detailModal.entry.errorMessage ||
                            detailModal.entry.detail}
                        </span>
                      </div>
                    )}
                  </div>

                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 mb-2">
                      Old vs New Values
                    </h3>
                    {diffRows.length === 0 ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-500">
                        No before/after field snapshot recorded for this event.
                      </div>
                    ) : (
                      <div className="border border-slate-200 rounded-xl overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                              <th className="py-2.5 px-3 min-w-[120px]">Field</th>
                              <th className="py-2.5 px-3 min-w-[160px]">Old Value</th>
                              <th className="py-2.5 px-3 min-w-[160px]">New Value</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {diffRows.map((d) => (
                              <tr
                                key={d.field}
                                className={d.changed ? 'bg-amber-50/40 align-top' : 'align-top'}
                              >
                                <td className="py-2 px-3 font-mono font-medium text-slate-800 break-words">
                                  {d.field}
                                </td>
                                <td className="py-2 px-3 text-rose-700 font-mono whitespace-pre-wrap break-words">
                                  {formatValue(d.before)}
                                </td>
                                <td className="py-2 px-3 text-emerald-700 font-mono whitespace-pre-wrap break-words">
                                  {formatValue(d.after)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

            <div className="flex justify-end px-4 sm:px-6 py-3 border-t border-slate-200 bg-slate-50">
              <button
                type="button"
                onClick={() => setDetailModal({ open: false, loading: false, error: '', entry: null })}
                className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
