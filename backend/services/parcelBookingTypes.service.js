/**
 * Admin → Parcel → Booking types and the service name (client requirement 2026-12-22, docs/BOOKING_TYPES_FLOW.md).
 *
 * Booking types are ParcelBookingType records. Every change rebuilds `config.bookingTypes` of the parcel settings
 * from the records, runs the settings' full validation, raises the settings version and saves records + settings in
 * ONE transaction (the same way vehicle records work). Quotes made before a change are refused at booking and every
 * booking keeps the copy it was made under.
 *
 * - The built-in Send Parcel type (code "parcel", every vehicle) is created with the first change. It can be
 *   renamed, edited and hidden, never deleted.
 * - Types the admin adds go to the Recycle Bin (record type parcel_booking_type) and come back hidden.
 * - Every change keeps a version on the record and writes an audit entry (Activity Log).
 */
import ParcelPolicy from '../models/ParcelPolicy.js';
import ParcelBookingType from '../models/ParcelBookingType.js';
import ParcelDelivery from '../models/ParcelDelivery.js';
import { financialTransaction } from './financeSafety.service.js';
import { recordDomainAudit, diffAuditFields } from './auditDiff.service.js';
import {
  validateParcelPolicy, failParcel, parcelVehicleStatus, parcelServiceView, parcelBookingTypesView,
  PARCEL_BUILT_IN_BOOKING_TYPE, PARCEL_BOOKING_TYPE_ICONS, PARCEL_BOOKING_TYPE_LIMIT, PARCEL_BOOKING_TYPE_QUESTION_LIMIT,
  PARCEL_FORM_FIELDS, PARCEL_BOOKING_FIELD_TYPES, PARCEL_TEXT_VALIDATIONS,
} from './parcelPolicy.service.js';

const HISTORY_CAP = 100;          // versions kept per booking type
const POLICY_HISTORY_CAP = 150;   // same cap as the vehicle catalog keeps for parcel settings versions
const CODE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const RECORD_KEYS = ['code', 'name', 'builtIn', 'status', 'position'];
const ACTIVE_PARCEL_STATES = ['payment_pending', 'searching_for_driver', 'needs_admin_assignment', 'driver_assigned', 'driver_arriving', 'arrived_at_pickup', 'picked_up', 'in_transit', 'arrived_at_dropoff'];

const plain = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const omit = (o, keys) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => !keys.includes(k)));
const actorName = actor => String(actor?.name || actor?.email || '').slice(0, 160);
const byPosition = (a, b) => (a.position - b.position) || (new Date(a.createdAt || 0) - new Date(b.createdAt || 0));

async function loadPolicy(session) {
  const p = await ParcelPolicy.findById('parcel').session(session || null);
  if (!p) failParcel('Save the parcel settings once before adding booking types', 409);
  return p;
}
const loadTypes = (session, { includeDeleted = false } = {}) => ParcelBookingType.find(includeDeleted ? {} : { isDeleted: { $ne: true } }).session(session || null);

/** The records as the parcel settings store them. */
export const composeBookingTypes = records => records.filter(r => !r.isDeleted).sort(byPosition)
  .map(r => ({ ...plain(r.config || {}), code: r.code, name: r.name, builtIn: Boolean(r.builtIn), status: r.status, position: r.position }));

function bumpPolicy(p, config, { actor, note, source }) {
  p.version += 1; p.config = config;
  p.history.push({ version: p.version, config, by: actor?._id, at: new Date(), note: String(note || '').slice(0, 500), source });
  if (p.history.length > POLICY_HISTORY_CAP) p.history = p.history.slice(-POLICY_HISTORY_CAP);
}
function pushVersion(rec, action, actor, note = '', extra = {}) {
  rec.version = (rec.version || 0) + 1;
  rec.versions.push({ version: rec.version, action, name: rec.name, status: rec.status, position: rec.position, config: plain(rec.config), by: actor?._id || null, byName: actorName(actor), at: new Date(), note: String(note || '').slice(0, 500), ...extra });
  if (rec.versions.length > HISTORY_CAP) rec.versions = rec.versions.slice(-HISTORY_CAP);
  rec.updatedBy = actor?._id || null;
}
/** Send Parcel exists once the admin changes anything (every vehicle, no overrides = exactly today's flow). */
function ensureBuiltIn(records, actor) {
  if (records.some(r => r.builtIn)) return null;
  const rec = new ParcelBookingType({
    code: PARCEL_BUILT_IN_BOOKING_TYPE.code, name: PARCEL_BUILT_IN_BOOKING_TYPE.name, builtIn: true, status: 'shown', position: 0,
    config: { vehicles: 'all', icon: PARCEL_BUILT_IN_BOOKING_TYPE.icon, description: PARCEL_BUILT_IN_BOOKING_TYPE.description }, version: 1, createdBy: actor?._id || null,
  });
  rec.versions.push({ version: 1, action: 'created', name: rec.name, status: rec.status, position: 0, config: plain(rec.config), by: actor?._id || null, byName: actorName(actor), at: new Date(), note: 'Built-in type created with the first booking type change' });
  records.push(rec);
  return rec;
}
/**
 * Rebuilds the settings from the records, validates everything, copies each record's validated values back (so a
 * record always holds exactly what the settings hold) and raises the settings version.
 */
function commit(p, records, { actor, note, source }) {
  const config = validateParcelPolicy({ ...plain(p.config), bookingTypes: composeBookingTypes(records) });
  for (const r of records.filter(x => !x.isDeleted)) {
    const v = (config.bookingTypes || []).find(t => t.code === r.code);
    if (v) r.config = omit(v, RECORD_KEYS);
  }
  bumpPolicy(p, config, { actor, note, source });
  return config;
}
async function saveAll(session, p, records) {
  for (const r of records) if (r.isNew || r.isModified()) await r.save({ session });
  await p.save({ session });
}

async function audit({ req, actor, action, rec, before, after, note, detail }) {
  const keys = [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])];
  const diff = diffAuditFields(before || {}, after || {}, keys);
  await recordDomainAudit({
    req, actorId: actor?._id, actorName: actor ? actorName(actor) : undefined, actorRole: actor?.role,
    module: 'parcels', action: `parcels.booking_type.${action}`, recordType: rec ? 'parcel_booking_type' : 'parcel_policy',
    recordId: rec?._id ? String(rec._id) : 'parcel', recordName: rec?.name || 'Service name',
    before: action === 'create' ? null : diff.before, after: action === 'create' ? after : diff.after, reason: note || undefined,
    detail: `${detail}${diff.changedFields.length && action !== 'create' ? `; changed: ${diff.changedFields.slice(0, 12).join(', ')}` : ''}`.slice(0, 500),
  }).catch(() => {});
}
const view = r => ({ ...plain(r.config || {}), code: r.code, name: r.name, builtIn: Boolean(r.builtIn), status: r.status, position: r.position });

/* ------------------------------------------------------------------ reads ---------------------------------- */

export async function bookingTypesState() {
  const p = await ParcelPolicy.findById('parcel').select('-history').lean();
  const records = await ParcelBookingType.find({ isDeleted: { $ne: true } }).select('-versions').lean();
  const counts = await ParcelDelivery.aggregate([
    { $match: { 'details.bookingType.code': { $exists: true } } },
    { $group: { _id: '$details.bookingType.code', n: { $sum: 1 }, active: { $sum: { $cond: [{ $in: ['$status', ACTIVE_PARCEL_STATES] }, 1, 0] } } } },
  ]).catch(() => []);
  const count = new Map(counts.map(c => [c._id, c]));
  const config = p?.config || {};
  const offered = new Set(parcelBookingTypesView(config).map(t => t.code));
  // Before the first change, Send Parcel is shown as it will be created (every vehicle, nothing overridden).
  const list = records.length ? records.sort(byPosition) : [{ _id: null, virtual: true, code: PARCEL_BUILT_IN_BOOKING_TYPE.code, name: PARCEL_BUILT_IN_BOOKING_TYPE.name, builtIn: true, status: 'shown', position: 0, version: 0, config: { vehicles: 'all', icon: PARCEL_BUILT_IN_BOOKING_TYPE.icon, description: PARCEL_BUILT_IN_BOOKING_TYPE.description } }];
  return {
    ready: Boolean(p), policyVersion: p?.version || 0,
    service: config.service || {}, serviceView: parcelServiceView(config),
    types: list.map(r => ({
      _id: r._id, ...(r.virtual ? { virtual: true } : {}), code: r.code, name: r.name, builtIn: Boolean(r.builtIn), status: r.status, position: r.position,
      version: r.version, config: r.config || {}, updatedAt: r.updatedAt,
      bookings: count.get(r.code)?.n || 0, activeBookings: count.get(r.code)?.active || 0,
      // Shown to customers right now (shown, with at least one vehicle they can see). Before the first change
      // there are no types and the plain flow (= Send Parcel) is what customers get.
      offered: r.virtual ? true : offered.has(r.code),
    })),
    vehicles: (config.vehicles || []).map(v => ({ id: v.id, name: v.name, status: parcelVehicleStatus(v), icon: v.icon || 'bike', ...(v.imageUrl ? { imageUrl: v.imageUrl } : {}), maxWeightKg: v.maxWeightKg })),
    categories: config.categories || [],
    formFields: PARCEL_FORM_FIELDS,
    main: { proof: config.proof || {}, payDriverEnabled: Boolean(config.payDriverEnabled), chargesEnabled: Boolean(config.charges?.enabled), boostEnabled: Boolean(config.boostEnabled), bookingForm: config.bookingForm || null },
    limits: { types: PARCEL_BOOKING_TYPE_LIMIT, questions: PARCEL_BOOKING_TYPE_QUESTION_LIMIT },
    icons: PARCEL_BOOKING_TYPE_ICONS, questionTypes: PARCEL_BOOKING_FIELD_TYPES, textValidations: Object.keys(PARCEL_TEXT_VALIDATIONS),
  };
}

export async function bookingTypeVersions(code) {
  const r = await ParcelBookingType.findOne({ code: String(code || '').toLowerCase(), isDeleted: { $ne: true } }).select('code name version versions').lean();
  if (!r) failParcel('Booking type not found', 404);
  return { code: r.code, name: r.name, version: r.version, versions: [...(r.versions || [])].reverse() };
}

/* ------------------------------------------------------------------ changes -------------------------------- */

const cleanInput = input => omit(plain(input || {}), ['_id', 'code', 'builtIn', 'status', 'position', 'version', 'versions', 'virtual', 'bookings', 'activeBookings', 'offered', 'updatedAt', 'reason', 'baseVersion', 'policyVersion']);

/** Adds a booking type (shown or hidden), after the others. */
export async function createBookingType({ actor, req, code, input, note }) {
  const c = String(code || '').trim().toLowerCase();
  if (!CODE.test(c)) failParcel('Give the booking type a code: letters, numbers, - and _ (for example home_shifting)');
  if (c === PARCEL_BUILT_IN_BOOKING_TYPE.code) failParcel('That code belongs to the built-in Send Parcel type', 409);
  const out = await financialTransaction(async session => {
    const p = await loadPolicy(session);
    const records = await loadTypes(session);
    ensureBuiltIn(records, actor);
    if (records.length >= PARCEL_BOOKING_TYPE_LIMIT) failParcel(`At most ${PARCEL_BOOKING_TYPE_LIMIT} booking types`, 409);
    if (await ParcelBookingType.exists({ code: c }).session(session)) failParcel(`The code ${c} is already used (codes are never reused, even after a delete)`, 409);
    const body = cleanInput(input);
    const rec = new ParcelBookingType({ code: c, name: String(body.name || '').trim(), builtIn: false, status: input?.status === 'hidden' ? 'hidden' : 'shown',
      position: Math.max(0, ...records.map(r => r.position)) + 1, config: omit(body, ['name']), version: 1, createdBy: actor?._id || null });
    records.push(rec);
    commit(p, records, { actor, note: note || `Added booking type ${rec.name}`, source: 'booking_types:create' });
    rec.versions.push({ version: 1, action: 'created', name: rec.name, status: rec.status, position: rec.position, config: plain(rec.config), by: actor?._id || null, byName: actorName(actor), at: new Date(), note: String(note || '').slice(0, 500) });
    await saveAll(session, p, records);
    return { p, rec };
  });
  await audit({ req, actor, action: 'create', rec: out.rec, after: view(out.rec), note, detail: `Booking type added: ${out.rec.name} (${out.rec.code}) → parcel settings version ${out.p.version}` });
  return out;
}

/** Edits a booking type (name, vehicles, checks, payment, goods, form, questions, charges, terms …). */
export async function updateBookingType({ actor, req, code, input, baseVersion, note }) {
  const c = String(code || '').trim().toLowerCase();
  let before;
  const out = await financialTransaction(async session => {
    const p = await loadPolicy(session);
    const records = await loadTypes(session);
    ensureBuiltIn(records, actor);
    const rec = records.find(r => r.code === c) || failParcel('Booking type not found', 404);
    if (!rec.isNew && Number.isSafeInteger(baseVersion) && baseVersion !== rec.version) failParcel('Someone else changed this booking type. Reload and try again.', 409);
    before = view(rec);
    const body = cleanInput(input);
    if (typeof body.name === 'string') rec.name = body.name.trim();
    rec.config = omit(body, ['name']);
    if (input?.status === 'shown' || input?.status === 'hidden') rec.status = input.status;
    if (!records.some(r => !r.isDeleted && r.status === 'shown')) failParcel('Keep at least one booking type shown, or customers cannot book', 409);
    commit(p, records, { actor, note: note || `Changed booking type ${rec.name}`, source: 'booking_types:update' });
    pushVersion(rec, 'update', actor, note);
    await saveAll(session, p, records);
    return { p, rec };
  });
  await audit({ req, actor, action: 'update', rec: out.rec, before, after: view(out.rec), note, detail: `Booking type changed: ${out.rec.name} (${out.rec.code}) → parcel settings version ${out.p.version}, record version ${out.rec.version}` });
  return out;
}

/** Show or hide a booking type (the built-in one included). */
export async function setBookingTypeStatus({ actor, req, code, status, note }) {
  if (!['shown', 'hidden'].includes(status)) failParcel('Choose shown or hidden');
  const c = String(code || '').trim().toLowerCase();
  let before;
  const out = await financialTransaction(async session => {
    const p = await loadPolicy(session);
    const records = await loadTypes(session);
    ensureBuiltIn(records, actor);
    const rec = records.find(r => r.code === c) || failParcel('Booking type not found', 404);
    before = view(rec);
    if (rec.status === status) failParcel(status === 'shown' ? 'Already shown' : 'Already hidden', 409);
    rec.status = status;
    if (status === 'hidden' && !records.some(r => !r.isDeleted && r.status === 'shown')) failParcel('Keep at least one booking type shown, or customers cannot book', 409);
    commit(p, records, { actor, note: note || `${status === 'shown' ? 'Showed' : 'Hid'} booking type ${rec.name}`, source: `booking_types:${status}` });
    pushVersion(rec, status === 'shown' ? 'shown' : 'hidden', actor, note);
    await saveAll(session, p, records);
    return { p, rec };
  });
  await audit({ req, actor, action: status === 'shown' ? 'shown' : 'hidden', rec: out.rec, before, after: view(out.rec), note, detail: `Booking type ${status === 'shown' ? 'shown' : 'hidden'}: ${out.rec.name} → parcel settings version ${out.p.version}` });
  return out;
}

/** New customer order: `codes` lists every booking type, first to last. */
export async function reorderBookingTypes({ actor, req, codes, note }) {
  if (!Array.isArray(codes) || !codes.length) failParcel('Send the booking types in their new order');
  const want = codes.map(x => String(x || '').toLowerCase());
  const out = await financialTransaction(async session => {
    const p = await loadPolicy(session);
    const records = await loadTypes(session);
    ensureBuiltIn(records, actor);
    if (want.length !== records.length || new Set(want).size !== want.length || records.some(r => !want.includes(r.code))) failParcel('The order must list every booking type once. Reload and try again.', 409);
    for (const r of records) { const i = want.indexOf(r.code); if (r.position !== i) { r.position = i; if (!r.isNew) pushVersion(r, 'reorder', actor, note); } }
    commit(p, records, { actor, note: note || 'New booking type order', source: 'booking_types:reorder' });
    await saveAll(session, p, records);
    return { p };
  });
  await audit({ req, actor, action: 'reorder', rec: null, before: {}, after: { order: want }, note, detail: `Booking type order: ${want.join(', ')} → parcel settings version ${out.p.version}` });
  return out;
}

/** Brings back an older version of one booking type, saved as a new version. */
export async function restoreBookingTypeVersion({ actor, req, code, version, note }) {
  const c = String(code || '').trim().toLowerCase();
  let before;
  const out = await financialTransaction(async session => {
    const p = await loadPolicy(session);
    const records = await loadTypes(session);
    const rec = records.find(r => r.code === c) || failParcel('Booking type not found', 404);
    const v = (rec.versions || []).find(x => x.version === Number(version)) || failParcel('Version not found', 404);
    if (v.version === rec.version) failParcel('That is the current version', 409);
    before = view(rec);
    rec.name = v.name || rec.name; rec.config = plain(v.config || {});
    commit(p, records, { actor, note: `Restored booking type ${rec.name} version ${v.version}${note ? `: ${note}` : ''}`, source: 'booking_types:restore' });
    pushVersion(rec, 'restore_version', actor, note, { restoredFrom: v.version });
    await saveAll(session, p, records);
    return { p, rec };
  });
  await audit({ req, actor, action: 'restore_version', rec: out.rec, before, after: view(out.rec), note, detail: `Booking type ${out.rec.name}: version ${version} restored as version ${out.rec.version}` });
  return out;
}

/** The service's own name, short name, tagline and icon (blank = "Parcel"). */
export async function saveServiceName({ actor, req, input, note }) {
  let before;
  const out = await financialTransaction(async session => {
    const p = await loadPolicy(session);
    before = plain(p.config?.service || {});
    const config = validateParcelPolicy({ ...plain(p.config), service: plain(input || {}) });
    bumpPolicy(p, config, { actor, note: note || 'Service name changed', source: 'booking_types:service' });
    await p.save({ session });
    return { p };
  });
  await audit({ req, actor, action: 'service_name', rec: null, before, after: plain(out.p.config.service || {}), note, detail: `Service name: ${parcelServiceView(out.p.config).name} → parcel settings version ${out.p.version}` });
  return out;
}

/* ------------------------------------------------------------------ Recycle Bin ---------------------------- */

/** Recycle Bin: soft-deletes an added booking type and takes it out of the settings (one transaction). */
export async function softDeleteBookingType(id, { actorId, reason = '', requestId = null } = {}) {
  return financialTransaction(async session => {
    const p = await loadPolicy(session);
    const records = await loadTypes(session);
    const rec = records.find(r => String(r._id) === String(id)) || failParcel('Booking type not found', 404);
    if (rec.builtIn) failParcel('Send Parcel is built in and cannot be deleted. Hide it instead.', 409);
    const active = await ParcelDelivery.countDocuments({ 'details.bookingType.code': rec.code, status: { $in: ACTIVE_PARCEL_STATES } }).session(session);
    if (active) failParcel(`${rec.name} has ${active} booking${active === 1 ? '' : 's'} still running. Hide it now and delete it once they finish.`, 409);
    const snapshot = { code: rec.code, name: rec.name, status: rec.status, version: rec.version };
    rec.isDeleted = true; rec.deletedAt = new Date(); rec.deletedBy = actorId || null; rec.deleteReason = String(reason || ''); rec.deleteRequestId = requestId || null;
    if (!records.some(r => !r.isDeleted && r.status === 'shown')) failParcel('Keep at least one booking type shown before deleting this one', 409);
    commit(p, records, { actor: { _id: actorId }, note: `Deleted booking type ${rec.name} (moved to the Recycle Bin)`, source: 'booking_types:delete' });
    pushVersion(rec, 'deleted', { _id: actorId }, reason);
    await saveAll(session, p, records);
    return { rec, snapshot };
  });
}

/** Recycle Bin restore: the type comes back hidden (the admin decides when customers see it). */
export async function restoreBookingType(id, { actorId, reason = '' } = {}) {
  return financialTransaction(async session => {
    const p = await loadPolicy(session);
    const rec = await ParcelBookingType.findById(id).session(session);
    if (!rec) failParcel('Booking type not found', 404);
    if (!rec.isDeleted) return { rec };
    const records = await loadTypes(session);
    rec.isDeleted = false; rec.deletedAt = null; rec.deletedBy = null; rec.deleteReason = ''; rec.deleteRequestId = null; rec.status = 'hidden';
    rec.position = Math.max(0, ...records.map(r => r.position)) + 1;
    records.push(rec);
    commit(p, records, { actor: { _id: actorId }, note: `Restored booking type ${rec.name} from the Recycle Bin (hidden)`, source: 'booking_types:restore_bin' });
    pushVersion(rec, 'restored', { _id: actorId }, reason);
    await saveAll(session, p, records);
    return { rec };
  });
}

/** What still refers to a booking type (blocks a permanent delete: bookings keep its code for ever). */
export async function bookingTypeDependencies(id) {
  const rec = await ParcelBookingType.findById(id).select('code').lean();
  if (!rec) return [];
  const n = await ParcelDelivery.countDocuments({ 'details.bookingType.code': rec.code });
  return n ? [{ label: n === 1 ? 'parcel booking' : 'parcel bookings', count: n }] : [];
}
