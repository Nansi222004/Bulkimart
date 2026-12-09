import React, { useEffect, useState } from 'react';
import { apiUrl } from '../../../utils/api';
import { FbbChargeSummary } from './DeliveryMethodField';

/**
 * Seller registration: the ONE default delivery method for the store's physical Shop All products.
 * Every new product inherits it (the server decides). After approval it can be changed from Store profile
 * (mode="change", SellerDeliveryDefaultCard). Individual
 * products can still be switched from Products → Change Delivery Method.
 *
 * Options, COD rules, duties and FBB charges come from GET /api/sellers/registration/delivery-methods.
 * Choosing FBB needs the charges accepted and does not grant FBB: Bulkimart approves it separately.
 */
const authHeaders = () => ({ Authorization: `Bearer ${localStorage.getItem('sellerToken') || ''}` });

export default function RegistrationDeliveryMethod({ value, onChange, mode = 'register', onCharges }) {
  const changing = mode === 'change';
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const choice = value || { method: '', fbbChargesAccepted: false };

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    fetch(apiUrl('/api/sellers/registration/delivery-methods'), { headers: authHeaders(), signal: controller.signal })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok || !body?.data) throw new Error(body.message || 'Could not load the delivery methods');
        setData(body.data); onCharges?.(body.data.fbbCharges || null);
      })
      .catch((e) => { if (e.name !== 'AbortError') setError(e.message); });
    return () => controller.abort();
  }, [attempt]);

  const pick = (method) => onChange({ method, fbbChargesAccepted: method === 'fbb' ? choice.fbbChargesAccepted && choice.method === 'fbb' : false });

  return (
    <div className="onboarding-form-group" role="radiogroup" aria-label="Default delivery method"
      style={{ border: '1.5px solid var(--border-color, #e2e8f0)', borderRadius: 12, padding: 14 }}>
      {!changing && <span className="onboarding-label">🚚 Default delivery method for Shop All products</span>}
      <p style={{ fontSize: 12, color: 'var(--text-secondary, #64748b)', margin: '4px 0 10px' }}>
        {changing
          ? 'Choose the method new products will use. Products you already listed keep their current method, and orders already placed are not affected.'
          : 'Choose one. Every new product you add will use it automatically. You can change this default later from Store profile, and the delivery method of individual products from Products.'}
      </p>
      {error && (
        <p role="alert" style={{ fontSize: 12, color: '#b42318' }}>
          {error} <button type="button" className="review-edit-btn" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
        </p>
      )}
      {!data && !error && <p style={{ fontSize: 12 }}>Loading delivery methods…</p>}
      <div style={{ display: 'grid', gap: 10 }}>
        {(data?.options || []).map((option) => {
          const selected = choice.method === option.value;
          return (
            <label key={option.value} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: 12, borderRadius: 10,
              border: selected ? '2px solid var(--primary)' : '1.5px solid #e2e8f0', background: selected ? 'var(--primary-light)' : '#fff',
              cursor: option.available ? 'pointer' : 'not-allowed', opacity: option.available ? 1 : 0.55 }}>
              <input type="radio" name={changing ? 'changeDefaultDeliveryMethod' : 'defaultDeliveryMethod'} value={option.value} checked={selected} disabled={!option.available}
                onChange={() => pick(option.value)} style={{ marginTop: 3 }} />
              <span style={{ fontSize: 12.5, lineHeight: 1.5 }}>
                <strong style={{ fontSize: 13.5 }}>{option.label}</strong>
                {!option.available && <em style={{ marginLeft: 6 }}>(not available right now)</em>}
                <span style={{ display: 'block' }}>{option.summary}</span>
                <span style={{ display: 'block' }}><strong>Payments:</strong> {option.cod}</span>
                <span style={{ display: 'block' }}><strong>Charges:</strong> {option.charges}</span>
                <span style={{ display: 'block' }}><strong>You will:</strong> {(option.responsibilities || []).join('; ')}.</span>
              </span>
            </label>
          );
        })}
      </div>

      {choice.method === 'fbb' && (
        <div role="group" aria-label="Fulfilled by Bulkimart charges" style={{ marginTop: 12, padding: 12, borderRadius: 10, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
          <strong style={{ fontSize: 12.5 }}>Fulfilled by Bulkimart — charges</strong>
          <FbbChargeSummary preview={data?.fbbCharges} />
          <p role="note" style={{ fontSize: 12, marginTop: 8 }}>
            Choosing FBB submits an application and does not require payment. After Bulkimart approves your store, buy an FBB Service Subscription before adding FBB products or requesting stock pickup. Products go on sale only after the warehouse receives and verifies your stock.
          </p>
          <label style={{ display: 'flex', gap: 8, fontSize: 12, marginTop: 6 }}>
            <input type="checkbox" checked={choice.fbbChargesAccepted === true}
              onChange={(e) => onChange({ method: 'fbb', fbbChargesAccepted: e.target.checked })} />
            I accept the Fulfilled by Bulkimart charges and understand that approval and an active subscription are required before FBB operations start.
          </label>
        </div>
      )}
    </div>
  );
}
