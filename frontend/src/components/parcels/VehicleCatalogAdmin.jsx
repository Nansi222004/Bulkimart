import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { parcelRequest as request } from './parcelApi';
import { VehicleEditor, VehiclePicture, newVehicle } from './ParcelVehicleSettings';
import { RiderTypeEditor, riderTypesFromConfig, riderTypesToConfig, riderTypeOptions } from './RiderVehicleTypeSettings';
import { vehiclesFromConfig, vehicleToConfig, chargesFromConfig } from './ParcelPolicyEditor';
import { complianceFromConfig } from './ComplianceSettings';
import DeleteRequestModal from '../../modules/Admin/components/DeleteRequestModal';
import { useFeedback } from '../feedback/FeedbackProvider';
import useUrlState from '../../utils/useUrlState';

/**
 * Admin → Parcel bookings → Vehicles: parcel vehicles and rider vehicle types as records (backend
 * services/vehicleCatalog.service.js). Each change is saved on its own, versioned and audited; changes to prices,
 * driver earnings, who can carry what or documents go to Super Admin approval when the approval settings ask for it.
 * Deletes go to the Recycle Bin with the same approval as every other record. Before the Super Admin switches vehicle
 * records on, vehicles are still edited in Settings and this page only shows them.
 */
const TABS = [['vehicles', 'Vehicles'], ['riders', 'Rider vehicle types'], ['blocking', 'Document blocking'], ['changes', 'Waiting for approval'], ['history', 'Settings history']];
const STATUS = { active: 'Active', inactive: 'Inactive', hidden: 'Hidden', archived: 'Archived' };
const ACTION = { imported: 'Imported', create: 'Added', update: 'Edited', archive: 'Archived', unarchive: 'Back from archive', restore_version: 'Restored', reorder: 'Reordered', restored: 'Back from Recycle Bin', deleted: 'Moved to Recycle Bin' };
const OPERATION = { vehicle_config_change: 'Vehicle or price change', vehicle_version_restore: 'Version restore', compliance_blocking_change: 'Document blocking' };
const SOURCE = { settings: 'Settings form', restore: 'Restored from an older version' };
const sourceLabel = s => SOURCE[s] || (String(s).startsWith('vehicles:') ? `Vehicles · ${String(s).split(':').slice(1).join(' ').replace(/_/g, ' ')}` : s);
const when = d => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const fmt = (k, v) => {
  if (v === undefined || v === null || v === '') return '—';
  if (/Paise$/.test(k) && typeof v === 'number') return `₹${(v / 100).toLocaleString('en-IN')}`;
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) return v.every(x => typeof x !== 'object') ? v.join(', ') || '—' : JSON.stringify(v);
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};
const resultMessage = (r, fallback) => r?.message || fallback;

function Dialog({ title, children, onClose, busy }) {
  useEffect(() => { const key = e => { if (e.key === 'Escape' && !busy) onClose(); }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, [onClose, busy]);
  return <div className="parcel-terms-overlay" onClick={() => !busy && onClose()}>
    <section className="parcel-terms-dialog parcel-vehicle-detail" role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}>
      <header className="parcel-vehicle-detail-head"><div><h3>{title}</h3></div><button type="button" className="parcel-mini" aria-label="Close" disabled={busy} onClick={onClose}>✕</button></header>
      <div className="parcel-vehicle-detail-body">{children}</div>
    </section>
  </div>;
}

/** Asks for a reason, then runs the action (no browser pop-ups). */
function ReasonDialog({ title, message, confirmLabel, danger, minReason = 5, onConfirm, onClose, busy }) {
  const [reason, setReason] = useState('');
  return <Dialog title={title} onClose={onClose} busy={busy}>
    <form onSubmit={e => { e.preventDefault(); onConfirm(reason.trim()); }}>
      {message && <p>{message}</p>}
      <label>Reason{minReason ? ` (at least ${minReason} characters)` : ' (optional)'}<textarea required={minReason > 0} minLength={minReason || undefined} maxLength={500} rows={3} value={reason} onChange={e => setReason(e.target.value)} /></label>
      <footer className="parcel-vehicle-detail-foot"><button type="button" className="parcel-mini" disabled={busy} onClick={onClose}>Cancel</button><button type="submit" className={danger ? 'parcel-mini danger' : 'parcel-add-vehicle'} disabled={busy}>{busy ? 'Please wait…' : confirmLabel}</button></footer>
    </form>
  </Dialog>;
}

function Diff({ changedFields = [], before = {}, after = {}, beforeTitle = 'Now', afterTitle = 'After restore' }) {
  if (!changedFields.length) return <p>No differences.</p>;
  return <div className="parcel-diff" role="table" aria-label="Differences">
    <div className="parcel-diff-row is-head" role="row"><span>Field</span><span>{beforeTitle}</span><span>{afterTitle}</span></div>
    {changedFields.map(k => <div key={k} className="parcel-diff-row" role="row"><span>{k}</span><span data-label={beforeTitle}>{fmt(k, before?.[k])}</span><span data-label={afterTitle}>{fmt(k, after?.[k])}</span></div>)}
  </div>;
}

function Versions({ kind, code, busy, run, onDone }) {
  const path = `/vehicle-catalog/${kind === 'category' ? 'categories' : 'rider-types'}/${encodeURIComponent(code)}/versions`;
  const [data, setData] = useState(null), [preview, setPreview] = useState(null), [restoring, setRestoring] = useState(false), [error, setError] = useState('');
  useEffect(() => { let alive = true; request('admin', path).then(r => { if (alive) setData(r.data); }).catch(e => alive && setError(e.message)); return () => { alive = false; }; }, [path]);
  const open = v => { setError(''); request('admin', `${path}/${v}`).then(r => setPreview(r.data)).catch(e => setError(e.message)); };
  if (error && !data) return <p role="alert" className="parcel-error">{error}</p>;
  if (!data) return <p role="status">Loading versions…</p>;
  if (preview) return <>
    <button type="button" className="parcel-back-link" onClick={() => setPreview(null)}>← All versions</button>
    <h4>Restore version {preview.version}? (now version {preview.currentVersion})</h4>
    <Diff changedFields={preview.changedFields} before={preview.before} after={preview.after} />
    {!preview.valid && <p className="parcel-error" role="alert">This version cannot be restored as it is: {preview.problem}</p>}
    {preview.activeBookings > 0 && <p className="parcel-vehicle-help">{preview.activeBookings} booking{preview.activeBookings === 1 ? ' is' : 's are'} under way with this vehicle.</p>}
    {preview.riders > 0 && <p className="parcel-vehicle-help">{preview.riders} rider{preview.riders === 1 ? ' is' : 's are'} registered with this type.</p>}
    <p><small>{preview.note} Restoring creates a new version; history is never rewritten.</small></p>
    <footer className="parcel-vehicle-detail-foot"><button type="button" className="parcel-add-vehicle" disabled={busy || !preview.valid || !preview.changedFields.length} onClick={() => setRestoring(true)}>Restore this version</button></footer>
    {restoring && <ReasonDialog title={`Restore version ${preview.version}`} message="A restore may need Super Admin approval." confirmLabel="Restore" busy={busy} onClose={() => setRestoring(false)}
      onConfirm={reason => run(async () => { const r = await request('admin', `${path}/${preview.version}/restore`, { method: 'POST', body: JSON.stringify({ reason, baseVersion: preview.currentVersion }) }); setRestoring(false); onDone(r, `Version ${preview.version} restored`); })} />}
  </>;
  return <>
    {error && <p role="alert" className="parcel-error">{error}</p>}
    <ol className="parcel-version-list">{data.versions.map(v => <li key={v.version}>
      <div><strong>Version {v.version}</strong> · {ACTION[v.action] || v.action}{v.restoredFrom ? ` (from version ${v.restoredFrom})` : ''}{v.version === data.version ? ' · current' : ''}</div>
      <small>{when(v.at)}{v.byName ? ` · ${v.byName}` : ''}{v.status ? ` · ${STATUS[v.status] || v.status}` : ''}</small>
      {v.note && <small>“{v.note}”</small>}
      {v.version !== data.version && <button type="button" className="parcel-mini" onClick={() => open(v.version)}>Compare and restore</button>}
    </li>)}</ol>
  </>;
}

function History({ busy, run, onDone }) {
  const [data, setData] = useState(null), [open, setOpen] = useState(null), [error, setError] = useState(''), [restoring, setRestoring] = useState(false);
  useEffect(() => { request('admin', '/policy/history').then(r => setData(r.data)).catch(e => setError(e.message)); }, []);
  const show = v => { setError(''); request('admin', `/policy/history/${v}`).then(r => setOpen(r.data)).catch(e => setError(e.message)); };
  if (error && !data) return <p role="alert" className="parcel-error">{error}</p>;
  if (!data) return <p role="status">Loading history…</p>;
  return <section className="parcel-settings-group">
    <h3>Parcel settings versions</h3>
    <p>Every saved change, newest first. Bookings keep the settings they were made with. The audit log keeps every change for good; this list keeps the latest 150 versions.</p>
    {error && <p role="alert" className="parcel-error">{error}</p>}
    {!data.history.length ? <p>No versions yet.</p> : <ol className="parcel-version-list">{data.history.map(h => <li key={h.version}>
      <div><strong>Version {h.version}</strong>{h.version === data.version ? ' · current' : ''} · {sourceLabel(h.source)}</div>
      <small>{when(h.at)}{h.by ? ` · ${h.by}` : ''}</small>{h.note && <small>“{h.note}”</small>}
      {h.version !== data.version && <button type="button" className="parcel-mini" onClick={() => show(h.version)}>Compare with now</button>}
    </li>)}</ol>}
    {open && <Dialog title={`Version ${open.version} compared with now (version ${open.currentVersion})`} onClose={() => setOpen(null)}>
      <p><small>{when(open.at)}. Vehicles and rider vehicle types are compared on their own pages{open.vehiclesManagedSeparately ? ' (each has its own versions)' : ''}.</small></p>
      <Diff changedFields={open.changedFields} before={open.before} after={open.after} beforeTitle="Now" afterTitle={`Version ${open.version}`} />
      {open.valid === false && <p className="parcel-error" role="alert">This version cannot be restored as it is: {open.problem}</p>}
      {!open.vehiclesManagedSeparately && <p className="parcel-vehicle-help">Restoring also brings back that version's vehicles and rider vehicle types.</p>}
      <p><small>Restoring saves these settings as a new version (version {open.currentVersion + 1}); history is never rewritten. The document-blocking switch is not changed. It needs Super Admin approval and is recorded in the audit log.</small></p>
      <footer className="parcel-vehicle-detail-foot"><button type="button" className="parcel-add-vehicle" disabled={busy || open.valid === false || !open.changedFields.length} onClick={() => setRestoring(true)}>Restore this version</button></footer>
    </Dialog>}
    {open && restoring && <ReasonDialog title={`Restore parcel settings version ${open.version}`} message="This may need Super Admin approval. Nothing changes until it is approved." confirmLabel="Restore" busy={busy} onClose={() => setRestoring(false)}
      onConfirm={reason => run(async () => { const r = await request('admin', `/policy/history/${open.version}/restore`, { method: 'POST', body: JSON.stringify({ reason, baseVersion: open.currentVersion }) }); setRestoring(false); setOpen(null); onDone(r, `Parcel settings version ${open.version} restored`); })} />}
  </section>;
}

export default function VehicleCatalogAdmin({ onOpenSettings }) {
  const ui = useFeedback();
  const [state, setState] = useState(null), [policy, setPolicy] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [revision, setRevision] = useState(0);
  const [tab, setTab] = useUrlState('vtab', 'vehicles', TABS.map(([id]) => id));
  const [editing, setEditing] = useState(null); // { kind, row, isNew, record }
  const [reason, setReason] = useState('');
  const [dialog, setDialog] = useState(null); // { type, ... }
  const [check, setCheck] = useState(null); // dry-run report
  const reload = () => setRevision(n => n + 1);

  useEffect(() => {
    let alive = true;
    setError('');
    Promise.all([request('admin', '/vehicle-catalog'), request('admin', '/policy')])
      .then(([s, p]) => { if (alive) { setState(s.data); setPolicy(p.data); } })
      .catch(e => alive && setError(e.message || 'Could not load vehicles'));
    return () => { alive = false; };
  }, [revision]);

  const run = useCallback(async fn => {
    if (busy) return;
    setBusy(true); setError('');
    try { await fn(); } catch (e) { setError(e.message || 'Something went wrong'); } finally { setBusy(false); }
  }, [busy]);
  // A change either applied (200) or waits for a Super Admin (202).
  const done = (r, fallback) => {
    ui.notify(resultMessage(r, fallback));
    if (r?.data?.pendingApproval) setTab('changes');
    setEditing(null); setDialog(null); setReason(''); reload();
  };

  const config = policy?.config || {};
  const compliance = useMemo(() => complianceFromConfig(config), [policy]); // eslint-disable-line react-hooks/exhaustive-deps
  const charges = useMemo(() => chargesFromConfig(config), [policy]); // eslint-disable-line react-hooks/exhaustive-deps
  const riderRows = useMemo(() => (state ? riderTypesFromConfig({ riderVehicleTypes: state.riderTypes.map(t => ({ ...(t.config || {}), key: t.key, name: t.name })) }) : []), [state]);
  const riderOptions = riderTypeOptions(riderRows);
  const vehicleRows = useMemo(() => (state ? vehiclesFromConfig({ vehicles: state.vehicles.map(v => ({ ...(v.config || {}), id: v.code, name: v.name, status: v.status === 'archived' ? 'hidden' : v.status })) }) : []), [state]);

  if (error && !state) return <section className="parcel-admin-card" role="alert">Could not load vehicles: {error} <button type="button" onClick={reload}>Retry</button></section>;
  if (!state || !policy) return <section className="parcel-admin-card" role="status">Loading vehicles…</section>;
  const { approval = {} } = state;
  const migrated = state.migrated;
  const approvalHint = approval.soleSuperAdmin
    ? 'You are the only Super Admin, so changes that need approval apply at once. Give a reason: it is recorded in the audit log.'
    : approval.required?.vehicle_config_change
      ? 'Changes to prices, driver earnings, who can carry what, capacity or documents are sent to a Super Admin for approval. Names, pictures, descriptions, order and show/hide apply at once.'
      : 'Changes apply at once and are recorded in the audit log.';

  /* ---------------- editing one vehicle or rider type ---------------- */
  if (editing) {
    const isCategory = editing.kind === 'category';
    const set = (k, v) => setEditing(e => ({ ...e, row: { ...e.row, [k]: v } }));
    const save = e => {
      e.preventDefault();
      run(async () => {
        let r;
        if (isCategory) {
          const row = editing.row;
          const cfg = vehicleToConfig({ ...row, allowedCategories: (row.allowedCategories || []).filter(x => (config.categories || []).includes(x)), areaNames: (row.areaNames || []).filter(x => (config.areas || []).some(a => a.name === x)) });
          if (editing.record?.status === 'archived') { delete cfg.status; delete cfg.enabled; }
          r = editing.isNew
            ? await request('admin', '/vehicle-catalog/categories', { method: 'POST', body: JSON.stringify({ ...cfg, code: cfg.id, reason }) })
            : await request('admin', `/vehicle-catalog/categories/${encodeURIComponent(editing.record.code)}`, { method: 'PUT', body: JSON.stringify({ ...cfg, baseVersion: editing.record.version, reason }) });
        } else {
          const [cfg] = riderTypesToConfig([editing.row]);
          const { key, ...input } = cfg || {};
          const code = editing.isNew ? String(editing.row.key || '').trim().toLowerCase() : editing.record.key;
          r = editing.isNew
            ? await request('admin', '/vehicle-catalog/rider-types', { method: 'POST', body: JSON.stringify({ ...input, code, reason }) })
            : await request('admin', `/vehicle-catalog/rider-types/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify({ ...input, baseVersion: editing.record.version, reason }) });
        }
        done(r, 'Saved');
      });
    };
    return <form className="parcel-admin-card" onSubmit={save}>
      {error && <p role="alert" className="parcel-error">{error}</p>}
      {isCategory
        ? <VehicleEditor riderTypes={riderOptions} r={editing.row} isNew={editing.isNew} set={set} onCancel={() => setEditing(null)} busy={busy} codeLocked={!editing.isNew}
            charges={charges} categories={config.categories || []} areas={config.areas || []} compliance={compliance} maxRouteKm={config.maxRouteKm} saveNote="Saving creates a new version of this vehicle." />
        : <RiderTypeEditor t={editing.row} isNew={editing.isNew} set={set} onCancel={() => setEditing(null)} busy={busy} compliance={compliance} saveNote="Saving creates a new version of this type. Riders see the change at once."
            codeTaken={code => state.riderTypes.some(t => t.key === code)} />}
      <fieldset className="parcel-settings-group"><legend>Reason for this change</legend>
        <p className="parcel-vehicle-help">{approvalHint}</p>
        <label>Reason<textarea maxLength={500} rows={2} value={reason} placeholder="e.g. New truck rates from 1 January" onChange={e => setReason(e.target.value)} /><small>Needed (at least 5 characters) when the change needs approval. Kept in the version history and the audit log.</small></label>
      </fieldset>
    </form>;
  }

  /* ---------------- list pages ---------------- */
  const moveVehicle = (i, to) => run(async () => {
    const codes = state.vehicles.map(v => v.code);
    [codes[i], codes[to]] = [codes[to], codes[i]];
    done(await request('admin', '/vehicle-catalog/categories/order', { method: 'POST', body: JSON.stringify({ codes }) }), 'Order saved');
  });
  const moveRider = (key, dir) => run(async () => {
    const codes = state.riderTypes.filter(t => !t.builtIn).map(t => t.key);
    const i = codes.indexOf(key), to = i + dir;
    [codes[i], codes[to]] = [codes[to], codes[i]];
    done(await request('admin', '/vehicle-catalog/rider-types/order', { method: 'POST', body: JSON.stringify({ codes }) }), 'Order saved');
  });
  const deleteTarget = dialog?.type === 'delete' ? dialog : null;

  return <section className="parcel-admin-card parcel-vehicle-catalog">
    <header className="parcel-vehicle-listhead"><div><h2>Vehicles</h2><p>The vehicles customers book and the vehicles riders register with. Parcel settings version {state.policyVersion}.</p></div>
      {onOpenSettings && <button type="button" className="parcel-mini" onClick={onOpenSettings}>Open parcel settings</button>}</header>
    {error && <p role="alert" className="parcel-error">{error}</p>}

    {!migrated && <div className="parcel-vehicle-help parcel-catalog-switch" role="note">
      <p><strong>Vehicles are still edited in Settings → Vehicles.</strong> Switching on vehicle records moves each vehicle and rider vehicle type into its own record with its own versions, approvals and Recycle Bin. Customers and riders notice nothing: prices and rules stay exactly the same.</p>
      {approval.isSuperAdmin ? <>
        <div className="parcel-save-row"><button type="button" className="parcel-mini" disabled={busy} onClick={() => run(async () => { const r = await request('admin', '/vehicle-catalog/switch', { method: 'POST', body: JSON.stringify({ apply: false }) }); setCheck(r.data); })}>Check first (changes nothing)</button>
          {check?.dryRun && !check.existingRecords && <button type="button" className="parcel-add-vehicle" disabled={busy} onClick={() => setDialog({ type: 'switch' })}>Switch on vehicle records</button>}</div>
        {check?.dryRun && <div role="status"><p>{check.identical ? '✓ The rebuilt settings are identical to today’s.' : 'The rebuilt settings differ.'} {check.vehicles.length} vehicle{check.vehicles.length === 1 ? '' : 's'} and {check.riderTypes.length} rider vehicle type{check.riderTypes.length === 1 ? '' : 's'} would become records.</p>
          <p><small>Vehicles: {check.vehicles.map(v => `${v.name} (${v.code}, ${STATUS[v.status] || v.status})`).join(', ') || 'none'}</small></p>
          {check.existingRecords && <p className="parcel-error">Vehicle records from an earlier switch already exist ({check.existingRecords.vehicles} vehicles, {check.existingRecords.riderTypes} rider types). Ask your developer to check them before switching on.</p>}</div>}
      </> : <p>Ask a Super Admin to switch on vehicle records.</p>}
    </div>}

    <nav className="parcel-settings-tabs" aria-label="Vehicle pages">{TABS.map(([id, title]) => <button type="button" key={id} className={tab === id ? 'active' : ''} aria-current={tab === id ? 'true' : undefined} onClick={() => setTab(id)}>{title}{id === 'changes' && state.pending.length ? ` (${state.pending.length})` : ''}</button>)}</nav>

    {tab === 'vehicles' && <section className="parcel-settings-group parcel-vehicle-settings">
      <div className="parcel-vehicle-listhead"><p className="parcel-vehicle-help">{migrated ? 'Each vehicle is saved on its own. The order here is the order customers see. Archived vehicles are kept but never shown; bring one back to edit it.' : 'Read only until vehicle records are switched on.'}</p>
        {migrated && <button type="button" className="parcel-add-vehicle" disabled={busy || state.vehicles.length >= 20} onClick={() => { setReason(''); setEditing({ kind: 'category', isNew: true, row: newVehicle() }); }}>+ Add vehicle</button>}</div>
      {!state.vehicles.length ? <p className="parcel-vehicle-empty">No vehicles yet.</p> : <div className="parcel-admin-vehicle-list">{state.vehicles.map((v, i) => {
        const row = vehicleRows[i];
        return <article key={v.code} className={'parcel-admin-vehicle-tile' + (v.status !== 'active' ? ' is-hidden' : '')} aria-label={v.name}>
          <VehiclePicture r={row || {}} />
          <div className="parcel-vehicle-tile-body">
            <div className="parcel-vehicle-tile-title"><strong>{v.name}</strong><span className={'parcel-status-pill is-' + (v.status === 'archived' ? 'hidden' : v.status)}>{STATUS[v.status] || v.status}</span>{v.builtIn && <span className="parcel-status-pill is-hidden" title="Hide or archive it; built-in vehicles cannot be deleted">Built-in</span>}</div>
            <small>{v.code}{v.version ? ` · version ${v.version}` : ''}{v.activeBookings ? ` · ${v.activeBookings} booking${v.activeBookings === 1 ? '' : 's'} under way` : ''}</small>
            <small>{(row?.riderVehicleTypes || []).length ? `Riders: ${row.riderVehicleTypes.map(k => riderOptions.find(([x]) => x === k)?.[1] || k).join(', ')}` : <span className="parcel-vehicle-warn">No rider vehicle ticked</span>}</small>
          </div>
          {migrated && <div className="parcel-vehicle-tile-actions">
            {v.status !== 'archived' && <button type="button" className="parcel-mini" disabled={busy} onClick={() => { setReason(''); setEditing({ kind: 'category', isNew: false, record: v, row: vehicleRows[i] }); }}>Edit</button>}
            <button type="button" className="parcel-mini" disabled={busy} onClick={() => setDialog({ type: 'versions', kind: 'category', code: v.code, name: v.name })}>Versions</button>
            {v.status === 'archived'
              ? <button type="button" className="parcel-mini" disabled={busy} onClick={() => run(async () => done(await request('admin', `/vehicle-catalog/categories/${encodeURIComponent(v.code)}/archive`, { method: 'POST', body: JSON.stringify({ archived: false, baseVersion: v.version }) }), 'Back from the archive'))}>Bring back</button>
              : <button type="button" className="parcel-mini" disabled={busy} onClick={() => setDialog({ type: 'archive', record: v })}>Archive</button>}
            {/* Built-in vehicles (the ones there at switch-on) can be hidden or archived, never deleted. */}
            {!v.builtIn && <button type="button" className="parcel-mini danger" disabled={busy} onClick={() => setDialog({ type: 'delete', recordType: 'vehicle_category', kindPath: 'categories', record: v, code: v.code })}>Delete</button>}
            <button type="button" className="parcel-mini parcel-mini-arrow" disabled={busy || i === 0} aria-label={`Move ${v.name} up`} title="Move up" onClick={() => moveVehicle(i, i - 1)}>↑</button>
            <button type="button" className="parcel-mini parcel-mini-arrow" disabled={busy || i === state.vehicles.length - 1} aria-label={`Move ${v.name} down`} title="Move down" onClick={() => moveVehicle(i, i + 1)}>↓</button>
          </div>}
        </article>;
      })}</div>}
    </section>}

    {tab === 'riders' && <section className="parcel-settings-group parcel-vehicle-settings">
      <div className="parcel-vehicle-listhead"><p className="parcel-vehicle-help">{migrated ? 'The vehicles riders can register with. Built-in types keep their legal rules (licence, RC, insurance); you can change their name, shop orders and registration. A type riders use cannot be deleted: close it for new riders instead.' : 'Read only until vehicle records are switched on.'}</p>
        {migrated && <button type="button" className="parcel-add-vehicle" disabled={busy || state.riderTypes.filter(t => !t.builtIn).length >= 30} onClick={() => { setReason(''); setEditing({ kind: 'rider_type', isNew: true, row: { key: '', name: '', builtIn: false, motor: true, licenceRequired: true, quickOrders: false, normalOrders: false, status: 'open', imageUrl: '', icon: '', licenceClasses: [], requiredDocuments: [], _key: crypto.randomUUID() } }); }}>+ Add rider vehicle type</button>}</div>
      <div className="parcel-admin-vehicle-list">{state.riderTypes.map(t => {
        const row = riderRows.find(r => r.key === t.key) || {};
        const closed = t.rules?.registration === 'closed';
        const added = state.riderTypes.filter(x => !x.builtIn), at = added.findIndex(x => x.key === t.key);
        return <article key={t.key} className={'parcel-admin-vehicle-tile' + (closed ? ' is-hidden' : '')} aria-label={t.name}>
          <VehiclePicture r={{ imageUrl: row.imageUrl, icon: t.builtIn ? ({ bicycle: 'bike' }[t.key] || t.key) : row.icon }} />
          <div className="parcel-vehicle-tile-body">
            <div className="parcel-vehicle-tile-title"><strong>{t.name}</strong><span className={'parcel-status-pill is-' + (closed ? 'hidden' : 'active')}>{t.builtIn ? 'Built-in' : 'Added'}{closed ? ' · closed' : ''}</span></div>
            <small>{t.key}{t.version ? ` · version ${t.version}` : ''} · {t.riders} rider{t.riders === 1 ? '' : 's'}</small>
            <small>{t.rules ? [t.rules.quickOrders && 'Quick orders', t.rules.normalOrders && 'normal orders'].filter(Boolean).join(' and ') || 'Parcels only' : ''}</small>
          </div>
          {migrated && <div className="parcel-vehicle-tile-actions">
            <button type="button" className="parcel-mini" disabled={busy} onClick={() => { setReason(''); setEditing({ kind: 'rider_type', isNew: false, record: t, row }); }}>Edit</button>
            <button type="button" className="parcel-mini" disabled={busy} onClick={() => setDialog({ type: 'versions', kind: 'rider_type', code: t.key, name: t.name })}>Versions</button>
            {!t.builtIn && <button type="button" className="parcel-mini danger" disabled={busy || t.riders > 0} title={t.riders ? 'Riders use it: close it for new riders instead' : undefined} onClick={() => setDialog({ type: 'delete', recordType: 'rider_vehicle_type', kindPath: 'rider-types', record: t, code: t.key })}>Delete</button>}
            {!t.builtIn && <><button type="button" className="parcel-mini parcel-mini-arrow" disabled={busy || at === 0} aria-label={`Move ${t.name} up`} onClick={() => moveRider(t.key, -1)}>↑</button>
              <button type="button" className="parcel-mini parcel-mini-arrow" disabled={busy || at === added.length - 1} aria-label={`Move ${t.name} down`} onClick={() => moveRider(t.key, 1)}>↓</button></>}
          </div>}
        </article>;
      })}</div>
    </section>}

    {tab === 'blocking' && <section className="parcel-settings-group">
      <h3>Document blocking: {state.blockWork ? 'ON' : 'OFF'}</h3>
      <p>{state.blockWork ? 'Riders with a missing, rejected or expired document cannot go on duty or take orders until it is fixed.' : 'Document problems only show a warning. Riders can still work.'}</p>
      <p className="parcel-vehicle-help">Before switching on, make sure riders have uploaded their documents: anyone with a problem stops getting orders at once. Only a Super Admin can change this{approval.required?.compliance_blocking_change && !approval.soleSuperAdmin ? ', and another Super Admin must approve it' : ''}.</p>
      {approval.isSuperAdmin
        ? <button type="button" className={state.blockWork ? 'parcel-mini' : 'parcel-mini danger'} disabled={busy} onClick={() => setDialog({ type: 'blocking', on: !state.blockWork })}>{state.blockWork ? 'Switch off (warn only)' : 'Switch on blocking'}</button>
        : <p>Ask a Super Admin to change this.</p>}
    </section>}

    {tab === 'changes' && <section className="parcel-settings-group">
      <h3>Waiting for approval</h3>
      <p>Changes sent for Super Admin approval. Nothing changes until one is approved; Super Admins approve them under Approvals.</p>
      {!state.pending.length ? <p>Nothing is waiting.</p> : <ul className="parcel-version-list">{state.pending.map(p => <li key={p._id}>
        <div><strong>{p.requestNo}</strong> · {OPERATION[p.operation] || p.operation} · {p.recordName || p.payload?.op?.code || ''}</div>
        <small>{String(p.status).replace(/_/g, ' ')} · {when(p.submittedAt)}{p.requestedBy ? ` · ${p.requestedBy.name || p.requestedBy.email}` : ''}</small>
        {p.reason && <small>“{p.reason}”</small>}
      </li>)}</ul>}
    </section>}

    {tab === 'history' && <History key={revision} busy={busy} run={run} onDone={done} />}

    {migrated && approval.isSuperAdmin && <details className="parcel-settings-advanced"><summary>Switch back (rollback)</summary>
      <p>Vehicles go back to being edited in Settings → Vehicles. Customers and riders notice nothing. The records stay and can be switched on again.</p>
      <button type="button" className="parcel-mini danger" disabled={busy} onClick={() => setDialog({ type: 'switchBack' })}>Switch back to Settings</button>
    </details>}

    {dialog?.type === 'versions' && <Dialog title={`Versions · ${dialog.name}`} onClose={() => setDialog(null)} busy={busy}>
      <Versions kind={dialog.kind} code={dialog.code} busy={busy} run={run} onDone={done} />
    </Dialog>}
    {dialog?.type === 'archive' && <ReasonDialog title={`Archive ${dialog.record.name}?`} minReason={0} busy={busy} confirmLabel="Archive"
      message="Customers stop seeing it at once. Bookings already made are not affected. You can bring it back later (it comes back hidden)." onClose={() => setDialog(null)}
      onConfirm={why => run(async () => done(await request('admin', `/vehicle-catalog/categories/${encodeURIComponent(dialog.record.code)}/archive`, { method: 'POST', body: JSON.stringify({ reason: why, baseVersion: dialog.record.version }) }), 'Archived'))} />}
    {dialog?.type === 'blocking' && <ReasonDialog title={dialog.on ? 'Switch on document blocking?' : 'Switch off document blocking?'} danger={dialog.on} busy={busy} confirmLabel={dialog.on ? 'Switch on' : 'Switch off'}
      message={dialog.on ? 'Riders with a missing, rejected or expired document stop getting orders at once.' : 'Document problems will only warn again.'} onClose={() => setDialog(null)}
      onConfirm={why => run(async () => done(await request('admin', '/vehicle-catalog/compliance-blocking', { method: 'POST', body: JSON.stringify({ on: dialog.on, reason: why }) }), 'Saved'))} />}
    {dialog?.type === 'switch' && <ReasonDialog title="Switch on vehicle records?" minReason={0} busy={busy} confirmLabel="Switch on"
      message="Each vehicle and rider vehicle type becomes its own record. Prices and rules stay the same; you can switch back at any time." onClose={() => setDialog(null)}
      onConfirm={why => run(async () => { const r = await request('admin', '/vehicle-catalog/switch', { method: 'POST', body: JSON.stringify({ apply: true, reason: why }) }); setCheck(null); done(r, 'Vehicle records are switched on'); })} />}
    {dialog?.type === 'switchBack' && <ReasonDialog title="Switch back to Settings?" danger busy={busy} confirmLabel="Switch back" onClose={() => setDialog(null)}
      message="Vehicles will be edited in Settings → Vehicles again."
      onConfirm={why => run(async () => done(await request('admin', '/vehicle-catalog/switch-back', { method: 'POST', body: JSON.stringify({ reason: why }) }), 'Switched back'))} />}
    <DeleteRequestModal open={Boolean(deleteTarget)} recordType={deleteTarget?.recordType} recordId={deleteTarget?.record?._id} recordLabel={deleteTarget ? `${deleteTarget.record.name} (${deleteTarget.code})` : ''} moduleKey="parcels"
      onClose={() => setDialog(null)} onRequested={() => reload()}
      onDirectDelete={async ({ reason: why, confirmText }) => { const r = await request('admin', `/vehicle-catalog/${deleteTarget.kindPath}/${encodeURIComponent(deleteTarget.code)}`, { method: 'DELETE', body: JSON.stringify({ reason: why, confirmText }) }); ui.notify(resultMessage(r, 'Moved to the Recycle Bin')); reload(); }} />
  </section>;
}
