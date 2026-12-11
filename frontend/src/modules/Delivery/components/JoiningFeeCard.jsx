import React, { useCallback, useEffect, useState } from 'react';
import { apiUrl } from '../../../utils/api';
import { boundedFetch } from '../../../utils/portalRequests';
import { openRazorpayCheckout } from '../../../utils/razorpayCheckout';
import { useDelivery } from '../context/DeliveryContext';

/**
 * New riders' joining fee (same as the rider app's JoiningFeeCard; backend services/riderJoiningFee.service.js).
 *
 * mode 'register' (Check & Submit step): choose "Pay now" (Razorpay) or "Pay from earnings" (a share of each trip
 *   until it is paid). onState({ required, loaded }) tells the page whether Submit must wait.
 * mode 'earnings' (Earnings page): what is still owed, with "Pay the rest now". Hidden when nothing is owed.
 */
const rupees = (paise) => `₹${((Number(paise) || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const headers = () => ({ Authorization: `Bearer ${localStorage.getItem('deliveryToken') || ''}`, 'Content-Type': 'application/json' });
const request = async (path, options = {}) => {
  const r = await boundedFetch(apiUrl(`/api/delivery/joining-fee${path}`), { ...options, headers: headers() });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.success === false) throw new Error(body.message || 'Could not load the joining fee');
  return body.data;
};

const card = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: 16, display: 'flex', flexDirection: 'column', gap: 10, margin: '16px 0', textAlign: 'left' };
const notice = (tone) => ({ padding: '10px 12px', borderRadius: 10, fontSize: 13, fontWeight: 600, background: tone === 'error' ? '#fef2f2' : '#f0fdf4', color: tone === 'error' ? '#b91c1c' : '#166534' });
const btn = { padding: '12px 16px', borderRadius: 10, border: 'none', background: '#078ccb', color: '#fff', fontWeight: 800, fontSize: 15, cursor: 'pointer' };
const outlineBtn = { ...btn, background: '#fff', color: '#078ccb', border: '1.5px solid #078ccb' };

export default function JoiningFeeCard({ mode = 'register', onState }) {
  const { triggerToast } = useDelivery();
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await request('');
      setState(next); setError('');
      onState?.({ required: Boolean(next?.required), loaded: true });
    } catch (e) {
      setError(e.message);
      // The server still checks it on Submit; do not block the rider on a failed read.
      onState?.({ required: false, loaded: false });
    }
  }, [onState]);
  useEffect(() => { load(); }, [load]);

  const fee = state?.fee;
  const terms = state?.terms;
  useEffect(() => { if (fee?.choice && !picked) setPicked(fee.choice); }, [fee?.choice, picked]);

  const pay = async () => {
    setBusy(true); setError('');
    try {
      if (mode === 'register' && fee?.choice !== 'pay_now') await request('/choice', { method: 'POST', body: JSON.stringify({ choice: 'pay_now' }) });
      const { checkout } = await request('/checkout', { method: 'POST', body: '{}' });
      const result = await openRazorpayCheckout(checkout, headers());
      if (result.ok) triggerToast?.('Payment received. Thank you!');
      else if (!result.cancelled) setError(result.message);
    } catch (e) {
      setError(e.message || 'The payment could not be started.');
    } finally {
      setBusy(false);
      load();
    }
  };

  const chooseEarnings = async () => {
    setBusy(true); setError('');
    try {
      await request('/choice', { method: 'POST', body: JSON.stringify({ choice: 'from_earnings' }) });
      triggerToast?.('Saved: the joining fee will come from your earnings');
    } catch (e) {
      setError(e.message || 'Could not save your choice.');
    } finally {
      setBusy(false);
      load();
    }
  };

  if (!state) return error ? <p role="alert" style={notice('error')}>{error}</p> : null;

  // ---------------------------------------------------------------- Earnings page
  if (mode === 'earnings') {
    if (!fee || !['due', 'pending_payment'].includes(fee.status) || !(fee.remainingPaise > 0)) return null;
    const done = Math.min(1, fee.collectedPaise / Math.max(1, fee.totalPaise));
    return (
      <section style={card} aria-label="Joining fee">
        <strong>Joining fee</strong>
        <span>{rupees(fee.remainingPaise)} left of {rupees(fee.totalPaise)}</span>
        <div style={{ height: 8, borderRadius: 99, background: '#e2e8f0', overflow: 'hidden' }}>
          <div style={{ height: 8, width: `${Math.round(done * 100)}%`, background: '#16a34a' }} />
        </div>
        <span style={{ fontSize: 13, color: '#475569' }}>
          {fee.deductionPercent}% of each trip earning goes to the fee until it is paid. Paid so far {rupees(fee.collectedPaise)}.
        </span>
        <button type="button" style={outlineBtn} disabled={busy} onClick={pay}>{busy ? 'Please wait…' : `Pay ${rupees(fee.remainingPaise)} now`}</button>
        {error && <p role="alert" style={notice('error')}>{error}</p>}
      </section>
    );
  }

  // ---------------------------------------------------------------- Registration
  if (!terms && !fee) return null; // no joining fee right now
  if (fee && ['paid', 'waived'].includes(fee.status)) {
    return (
      <section style={card} aria-label="Joining fee">
        <strong>Joining fee</strong>
        <p style={notice('success')}>{fee.status === 'paid' ? `Joining fee paid: ${rupees(fee.totalPaise)}. Thank you!` : 'No joining fee to pay.'}</p>
      </section>
    );
  }

  const payNowPaise = terms?.payNowPaise ?? fee?.totalPaise ?? 0;
  const fullPaise = terms?.feePaise ?? fee?.totalPaise ?? 0;
  const percent = terms?.deductionPercent ?? fee?.deductionPercent ?? 0;
  const canChange = state.canChange !== false;
  const chosenEarnings = fee?.choice === 'from_earnings' && fee.status === 'due';

  return (
    <section style={card} aria-label="Joining fee" role="radiogroup">
      <strong>Joining fee</strong>
      <span style={{ fontSize: 14 }}>A one-time joining fee applies to new delivery partners. Choose how you want to pay it.</span>
      <Option
        selected={picked === 'pay_now'} disabled={!canChange || busy} onPick={() => setPicked('pay_now')}
        title="Pay now" price={rupees(payNowPaise)} oldPrice={payNowPaise < fullPaise ? rupees(fullPaise) : null}
        body="Pay online with UPI, card or net banking. Your full earnings are yours from the first trip."
      />
      <Option
        selected={picked === 'from_earnings'} disabled={!canChange || busy} onPick={() => setPicked('from_earnings')}
        title="Pay from earnings" price={rupees(fullPaise)}
        body={`Nothing to pay now. ${percent}% of each trip earning goes to the fee until ${rupees(fullPaise)} is paid. You can pay the rest any time.`}
      />
      {picked === 'pay_now' && <button type="button" style={btn} disabled={busy} onClick={pay}>{busy ? 'Please wait…' : `Pay ${rupees(payNowPaise)} now`}</button>}
      {picked === 'from_earnings' && !chosenEarnings && <button type="button" style={btn} disabled={busy} onClick={chooseEarnings}>{busy ? 'Please wait…' : 'I agree, pay from my earnings'}</button>}
      {chosenEarnings && <p style={notice('success')}>Chosen: {percent}% of each trip until {rupees(fee.totalPaise)} is paid. You can send your application now.</p>}
      {!picked && <span style={{ fontSize: 13, color: '#475569' }}>Choose an option to continue.</span>}
      {error && <p role="alert" style={notice('error')}>{error}</p>}
    </section>
  );
}

function Option({ selected, disabled, onPick, title, price, oldPrice, body }) {
  return (
    <button
      type="button" role="radio" aria-checked={selected} disabled={disabled} onClick={onPick}
      style={{
        display: 'flex', flexDirection: 'column', gap: 4, padding: 12, borderRadius: 10, textAlign: 'left', cursor: disabled ? 'default' : 'pointer',
        border: `1.5px solid ${selected ? '#078ccb' : '#cbd5e1'}`, background: selected ? '#e0f7fd' : '#fff', opacity: disabled && !selected ? 0.6 : 1,
      }}
    >
      <span style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
        <span aria-hidden style={{ width: 18, height: 18, borderRadius: 9, border: `2px solid ${selected ? '#078ccb' : '#94a3b8'}`, display: 'grid', placeItems: 'center' }}>
          {selected && <span style={{ width: 9, height: 9, borderRadius: 5, background: '#078ccb' }} />}
        </span>
        <strong style={{ flex: 1 }}>{title}</strong>
        {oldPrice && <s style={{ color: '#64748b', fontSize: 14 }}>{oldPrice}</s>}
        <strong style={{ fontSize: 17, color: '#0b3c5d' }}>{price}</strong>
      </span>
      <span style={{ fontSize: 13, color: '#475569' }}>{body}</span>
    </button>
  );
}
