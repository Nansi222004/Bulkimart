import React, { useState } from 'react';
import ModalPortal from '../../../components/ModalPortal';
import { apiUrl } from '../../../utils/api';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';

/**
 * Shop All bulk order processing (Seller → Orders).
 *
 *   Accept selected       POST /api/sellers/orders/bulk-status { status: 'confirmed' }
 *   Start preparing       POST /api/sellers/orders/bulk-status { status: 'preparing' }
 *   Pick list & slips     POST /api/sellers/orders/picklist (+ /print-link for the printable page)
 *   Print labels          POST /api/sellers/orders/labels → one Shiprocket PDF for many orders (50 per file)
 *
 * The server runs every order through the same checks as its single buttons; eligible orders change, the rest
 * come back with a reason. Bulk actions never pack, ship or cancel. "Select all" picks every selectable order in
 * the page as currently filtered (tab + search). "Accept all pending" runs on the server over every page.
 */
const actions = (order) => (Array.isArray(order.permittedActions) ? order.permittedActions : []);
export const canBulkAccept = (order) => order.channel === 'ecommerce' && actions(order).some((a) => a.to === 'confirmed');
export const canBulkPrepare = (order) => order.channel === 'ecommerce' && actions(order).some((a) => a.to === 'preparing');
export const canPick = (order) => order.channel === 'ecommerce' && order.deliveryMethod !== 'fbb'
  && ['confirmed', 'preparing'].includes(order.status) && order.vendorDecision?.status === 'accepted';
const LABEL_DONE = ['cancelled', 'delivered', 'returned'];
export const canPrintLabel = (order) => order.channel === 'ecommerce' && order.deliveryMethod !== 'fbb'
  && Boolean(order.shiprocket?.awb) && !LABEL_DONE.includes(order.status);
export const bulkSelectable = (order) => canBulkAccept(order) || canBulkPrepare(order) || canPick(order) || canPrintLabel(order);

const authHeaders = () => ({ Authorization: `Bearer ${localStorage.getItem('sellerToken') || ''}`, 'Content-Type': 'application/json' });
const post = async (path, body) => {
  const res = await fetch(apiUrl(path), { method: 'POST', headers: authHeaders(), body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.message || 'The request did not go through');
  return json;
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export default function BulkOrderToolbar({ orders, allAcceptableCount = 0, hasMorePages = false, selectedIds, setSelectedIds, onDone, notify }) {
  const ui = useFeedback();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [picklist, setPicklist] = useState(null);

  const selectable = orders.filter(bulkSelectable);
  const selected = orders.filter((o) => selectedIds.includes(o._id));
  const toAccept = selected.filter(canBulkAccept);
  const toPrepare = selected.filter(canBulkPrepare);
  const toPick = selected.filter(canPick);
  const toLabel = selected.filter(canPrintLabel);
  const allSelected = selectable.length > 0 && selectable.every((o) => selectedIds.includes(o._id));
  const toggleAll = () => setSelectedIds(allSelected ? selectedIds.filter((id) => !selectable.some((o) => o._id === id)) : [...new Set([...selectedIds, ...selectable.map((o) => o._id)])]);

  const runStatus = async (list, status) => {
    const label = status === 'confirmed' ? 'Accept' : 'Start preparing';
    const okToGo = await ui.ask({
      title: `${label} ${plural(list.length, 'order')}?`,
      message: status === 'confirmed'
        ? 'Each order is accepted on its own. Orders that cannot be accepted (for example, payment not verified yet) are listed afterwards. Nothing is packed or shipped.'
        : 'Each order moves to Preparing on its own. Orders that cannot move are listed afterwards. Nothing is shipped.',
      confirmLabel: label, cancelLabel: 'Cancel',
    });
    if (!okToGo) return;
    setBusy(true); setResult(null);
    try {
      const json = await post('/api/sellers/orders/bulk-status', { status, orderIds: list.map((o) => o._id) });
      setResult({ ...json.data, label: status === 'confirmed' ? 'accepted' : 'moved to Preparing' });
      notify?.(json.message);
      setSelectedIds([]);
      onDone?.();
    } catch (e) { notify?.(e.message, { type: 'error' }); } finally { setBusy(false); }
  };

  const runAcceptAll = async () => {
    if (!allAcceptableCount && !hasMorePages) return;
    const okToGo = await ui.ask({
      // With more pages, the orders on screen are only some of those the server will accept.
      title: hasMorePages ? 'Accept every pending Shop All order?' : `Accept all ${plural(allAcceptableCount, 'pending Shop All order')}?`,
      message: 'Every pending Shop All order in your store is accepted on its own. Orders that cannot be accepted (for example, payment not verified yet) are skipped and listed afterwards. Nothing is packed or shipped.',
      confirmLabel: 'Accept all', cancelLabel: 'Cancel',
    });
    if (!okToGo) return;
    setBusy(true); setResult(null);
    try {
      const combined = { requested: 0, succeeded: [], failed: [] };
      let afterId = null;
      let rounds = 0;
      do {
        const json = await post('/api/sellers/orders/bulk-status', { status: 'confirmed', scope: 'all_pending', ...(afterId ? { afterId } : {}) });
        const d = json.data || {};
        combined.requested += Number(d.requested) || 0;
        if (Array.isArray(d.succeeded)) combined.succeeded.push(...d.succeeded);
        if (Array.isArray(d.failed)) combined.failed.push(...d.failed);
        afterId = d.hasMore ? d.lastId : null;
        rounds += 1;
      } while (afterId && rounds < 20);

      setResult({ ...combined, label: 'accepted' });
      const msg = combined.requested === 0
        ? 'No pending Shop All orders to accept.'
        : `${combined.succeeded.length} of ${plural(combined.requested, 'order')} accepted${combined.failed.length ? `; ${combined.failed.length} not changed` : ''}.`;
      notify?.(msg);
      setSelectedIds([]);
      onDone?.();
    } catch (e) { notify?.(e.message, { type: 'error' }); } finally { setBusy(false); }
  };

  const openPicklist = async () => {
    setBusy(true);
    try {
      const json = await post('/api/sellers/orders/picklist', { orderIds: toPick.map((o) => o._id) });
      setPicklist(json.data);
    } catch (e) { notify?.(e.message, { type: 'error' }); } finally { setBusy(false); }
  };
  const printLabels = async () => {
    setBusy(true); setResult(null);
    try {
      const json = await post('/api/sellers/orders/labels', { orderIds: toLabel.map((o) => o._id) });
      const d = json.data || {};
      const files = Array.isArray(d.files) ? d.files : [];
      if (files[0]?.url) window.open(files[0].url, '_blank', 'noopener');
      setResult({
        requested: toLabel.length,
        succeeded: d.included || [],
        failed: d.skipped || [],
        label: 'in the label file',
        files,
      });
      notify?.(json.message);
    } catch (e) { notify?.(e.message, { type: 'error' }); } finally { setBusy(false); }
  };
  const printPicklist = async () => {
    try {
      const json = await post('/api/sellers/orders/picklist/print-link', { orderIds: picklist.slips.map((s) => s.orderId) });
      window.open(apiUrl(json.data.path), '_blank', 'noopener');
    } catch (e) { notify?.(e.message, { type: 'error' }); }
  };

  return (
    <>
      <div role="toolbar" aria-label="Bulk order actions" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, margin: '0 0 12px', padding: '10px 12px', borderRadius: 12, background: selectedIds.length ? '#eff6ff' : '#f8fafc', border: '1px solid #e2e8f0', fontSize: 12.5 }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700 }}>
          <input type="checkbox" aria-label="Select all orders shown" checked={allSelected} disabled={!selectable.length || busy} onChange={toggleAll} />
          Select all {selectable.length} shown
        </label>
        <span role="status" style={{ fontWeight: 800 }}>{selectedIds.length} selected</span>
        {selectedIds.length > 0 && <button type="button" className="seller-tab-btn" disabled={busy} onClick={() => setSelectedIds([])}>Clear selection</button>}
        <button type="button" className="seller-tab-btn active" disabled={busy || !toAccept.length} onClick={() => runStatus(toAccept, 'confirmed')}>Accept selected ({toAccept.length})</button>
        <button type="button" className="seller-tab-btn" disabled={busy || (!allAcceptableCount && !hasMorePages)} onClick={runAcceptAll}>Accept all pending {hasMorePages ? '(all pages)' : `(${allAcceptableCount})`}</button>
        <button type="button" className="seller-tab-btn" disabled={busy || !toPrepare.length} onClick={() => runStatus(toPrepare, 'preparing')}>Start preparing ({toPrepare.length})</button>
        <button type="button" className="seller-tab-btn" disabled={busy || !toPick.length} onClick={openPicklist}>Pick list &amp; packing slips ({toPick.length})</button>
        <button type="button" className="seller-tab-btn" disabled={busy || !toLabel.length} onClick={printLabels}>🖨 Print labels ({toLabel.length})</button>
        <span style={{ flexBasis: '100%', fontSize: 11, color: '#64748b' }}>
          Shop All orders only. "Select all" picks every order in the list as currently filtered. Fulfilled by Bulkimart orders and orders waiting for payment cannot be selected. "Print labels" makes one PDF of the Shiprocket labels for the selected orders that have an AWB.
        </span>
      </div>

      {result && (
        <div role="status" style={{ margin: '0 0 12px', padding: '10px 12px', borderRadius: 12, border: '1px solid #e2e8f0', background: '#fff', fontSize: 12.5 }}>
          <strong>{result.succeeded.length} of {plural(result.requested, 'order')} {result.label}.</strong>
          {Array.isArray(result.files) && result.files.length > 0 && (
            <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {result.files.map((file, i) => (
                <a key={file.url} href={file.url} target="_blank" rel="noopener noreferrer" className="seller-tab-btn active" style={{ textDecoration: 'none' }}>
                  Open labels{result.files.length > 1 ? ` ${i + 1} of ${result.files.length}` : ''}
                </a>
              ))}
            </div>
          )}
          {result.failed.length > 0 && (
            <>
              <div style={{ marginTop: 6, fontWeight: 700 }}>{result.failed.length} {result.files ? 'not included' : 'not changed'}:</div>
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{result.failed.map((f) => <li key={f.orderId}><strong>{f.orderNo || 'Unknown order'}</strong> — {f.reason}</li>)}</ul>
            </>
          )}
          <button type="button" className="seller-tab-btn" style={{ marginTop: 8 }} onClick={() => setResult(null)}>Dismiss</button>
        </div>
      )}

      {picklist && (
        <ModalPortal style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.6)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div role="dialog" aria-modal="true" aria-labelledby="picklist-title" style={{ background: '#fff', borderRadius: 14, width: '100%', maxWidth: 720, maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 18px', borderBottom: '1px solid #e2e8f0' }}>
              <h3 id="picklist-title" style={{ margin: 0, fontSize: 16 }}>Pick list — {plural(picklist.slips.length, 'order')}, {plural(picklist.totalUnits, 'unit')}</h3>
              <button type="button" aria-label="Close" onClick={() => setPicklist(null)} style={{ border: 0, background: 'none', fontSize: 20, cursor: 'pointer' }}>×</button>
            </div>
            <div style={{ overflowY: 'auto', padding: '10px 18px', fontSize: 12.5 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr>{['Product', 'Variant', 'SKU', 'Qty', 'Orders'].map((h) => <th key={h} style={{ textAlign: 'left', borderBottom: '1px solid #e2e8f0', padding: 6 }}>{h}</th>)}</tr></thead>
                <tbody>{picklist.lines.map((l) => (
                  <tr key={`${l.productId}:${l.variantId}`}>
                    <td style={{ padding: 6 }}>{l.name}</td><td style={{ padding: 6 }}>{l.variantName || '—'}</td><td style={{ padding: 6 }}>{l.sku || '—'}</td>
                    <td style={{ padding: 6, fontWeight: 800 }}>{l.quantity}</td><td style={{ padding: 6 }}>{l.orders.map((o) => `${o.orderNo} × ${o.qty}`).join(', ')}</td>
                  </tr>
                ))}</tbody>
              </table>
              {picklist.skipped.length > 0 && (
                <p style={{ marginTop: 10 }}><strong>Not included:</strong> {picklist.skipped.map((s) => `${s.orderNo || 'Unknown'} (${s.reason})`).join('; ')}</p>
              )}
              <p style={{ color: '#64748b' }}>The printable version also has one packing slip per order (ship-to address, items, and the cash to collect for Cash on Delivery). Printing changes nothing on the orders.</p>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 18px', borderTop: '1px solid #e2e8f0' }}>
              <button type="button" className="seller-tab-btn" onClick={() => setPicklist(null)}>Close</button>
              <button type="button" className="seller-tab-btn active" disabled={!picklist.slips.length} onClick={printPicklist}>Print pick list &amp; packing slips</button>
            </div>
          </div>
        </ModalPortal>
      )}
    </>
  );
}
