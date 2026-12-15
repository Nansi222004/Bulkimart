import React, { useCallback, useEffect, useState } from 'react';
import { adminGet, adminPost, qs } from '../../../utils/adminApi';
import { useAdmin } from '../context/AdminContext';

/**
 * Assignment & cancellation rules (owner decisions of 2026-12-15).
 *  - Rules: how far riders are searched (in steps, up to a cap), how many riders get an order at once, the rider's
 *    free cancellations a day and the charge after them, and the seller's free cancellations of accepted orders
 *    and the penalty after them (off until switched on here).
 *  - Cancellations: every rider and seller cancellation that counts. Accident / breakdown / emergency claims wait
 *    here for a decision (excuse it, or count it). Any charge can be reversed; money already taken goes back.
 * Server: GET/POST /api/admin/dispatch-policy, GET /api/admin/cancellations, POST /api/admin/cancellations/:id/decision.
 */
const rupees = (paise) => '₹' + ((Number(paise) || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—');
const card = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: '14px 16px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' };
const input = { padding: '7px 9px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, width: 110 };
const btn = (kind) => ({ padding: '7px 12px', borderRadius: 8, fontWeight: 700, fontSize: 12.5, cursor: 'pointer',
  border: kind === 'primary' ? 'none' : kind === 'danger' ? '1px solid #fca5a5' : '1px solid #cbd5e1',
  background: kind === 'primary' ? '#10b981' : '#fff', color: kind === 'primary' ? '#fff' : kind === 'danger' ? '#b91c1c' : '#0f172a' });

const STATUS = {
  free: ['Free', '#0f766e', '#ccfbf1'], charged: ['Charged', '#b91c1c', '#fee2e2'], pending_review: ['Needs review', '#92400e', '#fef3c7'],
  excused: ['Excused', '#475569', '#f1f5f9'], reversed: ['Reversed', '#475569', '#f1f5f9'], warning: ['Warning', '#92400e', '#fef3c7'],
  not_charged: ['Over limit (penalty off)', '#b45309', '#ffedd5'],
};

// [key, label, unit, help] — money is entered in rupees and stored in paise.
const NUMBERS = [
  ['maxRadiusKm', 'Furthest rider distance', 'km', 'Riders beyond this are never offered an order. Past it, the order comes to you.'],
  ['stepKm', 'Search widens by', 'km', 'Nearest riders first; the search grows by this step up to the furthest distance.'],
  ['batchSize', 'Riders offered at once', 'riders', 'The next riders get it when these let the 60-second window pass. Fewest orders today go first.'],
  ['riderFreeCancelsPerDay', 'Rider: free cancellations a day', '', 'Counted per India-time day, reset at midnight. Accident, breakdown and emergency wait for your review.'],
  ['riderCancelChargePaise', 'Rider: charge after that', '₹', 'Taken from the rider\'s next trip earnings, never from COD cash.'],
  ['sellerFreeCancels', 'Seller: free cancellations of accepted orders', '', 'Warnings only. Rejecting a new order does not count.'],
  ['sellerWindowDays', 'Seller: counted over', 'days', ''],
  ['sellerPenaltyPaise', 'Seller: penalty after that', '₹', 'Deducted from the seller\'s payable earnings, only while switched on below.'],
];
const isMoney = (key) => key.endsWith('Paise');
// The rules page in three parts; each part's on/off switch sits with its numbers.
const GROUPS = [
  ['Rider assignment', ['maxRadiusKm', 'stepKm', 'batchSize']],
  ['Rider cancellations', ['riderFreeCancelsPerDay', 'riderCancelChargePaise'],
    ['riderChargesEnabled', 'Charge riders for extra cancellations', 'Off (default): rider cancellations are still counted and shown, but never charged.']],
  ['Seller cancellations', ['sellerFreeCancels', 'sellerWindowDays', 'sellerPenaltyPaise'],
    ['sellerPenaltyEnabled', 'Charge sellers for extra cancellations', 'Off (default): sellers over the limit are warned and you are alerted, but nothing is deducted.']],
];

function Rules() {
  const { triggerToast } = useAdmin();
  const [form, setForm] = useState(null);
  const [saved, setSaved] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const { data } = await adminGet('/dispatch-policy');
      const values = data?.active || {};
      const next = Object.fromEntries(Object.entries(values || {}).map(([k, v]) => [k, isMoney(k) ? String(Number(v) / 100) : typeof v === 'number' ? String(v) : v]));
      setForm(next); setSaved(data);
    } catch (err) { triggerToast(err.message || 'Could not load the rules', { type: 'error' }); }
  }, [triggerToast]);
  useEffect(() => { load(); }, [load]);
  if (!form) return <div style={card}>Loading rules…</div>;

  const save = async () => {
    const body = {};
    for (const [key] of NUMBERS) body[key] = isMoney(key) ? Math.round(Number(form[key]) * 100) : Number(form[key]);
    body.riderChargesEnabled = Boolean(form.riderChargesEnabled);
    body.sellerPenaltyEnabled = Boolean(form.sellerPenaltyEnabled);
    setBusy(true);
    try { await adminPost('/dispatch-policy', body); triggerToast('Rules saved'); await load(); }
    catch (err) { triggerToast(err.message || 'Could not save the rules', { type: 'error' }); }
    finally { setBusy(false); }
  };
  const toggle = (key, label, help) => (
    <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}>
      <input type="checkbox" checked={Boolean(form[key])} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.checked }))} style={{ marginTop: 3 }} />
      <span><strong>{label}</strong><br /><span style={{ fontSize: 12, color: '#64748b' }}>{help}</span></span>
    </label>
  );
  return (
    <div style={{ ...card, display: 'grid', gap: 14 }}>
      <div>
        <h3 style={{ margin: 0 }}>Rules and on/off switches</h3>
        <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748b' }}>Sellers never pick riders: orders go to riders automatically. These numbers apply from the next order or cancellation.{saved?.history?.[0]?.createdAt ? ` Last changed ${when(saved.history[0].createdAt)}${saved.history[0].updatedBy?.name ? ` by ${saved.history[0].updatedBy.name}` : ''}.` : ''}</p>
      </div>
      {GROUPS.map(([title, keys, toggleArgs]) => (
        <div key={title} style={{ display: 'grid', gap: 10, borderTop: '1px solid #e2e8f0', paddingTop: 12 }}>
          <h4 style={{ margin: 0 }}>{title}</h4>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14 }}>
            {NUMBERS.filter(([key]) => keys.includes(key)).map(([key, label, unit, help]) => (
              <label key={key} style={{ display: 'grid', gap: 4 }}>
                <span style={{ fontWeight: 700, fontSize: 13 }}>{label}</span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {unit === '₹' ? <span>₹</span> : null}
                  <input style={input} inputMode="numeric" value={form[key] ?? ''} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value.replace(/[^0-9.]/g, '') }))} />
                  {unit && unit !== '₹' ? <span style={{ fontSize: 13, color: '#64748b' }}>{unit}</span> : null}
                </span>
                {help ? <span style={{ fontSize: 12, color: '#64748b' }}>{help}</span> : null}
              </label>
            ))}
          </div>
          {toggleArgs ? toggle(...toggleArgs) : null}
        </div>
      ))}
      <div><button type="button" style={btn('primary')} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save rules'}</button></div>
    </div>
  );
}

function Decision({ row, onDone }) {
  const { triggerToast } = useAdmin();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const decide = async (action, okText) => {
    if (note.trim().length < 3) { triggerToast('Add a short note for this decision', { type: 'error' }); return; }
    setBusy(true);
    try { await adminPost(`/cancellations/${row._id}/decision`, { action, note: note.trim() }); triggerToast(okText); onDone(); }
    catch (err) { triggerToast(err.message || 'Could not save the decision', { type: 'error' }); }
    finally { setBusy(false); }
  };
  const sellerExcusable = row.party === 'seller' && ['warning', 'not_charged', 'charged'].includes(row.status);
  if (row.status !== 'pending_review' && row.status !== 'charged' && !sellerExcusable) return null;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 8 }}>
      <input style={{ ...input, width: 240 }} placeholder="Note (required)" value={note} onChange={(e) => setNote(e.target.value.slice(0, 500))} />
      {row.status === 'pending_review' ? <>
        <button type="button" style={btn('primary')} disabled={busy} onClick={() => decide('excuse', 'Excused: not counted')}>Excuse (not counted)</button>
        <button type="button" style={btn('danger')} disabled={busy} onClick={() => decide('count', 'Counted as a cancellation')}>Count it</button>
      </> : <>
        {sellerExcusable ? <button type="button" style={btn('primary')} disabled={busy} onClick={() => decide('excuse', 'Excused: no longer counted')}>Excuse (genuine emergency)</button> : null}
        {row.status === 'charged' ? <button type="button" style={btn('danger')} disabled={busy} onClick={() => decide('reverse', 'Charge reversed')}>Reverse charge</button> : null}
      </>}
    </div>
  );
}

function Cancellations({ initialParty = '' }) {
  const { triggerToast } = useAdmin();
  const [party, setParty] = useState(initialParty);
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const load = useCallback(async () => {
    try { const { data: d } = await adminGet(`/cancellations${qs({ party, status, page, limit: 20 })}`); setData(d); }
    catch (err) { triggerToast(err.message || 'Could not load cancellations', { type: 'error' }); }
  }, [party, status, page, triggerToast]);
  useEffect(() => { load(); }, [load]);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  const select = { ...input, width: 'auto' };
  return (
    <div style={{ ...card, display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
        <div>
          <h3 style={{ margin: 0 }}>Cancellations</h3>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748b' }}>Riders cancelling a trip, and sellers cancelling an order after accepting it.{data?.pendingReview ? ` ${data.pendingReview} waiting for your review.` : ''}</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <select style={select} value={party} onChange={(e) => { setParty(e.target.value); setPage(1); }}><option value="">Riders and sellers</option><option value="rider">Riders</option><option value="seller">Sellers</option></select>
          <select style={select} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">Any status</option>{Object.entries(STATUS).map(([k, [label]]) => <option key={k} value={k}>{label}</option>)}
          </select>
          <button type="button" style={btn()} onClick={load}>Refresh</button>
        </div>
      </div>
      {!data ? <div>Loading…</div> : !data.rows.length ? <div style={{ color: '#64748b' }}>No cancellations here.</div> : data.rows.map((row) => {
        const [label, fg, bg] = STATUS[row.status] || [row.status, '#0f172a', '#f1f5f9'];
        return (
          <div key={row._id} style={{ borderTop: '1px solid #f1f5f9', paddingTop: 10 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 11, fontWeight: 800, padding: '2px 8px', borderRadius: 999, background: bg, color: fg }}>{label}</span>
              <strong>{row.party === 'rider' ? 'Rider' : 'Seller'}: {row.who?.name}</strong>
              {row.who?.phone ? <a href={`tel:${row.who.phone}`} style={{ fontSize: 13 }}>{row.who.phone}</a> : null}
              {row.who?.vehicleNo ? <span style={{ fontSize: 12, color: '#64748b' }}>{row.who.vehicleNo}</span> : null}
              <span style={{ fontSize: 12, color: '#64748b' }}>{when(row.createdAt)}</span>
            </div>
            <div style={{ fontSize: 13, marginTop: 4 }}>
              {row.reference ? <><code>{row.reference}</code> · </> : null}{row.reason || row.reasonCode || 'No reason'}
              {row.countNo ? ` · cancellation ${row.countNo}${row.party === 'rider' ? ' that day' : ' in the window'}` : ''}
              {row.amountPaise ? ` · ${rupees(row.amountPaise)}${row.party === 'rider' ? ` (${rupees(row.collectedPaise)} taken so far)` : ''}` : ''}
            </div>
            {row.review?.at ? <div style={{ fontSize: 12, color: '#64748b' }}>Decided {when(row.review.at)}{row.review.by?.name ? ` by ${row.review.by.name}` : ''}: {row.review.action} — “{row.review.note}”</div> : null}
            <Decision row={row} onDone={load} />
          </div>
        );
      })}
      {pages > 1 ? <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <button type="button" style={btn()} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
        <span style={{ fontSize: 13 }}>Page {page} of {pages}</span>
        <button type="button" style={btn()} disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</button>
      </div> : null}
    </div>
  );
}

function CashRow({ row, onDone }) {
  const { triggerToast } = useAdmin();
  const [busy, setBusy] = useState(false);
  // Only for a delivery whose cash failed to record (the store's earnings for it wait until it is recorded).
  const record = async () => {
    setBusy(true);
    try {
      const { message } = await adminPost(`/seller-cod/${row._id}/record`, {});
      triggerToast(message || 'Recorded'); onDone();
    } catch (err) { triggerToast(err.message || 'Could not record the cash', { type: 'error' }); }
    finally { setBusy(false); }
  };
  return (
    <div style={{ borderTop: '1px solid #f1f5f9', paddingTop: 10, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
      <strong>{row.store?.name}</strong>
      {row.store?.phone ? <a href={`tel:${row.store.phone}`} style={{ fontSize: 13 }}>{row.store.phone}</a> : null}
      <code>{row.orderNo}</code>
      <span style={{ fontSize: 13 }}>Cash <strong>{rupees(row.duePaise)}</strong></span>
      {row.recorded
        ? <span style={{ fontSize: 13 }}>Bulkimart share <strong>{rupees(row.sharePaise || 0)}</strong></span>
        : <button type="button" style={btn('primary')} disabled={busy} onClick={record}>Record now</button>}
      <span style={{ fontSize: 12, color: '#64748b' }}>Delivered {when(row.deliveredAt)} · {row.recorded ? `set against payouts · earnings ${row.earnings}` : 'not recorded yet: the store\'s earnings for it wait'}</span>
    </div>
  );
}
function StoreCash() {
  const [data, setData] = useState(null);
  const load = useCallback(async () => {
    try { const { data: d } = await adminGet(`/seller-cod${qs({ limit: 50 })}`); setData(d); }
    // Store cash is a finance permission: someone with delivery access only sees why the list is empty.
    catch (err) { setData({ rows: [], error: err.message || 'Could not load store cash' }); }
  }, []);
  useEffect(() => { load(); }, [load]);
  return (
    <div style={{ ...card, display: 'grid', gap: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <div>
          <h3 style={{ margin: 0 }}>Store cash</h3>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748b' }}>Cash on delivery a store collected when it delivered the order itself. Riders are never charged for it. The store keeps the cash; Bulkimart's share comes out of the store's payouts automatically, or the store pays it online (Razorpay). Nothing to confirm by hand.</p>
        </div>
        <button type="button" style={btn()} onClick={load}>Refresh</button>
      </div>
      {!data ? <div>Loading…</div> : data.error ? <div style={{ color: '#b45309' }}>{data.error}</div> : !data.rows.length ? <div style={{ color: '#64748b' }}>No store-delivered cash orders yet.</div>
        : data.rows.map((row) => <CashRow key={row._id} row={row} onDone={load} />)}
    </div>
  );
}

// One component, three admin pages:
//  - view 'rules'  (Settings › Cancellation Rules): every number and on/off switch, in one place.
//  - view 'rider'  (Delivery Operations › Rider Cancellations): the list only, starting on riders.
//  - view 'seller' (Sellers › Seller Cancellations): the list only, starting on sellers, plus store-collected cash.
export default function DispatchRulesTab({ view = 'rules' }) {
  const { setActiveTab } = useAdmin();
  if (view === 'rules') {
    return (
      <div style={{ display: 'grid', gap: 16 }}>
        <div>
          <h2 style={{ margin: 0 }}>Assignment & cancellation rules</h2>
          <p style={{ margin: '4px 0 0', color: '#64748b', fontSize: 13 }}>The only place to change these rules. The rider and seller cancellation lists are under Delivery Operations and Sellers.</p>
        </div>
        <Rules />
      </div>
    );
  }
  const seller = view === 'seller';
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
        <div>
          <h2 style={{ margin: 0 }}>{seller ? 'Seller cancellations' : 'Rider cancellations'}</h2>
          <p style={{ margin: '4px 0 0', color: '#64748b', fontSize: 13 }}>{seller
            ? 'Stores that cancelled an order after accepting it. Each one also reaches you as an urgent alert.'
            : 'Riders who cancelled a trip. Accident, breakdown and emergency claims wait here for your decision.'}</p>
        </div>
        <button type="button" style={btn('ghost')} onClick={() => setActiveTab('cancellation-rules')}>Change rules</button>
      </div>
      <Cancellations key={view} initialParty={seller ? 'seller' : 'rider'} />
      {seller ? <StoreCash /> : null}
    </div>
  );
}
