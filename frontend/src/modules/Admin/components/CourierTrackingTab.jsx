import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, History, PackageSearch, RefreshCw, Search, Truck, XCircle } from 'lucide-react';
import ModalPortal from '../../../components/ModalPortal';
import { useAdmin } from '../context/AdminContext';
import { adminGet, adminPost } from '../../../utils/adminApi';
import { formatDateTime } from '../../../utils/dateFormat';
import './CourierTrackingTab.css';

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
// Paid by Bulkimart: the quote at booking, until the actual charge is recorded in Finance Center.
const courierCharge = (cost) => {
  const amount = cost?.actual ?? cost?.estimate;
  if (amount == null) return '—';
  return <><span className="ct-strong">₹{Number(amount).toFixed(2)}</span><div className="ct-muted">{cost.actual != null ? 'Actual' : 'Estimate at booking'}</div></>;
};
const cancelLabel = (state) => (CANCEL_STATE[state] || [state, state])[1];

const Badge = ({ tone = 'slate', children }) => <span className={`ct-badge ${tone}`}>{children}</span>;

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

const Fact = ({ label, children }) => <div className="ct-fact"><span>{label}</span><b>{children || '—'}</b></div>;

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
  const disabled = busy || (mode === 'decline' ? declineNote.trim().length < 5 : (!followUp && reason.trim().length < 5));
  return (
    <ModalPortal className="admin-modal-overlay" role="dialog" aria-modal="true" aria-label={`Cancel shipment ${row.orderNo}`}>
      <div className="admin-modal" style={{ maxWidth: 580 }}>
        <div className="admin-modal-header">
          <h3 className="admin-modal-title">Cancel shipment · {row.orderNo}</h3>
          <button type="button" className="admin-modal-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {!info ? <p className="ct-muted">Loading…</p> : (
          <div className="ct-dialog">
            <div className="ct-facts">
              <Fact label="Shipment">{info.shipment.shipmentId}</Fact>
              <Fact label="AWB">{info.shipment.awb}</Fact>
              <Fact label="Courier">{info.shipment.courier}</Fact>
              <Fact label="Order">{ORDER_STATUS[info.status] || info.status}</Fact>
              <Fact label="Amount">₹{info.amount ?? 0} {String(info.paymentMethod || '').toUpperCase()}</Fact>
              <Fact label="Shiprocket says">{info.shipment.trackingStatus}</Fact>
            </div>
            {c?.state && <div><Badge tone={(CANCEL_STATE[c.state] || [])[0]}>{cancelLabel(c.state)}</Badge>{c.attempts ? <span className="ct-muted"> · {c.attempts} attempt(s)</span> : null}</div>}
            {c?.state === 'requested' && <div className="ct-box amber"><b>The {c.requestedBy === 'seller' ? 'store' : 'customer'} asked to cancel</b> {c.requestedAt ? `on ${when(c.requestedAt)}` : ''}: {c.requestReason}</div>}
            {c?.providerMessage && <div className="ct-muted">Shiprocket said: {c.providerMessage}</div>}
            {c?.completionError && <div className="ct-box red">Last attempt to finish failed: {c.completionError}</div>}
            {blocked ? (
              <div className="ct-box slate"><b>Can’t cancel here.</b> {info.eligibility?.reason} {info.eligibility?.nextStep}</div>
            ) : (
              <>
                {c?.state === 'requested' && (
                  <div className="ct-choice">
                    <label className={mode === 'cancel' ? 'on' : ''}><input type="radio" checked={mode === 'cancel'} onChange={() => setMode('cancel')} /> Approve: cancel it</label>
                    <label className={mode === 'decline' ? 'on' : ''}><input type="radio" checked={mode === 'decline'} onChange={() => setMode('decline')} /> Decline the request</label>
                  </div>
                )}
                {mode === 'decline' ? (
                  <div>
                    <span className="ct-label">Why it is declined (the requester sees this)</span>
                    <textarea className="ct-input" rows={3} maxLength={500} value={declineNote} onChange={(e) => setDeclineNote(e.target.value)} />
                  </div>
                ) : followUp ? (
                  <div className="ct-box info">{c.state === 'confirmed' ? 'Shiprocket has already cancelled the shipment. This finishes the Bulkimart side: cancels the order, refunds the customer and returns stock (once).' : 'Bulkimart first asks Shiprocket whether the shipment is already cancelled, and only sends the cancel again if it is not. Nothing is refunded until Shiprocket confirms.'}</div>
                ) : (
                  <>
                    <div className="ct-box info">Bulkimart asks Shiprocket to cancel this shipment. Only when Shiprocket confirms is the order cancelled, the customer refunded (usual rules) and notified. If Shiprocket refuses or does not answer, nothing changes.</div>
                    <div>
                      <span className="ct-label">Reason (shown to the customer)</span>
                      <textarea className="ct-input" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Customer asked to cancel before pickup" />
                    </div>
                    <label className="ct-check"><input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} /> Put the items back in stock (the parcel has not left the seller)</label>
                  </>
                )}
                {result && <div role="status" className={`ct-box ${result.tone}`}>{result.text}</div>}
                <button type="button" className={`ct-btn block ${mode === 'decline' ? 'primary' : 'danger-solid'}`} disabled={disabled} onClick={submit}>
                  {busy ? 'Working…' : mode === 'decline' ? 'Decline request' : label}
                </button>
              </>
            )}
            {c?.history?.length > 0 && (
              <div>
                <span className="ct-label">Cancellation history</span>
                <div className="ct-timeline">
                  {c.history.slice().reverse().map((h, i) => (
                    <div key={i} className="ct-timeline-item">
                      <b>{cancelLabel(h.state)}</b>
                      <div className="ct-muted">{when(h.at)} · {h.by}{h.note ? ` — ${h.note}` : ''}</div>
                    </div>
                  ))}
                </div>
              </div>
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
  const kind = direction === 'return' ? 'return pickups' : 'shipments';
  const bucketName = (BUCKETS.find(([value]) => value === bucket) || [])[1];

  return (
    <div className="ct-page">
      <div className="ct-head">
        <div>
          <h2 className="ct-title"><Truck size={22} aria-hidden="true" /> Shiprocket Tracking</h2>
          <p className="ct-subtitle">
            Every parcel sent with Shiprocket. Status updates arrive automatically; use “Check now” if one looks stuck.
            Problem parcels are decided in Shipment Exceptions, and COD cash is recorded in Finance Center → Courier COD.
          </p>
        </div>
        <div className="ct-head-actions">
          {data?.mode && <span className={`ct-mode ${data.mode === 'live' ? 'live' : 'test'}`}>{data.mode === 'live' ? 'Live' : data.mode === 'mock' ? 'Test mode' : data.mode === 'sandbox' ? 'Sandbox' : 'Not configured'}</span>}
          <button type="button" className="ct-btn" onClick={load} disabled={loading}><RefreshCw size={14} aria-hidden="true" /> {loading ? 'Loading…' : 'Refresh'}</button>
        </div>
      </div>

      {data?.mode && data.mode !== 'live' && (
        <div role="status" className="ct-notice">
          {data.mode === 'mock' ? 'Shiprocket is in test (mock) mode on this server: shipments listed here were not booked with a real courier.'
            : data.mode === 'sandbox' ? 'Shiprocket is in sandbox mode on this server.' : 'Shiprocket is not configured on this server.'}
        </div>
      )}

      <div className="ct-card">
        <div className="ct-toolbar">
          <div className="ct-segment" role="group" aria-label="Shipment type">
            {[['forward', 'Deliveries'], ['return', 'Return pickups']].map(([value, text]) => (
              <button key={value} type="button" className="ct-seg" aria-pressed={direction === value} onClick={() => { setDirection(value); setPage(1); }}>{text}</button>
            ))}
          </div>
          <form onSubmit={submitSearch} className="ct-search">
            <div className="ct-search-box">
              <Search size={15} aria-hidden="true" />
              <input className="ct-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={direction === 'return' ? 'Return no., AWB or shipment ID' : 'Order no., AWB or shipment ID'} aria-label="Search shipments" />
            </div>
            <button type="submit" className="ct-btn primary">Search</button>
            {search && <button type="button" className="ct-btn" onClick={() => { setQuery(''); setSearch(''); setPage(1); }}>Clear</button>}
          </form>
        </div>

        <div className="ct-chips" role="group" aria-label="Filter by status">
          {BUCKETS.map(([value, text]) => (
            <button key={value} type="button" className="ct-chip" aria-pressed={bucket === value} onClick={() => { setBucket(value); setPage(1); }}>{text}</button>
          ))}
        </div>

        {loading && !data ? (
          <div className="ct-empty"><p>Loading {kind}…</p></div>
        ) : !rows.length ? (
          <div className="ct-empty">
            <div className="ct-empty-icon"><PackageSearch size={28} aria-hidden="true" /></div>
            <h3>No Shiprocket {kind} {search ? `matching “${search}”` : bucket === 'all' ? 'yet' : `in “${bucketName}”`}</h3>
            <p>{search ? 'Check the number and try again, or clear the search.' : direction === 'return' ? 'Return pickups booked with Shiprocket will appear here.' : 'Orders booked with Shiprocket will appear here as soon as a seller accepts them.'}</p>
          </div>
        ) : (
          <div className="ct-table-wrap" style={{ opacity: loading ? 0.6 : 1 }}>
            <table className="ct-table">
              <thead>
                {direction === 'return'
                  ? <tr><th>Return</th><th>Status</th><th>Courier / AWB</th><th>Shiprocket says</th><th>Seller</th><th>Updated</th><th aria-label="Actions" /></tr>
                  : <tr><th>Order</th><th>Status</th><th>Courier / AWB</th><th>Seller</th><th>Value</th><th>Courier charge</th><th>Updated</th><th aria-label="Actions" /></tr>}
              </thead>
              <tbody>
                {direction === 'return' ? rows.map((row) => {
                  const link = trackLink(row.trackingUrl, row.awbNumber);
                  return (
                    <tr key={row._id}>
                      <td><span className="ct-strong">{row.returnNumber}</span><div className="ct-muted">Order {row.orderId?.orderNo || '—'}</div></td>
                      <td>{returnState(row)}{row.reverseBooking?.error && <div className="ct-error-text">{row.reverseBooking.error}</div>}</td>
                      <td>{row.courierName || '—'}<div className="ct-muted">{row.awbNumber || 'No AWB yet'}</div></td>
                      <td>{row.reverseBooking?.providerStatus || row.reverseBooking?.trackingState || '—'}</td>
                      <td>{store(row.sellerId)}</td>
                      <td>{when(row.updatedAt)}</td>
                      <td>
                        <div className="ct-actions">
                          {link && <a className="ct-btn" href={link} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} aria-hidden="true" /> Track</a>}
                          <button type="button" className="ct-btn" onClick={() => openHistory(row)}><History size={13} aria-hidden="true" /> History</button>
                        </div>
                      </td>
                    </tr>
                  );
                }) : rows.map((row) => {
                  const sr = row.shiprocket || {};
                  const link = trackLink(sr.trackingUrl, sr.awb);
                  const canCheck = sr.shipmentId && !['delivered', 'cancelled'].includes(row.status);
                  const action = cancelAction(row);
                  return (
                    <tr key={row._id}>
                      <td><span className="ct-strong">{row.orderNo}</span><div className="ct-muted">{row.type === 'grocery' ? 'Quick Commerce' : 'Shop All'} · {when(row.createdAt)}</div></td>
                      <td>
                        {forwardState(row)}
                        {sr.cancellation?.state && CANCEL_STATE[sr.cancellation.state] && !(row.status === 'cancelled' && sr.cancellation.state === 'completed') && (
                          <div style={{ marginTop: 5 }}>
                            <Badge tone={CANCEL_STATE[sr.cancellation.state][0]}>{CANCEL_STATE[sr.cancellation.state][1]}</Badge>
                            {sr.cancellation.state === 'requested' && <div className="ct-muted">by {sr.cancellation.requestedBy?.kind === 'seller' ? 'store' : 'customer'}: {sr.cancellation.requestReason}</div>}
                          </div>
                        )}
                        {row.status === 'cancelled' && sr.cancellation?.requestReason && <div className="ct-muted">by {sr.cancellation.requestedBy?.kind === 'seller' ? 'store' : 'customer'}: {sr.cancellation.requestReason}</div>}
                        {sr.lastError && !['cancelled', 'delivered'].includes(row.status) && <div className="ct-note">{sr.lastError}</div>}
                      </td>
                      <td>{sr.courier || '—'}<div className="ct-muted">{sr.awb || 'No AWB yet'}</div>
                        {sr.trackingStatus && row.status !== 'cancelled' && <div className="ct-muted">Shiprocket: {sr.trackingStatus}</div>}
                        {sr.environment && sr.environment !== 'live' && <div className="ct-muted">{sr.environment}</div>}</td>
                      <td>{store(row.sellerId)}<div className="ct-muted">→ {[row.shippingAddress?.city, row.shippingAddress?.pincode].filter(Boolean).join(' ') || '—'}</div></td>
                      <td><span className="ct-strong">₹{row.pricing?.totalAmount ?? 0}</span><div className="ct-muted">{String(row.paymentMethod || '').toUpperCase()}{row.paymentMethod === 'cod' && row.codFinance?.status ? ` · ${['verified', 'allocated'].includes(row.codFinance.status) ? 'cash received' : 'cash pending'}` : ''}</div></td>
                      <td>{courierCharge(row.courierCost)}</td>
                      <td>{when(sr.trackingUpdatedAt)}{sr.trackingCheckedAt && when(sr.trackingCheckedAt) !== when(sr.trackingUpdatedAt) && <div className="ct-muted">Checked {when(sr.trackingCheckedAt)}</div>}</td>
                      <td>
                        <div className="ct-actions">
                          {link && <a className="ct-btn" href={link} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} aria-hidden="true" /> Track</a>}
                          {canCheck && <button type="button" className="ct-btn" disabled={checking === row._id} onClick={() => checkNow(row)}><RefreshCw size={13} aria-hidden="true" /> {checking === row._id ? 'Checking…' : 'Check now'}</button>}
                          <button type="button" className="ct-btn" onClick={() => openHistory(row)}><History size={13} aria-hidden="true" /> History</button>
                          {action && <button type="button" className="ct-btn danger" onClick={() => setCancelling(row)}><XCircle size={13} aria-hidden="true" /> {action}</button>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {data && data.total > 0 && (
          <div className="ct-pager">
            <span>{data.total} {data.total === 1 ? kind.replace(/s$/, '') : kind}{data.total > data.limit ? ` · page ${page} of ${pages}` : ''}</span>
            {data.total > data.limit && (
              <div className="ct-pager-buttons">
                <button type="button" className="ct-btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                <button type="button" className="ct-btn" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
              </div>
            )}
          </div>
        )}
      </div>

      {cancelling && <CancelShipmentDialog row={cancelling} onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); load(); }} />}

      {history && (
        <ModalPortal className="admin-modal-overlay" role="dialog" aria-modal="true" aria-label={`Courier history ${history.title}`}>
          <div className="admin-modal" style={{ maxWidth: 560 }}>
            <div className="admin-modal-header">
              <h3 className="admin-modal-title">{history.title} · courier history</h3>
              <button type="button" className="admin-modal-close" onClick={() => setHistory(null)} aria-label="Close">✕</button>
            </div>
            <div style={{ maxHeight: 380, overflowY: 'auto', padding: '4px 2px' }}>
              {history.events === null ? <p className="ct-muted">Loading…</p> : !history.events.length ? <p className="ct-muted">No courier events recorded yet.</p> : (
                <div className="ct-timeline" style={{ maxHeight: 'none' }}>
                  {history.events.map((e) => (
                    <div key={e._id} className="ct-timeline-item">
                      <b>{e.kind === 'admin_action' ? `Admin: ${e.outcome}` : `${e.status || e.statusId || 'Status'}`}</b>
                      <div className="ct-muted">
                        {when(e.createdAt)}
                        {e.kind && e.kind !== 'admin_action' && e.outcome ? ` · ${e.kind === 'webhook' ? 'webhook' : 'check'} · ${e.outcome}` : ''}
                      </div>
                      {e.detail && <div className="ct-muted">{e.detail}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </ModalPortal>
      )}
    </div>
  );
};

export default CourierTrackingTab;
