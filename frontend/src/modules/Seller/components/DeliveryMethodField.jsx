import React, { useEffect, useState } from 'react';
import { apiUrl } from '../../../utils/api';
import { formatDate } from '../../../utils/dateFormat';

/**
 * Delivery method on the product form — read-only.
 *
 * A new physical Shop All product always uses the seller's registered default delivery method (chosen at
 * registration, changeable from Store profile). The server decides it; the form never sends one. When the default is Fulfilled by Bulkimart
 * the form shows the current FBB charges for the seller to accept (the accepted version travels with the
 * request), and says plainly when FBB is still waiting for Bulkimart's approval.
 *
 * An existing product's method is changed from the product list ("Change Delivery Method"), never here.
 * Quick Commerce, e-books and Wholesale-only listings have no delivery method (the form does not render this).
 */
export const DELIVERY_METHOD_LABELS = { easy_ship: 'Easy Ship', self_delivery: 'Self Delivery', fbb: 'Fulfilled by Bulkimart' };
export const DELIVERY_METHOD_HINTS = {
  easy_ship: 'You pack the order; Shiprocket picks it up and delivers it. Prepaid and Cash on Delivery where available.',
  self_delivery: 'You pack and deliver the order yourself — with a Bulkimart rider or your own courier. Customers can pay online only (no Cash on Delivery).',
  fbb: 'Send stock to the Bulkimart warehouse; Bulkimart packs and delivers. Paid service. Once a product is FBB it cannot go back.',
};
const BASIS = { per_unit: 'per unit', per_order: 'per order' };
export const sellerAuthHeaders = () => ({ Authorization: `Bearer ${localStorage.getItem('sellerToken') || ''}` });
const money = (n) => `₹${Number(n || 0).toFixed(2)}`;

export function FbbChargeSummary({ preview }) {
  const rates = preview?.current;
  if (!rates) return <p style={{ fontSize: 11.5 }}>No FBB charges are set at the moment.</p>;
  return (
    <div style={{ fontSize: 11.5 }}>
      <table style={{ borderCollapse: 'collapse', width: '100%', marginTop: 4 }}>
        <tbody>
          <tr><td>Storage (once, when the warehouse accepts each unit)</td><td style={{ textAlign: 'right' }}>{money(rates.storage.amount)} {BASIS[rates.storage.basis]}</td></tr>
          <tr><td>Packaging (when the order is packed)</td><td style={{ textAlign: 'right' }}>{money(rates.packaging.amount)} {BASIS[rates.packaging.basis]}</td></tr>
          <tr><td>Fulfilment (when the order leaves the warehouse)</td><td style={{ textAlign: 'right' }}>{money(rates.fulfillment.amount)} {BASIS[rates.fulfillment.basis]}</td></tr>
        </tbody>
      </table>
      {preview.upcoming && <p style={{ marginTop: 4 }}>New rates (version {preview.upcoming.version}) apply from {formatDate(preview.upcoming.effectiveFrom)}.</p>}
      <p style={{ marginTop: 4, color: 'var(--text-secondary)' }}>Charges are taken from your earnings before payout. {preview.shippingNote} {preview.taxNote}</p>
    </div>
  );
}

/** Loads the current FBB charges and this seller's FBB readiness (pilot approval, warehouse, rates). */
export function useFbbChargePreview(active) {
  const [state, setState] = useState({ preview: null, error: '' });
  useEffect(() => {
    if (!active) return undefined;
    const controller = new AbortController();
    fetch(apiUrl('/api/products/seller/fbb-charges'), { headers: sellerAuthHeaders(), signal: controller.signal })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.message || 'Could not load the FBB charges');
        setState({ preview: body.data, error: '' });
      })
      .catch((e) => { if (e.name !== 'AbortError') setState({ preview: null, error: e.message }); });
    return () => controller.abort();
  }, [active]);
  return state;
}

export default function DeliveryMethodField({ isEditing, savedMethod, value, disabled, onDefaultLoaded, onChargeAccepted }) {
  const [config, setConfig] = useState(null);
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch(apiUrl('/api/products/seller/delivery-methods'), { headers: sellerAuthHeaders(), signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => { if (body?.data) setConfig(body.data); })
      .catch(() => { /* Unavailable: the server still applies the registered default. */ });
    return () => controller.abort();
  }, []);

  const method = isEditing ? (savedMethod || 'easy_ship') : (config?.sellerDefault || null);
  // Keep the form's (display-only) method in step with the registered default, also after the form is reset.
  useEffect(() => {
    if (!isEditing && method && value !== method) onDefaultLoaded?.(method);
  }, [isEditing, method, value]); // eslint-disable-line react-hooks/exhaustive-deps

  const needsCharges = !isEditing && method === 'fbb';
  const { preview, error } = useFbbChargePreview(needsCharges);
  const notReady = preview?.readiness && !preview.readiness.ready;
  // Already accepted this exact charge version (registration or an earlier product): count it as accepted.
  useEffect(() => {
    if (preview?.alreadyAccepted && preview.current?.version != null) { setAccepted(true); onChargeAccepted?.(preview.current.version); }
  }, [preview]); // eslint-disable-line react-hooks/exhaustive-deps

  const box = { border: '1.5px solid var(--border-color)', borderRadius: 10, padding: 12 };
  if (!method) {
    return (
      <div className="onboarding-form-group" style={box}>
        <span className="onboarding-label">🚚 Delivery Method</span>
        <p style={{ fontSize: 11.5, marginTop: 4 }}>New products use your registered default delivery method.</p>
      </div>
    );
  }
  return (
    <div className="onboarding-form-group" style={box} aria-label="Delivery method">
      <span className="onboarding-label">🚚 Delivery Method</span>
      <p style={{ fontSize: 12.5, marginTop: 4 }}>
        <strong>{DELIVERY_METHOD_LABELS[method]}</strong>
        {!isEditing && <span style={{ color: 'var(--text-secondary)' }}> — your registered default. Every new product uses it.</span>}
      </p>
      <p style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{DELIVERY_METHOD_HINTS[method]}</p>
      {isEditing && (
        <p role="note" style={{ fontSize: 11, marginTop: 6 }}>
          {method === 'fbb'
            ? 'Stock for this product is managed by the Bulkimart warehouse. See Seller → FBB for stock, receipts and charges.'
            : 'To change it, use "Change Delivery Method" on this product in your Products list. Orders already placed keep their original delivery method.'}
        </p>
      )}
      {!isEditing && config && !config.enabled && method !== 'easy_ship' && (
        <p role="alert" style={{ fontSize: 11.5, color: '#b42318', marginTop: 6 }}>Delivery methods are paused right now, so new {DELIVERY_METHOD_LABELS[method]} products cannot be saved. Try again later.</p>
      )}
      {!isEditing && method === 'self_delivery' && (
        <p role="note" style={{ fontSize: 11, marginTop: 6 }}>Self Delivery needs your delivery area (Store profile → Self Delivery area) before a product can be saved.</p>
      )}
      {needsCharges && (
        <div role="group" aria-label="Fulfilled by Bulkimart charges" style={{ marginTop: 10, padding: 10, borderRadius: 8, background: 'var(--bg-secondary, #f7f7f7)' }}>
          {notReady ? (
            <p role="alert" style={{ fontSize: 11.5, color: '#b42318', fontWeight: 600 }}>
              {(preview.readiness.blockers || []).some((b) => /not enabled for this store/i.test(b))
                ? 'Fulfilled by Bulkimart is waiting for Bulkimart\'s approval for your store. You can add products once FBB is approved.'
                : `Fulfilled by Bulkimart is not ready yet: ${(preview.readiness.blockers || []).join('; ')}`}
            </p>
          ) : (
            <>
              <strong style={{ fontSize: 12.5 }}>Fulfilled by Bulkimart — charges</strong>
              {preview ? <FbbChargeSummary preview={preview} /> : !error && <p style={{ fontSize: 11.5 }}>Loading charges…</p>}
              <p style={{ fontSize: 11.5, marginTop: 6 }}>This product&apos;s stock is set only by what the Bulkimart warehouse receives and verifies. It cannot be moved to Easy Ship or Self Delivery later. These charges are separate from your FBB subscription, which pays for pickups.</p>
              {preview?.alreadyAccepted ? (
                <p role="status" style={{ fontSize: 11.5, marginTop: 6, color: '#166534', fontWeight: 600 }}>✓ You already accepted these charges, so this product uses them automatically.</p>
              ) : (
              <label style={{ display: 'flex', gap: 8, fontSize: 11.5, marginTop: 6 }}>
                <input type="checkbox" checked={accepted} disabled={disabled || !preview}
                  onChange={(e) => { setAccepted(e.target.checked); onChargeAccepted?.(e.target.checked ? (preview?.current?.version ?? null) : undefined); }} />
                I accept these charges for this product.
              </label>
              )}
            </>
          )}
          {error && <p role="alert" style={{ fontSize: 11.5, color: '#b42318', marginTop: 6 }}>{error}</p>}
        </div>
      )}
    </div>
  );
}
