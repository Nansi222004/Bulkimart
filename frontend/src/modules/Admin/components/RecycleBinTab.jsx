import React, { useCallback, useEffect, useState } from 'react';
import { adminGet, adminPost } from '../../../utils/adminApi';
import { formatDateTime } from '../../../utils/dateFormat';
import DateInput from '../../../components/DateInput';
import ModalPortal from '../../../components/ModalPortal';
import { downloadAdminFile, exportErrorText } from './ModuleReports';
import { useAdminAccess } from '../context/AdminAccessContext';
import { Badge, Btn, CardHead, PageControls, Table } from './accessUi';
import './FbbTab.css';

const MODULE_OPTIONS = [
  ['all', 'All Modules'],
  ['customers', 'Customers'],
  ['sellers', 'Sellers'],
  ['delivery', 'Delivery'],
  ['products', 'Products'],
  ['catalog', 'Categories'],
  ['marketing', 'Marketing'],
  ['advertising', 'Advertising'],
  ['services', 'Services'],
  ['content', 'Content / Training'],
  ['parcels', 'Parcel vehicles & booking types'],
];

const STATUS_OPTIONS = [
  ['deleted', 'In Recycle Bin'],
  ['restored', 'Restored'],
  ['permanently_deleted', 'Permanently Deleted'],
  ['all', 'All History'],
];

const TYPE_LABELS = {
  user: 'Customer',
  seller: 'Seller',
  delivery_partner: 'Delivery Partner',
  product: 'Product',
  review: 'Customer Review',
  category: 'Category',
  banner: 'Banner',
  campaign: 'Campaign',
  coupon: 'Coupon',
  broadcast: 'Broadcast',
  advertising_package: 'Advertising Package',
  storefront_experience: 'Storefront Experience',
  service: 'Service',
  training_video: 'Training Video',
  vehicle_category: 'Parcel Vehicle',
  rider_vehicle_type: 'Rider Vehicle Type',
  parcel_booking_type: 'Parcel Booking Type',
};

const statusTone = (status) => {
  if (status === 'restored') return 'is-good';
  if (status === 'permanently_deleted') return 'is-bad';
  if (status === 'deleting' || status === 'restoring' || status === 'permanently_deleting') return 'is-info';
  return 'is-warn';
};

const statusLabel = (status) => {
  if (status === 'restored') return 'Restored';
  if (status === 'permanently_deleted') return 'Permanently Deleted';
  // In-progress states (an interrupted one is completed automatically from the record's real state).
  if (status === 'deleting') return 'Being deleted';
  if (status === 'restoring') return 'Restoring…';
  if (status === 'permanently_deleting') return 'Being permanently deleted';
  return 'Deleted';
};

export default function RecycleBinTab({ module: fixedModule = '', embedded = false }) {
  const access = useAdminAccess();
  const isSuperAdmin = access?.model === 'owner';

  const [moduleFilter, setModuleFilter] = useState(fixedModule || 'all');
  const [statusFilter, setStatusFilter] = useState('deleted');
  const [search, setSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);

  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());

  // Action modal state (restore, permanent delete, or bulk permanent delete)
  const [actionModal, setActionModal] = useState(null); // { mode: 'restore'|'permanent'|'bulk_permanent', item, items }
  const [reason, setReason] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState('');

  useEffect(() => {
    if (fixedModule) setModuleFilter(fixedModule);
  }, [fixedModule]);

  // Downloads what the filters show (the server limits it to modules this admin may view).
  const downloadExcel = async () => {
    if (exporting) return;
    if (fromDate && toDate && fromDate > toDate) {
      setNotice({ ok: false, text: '"From" date cannot be after "To" date.' });
      return;
    }
    setExporting(true);
    setNotice(null);
    try {
      const params = new URLSearchParams();
      params.set('status', statusFilter);
      if (moduleFilter && moduleFilter !== 'all') params.set('module', moduleFilter);
      if (search.trim()) params.set('search', search.trim());
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);
      const filename = await downloadAdminFile(`/recycle-bin/export?${params.toString()}`);
      setNotice({ ok: true, text: `Downloaded ${filename}` });
    } catch (err) {
      setNotice({ ok: false, text: exportErrorText(err) });
    } finally {
      setExporting(false);
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', '20');
      params.set('status', statusFilter);
      if (moduleFilter && moduleFilter !== 'all') params.set('module', moduleFilter);
      if (search.trim()) params.set('search', search.trim());
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);

      const res = await adminGet(`/recycle-bin?${params.toString()}`);
      setRows(res?.data || []);
      setTotal(res?.pagination?.total ?? (res?.data || []).length);
      setSelectedIds(new Set());
    } catch (err) {
      setNotice({ ok: false, text: err?.message || 'Failed to load Recycle Bin items.' });
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter, moduleFilter, search, fromDate, toDate]);

  useEffect(() => {
    load();
  }, [load]);

  const openModal = (mode, itemOrItems) => {
    if (mode === 'bulk_permanent') {
      setActionModal({ mode, items: itemOrItems });
    } else {
      setActionModal({ mode, item: itemOrItems });
    }
    setReason('');
    setConfirmText('');
    setModalError('');
  };

  const deletableRows = rows.filter((r) => r.status === 'deleted');
  const selectedRows = deletableRows.filter((r) => selectedIds.has(r._id));
  const allSelected = deletableRows.length > 0 && selectedRows.length === deletableRows.length;

  const toggleSelectOne = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (allSelected) setSelectedIds(new Set());
    else setSelectedIds(new Set(deletableRows.map((r) => r._id)));
  };

  const handleConfirmAction = async (e) => {
    e.preventDefault();
    if (!actionModal) return;
    const { mode, item, items } = actionModal;
    setSubmitting(true);
    setModalError('');
    try {
      if (mode === 'bulk_permanent') {
        const targets = Array.isArray(items) ? items : [];
        let deletedCount = 0;
        let requestedCount = 0;
        const errors = [];
        for (const target of targets) {
          try {
            await adminPost(`/recycle-bin/${target.recordType}/${target.recordId}/permanent-delete`, {
              reason: reason.trim(),
              confirmText: confirmText.trim(),
            });
            deletedCount += 1;
          } catch (err) {
            if (err?.data?.code === 'APPROVAL_REQUIRED') {
              if (reason.trim().length < 5) {
                setModalError('Provide a reason (5–500 characters) to submit permanent delete requests.');
                setSubmitting(false);
                return;
              }
              await adminPost('/approvals', {
                operation: 'record_permanent_delete',
                recordType: target.recordType,
                recordId: target.recordId,
                reason: reason.trim(),
                submit: true,
              });
              requestedCount += 1;
            } else {
              errors.push(`${target.recordName || target.recordId}: ${err?.message || 'Failed'}`);
            }
          }
        }
        const parts = [];
        if (deletedCount) parts.push(`${deletedCount} permanently deleted`);
        if (requestedCount) parts.push(`${requestedCount} approval request(s) submitted`);
        if (errors.length) parts.push(`${errors.length} failed (${errors.slice(0, 2).join('; ')})`);
        setNotice({ ok: errors.length === 0, text: parts.join(' · ') || 'No records processed.' });
        setSelectedIds(new Set());
        setActionModal(null);
        await load();
        return;
      }

      if (!item) return;
      if (mode === 'restore') {
        const res = await adminPost(`/recycle-bin/${item.recordType}/${item.recordId}/restore`, { reason: reason.trim() });
        setNotice({
          ok: true,
          text: res?.approvalRequired
            ? `Restore request ${res?.data?.requestNo || ''} submitted for Super Admin approval.`
            : `${item.recordName || 'Record'} restored successfully.`,
        });
      } else {
        try {
          await adminPost(`/recycle-bin/${item.recordType}/${item.recordId}/permanent-delete`, {
            reason: reason.trim(),
            confirmText: confirmText.trim(),
          });
          setNotice({ ok: true, text: `${item.recordName || 'Record'} permanently deleted.` });
        } catch (err) {
          if (err?.data?.code === 'APPROVAL_REQUIRED') {
            if (reason.trim().length < 5) {
              setModalError('Provide a reason (5–500 characters) to submit the permanent delete request.');
              setSubmitting(false);
              return;
            }
            const reqRes = await adminPost('/approvals', {
              operation: 'record_permanent_delete',
              recordType: item.recordType,
              recordId: item.recordId,
              reason: reason.trim(),
              submit: true,
            });
            setNotice({
              ok: true,
              text: `Permanent delete request ${reqRes?.data?.requestNo || ''} submitted for second Super Admin approval.`,
            });
          } else {
            throw err;
          }
        }
      }
      setActionModal(null);
      await load();
    } catch (err) {
      setModalError(err?.message || 'Action failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fbb-ws" style={embedded ? { padding: 0 } : undefined}>
      {!embedded && (
        <div className="fbb-ws-head">
          <h2 className="fbb-ws-title">Recycle Bin</h2>
          <p className="fbb-ws-subtitle">
            Soft-deleted records are retained indefinitely. Restore records or permanently delete them (Super Admin only).
          </p>
        </div>
      )}

      {notice && (
        <div
          role={notice.ok ? 'status' : 'alert'}
          className={notice.ok ? 'fbb-ok' : 'fbb-error'}
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 14 }}
        >
          <span>{notice.text}</span>
          <Btn onClick={() => setNotice(null)}>Dismiss</Btn>
        </div>
      )}

      <section>
        <CardHead
          title={embedded ? 'Deleted Records' : 'Archived & Soft-Deleted Records'}
          action={
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <Badge tone="is-info">
                {total} {total === 1 ? 'record' : 'records'}
              </Badge>
              {isSuperAdmin && selectedRows.length > 0 && (
                <Btn
                  style={{ background: '#dc2626', borderColor: '#dc2626', color: '#fff' }}
                  onClick={() => openModal('bulk_permanent', selectedRows)}
                >
                  Permanent Delete Selected ({selectedRows.length})
                </Btn>
              )}
              <Btn onClick={load} disabled={loading}>
                {loading ? 'Loading…' : 'Refresh'}
              </Btn>
              <Btn primary onClick={downloadExcel} disabled={exporting || loading} aria-busy={exporting}>
                {exporting ? 'Preparing…' : 'Download Excel'}
              </Btn>
            </div>
          }
        >
          Filter deleted items by module, status, date range (DD-MM-YYYY), or search.
        </CardHead>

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
                {MODULE_OPTIONS.map(([val, label]) => (
                  <option key={val} value={val}>{label}</option>
                ))}
              </select>
            </label>
          )}

          <label className="fbb-field">
            <span className="fbb-field-label">Status</span>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
            >
              {STATUS_OPTIONS.map(([val, label]) => (
                <option key={val} value={val}>{label}</option>
              ))}
            </select>
          </label>

          <label className="fbb-field">
            <span className="fbb-field-label">Search</span>
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Name, code, reason..."
            />
          </label>

          <div className="fbb-field">
            <span className="fbb-field-label">From Date</span>
            <DateInput
              value={fromDate}
              onChange={(e) => {
                setFromDate(e?.target ? e.target.value : e);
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
                setToDate(e?.target ? e.target.value : e);
                setPage(1);
              }}
              aria-label="To Date"
            />
          </div>
        </div>

        {loading ? (
          <p className="fbb-empty">Loading Recycle Bin…</p>
        ) : (
          <>
            <Table
              rows={rows}
              empty="No records found in Recycle Bin for the selected filters."
              columns={[
                ...(isSuperAdmin
                  ? [
                      [
                        <input
                          key="select-all"
                          type="checkbox"
                          checked={allSelected}
                          disabled={deletableRows.length === 0}
                          onChange={toggleSelectAll}
                          aria-label="Select all deleted records on this page"
                        />,
                        (item) =>
                          item.status === 'deleted' ? (
                            <input
                              type="checkbox"
                              checked={selectedIds.has(item._id)}
                              onChange={() => toggleSelectOne(item._id)}
                              aria-label={`Select ${item.recordName || item.recordId}`}
                            />
                          ) : null,
                      ],
                    ]
                  : []),
                [
                  'Item',
                  (item) => (
                    <>
                      <strong>{item.recordName || '—'}</strong>
                      {item.recordRef && <div className="fbb-sub">{item.recordRef}</div>}
                    </>
                  ),
                ],
                [
                  'Type / Module',
                  (item) => (
                    <>
                      <span>{TYPE_LABELS[item.recordType] || item.recordType}</span>
                      <div className="fbb-sub" style={{ textTransform: 'capitalize' }}>{item.module}</div>
                    </>
                  ),
                ],
                [
                  'Deleted By',
                  (item) => <span>{item.deletedBy?.name || item.deletedBy?.email || '—'}</span>,
                ],
                [
                  'Deleted Date',
                  (item) => <span style={{ whiteSpace: 'nowrap', fontSize: 12.5 }}>{formatDateTime(item.deletedAt)}</span>,
                ],
                [
                  'Reason',
                  (item) => (
                    <div style={{ maxWidth: 240, fontSize: 12.5, color: '#475569' }}>
                      {item.deleteReason || '—'}
                    </div>
                  ),
                ],
                [
                  'Approved By',
                  (item) => (
                    <span>
                      {item.soleSuperAdmin
                        ? 'Sole Super Admin – no second approver'
                        : (item.approvedBy?.name || item.approvedBy?.email || '—')}
                    </span>
                  ),
                ],
                [
                  'Status',
                  (item) => <Badge tone={statusTone(item.status)}>{statusLabel(item.status)}</Badge>,
                ],
                [
                  'Actions',
                  (item) =>
                    item.status === 'deleted' ? (
                      <div className="fbb-row-actions">
                        <Btn primary onClick={() => openModal('restore', item)}>Restore</Btn>
                        {isSuperAdmin && (
                          <Btn
                            style={{ color: '#b91c1c', borderColor: '#fca5a5' }}
                            onClick={() => openModal('permanent', item)}
                          >
                            Permanent Delete
                          </Btn>
                        )}
                      </div>
                    ) : (
                      <span className="fbb-muted">—</span>
                    ),
                ],
              ]}
            />

            <PageControls
              meta={{ page, limit: 20, total }}
              onPage={(next) => setPage(next)}
            />
          </>
        )}
      </section>

      {actionModal && (
        <ModalPortal
          className="admin-modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={
            actionModal.mode === 'restore'
              ? 'Restore Record'
              : actionModal.mode === 'bulk_permanent'
                ? 'Permanently Delete Selected Records'
                : 'Permanently Delete Record'
          }
        >
          <form
            onSubmit={handleConfirmAction}
            className="fbb-ws"
            style={{
              background: '#fff',
              borderRadius: 16,
              width: 'min(480px, 95vw)',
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
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                {actionModal.mode === 'restore'
                  ? 'Restore Record'
                  : actionModal.mode === 'bulk_permanent'
                    ? `Permanently Delete ${actionModal.items?.length || 0} Record(s)`
                    : 'Permanently Delete Record'}
              </h3>
              <Btn onClick={() => setActionModal(null)} aria-label="Close modal">✕</Btn>
            </div>

            <div style={{ padding: 20, overflowY: 'auto', display: 'grid', gap: 14 }}>
              <p style={{ margin: 0, fontSize: 13, color: '#475569', lineHeight: 1.5 }}>
                {actionModal.mode === 'restore'
                  ? `Restore "${actionModal.item.recordName}" back to ${actionModal.item.module}? Duplicate codes, slugs, SKUs, phones, or emails will block restore.`
                  : actionModal.mode === 'bulk_permanent'
                    ? `Permanently delete ${actionModal.items?.length || 0} selected record(s)? This cannot be undone and any record linked to orders, payments, ledgers, payouts, or invoices will be blocked.`
                    : `Permanently delete "${actionModal.item.recordName}"? This cannot be undone and is blocked if linked to orders, payments, ledgers, payouts, or invoices.`}
              </p>

              {modalError && <p role="alert" className="fbb-error" style={{ margin: 0 }}>{modalError}</p>}

              <label className="fbb-field">
                <span className="fbb-field-label">
                  Reason {actionModal.mode !== 'restore' ? '(required, 5–500 chars)' : '(optional unless approval is enabled)'}
                </span>
                <textarea
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  required={actionModal.mode !== 'restore'}
                  minLength={actionModal.mode !== 'restore' ? 5 : undefined}
                  maxLength={500}
                  placeholder="Enter reason..."
                />
              </label>

              {actionModal.mode !== 'restore' && (
                <label className="fbb-field">
                  <span className="fbb-field-label">
                    Type <code>DELETE</code> to confirm (required for Sole Super Admin)
                  </span>
                  <input
                    type="text"
                    value={confirmText}
                    onChange={(e) => setConfirmText(e.target.value)}
                    placeholder="DELETE"
                  />
                </label>
              )}
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 8,
                padding: '12px 20px',
                borderTop: '1px solid #e2e8f0',
                background: '#f8fafc',
              }}
            >
              <Btn onClick={() => setActionModal(null)}>Cancel</Btn>
              <button
                type="submit"
                disabled={submitting}
                className={`fbb-btn${actionModal.mode === 'restore' ? ' is-primary' : ''}`}
                style={
                  actionModal.mode !== 'restore'
                    ? { background: '#dc2626', borderColor: '#dc2626', color: '#fff' }
                    : undefined
                }
              >
                {submitting
                  ? 'Processing...'
                  : actionModal.mode === 'restore'
                    ? 'Confirm Restore'
                    : actionModal.mode === 'bulk_permanent'
                      ? `Permanently Delete (${actionModal.items?.length || 0})`
                      : 'Permanently Delete'}
              </button>
            </div>
          </form>
        </ModalPortal>
      )}
    </div>
  );
}
