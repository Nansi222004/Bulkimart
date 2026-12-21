import React, { useCallback, useEffect, useState } from 'react';
import ModalPortal from '../../../components/ModalPortal';
import { apiUrl } from '../../../utils/api';
import { boundedFetch } from '../../../utils/portalRequests';
import { openRazorpayCheckout } from '../../../utils/razorpayCheckout';
import { useDelivery } from '../context/DeliveryContext';
import { formatDateTime } from '../../../utils/dateFormat';

/**
 * Deposit to Bulkimart (same as the rider app's DepositScreen; backend services/riderDeposit.service.js).
 * Shop-order COD cash is cleared first (whole orders, oldest first), then the parcel debt.
 *   - UPI: Razorpay, counted as soon as the server verifies it (unblocks COD orders at once).
 *   - Cash: with a receipt photo, where and to whom; counted only after Bulkimart confirms it.
 *   - Both: the cash part is sent for confirmation and the UPI part is paid now.
 */
const rupees = (paise) => `₹${((Number(paise) || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const toPaise = (text) => { const n = Number(String(text || '').replace(/,/g, '')); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0; };
const asInput = (paise) => (paise % 100 ? (paise / 100).toFixed(2) : String(paise / 100));
const token = () => localStorage.getItem('deliveryToken') || '';
const jsonHeaders = () => ({ Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' });
const request = async (path, options = {}) => {
  const r = await boundedFetch(apiUrl(`/api/delivery/deposits${path}`), { ...options, headers: options.body instanceof FormData ? { Authorization: `Bearer ${token()}` } : jsonHeaders() });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.success === false) throw new Error(body.message || 'Could not reach Bulkimart');
  return body.data;
};
const STATUS = { paid: 'Received', confirmed: 'Confirmed', pending_confirmation: 'Waiting for confirmation', rejected: 'Not confirmed', failed: 'Payment failed', pending_payment: 'Not paid' };

const sheet = { padding: 20, borderRadius: 20, maxHeight: '90vh', overflowY: 'auto', textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 12 };
const row = { display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 15 };
const notice = (tone) => ({ padding: '10px 12px', borderRadius: 10, fontSize: 13, fontWeight: 600, background: tone === 'error' ? '#fef2f2' : tone === 'info' ? '#eff6ff' : '#f0fdf4', color: tone === 'error' ? '#b91c1c' : tone === 'info' ? '#1d4ed8' : '#166534' });
const input = { width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid #cbd5e1', fontSize: 15, boxSizing: 'border-box' };
const label = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, fontWeight: 700, color: '#334155' };
const tab = (on) => ({ flex: 1, padding: '10px 0', borderRadius: 10, border: `1.5px solid ${on ? '#078ccb' : '#cbd5e1'}`, background: on ? '#078ccb' : '#fff', color: on ? '#fff' : '#0f172a', fontWeight: 800, cursor: 'pointer' });
const chip = { padding: '6px 12px', borderRadius: 999, border: '1px solid #078ccb', background: '#eaf9fe', color: '#078ccb', fontWeight: 700, fontSize: 13, cursor: 'pointer' };

export const DepositModal = ({ isOpen, onClose }) => {
  const { triggerToast, refreshRiderFinances } = useDelivery();
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [method, setMethod] = useState('upi');
  const [upi, setUpi] = useState('');
  const [cash, setCash] = useState('');
  const [place, setPlace] = useState({ location: '', receiverName: '', note: '' });
  const [receipt, setReceipt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  const load = useCallback(async () => {
    try { setState(await request('')); setError(''); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { if (isOpen) load(); }, [isOpen, load]);

  const onlineOk = state?.onlineAvailable !== false;
  const cashBlocked = Boolean(state?.pendingCash);
  const methods = [['upi', 'UPI'], ['cash', 'Cash'], ['both', 'Both']].filter(([key]) => (key === 'upi' ? onlineOk : key === 'cash' ? !cashBlocked : onlineOk && !cashBlocked));
  useEffect(() => { if (methods.length && !methods.some(([key]) => key === method)) setMethod(methods[0][0]); }, [methods, method]);

  if (!isOpen) return null;
  const usesUpi = method === 'upi' || method === 'both';
  const usesCash = method === 'cash' || method === 'both';
  const upiPaise = usesUpi ? toPaise(upi) : 0;
  const cashPaise = usesCash ? toPaise(cash) : 0;
  const totalPaise = upiPaise + cashPaise;
  const max = state?.maxDepositPaise || 0;

  const preset = (paise) => {
    setFormError('');
    if (method === 'cash') setCash(asInput(paise)); else if (method === 'upi') setUpi(asInput(paise));
    else { const c = Math.min(toPaise(cash), paise); setCash(c ? asInput(c) : ''); setUpi(paise - c > 0 ? asInput(paise - c) : ''); }
  };
  const problem = () => {
    if (!totalPaise) return 'Enter an amount.';
    if (totalPaise > max) return `You can deposit up to ${rupees(max)} now.`;
    if (method === 'both' && (!upiPaise || !cashPaise)) return 'Enter both the UPI and the cash amount, or choose one method.';
    if ((upiPaise && upiPaise < 100) || (cashPaise && cashPaise < 100)) return 'Each part must be at least ₹1.';
    if (usesCash) {
      if (place.location.trim().length < 3) return 'Enter where you deposited the cash.';
      if (place.receiverName.trim().length < 2) return 'Enter who received the cash.';
      if (!receipt) return 'Add a photo of the deposit receipt.';
      if (!/^image\/(jpeg|png|webp)$/.test(receipt.type)) return 'The receipt must be a JPEG, PNG or WEBP photo.';
    }
    return '';
  };
  const submit = async () => {
    const p = problem();
    if (p) { setFormError(p); return; }
    setBusy(true); setFormError('');
    const groupRef = method === 'both' ? `G${Date.now().toString(36)}` : undefined;
    try {
      if (cashPaise) {
        const fd = new FormData();
        fd.append('amount', String(cashPaise / 100)); fd.append('location', place.location.trim()); fd.append('receiverName', place.receiverName.trim());
        if (place.note.trim()) fd.append('note', place.note.trim());
        if (groupRef) fd.append('groupRef', groupRef);
        fd.append('receipt', receipt);
        await request('/cash', { method: 'POST', body: fd });
        triggerToast?.(`Cash ${rupees(cashPaise)} sent. It counts once Bulkimart confirms it.`);
        setCash(''); setReceipt(null); setPlace({ location: '', receiverName: '', note: '' });
      }
      if (upiPaise) {
        const { checkout } = await request('/online/checkout', { method: 'POST', body: JSON.stringify({ amount: upiPaise / 100, ...(groupRef ? { groupRef } : {}) }) });
        const result = await openRazorpayCheckout(checkout, jsonHeaders());
        if (result.ok) { triggerToast?.(`${rupees(upiPaise)} received. Thank you!`); setUpi(''); }
        else if (result.cancelled) triggerToast?.('UPI payment cancelled. Nothing was taken.');
        else setFormError(result.message || 'Payment failed');
      }
    } catch (e) {
      setFormError(e.message || 'The deposit could not be sent.');
    } finally {
      setBusy(false);
      load(); refreshRiderFinances?.().catch?.(() => {});
    }
  };

  return <ModalPortal className="delivery-modal-overlay"><section className="delivery-order-ping-modal-sheet" role="dialog" aria-modal="true" aria-labelledby="deposit-title" style={sheet}>
    <h3 id="deposit-title" style={{ margin: 0 }}>Deposit to Bulkimart</h3>
    {!state ? (error ? <div style={notice('error')}>{error}</div> : <p>Loading…</p>) : <>
      <div style={row}><span>Shop-order COD cash</span><strong>{rupees(state.shopCodPaise)}</strong></div>
      <div style={row}><span>Parcel debt</span><strong>{rupees(state.parcelDebtPaise)}</strong></div>
      <div style={{ ...row, borderTop: '1px solid #e2e8f0', paddingTop: 8 }}><strong>Total outstanding</strong><strong style={{ color: '#b91c1c', fontSize: 18 }}>{rupees(state.totalPaise)}</strong></div>
      {state.codBlocked ? <div style={notice('error')}>COD BLOCKED above {rupees(state.codLimitPaise)}. Deposit at least {rupees(state.unblockPaise)} by UPI to get COD orders again now.</div> : null}
      {state.pendingCash ? <div style={notice('info')}>Cash {rupees(state.pendingCash.amountPaise)} at {state.pendingCash.cash?.location} is waiting for confirmation. It is not counted until Bulkimart confirms it.</div> : null}
      {state.creditPaise > 0 ? <small>{rupees(state.creditPaise)} already deposited is counted and will settle your next order in full.</small> : null}
      <small>Shop-order COD is cleared first, oldest order first, then parcel debt.</small>

      {state.totalPaise > 0 && max > 0 ? <>
        <div role="radiogroup" style={{ display: 'flex', gap: 8 }}>
          {methods.map(([key, text]) => <button key={key} type="button" role="radio" aria-checked={method === key} style={tab(method === key)} onClick={() => { setMethod(key); setFormError(''); }}>{text}</button>)}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {state.unblockPaise > 0 && state.unblockPaise < max ? <button type="button" style={chip} onClick={() => preset(state.unblockPaise)}>Unblock {rupees(state.unblockPaise)}</button> : null}
          {state.shopCodPaise > 0 && state.shopCodPaise < max ? <button type="button" style={chip} onClick={() => preset(state.shopCodPaise)}>Shop COD {rupees(state.shopCodPaise)}</button> : null}
          <button type="button" style={chip} onClick={() => preset(max)}>All {rupees(max)}</button>
        </div>
        {usesUpi ? <label style={label}>UPI amount (₹)<input style={input} inputMode="decimal" value={upi} onChange={(e) => { setUpi(e.target.value); setFormError(''); }} /><small style={{ fontWeight: 400 }}>Paid now with any UPI app. Counted at once.</small></label> : null}
        {usesCash ? <>
          <label style={label}>Cash amount (₹)<input style={input} inputMode="decimal" value={cash} onChange={(e) => { setCash(e.target.value); setFormError(''); }} /><small style={{ fontWeight: 400 }}>Counted only after Bulkimart confirms it received the cash.</small></label>
          <label style={label}>Where did you deposit it?<input style={input} placeholder="Hub, office or address" value={place.location} onChange={(e) => setPlace((f) => ({ ...f, location: e.target.value }))} /></label>
          <label style={label}>Who received it?<input style={input} value={place.receiverName} onChange={(e) => setPlace((f) => ({ ...f, receiverName: e.target.value }))} /></label>
          <label style={label}>Note (optional)<input style={input} value={place.note} onChange={(e) => setPlace((f) => ({ ...f, note: e.target.value }))} /></label>
          <label style={label}>Deposit receipt photo *<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => setReceipt(e.target.files?.[0] || null)} /></label>
        </> : null}
        <small>You can deposit up to {rupees(max)}.{state.pendingCashPaise ? ` (${rupees(state.pendingCashPaise)} cash is waiting.)` : ''}</small>
        {formError ? <div style={notice('error')} role="alert">{formError}</div> : null}
        <button type="button" className="delivery-primary-action-btn" disabled={busy || !totalPaise} onClick={submit}>
          {busy ? 'Please wait…' : !totalPaise ? 'Enter an amount' : method === 'both' ? `Deposit ${rupees(totalPaise)} (UPI ${rupees(upiPaise)} + cash ${rupees(cashPaise)})` : method === 'upi' ? `Pay ${rupees(totalPaise)} by UPI` : `Send cash deposit ${rupees(totalPaise)}`}
        </button>
      </> : state.totalPaise <= 0 ? <div style={notice('success')}>You do not owe Bulkimart anything right now.</div> : null}

      {state.deposits?.length ? <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <strong>Your deposits</strong>
        {state.deposits.map((d) => {
          const counted = ['paid', 'confirmed'].includes(d.status);
          return <div key={d._id} style={{ borderTop: '1px solid #e2e8f0', paddingTop: 6, fontSize: 13 }}>
            <div style={row}><span>{d.method === 'cash' ? 'Cash' : 'UPI'} · {rupees(counted ? d.receivedPaise : d.amountPaise)}</span><strong>{STATUS[d.status] || d.status}</strong></div>
            <div style={{ color: '#64748b' }}>{formatDateTime(d.createdAt)}{d.method === 'cash' && d.cash?.location ? ` · ${d.cash.location}` : ''}</div>
            {d.allocations?.length ? <div style={{ color: '#64748b' }}>Applied to {d.allocations.map((a) => (a.kind === 'shop_cod' ? a.orderNo : 'parcel debt')).join(', ')}</div> : null}
            {d.status === 'rejected' && d.rejectReason ? <div style={{ color: '#b91c1c' }}>{d.rejectReason}</div> : null}
          </div>;
        })}
      </div> : null}
    </>}
    <a href="/delivery/earnings" style={{ fontSize: 13 }}>Open COD records</a>
    <button type="button" className="delivery-secondary-action-btn" onClick={onClose}>Close</button>
  </section></ModalPortal>;
};
export default DepositModal;
