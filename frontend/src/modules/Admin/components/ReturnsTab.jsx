import EasyReturnBadge from '../../../components/EasyReturnBadge';
import ModalPortal from '../../../components/ModalPortal';
import React, { useEffect, useState } from 'react';
import { useAdmin } from '../context/AdminContext';
import { useAdminAccess } from '../context/AdminAccessContext';
import { canDo } from '../utils/adminAccess';
import { adminGet, adminPatch, adminPost } from '../../../utils/adminApi';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { formatDate, formatDateTime } from '../../../utils/dateFormat';

/** Item returns, inspection, and refunds backed by server evidence. */

const STATUS_LABEL = {
  RETURN_REQUESTED: 'Requested', UNDER_REVIEW: 'Under Review', APPROVED: 'Approved',
  AWAITING_RETURN: 'Awaiting Return', RETURN_RECEIVED: 'Received', REFUND_PENDING: 'Refund Pending',
  REFUND_FAILED: 'Refund Failed', REFUNDED: 'Refunded', REJECTED: 'Rejected', CANCELLED: 'Cancelled', EXCHANGED: 'Exchanged',
};
const STATUS_BADGE = {
  RETURN_REQUESTED: 'pending', UNDER_REVIEW: 'pending', APPROVED: 'approved', AWAITING_RETURN: 'approved',
  RETURN_RECEIVED: 'approved', REFUND_PENDING: 'approved', REFUND_FAILED: 'rejected', REFUNDED: 'approved', REJECTED: 'rejected', CANCELLED: 'rejected', EXCHANGED: 'approved',
};

export const ReturnsTab = () => {
  const { triggerToast } = useAdmin();
  const ui = useFeedback();
  const access = useAdminAccess();
  const canEditReturn = canDo(access, 'returns.edit');
  const canApproveReturn = canDo(access, 'returns.approve');
  const canRefundFinance = canDo(access, 'finance.approve');
  const [returns, setReturns] = useState([]);
  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState({ page: 1, pages: 1, total: 0 });
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [detail, setDetail] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const [showRejectFor, setShowRejectFor] = useState(null);
  const [restockChoice, setRestockChoice] = useState('RESTOCKABLE');
  const [processing, setProcessing] = useState(false);

  const load = async (targetPage = page) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(targetPage), limit: '20' });
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (search) qs.set('search', search);
      const res = await adminGet(`/returns?${qs.toString()}`);
      setReturns(res.data || []);
      const total = Number(res.meta?.total ?? (res.data || []).length);
      const limit = Number(res.meta?.limit ?? 20);
      setMeta({ page: Number(res.meta?.page ?? targetPage), pages: Math.max(1, Number(res.meta?.pages ?? res.meta?.totalPages ?? Math.ceil(total / limit))), total });
    } catch (err) {
      triggerToast(err.message || 'Could not load returns', {type:'error'});
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { setPage(1); }, [statusFilter]);
  useEffect(() => { load(page); }, [statusFilter, page]);

  const openDetail = async (id) => {
    try {
      const res = await adminGet(`/returns/${id}`);
      setDetail(res.data);
    } catch (err) {
      triggerToast(err.message || 'Could not load return', {type:'error'});
    }
  };

  const doTransition = async (id, status, extra = {}) => {
    try {
      const res = await adminPatch(`/returns/${id}/status`, { status, ...extra });
      triggerToast(res.message || `Return is now ${status}`);
      setDetail(res.data);
      setShowRejectFor(null);
      setRejectReason('');
      load();
    } catch (err) {
      // Stale-data case: the backend rejects an invalid transition (someone
      // else already acted on it) — surface the real error and refresh.
      triggerToast(err.message || 'Could not update this return', {type:'error'});
      openDetail(id);
      load();
    }
  };

  // Real refund execution (Phase 6) — same idempotent endpoint handles the
  // first attempt AND a retry after REFUND_FAILED, so this button never
  // needs to know which case it is.
  const processRefund = async (id) => {
    setProcessing(true);
    try {
      const res = await adminPost(`/returns/${id}/refund`, {});
      triggerToast(res.message || 'Refund processed');
      setDetail(res.data);
      load();
    } catch (err) {
      if (err.code === 'APPROVAL_REQUIRED') {
        const reason = await ui.collect('Refunds require two-person Maker-Checker approval. Enter a reason to submit this refund for approval.', {
          title: 'Submit refund for approval',
          inputLabel: 'Approval reason',
          required: true,
          confirmLabel: 'Submit for approval',
        });
        if (reason) {
          try {
            const sub = await adminPost('/approvals', { operation: 'customer_refund', recordId: id, reason, submit: true });
            triggerToast(sub.message || 'Refund submitted for approval');
          } catch (subErr) {
            triggerToast(subErr.message || 'Could not submit approval request', { type: 'error' });
          }
        }
      } else {
        triggerToast(err.message || 'Could not process this refund', {type:'error'});
      }
      openDetail(id);
      load();
    } finally {
      setProcessing(false);
    }
  };

  // Exchange: place (or retry) the free replacement order. The server turns the exchange into a refund
  // when the replacement can't be sent (out of stock, product withdrawn).
  const sendReplacement = async (id) => {
    setProcessing(true);
    try {
      const res = await adminPost(`/returns/${id}/exchange/replacement`, {});
      triggerToast(res.message || 'Replacement order placed');
      setDetail(res.data);
      load();
    } catch (err) {
      triggerToast(err.message || 'Could not send the replacement', {type:'error'});
      openDetail(id);
      load();
    } finally {
      setProcessing(false);
    }
  };

  return (
    <div style={{ padding: '20px 24px' }}>
      <div style={{ marginBottom: 20 }}>
        <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: 'var(--sa-text-primary)' }}>Returns & Refunds</h2>
        <p style={{ margin: '4px 0 0 0', fontSize: 11.5, color: 'var(--sa-text-secondary)' }}>
          Review item returns, confirm inspection, and track original-source or Bulkimart Wallet refunds.
        </p>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 16, backgroundColor: '#ffffff', padding: 12, borderRadius: 10, border: '1px solid var(--sa-border)' }}>
        <select className="sa-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All Statuses</option>
          {Object.keys(STATUS_LABEL).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </select>
        <input
          className="sa-select" placeholder="Search return # or product…" value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { setPage(1); load(1); } }}
          style={{ flex: '1 1 200px', minWidth: 0 }}
        />
        <button className="sa-btn-primary" onClick={() => { setPage(1); load(1); }}>Search</button>
      </div>

      <div tabIndex={0} role="region" aria-label="Scrollable data table" className="sa-table-scroll" style={{ backgroundColor: '#ffffff', borderRadius: 12, border: '1px solid var(--sa-border)' }}>
        <table style={{ width: '100%', minWidth: 760, borderCollapse: 'collapse', textAlign: 'left', fontSize: 12 }}>
          <thead>
            <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid var(--sa-border)' }}>
              {['Return #', 'Customer', 'Seller', 'Product', 'Qty', 'Reason', 'Status', 'Requested'].map((c) => (
                <th key={c} style={{ padding: '12px 16px', fontSize: 10, fontWeight: 800, color: 'var(--sa-text-muted)', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={8} style={{ padding: 30, textAlign: 'center', color: 'var(--sa-text-muted)' }}>Loading…</td></tr>
            ) : returns.length === 0 ? (
              <tr><td colSpan={8} style={{ padding: 30, textAlign: 'center', color: 'var(--sa-text-muted)' }}>No returns yet.</td></tr>
            ) : returns.map((r, i) => (
              <tr key={r._id} onClick={() => openDetail(r._id)} style={{ borderBottom: i === returns.length - 1 ? 'none' : '1px solid var(--sa-border)', cursor: 'pointer' }}>
                <td style={{ padding: '12px 16px', fontWeight: 800 }}>{r.returnNumber}</td>
                <td style={{ padding: '12px 16px' }}>{r.customerId?.name || r.customerId?.phone || '—'}</td>
                <td style={{ padding: '12px 16px' }}>{r.sellerId?.businessName || '—'}</td>
                <td style={{ padding: '12px 16px' }}>{r.productName}</td>
                <td style={{ padding: '12px 16px' }}>{r.quantity}</td>
                <td style={{ padding: '12px 16px' }}>{r.reason?.replace(/_/g, ' ')}</td>
                <td style={{ padding: '12px 16px' }}><span className={`sa-status-pill ${STATUS_BADGE[r.status]}`}>{STATUS_LABEL[r.status] || r.status}</span></td>
                <td style={{ padding: '12px 16px' }}>{formatDate(r.requestedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {!loading && meta.pages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}>
          <button type="button" className="sa-btn-secondary" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
          <span style={{ fontSize: 12, fontWeight: 700, color: '#64748b' }}>Page {meta.page} of {meta.pages} ({meta.total} total)</span>
          <button type="button" className="sa-btn-secondary" disabled={page >= meta.pages} onClick={() => setPage((p) => Math.min(meta.pages, p + 1))}>Next</button>
        </div>
      )}

      {detail && (
        <ModalPortal className="admin-modal-overlay" onClick={() => { setDetail(null); setShowRejectFor(null); }}>
          <div className="admin-modal-sheet" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
            <div className="admin-modal-header">
              <h3 className="admin-modal-title">{detail.returnNumber}</h3>
              <button className="admin-modal-close" onClick={() => { setDetail(null); setShowRejectFor(null); }}>✕</button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12.5 }}>
              <p style={{ margin: 0 }}><b>Status:</b> <span className={`sa-status-pill ${STATUS_BADGE[detail.status]}`}>{STATUS_LABEL[detail.status] || detail.status}</span></p>
              {(detail.resolution === 'EXCHANGE' || detail.exchange) && (
                <div style={{ background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: 10, padding: 10 }}>
                  <p style={{ margin: 0 }}><b>{detail.resolution === 'EXCHANGE' ? 'Exchange' : 'Exchange (changed to refund)'}:</b> {detail.exchange?.variantName || detail.productName}, same price, no payment</p>
                  {detail.exchange?.replacementOrderNo && <p style={{ margin: '4px 0 0' }}><b>Replacement order:</b> {detail.exchange.replacementOrderNo}</p>}
                  {detail.exchange?.status === 'CONVERTED_TO_REFUND' && <p style={{ margin: '4px 0 0', color: '#92400e' }}><b>Why a refund:</b> {detail.exchange.convertedReason}</p>}
                  {detail.resolution === 'EXCHANGE' && !detail.exchange?.replacementOrderId && <p style={{ margin: '4px 0 0', color: '#475569' }}>After you mark the item received, the replacement order is placed automatically.</p>}
                </div>
              )}
              <p style={{ margin: 0 }}>
                <b>Customer:</b> {detail.customerId?.name || '—'}
                {detail.customerId?.phone ? ` · ${detail.customerId.phone}` : ''}
                {detail.customerId?.email ? ` · ${detail.customerId.email}` : ''}
              </p>
              <p style={{ margin: 0 }}>
                <b>Seller:</b>{' '}
                {detail.sellerId
                  ? `${detail.sellerId.storeDetails?.name || detail.sellerId.businessName}${detail.sellerId.storeDetails?.phone ? ` · ${detail.sellerId.storeDetails.phone}` : ''}`
                  : '—'}
              </p>
              <p style={{ margin: 0 }}>
                <b>Order:</b> {detail.order?.orderNo || '—'}
                {detail.order?.status ? ` · ${detail.order.status.replace(/_/g, ' ')}` : ''}
              </p>
              <p style={{ margin: 0 }}>
                <b>Payment:</b> {detail.order?.paymentMethod ? detail.order.paymentMethod.toUpperCase() : '—'}
                {detail.order?.pricing?.totalAmount != null ? ` · order total ₹${detail.order.pricing.totalAmount}` : ''}
                {/* The gateway's own record — whether the money was actually
                    captured, which decides if a refund is even possible. */}
                {detail.order?.paymentId?.status ? ` · ${detail.order.paymentId.status}` : ''}
                {detail.order?.paymentId?.transactionId ? ` · txn ${detail.order.paymentId.transactionId}` : ''}
              </p>
              <p style={{ margin: 0 }}><b>Product:</b> {detail.productName} × {detail.quantity} @ ₹{detail.unitPriceSnapshot}</p>
              <p style={{ margin: 0 }}><b>Category:</b> {detail.headerCategoryName || '—'} · Return window: {detail.returnWindowDaysSnapshot ?? '—'} day(s)</p>
              <p style={{ margin: 0 }}><b>Return deadline:</b> {detail.returnEligibleUntilSnapshot ? formatDateTime(detail.returnEligibleUntilSnapshot) : '—'}</p>
              {detail.returnOptionSnapshot && <p style={{ margin: 0 }}><b>Bought with:</b> <EasyReturnBadge option={detail.returnOptionSnapshot} showRule /></p>}
              <p style={{ margin: 0 }}><b>Reason:</b> {detail.reason?.replace(/_/g, ' ')}{detail.customerDescription ? ` — "${detail.customerDescription}"` : ''}</p>

              {detail.pickupMethod === 'SHIPROCKET' && <p>Shiprocket: {detail.reverseBooking?.trackingState || detail.reverseBooking?.state} {detail.awbNumber && `· AWB ${detail.awbNumber}`} {detail.reverseBooking?.error}</p>}
              {detail.pickup && detail.pickup.status !== 'NOT_ASSIGNED' && (
                <div style={{ background: '#f8fafc', border: '1px solid var(--sa-border)', borderRadius: 10, padding: 10 }}>
                  <p style={{ margin: 0, fontWeight: 800 }}>Reverse pickup: {detail.pickup.status.replace(/_/g, ' ')}</p>
                  {detail.pickup.partnerId?.userId?.name && (
                    <p style={{ margin: '4px 0 0' }}>Rider: {detail.pickup.partnerId.userId.name} ({detail.pickup.partnerId.userId.phone || '—'})</p>
                  )}
                  {detail.pickup.sellerConfirmedReceivedAt && (
                    <p style={{ margin: '4px 0 0' }}>Seller confirmed received: {formatDateTime(detail.pickup.sellerConfirmedReceivedAt)}</p>
                  )}
                </div>
              )}

              {detail.attachments?.length > 0 && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {detail.attachments.map((a, idx) => (
                    <a key={idx} href={a.url} target="_blank" rel="noreferrer">
                      <img src={a.url} alt="" style={{ width: 56, height: 56, borderRadius: 8, objectFit: 'cover', border: '1px solid var(--sa-border)' }} />
                    </a>
                  ))}
                </div>
              )}

              {detail.refundEstimate && detail.resolution !== 'EXCHANGE' && (
                <div style={{ background: '#f8fafc', border: '1px solid var(--sa-border)', borderRadius: 10, padding: 10 }}>
                  <p style={{ margin: 0, fontWeight: 800 }}>
                    {['REFUND_PENDING', 'REFUND_FAILED', 'REFUNDED'].includes(detail.status) ? 'Refund breakdown' : 'Estimated refund'}: ₹{detail.refundEstimate.refundAmount}
                  </p>
                  <p style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--sa-text-muted)' }}>
                    Item ₹{detail.refundEstimate.itemGrossAmount} − coupon ₹{detail.refundEstimate.allocatedCouponDiscount || 0} − previous order discount ₹{detail.refundEstimate.allocatedLegacyDiscount || 0}{/* Coins were retired; only older orders can still carry a coin discount. */}{Number(detail.refundEstimate.allocatedCoinDiscount) > 0 ? ` − Coins ₹${detail.refundEstimate.allocatedCoinDiscount}` : ''}
                    {detail.refundEstimate.allocatedCoinsCount > 0 ? ` (${detail.refundEstimate.allocatedCoinsCount} Coins to restore)` : ''}
                  </p>
                  {detail.refundEstimate.limitations?.map((l, idx) => (
                    <p key={idx} style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--sa-text-muted)' }}>⚠ {l}</p>
                  ))}
                </div>
              )}

              {detail.refundStatus && (
                <p style={{ margin: 0, fontSize: 12 }}>
                  <b>Refund:</b> {detail.refundStatus} · {detail.refundDestination === 'wallet' ? 'Bulkimart Wallet' : detail.refundDestination === 'original_source' ? 'Original payment source' : 'Destination pending'}
                  {detail.refundAmount != null ? ` · ₹${detail.refundAmount}` : ''}
                  {detail.refundReference ? ` · Ref: ${detail.refundReference}` : ''}
                  {detail.refundedAt ? ` · ${formatDateTime(detail.refundedAt)}` : ''}
                </p>
              )}
              {detail.refundFailureReason && (
                <p style={{ margin: 0, fontSize: 11.5, color: '#991b1b' }}><b>Failure reason:</b> {detail.refundFailureReason}</p>
              )}

              {detail.rejectionReason && <p style={{ margin: 0, color: '#991b1b' }}><b>Rejection reason:</b> {detail.rejectionReason}</p>}

              <div style={{ borderTop: '1px solid var(--sa-border)', paddingTop: 10 }}>
                <p style={{ margin: '0 0 6px', fontWeight: 800, fontSize: 11, textTransform: 'uppercase', color: 'var(--sa-text-muted)' }}>History</p>
                {(detail.history || []).map((h, idx) => (
                  <p key={idx} style={{ margin: '0 0 4px', fontSize: 11.5 }}>
                    <b>{STATUS_LABEL[h.toStatus] || h.toStatus}</b> — {formatDateTime(h.timestamp)}{h.comment ? ` — ${h.comment}` : ''}
                  </p>
                ))}
              </div>

              {/* Actions — exactly the transitions the current status allows. */}
              {detail.status === 'RETURN_REQUESTED' && (canEditReturn || canApproveReturn) && (
                <div style={{ display: 'flex', gap: 8 }}>
                  {canEditReturn && <button className="sa-btn-primary" onClick={() => doTransition(detail._id, 'UNDER_REVIEW')}>Start Review</button>}
                  {canApproveReturn && <button className="sa-action-btn" style={{ width: 'auto', padding: '8px 16px' }} onClick={() => setShowRejectFor(detail._id)}>Reject</button>}
                </div>
              )}
              {detail.status === 'UNDER_REVIEW' && canApproveReturn && (
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="sa-btn-primary" onClick={() => doTransition(detail._id, 'APPROVED')}>Approve</button>
                  <button className="sa-action-btn" style={{ width: 'auto', padding: '8px 16px' }} onClick={() => setShowRejectFor(detail._id)}>Reject</button>
                </div>
              )}
              {detail.status === 'APPROVED' && canEditReturn && (
                <button className="sa-btn-primary" onClick={() => doTransition(detail._id, 'AWAITING_RETURN')}>Move to Awaiting Return</button>
              )}
              {detail.status === 'AWAITING_RETURN' && canEditReturn && (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <select className="sa-select" value={restockChoice} onChange={(e) => setRestockChoice(e.target.value)}>
                    <option value="RESTOCKABLE">Restockable</option>
                    <option value="NON_RESTOCKABLE">Non-restockable</option>
                  </select>
                  <button className="sa-btn-primary" onClick={() => doTransition(detail._id, 'RETURN_RECEIVED', { restockDecision: restockChoice })}>
                    Mark Return Received
                  </button>
                </div>
              )}
              {detail.status === 'RETURN_RECEIVED' && detail.resolution === 'EXCHANGE' && canEditReturn && (
                <button className="sa-btn-primary" disabled={processing} onClick={() => sendReplacement(detail._id)}>
                  {processing ? 'Sending…' : 'Send Replacement'}
                </button>
              )}
              {detail.status === 'RETURN_RECEIVED' && detail.resolution !== 'EXCHANGE' && canRefundFinance && (
                <button className="sa-btn-primary" disabled={processing} onClick={() => processRefund(detail._id)}>
                  {processing ? 'Processing…' : 'Process Refund'}
                </button>
              )}
              {detail.refundStatus === 'manual_pending' && (
                <p>Historical offline refund requires reconciliation of any cash already paid. New COD refunds credit Bulkimart Wallet.</p>
              )}
              {detail.status === 'REFUND_PENDING' && detail.refundStatus !== 'manual_pending' && canRefundFinance && (
                <p style={{ margin: 0, fontSize: 11.5, color: 'var(--sa-text-muted)' }}>
                  Refund confirmation is pending. Check the recorded destination and refresh its status.
                  {' '}<button className="sa-action-btn" style={{ width: 'auto', padding: '6px 12px', marginLeft: 6 }} disabled={processing} onClick={() => processRefund(detail._id)}>Check / Retry</button>
                </p>
              )}
              {detail.status === 'REFUND_FAILED' && canRefundFinance && (
                <button className="sa-btn-primary" disabled={processing} onClick={() => processRefund(detail._id)}>
                  {processing ? 'Retrying…' : 'Retry Refund'}
                </button>
              )}

              {showRejectFor === detail._id && (
                <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 10, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <textarea
                    value={rejectReason} onChange={(e) => setRejectReason(e.target.value)}
                    placeholder="Reason for rejection (required)" rows={2}
                    style={{ padding: '8px 10px', borderRadius: 8, border: '1.5px solid #fecaca', fontSize: 12.5, fontFamily: 'inherit' }}
                  />
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      className="sa-btn-primary"
                      style={{ background: '#dc2626' }}
                      disabled={!rejectReason.trim()}
                      onClick={() => doTransition(detail._id, 'REJECTED', { rejectionReason: rejectReason.trim() })}
                    >
                      Confirm Reject
                    </button>
                    <button className="sa-action-btn" style={{ width: 'auto', padding: '8px 16px' }} onClick={() => setShowRejectFor(null)}>Cancel</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </ModalPortal>
      )}
    </div>
  );
};

export default ReturnsTab;
