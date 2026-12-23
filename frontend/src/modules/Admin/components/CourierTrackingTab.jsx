import React, { useCallback, useEffect, useRef, useState } from 'react';
import ModalPortal from '../../../components/ModalPortal';
import { useAdmin } from '../context/AdminContext';
import { adminGet, adminPost } from '../../../utils/adminApi';
import { formatDateTime } from '../../../utils/dateFormat';

/**
 * Every Shiprocket shipment in one place: courier deliveries (orders booked with Shiprocket) and return pickups.
 * Read-only apart from "Check now", which asks Shiprocket for the latest status through the same path as the
 * scheduled check. Problem parcels are decided in Shipment Exceptions; COD cash in Finance Center → Courier COD.
 */
const BUCKETS = [['all', 'All'], ['in_transit', 'On the way'], ['delivered', 'Delivered'], ['problem', 'Problem'], ['cancellation', 'Cancellation'], ['not_booked', 'Not booked yet']];
const CANCEL_STATE = {
  requested: ['amber', 'Cancellation requested'], request_rejected: ['slate', 'Cancel request declined'], cancelling: ['blue', 'Cancelling…'],
  awaiting_provider: ['amber', 'Waiting for Shiprocket to confirm'], uncertain: ['red', 'Cancel not confirmed: check again'],
  provider_rejected: ['red', 'Shiprocket refused to cancel'], provider_error: ['red', 'Cancel not sent: Shiprocket login'],
  confirmed: ['red', 'Cancelled at Shiprocket: finish'], completed: ['green', 'Cancelled'],
};
const OPEN_CANCEL = ['requested', 'cancelling', 'awaiting_provider', 'uncertain', 'provider_error', 'confirmed'];
// Same rule the server enforces (shipmentCancellation.service.js); the server re-checks every request.
const cancelAction = (row) => {
  const sr = row.shiprocket || {};
  const state = sr.cancellation?.state;
  if (!sr.orderId || row.status === 'cancelled' || state === 'completed') return null;
  if (state === 'confirmed') return 'Finish cancellation';
  if (['uncertain', 'awaiting_provider'].includes(state)) return 'Check again';
  if (state === 'cancelling') return null;
  if (['open', 'resolving'].includes(sr.exception?.status)) return null;
  if (!['preparing', 'dispatched'].includes(row.status) || (sr.trackingRank ?? -1) >= 2) return null;
  return state === 'requested' ? 'Review request' : 'Cancel shipment';
};
const ORDER_STATUS = { preparing: 'Preparing', dispatched: 'Dispatched', out_for_delivery: 'Out for delivery', delivered: 'Delivered', cancelled: 'Cancelled', returned: 'Returned' };
const EXCEPTION = { UNDELIVERED: 'Delivery failed', RTO_INITIATED: 'Returning to seller', RTO_DELIVERED: 'Returned to seller', LOST: 'Lost', DAMAGED: 'Damaged', DESTROYED: 'Destroyed', CANCELLED: 'Cancelled at Shiprocket' };
const BOOKING = { creating: 'Booking…', booked: 'Booked', uncertain: 'Booking unclear: check Shiprocket', failed: 'Booking failed', cancel_pending: 'Cancelling', cancelled: 'Cancelled' };
const when = (value) => (value ? formatDateTime(value) : '—');
const store = (seller) => seller?.storeDetails?.name || seller?.businessName || '—';
const trackLink = (url, awb) => (/^https?:\/\//i.test(url || '') ? url : awb ? `https://shiprocket.co/tracking/${encodeURIComponent(awb)}` : null);
const muted = { fontSize: 11, color: '#64748b' };

const Badge = ({ tone = 'slate', children }) => {
  const colors = { green: ['#f0fdf4', '#166534'], red: ['#fef2f2', '#b91c1c'], amber: ['#fffbeb', '#92400e'], blue: ['#eff6ff', '#1d4ed8'], slate: ['#f1f5f9', '#334155'] }[tone];
  return <span style={{ display: 'inline-block', background: colors[0], color: colors[1], borderRadius: 999, padding: '2px 8px', fontSize: 11, fontWeight: 700 }}>{children}</span>;
};

const forwardState = (row) => {
  const sr = row.shiprocket || {};
  if (['open', 'resolving'].includes(sr.exception?.status)) return <Badge tone="red">{EXCEPTION[sr.exception.type] || 'Problem'}</Badge>;
  if (row.status === 'delivered') return <Badge tone="green">Delivered</Badge>;
  if (row.status === 'cancelled') return <Badge>Cancelled</Badge>;
  if (!sr.awb || ['creating', 'assigning', 'reconciliation_required'].includes(sr.status)) return <Badge tone="amber">{sr.status === 'reconciliation_required' ? 'Booking needs a check' : 'Not booked yet'}</Badge>;
  return <Badge tone="blue">{ORDER_STATUS[row.status] || row.status}</Badge>;
};

const returnState = (row) => {
  const rb = row.reverseBooking || {};
  if (rb.deliveredAt) return <Badge tone="green">Back with seller</Badge>;
  if (['uncertain', 'failed', 'cancel_pending'].includes(rb.state)) return <Badge tone="red">{BOOKING[rb.state]}</Badge>;
  if (rb.state === 'cancelled') return <Badge>Cancelled</Badge>;
  if (rb.state === 'booked') return <Badge tone="blue">{row.inTransitAt ? 'On the way' : row.pickedUpAt ? 'Picked up' : 'Pickup booked'}</Badge>;
  return <Badge tone="amber">Not booked yet</Badge>;
};

/**
 * Cancel a booked forward shipment: Shiprocket first, then the order (refund + stock once). Also reviews a
 * customer/store request, "Check again" after a timeout, and "Finish cancellation" after a confirmed cancel.
 */
const CancelShipmentDialog = ({ row, onClose, onDone }) => {
  const { triggerToast } = useAdmin();
  const [info, setInfo] = useState(null);
  const [reason, setReason] = useState('');
  const [restock, setRestock] = useState(true);
  const [declineNote, setDeclineNote] = useState('');
  const [mode, setMode] = useState('cancel');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  useEffect(() => {
    adminGet(`/shiprocket/shipments/${row._id}/cancellation`).then((res) => {
      setInfo(res.data);
      if (res.data?.cancellation?.state === 'requested') setReason(res.data.cancellation.requestReason || '');
    }).catch((err) => { triggerToast(err.message || 'Could not load the shipment', { type: 'error' }); onClose(); });
  }, [row._id]); // eslint-disable-line react-hooks/exhaustive-deps
  const c = info?.cancellation;
  const followUp = ['uncertain', 'awaiting_provider', 'confirmed'].includes(c?.state);
  const blocked = info && !info.eligibility?.eligible && !followUp;
  const submit = async () => {
    setBusy(true); setResult(null);
    try {
      const res = mode === 'decline'
        ? await adminPost(`/shiprocket/shipments/${row._id}/cancel-request/reject`, { note: declineNote.trim() })
        : await adminPost(`/shiprocket/shipments/${row._id}/cancel`, { reason: reason.trim(), restock });
      const state = res.data?.state;
      if (mode === 'decline' || state === 'completed') { triggerToast(res.message || 'Done'); onDone(); return; }
      setResult({ tone: ['awaiting_provider', 'confirmed'].includes(state) ? 'amber' : 'red', text: res.message });
      const fresh = await adminGet(`/shiprocket/shipments/${row._id}/cancellation`); setInfo(fresh.data);
    } catch (err) {
      setResult({ tone: 'red', text: err.message || 'Could not cancel the shipment' });
    } finally { setBusy(false); }
  };
  const label = c?.state === 'confirmed' ? 'Finish cancellation' : followUp ? 'Check Shiprocket again' : 'Cancel shipment and order';
  const field = { display: 'block', fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: '#64748b', margin: '10px 0 4px' };
  return (
    <ModalPortal className="admin-modal-overlay" role="dialog" aria-modal="true" aria-label={`Cancel shipment ${row.orderNo}`}>
      <div className="admin-modal" style={{ maxWidth: 560 }}>
        <div className="admin-modal-header">
          <h3 className="admin-modal-title">Cancel shipment · {row.orderNo}</h3>
          <button type="button" className="admin-modal-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {!info ? <p>Loading…</p> : (
          <div style={{ fontSize: 12.5, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <p style={{ margin: 0 }}><b>Shipment:</b> {info.shipment.shipmentId || '—'} · <b>AWB:</b> {info.shipment.awb || '—'} · <b>Courier:</b> {info.shipment.courier || '—'}</p>
            <p style={{ margin: 0 }}><b>Order:</b> {ORDER_STATUS[info.status] || info.status} · ₹{info.amount ?? 0} {String(info.paymentMethod || '').toUpperCase()} · <b>Shiprocket says:</b> {info.shipment.trackingStatus || '—'}</p>
            {c?.state && <p style={{ margin: 0 }}><b>Cancellation:</b> <Badge tone={(CANCEL_STATE[c.state] || [])[0]}>{(CANCEL_STATE[c.state] || [c.state, c.state])[1]}</Badge>{c.attempts ? ` · ${c.attempts} attempt(s)` : ''}</p>}
            {c?.state === 'requested' && <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 10, padding: 10 }}><b>The {c.requestedBy === 'seller' ? 'store' : 'customer'} asked to cancel</b> {c.requestedAt ? `on ${when(c.requestedAt)}` : ''}: {c.requestReason}</div>}
            {c?.providerMessage && <p style={{ margin: 0, ...muted }}>Shiprocket said: {c.providerMessage}</p>}
            {c?.completionError && <p style={{ margin: 0, color: '#b91c1c' }}>Last attempt to finish failed: {c.completionError}</p>}
            {blocked ? (
              <div style={{ background: '#f1f5f9', borderRadius: 10, padding: 10 }}><b>Can’t cancel here.</b> {info.eligibility?.reason} {info.eligibility?.nextStep}</div>
            ) : (
              <>
                {c?.state === 'requested' && (
                  <div style={{ display: 'flex', gap: 14, marginTop: 6 }}>
                    <label><input type="radio" checked={mode === 'cancel'} onChange={() => setMode('cancel')} /> Approve: cancel it</label>
                    <label><input type="radio" checked={mode === 'decline'} onChange={() => setMode('decline')} /> Decline the request</label>
                  </div>
                )}
                {mode === 'decline' ? (
                  <>
                    <span style={field}>Why it is declined (the requester sees this)</span>
                    <textarea className="sa-input" rows={2} maxLength={500} value={declineNote} onChange={(e) => setDeclineNote(e.target.value)} />
                  </>
                ) : followUp ? (
                  <p style={{ margin: '6px 0 0' }}>{c.state === 'confirmed' ? 'Shiprocket has already cancelled the shipment. This finishes the Bulkimart side: cancels the order, refunds the customer and returns stock (once).' : 'Bulkimart first asks Shiprocket whether the shipment is already cancelled, and only sends the cancel again if it is not. Nothing is refunded until Shiprocket confirms.'}</p>
                ) : (
                  <>
                    <p style={{ margin: '6px 0 0' }}>Bulkimart asks Shiprocket to cancel this shipment. Only when Shiprocket confirms is the order cancelled, the customer refunded (usual rules) and notified. If Shiprocket refuses or does not answer, nothing changes.</p>
                    <span style={field}>Reason (shown to the customer)</span>
                    <textarea className="sa-input" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Customer asked to cancel before pickup" />
                    <label style={{ marginTop: 6 }}><input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} /> Put the items back in stock (the parcel has not left the seller)</label>
                  </>
                )}
                {result && <div role="status" style={{ background: result.tone === 'amber' ? '#fffbeb' : '#fef2f2', color: result.tone === 'amber' ? '#92400e' : '#b91c1c', borderRadius: 10, padding: 10 }}>{result.text}</div>}
                <button type="button" className="sa-btn-primary" style={{ marginTop: 8, background: mode === 'decline' ? undefined : '#b91c1c' }} disabled={busy || (mode === 'decline' ? declineNote.trim().length < 5 : (!followUp && reason.trim().length < 5))} onClick={submit}>
                  {busy ? 'Working…' : mode === 'decline' ? 'Decline request' : label}
                </button>
              </>
            )}
            {c?.history?.length > 0 && (
              <>
                <span style={field}>Cancellation history</span>
                <div style={{ maxHeight: 140, overflowY: 'auto', fontSize: 11.5 }}>
                  {c.history.slice().reverse().map((h, i) => <div key={i} style={{ borderBottom: '1px solid #f1f5f9', padding: '3px 0' }}>{when(h.at)} · {(CANCEL_STATE[h.state] || [h.state, h.state])[1]} · {h.by}{h.note ? ` — ${h.note}` : ''}</div>)}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </ModalPortal>
  );
};

export const CourierTrackingTab = () => {
  const { triggerToast } = useAdmin();
  const generation = useRef(0);
  const [direction, setDirection] = useState('forward');
  const [bucket, setBucket] = useState('all');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(null);
  const [history, setHistory] = useState(null);
  const [cancelling, setCancelling] = useState(null);

  const load = useCallback(async () => {
    const current = ++generation.current;
    setLoading(true);
    try {
      const params = new URLSearchParams({ direction, bucket, page: String(page), ...(search ? { q: search } : {}) });
      const res = await adminGet(`/shiprocket/shipments?${params}`);
      if (current === generation.current) setData(res.data);
    } catch (err) {
      if (current === generation.current) triggerToast(err.message || 'Could not load Shiprocket shipments', { type: 'error' });
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [direction, bucket, page, search, triggerToast]);
  useEffect(() => { load(); }, [load]);

  const checkNow = async (row) => {
    setChecking(row._id);
    try {
      const res = await adminPost(`/shiprocket/shipments/${row._id}/refresh`);
      triggerToast(res.message || 'Checked');
      load();
    } catch (err) {
      triggerToast(err.message || 'Could not check Shiprocket', { type: 'error' });
    } finally {
      setChecking(null);
    }
  };

  const openHistory = async (row) => {
    if (direction === 'return') { setHistory({ title: row.returnNumber, events: (row.events || []).slice().reverse().map((e, i) => ({ _id: i, createdAt: e.at, status: e.status || e.key, outcome: '' })) }); return; }
    setHistory({ title: row.orderNo, events: null });
    try {
      const res = await adminGet(`/shiprocket/shipments/${row._id}/events`);
      setHistory({ title: row.orderNo, events: res.data || [] });
    } catch (err) {
      setHistory({ title: row.orderNo, events: [] });
      triggerToast(err.message || 'Could not load the courier history', { type: 'error' });
    }
  };

  const submitSearch = (event) => { event.preventDefault(); setPage(1); setSearch(query.trim()); };
  const rows = data?.rows || [];
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;
  const pill = (active) => ({ border: '1px solid ' + (active ? '#4f46e5' : '#e2e8f0'), background: active ? '#eef2ff' : '#fff', color: active ? '#3730a3' : '#334155', borderRadius: 999, padding: '5px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer' });

  return (
    <div className="sa-card" style={{ padding: 16 }}>
      <div style={{ marginBottom: 12 }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>Shiprocket Tracking</h2>
        <p style={{ margin: '4px 0 0', fontSize: 12.5, color: '#64748b' }}>
          Every parcel sent with Shiprocket. Status updates arrive automatically from Shiprocket; use “Check now” if one looks stuck.
          Problem parcels are decided in Shipment Exceptions, and COD cash is recorded in Finance Center → Courier COD.
        </p>
      </div>

      {data?.mode && data.mode !== 'live' && (
        <div role="status" style={{ background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', borderRadius: 10, padding: '8px 12px', fontSize: 12.5, marginBottom: 12 }}>
          {data.mode === 'mock' ? 'Shiprocket is in test (mock) mode on this server: shipments listed here were not booked with a real courier.'
            : data.mode === 'sandbox' ? 'Shiprocket is in sandbox mode on this server.' : 'Shiprocket is not configured on this server.'}
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 10 }}>
        {[['forward', 'Deliveries'], ['return', 'Return pickups']].map(([value, text]) => (
          <button key={value} type="button" aria-pressed={direction === value} style={pill(direction === value)} onClick={() => { setDirection(value); setPage(1); }}>{text}</button>
        ))}
        <span style={{ width: 1, height: 20, background: '#e2e8f0', margin: '0 4px' }} />
        {BUCKETS.map(([value, text]) => (
          <button key={value} type="button" aria-pressed={bucket === value} style={pill(bucket === value)} onClick={() => { setBucket(value); setPage(1); }}>{text}</button>
        ))}
        <form onSubmit={submitSearch} style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <input className="sa-input" style={{ width: 220 }} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={direction === 'return' ? 'Return no., AWB or shipment ID' : 'Order no., AWB or shipment ID'} aria-label="Search shipments" />
          <button type="submit" className="sa-action-btn">Search</button>
          {search && <button type="button" className="sa-action-btn" onClick={() => { setQuery(''); setSearch(''); setPage(1); }}>Clear</button>}
        </form>
      </div>

      {loading && !data ? <p>Loading…</p> : !rows.length ? <p style={{ color: '#64748b' }}>No Shiprocket {direction === 'return' ? 'return pickups' : 'shipments'} here{search ? ` matching “${search}”` : ''}.</p> : (
        <div style={{ overflowX: 'auto', opacity: loading ? 0.6 : 1 }}>
          <table className="sa-table" style={{ width: '100%', fontSize: 12.5 }}>
            <thead>
              {direction === 'return'
                ? <tr><th>Return</th><th>Status</th><th>Courier / AWB</th><th>Shiprocket says</th><th>Seller</th><th>Updated</th><th /></tr>
                : <tr><th>Order</th><th>Status</th><th>Courier / AWB</th><th>Shiprocket says</th><th>Seller → Destination</th><th>Amount</th><th>Last update</th><th /></tr>}
            </thead>
            <tbody>
              {direction === 'return' ? rows.map((row) => {
                const link = trackLink(row.trackingUrl, row.awbNumber);
                return (
                  <tr key={row._id}>
                    <td><b>{row.returnNumber}</b><div style={muted}>Order {row.orderId?.orderNo || '—'}</div></td>
                    <td>{returnState(row)}{row.reverseBooking?.error && <div style={{ ...muted, color: '#b91c1c' }}>{row.reverseBooking.error}</div>}</td>
                    <td>{row.courierName || '—'}<div style={muted}>{row.awbNumber || 'No AWB yet'}</div></td>
                    <td>{row.reverseBooking?.providerStatus || row.reverseBooking?.trackingState || '—'}</td>
                    <td>{store(row.sellerId)}</td>
                    <td>{when(row.updatedAt)}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {link && <a className="sa-action-btn" href={link} target="_blank" rel="noopener noreferrer">Track</a>}{' '}
                      <button type="button" className="sa-action-btn" onClick={() => openHistory(row)}>History</button>
                    </td>
                  </tr>
                );
              }) : rows.map((row) => {
                const sr = row.shiprocket || {};
                const link = trackLink(sr.trackingUrl, sr.awb);
                const canCheck = sr.shipmentId && !['delivered', 'cancelled'].includes(row.status);
                return (
                  <tr key={row._id}>
                    <td><b>{row.orderNo}</b><div style={muted}>{row.type === 'grocery' ? 'Quick Commerce' : 'Shop All'} · {when(row.createdAt)}</div></td>
                    <td>{forwardState(row)}{sr.cancellation?.state && CANCEL_STATE[sr.cancellation.state] && <div style={{ marginTop: 3 }}><Badge tone={CANCEL_STATE[sr.cancellation.state][0]}>{CANCEL_STATE[sr.cancellation.state][1]}</Badge>{sr.cancellation.state === 'requested' && <div style={muted}>by {sr.cancellation.requestedBy?.kind === 'seller' ? 'store' : 'customer'}: {sr.cancellation.requestReason}</div>}</div>}{sr.lastError && <div style={{ ...muted, color: '#b91c1c' }}>{sr.lastError}</div>}</td>
                    <td>{sr.courier || '—'}<div style={muted}>{sr.awb || 'No AWB yet'}</div></td>
                    <td>{sr.trackingStatus || '—'}{sr.environment && sr.environment !== 'live' && <div style={muted}>{sr.environment}</div>}</td>
                    <td>{store(row.sellerId)}<div style={muted}>→ {[row.shippingAddress?.city, row.shippingAddress?.pincode].filter(Boolean).join(' ') || '—'}</div></td>
                    <td>₹{row.pricing?.totalAmount ?? 0}<div style={muted}>{String(row.paymentMethod || '').toUpperCase()}{row.paymentMethod === 'cod' && row.codFinance?.status ? ` · ${['verified', 'allocated'].includes(row.codFinance.status) ? 'cash received' : 'cash pending'}` : ''}</div></td>
                    <td>{when(sr.trackingUpdatedAt)}<div style={muted}>Checked {when(sr.trackingCheckedAt)}</div></td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {link && <a className="sa-action-btn" href={link} target="_blank" rel="noopener noreferrer">Track</a>}{' '}
                      {canCheck && <button type="button" className="sa-action-btn" disabled={checking === row._id} onClick={() => checkNow(row)}>{checking === row._id ? 'Checking…' : 'Check now'}</button>}{' '}
                      <button type="button" className="sa-action-btn" onClick={() => openHistory(row)}>History</button>{' '}
                      {cancelAction(row) && <button type="button" className="sa-action-btn" style={{ color: '#b91c1c' }} onClick={() => setCancelling(row)}>{cancelAction(row)}</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {data && data.total > data.limit && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'flex-end', marginTop: 10, fontSize: 12.5 }}>
          <button type="button" className="sa-action-btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {page} of {pages} · {data.total} shipments</span>
          <button type="button" className="sa-action-btn" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      )}

      {cancelling && <CancelShipmentDialog row={cancelling} onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); load(); }} />}

      {history && (
        <ModalPortal className="admin-modal-overlay" role="dialog" aria-modal="true" aria-label={`Courier history ${history.title}`}>
          <div className="admin-modal" style={{ maxWidth: 560 }}>
            <div className="admin-modal-header">
              <h3 className="admin-modal-title">{history.title} · courier history</h3>
              <button type="button" className="admin-modal-close" onClick={() => setHistory(null)} aria-label="Close">✕</button>
            </div>
            <div style={{ maxHeight: 360, overflowY: 'auto', fontSize: 12 }}>
              {history.events === null ? <p>Loading…</p> : !history.events.length ? <p style={{ color: '#64748b' }}>No courier events recorded yet.</p> : history.events.map((e) => (
                <div key={e._id} style={{ borderBottom: '1px solid #f1f5f9', padding: '6px 0' }}>
                  <b>{when(e.createdAt)}</b> · {e.kind === 'admin_action' ? `Admin: ${e.outcome}` : `${e.status || e.statusId || 'Status'}`}
                  {e.kind && e.kind !== 'admin_action' && e.outcome && <span style={muted}> · {e.kind === 'webhook' ? 'webhook' : 'check'} · {e.outcome}</span>}
                  {e.detail && <div style={muted}>{e.detail}</div>}
                </div>
              ))}
            </div>
          </div>
        </ModalPortal>
      )}
    </div>
  );
};

export default CourierTrackingTab;
