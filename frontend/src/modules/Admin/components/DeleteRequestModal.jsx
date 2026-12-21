import React, { useCallback, useEffect, useState } from 'react';
import ModalPortal from '../../../components/ModalPortal';
import { adminGet, adminPost, qs } from '../../../utils/adminApi';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { Btn } from './accessUi';
import './FbbTab.css';

/**
 * Loads open `record_delete` request IDs for a module/recordType so admin lists can display
 * "Delete request pending" without N+1 requests.
 */
export function usePendingDeleteIds(moduleKey, recordType) {
  const [pendingMap, setPendingMap] = useState(() => new Map());
  const reload = useCallback(async () => {
    if (!moduleKey && !recordType) return;
    try {
      const res = await adminGet(`/approvals/pending-records${qs({ module: moduleKey, recordType })}`);
      const map = new Map();
      for (const row of res.data || []) {
        if (row.recordId) map.set(String(row.recordId), row);
      }
      setPendingMap(map);
    } catch {
      /* non-fatal badge lookup */
    }
  }, [moduleKey, recordType]);
  useEffect(() => { reload(); }, [reload]);
  return { pendingMap, isPending: (id) => pendingMap.has(String(id)), reload };
}

export function PendingDeleteBadge({ title = 'Delete request awaiting Super Admin approval' }) {
  return (
    <span
      title={title}
      className="sa-status-pill"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        padding: '2px 8px',
        borderRadius: 999,
        fontSize: 11,
        fontWeight: 700,
        whiteSpace: 'nowrap',
        flexShrink: 0,
        background: '#fef3c7',
        color: '#92400e',
        border: '1px solid #fde68a',
      }}
    >
      Delete request pending
    </span>
  );
}

/**
 * Reusable delete-approval modal for all 14 admin-deletable record types.
 *  - Sole active genuine Super Admin: reason + typed "DELETE" confirmation → calls onDirectDelete({ reason, confirmText }).
 *  - All other cases (staff, Deputy Super Admin, or 2+ Super Admins): submits a `record_delete` ApprovalRequest.
 *  - Never uses window.alert / window.confirm / window.prompt.
 */
export default function DeleteRequestModal({
  open,
  recordType,
  recordId,
  recordLabel,
  moduleKey,
  onClose,
  onDirectDelete,
  onRequested,
}) {
  const ui = useFeedback();
  const [policy, setPolicy] = useState(null);
  const [loading, setLoading] = useState(false);
  const [reason, setReason] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setReason('');
    setConfirmText('');
    setError('');
    setLoading(true);
    adminGet('/approvals/policy')
      .then((res) => setPolicy(res.data || null))
      .catch(() => setPolicy(null))
      .finally(() => setLoading(false));
  }, [open]);

  if (!open) return null;

  const moduleRequiresApproval = (() => {
    if (!policy) return true;
    if (policy.enabled === false) return false;
    const modVal = moduleKey && policy.moduleRules?.[moduleKey]?.record_delete;
    if (typeof modVal === 'boolean') return modVal;
    return policy.rules?.record_delete?.required !== false;
  })();

  const soleSuperAdminDirect = Boolean(moduleRequiresApproval && policy?.canDirectDeleteAsSoleSuperAdmin);
  const directPolicyOff = Boolean(policy && !moduleRequiresApproval);
  const canProceedDirect = soleSuperAdminDirect || directPolicyOff;

  const submit = async (e) => {
    e?.preventDefault?.();
    const cleanReason = reason.trim();
    if (!directPolicyOff && cleanReason.length < 5) {
      setError('Enter a reason of at least 5 characters.');
      return;
    }
    if (soleSuperAdminDirect && confirmText.trim() !== 'DELETE') {
      setError('Type DELETE in capitals to confirm direct deletion.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (canProceedDirect) {
        await onDirectDelete({ reason: cleanReason, confirmText: soleSuperAdminDirect ? 'DELETE' : undefined });
        onClose?.();
      } else {
        const res = await adminPost('/approvals', {
          operation: 'record_delete',
          recordType,
          recordId,
          reason: cleanReason,
          submit: true,
        });
        ui.notify(res.message || 'Delete request submitted for Super Admin approval.');
        onRequested?.(res.data);
        onClose?.();
      }
    } catch (err) {
      setError(err.message || 'Request failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalPortal className="admin-modal-overlay" onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onClose?.(); }}>
      <div className="admin-modal-sheet fbb-ws" style={{ maxWidth: 480, width: '100%', padding: 20 }}>
        <div className="admin-modal-header" style={{ marginBottom: 12, paddingBottom: 10, borderBottom: '1px solid #e2e8f0' }}>
          <h3 className="admin-modal-title" style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#0f172a' }}>
            {canProceedDirect ? 'Confirm Delete' : 'Request Super Admin Delete Approval'}
          </h3>
          <button type="button" className="admin-modal-close" onClick={onClose} disabled={busy} aria-label="Close">✕</button>
        </div>

        <form onSubmit={submit} style={{ display: 'grid', gap: 14 }}>
          <div style={{ fontSize: 13, color: '#334155' }}>
            Record: <strong>{recordLabel || recordId}</strong>
          </div>

          {loading ? (
            <div style={{ fontSize: 13, color: '#64748b' }}>Checking approval policy…</div>
          ) : soleSuperAdminDirect ? (
            <div style={{ padding: 10, borderRadius: 8, background: '#fffbeb', border: '1px solid #fde68a', fontSize: 12.5, color: '#92400e' }}>
              <strong>Sole Super Admin – no second approver.</strong> Because you are the only active Super Admin, you may delete directly after giving a reason and typing <strong>DELETE</strong>. This will be recorded in the audit log.
            </div>
          ) : directPolicyOff ? (
            <div style={{ padding: 10, borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0', fontSize: 12.5, color: '#475569' }}>
              Delete approval is currently turned off for this module. Confirm to delete this record.
            </div>
          ) : (
            <div style={{ padding: 10, borderRadius: 8, background: '#eff6ff', border: '1px solid #bfdbfe', fontSize: 12.5, color: '#1e40af' }}>
              Deleting this record requires approval from a genuine Super Admin.
              {policy?.activeSuperAdminCount > 1 && ' Because multiple Super Admins exist, another Super Admin must approve your request.'}
            </div>
          )}

          <label className="fbb-field">
            <span className="fbb-field-label">
              Reason for deletion {directPolicyOff ? '(optional)' : '(required, min 5 characters)'}
            </span>
            <textarea
              className="fbb-input"
              rows={3}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Explain why this record should be deleted…"
              disabled={busy || loading}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                resize: 'vertical',
                padding: '10px 12px',
                borderRadius: 9,
                border: '1px solid #cbd5e1',
                fontSize: 13.5,
                fontFamily: 'inherit',
                lineHeight: 1.45,
              }}
            />
          </label>

          {soleSuperAdminDirect && (
            <label className="fbb-field">
              <span className="fbb-field-label" style={{ color: '#991b1b' }}>
                Type DELETE to confirm
              </span>
              <input
                className="fbb-input"
                type="text"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder="DELETE"
                autoComplete="off"
                disabled={busy || loading}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '9px 12px',
                  borderRadius: 9,
                  border: '1px solid #cbd5e1',
                  fontSize: 13.5,
                  fontFamily: 'inherit',
                }}
              />
            </label>
          )}

          {error && (
            <div role="alert" className="fbb-error" style={{ margin: 0 }}>
              {error}
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap', paddingTop: 12, borderTop: '1px solid #eef2f7' }}>
            <Btn type="button" onClick={onClose} disabled={busy}>Cancel</Btn>
            <button
              type="submit"
              disabled={busy || loading}
              className="fbb-btn"
              style={{
                borderColor: canProceedDirect ? '#dc2626' : '#08b9e8',
                background: canProceedDirect ? '#dc2626' : '#08b9e8',
                color: '#fff',
              }}
            >
              {busy ? 'Please wait…' : canProceedDirect ? 'Confirm Delete' : 'Submit Delete Request'}
            </button>
          </div>
        </form>
      </div>
    </ModalPortal>
  );
}
