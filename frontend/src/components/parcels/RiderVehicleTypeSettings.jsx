import React, { useEffect, useState } from 'react';
import { VEHICLE_PICTURES } from './vehiclePictures';
import { BUILT_IN_DOCUMENTS, DEFAULT_LICENCE_CLASSES, uploadVehiclePicture } from './VehicleCategoryExtras';

// The six built-in rider vehicles. Their legal rules (motor vehicle, licence) are fixed in code (backend
// utils/riderVehicles.js); the admin may change the name, the shop-order switches and registration, and add a picture,
// documents and licence classes.
export const BUILT_IN_RIDER_TYPES = [
  { key: 'bicycle', name: 'Bicycle', rules: ['Not a motor vehicle: no licence, RC or insurance', 'Takes Quick and normal shop orders', 'Always open for registration'] },
  { key: 'bike', name: 'Bike', rules: ['Driving licence: follows "Driving licence required for bikes" (Compliance)', 'Takes Quick and normal shop orders', 'Always open for registration'] },
  { key: 'auto', name: 'Auto', rules: ['Driving licence, RC and insurance required', 'Takes Quick and normal shop orders', 'Always open for registration'] },
  { key: 'car', name: 'Car', rules: ['Driving licence, RC and insurance required', 'Takes Quick and normal shop orders', 'Always open for registration'] },
  { key: 'van', name: 'Van', rules: ['Driving licence, RC and insurance required', 'Parcels only (no shop orders)', 'Open only while an Active customer vehicle uses it'] },
  { key: 'truck', name: 'Mini truck', rules: ['Driving licence, RC and insurance required', 'Parcels only (no shop orders)', 'Open only while an Active customer vehicle uses it'] },
];
const BUILT_IN_KEYS = BUILT_IN_RIDER_TYPES.map(t => t.key);
const PARCEL_ONLY = ['van', 'truck'];
/** A built-in type's settings with no admin changes (same as backend builtInRiderVehicleDefaults). */
export const builtInDefaults = key => ({ name: BUILT_IN_RIDER_TYPES.find(t => t.key === key)?.name || key, quickOrders: !PARCEL_ONLY.includes(key), normalOrders: !PARCEL_ONLY.includes(key), registration: PARCEL_ONLY.includes(key) ? 'parcel_vehicle' : 'open' });
const REGISTRATIONS = [['open', 'Open: riders can always choose it'], ['parcel_vehicle', 'Open only while an Active customer vehicle uses it'], ['closed', 'Closed: riders already on it keep it']];
const builtInRules = t => {
  const licence = t.key === 'bicycle' ? 'Not a motor vehicle: no licence, RC or insurance' : t.key === 'bike' ? 'Driving licence: follows "Driving licence required for bikes" (Compliance)' : 'Driving licence, RC and insurance required';
  const shop = t.quickOrders && t.normalOrders ? 'Takes Quick and normal shop orders' : t.quickOrders ? 'Takes Quick shop orders only' : t.normalOrders ? 'Takes normal shop orders only' : 'Parcels only (no shop orders)';
  const reg = t.registration === 'closed' ? 'Closed for new registrations' : t.registration === 'parcel_vehicle' ? 'Open only while an Active customer vehicle uses it' : 'Always open for registration';
  return [licence, shop, reg];
};
const STANDARD_PICTURES = [['bike', 'Motorbike'], ['scooter', 'Scooter'], ['auto', 'Auto rickshaw'], ['car', 'Car'], ['van', 'Van'], ['truck', 'Truck']];
const BUILT_IN_PICTURE = { bicycle: 'bike', bike: 'bike', auto: 'auto', car: 'car', van: 'van', truck: 'truck' };

const pick = (o, keys) => Object.fromEntries(keys.filter(k => o && o[k] !== undefined && o[k] !== null && o[k] !== '').map(k => [k, o[k]]));
/** Rows for the editor: every built-in type (with any saved picture, documents, classes) then the added ones. */
export const riderTypesFromConfig = config => {
  const saved = new Map((config?.riderVehicleTypes || []).map(t => [t.key, t]));
  const builtIns = BUILT_IN_RIDER_TYPES.map(b => ({ ...b, ...builtInDefaults(b.key), ...pick(saved.get(b.key), ['name', 'quickOrders', 'normalOrders', 'registration']), builtIn: true, imageUrl: saved.get(b.key)?.imageUrl || '', licenceClasses: saved.get(b.key)?.licenceClasses || [], requiredDocuments: saved.get(b.key)?.requiredDocuments || [], _key: b.key }));
  const added = (config?.riderVehicleTypes || []).filter(t => !BUILT_IN_KEYS.includes(t.key)).map(t => ({ ...t, builtIn: false, _key: crypto.randomUUID() }));
  return [...builtIns, ...added];
};
/** The policy's riderVehicleTypes: built-ins only when they carry something, added types in full. */
export const riderTypesToConfig = rows => rows.flatMap(({ _key, rules, ...t }) => {
  const docs = { licenceClasses: t.licenceClasses || [], requiredDocuments: (t.requiredDocuments || []).filter(c => c !== 'rc' && c !== 'insurance') };
  if (t.builtIn && t.key === 'bicycle') docs.licenceClasses = [];
  if (t.builtIn) {
    // Only what differs from the built-in defaults is stored; an untouched type is left out.
    const d = builtInDefaults(t.key), name = String(t.name || '').trim();
    const changes = { ...(name && name !== d.name ? { name } : {}), ...(t.quickOrders !== undefined && t.quickOrders !== d.quickOrders ? { quickOrders: t.quickOrders } : {}),
      ...(t.normalOrders !== undefined && t.normalOrders !== d.normalOrders ? { normalOrders: t.normalOrders } : {}), ...(t.registration && t.registration !== d.registration ? { registration: t.registration } : {}) };
    return t.imageUrl || docs.licenceClasses.length || docs.requiredDocuments.length || Object.keys(changes).length ? [{ key: t.key, ...changes, ...(t.imageUrl ? { imageUrl: t.imageUrl } : {}), ...docs }] : [];
  }
  const motor = t.motor !== false;
  if (!motor || t.licenceRequired === false) docs.licenceClasses = [];
  return [{ key: String(t.key || '').trim().toLowerCase(), name: t.name, motor, licenceRequired: motor && t.licenceRequired !== false, quickOrders: t.quickOrders === true, normalOrders: t.normalOrders === true,
    status: t.status === 'closed' ? 'closed' : 'open', ...(t.imageUrl ? { imageUrl: t.imageUrl } : {}), ...(t.icon ? { icon: t.icon } : {}), ...docs }];
});
/** [key, name] for every rider type, for the customer vehicles' "Riders who can carry it". */
export const riderTypeOptions = rows => rows.filter(t => t.builtIn || (t.key && t.name)).map(t => [t.builtIn ? t.key : String(t.key).trim().toLowerCase(), t.name]);

const newRiderType = () => ({ key: '', name: '', builtIn: false, motor: true, licenceRequired: true, quickOrders: false, normalOrders: false, status: 'open', imageUrl: '', icon: '', licenceClasses: [], requiredDocuments: [], _key: crypto.randomUUID() });
const toggle = (list, value, on) => (on ? [...new Set([...(list || []), value])] : (list || []).filter(x => x !== value));

function TypePicture({ t, size = 56 }) {
  const src = t.imageUrl || VEHICLE_PICTURES[t.builtIn ? BUILT_IN_PICTURE[t.key] : t.icon];
  return <span className="parcel-vehicle-pic" style={{ width: size, height: size }} aria-hidden="true">{src ? <img src={src} alt="" width={size} height={size} /> : <span className="parcel-vehicle-pic-empty">🛵</span>}</span>;
}
function Chips({ label, options, value, onChange, fixed = [] }) {
  return <div className="parcel-rider-chips" role="group" aria-label={label}>{options.map(([key, title]) => { const on = fixed.includes(key) || (value || []).includes(key); return <label key={key} className={'parcel-rider-chip' + (on ? ' on' : '')}><input type="checkbox" checked={on} disabled={fixed.includes(key)} onChange={e => onChange(toggle(value, key, e.target.checked))} />{on ? '✓ ' : ''}{title}</label>; })}</div>;
}
const summary = t => t.builtIn ? builtInRules(t) : [
  t.motor === false ? 'Not a motor vehicle: no licence, RC or insurance' : t.licenceRequired === false ? 'No driving licence needed (RC and insurance required)' : 'Driving licence, RC and insurance required',
  t.quickOrders && t.normalOrders ? 'Takes Quick and normal shop orders' : t.quickOrders ? 'Takes Quick shop orders only' : t.normalOrders ? 'Takes normal shop orders only' : 'Parcels only (no shop orders)',
  t.status === 'closed' ? 'Closed for new registrations' : 'Open for new registrations',
];

/**
 * Parcel settings → Rider vehicle types: the vehicles riders can register with. Built-in types keep their rules;
 * the admin adds others (e.g. Tempo, E-rickshaw) with their own licence, document and shop-order rules. Like the
 * Vehicles tab: a list, "View details" in a pop-up, and a separate page to add or edit a type. "Save type" saves
 * the whole parcel settings (one new version).
 */
export default function RiderVehicleTypeSettings({ rows, setRows, compliance, usedBy, busy }) {
  const [editing, setEditing] = useState(null), [viewing, setViewing] = useState(null);
  const at = key => rows.findIndex(r => r._key === key);
  const update = (key, k, v) => setRows(list => list.map(r => (r._key === key ? { ...r, [k]: v } : r)));
  const startAdd = () => { const row = newRiderType(); setRows(list => [...list, row]); setEditing({ key: row._key, isNew: true }); setViewing(null); };
  const startEdit = key => { setEditing({ key, isNew: false, snapshot: rows[at(key)] }); setViewing(null); };
  const cancel = () => { if (!editing) return; setRows(list => (editing.isNew ? list.filter(r => r._key !== editing.key) : list.map(r => (r._key === editing.key ? editing.snapshot : r)))); setEditing(null); };
  const remove = key => { setRows(list => list.filter(r => r._key !== key)); setViewing(null); };
  useEffect(() => { if (editing && at(editing.key) < 0) setEditing(null); if (viewing && at(viewing) < 0) setViewing(null); });
  const documentTypes = [...BUILT_IN_DOCUMENTS, ...(compliance.documentTypes || []).map(t => [t.code, t.name])];
  const licenceClasses = (compliance.licenceClasses?.length ? compliance.licenceClasses : DEFAULT_LICENCE_CLASSES.map(([code, name]) => ({ code, name }))).map(c => [c.code, `${c.code} · ${c.name}`]);

  if (editing && at(editing.key) >= 0) {
    const t = rows[at(editing.key)];
    return <TypeEditPage t={t} isNew={editing.isNew} set={(k, v) => update(t._key, k, v)} onCancel={cancel} busy={busy} documentTypes={documentTypes} licenceClasses={licenceClasses}
      codeTaken={code => rows.some(r => r._key !== t._key && (r.builtIn ? r.key : String(r.key).trim().toLowerCase()) === code)} />;
  }
  const shown = viewing && rows[at(viewing)];
  return <fieldset className="parcel-settings-group parcel-vehicle-settings"><legend>Rider vehicle types</legend>
    <div className="parcel-vehicle-listhead">
      <p className="parcel-vehicle-help">The vehicles riders can register with. The six built-in types keep their rules. Add any other vehicle (for example Tempo or E-rickshaw) with its own licence, document and shop-order rules; it appears in the rider app and the rider website straight after you save. Then tick it under a customer vehicle's "Riders who can carry it" so its riders get those parcels.</p>
      <button type="button" className="parcel-add-vehicle" disabled={rows.filter(r => !r.builtIn).length >= 30} onClick={startAdd}>+ Add rider vehicle type</button>
    </div>
    <div className="parcel-admin-vehicle-list">{rows.map(t => {
      const closed = t.builtIn ? t.registration === 'closed' : t.status === 'closed';
      return <article key={t._key} className={'parcel-admin-vehicle-tile' + (closed ? ' is-hidden' : '')} aria-label={t.name || 'New rider vehicle type'}>
        <TypePicture t={t} />
        <div className="parcel-vehicle-tile-body">
          <div className="parcel-vehicle-tile-title"><strong>{t.name || 'New type'}</strong><span className={'parcel-status-pill is-' + (closed ? 'hidden' : 'active')}>{t.builtIn ? (closed ? 'Built-in · closed' : 'Built-in') : closed ? 'Closed' : 'Open'}</span></div>
          {summary(t).slice(0, 2).map(line => <small key={line}>{line}</small>)}
        </div>
        <div className="parcel-vehicle-tile-actions"><button type="button" className="parcel-mini" onClick={() => setViewing(t._key)}>View details</button></div>
      </article>;
    })}</div>
    {shown && <TypeDetails t={shown} used={usedBy(shown)} documentTypes={documentTypes} onClose={() => setViewing(null)} onEdit={() => startEdit(shown._key)} onRemove={() => remove(shown._key)} />}
  </fieldset>;
}

/** One rider vehicle type's form on its own (Vehicles screen with vehicle records). The caller wraps it in a <form>. */
export function RiderTypeEditor({ t, isNew, set, onCancel, busy, compliance, codeTaken = () => false, saveNote }) {
  const documentTypes = [...BUILT_IN_DOCUMENTS, ...(compliance?.documentTypes || []).map(x => [x.code, x.name])];
  const licenceClasses = (compliance?.licenceClasses?.length ? compliance.licenceClasses : DEFAULT_LICENCE_CLASSES.map(([code, name]) => ({ code, name }))).map(c => [c.code, `${c.code} · ${c.name}`]);
  return <TypeEditPage t={t} isNew={isNew} set={set} onCancel={onCancel} busy={busy} documentTypes={documentTypes} licenceClasses={licenceClasses} codeTaken={codeTaken} saveNote={saveNote} />;
}

function TypeDetails({ t, used, documentTypes, onClose, onEdit, onRemove }) {
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { const key = e => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, [onClose]);
  const docName = c => documentTypes.find(([k]) => k === c)?.[1] || c;
  const motor = t.builtIn ? t.key !== 'bicycle' : t.motor !== false;
  const docs = [...(motor ? ['rc', 'insurance'] : []), ...(t.requiredDocuments || [])].map(docName);
  return <div className="parcel-terms-overlay" onClick={onClose}>
    <section className="parcel-terms-dialog parcel-vehicle-detail" role="dialog" aria-modal="true" aria-labelledby="rider-type-detail-title" onClick={e => e.stopPropagation()}>
      <header className="parcel-vehicle-detail-head"><TypePicture t={t} size={72} /><div><h3 id="rider-type-detail-title">{t.name || 'New type'}</h3><span className="parcel-status-pill">{t.builtIn ? 'Built-in' : t.status === 'closed' ? 'Closed' : 'Open'}</span></div>
        <button type="button" className="parcel-mini" aria-label="Close" onClick={onClose}>✕</button></header>
      <div className="parcel-vehicle-detail-body">
        <section className="parcel-vehicle-detail-section"><h4>Rules</h4><ul>{summary(t).map(line => <li key={line}>{line}</li>)}</ul></section>
        <section className="parcel-vehicle-detail-section"><h4>Details</h4><dl>
          <dt>Code</dt><dd>{t.key || '—'}</dd>
          <dt>Documents riders need</dt><dd>{docs.join(', ') || 'None'}</dd>
          <dt>Licence classes</dt><dd>{(t.licenceClasses || []).join(', ') || 'Any licence'}</dd>
          <dt>Customer vehicles it carries</dt><dd>{used.length ? used.join(', ') : 'None yet: tick it under a customer vehicle'}</dd>
        </dl></section>
      </div>
      <footer className="parcel-vehicle-detail-foot">
        {!t.builtIn && (confirm ? <><span>Delete {t.name}? If riders are registered with it, saving is refused: close it instead.</span><button type="button" className="parcel-mini danger" onClick={onRemove}>Yes, delete</button><button type="button" className="parcel-mini" onClick={() => setConfirm(false)}>Keep it</button></>
          : <button type="button" className="parcel-mini danger" disabled={used.length > 0} title={used.length ? 'Untick it from the customer vehicles first' : undefined} onClick={() => setConfirm(true)}>Delete</button>)}
        {!confirm && <button type="button" className="parcel-add-vehicle" onClick={onEdit}>Edit type</button>}
      </footer>
    </section>
  </div>;
}

function PicturePicker({ t, set }) {
  const [upload, setUpload] = useState({ busy: false, error: '' });
  const onFile = async file => {
    if (!file) return;
    setUpload({ busy: true, error: '' });
    try { set('imageUrl', await uploadVehiclePicture(file)); setUpload({ busy: false, error: '' }); }
    catch (e) { setUpload({ busy: false, error: e.message }); }
  };
  return <div className="parcel-picture-picker" role="group" aria-label="Rider vehicle picture">
    {!t.builtIn && STANDARD_PICTURES.map(([k, title]) => <button type="button" key={k} className={'parcel-picture-tile' + (!t.imageUrl && t.icon === k ? ' on' : '')} aria-pressed={!t.imageUrl && t.icon === k} onClick={() => { set('icon', k); set('imageUrl', ''); }}><img src={VEHICLE_PICTURES[k]} alt="" width={56} height={56} /><span>{title}</span></button>)}
    <label className={'parcel-picture-tile is-upload' + (t.imageUrl ? ' on' : '')}>
      {t.imageUrl ? <img src={t.imageUrl} alt="" width={56} height={56} /> : <span className="parcel-vehicle-pic-empty">＋</span>}
      <span>{upload.busy ? 'Uploading…' : t.imageUrl ? 'Your picture (change)' : 'Upload your own'}</span>
      <input type="file" accept="image/jpeg,image/png,image/webp" disabled={upload.busy} onChange={e => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
    </label>
    {t.imageUrl && <button type="button" className="parcel-mini danger" onClick={() => set('imageUrl', '')}>Remove uploaded picture</button>}
    {upload.error && <small className="parcel-vehicle-warn">{upload.error}</small>}
    <small>Shown in the rider app and on customers' tracking maps. {t.builtIn ? 'Without an upload the standard picture is used.' : 'Pick a standard picture or upload your own (a square picture on a plain background looks best).'}</small>
  </div>;
}

function TypeEditPage({ t, isNew, set, onCancel, busy, documentTypes, licenceClasses, codeTaken, saveNote = 'Saving publishes the parcel settings as a new version. Riders see the change at once.' }) {
  useEffect(() => { window.scrollTo?.({ top: 0, behavior: 'smooth' }); }, []);
  const code = String(t.key || '').trim().toLowerCase();
  const codeProblem = !t.builtIn && code && (BUILT_IN_KEYS.includes(code) || codeTaken(code)) ? 'This code is already used by another type.' : '';
  const motor = t.builtIn ? t.key !== 'bicycle' : t.motor !== false;
  return <section className="parcel-settings-group parcel-vehicle-page" aria-label={isNew ? 'Add rider vehicle type' : `Edit ${t.name || 'rider vehicle type'}`}>
    <button type="button" className="parcel-back-link" onClick={onCancel}>← All rider vehicle types</button>
    <header className="parcel-vehicle-page-head"><TypePicture t={t} /><div><h3>{isNew ? 'Add rider vehicle type' : `Edit ${t.name || 'rider vehicle type'}`}</h3><small>{saveNote}</small></div></header>
    {t.builtIn ? <>
      <h4>Details</h4>
      <div className="parcel-vehicle-grid">
        <label>Name riders see<input maxLength={40} value={t.name || ''} placeholder={builtInDefaults(t.key).name} onChange={e => set('name', e.target.value)} /><small>Blank = {builtInDefaults(t.key).name}. Code: {t.key} (fixed).</small></label>
        <label>New registrations<select value={t.registration || builtInDefaults(t.key).registration} onChange={e => set('registration', e.target.value)}>{REGISTRATIONS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
      </div>
      <h4>Licence and vehicle papers (fixed by law)</h4><ul className="parcel-vehicle-rules"><li>{builtInRules(t)[0]}</li></ul>
      <h4>Shop orders</h4>
      <label className="parcel-check"><input type="checkbox" checked={t.quickOrders === true} onChange={e => set('quickOrders', e.target.checked)} />Riders with this vehicle take Quick orders</label>
      <label className="parcel-check"><input type="checkbox" checked={t.normalOrders === true} onChange={e => set('normalOrders', e.target.checked)} />Riders with this vehicle take normal shop orders</label>
      <small>Both off = parcels only.</small>
    </> : <>
      <h4>Details</h4>
      <div className="parcel-vehicle-grid">
        <label>Name riders see<input required maxLength={40} value={t.name || ''} onChange={e => set('name', e.target.value)} placeholder="Tempo" /></label>
        <label>Code<input required maxLength={40} pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]*" disabled={!isNew} value={t.key || ''} onChange={e => set('key', e.target.value)} placeholder="tempo" />
          <small>{isNew ? 'Letters, numbers, - or _. Cannot be changed later.' : 'Cannot be changed: riders are registered with it.'}</small>{codeProblem && <small className="parcel-vehicle-warn">{codeProblem}</small>}</label>
        <label>New registrations<select value={t.status === 'closed' ? 'closed' : 'open'} onChange={e => set('status', e.target.value)}><option value="open">Open: riders can choose it</option><option value="closed">Closed: riders already on it keep it</option></select></label>
      </div>
      <h4>Licence and vehicle papers</h4>
      <label className="parcel-check"><input type="checkbox" checked={t.motor !== false} onChange={e => { set('motor', e.target.checked); if (!e.target.checked) set('licenceRequired', false); else set('licenceRequired', true); }} />Motor vehicle (needs a registration number, RC and insurance)</label>
      <label className="parcel-check"><input type="checkbox" checked={t.motor !== false && t.licenceRequired !== false} disabled={t.motor === false} onChange={e => set('licenceRequired', e.target.checked)} />Driving licence required</label>
      <small>Turn the licence off only where the law allows it (for example some e-rickshaws or low-speed e-vehicles). A non-motor vehicle never needs a licence.</small>
      <h4>Shop orders</h4>
      <label className="parcel-check"><input type="checkbox" checked={t.quickOrders === true} onChange={e => set('quickOrders', e.target.checked)} />Riders with this vehicle take Quick orders</label>
      <label className="parcel-check"><input type="checkbox" checked={t.normalOrders === true} onChange={e => set('normalOrders', e.target.checked)} />Riders with this vehicle take normal shop orders</label>
      <small>Both off = parcels only. Parcels always go by the customer vehicles' "Riders who can carry it".</small>
    </>}
    <h4>Picture</h4>
    <PicturePicker t={t} set={set} />
    <h4>Documents riders need</h4>
    <small>{motor ? 'RC and insurance are always required for motor vehicles. Tick any others.' : 'Tick any documents these riders must upload.'}</small>
    <Chips label="Documents riders need" options={documentTypes.filter(([k]) => k !== 'licence').map(([k, n]) => [k, motor && (k === 'rc' || k === 'insurance') ? `${n} (always)` : n])} fixed={motor ? ['rc', 'insurance'] : []} value={t.requiredDocuments} onChange={v => set('requiredDocuments', v)} />
    {(t.builtIn ? t.key !== 'bicycle' : t.motor !== false && t.licenceRequired !== false) && <>
      <h4>Licence classes accepted</h4>
      <small>The rider's licence must include at least one ticked class. Leave all unticked to accept any licence.</small>
      <Chips label="Licence classes accepted" options={licenceClasses} value={t.licenceClasses} onChange={v => set('licenceClasses', v)} />
    </>}
    <footer className="parcel-vehicle-page-foot">
      <button type="button" className="parcel-mini" onClick={onCancel} disabled={busy}>Cancel</button>
      <button type="submit" className="parcel-add-vehicle" disabled={busy || Boolean(codeProblem)}>{busy ? 'Saving…' : isNew ? 'Save type' : 'Save changes'}</button>
    </footer>
  </section>;
}
