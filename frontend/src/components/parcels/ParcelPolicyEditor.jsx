import React, { useState } from 'react';
import ParcelLocationPicker from './ParcelLocationPicker';
import { validParcelLocation } from './parcelApi';
import ParcelVehicleSettings, { RIDER_VEHICLE_TYPES, VEHICLE_STATUSES, vehicleStatus, vehicleMoney, vehicleWaitFields, PICTURE_RIDER_TYPES } from './ParcelVehicleSettings';
// Kept here too for older imports.
import RiderVehicleTypeSettings, { riderTypesFromConfig, riderTypesToConfig, riderTypeOptions } from './RiderVehicleTypeSettings';
export { RIDER_VEHICLE_TYPES, VEHICLE_STATUSES, vehicleStatus, PICTURE_RIDER_TYPES };
import useUrlState from '../../utils/useUrlState';
import { vehicleExtrasToConfig } from './VehicleCategoryExtras';
import ComplianceSettings, { complianceFromConfig, complianceToConfig } from './ComplianceSettings';
import ProofSettings, { proofFromConfig, proofToConfig } from './ProofSettings';
import DateTimeInput from '../DateTimeInput';
import BookingFormSettings, { bookingFormFromConfig, bookingFormToConfig } from './BookingFormSettings';
const fieldGroups = [
  {
    title: 'Customer delivery charges', fields: [
      ['basePaise', 'Starting delivery fee (₹)', 'The fixed charge for every delivery. Covers the included kilometres below.'],
      ['includedKm', 'Kilometres included in the starting fee', 'Example: 3 means the first 3 km cost only the starting fee. 0 = distance is charged from the first metre.'],
      ['perKmPaise', 'Charge per km after the last slab (₹)', 'Used beyond the last distance slab (or for the whole distance if you add no slabs).'],
      ['handlingFeePaise', 'Handling fee per booking (₹)', 'A fixed Bulkimart fee added to every booking. 0 for none.'],
      ['minimumPaise', 'Lowest delivery fee (₹)', 'The customer pays at least this amount.'],
      ['maximumPaise', 'Highest delivery fee (₹)', 'Bookings above this amount are not accepted.'],
      ['taxRateBps', 'Tax included in the fee (%)', 'Enter 0 for your local test. Enter 18 for 18%.'],
    ]
  },
  {
    title: 'Driver earnings', fields: [
      ['driverBasePaise', 'Starting driver earning (₹)', 'The fixed amount the driver earns for a completed delivery, covering the included kilometres.'],
      ['driverPerKmPaise', 'Driver earning per km after the last slab (₹)', 'Used beyond the last distance slab (or for the whole distance if you add no slabs).'],
    ]
  },
  {
    title: 'Parcel limits', fields: [
      ['maxWeightKg', 'Heaviest parcel we accept (kg)', 'Example: 5 allows parcels weighing up to 5 kg.'],
      ['maxDimensionCm', 'Longest parcel side allowed (cm)', 'Each side of the parcel must fit within this limit.'],
      ['maxRouteKm', 'Longest delivery distance (km)', 'Bookings beyond this route distance are not accepted.'],
    ]
  },
];
const matchingFields = [
  ['assignmentRadiusKm', 'Look for drivers within (km)', 'How far from the pickup we look for an available driver.'],
  ['quoteSeconds', 'Keep the quoted price valid for (minutes)', 'The customer must confirm within this time, then request a new price.'],
  ['acceptanceSeconds', 'Time to accept each broadcast (minutes)', 'All eligible nearby drivers receive the offer. The first driver to accept gets the parcel.'],
  ['maxAttempts', 'Maximum offer rounds', 'If nobody accepts, broadcast again to eligible drivers who have not rejected. After these rounds, an admin needs to assign a driver.'],
  ['adminQueueSeconds', 'Cancel automatically if no driver is assigned within (minutes)', 'After the offer rounds, a booking waits for an admin to assign a driver. If nobody is assigned in this time, it is cancelled and any payment goes back to the customer’s wallet. Use 5 to 1440 minutes, or 0 to turn this off.'],
  ['locationMaxAgeSeconds', 'Driver location must be updated within (minutes)', 'Only drivers with a recent location update receive offers. For example, 5 means within the last 5 minutes.'],
];
const numericFields = [...fieldGroups.flatMap(group => group.fields), ...matchingFields];
const optionalFields = ['includedKm', 'handlingFeePaise'];
// Rupees on screen, paise in the policy.
const toRupees = p => p == null || p === '' ? '' : p / 100;
const toPaise = r => r === '' || r == null ? r : Math.round(Number(r) * 100);
const slabsFromConfig = config => (config?.distanceSlabs || []).map(s => ({ upToKm: s.upToKm, perKm: toRupees(s.perKmPaise), driverPerKm: toRupees(s.driverPerKmPaise), _key: crypto.randomUUID() }));
const tiersFromConfig = config => (config?.weightTiers || []).map(t => ({ aboveKg: t.aboveKg, surcharge: toRupees(t.surchargePaise), driverShare: toRupees(t.driverPaise), _key: crypto.randomUUID() }));
export const vehiclesFromConfig = config => (config?.vehicles || []).map(v => ({ ...v, ...Object.fromEntries(vehicleMoney.filter(([, , money]) => money !== false).map(([k]) => [k, toRupees(v[k])])), ...Object.fromEntries(vehicleWaitFields.map(([k, , money]) => [k, v[k] == null ? '' : money === false ? v[k] : toRupees(v[k])])), length: v.dimensionsCm?.[0] ?? '', width: v.dimensionsCm?.[1] ?? '', height: v.dimensionsCm?.[2] ?? '', _key: crypto.randomUUID() }));
export const vehicleToConfig = v => ({ id: String(v.id || '').trim().toLowerCase(), name: v.name, ...(v.icon ? { icon: v.icon } : {}), description: v.description || '', status: vehicleStatus(v), enabled: vehicleStatus(v) !== 'hidden', riderVehicleTypes: v.riderVehicleTypes || [], maxWeightKg: Number(v.maxWeightKg), dimensionsCm: [v.length, v.width, v.height].map(Number), includedKm: v.includedKm === '' || v.includedKm == null ? 0 : Number(v.includedKm), ...Object.fromEntries(vehicleMoney.filter(([, , money]) => money !== false).map(([k]) => [k, toPaise(v[k])])),
  ...Object.fromEntries(vehicleWaitFields.filter(([k]) => v[k] !== '' && v[k] != null).map(([k, , money]) => [k, money === false ? Math.round(Number(v[k])) : toPaise(v[k])])), ...vehicleExtrasToConfig(v) });
// Waiting, cancellation (dry run) and parking charges; rider cancellation rules. Suggested values are filled in
// but nothing applies until "Turn on" is ticked. Rupees on screen, paise in the policy.
const CHARGE_DEFAULTS = { enabled: false, arrivalRadiusMetres: 200, freeWaitMinutes: 5, waitPerMinutePaise: 200, waitCapPaise: 6000, dryRunFeePaise: 3000, driverShareBps: 8000, parkingEnabled: true, parkingAutoApprovePaise: 5000, parkingMaxPaise: 50000 };
const RIDER_RULE_DEFAULTS = { enabled: false, strikeWindowDays: 7, warnAt: 3, suspendDayAt: 5, suspendWeekAt: 8, reviewAt: 10, fraudWatchMinutes: 60, fraudDropRadiusMetres: 300 };
const chargeFields = [
  ['arrivalRadiusMetres', 'Rider must be within (metres) to count as reached', 'Charges start only when the rider taps Reached this close to the pickup or drop point (checked by GPS).', 1],
  ['freeWaitMinutes', 'Free waiting time (minutes)', 'Waiting at the pickup or drop point is free for this long. Each vehicle can have its own value.', 1],
  ['waitPerMinutePaise', 'Waiting charge per minute after that (₹)', 'Added to the customer bill for each full minute after the free time.', 100],
  ['waitCapPaise', 'Highest waiting charge per stop (₹)', 'Waiting never costs more than this at one stop.', 100],
  ['dryRunFeePaise', 'Cancellation (dry run) fee (₹)', 'Charged when the customer cancels after the rider reached the pickup, or is not there. Never more than the fare.', 100],
  ['driverShareBps', 'Rider gets (% of waiting and cancellation charges)', '80 = the rider gets 80%, Bulkimart keeps 20%. Parking always goes fully to the rider.', 100],
  ['parkingAutoApprovePaise', 'Parking added without asking, up to (₹)', 'Parking up to this amount (with a receipt photo) is added at once. More needs the customer to approve it.', 100],
  ['parkingMaxPaise', 'Highest parking charge (₹)', 'Riders cannot add more than this. Above it they must ask support.', 100],
];
const riderRuleFields = [
  ['strikeWindowDays', 'Count cancellations over the last (days)', 'Only cancellations in this period count towards a warning or suspension.'],
  ['warnAt', 'Warning after (cancellations)', 'The rider gets a warning notification.'],
  ['suspendDayAt', '24-hour suspension after (cancellations)', 'The rider cannot go on duty for 24 hours.'],
  ['suspendWeekAt', '7-day suspension after (cancellations)', 'The rider cannot go on duty for 7 days.'],
  ['reviewAt', 'Ask an admin to review after (cancellations)', 'The rider is listed under Rider cancellations for you to decide (for example a permanent suspension).'],
  ['fraudWatchMinutes', 'Watch the rider after a cancellation for (minutes)', 'If the rider goes to the drop point in this time, the booking is flagged as a possible off-app deal.'],
  ['fraudDropRadiusMetres', 'Counts as going to the drop point within (metres)', 'How close to the drop point the rider must go to be flagged.'],
];
export const chargesFromConfig = config => { const c = { ...CHARGE_DEFAULTS, ...(config?.charges || {}) }; return Object.fromEntries(Object.entries(c).map(([k, v]) => { const scale = chargeFields.find(f => f[0] === k)?.[3] || 1; return [k, typeof v === 'number' ? v / scale : v]; })); };
const chargesToConfig = c => Object.fromEntries(Object.entries(c).map(([k, v]) => { const scale = chargeFields.find(f => f[0] === k)?.[3] || 1; return [k, typeof v === 'boolean' ? v : v === '' || v == null ? undefined : Math.round(Number(v) * scale)]; }));
const riderRulesToConfig = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'boolean' ? v : v === '' || v == null ? undefined : Math.round(Number(v))]));
// Settings are one form shown a section at a time; Save still sends every section.
const SECTIONS = [['charges', 'Charges'], ['vehicles', 'Vehicles'], ['riderTypes', 'Rider vehicle types'], ['compliance', 'Compliance'], ['checks', 'Pickup & delivery checks'], ['form', 'Booking form'], ['areas', 'Service areas'], ['matching', 'Driver matching'], ['waiting', 'Waiting & cancellations'], ['rules', 'Payment & rules']];
const minuteFields = ['quoteSeconds', 'acceptanceSeconds', 'locationMaxAgeSeconds', 'adminQueueSeconds'];
const matchingDefaults = { quoteSeconds: 300, acceptanceSeconds: 120, maxAttempts: 3, locationMaxAgeSeconds: 300, assignmentRadiusKm: 5, adminQueueSeconds: 1800 };
const listFields = [['categories', 'Parcel types we deliver'], ['prohibitedItems', 'Items we do not deliver'], ['payDriverCategories', 'Parcel types eligible for cash payment']];
const fieldScale = key => key.endsWith('Paise') || key === 'taxRateBps' ? 100 : minuteFields.includes(key) ? 60 : 1;
const displayConfig = config => ({ ...config, ...Object.fromEntries(numericFields.filter(([key]) => fieldScale(key) !== 1 && config?.[key] != null).map(([key]) => [key, config[key] / fieldScale(key)])) });
const list = value => value.split('\n').map(s => s.trim()).filter(Boolean);
// The editor is rebuilt after every save (one per settings version). This lets the new editor say "Saved"
// next to the button.
let savedFromVersion = null;
export default function ParcelPolicyEditor({ value, onSave, busy, onOpenVehicles }) {
  // With vehicle records switched on, vehicles and rider vehicle types are managed on the Vehicles page; a save
  // here keeps whatever the records say.
  const recordsOn = value?.catalogSource === 'records';
  const sections = recordsOn ? SECTIONS.filter(([id]) => id !== 'vehicles' && id !== 'riderTypes') : SECTIONS;
  const [error, setError] = useState('');
  const [c, setC] = useState(() => ({ ...displayConfig({ ...matchingDefaults, ...value?.config }), areas: (value?.config?.areas || []).map(a => ({ ...a, _locationKey: crypto.randomUUID() })) })), [lists, setLists] = useState(Object.fromEntries(listFields.map(([k]) => [k, (value?.config?.[k] || []).join('\n')])));
  const [boost, setBoost] = useState(() => ({ enabled: value?.config?.boostEnabled === true, options: (value?.config?.boostOptionsPaise || [2000, 3000, 5000, 8000, 10000]).map(p => p / 100).join(', '), sharePct: (value?.config?.boostDriverShareBps ?? 10000) / 100, max: (value?.config?.maxBoostPaise ?? 20000) / 100, after: value?.config?.boostAfterSeconds ?? 60 }));
  const [slabs, setSlabs] = useState(() => slabsFromConfig(value?.config)), [tiers, setTiers] = useState(() => tiersFromConfig(value?.config));
  const [vehicles, setVehicles] = useState(() => vehiclesFromConfig(value?.config)), [customerCancel, setCustomerCancel] = useState(value?.config?.customerCancel || 'instant_before_assignment');
  const [compliance, setCompliance] = useState(() => complianceFromConfig(value?.config));
  const [riderTypes, setRiderTypes] = useState(() => riderTypesFromConfig(value?.config));
  const riderOptions = riderTypeOptions(riderTypes);
  const [proof, setProof] = useState(() => proofFromConfig(value?.config));
  const [formRows, setFormRows] = useState(() => bookingFormFromConfig(value?.config));
  const [charges, setCharges] = useState(() => chargesFromConfig(value?.config)), [riderRules, setRiderRules] = useState(() => ({ ...RIDER_RULE_DEFAULTS, ...(value?.config?.riderRules || {}) }));
  const charge = (k, v) => setCharges(old => ({ ...old, [k]: v })), rule = (k, v) => setRiderRules(old => ({ ...old, [k]: v }));
  // The open settings tab is in the URL (?section=vehicles): it survives both a page refresh and the
  // editor being rebuilt after a save.
  const [section, setSection] = useUrlState('section', 'charges', sections.map(([id]) => id));
  // Shown only when this editor replaced the one that saved (its version is newer).
  const [justSaved] = useState(() => { const saved = savedFromVersion != null && (value?.version || 0) > savedFromVersion; savedFromVersion = null; return saved; });
  const set = (k, v) => setC(old => ({ ...old, [k]: v }));
  const slab = (i, k, v) => setSlabs(rows => rows.map((r, n) => n === i ? { ...r, [k]: v } : r));
  const tier = (i, k, v) => setTiers(rows => rows.map((r, n) => n === i ? { ...r, [k]: v } : r));
  const num = v => v === '' ? '' : Number(v);
  const area = (index, k, v) => set('areas', (c.areas || []).map((a, i) => i === index ? { ...a, [k]: v } : a));
  const renderNumber = ([k, title, help]) => <label key={k}>{title}<input name={k} required={!optionalFields.includes(k)} type="number" step={minuteFields.includes(k) ? 'any' : fieldScale(k) !== 1 || ['maxWeightKg', 'maxDimensionCm', 'maxRouteKm', 'assignmentRadiusKm', 'includedKm'].includes(k) ? '0.01' : '1'} min={k === 'quoteSeconds' || k === 'locationMaxAgeSeconds' ? 0.5 : k === 'acceptanceSeconds' ? 0.25 : k === 'maxAttempts' ? 1 : 0} max={k === 'taxRateBps' ? 100 : k === 'quoteSeconds' || k === 'locationMaxAgeSeconds' ? 60 : k === 'acceptanceSeconds' ? 10 : k === 'maxAttempts' ? 20 : k === 'adminQueueSeconds' ? 1440 : undefined} value={c[k] ?? ''} onChange={e => set(k, e.target.value === '' ? '' : Number(e.target.value))} /><small>{help}</small></label>;
  return <form className="parcel-card" onInvalidCapture={e => { const sec = e.target.closest?.('[data-section]')?.dataset.section; if (sec && sec !== section) setSection(sec); }} onSubmit={e => { e.preventDefault(); if ((c.areas || []).some(a => !validParcelLocation(a))) { setSection('areas'); setError('Select the centre of each service area using address search or current location.'); return; } setError(''); savedFromVersion = value?.version || 0; onSave({ ...c, ...Object.fromEntries(numericFields.filter(([key]) => fieldScale(key) !== 1).map(([key]) => [key, c[key] === '' || c[key] == null ? c[key] : Math.round(Number(c[key]) * fieldScale(key))])), areas: c.areas?.map(({ _locationKey, ...a }) => a), includedKm: c.includedKm === '' || c.includedKm == null ? 0 : Number(c.includedKm), handlingFeePaise: c.handlingFeePaise === '' || c.handlingFeePaise == null ? 0 : Math.round(Number(c.handlingFeePaise) * 100), distanceSlabs: slabs.map(r => ({ upToKm: Number(r.upToKm), perKmPaise: toPaise(r.perKm), driverPerKmPaise: toPaise(r.driverPerKm) })), boostEnabled: boost.enabled, boostOptionsPaise: boost.options.split(',').map(v => v.trim()).filter(Boolean).map(v => Math.round(Number(v) * 100)), boostDriverShareBps: Math.round(Number(boost.sharePct) * 100), maxBoostPaise: Math.round(Number(boost.max) * 100), boostAfterSeconds: boost.after === '' ? 0 : Math.round(Number(boost.after)), weightTiers: tiers.map(r => ({ aboveKg: Number(r.aboveKg), surchargePaise: toPaise(r.surcharge), driverPaise: toPaise(r.driverShare === '' ? 0 : r.driverShare) })), ...Object.fromEntries(listFields.map(([k]) => [k, list(lists[k])])), vehicles: vehicles.map(v => vehicleToConfig({ ...v, allowedCategories: (v.allowedCategories || []).filter(x => list(lists.categories || '').includes(x)), areaNames: (v.areaNames || []).filter(x => (c.areas || []).some(a => a.name === x)) })), compliance: complianceToConfig(compliance), riderVehicleTypes: riderTypesToConfig(riderTypes), proof: proofToConfig(proof), bookingForm: bookingFormToConfig(formRows, Boolean(value?.config?.bookingForm)), customerCancel, charges: chargesToConfig(charges), riderRules: riderRulesToConfig(riderRules), maxActiveTasks: 1, taxTreatment: 'inclusive', surcharges: tiers.length ? 'weight' : 'none', cancellationMode: 'admin_review', failureMode: 'admin_review', cashCollectionPoint: c.cashCollectionPoint || 'delivery', partialCash: false, payDriverEnabled: c.payDriverEnabled === true }); }}>
    <h2>Parcel pricing and driver settings · version {value?.version || 0}</h2><p>Set delivery charges, service areas and driver matching rules. Enter amounts in rupees: 100 means ₹100. Taxes are included in the delivery fee.</p><p>Customer fee = starting fee (covers the included km) + each distance slab × its rate + any weight surcharge + handling fee, with the minimum fee applied. Quotes above the maximum are rejected. Driver earning = starting driver earning + each slab × its driver rate + the weight tier's driver share. Distance charges round up to the nearest paisa. Earnings are recorded after confirmed delivery and remain held for finance review.</p>
    {error && <p role="alert" className="parcel-error">{error}</p>}
    {recordsOn && <p className="parcel-vehicle-help" role="note"><strong>Vehicles and rider vehicle types are managed on the Vehicles page.</strong> Saving here never changes them. {onOpenVehicles && <button type="button" className="parcel-mini" onClick={onOpenVehicles}>Open Vehicles</button>}</p>}
    <p className="parcel-vehicle-help" role="note">Changes to prices, driver earnings, who can carry what, or documents may need Super Admin approval. Then nothing changes until it is approved, and your Policy note is the reason the approver sees.</p>
    <label>Policy note<input name="approvalReference" placeholder="e.g. Local parcel delivery test" aria-describedby="parcel-policy-note-help" required value={c.approvalReference || ''} maxLength={500} onChange={e => set('approvalReference', e.target.value)} /><small id="parcel-policy-note-help">Briefly explain why you are saving these settings. No special code is needed. This note is kept in the change history.</small></label><label>Start using these settings from<DateTimeInput aria-label="Start using these settings from" required value={c.effectiveAt ? new Date(new Date(c.effectiveAt).getTime() - new Date(c.effectiveAt).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''} onChange={e => set('effectiveAt', e.target.value ? new Date(e.target.value).toISOString() : '')} /></label>
    <nav className="parcel-settings-tabs" aria-label="Settings sections">{sections.map(([id, title]) => <button type="button" key={id} className={section === id ? 'active' : ''} aria-current={section === id ? 'true' : undefined} onClick={() => setSection(id)}>{title}</button>)}</nav>
    <div data-section="charges" hidden={section !== 'charges'}>
      {vehicles.length > 0 && <p className="parcel-vehicle-help" role="note"><strong>You have vehicles set up, so each vehicle's own fare, driver earning, capacity and size are used instead of:</strong> starting fee, km included, charge per km, lowest fee, driver earnings, distance slabs, weight surcharge, and heaviest parcel / longest side. Still used for every booking: <strong>handling fee, highest delivery fee, tax and longest delivery distance</strong>. The rest only applies if you remove all vehicles (the single "Doorstep delivery" service).</p>}
      {fieldGroups.map(group => <fieldset key={group.title} className="parcel-settings-group"><legend>{group.title}</legend><div className="parcel-grid">{group.fields.map(renderNumber)}</div></fieldset>)}
      <fieldset className="parcel-settings-group"><legend>Distance slabs</legend><p>Each slab runs from the end of the previous one (or the included kilometres) up to its end distance. Example: included 3 km, then a slab up to 10 km at ₹10 (driver ₹8), then the rate after the last slab (₹8, driver ₹6) for longer trips.</p>
        {slabs.length > 0 ? <div className="parcel-rows" role="table" aria-label="Distance slabs">
          <div className="parcel-rows-head" role="row"><span>#</span><span>From</span><span>Up to (km)</span><span>Customer ₹ / km</span><span>Driver ₹ / km</span><span /></div>
          {slabs.map((r, i) => <div className="parcel-rows-row" role="row" key={r._key}><span className="parcel-rows-num">{i + 1}</span><span className="parcel-rows-from">{i === 0 ? (Number(c.includedKm) || 0) : (slabs[i - 1].upToKm || '…')} km</span>
            <input aria-label={`Slab ${i + 1} ends at (km)`} type="number" required min="0.01" step="0.01" value={r.upToKm} placeholder="10" onChange={e => slab(i, 'upToKm', num(e.target.value))} />
            <input aria-label={`Slab ${i + 1} customer charge per km (₹)`} type="number" required min="0" step="0.01" value={r.perKm} placeholder="10" onChange={e => slab(i, 'perKm', num(e.target.value))} />
            <input aria-label={`Slab ${i + 1} driver earning per km (₹)`} type="number" required min="0" step="0.01" value={r.driverPerKm} placeholder="8" onChange={e => slab(i, 'driverPerKm', num(e.target.value))} />
            <button type="button" className="parcel-mini danger" aria-label={`Remove slab ${i + 1}`} title="Remove" onClick={() => setSlabs(rows => rows.filter((_, n) => n !== i))}>✕</button></div>)}
        </div> : <p className="parcel-rows-empty">No slabs: the rate after the last slab is used for the whole distance.</p>}
        <button type="button" className="parcel-add-row" disabled={slabs.length >= 20} onClick={() => setSlabs(rows => [...rows, { upToKm: '', perKm: '', driverPerKm: '', _key: crypto.randomUUID() }])}>+ Add distance slab</button></fieldset>
      <fieldset className="parcel-settings-group"><legend>Weight surcharge</legend><p>A parcel heavier than a tier's weight pays that tier's surcharge (the highest matching tier applies). Part of it can go to the driver.</p>
        {tiers.length > 0 ? <div className="parcel-rows is-tiers" role="table" aria-label="Weight surcharge tiers">
          <div className="parcel-rows-head" role="row"><span>#</span><span>Heavier than (kg)</span><span>Surcharge ₹</span><span>Driver share ₹</span><span /></div>
          {tiers.map((r, i) => <div className="parcel-rows-row" role="row" key={r._key}><span className="parcel-rows-num">{i + 1}</span>
            <input aria-label={`Tier ${i + 1} heavier than (kg)`} type="number" required min="0" step="0.01" value={r.aboveKg} placeholder="10" onChange={e => tier(i, 'aboveKg', num(e.target.value))} />
            <input aria-label={`Tier ${i + 1} surcharge (₹)`} type="number" required min="0" step="0.01" value={r.surcharge} placeholder="30" onChange={e => tier(i, 'surcharge', num(e.target.value))} />
            <input aria-label={`Tier ${i + 1} driver share (₹)`} type="number" min="0" step="0.01" value={r.driverShare} onChange={e => tier(i, 'driverShare', num(e.target.value))} />
            <button type="button" className="parcel-mini danger" aria-label={`Remove tier ${i + 1}`} title="Remove" onClick={() => setTiers(rows => rows.filter((_, n) => n !== i))}>✕</button></div>)}
        </div> : <p className="parcel-rows-empty">No weight surcharge: every parcel pays the same.</p>}
        <button type="button" className="parcel-add-row" disabled={tiers.length >= 20} onClick={() => setTiers(rows => [...rows, { aboveKg: '', surcharge: '', driverShare: 0, _key: crypto.randomUUID() }])}>+ Add weight tier</button></fieldset>
      <fieldset className="parcel-settings-group"><legend>Fare boost (when no driver accepts)</legend><p>While nobody has accepted a cash booking, the customer can add one of these amounts to the fare. The new fare goes to nearby drivers straight away, including drivers who declined the lower fare. Cash bookings add the boost to the cash due; online-paid bookings pay it from the customer's Bulkimart wallet (they can top it up with Razorpay first).</p>
        <label><input type="checkbox" checked={boost.enabled} onChange={e => setBoost(b => ({ ...b, enabled: e.target.checked }))} />Let customers add to the fare</label>
        <div className="parcel-grid"><label>Boost amounts (₹, comma separated)<input value={boost.options} disabled={!boost.enabled} onChange={e => setBoost(b => ({ ...b, options: e.target.value }))} placeholder="20, 30, 50, 80, 100" /><small>Up to 8 amounts, shown as buttons to the customer.</small></label>
          <label>Driver gets (% of each boost)<input type="number" min="0" max="100" step="0.01" value={boost.sharePct} disabled={!boost.enabled} onChange={e => setBoost(b => ({ ...b, sharePct: e.target.value }))} /><small>100 = the whole boost goes to the driver.</small></label>
          <label>Maximum total boost per booking (₹)<input type="number" min="0" step="0.01" value={boost.max} disabled={!boost.enabled} onChange={e => setBoost(b => ({ ...b, max: e.target.value }))} /><small>Customers cannot add more than this in total.</small></label>
          <label>Show the boost option after (seconds)<input type="number" min="0" max="3600" step="1" value={boost.after} disabled={!boost.enabled} onChange={e => setBoost(b => ({ ...b, after: e.target.value }))} /><small>How long nearby drivers get to accept before the customer is offered a boost. Counted again after each boost. 0 = offer it straight away.</small></label></div></fieldset>
    </div>
    {!recordsOn && <><div data-section="vehicles" hidden={section !== 'vehicles'}>
      <ParcelVehicleSettings riderTypes={riderOptions} vehicles={vehicles} setVehicles={setVehicles} charges={charges} categories={list(lists.categories || '')} areas={c.areas || []} compliance={compliance} maxRouteKm={c.maxRouteKm} busy={busy} />
    </div>
    <div data-section="riderTypes" hidden={section !== 'riderTypes'}>
      <RiderVehicleTypeSettings rows={riderTypes} setRows={setRiderTypes} compliance={compliance} busy={busy}
        usedBy={t => vehicles.filter(v => (v.riderVehicleTypes || []).includes(t.builtIn ? t.key : String(t.key || '').trim().toLowerCase())).map(v => v.name || v.id)} />
    </div></>}
    <div data-section="compliance" hidden={section !== 'compliance'}>
      <ComplianceSettings value={compliance} onChange={setCompliance} />
    </div>
    <div data-section="checks" hidden={section !== 'checks'}>
      <ProofSettings value={proof} onChange={setProof} />
    </div>
    <div data-section="form" hidden={section !== 'form'}>
      <BookingFormSettings rows={formRows} setRows={setFormRows} hasVehicles={(value?.config?.vehicles || []).length > 0 || vehicles.length > 0} />
    </div>
    <div data-section="areas" hidden={section !== 'areas'}>
      <h3>Where we deliver</h3><p role="status">Saved coverage · version {value?.version || 0}: {(value?.config?.areas || []).map(a => a.name + ": " + a.pincodes.join(", ")).join("; ") || "No areas saved"}. New or edited areas are inactive until you choose Save parcel settings.</p><p>Each pickup and drop needs an approved pincode and a pin inside that area's coverage circle. An area name such as Indore does not approve the whole city. Search or move the centre pin, confirm it, and set the radius below. Changes take effect only after saving parcel settings.</p>{(c.areas || []).map((a, i) => <fieldset key={a._locationKey}><legend>Area {i + 1}</legend><label>Area name<input required value={a.name || ''} onChange={e => area(i, 'name', e.target.value)} /></label><label>Pincodes (comma separated)<input required value={(a.pincodes || []).join(',')} onChange={e => area(i, 'pincodes', e.target.value.split(',').map(v => v.trim()))} /></label><ParcelLocationPicker mode="admin" confirmLocation showMap areaMode radiusKm={a.radiusKm} idPrefix={"parcel-area-" + a._locationKey} value={a} initialQuery={a.name || ''} label="Find the centre of this service area" onChange={point => setC(old => ({ ...old, areas: old.areas.map((entry, index) => index === i ? { ...entry, lat: point.lat, lng: point.lng } : entry) }))} /><div className="parcel-grid">{[['radiusKm', 'Radius (km)']].map(([k, title]) => <label key={k}>{title}<input type="number" required min="0" max="100" step="any" value={a[k] ?? ''} onChange={e => area(i, k, e.target.value === '' ? '' : Number(e.target.value))} /></label>)}</div><button type="button" onClick={() => set('areas', c.areas.filter((_, n) => n !== i))}>Remove area</button></fieldset>)}<button type="button" onClick={() => set('areas', [...(c.areas || []), { name: '', pincodes: [], _locationKey: crypto.randomUUID() }])}>Add service area</button>
    </div>
    <div data-section="matching" hidden={section !== 'matching'}>
      <details className="parcel-settings-advanced" open><summary>Driver matching and time limits</summary><p>These settings are filled in for you. The suggested starting values are a 5-minute price, 2 minutes to accept an offer, and a driver location updated within the last 5 minutes.</p><div className="parcel-grid">{matchingFields.map(renderNumber)}</div></details>
    </div>
    <div data-section="waiting" hidden={section !== 'waiting'}>
      <fieldset className="parcel-settings-group"><legend>Waiting, cancellation and parking charges</legend>
        <p>When the rider taps Reached within the distance below (checked by GPS), a free waiting time starts. After it, each minute adds a waiting charge. If the customer cancels after the rider reached the pickup, or is not there after the free time, the customer pays the cancellation (dry run) fee plus waiting. Riders can add parking with a receipt photo; it goes fully to the rider.</p>
        <p>On a cash booking the charges are collected with the cash fare. Otherwise they are taken from the customer's Bulkimart wallet, or kept from the refund when a paid booking is cancelled. A customer who still owes charges must pay them before booking again. New settings apply to bookings made after you save.</p>
        <label className="parcel-check"><input type="checkbox" checked={charges.enabled === true} onChange={e => charge('enabled', e.target.checked)} />Turn on waiting and cancellation charges</label>
        <label className="parcel-check"><input type="checkbox" checked={charges.parkingEnabled !== false} disabled={!charges.enabled} onChange={e => charge('parkingEnabled', e.target.checked)} />Let riders add parking charges (with a receipt photo)</label>
        <div className="parcel-grid">{chargeFields.map(([k, title, help, scale]) => <label key={k}>{title}<input type="number" min="0" step={scale === 100 ? '0.01' : '1'} required={charges.enabled === true} disabled={!charges.enabled} value={charges[k] ?? ''} onChange={e => charge(k, e.target.value === '' ? '' : Number(e.target.value))} /><small>{help}</small></label>)}</div>
      </fieldset>
      <fieldset className="parcel-settings-group"><legend>Riders who cancel</legend>
        <p>Riders can cancel a parcel only before pickup, with a reason. A breakdown, a banned item or a parcel too big for the vehicle is excused with a photo; an accident or a wrong address is checked by you; "the sender asked me to cancel" does not count but the booking is watched for an off-app deal. Any other cancellation counts: it lowers the rider's rating (like a 1-star rating) and leads to the steps below. The booking goes to other riders at once.</p>
        <p>After any cancellation with a rider involved, the rider is watched for a while. If they go to the drop point, or the same sender and rider cancel together again, the booking is flagged and both accounts are put on hold until you decide under "Possible off-app deals".</p>
        <label className="parcel-check"><input type="checkbox" checked={riderRules.enabled === true} onChange={e => rule('enabled', e.target.checked)} />Turn on rider cancellations, warnings and suspensions</label>
        <div className="parcel-grid">{riderRuleFields.map(([k, title, help]) => <label key={k}>{title}<input type="number" min="1" step="1" required={riderRules.enabled === true} disabled={!riderRules.enabled} value={riderRules[k] ?? ''} onChange={e => rule(k, e.target.value === '' ? '' : Number(e.target.value))} /><small>{help}</small></label>)}</div>
      </fieldset>
    </div>
    <div data-section="rules" hidden={section !== 'rules'}>
      <fieldset className="parcel-settings-group"><legend>Customer cancellation</legend>
        <label className="parcel-check"><input type="radio" name="customerCancel" checked={customerCancel === 'instant_before_assignment'} onChange={() => setCustomerCancel('instant_before_assignment')} />Cancel instantly until a driver accepts (a paid fare is refunded to the Bulkimart wallet at once). After a driver accepts, an admin reviews the request.</label>
        <label className="parcel-check"><input type="radio" name="customerCancel" checked={customerCancel === 'admin_review'} onChange={() => setCustomerCancel('admin_review')} />An admin reviews every cancellation request.</label></fieldset>
      {listFields.map(([k, title]) => <label key={k}>{title} (one per line)<textarea required value={lists[k]} onChange={e => setLists({ ...lists, [k]: e.target.value })} /></label>)}
      <label><input type="checkbox" checked={c.payDriverEnabled === true} onChange={e => set('payDriverEnabled', e.target.checked)} />Let customers pay cash to the driver at delivery</label>
      <label>Cash collection location<select name="cashCollectionPoint" value={c.cashCollectionPoint || "delivery"} onChange={e => set("cashCollectionPoint", e.target.value)}><option value="delivery">Drop only · recipient pays</option><option value="pickup">Pickup only · sender pays</option><option value="customer_choice">Customer chooses pickup or drop</option></select><small>Applies to new cash bookings after saving. Update the customer terms to match. Online payment is completed before assignment.</small></label>
      <label>Delivery, cancellation and refund rules shown to customers<textarea required maxLength={10000} rows={8} value={c.terms || ''} onChange={e => set('terms', e.target.value)} /></label>
    </div>
    <p>This version supports one active task per driver, exact cash at the selected collection location, and admin review of failed deliveries. Partial cash collection is unavailable.</p><div className="parcel-save-row"><button disabled={busy}>Save parcel settings</button>{justSaved && <span role="status" className="parcel-saved-note">✓ Saved · version {value?.version}</span>}</div>
  </form>;
}
