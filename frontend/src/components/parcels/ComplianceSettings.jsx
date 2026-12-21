import React from 'react';
import { BUILT_IN_DOCUMENTS, DEFAULT_LICENCE_CLASSES } from './VehicleCategoryExtras';

export const complianceFromConfig = config => ({
  documentTypes: (config?.compliance?.documentTypes || []).map(t => ({ ...t, _key: crypto.randomUUID() })),
  licenceClasses: (config?.compliance?.licenceClasses?.length ? config.compliance.licenceClasses : DEFAULT_LICENCE_CLASSES.map(([code, name]) => ({ code, name }))).map(c => ({ ...c, _key: crypto.randomUUID() })),
  expiryAlertDays: config?.compliance?.expiryAlertDays ?? 15,
  bikeLicenceRequired: config?.compliance?.bikeLicenceRequired !== false,
});
export const complianceToConfig = c => ({
  documentTypes: c.documentTypes.map(({ _key, ...t }) => ({ ...t, code: String(t.code || '').trim().toLowerCase() })),
  licenceClasses: c.licenceClasses.map(({ _key, ...x }) => ({ ...x, code: String(x.code || '').trim().toUpperCase() })),
  expiryAlertDays: c.expiryAlertDays === '' ? undefined : Number(c.expiryAlertDays),
  bikeLicenceRequired: c.bikeLicenceRequired !== false,
});

// Admin → Parcel delivery → Settings → Compliance: document types riders upload, licence classes and reminders.
// Which documents each vehicle needs is set on the vehicle itself (Vehicles tab).
export default function ComplianceSettings({ value, onChange }) {
  const set = (k, v) => onChange({ ...value, [k]: v });
  const setType = (i, k, v) => set('documentTypes', value.documentTypes.map((t, n) => (n === i ? { ...t, [k]: v } : t)));
  const setClass = (i, k, v) => set('licenceClasses', value.licenceClasses.map((t, n) => (n === i ? { ...t, [k]: v } : t)));
  return <>
    <fieldset className="parcel-settings-group"><legend>Vehicle and driver documents</legend>
      <p>Riders upload these in the delivery app (Vehicle documents) and you approve them under Delivery → Vehicle documents. A motor-vehicle rider always needs an approved RC with registration status "valid" and unexpired insurance, and a driving licence (bikes: see the switch below). Bicycles need none of these. Tick the other documents on each vehicle.</p>
      <label className="parcel-check"><input type="checkbox" checked={value.bikeLicenceRequired !== false} onChange={e => set('bikeLicenceRequired', e.target.checked)} />Driving licence required for bikes</label>
      <p className="parcel-vehicle-help" role="note">{value.bikeLicenceRequired !== false
        ? 'Bike riders must give a driving licence when they register. Autos, cars, vans and mini trucks always need one.'
        : 'Bike riders can register and take orders and parcels without a driving licence (the RC is still needed; the bike may be in someone else\'s name). Riding a motor vehicle without a licence is against the Motor Vehicles Act, so the company may be liable after an accident. Autos, cars, vans and mini trucks still need one.'}</p>
      <p className="parcel-vehicle-help" role="note">Document checks are in <strong>warning mode</strong>: problems are shown to riders and admins, but no orders are held back yet.</p>
      <ul>{BUILT_IN_DOCUMENTS.map(([code, name, floor]) => <li key={code}>{name}{floor ? ' · always required' : ''}</li>)}<li>Driving licence classes · checked when a vehicle accepts only some classes</li></ul>
      <h4>Extra document types</h4>
      {value.documentTypes.length === 0 && <p className="parcel-rows-empty">None. Add one if a vehicle needs a document not listed above (e.g. a goods carriage badge).</p>}
      {value.documentTypes.map((t, i) => <div key={t._key} className="parcel-vehicle-grid">
        <label>Name<input required maxLength={80} value={t.name || ''} onChange={e => setType(i, 'name', e.target.value)} /></label>
        <label>Code<input required maxLength={40} pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]*" value={t.code || ''} onChange={e => setType(i, 'code', e.target.value)} placeholder="goods_badge" /><small>Don't change once riders have uploaded it.</small></label>
        <label className="wide">Description<input maxLength={300} value={t.description || ''} onChange={e => setType(i, 'description', e.target.value)} /></label>
        <label className="parcel-check"><input type="checkbox" checked={t.requiresNumber !== false} onChange={e => setType(i, 'requiresNumber', e.target.checked)} />Needs a document number</label>
        <label className="parcel-check"><input type="checkbox" checked={t.requiresExpiry === true} onChange={e => setType(i, 'requiresExpiry', e.target.checked)} />Has an expiry date</label>
        <label className="parcel-check"><input type="checkbox" checked={t.vehicleBound !== false} onChange={e => setType(i, 'vehicleBound', e.target.checked)} />Belongs to the vehicle (stops counting if the rider changes vehicle)</label>
        <button type="button" className="parcel-mini danger" onClick={() => set('documentTypes', value.documentTypes.filter((_, n) => n !== i))}>Remove</button>
      </div>)}
      <button type="button" className="parcel-add-row" disabled={value.documentTypes.length >= 20} onClick={() => set('documentTypes', [...value.documentTypes, { code: '', name: '', description: '', requiresNumber: true, requiresExpiry: true, vehicleBound: true, _key: crypto.randomUUID() }])}>+ Add document type</button>
      <div className="parcel-grid"><label>Remind riders before expiry (days)<input type="number" min="1" max="90" step="1" required value={value.expiryAlertDays} onChange={e => set('expiryAlertDays', e.target.value === '' ? '' : Number(e.target.value))} /><small>Riders get a reminder this many days before a document expires. Riders and admins are told when it has expired.</small></label></div>
    </fieldset>
    <fieldset className="parcel-settings-group"><legend>Driving licence classes</legend>
      <p>The classes riders can choose when they upload their licence classes, and that a vehicle can require.</p>
      <div className="parcel-rows is-classes" role="table" aria-label="Licence classes">
        <div className="parcel-rows-head" role="row"><span>#</span><span>Code</span><span>Name</span><span /></div>
        {value.licenceClasses.map((x, i) => <div className="parcel-rows-row" role="row" key={x._key}><span className="parcel-rows-num">{i + 1}</span>
          <input aria-label={`Class ${i + 1} code`} required maxLength={20} pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]*" value={x.code || ''} onChange={e => setClass(i, 'code', e.target.value)} />
          <input aria-label={`Class ${i + 1} name`} required maxLength={80} value={x.name || ''} onChange={e => setClass(i, 'name', e.target.value)} />
          <button type="button" className="parcel-mini danger" aria-label={`Remove class ${i + 1}`} onClick={() => set('licenceClasses', value.licenceClasses.filter((_, n) => n !== i))}>✕</button></div>)}
      </div>
      <button type="button" className="parcel-add-row" disabled={value.licenceClasses.length >= 30} onClick={() => set('licenceClasses', [...value.licenceClasses, { code: '', name: '', _key: crypto.randomUUID() }])}>+ Add licence class</button>
    </fieldset>
  </>;
}
