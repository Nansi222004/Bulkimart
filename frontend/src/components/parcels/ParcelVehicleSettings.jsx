import React, { createContext, useContext, useEffect, useState } from 'react';
import { VEHICLE_PICTURES } from './vehiclePictures';
import VehicleCategoryExtras, { BUILT_IN_DOCUMENTS, uploadVehiclePicture } from './VehicleCategoryExtras';

// Vehicles customers choose on the Select vehicle screen. Each one is matched to rider vehicle types.
export const RIDER_VEHICLE_TYPES = [['bicycle', 'Bicycle'], ['bike', 'Bike'], ['auto', 'Auto'], ['car', 'Car'], ['van', 'Van'], ['truck', 'Mini truck']];
// Active: bookable. Inactive: customers see it greyed out as "Not available". Hidden: not shown at all.
export const VEHICLE_STATUSES = [['active', 'Active'], ['inactive', 'Inactive (shown as not available)'], ['hidden', 'Hidden from customers']];
const STATUS_SHORT = { active: 'Active', inactive: 'Inactive', hidden: 'Hidden' };
export const vehicleStatus = v => (['active', 'inactive', 'hidden'].includes(v?.status) ? v.status : v?.enabled === false ? 'hidden' : 'active');
export const vehicleMoney = [['basePaise', 'Starting fare (₹)'], ['includedKm', 'Km included in starting fare', false], ['perKmPaise', 'Charge per km (₹)'], ['minimumPaise', 'Lowest fare (₹)'], ['driverBasePaise', 'Driver starting earning (₹)'], ['driverPerKmPaise', 'Driver earning per km (₹)']];
// Optional per-vehicle waiting and cancellation charges (blank = the values under Waiting & cancellations).
export const vehicleWaitFields = [['freeWaitMinutes', 'Free waiting (minutes)', false], ['waitPerMinutePaise', 'Waiting charge per minute (₹)'], ['waitCapPaise', 'Highest waiting charge (₹)'], ['dryRunFeePaise', 'Cancellation (dry run) fee (₹)']];
// Choosing a standard picture ticks the rider vehicle that matches it (still editable).
export const PICTURE_RIDER_TYPES = { bike: ['bike'], scooter: ['bike'], auto: ['auto'], car: ['car'], van: ['van'], truck: ['truck'] };
const STANDARD_PICTURES = [['bike', 'Motorbike'], ['scooter', 'Scooter'], ['auto', 'Auto rickshaw'], ['car', 'Car'], ['van', 'Van'], ['truck', 'Truck']];
// A new vehicle starts with nothing ticked: the admin picks a picture (which ticks its riders) or ticks them.
export const newVehicle = () => ({ id: '', name: '', description: '', status: 'active', enabled: true, riderVehicleTypes: [], maxWeightKg: 20, length: 40, width: 40, height: 40, basePaise: '', includedKm: 0, perKmPaise: '', minimumPaise: '', driverBasePaise: '', driverPerKmPaise: '', _key: crypto.randomUUID() });

// Every rider vehicle type (built-in + added on the Rider vehicle types tab, unsaved ones included) as [key, name].
const RiderTypes = createContext(RIDER_VEHICLE_TYPES);
const useRiderName = () => { const types = useContext(RiderTypes); return type => types.find(([k]) => k === type)?.[1] || type; };
const rupees = v => (v === '' || v == null ? '—' : `₹${v}`);
const num = v => (v === '' ? '' : Number(v));

/** The picture customers see: the uploaded one, else the standard picture, else a plain box. */
export function VehiclePicture({ r, size = 64 }) {
  const src = r.imageUrl || VEHICLE_PICTURES[r.icon] || VEHICLE_PICTURES[r.riderVehicleTypes?.[0]];
  return <span className="parcel-vehicle-pic" style={{ width: size, height: size }} aria-hidden="true">
    {src ? <img src={src} alt="" width={size} height={size} /> : <span className="parcel-vehicle-pic-empty">📦</span>}
  </span>;
}

/**
 * The Vehicles settings tab: a list of vehicle cards; "View details" opens a pop-up with everything about one
 * vehicle; "+ Add vehicle" and "Edit" open a separate page with the vehicle's form. The rows live in the parcel
 * settings form, so "Save vehicle" saves the whole settings (one new version) and Cancel puts the row back.
 */
/** One vehicle's form on its own (Vehicles screen with vehicle records). The caller wraps it in a <form>. */
export function VehicleEditor({ riderTypes = RIDER_VEHICLE_TYPES, ...props }) {
  return <RiderTypes.Provider value={riderTypes}><VehicleEditPage {...props} /></RiderTypes.Provider>;
}
export default function ParcelVehicleSettings({ riderTypes = RIDER_VEHICLE_TYPES, ...props }) {
  return <RiderTypes.Provider value={riderTypes}><VehicleSettings {...props} /></RiderTypes.Provider>;
}
function VehicleSettings({ vehicles, setVehicles, charges, categories, areas, compliance, maxRouteKm, busy }) {
  const riderName = useRiderName();
  const [editing, setEditing] = useState(null); // { key, isNew, snapshot }
  const [viewing, setViewing] = useState(null); // vehicle _key shown in the pop-up
  const index = key => vehicles.findIndex(v => v._key === key);
  const move = (i, to) => setVehicles(rows => { const next = [...rows];[next[i], next[to]] = [next[to], next[i]]; return next; });
  const update = (key, k, v) => setVehicles(rows => rows.map(r => (r._key === key ? { ...r, [k]: v } : r)));
  const startAdd = () => { const row = newVehicle(); setVehicles(rows => [...rows, row]); setEditing({ key: row._key, isNew: true }); setViewing(null); };
  const startEdit = key => { setEditing({ key, isNew: false, snapshot: vehicles[index(key)] }); setViewing(null); };
  const cancelEdit = () => {
    if (!editing) return;
    setVehicles(rows => (editing.isNew ? rows.filter(r => r._key !== editing.key) : rows.map(r => (r._key === editing.key ? editing.snapshot : r))));
    setEditing(null);
  };
  const remove = key => { setVehicles(rows => rows.filter(r => r._key !== key)); setViewing(null); };
  // A row that disappeared (removed elsewhere) closes its page or pop-up.
  useEffect(() => { if (editing && index(editing.key) < 0) setEditing(null); if (viewing && index(viewing) < 0) setViewing(null); });

  if (editing && index(editing.key) >= 0) {
    const r = vehicles[index(editing.key)];
    return <VehicleEditPage r={r} isNew={editing.isNew} set={(k, v) => update(r._key, k, v)} onCancel={cancelEdit} busy={busy}
      charges={charges} categories={categories} areas={areas} compliance={compliance} maxRouteKm={maxRouteKm} />;
  }
  const shown = viewing && vehicles[index(viewing)];
  return <fieldset className="parcel-settings-group parcel-vehicle-settings"><legend>Vehicles customers can choose</legend>
    <div className="parcel-vehicle-listhead">
      <p className="parcel-vehicle-help">Each vehicle appears on the customer's Select vehicle screen with its own price. A booking goes only to riders whose registered vehicle can carry it. With no vehicles, customers book the single "Doorstep delivery" service priced in Charges.</p>
      <button type="button" className="parcel-add-vehicle" disabled={vehicles.length >= 20} onClick={startAdd}>+ Add vehicle</button>
    </div>
    {vehicles.length === 0 ? <p className="parcel-vehicle-empty">No vehicles yet. Add one to show the Select vehicle screen to customers.</p>
      : <div className="parcel-admin-vehicle-list">{vehicles.map((r, i) => {
        const status = vehicleStatus(r);
        return <article key={r._key} className={'parcel-admin-vehicle-tile' + (status !== 'active' ? ' is-hidden' : '')} aria-label={r.name || `Vehicle ${i + 1}`}>
          <VehiclePicture r={r} />
          <div className="parcel-vehicle-tile-body">
            <div className="parcel-vehicle-tile-title"><strong>{r.name || 'New vehicle'}</strong><span className={'parcel-status-pill is-' + status}>{STATUS_SHORT[status]}</span></div>
            <small>{[r.maxWeightKg ? `Up to ${r.maxWeightKg} kg` : '', r.basePaise !== '' && r.basePaise != null ? `fare from ₹${r.basePaise}` : ''].filter(Boolean).join(' · ')}</small>
            <small>{(r.riderVehicleTypes || []).length ? `Riders: ${(r.riderVehicleTypes || []).map(riderName).join(', ')}` : <span className="parcel-vehicle-warn">No rider vehicle ticked</span>}</small>
          </div>
          <div className="parcel-vehicle-tile-actions">
            <button type="button" className="parcel-mini" onClick={() => setViewing(r._key)}>View details</button>
            <button type="button" className="parcel-mini parcel-mini-arrow" disabled={i === 0} aria-label={`Move ${r.name || 'vehicle'} up`} title="Move up" onClick={() => move(i, i - 1)}>↑</button>
            <button type="button" className="parcel-mini parcel-mini-arrow" disabled={i === vehicles.length - 1} aria-label={`Move ${r.name || 'vehicle'} down`} title="Move down" onClick={() => move(i, i + 1)}>↓</button>
          </div>
        </article>;
      })}</div>}
    {vehicles.length > 1 && <small>The order here is the order customers see. Use ↑ ↓, then Save parcel settings.</small>}
    {shown && <VehicleDetails r={shown} charges={charges} onClose={() => setViewing(null)} onEdit={() => startEdit(shown._key)} onRemove={() => remove(shown._key)} />}
  </fieldset>;
}

function VehicleDetails({ r, charges, onClose, onEdit, onRemove }) {
  const riderName = useRiderName();
  const [confirmRemove, setConfirmRemove] = useState(false);
  useEffect(() => { const key = e => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, [onClose]);
  const status = vehicleStatus(r);
  const rows = (title, items) => <section className="parcel-vehicle-detail-section"><h4>{title}</h4><dl>{items.filter(Boolean).map(([k, v]) => <React.Fragment key={k}><dt>{k}</dt><dd>{v}</dd></React.Fragment>)}</dl></section>;
  const wait = ([k, title, money]) => [title, r[k] === '' || r[k] == null ? `Default (${money === false ? charges[k] : `₹${charges[k]}`})` : money === false ? r[k] : `₹${r[k]}`];
  const docs = [...new Set(['rc', 'insurance', ...(r.requiredDocuments || [])])].map(c => BUILT_IN_DOCUMENTS.find(([k]) => k === c)?.[1] || c);
  return <div className="parcel-terms-overlay" onClick={onClose}>
    <section className="parcel-terms-dialog parcel-vehicle-detail" role="dialog" aria-modal="true" aria-labelledby="parcel-vehicle-detail-title" onClick={e => e.stopPropagation()}>
      <header className="parcel-vehicle-detail-head"><VehiclePicture r={r} size={72} /><div><h3 id="parcel-vehicle-detail-title">{r.name || 'New vehicle'}</h3><span className={'parcel-status-pill is-' + status}>{STATUS_SHORT[status]}</span>{r.description && <p>{r.description}</p>}</div>
        <button type="button" className="parcel-mini" aria-label="Close" onClick={onClose}>✕</button></header>
      <div className="parcel-vehicle-detail-body">
        {rows('Details', [['Code', r.id || '—'], ['Picture', r.imageUrl ? 'Uploaded picture' : STANDARD_PICTURES.find(([k]) => k === r.icon)?.[1] || 'Matches rider vehicle'], r.classification && ['Classification', r.classification], r.intendedUsage && ['Intended use', r.intendedUsage]])}
        {rows('Capacity and load space', [['Capacity', `${r.maxWeightKg || '—'} kg`], ['Load space', `${r.length || '—'} × ${r.width || '—'} × ${r.height || '—'} cm`]])}
        {rows('Customer fare', [['Starting fare', rupees(r.basePaise)], ['Km included', r.includedKm || 0], ['Charge per km', rupees(r.perKmPaise)], ['Lowest fare', rupees(r.minimumPaise)], (r.perKgPaise !== '' && r.perKgPaise != null) && ['Charge per kg', `₹${r.perKgPaise / 100}`]])}
        {rows('Driver earning', [['Starting earning', rupees(r.driverBasePaise)], ['Earning per km', rupees(r.driverPerKmPaise)]])}
        {rows('Waiting and cancellation', vehicleWaitFields.map(wait))}
        {rows('Who and where', [['Riders who can carry it', (r.riderVehicleTypes || []).map(riderName).join(', ') || 'None ticked'], ['Goods', (r.allowedCategories || []).join(', ') || 'All parcel types'], ['Service areas', (r.areaNames || []).join(', ') || 'All areas'], ['Longest route', r.maxRouteKm ? `${r.maxRouteKm} km` : 'Policy default'], ['Booking questions', (r.bookingFields || []).length ? (r.bookingFields || []).map(f => f.label).join(', ') : 'None'], ['Documents riders need', docs.join(', ')], ['Licence classes', (r.licenceClasses || []).join(', ') || 'Any licence']])}
      </div>
      <footer className="parcel-vehicle-detail-foot">
        {confirmRemove ? <><span>Remove {r.name || 'this vehicle'}? It is gone after you save the settings.</span><button type="button" className="parcel-mini danger" onClick={onRemove}>Yes, remove</button><button type="button" className="parcel-mini" onClick={() => setConfirmRemove(false)}>Keep it</button></>
          : <><button type="button" className="parcel-mini danger" onClick={() => setConfirmRemove(true)}>Remove</button><button type="button" className="parcel-add-vehicle" onClick={onEdit}>Edit vehicle</button></>}
      </footer>
    </section>
  </div>;
}

function PicturePicker({ r, set }) {
  const [upload, setUpload] = useState({ busy: false, error: '' });
  const choose = icon => { set('icon', icon); set('imageUrl', ''); if (PICTURE_RIDER_TYPES[icon]) set('riderVehicleTypes', PICTURE_RIDER_TYPES[icon]); };
  const onFile = async file => {
    if (!file) return;
    setUpload({ busy: true, error: '' });
    try { set('imageUrl', await uploadVehiclePicture(file)); setUpload({ busy: false, error: '' }); }
    catch (e) { setUpload({ busy: false, error: e.message }); }
  };
  const tile = (key, title, src, on) => <button type="button" key={key} className={'parcel-picture-tile' + (on ? ' on' : '')} aria-pressed={on} onClick={() => choose(key)}>
    {src ? <img src={src} alt="" width={56} height={56} /> : <span className="parcel-vehicle-pic-empty">🚚</span>}<span>{title}</span></button>;
  return <div className="parcel-picture-picker" role="group" aria-label="Picture shown to customers">
    {tile('', 'Match rider vehicle', null, !r.imageUrl && !r.icon)}
    {STANDARD_PICTURES.map(([k, t]) => tile(k, t, VEHICLE_PICTURES[k], !r.imageUrl && r.icon === k))}
    <label className={'parcel-picture-tile is-upload' + (r.imageUrl ? ' on' : '')}>
      {r.imageUrl ? <img src={r.imageUrl} alt="" width={56} height={56} /> : <span className="parcel-vehicle-pic-empty">＋</span>}
      <span>{upload.busy ? 'Uploading…' : r.imageUrl ? 'Your picture (change)' : 'Upload your own'}</span>
      <input type="file" accept="image/jpeg,image/png,image/webp" disabled={upload.busy} onChange={e => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
    </label>
    {upload.error && <small className="parcel-vehicle-warn">{upload.error}</small>}
    <small>Pick a standard picture, or upload your own for any other vehicle (JPEG, PNG or WebP; a square picture on a plain background looks best). An uploaded picture is what customers see.</small>
  </div>;
}

function VehicleEditPage({ r, isNew, set, onCancel, busy, charges, categories, areas, compliance, maxRouteKm, codeLocked = false, saveNote = 'Saving publishes the parcel settings as a new version.' }) {
  const riderTypes = useContext(RiderTypes);
  useEffect(() => { window.scrollTo?.({ top: 0, behavior: 'smooth' }); }, []);
  // Kept open while it holds booking questions: their required inputs must be reachable when the form checks them.
  const [moreOpen, setMoreOpen] = useState(false);
  const field = ([k, title, money]) => <label key={k}>{title}<input type="number" required={money !== false} min={k === 'minimumPaise' ? 0.01 : 0} step="0.01" value={r[k] ?? ''} onChange={e => set(k, num(e.target.value))} /></label>;
  return <section className="parcel-settings-group parcel-vehicle-page" aria-label={isNew ? 'Add vehicle' : `Edit ${r.name || 'vehicle'}`}>
    <button type="button" className="parcel-back-link" onClick={onCancel}>← All vehicles</button>
    <header className="parcel-vehicle-page-head"><VehiclePicture r={r} size={56} /><div><h3>{isNew ? 'Add vehicle' : `Edit ${r.name || 'vehicle'}`}</h3><small>Fill in the details, then choose Save vehicle. {saveNote}</small></div></header>
    <h4>Details</h4>
    <div className="parcel-vehicle-grid">
      <label>Name shown to customers<input required maxLength={60} value={r.name} onChange={e => set('name', e.target.value)} placeholder="2 Wheeler" /></label>
      <label>Code<input required maxLength={40} pattern="[a-zA-Z0-9][a-zA-Z0-9_\-]*" value={r.id} disabled={codeLocked} onChange={e => set('id', e.target.value)} placeholder="two_wheeler" /><small>{codeLocked ? 'Cannot be changed. Codes are never reused.' : "Letters, numbers, - or _. Don't change once booked."}</small></label>
      <label>Status<select value={vehicleStatus(r)} onChange={e => { set('status', e.target.value); set('enabled', e.target.value !== 'hidden'); }}>{VEHICLE_STATUSES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
      <label className="wide">Short description<input maxLength={200} value={r.description || ''} onChange={e => set('description', e.target.value)} placeholder="Fleet includes all 2 wheeler vehicles" /></label>
    </div>
    <h4>Picture</h4>
    <PicturePicker r={r} set={set} />
    <h4>Capacity and load space</h4>
    <div className="parcel-vehicle-grid"><label>Capacity (kg)<input type="number" required min="0.01" max="50000" step="0.01" value={r.maxWeightKg} onChange={e => set('maxWeightKg', num(e.target.value))} /></label>{['length', 'width', 'height'].map(k => <label key={k}>{k[0].toUpperCase() + k.slice(1)} (cm)<input type="number" required min="1" max="1000" step="1" value={r[k]} onChange={e => set(k, num(e.target.value))} /></label>)}</div>
    <h4>Customer fare</h4>
    <div className="parcel-vehicle-grid">{vehicleMoney.slice(0, 4).map(field)}</div>
    <h4>Driver earning</h4>
    <div className="parcel-vehicle-grid">{vehicleMoney.slice(4).map(field)}</div>
    <h4>Riders who can carry it</h4>
    <div className="parcel-rider-chips" role="group" aria-label="Riders who can carry it">{riderTypes.map(([type, title]) => { const on = (r.riderVehicleTypes || []).includes(type); return <label key={type} className={'parcel-rider-chip' + (on ? ' on' : '')}><input type="checkbox" checked={on} onChange={e => set('riderVehicleTypes', e.target.checked ? [...(r.riderVehicleTypes || []), type] : (r.riderVehicleTypes || []).filter(t => t !== type))} />{on ? '✓ ' : ''}{title}</label>; })}</div>
    <small>A standard picture ticks its rider vehicle for you (Motorbike/Scooter → Bike, Auto rickshaw → Auto, Car → Car, Van → Van, Truck → Mini truck). For an uploaded picture, tick the rider vehicles yourself. You can tick more, e.g. Bicycle too for small parcels.</small>
    {(r.riderVehicleTypes || []).some(t => t === 'van' || t === 'truck') && <small className="parcel-vehicle-warn">Partners can register a Van or Mini truck only while a vehicle that uses them is Active. These partners get parcels only, not shop orders.</small>}
    {!(r.riderVehicleTypes || []).length && <small className="parcel-vehicle-warn">Tick at least one rider vehicle, or no rider will receive these bookings.</small>}
    <details className="parcel-vehicle-more" open={moreOpen || (r.bookingFields || []).length > 0} onToggle={e => setMoreOpen(e.currentTarget.open)}><summary>More settings (optional): waiting charges, goods, areas, weight charge, booking questions, documents</summary>
      <h4>Waiting and cancellation charges</h4>
      <div className="parcel-vehicle-grid">{vehicleWaitFields.map(([k, title, money]) => <label key={k}>{title}<input type="number" min="0" step={money === false ? '1' : '0.01'} value={r[k] ?? ''} placeholder={String(charges[k])} onChange={e => set(k, num(e.target.value))} /></label>)}</div>
      <small>Leave blank to use the values under Waiting &amp; cancellations. Example: 15 free minutes for a truck, 5 for a bike.</small>
      <VehicleCategoryExtras r={r} set={set} categories={categories} areas={areas} compliance={compliance} maxRouteKm={maxRouteKm} hidePicture />
    </details>
    <footer className="parcel-vehicle-page-foot">
      <button type="button" className="parcel-mini" onClick={onCancel} disabled={busy}>Cancel</button>
      <button type="submit" className="parcel-add-vehicle" disabled={busy || !(r.riderVehicleTypes || []).length}>{busy ? 'Saving…' : isNew ? 'Save vehicle' : 'Save changes'}</button>
    </footer>
  </section>;
}
