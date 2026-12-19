import React, { useEffect, useState } from 'react';
import { apiUrl } from '../../../utils/api';

/**
 * Seller registration, Quick Commerce stores: how far from the store they deliver Quick orders (km).
 * The maximum comes from GET /api/sellers/registration/delivery-methods (quickMaxRadiusKm); the server checks it again.
 */
export default function RegistrationQuickRadius({ value, onChange, showError }) {
  const [max, setMax] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch(apiUrl('/api/sellers/registration/delivery-methods'), { headers: { Authorization: `Bearer ${localStorage.getItem('sellerToken') || ''}` }, signal: controller.signal })
      .then(res => res.json().catch(() => ({})))
      .then(body => { const n = Number(body?.data?.quickMaxRadiusKm); if (Number.isFinite(n) && n > 0) setMax(n); })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  const km = Number(value);
  const tooFar = max != null && Number.isFinite(km) && km > max;
  return (
    <div className="onboarding-form-group">
      <label className="onboarding-label" htmlFor="quick-radius">How far from your store will you deliver Quick Commerce orders? (km) *</label>
      <input id="quick-radius" className="onboarding-input" type="number" min="0.5" step="0.1" max={max ?? undefined}
        value={value || ''} placeholder={max != null ? `Up to ${max} km` : 'e.g. 5'} onChange={e => onChange(e.target.value)} />
      <small style={{ display: 'block', marginTop: 4, color: tooFar || showError ? '#b91c1c' : '#64748b' }}>
        {tooFar ? `You can set up to ${max} km.` : `${max != null ? `Up to ${max} km from your store pin. ` : ''}Customers farther than this do not see your Quick Commerce products. You can change it later in Profile.`}
      </small>
    </div>
  );
}
