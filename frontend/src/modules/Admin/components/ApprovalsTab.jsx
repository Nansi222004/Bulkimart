import React, { useState } from 'react';
import { useAdmin } from '../context/AdminContext';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { adminGetBlob, adminPost, qs } from '../../../utils/adminApi';
import { Badge, Btn, CardHead, Refused, Table, useLoad, when, who } from './accessUi';
import ApprovalRequestDetail, { OP_LABEL, STATUS_TONE, statusText, stepText } from './ApprovalRequestDetail';
import ApprovalTaskMonitor from './ApprovalTaskMonitor';
import { useAdminAccess } from '../context/AdminAccessContext';
import { canDo } from '../utils/adminAccess';
import './FbbTab.css';

const RECORD_OPS = new Set(['record_delete', 'record_restore', 'record_permanent_delete']);

const money = (v) => (v == null ? '—' : `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

function NewApprovalForm({ onDone, onCancel }) {
  const { triggerToast } = useAdmin();
  const [operation, setOperation] = useState('customer_refund');
  const [recordId, setRecordId] = useState('');
  const [reason, setReason] = useState('');
  const [transactionRef, setTransactionRef] = useState('');
  const [exportType, setExportType] = useState('reports');
  const [reportName, setReportName] = useState('overview');
  const [adjDirection, setAdjDirection] = useState('credit');
  const [adjBucket, setAdjBucket] = useState('eligible');
  const [adjAmount, setAdjAmount] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (submitNow) => {
    if (submitNow && reason.trim().length < 5) {
      triggerToast('Enter a reason (at least 5 characters) before submitting', { type: 'error' });
      return;
    }
    setBusy(true);
    try {
      const payload = {};
      if (operation === 'seller_payout' || operation === 'rider_payout') {
        payload.transactionRef = transactionRef.trim();
        payload.reason = reason.trim();
        payload.verified = true;
      } else if (operation === 'financial_adjustment') {
        payload.sellerId = recordId.trim();
        payload.direction = adjDirection;
        payload.bucket = adjBucket;
        payload.amount = Number(adjAmount);
        payload.description = reason.trim();
      } else if (operation === 'sensitive_export') {
        payload.exportType = exportType;
        if (exportType === 'reports') payload.report = reportName;
      } else if (operation === 'cod_settlement') {
        payload.note = reason.trim();
      }
      const res = await adminPost('/approvals', {
        operation,
        recordId: operation === 'sensitive_export' ? undefined : recordId.trim(),
        reason: reason.trim(),
        payload,
        submit: submitNow,
      });
      triggerToast(res.message || (submitNow ? 'Submitted for approval' : 'Draft saved'));
      onDone();
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'grid', gap: 12, padding: 16, border: '1px solid #e2e8f0', borderRadius: 12, background: '#f8fafc', marginBottom: 14 }}>
      <strong>New Maker-Checker Approval Request</strong>
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
        <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
          Operation
          <select className="fbb-input" value={operation} onChange={(e) => setOperation(e.target.value)} disabled={busy}>
            <option value="customer_refund">Customer Refund (Return ID)</option>
            <option value="cod_settlement">Manual COD Refund Settlement (Return ID)</option>
            <option value="seller_payout">Seller Payout Settlement (Payout ID)</option>
            <option value="rider_payout">Rider Payout Settlement (Delivery Payout ID)</option>
            <option value="financial_adjustment">Seller Financial Adjustment (Seller ID)</option>
            <option value="sensitive_export">Sensitive Data Export</option>
          </select>
        </label>

        {operation !== 'sensitive_export' ? (
          <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
            {operation === 'financial_adjustment' ? 'Seller ID' : 'Target Record ID'}
            <input className="fbb-input" value={recordId} onChange={(e) => setRecordId(e.target.value)} placeholder="24-char record ObjectId" disabled={busy} />
          </label>
        ) : (
          <>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
              Export dataset
              <select className="fbb-input" value={exportType} onChange={(e) => setExportType(e.target.value)} disabled={busy}>
                <option value="reports">Admin Reports CSV</option>
                <option value="delivery_history">Delivery History CSV</option>
                <option value="broadcasts">Broadcasts CSV</option>
              </select>
            </label>
            {exportType === 'reports' && (
              <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
                Report
                <select className="fbb-input" value={reportName} onChange={(e) => setReportName(e.target.value)} disabled={busy}>
                  <option value="overview">Platform Overview</option>
                  <option value="customers">Consumer Users</option>
                  <option value="vendors">General Vendors</option>
                  <option value="delivery">Delivery Fleet</option>
                  <option value="orders">Order Payments</option>
                </select>
              </label>
            )}
          </>
        )}

        {(operation === 'seller_payout' || operation === 'rider_payout') && (
          <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
            Bank Transfer Reference (UTR)
            <input className="fbb-input" value={transactionRef} onChange={(e) => setTransactionRef(e.target.value)} placeholder="e.g. HDFC12345678" disabled={busy} />
          </label>
        )}

        {operation === 'financial_adjustment' && (
          <>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
              Direction
              <select className="fbb-input" value={adjDirection} onChange={(e) => setAdjDirection(e.target.value)} disabled={busy}>
                <option value="credit">Credit (+)</option>
                <option value="debit">Debit (−)</option>
              </select>
            </label>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
              Bucket
              <select className="fbb-input" value={adjBucket} onChange={(e) => setAdjBucket(e.target.value)} disabled={busy}>
                <option value="eligible">Eligible</option>
                <option value="held">Held</option>
              </select>
            </label>
            <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
              Amount (INR)
              <input className="fbb-input" type="number" min="0.01" step="0.01" value={adjAmount} onChange={(e) => setAdjAmount(e.target.value)} disabled={busy} />
            </label>
          </>
        )}
      </div>

      <label style={{ display: 'grid', gap: 4, fontSize: 12, fontWeight: 600 }}>
        Reason / Business Justification
        <input className="fbb-input" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="Why this operation should be approved (min 5 chars to submit)" disabled={busy} />
      </label>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Btn onClick={() => submit(false)} disabled={busy}>Save as Draft</Btn>
        <Btn primary onClick={() => submit(true)} disabled={busy || reason.trim().length < 5}>Submit for Approval</Btn>
        <Btn onClick={onCancel} disabled={busy}>Cancel</Btn>
      </div>
    </div>
  );
}

export default function ApprovalsTab() {
  const ui = useFeedback();
  const { triggerToast } = useAdmin();
  const access = useAdminAccess();
  const canMonitor = canDo(access, 'reports.view');
  const [view, setView] = useState('pending'); // pending | mine | history | monitor
  const [statusFilter, setStatusFilter] = useState('all');
  const [moduleFilter, setModuleFilter] = useState('all');
  const [showNew, setShowNew] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [detailKey, setDetailKey] = useState(0);

  const policy = useLoad('/approvals/policy');
  const pending = useLoad(view === 'pending' ? '/approvals/pending' : null);
  const mine = useLoad(view === 'mine' ? `/approvals/my-requests${qs({ status: statusFilter })}` : null);
  const history = useLoad(view === 'history' ? `/approvals/history${qs({ status: statusFilter, module: moduleFilter })}` : null);

  const reloadCurrent = async () => {
    setShowNew(false);
    setDetailKey((k) => k + 1);
    await Promise.all([pending.reload(), mine.reload(), history.reload()]);
  };

  const submitDraft = (r) => ui.collect(`Submit ${r.requestNo} (${OP_LABEL[r.operation] || r.operation}) for independent approval.`, {
    title: 'Submit approval request',
    inputLabel: 'Reason',
    initialValue: r.reason || '',
    required: true,
    confirmLabel: 'Submit',
    action: async (reason) => {
      try {
        const res = await adminPost(`/approvals/${r._id}/submit`, { reason });
        triggerToast(res.message || 'Submitted');
        await reloadCurrent();
        return true;
      } catch (e) {
        triggerToast(e.message, { type: 'error' });
        return false;
      }
    },
  });

  // A step before the last only moves the request on; the last step (or a single approval) also runs the action.
  const approveReq = (r) => {
    const levels = r.levels || [];
    const cur = r.currentLevel || 0;
    const midStep = levels.length > 1 && cur < levels.length - 1;
    return ui.collect(
    `${OP_LABEL[r.operation] || r.operation} · ${r.recordName || r.recordRef || r.recordId || 'Export'}${r.amount != null ? ` · ${money(r.amount)}` : ''}. Requested by ${who(r.requestedBy)}. Reason: ${r.reason}${midStep ? ` After you approve, it goes to step ${cur + 2}: ${levels[cur + 1].name}.` : ''}`,
    {
      title: midStep ? `Approve step ${cur + 1} of ${levels.length} for ${r.requestNo}?` : `Approve & execute ${r.requestNo}?`,
      inputLabel: 'Approval comment (optional)',
      required: false,
      confirmLabel: midStep ? 'Approve step' : 'Approve & Execute',
      action: async (comment) => {
        try {
          const res = await adminPost(`/approvals/${r._id}/approve`, { reason: comment || '', executeNow: true });
          triggerToast(res.message || 'Approved');
          await reloadCurrent();
          return true;
        } catch (e) {
          triggerToast(e.message, { type: 'error' });
          await reloadCurrent();
          return false;
        }
      },
    },
  );
  };

  const cancelReq = (r) => ui.collect(`Cancel ${r.requestNo} (${OP_LABEL[r.operation] || r.operation})?`, {
    title: 'Cancel request',
    inputLabel: 'Cancellation reason (optional)',
    required: false,
    destructive: true,
    confirmLabel: 'Cancel request',
    action: async (reason) => {
      try {
        const res = await adminPost(`/approvals/${r._id}/cancel`, { reason: reason || 'Cancelled by requester' });
        triggerToast(res.message || 'Request cancelled');
        await reloadCurrent();
        return true;
      } catch (e) {
        triggerToast(e.message, { type: 'error' });
        return false;
      }
    },
  });

  const rejectReq = (r) => ui.collect(`Reject ${r.requestNo} (${OP_LABEL[r.operation] || r.operation}). A rejection reason is required.`, {
    title: 'Reject request',
    inputLabel: 'Rejection reason (required)',
    required: true,
    destructive: true,
    confirmLabel: 'Reject request',
    action: async (reason) => {
      try {
        const res = await adminPost(`/approvals/${r._id}/reject`, { reason });
        triggerToast(res.message || 'Rejected');
        await reloadCurrent();
        return true;
      } catch (e) {
        triggerToast(e.message, { type: 'error' });
        return false;
      }
    },
  });

  const retryExecute = async (r) => {
    try {
      const res = await adminPost(`/approvals/${r._id}/execute`, {});
      triggerToast(res.message || 'Executed');
      await reloadCurrent();
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
      await reloadCurrent();
    }
  };

  const downloadExport = async (r) => {
    try {
      const { blob, filename } = await adminGetBlob(`/approvals/${r._id}/export`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || r.exportArtifact?.filename || `export-${r.requestNo}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      triggerToast(`Downloaded ${a.download}`);
    } catch (e) {
      triggerToast(e.message, { type: 'error' });
    }
  };

  const activeRequiredOps = policy.data
    ? (policy.data.operations || []).filter((op) => policy.data.rules?.[op.key]?.required).map((op) => op.label)
    : [];

  return (
    <div className="fbb-ws">
      <div className="fbb-ws-head">
        <h2 className="fbb-ws-title">Maker-Checker Approvals</h2>
        <p className="fbb-ws-subtitle">
          Two-person approval for refunds, payouts, financial adjustments and sensitive exports. Requesters cannot approve their own requests.
          {activeRequiredOps.length ? ` Currently enforced: ${activeRequiredOps.join(', ')}.` : ''}
        </p>
      </div>

      <nav className="fbb-tabs" aria-label="Approval views">
        <button type="button" className={`fbb-tab${view === 'pending' ? ' is-active' : ''}`} onClick={() => setView('pending')}>Pending My Approval</button>
        <button type="button" className={`fbb-tab${view === 'mine' ? ' is-active' : ''}`} onClick={() => setView('mine')}>My Requests</button>
        <button type="button" className={`fbb-tab${view === 'history' ? ' is-active' : ''}`} onClick={() => setView('history')}>Approval History</button>
        {canMonitor && <button type="button" className={`fbb-tab${view === 'monitor' ? ' is-active' : ''}`} onClick={() => setView('monitor')}>Task monitor</button>}
      </nav>

      {view === 'monitor' && openId && (
        <ApprovalRequestDetail key={`${openId}:${detailKey}`} requestId={openId} onClose={() => setOpenId(null)} onApprove={approveReq} onReject={rejectReq} />
      )}
      {view === 'monitor' ? <ApprovalTaskMonitor key={detailKey} onOpen={setOpenId} /> : (
      <section className="fbb-card">
        <CardHead
          title={view === 'pending' ? 'Pending My Approval' : view === 'mine' ? 'My Requests' : 'Approval History'}
          action={
            <div style={{ display: 'flex', gap: 8 }}>
              {!showNew && <Btn primary onClick={() => setShowNew(true)}>+ New Request</Btn>}
              <Btn onClick={reloadCurrent}>Refresh</Btn>
            </div>
          }
        >
          {view === 'pending'
            ? 'Requests awaiting independent review within your authorized permissions and record scope.'
            : view === 'mine'
              ? 'Requests you created as draft, submitted, or received approval/rejection on.'
              : 'Completed approvals, rejections, execution outcomes and audit trail.'}
        </CardHead>

        {showNew && <NewApprovalForm onDone={reloadCurrent} onCancel={() => setShowNew(false)} />}

        {openId && (
          <ApprovalRequestDetail
            key={`${openId}:${detailKey}`}
            requestId={openId}
            onClose={() => setOpenId(null)}
            onChanged={() => Promise.all([pending.reload(), mine.reload(), history.reload()])}
            onApprove={approveReq}
            onReject={rejectReq}
          />
        )}

        {(view === 'mine' || view === 'history') && (
          <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
            <select className="fbb-input" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
              <option value="all">All statuses</option>
              {view === 'mine' && <option value="draft">Draft</option>}
              {view === 'mine' && <option value="pending_approval">Pending approval</option>}
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
              <option value="executed">Executed</option>
              <option value="execution_failed">Execution failed</option>
              <option value="needs_review">Needs review</option>
              <option value="cancelled">Cancelled</option>
            </select>
            {view === 'history' && (
              <select className="fbb-input" value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)} aria-label="Filter by module">
                <option value="all">All modules</option>
                {(policy.data?.recordModules || []).map((m) => (
                  <option key={m.key} value={m.key}>{m.label}</option>
                ))}
                <option value="finance">Finance</option>
                <option value="returns">Returns</option>
                <option value="reports">Reports</option>
              </select>
            )}
          </div>
        )}

        <Refused error={view === 'pending' ? pending.error : view === 'mine' ? mine.error : history.error} />

        <Table
          rows={(view === 'pending' ? pending.data : view === 'mine' ? mine.data : history.data) || []}
          empty={view === 'pending' ? 'No requests awaiting your approval.' : 'No approval requests found.'}
          columns={[
            ['Request', (r) => <><strong>{r.requestNo}</strong><div className="fbb-sub">{OP_LABEL[r.operation] || r.operation}{r.module ? ` · ${r.module}` : ''}</div></>],
            ['Record', (r) => <>{r.recordName || r.recordRef || r.recordId || '—'}{r.recordType ? <div className="fbb-sub">{r.recordType.replace(/_/g, ' ')}</div> : null}{r.amount != null ? <div className="fbb-sub">{money(r.amount)}</div> : null}</>],
            ['Requester', (r) => <>{who(r.requestedBy)}{r.requesterRole ? <div className="fbb-sub">{r.requesterRole}</div> : null}<div className="fbb-sub">{when(r.submittedAt || r.createdAt)}</div></>],
            ['Reason', (r) => <div style={{ maxWidth: 260 }}>{r.reason || '—'}{r.decisionReason ? <div className="fbb-sub">Decision: {r.decisionReason}</div> : null}{r.cancelReason ? <div className="fbb-sub">Cancelled: {r.cancelReason}</div> : null}{r.executionError ? <div className="fbb-sub" style={{ color: '#b42318' }}>Error: {r.executionError}</div> : null}</div>],
            ['Step', (r) => { const st = stepText(r); return st ? <>{st.main}{st.sub ? <div className="fbb-sub">{st.sub}</div> : null}</> : '—'; }],
            ['Status', (r) => <Badge tone={STATUS_TONE[r.status] || ''}>{statusText(r.status)}</Badge>],
            ['Approver / Executed', (r) => <>{r.decidedBy ? who(r.decidedBy) : '—'}{r.executedAt ? <div className="fbb-sub">Executed {when(r.executedAt)}</div> : null}</>],
            ['Actions', (r) => (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {r.status !== 'draft' && <Btn onClick={() => setOpenId(String(r._id))}>{openId === String(r._id) ? 'Showing' : 'View'}</Btn>}
                {view === 'pending' && r.status === 'pending_approval' && (
                  <>
                    <Btn primary onClick={() => approveReq(r)}>Approve</Btn>
                    <Btn onClick={() => rejectReq(r)}>Reject</Btn>
                  </>
                )}
                {view === 'mine' && r.status === 'draft' && <Btn primary onClick={() => submitDraft(r)}>Submit</Btn>}
                {view === 'mine' && ['draft', 'pending_approval', 'submitted'].includes(r.status) && (
                  <Btn onClick={() => cancelReq(r)}>Cancel</Btn>
                )}
                {(r.status === 'approved' || r.status === 'execution_failed') && !RECORD_OPS.has(r.operation) && <Btn primary onClick={() => retryExecute(r)}>Execute</Btn>}
                {(r.status === 'approved' || r.status === 'execution_failed') && r.operation === 'record_delete' && <Btn primary onClick={() => retryExecute(r)}>Execute</Btn>}
                {r.operation === 'sensitive_export' && r.status === 'executed' && (
                  <Btn primary onClick={() => downloadExport(r)}>Download CSV</Btn>
                )}
              </div>
            )],
          ]}
        />
      </section>
      )}
    </div>
  );
}
