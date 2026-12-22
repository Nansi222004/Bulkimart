import React from 'react';

// The built-in fields of the parcel booking form that the admin may show, hide, make required, rename and reorder
// (backend services/parcelPolicy.service.js PARCEL_FORM_FIELDS). Pickup, drop, goods category and the restrictions
// box are system fields: always shown and required, because pricing, rider dispatch and the legal terms need them.
export const FORM_FIELDS = [
  ['description', 'What are you sending?'],
  ['weightKg', 'Weight (kg)'],
  ['dimensions', 'Size (L × W × H cm)'],
  ['packages', 'Number of packages'],
  ['instructions', 'Instructions for the rider'],
];
const SYSTEM_FIELDS = ['Pickup address and contact', 'Drop address and contact', 'Goods category', 'Accept parcel restrictions'];
const defaultLabel = key => FORM_FIELDS.find(([k]) => k === key)?.[1] || key;

/** Rows for the editor: the saved order first, then any field not saved yet (shown, optional). */
export const bookingFormFromConfig = config => {
  const saved = config?.bookingForm?.fields || [];
  const keys = [...saved.map(f => f.key).filter(k => FORM_FIELDS.some(([d]) => d === k)), ...FORM_FIELDS.map(([k]) => k).filter(k => !saved.some(f => f.key === k))];
  return keys.map(key => { const f = saved.find(x => x.key === key) || {}; return { key, label: f.label || '', placeholder: f.placeholder || '', visible: f.visible !== false, required: f.required === true }; });
};
/** The policy's bookingForm, or undefined while it is today's form (all shown, optional, default order and labels). */
export const bookingFormToConfig = (rows, hadSaved) => {
  const untouched = rows.every((r, i) => r.key === FORM_FIELDS[i][0] && r.visible && !r.required && !r.label.trim() && !r.placeholder.trim());
  if (untouched && !hadSaved) return undefined;
  return { fields: rows.map(r => ({ key: r.key, visible: r.visible, required: r.visible && r.required, ...(r.label.trim() ? { label: r.label.trim() } : {}), ...(r.placeholder.trim() ? { placeholder: r.placeholder.trim() } : {}) })) };
};

export default function BookingFormSettings({ rows, setRows, hasVehicles }) {
  const update = (i, k, v) => setRows(list => list.map((r, n) => (n === i ? { ...r, [k]: v, ...(k === 'visible' && !v ? { required: false } : {}) } : r)));
  const move = (i, to) => setRows(list => { const next = [...list];[next[i], next[to]] = [next[to], next[i]]; return next; });
  return <fieldset className="parcel-settings-group"><legend>Booking form</legend>
    <p>Choose which of these fields customers see when they book a parcel, which must be filled in, their order and their wording. Questions for one vehicle only (for example "Need loading help?") are set on that vehicle.</p>
    {!hasVehicles && <p className="parcel-vehicle-help" role="note">These settings apply once you have at least one vehicle. The single "Doorstep delivery" service keeps its fixed form.</p>}
    <p className="parcel-vehicle-help" role="note"><strong>Always shown and required:</strong> {SYSTEM_FIELDS.join(', ')}. Prices, rider dispatch and the delivery terms depend on them.</p>
    <div className="parcel-form-field-list">{rows.map((r, i) => <div key={r.key} className={'parcel-form-field-row' + (r.visible ? '' : ' is-hidden')}>
      <div className="parcel-form-field-order">
        <button type="button" className="parcel-mini parcel-mini-arrow" disabled={i === 0} aria-label={`Move ${defaultLabel(r.key)} up`} title="Move up" onClick={() => move(i, i - 1)}>↑</button>
        <button type="button" className="parcel-mini parcel-mini-arrow" disabled={i === rows.length - 1} aria-label={`Move ${defaultLabel(r.key)} down`} title="Move down" onClick={() => move(i, i + 1)}>↓</button>
      </div>
      <div className="parcel-vehicle-grid">
        <label>Label customers see<input maxLength={80} value={r.label} placeholder={defaultLabel(r.key)} onChange={e => update(i, 'label', e.target.value)} /><small>Blank = {defaultLabel(r.key)}</small></label>
        <label>Example shown in the box<input maxLength={80} value={r.placeholder} onChange={e => update(i, 'placeholder', e.target.value)} /></label>
        <label className="parcel-check"><input type="checkbox" checked={r.visible} onChange={e => update(i, 'visible', e.target.checked)} />Show this field</label>
        <label className="parcel-check"><input type="checkbox" checked={r.visible && r.required} disabled={!r.visible} onChange={e => update(i, 'required', e.target.checked)} />Must be filled in</label>
      </div>
    </div>)}</div>
    <small>A hidden field is not asked and not checked. If weight is hidden or left blank, the vehicle's full capacity is used for the fare.</small>
  </fieldset>;
}
