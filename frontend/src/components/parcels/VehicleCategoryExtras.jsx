import React, { useState } from 'react';
import { apiUrl } from '../../utils/api';
import { boundedFetch } from '../../utils/portalRequests';

// Extra settings of one parcel vehicle category (all optional): classification, picture, use, the goods and areas
// it serves, its own route limit, a per-kg charge, booking questions and the documents its riders need.
// Money stays in paise in the vehicle row (as saved in the policy); inputs show rupees.
export const BUILT_IN_DOCUMENTS = [
  ['rc', 'Registration certificate (RC)', true], ['insurance', 'Insurance (third-party)', true], ['permit', 'Permit'],
  ['fitness', 'Fitness certificate'], ['puc', 'Pollution under control (PUC)'],
];
export const DEFAULT_LICENCE_CLASSES = [['MCWOG', 'Motorcycle without gear'], ['MCWG', 'Motorcycle with gear'], ['LMV', 'Light motor vehicle (non-transport)'], ['LMV-TR', 'Light motor vehicle (transport)'], ['E-RICKSHAW', 'E-rickshaw / e-cart'], ['TRANS', 'Transport vehicle (goods)'], ['HGMV', 'Heavy goods motor vehicle']];
const FIELD_TYPES = [['checkbox', 'Tick box'], ['select', 'Choice'], ['text', 'Text'], ['number', 'Number'], ['notes', 'Long text (notes)'], ['datetime', 'Date and time'], ['file', 'File or photo'], ['location', 'Map location']];
// Shown/answered only by apps released after 2026-12-21; older apps cannot answer them.
const NEW_FIELD_TYPES = ['notes', 'datetime', 'file', 'location'];
const TEXT_CHECKS = [['none', 'No check'], ['phone', 'Mobile number'], ['email', 'Email address'], ['pincode', '6-digit pincode'], ['alphanumeric', 'Letters and numbers only'], ['vehicle_no', 'Vehicle number (MH12AB1234)']];
const FIELD_LIMIT = 20;
const rupees = p => (p === '' || p == null ? '' : p / 100);
const paise = r => (r === '' || r == null ? '' : Math.round(Number(r) * 100));
const toggle = (list, value, on) => (on ? [...new Set([...(list || []), value])] : (list || []).filter(x => x !== value));

/** Booking questions and the per-vehicle extras, cleaned for the policy (blank values left out). */
export const vehicleExtrasToConfig = v => {
  const n = x => (x === '' || x == null ? undefined : Number(x));
  const out = {
    ...(v.classification ? { classification: v.classification } : {}), ...(v.imageUrl ? { imageUrl: v.imageUrl } : {}), ...(v.intendedUsage ? { intendedUsage: v.intendedUsage } : {}),
    ...(v.allowedCategories?.length ? { allowedCategories: v.allowedCategories } : {}), ...(v.areaNames?.length ? { areaNames: v.areaNames } : {}),
    ...(n(v.maxRouteKm) !== undefined ? { maxRouteKm: n(v.maxRouteKm) } : {}),
    ...(v.requiredDocuments?.length ? { requiredDocuments: v.requiredDocuments } : {}), ...(v.licenceClasses?.length ? { licenceClasses: v.licenceClasses } : {}),
  };
  if (n(v.perKgPaise) !== undefined || n(v.driverPerKgPaise) !== undefined) Object.assign(out, { perKgPaise: n(v.perKgPaise) || 0, driverPerKgPaise: n(v.driverPerKgPaise) || 0, includedKg: n(v.includedKg) || 0 });
  if (v.bookingFields?.length) out.bookingFields = bookingQuestionsToConfig(v.bookingFields);
  return out;
};
/** Booking questions cleaned for saving (blank values left out). */
export const bookingQuestionsToConfig = fields => {
  const n = x => (x === '' || x == null ? undefined : Number(x));
  return (fields || []).map(({ _key, ...f }) => ({
    key: f.key, label: f.label, type: f.type, required: f.enabled !== false && f.required === true, help: f.help || '',
    ...(f.enabled === false ? { enabled: false } : {}),
    ...(['text', 'number', 'notes'].includes(f.type) && f.placeholder ? { placeholder: f.placeholder } : {}),
    ...(['text', 'notes'].includes(f.type) ? { ...(n(f.minLength) !== undefined ? { minLength: n(f.minLength) } : {}), ...(n(f.maxLength) !== undefined ? { maxLength: n(f.maxLength) } : {}) } : {}),
    ...(f.type === 'text' && f.validation && f.validation !== 'none' ? { validation: f.validation } : {}),
    ...(f.type === 'datetime' ? { ...(f.futureOnly ? { futureOnly: true } : {}), ...(n(f.maxDaysAhead) !== undefined ? { maxDaysAhead: n(f.maxDaysAhead) } : {}) } : {}),
    ...(f.type === 'file' ? { accept: ['image', 'pdf'].includes(f.accept) ? f.accept : 'any' } : {}),
    ...(f.type === 'checkbox' ? { feePaise: n(f.feePaise) || 0, driverPaise: n(f.driverPaise) || 0 } : {}),
    ...(f.type === 'select' ? { options: (f.options || []).map(o => ({ value: o.value || o.label, label: o.label, feePaise: n(o.feePaise) || 0, driverPaise: n(o.driverPaise) || 0 })) } : {}),
    ...(f.type === 'number' ? { min: n(f.min) ?? 0, max: n(f.max) ?? 100000 } : {}),
  }));
};

function Chips({ label, options, value, onChange }) {
  return <div className="parcel-rider-chips" role="group" aria-label={label}>{options.map(([key, title]) => { const on = (value || []).includes(key); return <label key={key} className={'parcel-rider-chip' + (on ? ' on' : '')}><input type="checkbox" checked={on} onChange={e => onChange(toggle(value, key, e.target.checked))} />{on ? '✓ ' : ''}{title}</label>; })}</div>;
}

/** Uploads a vehicle picture the admin chose; resolves its URL (shown to customers instead of the standard picture). */
export async function uploadVehiclePicture(file) {
  const form = new FormData(); form.append('image', file);
  const res = await boundedFetch(apiUrl('/api/admin/parcel-vehicle-image'), { method: 'POST', headers: { Authorization: `Bearer ${localStorage.getItem('adminToken') || ''}` }, body: form });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false || !body.data?.url) throw new Error(body.message || 'The picture could not be uploaded');
  return body.data.url;
}

/** Booking questions with optional charges and driver shares (a vehicle's, or a booking type's). */
export function BookingQuestionsEditor({ fields = [], onChange, limit = FIELD_LIMIT, title = 'Booking questions', help = 'Asked when a customer books this vehicle, e.g. "Need loading help?". A tick box or a choice can add a charge; part of it can go to the driver.' }) {
  const setField = (j, k, v) => onChange(fields.map((f, n) => (n === j ? { ...f, [k]: v } : f)));
  const setOption = (j, o, k, v) => setField(j, 'options', (fields[j].options || []).map((x, n) => (n === o ? { ...x, [k]: v } : x)));
  return <>
    <h4>{title}</h4>
    <small>{help || 'A tick box or a choice can add a charge; part of it can go to the driver.'} Up to {limit} questions. Switch a question off to stop asking it without losing it.</small>
    {fields.map((f, j) => <fieldset key={f._key || j} className="parcel-settings-group"><legend>Question {j + 1}</legend>
      <div className="parcel-vehicle-grid">
        <label>Question shown to customers<input required maxLength={80} value={f.label || ''} onChange={e => setField(j, 'label', e.target.value)} /></label>
        <label>Code<input required maxLength={40} pattern="[a-z0-9][a-z0-9_]*" value={f.key || ''} onChange={e => setField(j, 'key', e.target.value.toLowerCase())} placeholder="loading_help" /><small>Lower-case letters, numbers or _.</small></label>
        <label>Type<select value={f.type} onChange={e => setField(j, 'type', e.target.value)}>{FIELD_TYPES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
        <label className="wide">Help text<input maxLength={200} value={f.help || ''} onChange={e => setField(j, 'help', e.target.value)} /></label>
        <label className="parcel-check"><input type="checkbox" checked={f.enabled !== false} onChange={e => setField(j, 'enabled', e.target.checked)} />Ask this question</label>
        <label className="parcel-check"><input type="checkbox" checked={f.enabled !== false && f.required === true} disabled={f.enabled === false} onChange={e => setField(j, 'required', e.target.checked)} />{f.type === 'checkbox' ? 'Must be ticked' : 'Answer required'}</label>
        {['text', 'number', 'notes'].includes(f.type) && <label>Example shown in the box<input maxLength={80} value={f.placeholder || ''} onChange={e => setField(j, 'placeholder', e.target.value)} /></label>}
        {['text', 'notes'].includes(f.type) && <><label>Shortest answer (characters)<input type="number" min="1" max={f.type === 'notes' ? 1000 : 300} step="1" value={f.minLength ?? ''} onChange={e => setField(j, 'minLength', e.target.value)} /></label><label>Longest answer (characters)<input type="number" min="1" max={f.type === 'notes' ? 1000 : 300} step="1" value={f.maxLength ?? ''} placeholder={f.type === 'notes' ? '1000' : '300'} onChange={e => setField(j, 'maxLength', e.target.value)} /></label></>}
        {f.type === 'text' && <label>Check the answer<select value={f.validation || 'none'} onChange={e => setField(j, 'validation', e.target.value)}>{TEXT_CHECKS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>}
        {f.type === 'datetime' && <><label className="parcel-check"><input type="checkbox" checked={f.futureOnly === true} onChange={e => setField(j, 'futureOnly', e.target.checked)} />Only a future date and time</label><label>Latest day allowed (days ahead)<input type="number" min="1" max="365" step="1" value={f.maxDaysAhead ?? ''} onChange={e => setField(j, 'maxDaysAhead', e.target.value)} /><small>Blank = no limit.</small></label></>}
        {f.type === 'file' && <label>Files accepted<select value={f.accept || 'any'} onChange={e => setField(j, 'accept', e.target.value)}><option value="any">Photo or PDF</option><option value="image">Photo only</option><option value="pdf">PDF only</option></select><small>Up to 5 MB. Kept private: only the customer, the rider on the booking and admins can open it.</small></label>}
        {NEW_FIELD_TYPES.includes(f.type) && f.required === true && f.enabled !== false && <small className="parcel-vehicle-warn wide">Customers on older app versions cannot answer this type. While it is required, they must update the app to book this vehicle.</small>}
        {f.type === 'checkbox' && <><label>Charge (₹)<input type="number" min="0" step="0.01" value={rupees(f.feePaise)} onChange={e => setField(j, 'feePaise', paise(e.target.value))} /></label><label>Driver share (₹)<input type="number" min="0" step="0.01" value={rupees(f.driverPaise)} onChange={e => setField(j, 'driverPaise', paise(e.target.value))} /></label></>}
        {f.type === 'number' && <><label>Lowest<input type="number" value={f.min ?? ''} onChange={e => setField(j, 'min', e.target.value)} /></label><label>Highest<input type="number" value={f.max ?? ''} onChange={e => setField(j, 'max', e.target.value)} /></label></>}
      </div>
      {f.type === 'select' && <div className="parcel-rows" role="table" aria-label={`Choices for question ${j + 1}`}>
        <div className="parcel-rows-head" role="row"><span>#</span><span>Choice</span><span>Charge ₹</span><span>Driver ₹</span><span /></div>
        {(f.options || []).map((o, k) => <div className="parcel-rows-row" role="row" key={k}><span className="parcel-rows-num">{k + 1}</span>
          <input aria-label={`Choice ${k + 1}`} required maxLength={60} value={o.label || ''} onChange={e => { setOption(j, k, 'label', e.target.value); setOption(j, k, 'value', e.target.value); }} />
          <input aria-label={`Choice ${k + 1} charge (₹)`} type="number" min="0" step="0.01" value={rupees(o.feePaise)} onChange={e => setOption(j, k, 'feePaise', paise(e.target.value))} />
          <input aria-label={`Choice ${k + 1} driver share (₹)`} type="number" min="0" step="0.01" value={rupees(o.driverPaise)} onChange={e => setOption(j, k, 'driverPaise', paise(e.target.value))} />
          <button type="button" className="parcel-mini danger" aria-label={`Remove choice ${k + 1}`} onClick={() => setField(j, 'options', f.options.filter((_, n) => n !== k))}>✕</button></div>)}
        <button type="button" className="parcel-add-row" disabled={(f.options || []).length >= 10} onClick={() => setField(j, 'options', [...(f.options || []), { label: '', value: '', feePaise: '', driverPaise: '' }])}>+ Add choice</button>
      </div>}
      <button type="button" className="parcel-mini danger" onClick={() => onChange(fields.filter((_, n) => n !== j))}>Remove question</button>
    </fieldset>)}
    <button type="button" className="parcel-add-row" disabled={fields.length >= limit} onClick={() => onChange([...fields, { key: '', label: '', type: 'checkbox', required: false, feePaise: '', driverPaise: '', _key: crypto.randomUUID() }])}>+ Add booking question</button>
  </>;
}

export default function VehicleCategoryExtras({ r, set, categories, areas, compliance, maxRouteKm, hidePicture = false }) {
  const [upload, setUpload] = useState({ busy: false, error: '' });
  const fields = r.bookingFields || [];
  const documentTypes = [...BUILT_IN_DOCUMENTS, ...(compliance.documentTypes || []).map(t => [t.code, t.name])];
  const licenceClasses = (compliance.licenceClasses?.length ? compliance.licenceClasses : DEFAULT_LICENCE_CLASSES.map(([code, name]) => ({ code, name }))).map(c => [c.code, `${c.code} · ${c.name}`]);
  const uploadPicture = async file => {
    if (!file) return;
    setUpload({ busy: true, error: '' });
    try { set('imageUrl', await uploadVehiclePicture(file)); setUpload({ busy: false, error: '' }); }
    catch (e) { setUpload({ busy: false, error: e.message }); }
  };
  return <>
    <h4>Category details (optional)</h4>
    <div className="parcel-vehicle-grid">
      <label>Classification<input maxLength={80} value={r.classification || ''} onChange={e => set('classification', e.target.value)} placeholder="3-wheel goods vehicle" /></label>
      <label className="wide">Intended use<input maxLength={300} value={r.intendedUsage || ''} onChange={e => set('intendedUsage', e.target.value)} placeholder="Shop stock, small furniture, appliances" /></label>
      {!hidePicture && <label>Uploaded picture<input type="file" accept="image/jpeg,image/png,image/webp" disabled={upload.busy} onChange={e => uploadPicture(e.target.files?.[0])} />
        {upload.busy && <small>Uploading…</small>}{upload.error && <small className="parcel-vehicle-warn">{upload.error}</small>}
        {r.imageUrl && <span><img src={r.imageUrl} alt="" width={72} height={72} style={{ objectFit: 'contain', marginTop: 4 }} /><button type="button" className="parcel-mini danger" onClick={() => set('imageUrl', '')}>Remove picture</button></span>}
        <small>Shown to customers instead of the standard picture.</small></label>}
    </div>
    <h4>Goods, areas and distance</h4>
    <small>Leave everything unticked to allow all parcel types and all service areas.</small>
    {categories.length > 0 && <Chips label="Goods this vehicle carries" options={categories.map(c => [c, c])} value={r.allowedCategories} onChange={v => set('allowedCategories', v)} />}
    {areas.length > 0 && <Chips label="Service areas" options={areas.filter(a => a.name).map(a => [a.name, a.name])} value={r.areaNames} onChange={v => set('areaNames', v)} />}
    <div className="parcel-vehicle-grid"><label>Longest route for this vehicle (km)<input type="number" min="0.01" max={maxRouteKm || 500} step="0.01" value={r.maxRouteKm ?? ''} onChange={e => set('maxRouteKm', e.target.value === '' ? '' : Number(e.target.value))} placeholder={maxRouteKm ? String(maxRouteKm) : ''} /><small>Blank = the policy's longest delivery distance.</small></label></div>
    <h4>Charge by weight (optional)</h4>
    <div className="parcel-vehicle-grid">
      <label>Customer charge per kg (₹)<input type="number" min="0" step="0.01" value={rupees(r.perKgPaise)} onChange={e => set('perKgPaise', paise(e.target.value))} /></label>
      <label>Driver earning per kg (₹)<input type="number" min="0" step="0.01" value={rupees(r.driverPerKgPaise)} onChange={e => set('driverPerKgPaise', paise(e.target.value))} /></label>
      <label>Kg included in the fare<input type="number" min="0" step="0.01" value={r.includedKg ?? ''} onChange={e => set('includedKg', e.target.value === '' ? '' : Number(e.target.value))} /></label>
    </div>
    <small>Charged on each kg above the kg included. If the customer leaves the weight blank, the vehicle's full capacity is charged.</small>
    <BookingQuestionsEditor fields={fields} onChange={v => set('bookingFields', v)} />
    <h4>Documents riders need</h4>
    <small>Driving licence, RC and insurance are always required for motor vehicles (legal minimum, cannot be switched off). Tick the others this vehicle needs. Confirm with your compliance adviser which documents apply in each state.</small>
    <Chips label="Documents riders need" options={documentTypes.map(([code, name, floor]) => [code, floor ? `${name} (always)` : name])} value={[...new Set([...(r.requiredDocuments || []), 'rc', 'insurance'])]} onChange={v => set('requiredDocuments', v.filter(c => c !== 'rc' && c !== 'insurance'))} />
    <h4>Licence classes accepted</h4>
    <small>The rider's licence must include at least one ticked class. Leave all unticked to accept any licence.</small>
    <Chips label="Licence classes accepted" options={licenceClasses} value={r.licenceClasses} onChange={v => set('licenceClasses', v)} />
  </>;
}
