import React, { useCallback, useEffect, useState } from 'react';
import { adminGet, adminPost, qs } from '../../../utils/adminApi';
import { useAdmin } from '../context/AdminContext';
import { formatDateTime } from '../../../utils/dateFormat';

/**
 * Refunds of cancelled (or twice paid) online orders (backend services/orderRefund.service.js; owner decision
 * 2026-12-26). They are sent to Razorpay on their own; this list is for the ones that need a person. "Try again" sends
 * a refund Razorpay refused. Completed refunds are looked at again after 10 minutes and a day; one that Razorpay lost
 * or later failed comes back here, without a button that pays. "Check with Razorpay" only reads the result, so it can never pay the customer twice.
 */
const LIMIT = 24;
const rupees = (paise) => '₹' + ((Number(paise) || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const card = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, boxShadow: '0 1px 3px rgba(0,0,0,0.04)' };
const btn = (primary) => ({ padding: '7px 12px', borderRadius: 8, fontWeight: 700, fontSize: 12.5, cursor: 'pointer',
  border: primary ? 'none' : '1px solid #cbd5e1', background: primary ? '#10b981' : '#fff', color: primary ? '#fff' : '#0f172a' });
const STATUS = {
  pending: ['Waiting to be sent', '#b45309'],
  processing: ['Sent, bank is processing it', '#1d4ed8'],
  reconciliation_required: ['Not confirmed yet', '#b45309'],
  failed: ['Refused by Razorpay', '#b91c1c'],
  processed: ['Refunded', '#047857'],
};
const MISSING = {
  missing: ['Missing at Razorpay', 'Razorpay said it was done, but no longer shows it.'],
  failed: ['Failed after it was sent', 'Razorpay first said it was done, then that it failed.'],
};
const RECHECK = { ok: 'The refund is at Razorpay', missing: 'Razorpay still does not show this refund', failed: 'Razorpay still says this refund failed' };
const RESULT = {
  processed: 'Refund completed', processing: 'Refund sent. The bank is processing it.', failed: 'Razorpay refused this refund',
  pending: 'This refund was never sent. You can send it now.', reconciliation_required: 'Razorpay has not confirmed this refund yet',
};
const FILTERS = [['', 'Not finished'], ['failed', 'Refused'], ['processed', 'Refunded'], ['all', 'All']];

export default function OrderRefundsSection() {
  const { triggerToast } = useAdmin();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const load = useCallback(async () => {
    try {
      const result = await adminGet('/payment-refund-obligations' + qs({ scope: 'orders', status, page, limit: LIMIT }));
      setData({ rows: result.data || [], total: result.meta?.total || 0 }); setError('');
    } catch (err) { setError(err.message || 'Could not load refunds'); }
  }, [status, page]);
  useEffect(() => { load(); }, [load]);

  const act = async (row, action) => {
    const id = `${row.paymentId}:${row.obligation.key}`;
    if (busyKey) return;
    setBusyKey(id);
    try {
      const result = await adminPost(`/payment-recovery/${row.paymentId}/refund/${action}`, { key: row.obligation.key });
      const outcome = result.data?.recheck || result.data?.status;
      triggerToast((result.data?.recheck ? RECHECK : RESULT)[outcome] || 'Refund updated', ['failed', 'missing', 'reconciliation_required'].includes(outcome) ? { type: 'error' } : undefined);
    } catch (err) { triggerToast(err.message || 'Could not update this refund', { type: 'error' }); }
    finally { setBusyKey(''); await load(); }
  };

  const pages = Math.max(1, Math.ceil((data?.total || 0) / LIMIT));
  const cell = { padding: 10, verticalAlign: 'top' };
  const muted = { fontSize: 12, color: '#64748b' };
  return <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
    <h3 style={{ margin: 0, fontSize: 16 }}>Refunds for cancelled online orders</h3>
    <p style={{ margin: 0, fontSize: 13, color: '#64748b' }}>
      When an order paid online is cancelled, the money goes back to the customer through Razorpay automatically. Refunds that need you stay here.
      Banks usually take 5–7 days to credit the customer.
    </p>
    <label style={{ fontSize: 13, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>Show
      <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} style={{ padding: '7px 9px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13 }}>
        {FILTERS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>
    {error ? <p role="alert" style={{ margin: 0, color: '#b91c1c', fontSize: 13 }}>{error} <button type="button" style={btn()} onClick={load}>Reload</button></p> : null}
    <div style={{ ...card, overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, minWidth: 720 }}>
        <thead><tr style={{ background: '#f8fafc', textAlign: 'left' }}>{['Order', 'Customer', 'Refund', 'Status', ''].map((h) => <th key={h} style={{ padding: 10, fontSize: 12, color: '#475569' }}>{h}</th>)}</tr></thead>
        <tbody>
          {!data && !error ? <tr><td colSpan={5} style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>Loading…</td></tr> : null}
          {data && !data.rows.length ? <tr><td colSpan={5} style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>{status ? 'Nothing here.' : 'No refunds are waiting.'}</td></tr> : null}
          {(data?.rows || []).map((row) => {
            const debt = row.obligation, id = `${row.paymentId}:${debt.key}`, busy = busyKey === id;
            const missing = debt.missingAt ? MISSING[debt.missingReason] || MISSING.missing : null;
            const [text, color] = missing ? [missing[0], '#b91c1c'] : STATUS[debt.status] || [debt.status, '#0f172a'];
            const send = ['pending', 'failed'].includes(debt.status);
            return <tr key={id} style={{ borderTop: '1px solid #f1f5f9' }}>
              <td style={cell}><div style={{ fontWeight: 700 }}>{row.order?.orderNo || '—'}</div><div style={muted}>{debt.key.startsWith('RETURN:') ? 'Item returned' : debt.key.startsWith('CAPTURE:') ? 'Paid twice, or paid after the checkout was cancelled' : row.order?.cancelReason || 'Order cancelled'}</div></td>
              <td style={cell}>{row.customer?.name || '—'}<div style={muted}>{row.customer?.phone || ''}</div></td>
              <td style={cell}><strong>{rupees(debt.amountPaise)}</strong><div style={muted}>{debt.createdAt ? formatDateTime(debt.createdAt) : ''}</div></td>
              <td style={cell}><span style={{ fontWeight: 700, color }}>{text}</span>
                {debt.status === 'failed' && debt.failureReason ? <div style={muted}>{debt.failureReason}</div> : null}
                {missing ? <div style={muted}>{missing[1]} Ask Razorpay with the ID below before paying again. If you then refund it in the Razorpay dashboard, press Check with Razorpay.</div> : null}
                {debt.replacedBy ? <div style={muted}>Refunded by hand: {debt.replacedBy}</div> : null}
                {debt.providerRefundId ? <div style={muted}>{debt.providerRefundId}</div> : null}</td>
              <td style={cell}>{debt.status === 'processed' && !missing ? null
                : <button type="button" style={btn(send)} disabled={Boolean(busyKey)} onClick={() => act(row, send ? 'process' : 'reconcile')}>
                  {busy ? 'Please wait…' : debt.status === 'failed' ? 'Try again' : send ? 'Send now' : 'Check with Razorpay'}</button>}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    {pages > 1 ? <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      <button type="button" style={btn()} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
      <span style={{ fontSize: 13 }}>Page {page} of {pages}</span>
      <button type="button" style={btn()} disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</button>
    </div> : null}
  </section>;
}
