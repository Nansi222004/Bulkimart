import React, { useEffect, useState } from 'react';
import { parcelRequest as request } from './parcelApi';
import { BookingQuestionsEditor, bookingQuestionsToConfig, uploadVehiclePicture } from './VehicleCategoryExtras';
import DeleteRequestModal from '../../modules/Admin/components/DeleteRequestModal';
import { useFeedback } from '../feedback/FeedbackProvider';
import { BOOKING_TYPE_EMOJI } from './bookingTypeIcons';

/**
 * Admin → Parcel bookings → Booking types (backend services/parcelBookingTypes.service.js, docs/BOOKING_TYPES_FLOW.md).
 *
 * One parcel flow, many booking types (Send Parcel, Home Shifting, Wholesale Goods …). Each type picks its vehicles
 * and may change switches the flow already has; "Main setting" leaves the parcel settings in charge. Send Parcel is
 * built in: it can be hidden, never deleted. Types the admin adds go to the Recycle Bin. Also the service's own name.
 */
const ICON_LABEL = { parcel: 'Parcel', box: 'Box', home: 'Home', store: 'Shop', truck: 'Truck', van: 'Van', bike: 'Bike', scooter: 'Scooter', auto: 'Auto', car: 'Car' };
const ACTION = { created: 'Added', update: 'Edited', shown: 'Shown', hidden: 'Hidden', reorder: 'Reordered', restore_version: 'Restored', deleted: 'Moved to Recycle Bin', restored: 'Back from Recycle Bin' };
const when = d => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const onOff = v => (v ? 'On' : 'Off');

function TypeIcon({ t, size = 44 }) {
  if (t.imageUrl || t.config?.imageUrl) return <img src={t.imageUrl || t.config.imageUrl} alt="" width={size} height={size} style={{ objectFit: 'contain', borderRadius: 10 }} />;
  return <span aria-hidden="true" style={{ fontSize: size * 0.62, lineHeight: `${size}px`, width: size, textAlign: 'center', display: 'inline-block' }}>{BOOKING_TYPE_EMOJI[t.icon || t.config?.icon] || BOOKING_TYPE_EMOJI.parcel}</span>;
}

function Dialog({ title, children, onClose, busy, wide }) {
  useEffect(() => { const key = e => { if (e.key === 'Escape' && !busy) onClose(); }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, [onClose, busy]);
  return <div className="parcel-terms-overlay" onClick={() => !busy && onClose()}>
    <section className="parcel-terms-dialog parcel-vehicle-detail" style={wide ? { maxWidth: 880, width: '96vw' } : undefined} role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}>
      <header className="parcel-vehicle-detail-head"><div><h3>{title}</h3></div><button type="button" className="parcel-mini" aria-label="Close" disabled={busy} onClick={onClose}>✕</button></header>
      <div className="parcel-vehicle-detail-body">{children}</div>
    </section>
  </div>;
}

/** Main setting / On / Off, saying what the main setting is today. */
function Tri({ label, value, main, onChange, help }) {
  const v = value === true ? 'on' : value === false ? 'off' : 'main';
  return <label>{label}
    <select value={v} onChange={e => onChange(e.target.value === 'on' ? true : e.target.value === 'off' ? false : null)}>
      <option value="main">Main setting ({onOff(main)})</option><option value="on">On</option><option value="off">Off</option>
    </select>{help && <small>{help}</small>}</label>;
}

const emptyType = () => ({ code: '', name: '', description: '', icon: 'truck', imageUrl: '', status: 'shown', vehicles: [], proof: {}, payDriver: null, charges: null, boost: null, categories: [], maxWeightKg: '', ownForm: false, formFields: [], questions: [], terms: '' });
/** A saved type → the editor's row. */
const rowFromType = (t, formFields) => {
  const c = t.config || {};
  const listed = c.bookingForm?.fields || [];
  return {
    code: t.code, name: t.name, builtIn: t.builtIn, version: t.version, virtual: t.virtual, status: t.status,
    description: c.description || '', icon: c.icon || 'parcel', imageUrl: c.imageUrl || '', vehicles: c.vehicles ?? (t.builtIn ? 'all' : []),
    proof: { ...(c.proof || {}) }, payDriver: c.payDriver ?? null, charges: c.charges ?? null, boost: c.boost ?? null,
    categories: c.categories || [], maxWeightKg: c.maxWeightKg ?? '', terms: c.terms || '',
    ownForm: Boolean(c.bookingForm),
    formFields: formFields.map(def => { const f = listed.find(x => x.key === def.key) || {}; return { key: def.key, defaultLabel: def.label, label: f.label || '', visible: f.visible !== false, required: f.required === true }; }),
    questions: (c.questions || []).map(q => ({ ...q, _key: crypto.randomUUID() })),
  };
};
/** The editor's row → what the backend saves (blank = main setting). */
const typeToBody = r => {
  const proof = {};
  if (typeof r.proof.pickupOtp === 'boolean') proof.pickupOtp = r.proof.pickupOtp;
  if (typeof r.proof.deliveryOtp === 'boolean') proof.deliveryOtp = r.proof.deliveryOtp;
  if (r.proof.photo && r.proof.photo !== 'main') { proof.photo = r.proof.photo; if (r.proof.photo === 'random') proof.photoPercent = Number(r.proof.photoPercent) || 20; }
  return {
    name: r.name.trim(), description: r.description.trim(), icon: r.icon, imageUrl: r.imageUrl || '', vehicles: r.vehicles,
    proof, payDriver: r.payDriver, charges: r.charges, boost: r.boost, categories: r.categories,
    ...(r.maxWeightKg !== '' && r.maxWeightKg != null ? { maxWeightKg: Number(r.maxWeightKg) } : {}),
    ...(r.ownForm ? { bookingForm: { fields: r.formFields.map(f => ({ key: f.key, visible: f.visible, required: f.visible && f.required, ...(f.label.trim() ? { label: f.label.trim() } : {}) })) } } : {}),
    questions: bookingQuestionsToConfig(r.questions), terms: r.terms.trim(),
  };
};

function TypeEditor({ state, row: initial, isNew, busy, onSave, onClose }) {
  const [r, setR] = useState(initial), [upload, setUpload] = useState({ busy: false, error: '' }), [reason, setReason] = useState('');
  const set = (k, v) => setR(x => ({ ...x, [k]: v }));
  const setProof = (k, v) => setR(x => ({ ...x, proof: { ...x.proof, [k]: v } }));
  const main = state.main;
  const vehicleOn = id => r.vehicles === 'all' || (r.vehicles || []).includes(id);
  const toggleVehicle = (id, on) => set('vehicles', on ? [...new Set([...(r.vehicles === 'all' ? state.vehicles.map(v => v.id) : r.vehicles), id])] : (r.vehicles === 'all' ? state.vehicles.map(v => v.id) : r.vehicles).filter(x => x !== id));
  const mainPhoto = main.proof?.photoProof?.enabled ? `random ${main.proof.photoProof.percent || 20}%` : 'off';
  const pickPicture = async file => {
    if (!file) return;
    setUpload({ busy: true, error: '' });
    try { set('imageUrl', await uploadVehiclePicture(file)); setUpload({ busy: false, error: '' }); } catch (e) { setUpload({ busy: false, error: e.message }); }
  };
  const submit = e => { e.preventDefault(); onSave({ ...typeToBody(r), ...(isNew ? { code: r.code.trim().toLowerCase(), status: r.status } : { baseVersion: r.virtual ? undefined : r.version }), reason: reason.trim() }); };
  const noVehicles = r.vehicles !== 'all' && !(r.vehicles || []).length;
  return <form onSubmit={submit} className="parcel-booking-type-form">
    <section className="parcel-bt-section">
      <h4>Basics</h4>
      <div className="parcel-bt-grid">
        <label className={isNew ? '' : 'span-3'}>Name customers see<input required maxLength={40} value={r.name} onChange={e => set('name', e.target.value)} placeholder="Home Shifting" /></label>
        {isNew && <label>Code<input required maxLength={40} pattern="[a-z0-9][a-z0-9_\-]*" value={r.code} onChange={e => set('code', e.target.value.toLowerCase())} placeholder="home_shifting" /><small>Letters, numbers, - and _. Cannot be changed or reused later.</small></label>}
        {isNew && <label>Customers see it<select value={r.status} onChange={e => set('status', e.target.value)}><option value="shown">Shown</option><option value="hidden">Hidden for now</option></select></label>}
        <label className="span-3">One line under the name<input maxLength={120} value={r.description} onChange={e => set('description', e.target.value)} placeholder="Move your home with a tempo or truck" /></label>
        <label>Icon<select value={r.icon} onChange={e => set('icon', e.target.value)}>{state.icons.map(k => <option key={k} value={k}>{BOOKING_TYPE_EMOJI[k]} {ICON_LABEL[k] || k}</option>)}</select></label>
        <div className="span-2 parcel-bt-picture">
          <span className="parcel-bt-label">Own picture (optional)</span>
          <div className="parcel-bt-picture-row">
            <span className="parcel-bt-icon-box"><TypeIcon t={r} size={40} /></span>
            <label className="parcel-mini parcel-bt-upload">{upload.busy ? 'Uploading…' : r.imageUrl ? 'Change picture' : 'Upload picture'}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={upload.busy} onChange={e => { pickPicture(e.target.files?.[0]); e.target.value = ''; }} /></label>
            {r.imageUrl && <button type="button" className="parcel-mini danger" disabled={upload.busy} onClick={() => set('imageUrl', '')}>Remove</button>}
          </div>
          {upload.error ? <small className="parcel-vehicle-warn">{upload.error}</small> : <small>JPEG, PNG or WebP. Shown instead of the icon.</small>}
        </div>
      </div>
    </section>

    <section className="parcel-bt-section">
      <h4>Vehicles offered</h4>
      <small>Customers only see these vehicles for this booking type. Prices stay each vehicle's own prices.</small>
      {r.builtIn && <label className="parcel-check"><input type="checkbox" checked={r.vehicles === 'all'} onChange={e => set('vehicles', e.target.checked ? 'all' : state.vehicles.map(v => v.id))} /><span>Every vehicle, including ones added later</span></label>}
      <div className="parcel-rider-chips" role="group" aria-label="Vehicles offered">
        {state.vehicles.map(v => <label key={v.id} className={'parcel-rider-chip' + (vehicleOn(v.id) ? ' on' : '')}><input type="checkbox" checked={vehicleOn(v.id)} disabled={r.vehicles === 'all'} onChange={e => toggleVehicle(v.id, e.target.checked)} />{v.name}{v.status !== 'active' ? ` (${v.status})` : ''} · up to {v.maxWeightKg} kg</label>)}
      </div>
      {noVehicles && <small className="parcel-vehicle-warn">Choose at least one vehicle.</small>}
    </section>

    <section className="parcel-bt-section">
      <h4>Checks at pickup and delivery</h4>
      <div className="parcel-bt-grid">
        <Tri label="OTP at pickup" value={r.proof.pickupOtp} main={main.proof?.pickupOtp !== false} onChange={v => setProof('pickupOtp', v)} help="The sender reads a code to the rider before the goods are collected." />
        <Tri label="OTP at delivery" value={r.proof.deliveryOtp} main={main.proof?.deliveryOtp !== false} onChange={v => setProof('deliveryOtp', v)} help="The receiver reads a code to the rider at drop." />
        <label>Delivery photo<select value={r.proof.photo || 'main'} onChange={e => setProof('photo', e.target.value)}>
          <option value="main">Main setting ({mainPhoto})</option><option value="off">Off</option><option value="random">Some bookings (random)</option><option value="always">Every booking</option></select>
          {r.proof.photo === 'random' ? null : <small>Photo of the goods at drop.</small>}</label>
        {r.proof.photo === 'random' && <label>Share of bookings (%)<input type="number" min="1" max="100" step="1" value={r.proof.photoPercent ?? 20} onChange={e => setProof('photoPercent', e.target.value)} /></label>}
      </div>
      <p className="parcel-bt-note">High-value fares, strict riders and checks an admin adds to a booking still apply on top.</p>
    </section>

    <section className="parcel-bt-section">
      <h4>Payment, goods and charges</h4>
      <div className="parcel-bt-grid two">
        <Tri label="Cash / UPI to the driver" value={r.payDriver} main={main.payDriverEnabled} onChange={v => set('payDriver', v)} help="Off = online payment only." />
        <label>Highest weight (kg)<input type="number" min="0.01" max="50000" step="0.01" value={r.maxWeightKg} onChange={e => set('maxWeightKg', e.target.value)} placeholder="Vehicle capacity" /><small>Blank = each vehicle's capacity.</small></label>
        <Tri label="Waiting and parking charges" value={r.charges} main={main.chargesEnabled} onChange={v => set('charges', v)} />
        <Tri label="Fare boost when no rider accepts" value={r.boost} main={main.boostEnabled} onChange={v => set('boost', v)} />
      </div>
      {state.categories.length > 0 && <><span className="parcel-bt-label">Goods allowed</span><small>Leave all unticked to allow every category.</small>
        <div className="parcel-rider-chips" role="group" aria-label="Goods allowed">{state.categories.map(c => { const on = r.categories.includes(c); return <label key={c} className={'parcel-rider-chip' + (on ? ' on' : '')}><input type="checkbox" checked={on} onChange={e => set('categories', e.target.checked ? [...r.categories, c] : r.categories.filter(x => x !== c))} />{c}</label>; })}</div></>}
    </section>

    <section className="parcel-bt-section">
      <h4>Booking form</h4>
      <label className="parcel-check"><input type="checkbox" checked={r.ownForm} onChange={e => set('ownForm', e.target.checked)} /><span>Use its own form fields (otherwise the main booking form)</span></label>
      {r.ownForm && <div className="parcel-rows" role="table" aria-label="Form fields">
        <div className="parcel-rows-head" role="row"><span>Field</span><span>Shown</span><span>Required</span><span>Label (optional)</span></div>
        {r.formFields.map((f, j) => <div className="parcel-rows-row" role="row" key={f.key}><span>{f.defaultLabel}</span>
          <input type="checkbox" aria-label={`Show ${f.defaultLabel}`} checked={f.visible} onChange={e => set('formFields', r.formFields.map((x, n) => (n === j ? { ...x, visible: e.target.checked, required: e.target.checked && x.required } : x)))} />
          <input type="checkbox" aria-label={`${f.defaultLabel} required`} checked={f.required} disabled={!f.visible} onChange={e => set('formFields', r.formFields.map((x, n) => (n === j ? { ...x, required: e.target.checked } : x)))} />
          <input aria-label={`${f.defaultLabel} label`} maxLength={80} value={f.label} placeholder={f.defaultLabel} onChange={e => set('formFields', r.formFields.map((x, n) => (n === j ? { ...x, label: e.target.value } : x)))} /></div>)}
      </div>}
      <BookingQuestionsEditor fields={r.questions} onChange={v => set('questions', v)} limit={state.limits.questions} title="Extra questions for this booking type"
        help={'Asked with the vehicle\'s own questions, e.g. "Need helpers for loading?" +₹500 or "Floor at pickup" with a charge per floor.'} />
    </section>

    <section className="parcel-bt-section">
      <h4>Extra terms</h4>
      <div className="parcel-bt-grid one">
        <label>Shown with the main terms before booking<textarea maxLength={3000} rows={3} value={r.terms} onChange={e => set('terms', e.target.value)} placeholder="Pack fragile items before the rider arrives." /></label>
        <label>Note for the Activity Log (optional)<input maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /></label>
      </div>
    </section>
    <footer className="parcel-vehicle-detail-foot parcel-bt-foot"><button type="button" className="parcel-mini" disabled={busy} onClick={onClose}>Cancel</button><button type="submit" className="parcel-bt-save" disabled={busy || noVehicles}>{busy ? 'Saving…' : isNew ? 'Add booking type' : 'Save'}</button></footer>
  </form>;
}

function Versions({ code, busy, onRestore }) {
  const [data, setData] = useState(null), [error, setError] = useState('');
  useEffect(() => { let alive = true; request('admin', `/booking-types/${encodeURIComponent(code)}/versions`).then(r => alive && setData(r.data)).catch(e => alive && setError(e.message)); return () => { alive = false; }; }, [code]);
  if (error) return <p role="alert" className="parcel-error">{error}</p>;
  if (!data) return <p role="status">Loading versions…</p>;
  return <ol className="parcel-admin-activity">{data.versions.map(v => <li key={v.version}>
    <strong>Version {v.version} · {ACTION[v.action] || v.action}</strong><small>{when(v.at)}{v.byName ? ` · ${v.byName}` : ''}</small>
    <p>{v.name}{v.status ? ` · ${v.status}` : ''}{v.note ? ` — ${v.note}` : ''}</p>
    {v.version !== data.version && v.config && <button type="button" className="parcel-mini" disabled={busy} onClick={() => onRestore(v.version)}>Restore this version</button>}
  </li>)}</ol>;
}

function ServiceName({ state, busy, onSave }) {
  const s = state.service || {};
  const [f, setF] = useState({ name: s.name || '', shortName: s.shortName || '', tagline: s.tagline || '', icon: s.icon || 'parcel' });
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  return <section className="parcel-admin-card">
    <h2>Service name</h2>
    <p>What customers and riders see instead of “Parcel”: on the Services page, the bottom bar, bookings, tracking and messages. Blank = “Parcel”. Apps already installed show the new name after they update.</p>
    <form className="parcel-bt-grid parcel-bt-service" onSubmit={e => { e.preventDefault(); onSave(f); }}>
      <label>Service name<input maxLength={40} value={f.name} onChange={e => set('name', e.target.value)} placeholder="Parcel" /></label>
      <label>Short name (bottom bar)<input maxLength={12} value={f.shortName} onChange={e => set('shortName', e.target.value)} placeholder={f.name && f.name.length <= 12 ? f.name : 'Parcel'} /><small>Up to 12 letters.</small></label>
      <label>Icon<select value={f.icon} onChange={e => set('icon', e.target.value)}>{state.icons.map(k => <option key={k} value={k}>{BOOKING_TYPE_EMOJI[k]} {ICON_LABEL[k] || k}</option>)}</select></label>
      <label className="span-3">Tagline<input maxLength={80} value={f.tagline} onChange={e => set('tagline', e.target.value)} placeholder="Doorstep pickup | Live tracking" /></label>
      <div className="span-3 parcel-bt-actions"><button type="submit" className="parcel-bt-save" disabled={busy}>{busy ? 'Saving…' : 'Save service name'}</button></div>
    </form>
  </section>;
}

export default function BookingTypesAdmin() {
  const ui = useFeedback();
  const [state, setState] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState(null); // { type: 'edit'|'new'|'versions'|'delete', type: … }
  const reload = () => setRevision(n => n + 1);
  useEffect(() => { let alive = true; setError(''); request('admin', '/booking-types').then(r => alive && setState(r.data)).catch(e => alive && setError(e.message || 'Could not load booking types')); return () => { alive = false; }; }, [revision]);
  const run = async (fn, message) => {
    if (busy) return;
    setBusy(true); setError('');
    try { const r = await fn(); ui.notify(r?.message || message); setDialog(null); reload(); }
    catch (e) { setError(e.message || 'Something went wrong'); }
    finally { setBusy(false); }
  };
  const save = (path, method, body, message) => run(() => request('admin', path, { method, body: JSON.stringify(body) }), message);
  if (error && !state) return <section className="parcel-admin-card" role="alert">{error} <button type="button" onClick={reload}>Retry</button></section>;
  if (!state) return <section className="parcel-admin-card" role="status">Loading booking types…</section>;
  if (!state.ready) return <section className="parcel-admin-card"><h2>Booking types</h2><p>Save the parcel settings once first.</p></section>;
  const types = state.types;
  const move = (i, j) => { const codes = types.map(t => t.code); [codes[i], codes[j]] = [codes[j], codes[i]]; save('/booking-types/order', 'POST', { codes }, 'Order saved'); };
  const vehicleText = t => { const v = t.config?.vehicles ?? 'all'; return v === 'all' ? 'Every vehicle' : (v.map(id => state.vehicles.find(x => x.id === id)?.name || id).join(', ') || 'No vehicle chosen'); };
  const del = dialog?.type === 'delete' ? dialog.t : null;
  return <section className="parcel-booking-types">
    <ServiceName key={JSON.stringify(state.service)} state={state} busy={busy} onSave={f => save('/booking-types/service', 'POST', f, 'Service name saved')} />
    <section className="parcel-admin-card">
      <div className="parcel-bt-head"><div><h2>Booking types</h2>
        <p>What customers choose before booking: Send Parcel, Home Shifting, Wholesale Goods … They all use the same booking and rider flow. Each one offers its own vehicles and can change the switches below; “Main setting” keeps the parcel settings in charge. Send Parcel is built in: hide it, but it cannot be deleted.</p></div>
        <button type="button" className="parcel-bt-save" disabled={busy || types.filter(t => !t.virtual).length >= state.limits.types} onClick={() => setDialog({ type: 'new' })}>+ Add booking type</button></div>
      {error && <p role="alert" className="parcel-error">{error}</p>}
      {types.length === 1 && <p className="parcel-vehicle-help">With only one type shown, customers go straight into booking (no choice screen).</p>}
      <div className="parcel-admin-vehicle-list parcel-bt-list">
        {types.map((t, i) => <article key={t.code} className={'parcel-admin-vehicle-tile parcel-bt-tile' + (t.status === 'shown' ? '' : ' is-hidden')}>
          <span className="parcel-bt-icon-box"><TypeIcon t={t} size={40} /></span>
          <div className="parcel-vehicle-tile-body">
            <div className="parcel-vehicle-tile-title"><strong>{t.name}</strong>
              <span className={'parcel-status-pill is-' + (t.status === 'shown' ? 'active' : 'hidden')}>{t.status === 'shown' ? 'Shown' : 'Hidden'}</span>
              {t.builtIn && <span className="parcel-status-pill is-hidden">Built-in</span>}
              {t.status === 'shown' && !t.offered && <span className="parcel-status-pill is-inactive" title="None of its vehicles is shown to customers">Not offered</span>}</div>
            {t.config?.description && <small>{t.config.description}</small>}
            <small>{t.code}{t.version ? ` · version ${t.version}` : ''} · {vehicleText(t)}</small>
            <small>{t.bookings} booking{t.bookings === 1 ? '' : 's'}{t.activeBookings ? ` · ${t.activeBookings} under way` : ''}</small>
          </div>
          <div className="parcel-vehicle-tile-actions">
            <button type="button" className="parcel-mini" disabled={busy} onClick={() => setDialog({ type: 'edit', t })}>Edit</button>
            <button type="button" className="parcel-mini" disabled={busy} onClick={() => save(`/booking-types/${encodeURIComponent(t.code)}/status`, 'POST', { status: t.status === 'shown' ? 'hidden' : 'shown' }, t.status === 'shown' ? 'Hidden' : 'Shown')}>{t.status === 'shown' ? 'Hide' : 'Show'}</button>
            {!t.virtual && <button type="button" className="parcel-mini" disabled={busy} onClick={() => setDialog({ type: 'versions', t })}>Versions</button>}
            {!t.builtIn && <button type="button" className="parcel-mini danger" disabled={busy || t.activeBookings > 0} title={t.activeBookings ? 'Bookings are still running: hide it now and delete it later' : undefined} onClick={() => setDialog({ type: 'delete', t })}>Delete</button>}
            <button type="button" className="parcel-mini parcel-mini-arrow" disabled={busy || i === 0} aria-label={`Move ${t.name} up`} onClick={() => move(i, i - 1)}>↑</button>
            <button type="button" className="parcel-mini parcel-mini-arrow" disabled={busy || i === types.length - 1} aria-label={`Move ${t.name} down`} onClick={() => move(i, i + 1)}>↓</button>
          </div>
        </article>)}
      </div>
    </section>
    {(dialog?.type === 'edit' || dialog?.type === 'new') && <Dialog wide title={dialog.type === 'new' ? 'Add a booking type' : `Edit ${dialog.t.name}`} busy={busy} onClose={() => setDialog(null)}>
      {error && <p role="alert" className="parcel-error">{error}</p>}
      <TypeEditor state={state} isNew={dialog.type === 'new'} busy={busy} onClose={() => setDialog(null)}
        row={dialog.type === 'new' ? { ...emptyType(), formFields: state.formFields.map(d => ({ key: d.key, defaultLabel: d.label, label: '', visible: true, required: false })) } : rowFromType(dialog.t, state.formFields)}
        onSave={body => (dialog.type === 'new' ? save('/booking-types', 'POST', body, 'Booking type added') : save(`/booking-types/${encodeURIComponent(dialog.t.code)}`, 'PUT', body, 'Saved'))} />
    </Dialog>}
    {dialog?.type === 'versions' && <Dialog title={`${dialog.t.name}: versions`} busy={busy} onClose={() => setDialog(null)}>
      {error && <p role="alert" className="parcel-error">{error}</p>}
      <Versions code={dialog.t.code} busy={busy} onRestore={v => save(`/booking-types/${encodeURIComponent(dialog.t.code)}/versions/${v}/restore`, 'POST', {}, `Version ${v} restored`)} />
    </Dialog>}
    <DeleteRequestModal open={Boolean(del)} recordType="parcel_booking_type" recordId={del?._id} recordLabel={del ? `${del.name} (${del.code})` : ''} moduleKey="parcels"
      onClose={() => setDialog(null)} onRequested={() => reload()}
      onDirectDelete={async ({ reason, confirmText }) => { const r = await request('admin', `/booking-types/${encodeURIComponent(del.code)}`, { method: 'DELETE', body: JSON.stringify({ reason, confirmText }) }); ui.notify(r?.message || 'Moved to the Recycle Bin'); setDialog(null); reload(); }} />
  </section>;
}
