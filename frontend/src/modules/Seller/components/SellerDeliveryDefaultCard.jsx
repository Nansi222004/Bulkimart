import React, { useContext } from 'react';
import SellerContext from '../context/SellerContext';
import { DELIVERY_METHOD_HINTS } from './DeliveryMethodField';

/**
 * The seller's registered default delivery method — read-only (chosen once at registration; there is no way to
 * change it here). Shows what is still pending, e.g. FBB awaiting Bulkimart's approval or a missing Self Delivery
 * area, with the next steps. `compact` (Products list) renders only when something needs the seller's attention.
 */
export default function SellerDeliveryDefaultCard({ compact = false }) {
  const { sellerDeliveryDefault: view } = useContext(SellerContext) || {};
  if (!view) return null;
  const pending = view.status !== 'active';
  if (compact && !pending) {
    return (
      <p role="note" style={{ fontSize: 12, color: '#475569', margin: '0 0 10px' }}>
        New products use your default delivery method: <strong>{view.label}</strong>.
      </p>
    );
  }
  const tone = pending ? { background: '#fffbeb', border: '1px solid #fde68a' } : {};
  return (
    <section className={compact ? undefined : 'seller-profile-card'} aria-label="Default delivery method"
      style={{ ...(compact ? { padding: '12px 14px', borderRadius: 12, marginBottom: 12 } : {}), ...tone }}>
      <h2 style={compact ? { fontSize: 14, margin: '0 0 4px' } : undefined}>Default delivery method</h2>
      <p style={{ margin: '4px 0', fontSize: 13 }}>
        <strong>{view.label}</strong>
        {view.status === 'pending_approval' && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 800, color: '#92400e' }}>PENDING APPROVAL</span>}
        {view.status === 'setup_pending' && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 800, color: '#92400e' }}>SETUP PENDING</span>}
        {view.status === 'subscription_required' && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 800, color: '#92400e' }}>SUBSCRIPTION REQUIRED</span>}
        {view.status === 'area_required' && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 800, color: '#92400e' }}>DELIVERY AREA NEEDED</span>}
      </p>
      {!compact && <p style={{ fontSize: 12, color: '#64748b', margin: '2px 0 6px' }}>{DELIVERY_METHOD_HINTS[view.method]}</p>}
      {view.nextSteps?.length > 0 && (
        <>
          <p style={{ fontSize: 12, fontWeight: 700, margin: '6px 0 2px' }}>Next steps</p>
          <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.6 }}>{view.nextSteps.map((step) => <li key={step}>{step}</li>)}</ol>
        </>
      )}
      <p style={{ fontSize: 11, color: '#64748b', margin: '6px 0 0' }}>
        {view.registered ? 'Chosen at registration.' : 'Your store had no registered default, so new products use Easy Ship.'} New products use it automatically and it cannot be changed here.
        To change individual products, use &quot;Change Delivery Method&quot; in Products.
      </p>
    </section>
  );
}
