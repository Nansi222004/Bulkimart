import React from 'react';

// Admin → Parcel delivery → Settings → Pickup & delivery checks (policy config.proof, backend/services/parcelProof.service.js).
// Parcels only: shop orders keep their delivery OTP.
export const proofFromConfig = config => {
  const p = config?.proof || {};
  return {
    pickupOtp: p.pickupOtp !== false,
    deliveryOtp: p.deliveryOtp !== false,
    highValueEnabled: p.highValueOtp?.enabled === true,
    highValueRupees: p.highValueOtp?.minFarePaise ? p.highValueOtp.minFarePaise / 100 : 500,
    photoEnabled: p.photoProof?.enabled === true,
    photoPercent: p.photoProof?.percent ?? 20,
  };
};
export const proofToConfig = v => ({
  pickupOtp: v.pickupOtp,
  deliveryOtp: v.deliveryOtp,
  highValueOtp: { enabled: v.highValueEnabled, minFarePaise: v.highValueRupees === '' ? 0 : Math.round(Number(v.highValueRupees) * 100) },
  photoProof: { enabled: v.photoEnabled, percent: v.photoPercent === '' ? 20 : Number(v.photoPercent) },
});

export default function ProofSettings({ value, onChange }) {
  const set = (k, x) => onChange({ ...value, [k]: x });
  return <fieldset className="parcel-settings-group"><legend>Pickup and delivery checks</legend>
    <p>Choose how riders prove they collected and delivered a parcel. The checks for a parcel are fixed when a rider accepts it, so a change applies to parcels accepted after you save. Shop orders are not affected.</p>
    <label className="parcel-check"><input type="checkbox" checked={value.pickupOtp} onChange={e => set('pickupOtp', e.target.checked)} />Pickup OTP: the rider enters the sender's 6-digit code to confirm pickup</label>
    <label className="parcel-check"><input type="checkbox" checked={value.deliveryOtp} onChange={e => set('deliveryOtp', e.target.checked)} />Delivery OTP: the rider enters the recipient's 6-digit code to complete delivery</label>
    <p className="parcel-vehicle-help" role="note">With an OTP off, the rider confirms with one tap after tapping Reached at the address. You can still turn the OTP on for one booking, or for a suspicious rider.</p>
    <label className="parcel-check"><input type="checkbox" checked={value.highValueEnabled} onChange={e => set('highValueEnabled', e.target.checked)} />High-value parcels: both OTPs compulsory when the fare is at least the amount below</label>
    <div className="parcel-grid"><label>High-value fare (₹)<input type="number" min="1" step="1" required={value.highValueEnabled} disabled={!value.highValueEnabled} value={value.highValueRupees} onChange={e => set('highValueRupees', e.target.value === '' ? '' : Number(e.target.value))} /><small>The parcel's total fare, including any extras.</small></label></div>
    <label className="parcel-check"><input type="checkbox" checked={value.photoEnabled} onChange={e => set('photoEnabled', e.target.checked)} />Random photo proof: on some deliveries the rider must take a photo of the delivered parcel</label>
    <div className="parcel-grid"><label>Share of deliveries checked (%)<input type="number" min="1" max="100" step="1" required={value.photoEnabled} disabled={!value.photoEnabled} value={value.photoPercent} onChange={e => set('photoPercent', e.target.value === '' ? '' : Number(e.target.value))} /><small>Picked at random. The rider finds out only at the drop point, so any delivery may be checked. 100 = every delivery.</small></label></div>
    <p>Suspicious rider? Turn on <strong>strict checks</strong> for that rider from a booking they carried (Parcel bookings → booking → Pickup and delivery checks): both OTPs and a photo on every parcel they take.</p>
  </fieldset>;
}
