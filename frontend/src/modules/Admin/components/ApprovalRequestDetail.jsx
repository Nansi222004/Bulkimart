import React, { useState } from 'react';
import { useAdmin } from '../context/AdminContext';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { adminPost } from '../../../utils/adminApi';
import { Badge, Btn, Refused, useLoad, when, who } from './accessUi';

// One approval request: its steps in order (who may approve each, who did, when and why), comments on each step,
// and the actions this viewer may take. Backend: GET /api/admin/approvals/:id (getApprovalRequestDetail).

export const OP_LABEL = {
  customer_refund: 'Customer Refund',
  cod_settlement: 'Manual COD Settlement',
  refund_recovery: 'Payment Refund Recovery',
  seller_payout: 'Seller Payout',
  rider_payout: 'Rider Payout',
  financial_adjustment: 'Financial Adjustment',
  sensitive_export: 'Sensitive Export',
  record_delete: 'Record Delete',
  record_restore: 'Record Restore',
  record_permanent_delete: 'Permanent Delete',
  vehicle_config_change: 'Vehicle / Price Change',
  vehicle_version_restore: 'Vehicle Version Restore',
  compliance_blocking_change: 'Document Blocking',
};

export const STATUS_TONE = {
  draft: '',
  submitted: 'is-info',
  pending_approval: 'is-warn',
  approved: 'is-info',
  rejected: 'is-bad',
  executing: 'is-info',
  executed: 'is-good',
  execution_failed: 'is-bad',
  needs_review: 'is-bad',
  cancelled: 'is-bad',
};

const LEVEL_TONE = { pending: 'is-warn', approved: 'is-good', rejected: 'is-bad', overridden: 'is-info', skipped: '', escalated: 'is-warn' };
const LEVEL_TEXT = { pending: 'Waiting', approved: 'Approved', rejected: 'Rejected', overridden: 'Overridden by Super Admin', skipped: 'Skipped', escalated: 'Moved up (no answer in time)' };
const STEP_ACTION_TEXT = { approved: 'Approved', rejected: 'Rejected', overridden: 'Overridden', escalated: 'Moved up', reassigned: 'Approvers changed', reminded: 'Reminder sent' };

export const statusText = (s) => (s === 'needs_review' ? 'needs review' : String(s || '').replace(/_/g, ' '));
const money = (v) => (v == null ? '—' : `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** Who may approve a step, in words. Works with populated (detail) and plain (list) team/role ids. */
export const approverText = (level) => {
  if (!level) return '';
  if (level.legacyPermission) return 'Anyone with the approval permission';
  if (level.approverType === 'team') return `Team: ${level.teamId?.name || 'approval team'}`;
  if (level.approverType === 'role') return `Role: ${level.roleId?.name || 'staff role'}`;
  if (level.approverType === 'requester_manager') return "Requester's manager";
  return 'Super Admin';
};

/** Short "where is it" text for a list row. */
export const stepText = (r) => {
  const levels = r?.levels || [];
  if (!levels.length) return null;
  if (r.chainSnapshot?.configured === false) return r.status === 'pending_approval' ? { main: 'Single approval', sub: approverText(levels[0]) } : null;
  if (r.status !== 'pending_approval') return { main: `${levels.length} step${levels.length === 1 ? '' : 's'}`, sub: '' };
  const i = Math.min(r.currentLevel || 0, levels.length - 1);
  return { main: `Step ${i + 1} of ${levels.length}: ${levels[i].name}`, sub: approverText(levels[i]) };
};

function Step({ level, index, total, current, pending }) {
  const people = (level.eligibleAdminIds || []).filter((p) => p && typeof p === 'object');
  const waiting = pending && index === current && level.status === 'pending';
  const notYet = pending && index > current && level.status === 'pending';
  return (
    <li style={{ border: `1px solid ${waiting ? '#f59e0b' : '#e2e8f0'}`, borderRadius: 10, padding: 10, background: notYet ? '#f8fafc' : '#fff', display: 'grid', gap: 6 }} aria-label={`Step ${index + 1}`}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong>Step {index + 1} of {total}: {level.name}</strong>
        <Badge tone={notYet ? '' : LEVEL_TONE[level.status] || ''}>{notYet ? 'Not reached yet' : LEVEL_TEXT[level.status] || level.status}</Badge>
        {level.minAmount > 0 && <span className="fbb-sub">Only for {money(level.minAmount)} and above</span>}
      </div>
      <div className="fbb-sub">
        {approverText(level)}
        {people.length > 0 && level.approverType !== 'super_admin' && !level.legacyPermission && ` — ${people.slice(0, 5).map((p) => p.name || p.email).join(', ')}${people.length > 5 ? ` and ${people.length - 5} more` : ''}`}
      </div>
      {level.decidedBy && (
        <div style={{ fontSize: 13 }}>
          {LEVEL_TEXT[level.status] || level.status} by <strong>{who(level.decidedBy)}</strong> on {when(level.decidedAt)}
          {level.decisionReason ? <div className="fbb-sub">“{level.decisionReason}”</div> : null}
        </div>
      )}
      {waiting && (level.escalateAt || level.nextReminderAt) && (
        <div className="fbb-sub">
          Waiting since {when(level.activeSince)}
          {level.escalateAt ? ` · moves up if not answered by ${when(level.escalateAt)}` : ''}
        </div>
      )}
      {(level.comments || []).length > 0 && (
        <div style={{ display: 'grid', gap: 4, borderTop: '1px dashed #e2e8f0', paddingTop: 6 }}>
          {level.comments.map((c, i) => (
            <div key={i} style={{ fontSize: 13 }}>
              <strong>{c.by?.name || 'Staff'}</strong> <span className="fbb-sub">{when(c.at)}</span>
              <div>{c.text}</div>
            </div>
          ))}
        </div>
      )}
      {(level.history || []).some((h) => ['escalated', 'reassigned', 'overridden'].includes(h.action)) && (
        <div className="fbb-sub" style={{ display: 'grid', gap: 2 }}>
          {level.history.filter((h) => ['escalated', 'reassigned', 'overridden'].includes(h.action)).map((h, i) => (
            <span key={i}>{STEP_ACTION_TEXT[h.action] || h.action} · {when(h.at)}{h.by?.name ? ` · ${h.by.name}` : ''}{h.reason ? ` · ${h.reason}` : ''}</span>
          ))}
        </div>
      )}
    </li>
  );
}

export default function ApprovalRequestDetail({ requestId, onClose, onChanged, onApprove, onReject }) {
  const ui = useFeedback();
  const { triggerToast } = useAdmin();
  const detail = useLoad(requestId ? `/approvals/${requestId}` : null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const r = detail.data;

  const refresh = async () => { await detail.reload(); await onChanged?.(); };

  const addComment = async () => {
    const text = comment.trim();
    if (!text) { triggerToast('Write a comment first', { type: 'error' }); return; }
    setBusy(true);
    try {
      await adminPost(`/approvals/${requestId}/comments`, { text });
      setComment('');
      triggerToast('Comment added');
      await detail.reload();
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const post = (path, body, success) => async () => {
    try {
      const res = await adminPost(path, body);
      triggerToast(res.message || success);
      await refresh();
      return true;
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
      await refresh();
      return false;
    }
  };

  const override = () => ui.collect(`Approve ${r.requestNo} now and skip the remaining steps. The action runs straight away and the reason is saved in the audit log.`, {
    title: 'Override approval chain',
    inputLabel: 'Override reason (at least 5 characters)',
    required: true,
    destructive: true,
    confirmLabel: 'Override and run',
    action: (reason) => post(`/approvals/${requestId}/override`, { reason }, 'Overridden and executed')(),
  });

  const resolve = (action) => ui.collect(action === 'rerun'
    ? `Run ${r.requestNo} again. Only do this after checking that the first attempt did not go through, or money may move twice.`
    : `Mark ${r.requestNo} as done. Use this when you have checked that the action did go through.`, {
    title: action === 'rerun' ? 'Run the action again' : 'Mark as done',
    inputLabel: 'What you checked (at least 5 characters)',
    required: true,
    destructive: action === 'rerun',
    confirmLabel: action === 'rerun' ? 'Run again' : 'Mark as done',
    action: (reason) => post(`/approvals/${requestId}/resolve-review`, { action, reason }, 'Review resolved')(),
  });

  if (!requestId) return null;
  const p = r?.permissions || {};
  const levels = r?.levels || [];
  const pending = r?.status === 'pending_approval';

  return (
    <section className="fbb-card" style={{ background: '#f8fafc', display: 'grid', gap: 12, marginBottom: 14 }} aria-label="Approval request detail">
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, fontSize: 16 }}>{r ? `${r.requestNo} · ${OP_LABEL[r.operation] || r.operation}` : 'Loading request…'}</h3>
        {r && <Badge tone={STATUS_TONE[r.status] || ''}>{statusText(r.status)}</Badge>}
        <span style={{ flex: 1 }} />
        <Btn onClick={onClose}>Close</Btn>
      </div>
      <Refused error={detail.error} />
      {r && (
        <>
          <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', fontSize: 13 }}>
            <div><div className="fbb-sub">Record</div>{r.recordName || r.recordRef || r.recordId || '—'}{r.recordType ? <div className="fbb-sub">{r.recordType.replace(/_/g, ' ')}</div> : null}</div>
            {r.amount != null && <div><div className="fbb-sub">Amount</div>{money(r.amount)}</div>}
            <div><div className="fbb-sub">Requested by</div>{who(r.requestedBy)}<div className="fbb-sub">{when(r.submittedAt || r.createdAt)}</div></div>
            <div><div className="fbb-sub">Reason</div>{r.reason || '—'}</div>
          </div>

          {r.status === 'needs_review' && (
            <p role="alert" style={{ margin: 0, padding: 10, borderRadius: 8, background: '#fef3f2', color: '#b42318', fontSize: 13 }}>
              This action failed partway and is not safe to simply retry. {r.needsReviewReason || r.executionError}
            </p>
          )}
          {r.status !== 'needs_review' && r.executionError && <p className="fbb-sub" style={{ color: '#b42318', margin: 0 }}>Error: {r.executionError}</p>}

          {levels.length > 0 ? (
            <div style={{ display: 'grid', gap: 6 }}>
              <strong style={{ fontSize: 13 }}>Approval steps</strong>
              <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}>
                {levels.map((level, i) => <Step key={level.key || i} level={level} index={i} total={levels.length} current={r.currentLevel || 0} pending={pending} />)}
              </ol>
            </div>
          ) : (
            <p className="fbb-sub" style={{ margin: 0 }}>{r.status === 'draft' ? 'Not submitted yet.' : 'Single approval (made before approval steps were added).'}</p>
          )}

          {(r.history || []).length > 0 && (
            <details>
              <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>Full activity ({r.history.length})</summary>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18, display: 'grid', gap: 3, fontSize: 13 }}>
                {r.history.map((h, i) => <li key={i}>{statusText(h.status)} · {when(h.at)} · {h.by?.name || '—'}{h.note ? ` · ${h.note}` : ''}</li>)}
              </ul>
            </details>
          )}

          {p.canComment && (
            <div style={{ display: 'grid', gap: 6 }}>
              <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
                Add a comment{levels.length ? ` to step ${(r.currentLevel || 0) + 1}` : ''}
                <textarea className="fbb-input" rows={2} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} disabled={busy} placeholder="Ask a question or add a note for the other approvers" />
              </label>
              <div><Btn onClick={addComment} disabled={busy || !comment.trim()}>Add comment</Btn></div>
            </div>
          )}

          {(p.canApprove || p.canReject || p.canOverride || p.canResolveReview) && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', borderTop: '1px solid #e2e8f0', paddingTop: 10 }}>
              {p.canApprove && <Btn primary onClick={() => onApprove?.(r)}>Approve</Btn>}
              {p.canReject && <Btn onClick={() => onReject?.(r)}>Reject</Btn>}
              {p.canOverride && <Btn onClick={override}>Override (Super Admin)</Btn>}
              {p.canResolveReview && <Btn primary onClick={() => resolve('mark_done')}>Mark as done</Btn>}
              {p.canResolveReview && <Btn onClick={() => resolve('rerun')}>Run again</Btn>}
            </div>
          )}
        </>
      )}
    </section>
  );
}
