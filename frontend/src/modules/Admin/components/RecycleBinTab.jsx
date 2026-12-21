import React, { useCallback, useEffect, useState } from 'react';
import { adminGet, adminPost } from '../../../utils/adminApi';
import { formatDateTime } from '../../../utils/dateFormat';
import DateInput from '../../../components/DateInput';
import { downloadAdminFile, exportErrorText } from './ModuleReports';
import { useAdmin } from '../context/AdminContext';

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
};

const statusBadgeClass = (status) => {
  if (status === 'restored') return 'bg-emerald-100 text-emerald-800';
  if (status === 'permanently_deleted') return 'bg-slate-200 text-slate-700';
  return 'bg-amber-100 text-amber-800';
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
  const { adminUser } = useAdmin() || {};
  const isSuperAdmin = adminUser?.role === 'superAdmin';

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

  // Downloads what the filters show (the server limits it to modules this admin may view).
  const downloadExcel = async () => {
    if (exporting) return;
    if (fromDate && toDate && fromDate > toDate) { setNotice({ ok: false, text: '"From" date cannot be after "To" date.' }); return; }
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

  // Action modal state (restore or permanent delete)
  const [actionModal, setActionModal] = useState(null); // { mode: 'restore'|'permanent', item }
  const [reason, setReason] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState('');

  useEffect(() => {
    if (fixedModule) setModuleFilter(fixedModule);
  }, [fixedModule]);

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
    } catch (err) {
      setNotice({ ok: false, text: err?.message || 'Failed to load Recycle Bin items.' });
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter, moduleFilter, search, fromDate, toDate]);

  useEffect(() => {
    load();
  }, [load]);

  const openModal = (mode, item) => {
    setActionModal({ mode, item });
    setReason('');
    setConfirmText('');
    setModalError('');
  };

  const handleConfirmAction = async (e) => {
    e.preventDefault();
    if (!actionModal?.item) return;
    const { mode, item } = actionModal;
    setSubmitting(true);
    setModalError('');
    try {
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

  const totalPages = Math.max(1, Math.ceil(total / 20));

  return (
    <div className={embedded ? 'mt-4 space-y-4' : 'space-y-4'}>
      {!embedded && (
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-xl font-semibold text-slate-900">Recycle Bin</h2>
            <p className="text-sm text-slate-500">
              Soft-deleted records are retained indefinitely. Restore records or permanently delete them (Super Admin only).
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="inline-flex w-fit items-center rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700 whitespace-nowrap">
              {total} {total === 1 ? 'record' : 'records'}
            </span>
            <button
              type="button"
              onClick={downloadExcel}
              disabled={exporting || loading}
              aria-busy={exporting}
              className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              {exporting ? 'Preparing…' : 'Download Excel'}
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div
          className={`flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm ${
            notice.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <span className="break-words">{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-xs font-semibold underline shrink-0">
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-5">
        {!fixedModule && (
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Module</label>
            <select
              value={moduleFilter}
              onChange={(e) => { setModuleFilter(e.target.value); setPage(1); }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800"
            >
              {MODULE_OPTIONS.map(([val, label]) => (
                <option key={val} value={val}>{label}</option>
              ))}
            </select>
          </div>
        )}
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-600">Status</label>
          <select
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800"
          >
            {STATUS_OPTIONS.map(([val, label]) => (
              <option key={val} value={val}>{label}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-600">Search</label>
          <input
            type="text"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Name, code, reason..."
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-800"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-600">From Date</label>
          <DateInput value={fromDate} onChange={(val) => { setFromDate(val); setPage(1); }} />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-600">To Date</label>
          <DateInput value={toDate} onChange={(val) => { setToDate(val); setPage(1); }} />
        </div>
      </div>

      {loading ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Loading Recycle Bin...
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          No records found in Recycle Bin for the selected filters.
        </div>
      ) : (
        <>
          {/* Mobile card layout */}
          <div className="space-y-3 md:hidden">
            {rows.map((item) => (
              <div key={item._id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 break-words">{item.recordName || '—'}</div>
                    <div className="text-xs text-slate-500 break-words">
                      {TYPE_LABELS[item.recordType] || item.recordType} · {item.module}
                    </div>
                  </div>
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${statusBadgeClass(item.status)}`}>
                    {statusLabel(item.status)}
                  </span>
                </div>
                <div className="text-xs text-slate-600 space-y-1">
                  <div><span className="font-medium">Deleted by:</span> {item.deletedBy?.name || item.deletedBy?.email || '—'}</div>
                  <div><span className="font-medium">Deleted on:</span> {formatDateTime(item.deletedAt)}</div>
                  <div><span className="font-medium">Approved by:</span> {item.soleSuperAdmin ? 'Sole Super Admin – no second approver' : (item.approvedBy?.name || item.approvedBy?.email || '—')}</div>
                  <div className="break-words"><span className="font-medium">Reason:</span> {item.deleteReason || '—'}</div>
                </div>
                {item.status === 'deleted' && (
                  <div className="flex flex-wrap gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => openModal('restore', item)}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      Restore
                    </button>
                    {isSuperAdmin && (
                      <button
                        type="button"
                        onClick={() => openModal('permanent', item)}
                        className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
                      >
                        Permanent Delete
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Desktop table */}
          <div className="hidden md:block overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-600">
                <tr>
                  <th className="px-4 py-3 min-w-[180px]">Item</th>
                  <th className="px-4 py-3 min-w-[130px]">Type / Module</th>
                  <th className="px-4 py-3 min-w-[140px]">Deleted By</th>
                  <th className="px-4 py-3 min-w-[165px]">Deleted Date</th>
                  <th className="px-4 py-3 min-w-[180px]">Reason</th>
                  <th className="px-4 py-3 min-w-[150px]">Approved By</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((item) => (
                  <tr key={item._id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 align-top">
                      <div className="font-medium text-slate-900 break-words">{item.recordName || '—'}</div>
                      {item.recordRef && <div className="text-xs text-slate-500 break-words">{item.recordRef}</div>}
                    </td>
                    <td className="px-4 py-3 align-top text-slate-700">
                      <div>{TYPE_LABELS[item.recordType] || item.recordType}</div>
                      <div className="text-xs text-slate-500 capitalize">{item.module}</div>
                    </td>
                    <td className="px-4 py-3 align-top text-slate-700">
                      {item.deletedBy?.name || item.deletedBy?.email || '—'}
                    </td>
                    <td className="px-4 py-3 align-top text-slate-700 whitespace-nowrap">
                      {formatDateTime(item.deletedAt)}
                    </td>
                    <td className="px-4 py-3 align-top text-slate-700 break-words max-w-xs">
                      {item.deleteReason || '—'}
                    </td>
                    <td className="px-4 py-3 align-top text-slate-700 break-words">
                      {item.soleSuperAdmin
                        ? 'Sole Super Admin – no second approver'
                        : (item.approvedBy?.name || item.approvedBy?.email || '—')}
                    </td>
                    <td className="px-4 py-3 align-top">
                      <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap ${statusBadgeClass(item.status)}`}>
                        {statusLabel(item.status)}
                      </span>
                    </td>
                    <td className="px-4 py-3 align-top text-right">
                      {item.status === 'deleted' ? (
                        <div className="inline-flex flex-wrap justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => openModal('restore', item)}
                            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap"
                          >
                            Restore
                          </button>
                          {isSuperAdmin && (
                            <button
                              type="button"
                              onClick={() => openModal('permanent', item)}
                              className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 whitespace-nowrap"
                            >
                              Permanent Delete
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between text-sm text-slate-600">
              <span>Page {page} of {totalPages}</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {actionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleConfirmAction}
            className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-xl bg-white p-5 shadow-xl space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-lg font-semibold text-slate-900">
                {actionModal.mode === 'restore' ? 'Restore Record' : 'Permanently Delete Record'}
              </h3>
              <button
                type="button"
                onClick={() => setActionModal(null)}
                className="rounded px-2 py-1 text-sm text-slate-500 hover:bg-slate-100"
              >
                ✕
              </button>
            </div>

            <p className="text-sm text-slate-600 break-words">
              {actionModal.mode === 'restore'
                ? `Restore "${actionModal.item.recordName}" back to ${actionModal.item.module}? Duplicate codes, slugs, SKUs, phones, or emails will block restore.`
                : `Permanently delete "${actionModal.item.recordName}"? This cannot be undone and is blocked if linked to orders, payments, ledgers, payouts, or invoices.`}
            </p>

            {modalError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 break-words">
                {modalError}
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Reason {actionModal.mode === 'permanent' ? '(required, 5–500 chars)' : '(optional unless approval is enabled)'}
              </label>
              <textarea
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                required={actionModal.mode === 'permanent'}
                minLength={actionModal.mode === 'permanent' ? 5 : undefined}
                maxLength={500}
                placeholder="Enter reason..."
                className="w-full rounded-lg border border-slate-300 p-2.5 text-sm"
              />
            </div>

            {actionModal.mode === 'permanent' && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  Type <code className="rounded bg-slate-100 px-1">DELETE</code> to confirm (required for Sole Super Admin)
                </label>
                <input
                  type="text"
                  value={confirmText}
                  onChange={(e) => setConfirmText(e.target.value)}
                  placeholder="DELETE"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setActionModal(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className={`rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 ${
                  actionModal.mode === 'restore' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                {submitting ? 'Processing...' : actionModal.mode === 'restore' ? 'Confirm Restore' : 'Permanently Delete'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
