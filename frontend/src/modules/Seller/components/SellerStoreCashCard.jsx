import React, { useCallback, useEffect, useState } from 'react';
import { apiUrl } from '../../../utils/api';
import { boundedFetch } from '../../../utils/portalRequests';
import { getPortalToken } from '../../../utils/portalSession';
import { openRazorpayCheckout } from '../../../utils/razorpayCheckout';
import { feedback } from '../../../utils/feedback';
import { formatDate } from '../../../utils/dateFormat';

/**
 * Store cash (backend services/storeCash.service.js; same as the seller app's Store cash screen). COD the store
 * collected on Quick orders it delivered itself: the store keeps the cash and Bulkimart's share comes out of its
 * payouts. When its earnings do not cover the share yet, it can pay now with Razorpay (UPI QR, UPI apps, cards).
 * Hidden for stores that never delivered a COD order themselves.
 */
const money = (rupees) => `₹${Number(rupees || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const headers = () => ({ Authorization: `Bearer ${getPortalToken('seller') || ''}`, 'Content-Type': 'application/json' });
const request = async (path, options = {}) => {
  const r = await boundedFetch(apiUrl(`/api/sellers/store-cash${path}`), { ...options, headers: headers() });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.success === false) throw new Error(body.message || 'Could not load your store cash');
  return body.data;
};

const card = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: 16, display: 'flex', flexDirection: 'column', gap: 8, margin: '16px 0', textAlign: 'left' };
const row = { display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 14 };
const notice = (tone) => ({ margin: 0, padding: '10px 12px', borderRadius: 10, fontSize: 13, fontWeight: 600, background: tone === 'error' ? '#fef2f2' : tone === 'info' ? '#f1f5f9' : '#f0fdf4', color: tone === 'error' ? '#b91c1c' : tone === 'info' ? '#334155' : '#166534' });
const btn = { padding: '12px 16px', borderRadius: 10, border: 'none', background: '#078ccb', color: '#fff', fontWeight: 800, fontSize: 15, cursor: 'pointer', alignSelf: 'flex-start' };

export default function SellerStoreCashCard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setData(await request('')); setError(''); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const pay = async () => {
    setBusy(true); setError('');
    try {
      const { checkout } = await request('/payments', { method: 'POST', body: '{}' });
      const result = await openRazorpayCheckout(checkout, headers());
      if (result.ok) feedback.notify('Payment received. Thank you!', { type: 'success' });
      else if (!result.cancelled) setError(result.message);
    } catch (e) {
      setError(e.message || 'The payment could not be started.');
    } finally {
      setBusy(false);
      load();
    }
  };

  if (!data?.orders) return null;
  return (
    <section style={card} aria-label="Store cash">
      <h3 style={{ margin: 0 }}>Cash you collected</h3>
      <p style={{ margin: 0, fontSize: 13, color: '#475569' }}>When your store delivers a cash-on-delivery order itself, you keep the cash. Bulkimart's share (commission, taxes and COD fee) is taken from your next payout. You never hand cash over.</p>
      <div style={row}><span>Orders</span><strong>{data.orders}</strong></div>
      <div style={row}><span>Cash kept by you</span><strong>{money(data.cashKept)}</strong></div>
      <div style={row}><span>Bulkimart's share</span><strong>{money(data.bulkimartShare)}</strong></div>
      {data.paidOnline > 0 && <div style={row}><span>Paid online</span><strong>{money(data.paidOnline)}</strong></div>}
      {data.coveredByEarnings > 0 && <div style={row}><span>Comes out of your next payout</span><strong>{money(data.coveredByEarnings)}</strong></div>}
      {data.owed > 0 ? <>
        <div style={{ ...row, fontSize: 16 }}><span>Owed to Bulkimart now</span><strong style={{ color: '#b45309' }}>{money(data.owed)}</strong></div>
        <p style={{ margin: 0, fontSize: 13, color: '#475569' }}>Your earnings don't cover this yet. It will come out of your future payouts, or pay it now by UPI (scan the QR), card or net banking.</p>
        {data.canPayOnline
          ? <button type="button" style={btn} disabled={busy} onClick={pay}>{busy ? 'Opening payment…' : `Pay ${money(data.owed)} now`}</button>
          : <p style={notice('info')}>Online payment is not available right now. The amount will come out of your next payout.</p>}
      </> : <p style={notice('success')}>Nothing to pay now. Any share still due comes out of your next payout.</p>}
      {error && <p role="alert" style={notice('error')}>{error}</p>}
      {data.recent?.length > 0 && <details>
        <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 700 }}>Orders ({data.recent.length})</summary>
        {data.recent.map((o) => <div key={o._id} style={{ ...row, fontSize: 13, padding: '4px 0' }}>
          <span>{o.orderNo}{o.deliveredAt ? ` · ${formatDate(o.deliveredAt)}` : ''}</span>
          <span>{money(o.cash)}{o.recorded ? ` · share ${money(o.share)}` : ' · being recorded'}</span>
        </div>)}
      </details>}
    </section>
  );
}
