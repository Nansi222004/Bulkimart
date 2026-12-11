import React, { useCallback, useEffect, useState } from 'react';
import { adminGet, adminPost, adminPut, qs } from '../../../utils/adminApi';
import { useAdmin } from '../context/AdminContext';

/**
 * Rider joining fee (backend services/riderJoiningFee.service.js). New riders choose at registration to pay online
 * now, or from a share of each trip earning. Settings apply to riders who choose after the change; riders already
 * approved before the fee was switched on never pay. A rejected application refunds what was paid online.
 */
const rupees = (paise) => '₹' + ((Number(paise) || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const card = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: '14px 16px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' };
const input = { padding: '7px 9px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, minWidth: 0 };
const btn = (kind) => ({ padding: '7px 12px', borderRadius: 8, fontWeight: 700, fontSize: 12.5, cursor: 'pointer',
  border: kind === 'primary' ? 'none' : kind === 'danger' ? '1px solid #fca5a5' : '1px solid #cbd5e1',
  background: kind === 'primary' ? '#10b981' : '#fff', color: kind === 'primary' ? '#fff' : kind === 'danger' ? '#b91c1c' : '#0f172a' });
export const FEE_STATUS = {
  pending_payment: ['Paying now (not paid yet)', '#92400e'], due: ['From earnings', '#1d4ed8'], paid: ['Paid', '#047857'],
  refunded: ['Refunded', '#64748b'], waived: ['Waived', '#64748b'], reset: ['Not chosen (application rejected)', '#64748b'],
};
export const feeChoiceLabel = (c) => (c === 'pay_now' ? 'Pay now' : c === 'from_earnings' ? 'From earnings' : '—');

/** Waive what is left, with a reason (also used on the rider detail page). */
export function WaiveJoiningFee({ partnerId, onDone }) {
  const { triggerToast } = useAdmin();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  if (!open) return <button type="button" style={btn('danger')} onClick={() => setOpen(true)}>Waive…</button>;
  const waive = async () => {
    setBusy(true);
    try { await adminPost(`/rider-wallets/joining-fees/${partnerId}/waive`, { reason }); triggerToast('Joining fee waived'); setOpen(false); onDone?.(); }
    catch (err) { triggerToast(err.message || 'Could not waive the fee', { type: 'error' }); }
    finally { setBusy(false); }
  };
  return <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
    <input placeholder="Reason (kept in the history)" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} style={{ ...input, width: 220 }} />
    <button type="button" style={btn('danger')} disabled={busy || reason.trim().length < 5} onClick={waive}>Waive the rest</button>
    <button type="button" style={btn()} onClick={() => setOpen(false)}>Back</button>
  </span>;
}

function Settings() {
  const { triggerToast } = useAdmin();
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    adminGet('/rider-wallets/joining-fees/settings').then((r) => setForm({
      joiningFeeEnabled: r.data.joiningFeeEnabled, joiningFee: String(r.data.joiningFee || ''),
      joiningFeePayNow: r.data.joiningFeePayNow == null ? '' : String(r.data.joiningFeePayNow), joiningFeeDeductionPercent: String(r.data.joiningFeeDeductionPercent ?? 20),
    })).catch((e) => triggerToast(e.message || 'Could not load joining fee settings', { type: 'error' }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!form) return <div style={{ ...card, color: '#64748b', fontSize: 13 }}>Loading settings…</div>;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const save = async () => {
    setBusy(true);
    try {
      await adminPut('/rider-wallets/joining-fees/settings', {
        joiningFeeEnabled: form.joiningFeeEnabled, joiningFee: Number(form.joiningFee || 0),
        joiningFeePayNow: form.joiningFeePayNow === '' ? null : Number(form.joiningFeePayNow), joiningFeeDeductionPercent: Number(form.joiningFeeDeductionPercent),
      });
      triggerToast('Joining fee settings saved');
    } catch (err) { triggerToast(err.message || 'Could not save', { type: 'error' }); }
    finally { setBusy(false); }
  };
  const label = { fontSize: 12, fontWeight: 700, display: 'flex', flexDirection: 'column', gap: 4 };
  return <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: 12 }}>
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800 }}>
      <input type="checkbox" checked={form.joiningFeeEnabled} onChange={set('joiningFeeEnabled')} /> New riders pay a joining fee
    </label>
    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
      <label style={label}>Joining fee (₹)<input type="number" min="0" step="1" value={form.joiningFee} onChange={set('joiningFee')} style={{ ...input, width: 130 }} /></label>
      <label style={label}>Pay-now price (₹, optional)<input type="number" min="0" step="1" placeholder="Same as fee" value={form.joiningFeePayNow} onChange={set('joiningFeePayNow')} style={{ ...input, width: 150 }} /></label>
      <label style={label}>Taken from each trip (%)<input type="number" min="1" max="100" step="1" value={form.joiningFeeDeductionPercent} onChange={set('joiningFeeDeductionPercent')} style={{ ...input, width: 130 }} /></label>
    </div>
    <p style={{ margin: 0, fontSize: 12, color: '#64748b' }}>Riders who pay now pay the pay-now price (a lower price rewards paying up front). Riders who choose earnings have this share of each delivered trip kept until the full fee is paid. Changes apply to riders who choose after saving; approved riders never pay. A rejected application gets its online payment refunded automatically.</p>
    <div><button type="button" style={btn('primary')} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button></div>
  </div>;
}

export default function RiderJoiningFeesSection() {
  const { triggerToast } = useAdmin();
  const [status, setStatus] = useState('open');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const load = useCallback(async () => {
    try { setData((await adminGet('/rider-wallets/joining-fees' + qs({ status, q, page }))).data); }
    catch (err) { triggerToast(err.message || 'Could not load joining fees', { type: 'error' }); }
  }, [status, q, page]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);

  return <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
    <h3 style={{ margin: 0, fontSize: 16 }}>Rider joining fee</h3>
    <Settings />
    {data ? <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
      <div style={{ ...card, flex: '1 1 200px' }}><div style={{ fontSize: 12, color: '#64748b', fontWeight: 600 }}>Still owed (from earnings)</div><div style={{ fontSize: 22, fontWeight: 800 }}>{rupees(data.totals.owedPaise)}</div></div>
      <div style={{ ...card, flex: '1 1 200px' }}><div style={{ fontSize: 12, color: '#64748b', fontWeight: 600 }}>Collected so far</div><div style={{ fontSize: 22, fontWeight: 800 }}>{rupees(data.totals.collectedPaise)}</div></div>
    </div> : null}
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
      <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} style={input}>
        <option value="open">Still owed</option><option value="paid">Paid</option><option value="refunded">Refunded</option><option value="waived">Waived</option><option value="all">All</option>
      </select>
      <input placeholder="Search name or phone" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} style={{ ...input, width: 220 }} />
    </div>
    <div style={{ ...card, padding: 0, overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, minWidth: 720 }}>
        <thead><tr style={{ background: '#f8fafc', textAlign: 'left' }}>{['Rider', 'Choice', 'Fee', 'Paid', 'Left', 'Status', ''].map((h) => <th key={h} style={{ padding: 10, fontSize: 12, color: '#475569' }}>{h}</th>)}</tr></thead>
        <tbody>
          {data && !data.rows.length ? <tr><td colSpan={7} style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>Nothing here.</td></tr> : null}
          {(data?.rows || []).map((r) => <tr key={r._id} style={{ borderTop: '1px solid #f1f5f9' }}>
            <td style={{ padding: 10 }}><div style={{ fontWeight: 700 }}>{r.riderName}</div><div style={{ fontSize: 12, color: '#64748b' }}>{[r.riderPhone, r.vehicleType, r.applicationStatus].filter(Boolean).join(' · ')}</div></td>
            <td style={{ padding: 10 }}>{feeChoiceLabel(r.choice)}{r.choice === 'from_earnings' ? ` · ${r.deductionPercent}%` : ''}</td>
            <td style={{ padding: 10 }}>{rupees(r.totalPaise)}</td>
            <td style={{ padding: 10 }}>{rupees(r.collectedPaise)}<div style={{ fontSize: 12, color: '#64748b' }}>{r.paidOnlinePaise ? `online ${rupees(r.paidOnlinePaise)}` : ''}{r.paidOnlinePaise && r.paidFromEarningsPaise ? ' · ' : ''}{r.paidFromEarningsPaise ? `earnings ${rupees(r.paidFromEarningsPaise)}` : ''}</div></td>
            <td style={{ padding: 10, fontWeight: 800 }}>{r.remainingPaise ? rupees(r.remainingPaise) : '—'}</td>
            <td style={{ padding: 10, fontWeight: 700, color: (FEE_STATUS[r.status] || [])[1] }}>{(FEE_STATUS[r.status] || [r.status])[0]}<div style={{ fontSize: 12, color: '#64748b', fontWeight: 400 }}>{r.paidAt ? `on ${when(r.paidAt)}` : r.waivedReason || ''}</div></td>
            <td style={{ padding: 10 }}>{['due', 'pending_payment'].includes(r.status) ? <WaiveJoiningFee partnerId={r.partnerId} onDone={load} /> : null}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
    {data && data.totalPages > 1 ? <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      <button type="button" style={btn()} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
      <span style={{ fontSize: 13 }}>Page {data.page} of {data.totalPages}</span>
      <button type="button" style={btn()} disabled={page >= data.totalPages} onClick={() => setPage((p) => p + 1)}>Next</button>
    </div> : null}
  </section>;
}

/** Rider detail → Payout tab: this rider's joining fee, its history, and Waive. `fee` is getDeliveryPartnerDetail's joiningFee. */
export function RiderJoiningFeePanel({ rider, onChanged }) {
  const fee = rider?.joiningFee;
  if (!fee) return null;
  const [text, color] = FEE_STATUS[fee.status] || [fee.status, '#0f172a'];
  return <div style={{ ...card, marginTop: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
      <strong>Joining fee</strong>
      <span style={{ fontWeight: 800, color }}>{text}</span>
    </div>
    <div style={{ fontSize: 13 }}>
      {feeChoiceLabel(fee.choice)}{fee.choice === 'from_earnings' ? ` (${fee.deductionPercent}% of each trip)` : ''} · fee {rupees(fee.totalPaise)} · paid {rupees(fee.collectedPaise)}
      {fee.remainingPaise ? ` · ${rupees(fee.remainingPaise)} left` : ''}
    </div>
    {['due', 'pending_payment'].includes(fee.status) ? <div><WaiveJoiningFee partnerId={rider._id} onDone={onChanged} /></div> : null}
    {fee.history?.length ? <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: '#475569' }}>
      {fee.history.slice(0, 10).map((h, i) => <li key={i}>{when(h.at)} · {String(h.event || '').replace(/_/g, ' ')}{h.amountPaise ? ` ${rupees(h.amountPaise)}` : ''}{h.note ? ` · ${h.note}` : ''}</li>)}
    </ul> : null}
  </div>;
}
