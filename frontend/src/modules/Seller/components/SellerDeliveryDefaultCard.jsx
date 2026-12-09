import React, { useContext, useState } from 'react';
import SellerContext from '../context/SellerContext';
import { apiUrl } from '../../../utils/api';
import { DELIVERY_METHOD_HINTS } from './DeliveryMethodField';
import RegistrationDeliveryMethod from './RegistrationDeliveryMethod';

/**
 * The seller's default delivery method: the one every new Shop All product inherits. Shows what is still
 * pending (FBB awaiting approval, a missing Self Delivery area) with the next steps. An approved seller can
 * change it here (PUT /api/sellers/delivery-default): new products only; existing products keep their method.
 * `compact` (Products list) renders only a short line unless something needs the seller's attention.
 */
const headers = () => ({ Authorization: `Bearer ${localStorage.getItem('sellerToken') || ''}`, 'Content-Type': 'application/json' });

const BADGES = {
  pending_approval: 'PENDING APPROVAL', setup_pending: 'SETUP PENDING', subscription_required: 'SUBSCRIPTION REQUIRED', area_required: 'DELIVERY AREA NEEDED',
};

export default function SellerDeliveryDefaultCard({ compact = false }) {
  const { sellerDeliveryDefault: view, fetchSellerProfile } = useContext(SellerContext) || {};
  const [editing, setEditing] = useState(false);
  const [choice, setChoice] = useState(null);
  const [charges, setCharges] = useState(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);
  if (!view) return null;
  const pending = view.status !== 'active';
  if (compact && !pending) {
    return (
      <p role="note" style={{ fontSize: 12, color: '#475569', margin: '0 0 10px' }}>
        New products use your default delivery method: <strong>{view.label}</strong>.
      </p>
    );
  }

  const open = () => { setChoice({ method: view.method, fbbChargesAccepted: false }); setMessage(null); setEditing(true); };
  const leavingFbb = view.method === 'fbb' && choice?.method && choice.method !== 'fbb';
  const canSave = choice?.method && choice.method !== view.method && (choice.method !== 'fbb' || choice.fbbChargesAccepted) && !saving;

  const save = async () => {
    setSaving(true); setMessage(null);
    try {
      const res = await fetch(apiUrl('/api/sellers/delivery-default'), {
        method: 'PUT', headers: headers(),
        body: JSON.stringify({ method: choice.method, fbbChargesAccepted: choice.fbbChargesAccepted === true, acceptedChargeVersion: charges?.current?.version ?? undefined }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setMessage({ tone: 'error', text: body.message || 'Could not change the default delivery method' }); return; }
      setEditing(false);
      setMessage({ tone: 'success', text: body.message || 'Default delivery method changed.' });
      await fetchSellerProfile?.({ fresh: true });
    } catch {
      setMessage({ tone: 'error', text: 'Could not reach the server. Check your connection and try again.' });
    } finally { setSaving(false); }
  };

  const tone = pending ? { background: '#fffbeb', border: '1px solid #fde68a' } : {};
  return (
    <section className={compact ? undefined : 'seller-profile-card'} aria-label="Default delivery method"
      style={{ ...(compact ? { padding: '12px 14px', borderRadius: 12, marginBottom: 12 } : {}), ...tone }}>
      <h2 style={compact ? { fontSize: 14, margin: '0 0 4px' } : undefined}>Default delivery method</h2>
      <p style={{ margin: '4px 0', fontSize: 13 }}>
        <strong>{view.label}</strong>
        {BADGES[view.status] && <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 800, color: '#92400e' }}>{BADGES[view.status]}</span>}
      </p>
      {!compact && <p style={{ fontSize: 12, color: '#64748b', margin: '2px 0 6px' }}>{DELIVERY_METHOD_HINTS[view.method]}</p>}
      {view.nextSteps?.length > 0 && (
        <>
          <p style={{ fontSize: 12, fontWeight: 700, margin: '6px 0 2px' }}>Next steps</p>
          <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.6 }}>{view.nextSteps.map((step) => <li key={step}>{step}</li>)}</ol>
        </>
      )}
      {message && (
        <p role={message.tone === 'error' ? 'alert' : 'status'} style={{ fontSize: 12, margin: '8px 0 0', color: message.tone === 'error' ? '#b42318' : '#067647' }}>{message.text}</p>
      )}

      {!compact && editing ? (
        <div style={{ marginTop: 10 }}>
          <RegistrationDeliveryMethod mode="change" value={choice} onChange={setChoice} onCharges={setCharges} />
          {choice?.method === 'self_delivery' && view.method !== 'self_delivery' && (
            <p role="note" style={{ fontSize: 12, margin: '8px 0 0' }}>Self Delivery needs your delivery area (pincodes or states) saved first, in the Self Delivery area card.</p>
          )}
          {leavingFbb && (
            <p role="note" style={{ fontSize: 12, margin: '8px 0 0', color: '#92400e' }}>
              Your existing FBB products stay with Fulfilled by Bulkimart and keep selling from the warehouse stock. Only products you add from now on use the new method.
            </p>
          )}
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <button type="button" className="review-edit-btn" onClick={() => setEditing(false)} disabled={saving}>Cancel</button>
            <button type="button" className="primary-onboarding-btn" onClick={save} disabled={!canSave}>
              {saving ? 'Saving…' : 'Save default'}
            </button>
          </div>
        </div>
      ) : (
        <p style={{ fontSize: 11, color: '#64748b', margin: '6px 0 0' }}>
          {view.registered ? 'New products use it automatically.' : 'Your store had no registered default, so new products use Easy Ship.'}{' '}
          Changing it affects new products only. To change products you already listed, use &quot;Change Delivery Method&quot; in Products.
        </p>
      )}
      {!compact && !editing && view.changeable && (
        <button type="button" className="review-edit-btn" onClick={open} style={{ marginTop: 8 }}>Change default delivery method</button>
      )}
    </section>
  );
}
