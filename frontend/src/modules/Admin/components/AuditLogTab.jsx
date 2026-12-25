import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { adminGet } from '../../../utils/adminApi';
import { formatDateTime } from '../../../utils/dateFormat';
import DateInput from '../../../components/DateInput';
import ModalPortal from '../../../components/ModalPortal';
import { Badge, Btn, CardHead, PageControls, Table } from './accessUi';
import { downloadAdminFile, exportErrorText } from './ModuleReports';
import './FbbTab.css';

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

const outcomeTone = (outcome) => {
  if (outcome === 'success') return 'is-good';
  if (outcome === 'denied') return 'is-warn';
  if (outcome === 'failed') return 'is-bad';
  return 'is-info';
};

const outcomeLabel = (outcome) => {
  if (outcome === 'success') return 'Success';
  if (outcome === 'denied') return 'Denied';
  if (outcome === 'failed') return 'Failed';
  return outcome || 'Unknown';
};

const ACTION_LABELS = {
  'record.delete_sole_super_admin': 'Direct Delete (Sole Super Admin)',
  'record.delete_sole_super_admin_failed': 'Direct Delete Failed',
  'record.permanent_delete_sole_super_admin': 'Permanent Delete (Sole Super Admin)',
  'record.permanent_delete_sole_super_admin_failed': 'Permanent Delete Failed',
  'record.restored': 'Restored from Recycle Bin',
  'record.restore_failed': 'Restore Failed',
  'record.permanently_deleted': 'Permanently Deleted',
  'record.permanent_delete_failed': 'Permanent Delete Failed',
  'recycle_bin.recovery_completed': 'System Recovery Completed',
  'recycle_bin.recovery_rolled_back': 'System Recovery Rolled Back',
  'recycle_bin.recovery_failed': 'System Recovery Failed',
  'recycle_bin.file_cleanup_completed': 'Media Cleanup Completed',
  'recycle_bin.file_cleanup_failed': 'Media Cleanup Failed',
};

const formatActionLabel = (action) => {
  if (!action) return '—';
  if (ACTION_LABELS[action]) return ACTION_LABELS[action];
  const parts = String(action).split('.');
  const clean = (s) =>
    s
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
  if (parts.length === 2) {
    return `${clean(parts[0])} · ${clean(parts[1])}`;
  }
  return clean(String(action));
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
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState(null);

  const [filterMeta, setFilterMeta] = useState({ modules: [], actors: [] });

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

  // The filters shown on screen; the list and the Excel download both send these.
  const filterParams = useCallback(() => {
    const params = new URLSearchParams();
    params.set('sort', sort);
    if (fixedModule) {
      params.set('module', fixedModule);
    } else if (moduleFilter && moduleFilter !== 'all') {
      params.set('module', moduleFilter);
    }
    if (fixedRecordId) params.set('recordId', fixedRecordId);
    if (actionFilter) params.set('action', actionFilter);
    if (actorIdFilter) params.set('actorId', actorIdFilter);
    if (outcomeFilter) params.set('outcome', outcomeFilter);
    if (fromDate) params.set('from', fromDate);
    if (toDate) params.set('to', toDate);
    if (search) params.set('search', search);
    return params;
  }, [sort, fixedModule, moduleFilter, fixedRecordId, actionFilter, actorIdFilter, outcomeFilter, fromDate, toDate, search]);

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
  }, [page, filterParams, dateRangeInvalid]);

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
    <div className="fbb-ws" style={embedded ? { padding: 0 } : undefined}>
      {!embedded && (
        <div className="fbb-ws-head">
          <h2 className="fbb-ws-title">Audit Log</h2>
          <p className="fbb-ws-subtitle">
            Read-only activity history across admin modules with old and new field changes.
          </p>
        </div>
      )}

      <section>
        <CardHead
          title={embedded ? 'Module Activity Log' : 'Activity History'}
          action={
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <Badge tone="is-info">
                {metaInfo.total} {metaInfo.total === 1 ? 'Event' : 'Events'}
              </Badge>
              <Btn onClick={loadLogs} disabled={loading}>
                {loading ? 'Loading…' : 'Refresh'}
              </Btn>
              <Btn onClick={downloadExcel} disabled={exporting || loading || dateRangeInvalid}>
                {exporting ? 'Preparing…' : 'Download Excel'}
              </Btn>
              <Btn onClick={resetFilters}>Reset</Btn>
            </div>
          }
        >
          Filter by module, action, staff, outcome, or date range (DD-MM-YYYY).
        </CardHead>
        {exportMessage && (
          <p role={exportMessage.ok ? 'status' : 'alert'} style={{ margin: '0 0 12px', fontSize: 13, color: exportMessage.ok ? '#047857' : '#b91c1c' }}>
            {exportMessage.text}
          </p>
        )}

        <div className="fbb-form" style={{ marginBottom: 16 }}>
          {!fixedModule && (
            <label className="fbb-field">
              <span className="fbb-field-label">Module</span>
              <select
                value={moduleFilter}
                onChange={(e) => {
                  setModuleFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="all">All Permitted Modules</option>
                {filterMeta.modules.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label || m.key}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="fbb-field">
            <span className="fbb-field-label">Action</span>
            <select
              value={actionFilter}
              onChange={(e) => {
                setActionFilter(e.target.value);
                setPage(1);
              }}
            >
              {ACTION_OPTIONS.map(([val, label]) => (
                <option key={val || 'all'} value={val}>
                  {label}
                </option>
              ))}
            </select>
          </label>

          <label className="fbb-field">
            <span className="fbb-field-label">Actor / Staff</span>
            <select
              value={actorIdFilter}
              onChange={(e) => {
                setActorIdFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All Staff</option>
              {filterMeta.actors.map((a) => (
                <option key={a._id} value={a._id}>
                  {a.name || a._id} {a.role ? `(${a.role})` : ''}
                </option>
              ))}
            </select>
          </label>

          <label className="fbb-field">
            <span className="fbb-field-label">Outcome</span>
            <select
              value={outcomeFilter}
              onChange={(e) => {
                setOutcomeFilter(e.target.value);
                setPage(1);
              }}
            >
              {OUTCOME_OPTIONS.map(([val, label]) => (
                <option key={val || 'all'} value={val}>
                  {label}
                </option>
              ))}
            </select>
          </label>

          <div className="fbb-field">
            <span className="fbb-field-label">From Date</span>
            <DateInput
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
              aria-label="From Date"
            />
          </div>

          <div className="fbb-field">
            <span className="fbb-field-label">To Date</span>
            <DateInput
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
              aria-label="To Date"
            />
          </div>

          <label className="fbb-field">
            <span className="fbb-field-label">Sort</span>
            <select
              value={sort}
              onChange={(e) => {
                setSort(e.target.value);
                setPage(1);
              }}
            >
              {SORT_OPTIONS.map(([val, label]) => (
                <option key={val} value={val}>
                  {label}
                </option>
              ))}
            </select>
          </label>

          <label className={`fbb-field${fixedModule ? ' span-2' : ''}`}>
            <span className="fbb-field-label">Search</span>
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Record name, ID, action..."
            />
          </label>
        </div>

        {error && (
          <p role="alert" className={forbidden ? 'fbb-warn' : 'fbb-error'}>
            {error}
          </p>
        )}

        {loading ? (
          <p className="fbb-empty">Loading audit log entries…</p>
        ) : (
          <>
            <Table
              rows={rows}
              empty="No audit log entries found. Try clearing filters or selecting a wider date range."
              columns={[
                [
                  'Timestamp',
                  (row) => (
                    <span style={{ whiteSpace: 'nowrap', fontSize: 12.5 }}>
                      {formatDateTime(row.at)}
                    </span>
                  ),
                ],
                [
                  'Actor',
                  (row) => (
                    <>
                      <strong>{row.actorName || row.actorId?.name || 'System'}</strong>
                      {row.actorRole && <div className="fbb-sub">{row.actorRole}</div>}
                    </>
                  ),
                ],
                [
                  'Module',
                  (row) => (
                    <span>{moduleLabelMap[row.module] || row.module || '—'}</span>
                  ),
                ],
                [
                  'Action',
                  (row) => (
                    <Badge tone="is-info" title={row.action}>
                      {formatActionLabel(row.action)}
                    </Badge>
                  ),
                ],
                [
                  'Record',
                  (row) => (
                    <>
                      <strong>{row.recordName || row.recordType || '—'}</strong>
                      {row.recordId && <div className="fbb-sub" style={{ fontFamily: 'monospace' }}>{row.recordId}</div>}
                    </>
                  ),
                ],
                [
                  'Outcome',
                  (row) => (
                    <Badge tone={outcomeTone(row.outcome)}>
                      {outcomeLabel(row.outcome)}
                    </Badge>
                  ),
                ],
                [
                  'Reason / Summary',
                  (row) => (
                    <div style={{ maxWidth: 260, fontSize: 12.5, color: '#475569' }}>
                      {row.reason || row.errorMessage || row.detail || '—'}
                    </div>
                  ),
                ],
                [
                  'Details',
                  (row) => (
                    <Btn onClick={() => openDetails(row)}>View Details</Btn>
                  ),
                ],
              ]}
            />

            <PageControls
              meta={{ page, limit: metaInfo.limit || 20, total: metaInfo.total }}
              onPage={(next) => setPage(Math.max(1, Math.min(metaInfo.pages || 1, next)))}
            />
          </>
        )}
      </section>

      {detailModal.open && (
        <ModalPortal
          className="admin-modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Audit Entry Details"
        >
          <div
            className="fbb-ws"
            style={{
              background: '#fff',
              borderRadius: 16,
              width: 'min(760px, 95vw)',
              maxHeight: '90vh',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              padding: 0,
              boxShadow: '0 20px 50px rgba(15, 23, 42, .25)',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '16px 20px',
                borderBottom: '1px solid #e2e8f0',
              }}
            >
              <div>
                <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>Audit Entry Details</h3>
                <p style={{ margin: '2px 0 0', fontSize: 12 }}>Read-only audit snapshot</p>
              </div>
              <Btn
                onClick={() => setDetailModal({ open: false, loading: false, error: '', entry: null })}
                aria-label="Close audit details"
              >
                Close
              </Btn>
            </div>

            <div style={{ padding: 20, overflowY: 'auto', display: 'grid', gap: 16 }}>
              {detailModal.loading && <p className="fbb-muted">Loading full entry details…</p>}
              {detailModal.error && <p className="fbb-warn">{detailModal.error}</p>}

              {detailModal.entry && (
                <>
                  <div
                    className="fbb-form cols-2"
                    style={{
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0',
                      borderRadius: 12,
                      padding: 14,
                    }}
                  >
                    <div>
                      <div className="fbb-field-label">Timestamp</div>
                      <strong style={{ fontSize: 13 }}>{formatDateTime(detailModal.entry.at)}</strong>
                    </div>
                    <div>
                      <div className="fbb-field-label">Outcome</div>
                      <Badge tone={outcomeTone(detailModal.entry.outcome)}>
                        {outcomeLabel(detailModal.entry.outcome)}
                      </Badge>
                    </div>
                    <div>
                      <div className="fbb-field-label">Actor</div>
                      <strong style={{ fontSize: 13 }}>
                        {detailModal.entry.actorName || detailModal.entry.actorId?.name || 'System'}
                        {detailModal.entry.actorRole ? ` (${detailModal.entry.actorRole})` : ''}
                      </strong>
                    </div>
                    <div>
                      <div className="fbb-field-label">Module &amp; Action</div>
                      <strong style={{ fontSize: 13 }}>
                        {moduleLabelMap[detailModal.entry.module] || detailModal.entry.module || '—'} ·{' '}
                        {formatActionLabel(detailModal.entry.action)}
                      </strong>
                    </div>
                    <div>
                      <div className="fbb-field-label">Record</div>
                      <strong style={{ fontSize: 13 }}>
                        {detailModal.entry.recordName || detailModal.entry.recordType || '—'}
                      </strong>
                      {detailModal.entry.recordId && (
                        <div className="fbb-sub" style={{ fontFamily: 'monospace' }}>
                          ID: {detailModal.entry.recordId}
                        </div>
                      )}
                    </div>
                    <div>
                      <div className="fbb-field-label">Request ID</div>
                      <span style={{ fontSize: 12, fontFamily: 'monospace', wordBreak: 'break-all' }}>
                        {detailModal.entry.requestId || '—'}
                      </span>
                    </div>
                    {(detailModal.entry.reason || detailModal.entry.detail || detailModal.entry.errorMessage) && (
                      <div className="span-2">
                        <div className="fbb-field-label">Reason / Summary</div>
                        <div style={{ fontSize: 13, color: '#334155' }}>
                          {detailModal.entry.reason ||
                            detailModal.entry.errorMessage ||
                            detailModal.entry.detail}
                        </div>
                      </div>
                    )}
                  </div>

                  <div>
                    <h4 style={{ marginTop: 0 }}>Old vs New Values</h4>
                    {diffRows.length === 0 ? (
                      <p className="fbb-empty">No before/after field snapshot recorded for this event.</p>
                    ) : (
                      <div className="fbb-table-wrap">
                        <table className="fbb-table">
                          <thead>
                            <tr>
                              <th>Field</th>
                              <th>Old Value</th>
                              <th>New Value</th>
                            </tr>
                          </thead>
                          <tbody>
                            {diffRows.map((d) => (
                              <tr
                                key={d.field}
                                style={d.changed ? { background: '#fffbeb' } : undefined}
                              >
                                <td style={{ fontFamily: 'monospace', fontWeight: 600 }}>{d.field}</td>
                                <td style={{ fontFamily: 'monospace', color: '#b91c1c', whiteSpace: 'pre-wrap' }}>
                                  {formatValue(d.before)}
                                </td>
                                <td style={{ fontFamily: 'monospace', color: '#15803d', whiteSpace: 'pre-wrap' }}>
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

            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                padding: '12px 20px',
                borderTop: '1px solid #e2e8f0',
                background: '#f8fafc',
              }}
            >
              <Btn
                primary
                onClick={() => setDetailModal({ open: false, loading: false, error: '', entry: null })}
              >
                Close
              </Btn>
            </div>
          </div>
        </ModalPortal>
      )}
    </div>
  );
}
