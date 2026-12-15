import React, { useCallback, useEffect, useState } from 'react';
import { adminGet, adminPost, qs } from '../../../utils/adminApi';
import { useAdmin } from '../context/AdminContext';

/**
 * Rider deposits to Bulkimart (backend services/riderDeposit.service.js). Riders pay back shop-order COD cash
 * (first, whole orders oldest first) and parcel debt by UPI (counted automatically once Razorpay is verified) or
 * cash (counted only after an admin confirms the amount received here). Each deposit shows where its money went,
 * order by order, so it can be reconciled against individual COD orders.
 */
const rupees = (paise) => '₹' + ((Number(paise) || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—');
const card = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: '14px 16px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' };
const btn = (kind) => ({ padding: '7px 12px', borderRadius: 8, fontWeight: 700, fontSize: 12.5, cursor: 'pointer',
  border: kind === 'primary' ? 'none' : kind === 'danger' ? '1px solid #fca5a5' : '1px solid #cbd5e1',
  background: kind === 'primary' ? '#10b981' : '#fff', color: kind === 'primary' ? '#fff' : kind === 'danger' ? '#b91c1c' : '#0f172a' });
const input = { padding: '7px 9px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, minWidth: 0 };
const STATUS = { pending_confirmation: ['Waiting for confirmation', '#92400e'], confirmed: ['Cash confirmed', '#047857'], paid: ['UPI received', '#047857'],
  rejected: ['Rejected', '#b91c1c'], failed: ['Payment failed', '#b91c1c'], pending_payment: ['Not paid', '#64748b'] };

function DepositRow({ d, onDone }) {
  const { triggerToast } = useAdmin();
  const [amount, setAmount] = useState(String(d.amountPaise / 100));
  const [note, setNote] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const act = async (path, body, okText) => {
    setBusy(true);
    try { await adminPost(`/rider-wallets/deposits/${d._id}/${path}`, body); triggerToast(okText); onDone(); }
    catch (err) { triggerToast(err.message || 'Could not update the deposit', { type: 'error' }); }
    finally { setBusy(false); }
  };
  const applyCredit = async () => {
    setBusy(true);
    try { const r = await adminPost(`/rider-wallets/${d.partnerId}/apply-deposit-credit`, {}); triggerToast(r.message || 'Done'); onDone(); }
    catch (err) { triggerToast(err.message || 'Could not apply the credit', { type: 'error' }); }
    finally { setBusy(false); }
  };
  const [label, color] = STATUS[d.status] || [d.status, '#64748b'];
  const counted = ['paid', 'confirmed'].includes(d.status);
  const pending = d.status === 'pending_confirmation';
  return <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: 10 }}>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' }}>
      {d.cash?.receiptPhotoUrl ? <a href={d.cash.receiptPhotoUrl} target="_blank" rel="noreferrer" title="Open the receipt photo">
        <img src={d.cash.receiptPhotoUrl} alt="Deposit receipt" style={{ width: 84, height: 84, objectFit: 'cover', borderRadius: 10, border: '1px solid #e2e8f0' }} /></a> : null}
      <div style={{ flex: '1 1 260px' }}>
        <div style={{ fontWeight: 800 }}>{d.riderName} <span style={{ fontWeight: 400, color: '#64748b' }}>{d.riderPhone}</span></div>
        <div style={{ fontSize: 13 }}>{d.method === 'cash' ? 'Cash' : 'UPI'} <strong>{rupees(counted ? d.receivedPaise : d.amountPaise)}</strong>
          {counted && d.receivedPaise < d.amountPaise ? <span style={{ color: '#92400e' }}> (reported {rupees(d.amountPaise)})</span> : null}
          {d.gatewayPaymentId ? <> · <code>{d.gatewayPaymentId}</code></> : null}{d.groupRef ? <span style={{ color: '#64748b' }}> · paid together with another deposit ({d.groupRef})</span> : null}</div>
        {d.method === 'cash' ? <div style={{ fontSize: 13 }}>At <strong>{d.cash?.location}</strong> · received by <strong>{d.cash?.receiverName}</strong>{d.cash?.note ? ` · “${d.cash.note}”` : ''}</div> : null}
        <div style={{ fontSize: 12, color: '#64748b' }}>{when(d.createdAt)} · owed then {rupees((d.owedAtStart?.shopCodPaise || 0) + (d.owedAtStart?.parcelDebtPaise || 0))} (shop COD {rupees(d.owedAtStart?.shopCodPaise)}, parcel {rupees(d.owedAtStart?.parcelDebtPaise)})
          {d.owedNow ? ` · owes now ${rupees(d.owedNow.totalPaise)}` : ''}{d.owedNow?.creditPaise > 0 ? ` · unapplied credit ${rupees(d.owedNow.creditPaise)}` : ''}</div>
        {pending && d.owedNow && d.owedNow.totalPaise < d.amountPaise ? <div style={{ fontSize: 12, color: '#92400e' }}>The rider now owes less than this deposit. Confirm only what you actually received; extra counts as credit for later orders.</div> : null}
      </div>
      <span style={{ fontSize: 12.5, fontWeight: 800, color }}>{label}{d.reviewedAt ? ` · ${when(d.reviewedAt)}` : ''}</span>
    </div>

    {pending ? (rejecting ? <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
      <input placeholder="Reason shown to the rider" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} style={{ ...input, width: 260 }} />
      <button type="button" style={btn('danger')} disabled={busy || reason.trim().length < 3} onClick={() => act('reject', { reason }, 'Cash deposit rejected')}>Reject</button>
      <button type="button" style={btn()} onClick={() => setRejecting(false)}>Back</button>
    </div> : <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
      <label style={{ fontSize: 12, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>Cash received ₹
        <input type="number" min="1" step="0.01" max={d.amountPaise / 100} value={amount} onChange={(e) => setAmount(e.target.value)} style={{ ...input, width: 110 }} /></label>
      <input placeholder="Note (optional)" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} style={{ ...input, width: 200 }} />
      <button type="button" style={btn('primary')} disabled={busy || !(Number(amount) >= 1) || Number(amount) > d.amountPaise / 100}
        onClick={() => act('confirm', { amount: Number(amount), note: note.trim() }, 'Cash deposit confirmed and applied')}>Confirm received</button>
      <button type="button" style={btn('danger')} onClick={() => setRejecting(true)}>Reject…</button>
    </div>) : null}
    {d.status === 'rejected' && d.rejectReason ? <div style={{ fontSize: 12.5, color: '#b91c1c' }}>Reason: {d.rejectReason}</div> : null}

    {counted ? <div style={{ fontSize: 12.5 }}>
      {d.allocations?.length ? <>Applied to: {d.allocations.map((a, i) => <span key={i} style={{ display: 'inline-block', margin: '2px 6px 2px 0', padding: '2px 8px', borderRadius: 999, background: '#f1f5f9' }}>
        {a.kind === 'shop_cod' ? `Order ${a.orderNo}` : 'Parcel debt'} {rupees(a.amountPaise)}</span>)}</> : <span style={{ color: '#64748b' }}>Not applied to an order yet (kept as rider credit until it covers a whole order).</span>}
      {d.owedNow?.creditPaise > 0 ? <button type="button" style={{ ...btn(), marginLeft: 8 }} disabled={busy} onClick={applyCredit}>Apply credit now</button> : null}
    </div> : null}

    {d.history?.length ? <div>
      <button type="button" style={{ ...btn(), padding: '4px 10px' }} onClick={() => setOpen((v) => !v)}>{open ? 'Hide history' : 'History'}</button>
      {open ? <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12, color: '#475569' }}>
        {d.history.map((h, i) => <li key={i}>{when(h.at)} · {h.event.replace(/_/g, ' ')}{h.amountPaise ? ` ${rupees(h.amountPaise)}` : ''}{h.actorType ? ` · ${h.actorType}` : ''}{h.note ? ` · ${h.note}` : ''}</li>)}
      </ul> : null}
    </div> : null}
  </div>;
}

export default function RiderDepositsSection() {
  const { triggerToast } = useAdmin();
  const [status, setStatus] = useState('pending_confirmation');
  const [method, setMethod] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const load = useCallback(async () => {
    try { setData((await adminGet('/rider-wallets/deposits' + qs({ status, method, q, page }))).data); }
    catch (err) { triggerToast(err.message || 'Could not load deposits', { type: 'error' }); }
  }, [status, method, q, page]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);
  useEffect(() => { setPage(1); }, [status, method, q]);

  return <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
      <h3 style={{ margin: 0, fontSize: 16 }}>Deposits to Bulkimart</h3>
      <select value={status} onChange={(e) => setStatus(e.target.value)} style={input} aria-label="Status">
        <option value="pending_confirmation">Cash waiting for confirmation</option><option value="confirmed">Cash confirmed</option><option value="paid">UPI received</option>
        <option value="rejected">Rejected</option><option value="failed">Failed payments</option><option value="all">All</option>
      </select>
      <select value={method} onChange={(e) => setMethod(e.target.value)} style={input} aria-label="Method"><option value="">UPI and cash</option><option value="upi_online">UPI</option><option value="cash">Cash</option></select>
      <input placeholder="Search rider name or phone" value={q} onChange={(e) => setQ(e.target.value)} style={{ ...input, width: 220 }} />
    </div>
    <p style={{ margin: 0, fontSize: 12.5, color: '#64748b' }}>UPI deposits count as soon as Razorpay confirms them. Cash counts only when you confirm the amount received. Shop-order COD is settled first (whole orders, oldest first), then parcel debt.</p>
    {data?.rows.length ? data.rows.map((d) => <DepositRow key={d._id} d={d} onDone={load} />)
      : <div style={{ ...card, color: '#64748b', fontSize: 13 }}>{data ? 'Nothing here.' : 'Loading…'}</div>}
    {data && data.totalPages > 1 ? <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      <button type="button" style={btn()} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
      <span style={{ fontSize: 13 }}>Page {data.page} of {data.totalPages}</span>
      <button type="button" style={btn()} disabled={page >= data.totalPages} onClick={() => setPage((p) => p + 1)}>Next</button>
    </div> : null}
  </section>;
}
