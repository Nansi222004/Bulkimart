import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import useApiResource from './useApiResource';
import { listSellerOrders } from '../services/seller.api';

const PAGE_SIZE = 100; // The server's maximum page size for GET /api/sellers/orders.
const rowsOf = (body) => (Array.isArray(body?.data) ? body.data : []);

// The seller's orders, newest first: the first page loads with the screen, older pages load on
// request ("Load older orders"), so sellers with more than 100 orders can still reach every one.
// `type` limits to one storefront (grocery / ecommerce); undefined = all.
export default function usePagedSellerOrders(type) {
  const loader = useCallback(async () => {
    const body = await listSellerOrders({ type, status: 'all', limit: PAGE_SIZE, page: 1 });
    return { rows: rowsOf(body), total: Number(body?.meta?.total) || 0 };
  }, [type]);
  const resource = useApiResource(loader, [loader]);
  const first = resource.data;

  const [older, setOlder] = useState([]);
  const [page, setPage] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');
  const pageRef = useRef(1);
  const typeRef = useRef(type);
  // A storefront change starts the older pages over. A refresh of the same list (pull down, or coming
  // back from an order) re-reads the older pages that were already open, so the seller keeps their place
  // instead of the list shrinking back to the newest 100. Until they arrive the earlier copies stay shown.
  useEffect(() => {
    if (!first) return undefined;
    const keep = typeRef.current === type ? pageRef.current : 1;
    typeRef.current = type;
    setMoreError('');
    if (keep <= 1) { setOlder([]); setPage(1); pageRef.current = 1; return undefined; }
    let cancelled = false;
    setLoadingMore(true);
    (async () => {
      try {
        const rows = [];
        for (let p = 2; p <= keep; p += 1) rows.push(...rowsOf(await listSellerOrders({ type, status: 'all', limit: PAGE_SIZE, page: p })));
        if (!cancelled) setOlder(rows);
      } catch (e) {
        if (!cancelled) setMoreError(e.message || 'Could not refresh older orders');
      } finally { if (!cancelled) setLoadingMore(false); }
    })();
    return () => { cancelled = true; setLoadingMore(false); };
  }, [first]); // eslint-disable-line react-hooks/exhaustive-deps -- runs per fresh first page; type is read through typeRef

  const list = useMemo(() => {
    const seen = new Set();
    return [...(first?.rows || []), ...older].filter((o) => !seen.has(String(o._id)) && seen.add(String(o._id)));
  }, [first, older]);
  const total = Math.max(first?.total || 0, list.length);
  const hasMore = list.length < total;

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true); setMoreError('');
    try {
      const next = page + 1;
      const body = await listSellerOrders({ type, status: 'all', limit: PAGE_SIZE, page: next });
      setOlder((prev) => [...prev, ...rowsOf(body)]);
      setPage(next);
      pageRef.current = next;
    } catch (e) {
      setMoreError(e.message || 'Could not load older orders');
    } finally { setLoadingMore(false); }
  }, [loadingMore, hasMore, page, type]);

  return { ...resource, list, total, hasMore, loadMore, loadingMore, moreError };
}
