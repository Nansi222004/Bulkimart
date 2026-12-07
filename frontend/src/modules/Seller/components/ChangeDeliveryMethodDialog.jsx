import React, { useState } from 'react';
import { apiUrl } from '../../../utils/api';
import { DELIVERY_METHOD_LABELS, DELIVERY_METHOD_HINTS, FbbChargeSummary, sellerAuthHeaders, useFbbChargePreview } from './DeliveryMethodField';

/**
 * "Change Delivery Method" for one or several products (Products list). Choose the target → confirm → result.
 *
 * The server applies the existing rules to every product on its own: Easy Ship ⇄ Self Delivery (Self Delivery
 * needs a delivery area), Easy Ship / Self Delivery → FBB through the FBB conversion (approval, accepted charges,
 * no open orders, stock set aside), and FBB never goes back. Eligible products change; the rest are skipped and
 * listed with the reason. The seller's registered default delivery method is never changed by this.
 */
const TARGETS = ['easy_ship', 'self_delivery', 'fbb'];

export const currentDeliveryMethod = (raw) => raw?.deliveryMethod || 'easy_ship';
/** Physical Shop All retail products can change method; FBB products are locked (one-way). */
export const deliveryMethodChangeable = (raw) => Boolean(raw) && raw.type === 'ecommerce' && raw.fulfillmentType !== 'digital'
  && !(raw.sellingChannels?.length === 1 && raw.sellingChannels[0] === 'wholesale') && raw.deliveryMethod !== 'fbb';

export default function ChangeDeliveryMethodDialog({ products, onClose, onDone }) {
  const single = products.length === 1;
  const [target, setTarget] = useState('');
  const [stage, setStage] = useState('choose'); // choose → confirm → done
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const { preview, error: chargeError } = useFbbChargePreview(target === 'fbb');
  const fbbBlocked = target === 'fbb' && preview?.readiness && !preview.readiness.ready;
  const alreadyAll = target && products.every((p) => currentDeliveryMethod(p.raw) === target);
  const canContinue = target && !alreadyAll && !fbbBlocked && (target !== 'fbb' || (accepted && preview));

  const apply = async () => {
    setBusy(true); setError('');
    const body = { deliveryMethod: target, ...(target === 'fbb' ? { confirm: true, acceptedChargeVersion: preview?.current?.version ?? null } : {}) };
    try {
      const res = await fetch(apiUrl(single ? `/api/products/${products[0].id}/delivery-method` : '/api/products/delivery-method/bulk'), {
        method: 'POST', headers: { ...sellerAuthHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(single ? body : { ...body, productIds: products.map((p) => p.id) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.message || 'The delivery method was not changed');
      const data = json.data || {};
      setResult(single
        ? { requested: 1, updated: data.changed ? [{ productId: products[0].id, name: products[0].name }] : [], skipped: data.changed ? [] : [{ productId: products[0].id, name: products[0].name, reason: json.message }] }
        : data);
      setStage('done');
      onDone?.();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const overlay = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 };
  const panel = { background: '#fff', borderRadius: 12, width: '100%', maxWidth: 560, maxHeight: '88vh', display: 'flex', flexDirection: 'column' };
  const title = single ? products[0].name : `${products.length} selected products`;

  return (
    <div role="presentation" onClick={busy ? undefined : onClose} style={overlay}>
      <div role="dialog" aria-modal="true" aria-labelledby="change-delivery-title" onClick={(e) => e.stopPropagation()} style={panel}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 18px', borderBottom: '1px solid #e2e8f0' }}>
          <div>
            <h3 id="change-delivery-title" style={{ margin: 0, fontSize: 16 }}>Change Delivery Method</h3>
            <div style={{ fontSize: 12.5, color: '#64748b' }}>{title}</div>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" style={{ border: 0, background: 'none', fontSize: 20, cursor: 'pointer' }}>×</button>
        </div>

        <div style={{ overflowY: 'auto', padding: '12px 18px 16px', fontSize: 13 }}>
          {stage === 'choose' && (
            <>
              <p style={{ margin: '0 0 8px' }}>
                Current: {single ? <strong>{DELIVERY_METHOD_LABELS[currentDeliveryMethod(products[0].raw)]}</strong>
                  : Object.entries(products.reduce((acc, p) => { const m = currentDeliveryMethod(p.raw); acc[m] = (acc[m] || 0) + 1; return acc; }, {}))
                    .map(([m, n]) => `${n} ${DELIVERY_METHOD_LABELS[m]}`).join(' · ')}
              </p>
              <div role="radiogroup" aria-label="New delivery method" style={{ display: 'grid', gap: 8 }}>
                {TARGETS.map((value) => {
                  const isCurrent = single && currentDeliveryMethod(products[0].raw) === value;
                  return (
                    <label key={value} style={{ display: 'flex', gap: 9, alignItems: 'flex-start', padding: 10, borderRadius: 10, border: target === value ? '2px solid var(--primary, #078ccb)' : '1.5px solid #e2e8f0', opacity: isCurrent ? 0.55 : 1, cursor: isCurrent ? 'not-allowed' : 'pointer' }}>
                      <input type="radio" name="targetDeliveryMethod" value={value} checked={target === value} disabled={isCurrent || busy}
                        onChange={() => { setTarget(value); setAccepted(false); setError(''); }} />
                      <span>
                        <strong>{DELIVERY_METHOD_LABELS[value]}</strong>{isCurrent && <em style={{ marginLeft: 6, fontSize: 11 }}>(current)</em>}
                        <span style={{ display: 'block', fontSize: 11.5, color: '#64748b' }}>{DELIVERY_METHOD_HINTS[value]}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
              {target === 'self_delivery' && <p style={{ fontSize: 11.5, marginTop: 8 }}>Self Delivery needs your delivery area (Store profile → Self Delivery area). Customers can pay online only.</p>}
              {target === 'fbb' && (
                <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  {fbbBlocked ? (
                    <p role="alert" style={{ color: '#b42318', fontWeight: 600, margin: 0 }}>
                      {(preview.readiness.blockers || []).some((b) => /not enabled for this store/i.test(b))
                        ? 'Fulfilled by Bulkimart is not approved for your store yet. Ask Bulkimart to enable FBB first.'
                        : `Fulfilled by Bulkimart is not ready yet: ${(preview.readiness.blockers || []).join('; ')}`}
                    </p>
                  ) : (
                    <>
                      <strong style={{ fontSize: 12.5 }}>Fulfilled by Bulkimart — charges</strong>
                      {preview ? <FbbChargeSummary preview={preview} /> : !chargeError && <p style={{ fontSize: 11.5 }}>Loading charges…</p>}
                      <p role="alert" style={{ fontSize: 11.5, fontWeight: 600, marginTop: 6 }}>
                        This change is permanent: these products can never go back to Easy Ship or Self Delivery. Their stock becomes 0 here and is set only by
                        what the Bulkimart warehouse receives and verifies. A product with open orders you are delivering is skipped.
                      </p>
                      <label style={{ display: 'flex', gap: 8, fontSize: 11.5, marginTop: 6 }}>
                        <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} disabled={busy || !preview} />
                        I accept these charges and understand the change cannot be undone.
                      </label>
                    </>
                  )}
                  {chargeError && <p role="alert" style={{ color: '#b42318', fontSize: 11.5 }}>{chargeError}</p>}
                </div>
              )}
              {alreadyAll && <p role="status" style={{ fontSize: 11.5, marginTop: 8 }}>{single ? 'This product already uses' : 'All selected products already use'} {DELIVERY_METHOD_LABELS[target]}.</p>}
              <p style={{ fontSize: 11, color: '#64748b', marginTop: 10 }}>Orders already placed keep their original delivery method. Your registered default delivery method does not change.</p>
            </>
          )}

          {stage === 'confirm' && (
            <div role="alertdialog" aria-label="Confirm delivery method change">
              <p style={{ marginTop: 0 }}>
                Change <strong>{single ? `"${products[0].name}"` : `${products.length} products`}</strong> to <strong>{DELIVERY_METHOD_LABELS[target]}</strong>?
              </p>
              {!single && <p style={{ fontSize: 12 }}>Products that cannot change (for example Fulfilled by Bulkimart products, products already on {DELIVERY_METHOD_LABELS[target]}, or products with open orders when moving to FBB) are skipped and listed afterwards.</p>}
              {target === 'fbb' && <p style={{ fontSize: 12, fontWeight: 600 }}>Moving to Fulfilled by Bulkimart cannot be undone.</p>}
            </div>
          )}

          {stage === 'done' && result && (
            <div role="status">
              <p style={{ marginTop: 0 }}><strong>{result.updated.length}</strong> of {result.requested} product{result.requested === 1 ? '' : 's'} changed to {DELIVERY_METHOD_LABELS[target]}.</p>
              {result.skipped?.length > 0 && (
                <>
                  <p style={{ fontWeight: 700, marginBottom: 4 }}>{result.skipped.length} skipped:</p>
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
                    {result.skipped.map((s) => <li key={s.productId}><strong>{s.name || 'Unknown product'}</strong> — {s.reason}</li>)}
                  </ul>
                </>
              )}
            </div>
          )}

          {error && <p role="alert" style={{ color: '#b42318', fontSize: 12, marginTop: 8 }}>{error}</p>}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 18px', borderTop: '1px solid #e2e8f0' }}>
          {stage === 'choose' && <>
            <button type="button" className="seller-products-button" onClick={onClose}>Cancel</button>
            <button type="button" className="seller-products-button seller-products-primary" disabled={!canContinue} onClick={() => setStage('confirm')}>Continue</button>
          </>}
          {stage === 'confirm' && <>
            <button type="button" className="seller-products-button" onClick={() => setStage('choose')} disabled={busy}>Back</button>
            <button type="button" className="seller-products-button seller-products-primary" onClick={apply} disabled={busy}>{busy ? 'Applying…' : 'Confirm change'}</button>
          </>}
          {stage === 'done' && <button type="button" className="seller-products-button seller-products-primary" onClick={onClose}>Done</button>}
        </div>
      </div>
    </div>
  );
}
