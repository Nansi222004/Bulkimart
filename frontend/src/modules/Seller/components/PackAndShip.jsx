import React, { useState } from 'react';
import { apiUrl } from '../../../utils/api';

const CANCELLING = ['requested', 'cancelling', 'awaiting_provider', 'uncertain', 'confirmed'];

/**
 * What the seller prints for one Shop All order it packs itself: Shiprocket's shipping label (outside the parcel)
 * and Bulkimart's packing slip (inside). Same endpoints as the bulk toolbar; both can be printed again.
 */
export default function PackAndShip({ order, notify }) {
  const [busy, setBusy] = useState('');
  const own = order.channel === 'ecommerce' && order.deliveryMethod !== 'fbb' && !CANCELLING.includes(order.shiprocket?.cancellation?.state);
  const slip = own && ['confirmed', 'preparing'].includes(order.status) && order.vendorDecision?.status === 'accepted';
  const label = own && Boolean(order.shiprocket?.awb && order.shiprocket?.shipmentId) && ['preparing', 'dispatched'].includes(order.status);
  if (!slip && !label) return null;

  const print = async (kind) => {
    setBusy(kind);
    try {
      const res = await fetch(apiUrl(kind === 'label' ? '/api/sellers/orders/labels' : '/api/sellers/orders/picklist/print-link'), {
        method: 'POST', headers: { Authorization: `Bearer ${localStorage.getItem('sellerToken')}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ orderIds: [order._id] }),
      });
      const body = await res.json().catch(() => ({}));
      const url = kind === 'label' ? body.data?.files?.[0]?.url : body.data?.path && apiUrl(body.data.path);
      if (!res.ok || !url) throw new Error(body.data?.skipped?.[0]?.reason || body.message || 'Could not open it for printing. Please try again.');
      window.open(url, '_blank', 'noopener');
    } catch (error) { notify?.(error.message, { type: 'error' }); } finally { setBusy(''); }
  };

  return (
    <div aria-label="Pack and ship" style={{ margin: '0 0 12px', padding: 14, borderRadius: 12, background: '#f0f9ff', border: '1px solid #bae6fd' }}>
      <strong style={{ display: 'block', fontSize: 14, marginBottom: 8 }}>Pack & ship</strong>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {label && <button type="button" className="order-action-btn-sm accept" disabled={Boolean(busy)} onClick={() => print('label')}>{busy === 'label' ? 'Opening…' : 'Print shipping label'}</button>}
        {slip && <button type="button" className="order-action-btn-sm" disabled={Boolean(busy)} onClick={() => print('slip')}>{busy === 'slip' ? 'Opening…' : 'Print packing slip'}</button>}
      </div>
      <p style={{ margin: '8px 0 0', fontSize: 12.5, color: '#475569' }}>{label
        ? 'Paste the shipping label on the outside of the parcel: the courier scans it at pickup. Put the packing slip inside.'
        : 'Put the packing slip inside the parcel. The shipping label appears here once you book Shiprocket.'}</p>
    </div>
  );
}
