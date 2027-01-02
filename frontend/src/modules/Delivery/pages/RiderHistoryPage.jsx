import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useDelivery } from '../context/DeliveryContext';

// Backend sends the raw enum; only this screen decides how a rider reads it.
const TYPE_META = {
  DELIVERED: { label: 'Delivered', icon: '✅' },
  DECLINED_BY_RIDER: { label: 'Declined', icon: '🚫' },
  OFFER_EXPIRED: { label: 'Offer Expired', icon: '⏱️' },
  CANCELLED_BY_RIDER: { label: 'Cancelled by Rider', icon: '❌' },
  FAILED: { label: 'Failed', icon: '⚠️' },
};

const FILTERS = [
  { key: 'ALL', label: 'All' },
  { key: 'DELIVERED', label: 'Delivered' },
  { key: 'DECLINED_BY_RIDER', label: 'Declined' },
  { key: 'OFFER_EXPIRED', label: 'Expired' },
  { key: 'CANCELLED_BY_RIDER', label: 'Cancelled' },
  { key: 'FAILED', label: 'Failed' },
];

const formatDateTime = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${d.toLocaleDateString([], { day: '2-digit', month: 'short' })} • ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
};

export const RiderHistoryPage = () => {
  const { fetchRiderHistory, triggerToast } = useDelivery();

  const [filter, setFilter] = useState('ALL');
  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState({ page: 1, pages: 1, total: 0 });
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Reload only when the filter or page changes, and ignore a response for a filter/page the
  // rider has already left, so the list never flickers or shows stale rows.
  const fetcher = useRef(fetchRiderHistory), toast = useRef(triggerToast);
  fetcher.current = fetchRiderHistory; toast.current = triggerToast;
  const load = useCallback(async (type, targetPage, isCurrent) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetcher.current({ type, page: targetPage });
      if (isCurrent()) {
        setItems(res.data || []);
        const total = Number(res.meta?.total ?? (res.data || []).length);
        const limit = Number(res.meta?.limit ?? 20);
        const pages = Math.max(1, Number(res.meta?.pages ?? res.meta?.totalPages ?? Math.ceil(total / limit)));
        setMeta({ page: Number(res.meta?.page ?? targetPage), pages, total });
      }
    } catch (err) {
      if (!isCurrent()) return;
      setError(err.message || 'Could not load history');
      toast.current(err.message || 'Could not load history', {type:'error'});
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  useEffect(() => { setPage(1); }, [filter]);

  useEffect(() => {
    let current = true;
    load(filter, page, () => current);
    return () => { current = false; };
  }, [filter, page, load]);

  return (
    <div className="delivery-earnings-wrapper">

      {/* Status filter — same pill row pattern as the Earnings period toggle */}
      <div className="delivery-earnings-filter-pill-row">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            className={`delivery-filter-pill-btn ${filter === f.key ? 'active' : ''}`}
            onClick={() => setFilter(f.key)}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="delivery-card delivery-transaction-log-card">
        {loading && (
          <div className="delivery-loading-text" style={{ padding: 20, textAlign: 'center' }}>
            Loading…
          </div>
        )}

        {!loading && error && (
          <p className="delivery-payout-footer-label" style={{ color: 'var(--error)' }}>
            {error}
          </p>
        )}

        {!loading && !error && items.length === 0 && (
          <p className="delivery-payout-footer-label">
            No trips here yet.
          </p>
        )}

        {!loading && !error && items.length > 0 && (
          <>
            <div className="delivery-transaction-list">
              {items.map((item) => {
                const meta = TYPE_META[item.type] || { label: item.type, icon: '•' };
                return (
                  <div key={item.id} className="delivery-txn-row">
                    <div className="txn-left">
                      <span className="txn-icon">{item.kind === 'parcel' && item.type === 'DELIVERED' ? '📦' : meta.icon}</span>
                      <div className="txn-meta">
                        <span className="txn-title">{meta.label}</span>
                        <span className="txn-time">{formatDateTime(item.timestamp)} • {item.kind === 'return_pickup' ? 'Return pickup' : item.kind === 'parcel' ? 'Parcel' : 'Order'} {item.orderNo}</span>
                      </div>
                    </div>
                    <div className="txn-right">
                      {typeof item.amount === 'number' && (
                        <span className="txn-amount">₹{item.amount}</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            {meta.pages > 1 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 12, marginTop: 10, borderTop: '1px solid var(--border)' }}>
                <button type="button" className="delivery-filter-pill-btn" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                  Previous
                </button>
                <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)' }}>
                  Page {meta.page} of {meta.pages}
                </span>
                <button type="button" className="delivery-filter-pill-btn" disabled={page >= meta.pages} onClick={() => setPage((p) => Math.min(meta.pages, p + 1))}>
                  Next
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};

export default RiderHistoryPage;
