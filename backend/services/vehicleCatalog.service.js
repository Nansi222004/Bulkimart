/**
 * Dynamic vehicle management (client requirement 2026-12-21): parcel vehicle categories and rider vehicle types as
 * database records the Super Admin and authorised staff manage without a developer.
 *
 * How it keeps the parcel and order flows unchanged
 * --------------------------------------------------
 * The records are the source of truth once the policy is switched over (ParcelPolicy.catalogSource = 'records').
 * Every change rebuilds `config.vehicles` / `config.riderVehicleTypes` of the parcel policy from the records,
 * runs the policy's own full validation, raises the policy version and saves records + policy in ONE transaction.
 * Pricing, quotes, booking, rider offers, assignment, compliance and both apps keep reading the policy exactly as
 * before; a quote made before a change is refused at booking ("Policy changed; request a new quotation"), and every
 * booking keeps the frozen copy of the policy it was made under.
 *
 * Until the switch the policy works exactly as before (vehicles edited inside the parcel settings form).
 * Switching back (rollback) only clears the flag: the policy config is always complete, so nothing is lost.
 *
 * Governance
 * ----------
 * - Versions: each record keeps its own versions (before/after snapshots); any version can be previewed and
 *   restored, which creates a new version (history is never rewritten). Parcel settings keep their history too.
 * - Audit: every change writes an audit entry with the changed fields, old and new values, who, when and why.
 * - Approval: changes to pricing, driver earnings, eligibility, capacity or documents, version restores and the
 *   document-blocking switch go through the Maker-Checker approval (ApprovalPolicy operations
 *   vehicle_config_change / vehicle_version_restore / compliance_blocking_change). A sole Super Admin acts directly
 *   with a reason (audited), as for deletes. Names, pictures, descriptions, order and show/hide need no approval.
 * - Delete: records go to the Recycle Bin (record types vehicle_category / rider_vehicle_type). Built-in rider
 *   types and types riders use cannot be deleted. Codes are unique for ever and never reused.
 */
import mongoose from 'mongoose';
import ParcelPolicy from '../models/ParcelPolicy.js';
import VehicleCategory from '../models/VehicleCategory.js';
import RiderVehicleType from '../models/RiderVehicleType.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import ParcelDelivery from '../models/ParcelDelivery.js';
import Admin from '../models/Admin.js';
import { financialTransaction } from './financeSafety.service.js';
import { validateParcelPolicy, failParcel, parcelVehicleStatus } from './parcelPolicy.service.js';
import { recordDomainAudit, diffAuditFields } from './auditDiff.service.js';
import { RIDER_VEHICLE_TYPES, RIDER_VEHICLE_KEY, builtInRiderVehicleDefaults, riderVehicleTypes as effectiveRiderVehicleTypes } from '../utils/riderVehicles.js';
import { isSuperAdmin } from '../constants/adminPermissions.js';

export const VEHICLE_APPROVAL_OPERATIONS = ['vehicle_config_change', 'vehicle_version_restore', 'compliance_blocking_change'];
const HISTORY_CAP = 200;          // versions kept per vehicle record
const POLICY_HISTORY_CAP = 150;   // parcel settings versions kept (full copies; the audit log keeps every change)
const CODE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const ACTIVE_PARCEL_STATES = ['payment_pending', 'searching_for_driver', 'needs_admin_assignment', 'driver_assigned', 'driver_arriving', 'arrived_at_pickup', 'picked_up', 'in_transit', 'arrived_at_dropoff'];

// Fields whose change affects money, who may carry what, or documents: these need approval.
export const SENSITIVE_CATEGORY_FIELDS = ['basePaise', 'perKmPaise', 'minimumPaise', 'driverBasePaise', 'driverPerKmPaise', 'includedKm',
  'perKgPaise', 'driverPerKgPaise', 'includedKg', 'freeWaitMinutes', 'waitPerMinutePaise', 'waitCapPaise', 'dryRunFeePaise',
  'riderVehicleTypes', 'allowedCategories', 'areaNames', 'maxRouteKm', 'maxWeightKg', 'dimensionsCm', 'requiredDocuments', 'licenceClasses', 'bookingFieldCharges'];
export const SENSITIVE_RIDER_FIELDS = ['motor', 'licenceRequired', 'quickOrders', 'normalOrders', 'registration', 'status', 'requiredDocuments', 'licenceClasses'];
// Parcel settings fields that are wording only. Everything else in the settings form counts as sensitive.
const POLICY_WORDING_FIELDS = ['approvalReference', 'terms', 'bookingForm'];
const CATEGORY_AUDIT_FIELDS = ['name', 'status', 'position', 'description', 'icon', 'imageUrl', 'classification', 'intendedUsage', 'sortOrder', 'bookingFields', ...SENSITIVE_CATEGORY_FIELDS.filter(f => f !== 'bookingFieldCharges')];
const RIDER_AUDIT_FIELDS = ['name', 'imageUrl', 'icon', 'position', ...SENSITIVE_RIDER_FIELDS];

const plain = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
// Key-order-independent JSON, so two equal settings objects always compare equal.
const sortKeys = v => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' && !(v instanceof Date) ? Object.fromEntries(Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => [k, sortKeys(v[k])])) : v);
const canon = v => JSON.stringify(sortKeys(plain(v ?? null)));
const omit = (o, keys) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => !keys.includes(k)));
const actorName = actor => String(actor?.name || actor?.email || '').slice(0, 160);
const bookingFieldCharges = fields => (fields || []).map(f => ({ key: f.key, fee: f.feePaise || 0, driver: f.driverPaise || 0, options: (f.options || []).map(o => [o.value, o.feePaise || 0, o.driverPaise || 0]) }));
const categoryView = (c, extra = {}) => ({ name: c.name, status: c.status, position: c.position, ...c.config, bookingFieldCharges: bookingFieldCharges(c.config?.bookingFields), ...extra });
const riderView = t => ({ name: t.name, position: t.position, ...t.config });

/* ------------------------------------------------------------------ composition ----------------------------- */

const byPosition = (a, b) => (a.position - b.position) || (new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
/** The policy config with vehicles and rider vehicle types rebuilt from the records (not yet validated). */
export function composeCatalogConfig(baseConfig, categories, riderTypes) {
  const vehicles = categories.filter(c => !c.isDeleted && c.status !== 'archived').sort(byPosition)
    .map(c => ({ ...plain(c.config), id: c.code, name: c.name, status: c.status, enabled: c.status !== 'hidden' }));
  const order = key => { const i = RIDER_VEHICLE_TYPES.indexOf(key); return i === -1 ? 1000 : i; };
  // An untouched built-in type is left out, exactly as the policy stored it before (its rules come from code).
  const untouched = t => t.builtIn && Object.keys(omit(t.config, ['builtIn', 'requiredDocuments', 'licenceClasses'])).length === 0
    && !(t.config?.requiredDocuments || []).length && !(t.config?.licenceClasses || []).length;
  const types = riderTypes.filter(t => !t.isDeleted && !untouched(t))
    .sort((a, b) => (order(a.key) - order(b.key)) || byPosition(a, b))
    .map(t => ({ ...plain(t.config), key: t.key }));
  return { ...plain(baseConfig), vehicles, riderVehicleTypes: types };
}
const categoryConfigFromValidated = v => omit(v, ['id', 'name', 'status', 'enabled']);
const riderConfigFromValidated = t => omit(t, ['key']);

/* ------------------------------------------------------------------ reads ---------------------------------- */

export const catalogMigrated = policy => policy?.catalogSource === 'records';
/**
 * The vehicles that came over from the parcel settings at switch-on are built in (client 2026-12-22): they can be
 * hidden or archived, never deleted. Vehicles the admin adds later can be deleted. Records switched on before the
 * flag existed are recognised by their first version ("imported").
 */
export const isBuiltInVehicleCategory = c => c?.builtIn === true || c?.versions?.[0]?.action === 'imported';

async function loadPolicy(session) {
  const p = await ParcelPolicy.findById('parcel').session(session || null);
  if (!p) failParcel('Save the parcel settings once before managing vehicles', 409);
  return p;
}
async function loadRecords(session, { includeDeleted = false } = {}) {
  const filter = includeDeleted ? {} : { isDeleted: { $ne: true } };
  const [categories, riderTypes] = await Promise.all([
    VehicleCategory.find(filter).session(session || null),
    RiderVehicleType.find(filter).session(session || null),
  ]);
  return { categories, riderTypes };
}

/** What the admin screen shows: records (or, before the switch, the vehicles inside the policy), counts and rules. */
export async function vehicleCatalogState(actor) {
  const p = await ParcelPolicy.findById('parcel').lean();
  const migrated = catalogMigrated(p);
  const config = p?.config || {};
  const [riderCounts, bookingCounts, approval] = await Promise.all([
    DeliveryPartner.aggregate([{ $match: { isDeleted: { $ne: true } } }, { $group: { _id: '$vehicleType', n: { $sum: 1 } } }]),
    ParcelDelivery.aggregate([{ $match: { status: { $in: ACTIVE_PARCEL_STATES } } }, { $group: { _id: '$details.vehicle.id', n: { $sum: 1 } } }]),
    approvalInfo(actor),
  ]);
  const riders = Object.fromEntries(riderCounts.map(r => [r._id, r.n]));
  const activeBookings = Object.fromEntries(bookingCounts.map(r => [r._id, r.n]));
  const effective = new Map(effectiveRiderVehicleTypes(config).map(t => [t.key, t]));
  let categories, riderTypes;
  if (migrated) {
    const recs = await loadRecords(null, { includeDeleted: false });
    categories = recs.categories.sort(byPosition).map(c => ({ _id: c._id, code: c.code, name: c.name, status: c.status, position: c.position, version: c.version, builtIn: isBuiltInVehicleCategory(c),
      config: c.config, updatedAt: c.updatedAt, activeBookings: activeBookings[c.code] || 0 }));
    riderTypes = recs.riderTypes.sort((a, b) => (RIDER_VEHICLE_TYPES.indexOf(a.key) + 1 || 1000) - (RIDER_VEHICLE_TYPES.indexOf(b.key) + 1 || 1000) || byPosition(a, b))
      .map(t => ({ _id: t._id, key: t.key, name: t.name, builtIn: t.builtIn, position: t.position, version: t.version, config: t.config, updatedAt: t.updatedAt,
        riders: riders[t.key] || 0, rules: effective.get(t.key) || null }));
  } else {
    categories = (config.vehicles || []).map((v, i) => ({ code: v.id, name: v.name, status: parcelVehicleStatus(v), position: i, version: null, builtIn: true,
      config: categoryConfigFromValidated(v), activeBookings: activeBookings[v.id] || 0 }));
    riderTypes = effectiveRiderVehicleTypes(config).map((t, i) => ({ key: t.key, name: t.name, builtIn: t.builtIn, position: i, version: null,
      config: riderConfigFromValidated((config.riderVehicleTypes || []).find(r => r.key === t.key) || { builtIn: t.builtIn }), riders: riders[t.key] || 0, rules: t }));
  }
  const { default: ApprovalRequest } = await import('../models/ApprovalRequest.js');
  const pending = await ApprovalRequest.find({ operation: { $in: VEHICLE_APPROVAL_OPERATIONS }, status: { $in: ['pending_approval', 'approved', 'executing', 'execution_failed'] } })
    .select('requestNo operation status recordName recordRef reason requestedBy submittedAt payload.op.kind payload.op.action payload.op.code')
    .populate('requestedBy', 'name email').sort({ submittedAt: -1 }).limit(50).lean();
  return {
    migrated, switchedAt: p?.catalogSwitchedAt || null, policyVersion: p?.version || 0,
    blockWork: config.compliance?.blockWork === true, bikeLicenceRequired: config.compliance?.bikeLicenceRequired !== false,
    documentTypes: config.compliance?.documentTypes || [], licenceClasses: config.compliance?.licenceClasses || [],
    categories: config.categories || [], areas: (config.areas || []).map(a => a.name), maxRouteKm: config.maxRouteKm, maximumPaise: config.maximumPaise,
    vehicles: categories, riderTypes, approval, pending,
  };
}

async function approvalInfo(actor) {
  const { isApprovalRequired } = await import('./approval.service.js');
  const { countActiveSuperAdmins } = await import('./recordDeleteApproval.service.js');
  const [required, superAdmins] = await Promise.all([
    Promise.all(VEHICLE_APPROVAL_OPERATIONS.map(async op => [op, await isApprovalRequired(op)])),
    countActiveSuperAdmins(),
  ]);
  const genuine = Boolean(actor && actor.isActive !== false && isSuperAdmin(actor));
  return { required: Object.fromEntries(required), isSuperAdmin: genuine, soleSuperAdmin: genuine && superAdmins <= 1 };
}

/* ------------------------------------------------------------------ the switch ----------------------------- */

/**
 * Moves the vehicles and rider vehicle types out of the policy into records. Dry run (default) reports what would be
 * created and proves the rebuilt policy equals today's; `apply` does it in one transaction. No policy version change:
 * nothing customers or riders see changes.
 */
export async function switchToVehicleRecords({ actor = null, apply = false } = {}) {
  const p = await ParcelPolicy.findById('parcel').lean();
  if (!p) failParcel('There are no parcel settings yet. Save the parcel settings once first.', 409);
  if (catalogMigrated(p)) return { alreadySwitched: true, policyVersion: p.version };
  const config = p.config;
  const now = new Date();
  const categories = (config.vehicles || []).map((v, i) => ({
    _id: new mongoose.Types.ObjectId(), code: v.id, name: v.name, status: parcelVehicleStatus(v), position: i, builtIn: true,
    config: categoryConfigFromValidated(v), version: 1, createdAt: now,
    versions: [{ version: 1, action: 'imported', name: v.name, status: parcelVehicleStatus(v), position: i, config: categoryConfigFromValidated(v), by: actor?._id || null, byName: actorName(actor), at: now, note: `Imported from parcel settings version ${p.version}` }],
    createdBy: actor?._id || null,
  }));
  const savedTypes = new Map((config.riderVehicleTypes || []).map(t => [t.key, t]));
  const riderTypes = [
    ...RIDER_VEHICLE_TYPES.map((key, i) => {
      const cfg = riderConfigFromValidated(savedTypes.get(key) || { builtIn: true, requiredDocuments: [], licenceClasses: [] });
      const name = cfg.name || builtInRiderVehicleDefaults(key).name;
      return { _id: new mongoose.Types.ObjectId(), key, name, builtIn: true, position: i, config: { ...cfg, builtIn: true }, version: 1, createdAt: now,
        versions: [{ version: 1, action: 'imported', name, position: i, config: { ...cfg, builtIn: true }, by: actor?._id || null, byName: actorName(actor), at: now, note: `Imported from parcel settings version ${p.version}` }],
        createdBy: actor?._id || null };
    }),
    ...(config.riderVehicleTypes || []).filter(t => !RIDER_VEHICLE_TYPES.includes(t.key)).map((t, i) => {
      const cfg = riderConfigFromValidated(t);
      return { _id: new mongoose.Types.ObjectId(), key: t.key, name: t.name, builtIn: false, position: RIDER_VEHICLE_TYPES.length + i, config: cfg, version: 1, createdAt: now,
        versions: [{ version: 1, action: 'imported', name: t.name, position: RIDER_VEHICLE_TYPES.length + i, config: cfg, by: actor?._id || null, byName: actorName(actor), at: now, note: `Imported from parcel settings version ${p.version}` }],
        createdBy: actor?._id || null };
    }),
  ];
  // Proof: the rebuilt and re-validated policy is the policy customers use today.
  const rebuilt = validateParcelPolicy(composeCatalogConfig(config, categories, riderTypes));
  const today = validateParcelPolicy(plain(config));
  // Vehicles must match byte for byte; rider types by their effective rules (built-in types are listed in a fixed order).
  const same = canon(rebuilt.vehicles) === canon(today.vehicles)
    && canon(effectiveRiderVehicleTypes(rebuilt)) === canon(effectiveRiderVehicleTypes(today));
  const report = {
    policyVersion: p.version, identical: same,
    vehicles: categories.map(c => ({ code: c.code, name: c.name, status: c.status })),
    riderTypes: riderTypes.map(t => ({ key: t.key, name: t.name, builtIn: t.builtIn })),
  };
  if (!same) failParcel('The rebuilt vehicle list would differ from today\'s settings, so nothing was changed. Please report this.', 409);
  const existing = await Promise.all([VehicleCategory.countDocuments({}), RiderVehicleType.countDocuments({})]);
  if (existing[0] || existing[1]) {
    report.existingRecords = { vehicles: existing[0], riderTypes: existing[1] };
    if (apply) failParcel('Vehicle records already exist from an earlier switch. Use "Switch on vehicle records" again only after removing them, or switch back on.', 409);
  }
  if (!apply) return { dryRun: true, ...report };
  // Collections and indexes are created outside the transaction (MongoDB cannot build them inside one).
  await Promise.all([VehicleCategory.createCollection().catch(() => {}), RiderVehicleType.createCollection().catch(() => {})]);
  await Promise.all([VehicleCategory.createIndexes(), RiderVehicleType.createIndexes()]);
  await financialTransaction(async session => {
    const fresh = await ParcelPolicy.findById('parcel').session(session);
    if (fresh.version !== p.version) failParcel('The parcel settings changed while switching. Try again.', 409);
    await VehicleCategory.insertMany(categories, { session });
    await RiderVehicleType.insertMany(riderTypes, { session });
    fresh.catalogSource = 'records'; fresh.catalogSwitchedAt = now; fresh.catalogSwitchedBy = actor?._id || undefined;
    await fresh.save({ session });
  });
  return { switched: true, ...report };
}

/**
 * Rollback: vehicles are edited inside the parcel settings again. The policy config already holds every vehicle, so
 * customers and riders notice nothing; the records stay (unused) for a later switch-back.
 */
export async function switchBackToPolicy({ actor }) {
  const p = await ParcelPolicy.findById('parcel');
  if (!p || !catalogMigrated(p)) return { alreadyPolicy: true };
  p.catalogSource = 'policy'; p.catalogSwitchedAt = new Date(); p.catalogSwitchedBy = actor?._id;
  await p.save();
  return { switchedBack: true, policyVersion: p.version };
}

/* ------------------------------------------------------------------ changes ------------------------------- */

/**
 * One change, described as data so it can wait in an approval request and run later unchanged:
 *   { kind: 'category' | 'rider_type' | 'blocking' | 'policy',
 *     action: 'create' | 'update' | 'archive' | 'unarchive' | 'reorder' | 'restore_version' | 'set_blocking' | 'save',
 *     code, input, baseVersion, version, codes, on }
 */
function normaliseOp(op) {
  if (!op || typeof op !== 'object') failParcel('Invalid change');
  const kinds = { category: ['create', 'update', 'archive', 'unarchive', 'reorder', 'restore_version'], rider_type: ['create', 'update', 'reorder', 'restore_version'], blocking: ['set_blocking'], policy: ['save', 'restore_version'] };
  if (!kinds[op.kind]?.includes(op.action)) failParcel('Unsupported vehicle change');
  const code = op.code === undefined ? undefined : String(op.code).trim().toLowerCase();
  if (code !== undefined && !CODE.test(code)) failParcel('Codes may use only letters, numbers, - and _ (up to 40)');
  return { ...op, ...(code !== undefined ? { code } : {}) };
}

/** Applies a change in one transaction and returns { record?, policy, audit }. Throws on any rule the policy breaks. */
async function applyOp(op, { actor, reason = '', requestId = null, soleSuperAdmin = false, req = null }) {
  op = normaliseOp(op);
  const note = String(reason || '').trim().slice(0, 500);
  const result = await financialTransaction(async session => {
    const p = await loadPolicy(session);
    if (op.kind === 'policy') return op.action === 'restore_version' ? applyPolicyRestore(p, op, { actor, note, session }) : applyPolicySave(p, op, { actor, note, session });
    if (!catalogMigrated(p)) failParcel('Switch on vehicle records first (Admin → Parcel delivery → Vehicles)', 409);
    const { categories, riderTypes } = await loadRecords(session);
    const changed = [];
    let target = null, before = null, kind = op.kind, created = false;
    const findCategory = code => categories.find(c => c.code === code) || failParcel('Vehicle not found', 404);
    const findType = key => riderTypes.find(t => t.key === key) || failParcel('Rider vehicle type not found', 404);
    const checkBase = rec => { if (op.baseVersion !== undefined && op.baseVersion !== null && Number(op.baseVersion) !== rec.version) failParcel(`${rec.name} was changed by someone else (now version ${rec.version}). Reload and try again.`, 409); };

    if (op.kind === 'category') {
      if (op.action === 'create') {
        if (await VehicleCategory.exists({ code: op.code }).session(session)) failParcel(`The code ${op.code} is already used (codes are never reused, even after a delete)`, 409);
        const input = op.input || {};
        target = new VehicleCategory({ code: op.code, name: String(input.name || '').trim(), status: ['active', 'inactive', 'hidden'].includes(input.status) ? input.status : 'hidden',
          position: Math.max(-1, ...categories.map(c => c.position)) + 1, config: omit(input, ['id', 'code', 'name', 'status', 'enabled']), version: 1, createdBy: actor?._id || null });
        categories.push(target); created = true;
      } else if (op.action === 'reorder') {
        const codes = Array.isArray(op.codes) ? op.codes.map(String) : [];
        if (codes.length !== categories.length || codes.some(c => !categories.some(x => x.code === c))) failParcel('Send every vehicle code once, in the new order');
        codes.forEach((code, i) => { const c = categories.find(x => x.code === code); if (c.position !== i) { c.position = i; changed.push(c); } });
      } else {
        target = findCategory(op.code); checkBase(target);
        before = categoryView(target);
        if (op.action === 'update') {
          const input = op.input || {};
          if (typeof input.name === 'string') target.name = input.name.trim();
          if (input.status !== undefined) {
            if (!['active', 'inactive', 'hidden'].includes(input.status)) failParcel('Status must be active, inactive or hidden (archive a vehicle with Archive)');
            if (target.status === 'archived') failParcel('Bring the vehicle back from the archive first', 409);
            target.status = input.status;
          }
          target.config = omit(input, ['id', 'code', 'name', 'status', 'enabled']);
        } else if (op.action === 'archive') {
          if (target.status === 'archived') failParcel('Already archived', 409);
          target.$locals.previousStatus = target.status;
          target.status = 'archived'; target.archivedAt = new Date(); target.archivedBy = actor?._id || null;
        } else if (op.action === 'unarchive') {
          if (target.status !== 'archived') failParcel('Not archived', 409);
          // Comes back hidden: the admin decides when customers see it again.
          target.status = 'hidden'; target.archivedAt = null; target.archivedBy = null;
        } else if (op.action === 'restore_version') {
          const v = target.versions.find(x => x.version === Number(op.version)) || failParcel('Version not found', 404);
          target.name = v.name; target.config = plain(v.config);
          if (target.status !== 'archived' && v.status && v.status !== 'archived') target.status = v.status;
          target.$locals.restoredFrom = v.version;
        }
      }
    } else if (op.kind === 'rider_type') {
      if (op.action === 'create') {
        if (RIDER_VEHICLE_TYPES.includes(op.code) || await RiderVehicleType.exists({ key: op.code }).session(session)) failParcel(`The code ${op.code} is already used (codes are never reused, even after a delete)`, 409);
        const input = op.input || {};
        target = new RiderVehicleType({ key: op.code, name: String(input.name || '').trim(), builtIn: false,
          position: Math.max(RIDER_VEHICLE_TYPES.length - 1, ...riderTypes.map(t => t.position)) + 1, config: omit(input, ['key', 'code', 'builtIn']), version: 1, createdBy: actor?._id || null });
        riderTypes.push(target); created = true;
      } else if (op.action === 'reorder') {
        const added = riderTypes.filter(t => !t.builtIn);
        const codes = Array.isArray(op.codes) ? op.codes.map(String) : [];
        if (codes.length !== added.length || codes.some(c => !added.some(x => x.key === c))) failParcel('Send every added rider vehicle type once, in the new order');
        codes.forEach((key, i) => { const t = added.find(x => x.key === key); const pos = RIDER_VEHICLE_TYPES.length + i; if (t.position !== pos) { t.position = pos; changed.push(t); } });
      } else {
        target = findType(op.code); checkBase(target);
        before = riderView(target);
        if (op.action === 'update') {
          const input = op.input || {};
          target.config = { ...omit(input, ['key', 'code', 'builtIn']), ...(target.builtIn ? { builtIn: true } : {}) };
          if (target.builtIn && !(typeof input.name === 'string' && input.name.trim())) delete target.config.name;
        } else if (op.action === 'restore_version') {
          const v = target.versions.find(x => x.version === Number(op.version)) || failParcel('Version not found', 404);
          target.config = plain(v.config);
          target.$locals.restoredFrom = v.version;
        }
      }
    } else if (op.kind === 'blocking') {
      before = { blockWork: p.config?.compliance?.blockWork === true };
    }

    // Rebuild and validate the whole policy with the change applied.
    const base = plain(p.config);
    if (op.kind === 'blocking') base.compliance = { ...base.compliance, blockWork: op.on === true };
    const config = validateParcelPolicy(composeCatalogConfig(base, categories, riderTypes));
    // Vehicle records always keep at least one bookable vehicle (an empty list would switch the policy back to the
    // old single-service form).
    if (!config.vehicles.some(v => v.status === 'active')) failParcel('Make at least one vehicle active', 400);
    if (op.kind === 'blocking' && config.compliance.blockWork === (before.blockWork === true)) failParcel(op.on ? 'Blocking is already on' : 'Blocking is already off', 409);

    // Take the normalised values back into the records.
    if (target && op.kind === 'category' && target.status !== 'archived') {
      const v = config.vehicles.find(x => x.id === target.code);
      target.config = categoryConfigFromValidated(v); target.name = v.name;
    }
    if (target && op.kind === 'rider_type') {
      // An untouched built-in type is not listed in the policy: its settings are the defaults.
      const t = config.riderVehicleTypes.find(x => x.key === target.key) || { key: target.key, builtIn: true, requiredDocuments: [], licenceClasses: [] };
      target.config = riderConfigFromValidated(t);
      target.name = t.name || builtInRiderVehicleDefaults(target.key)?.name || target.name;
    }
    if (target) {
      const after = op.kind === 'category' ? categoryView(target) : riderView(target);
      if (!created && canon(before) === canon(after)) failParcel('Nothing changed', 409);
      if (!created) target.version += 1;
      target.updatedBy = actor?._id || null;
      target.versions.push({ version: target.version, action: op.action, name: target.name, status: target.status, position: target.position, config: plain(target.config),
        by: actor?._id || null, byName: actorName(actor), at: new Date(), note, requestId, restoredFrom: target.$locals.restoredFrom ?? null });
      if (target.versions.length > HISTORY_CAP) target.versions = target.versions.slice(-HISTORY_CAP);
      changed.push(target);
    }
    if (!changed.length && op.kind !== 'blocking') failParcel('Nothing changed', 409);
    for (const doc of changed) await doc.save({ session });
    bumpPolicy(p, config, { actor, note: note || `${op.kind} ${op.action}${op.code ? ` ${op.code}` : ''}`, source: `vehicles:${op.kind}:${op.action}` });
    await p.save({ session });
    const after = target ? (op.kind === 'category' ? categoryView(target) : riderView(target)) : op.kind === 'blocking' ? { blockWork: config.compliance.blockWork === true } : null;
    return { p, target, kind, created, before, after, changed };
  });
  await afterPolicyChange(result.p.config);
  await auditChange({ op, result, actor, note, req, requestId, soleSuperAdmin });
  return result;
}

function bumpPolicy(p, config, { actor, note, source }) {
  p.version += 1; p.config = config;
  p.history.push({ version: p.version, config, by: actor?._id, at: new Date(), note: String(note || '').slice(0, 500), source });
  if (p.history.length > POLICY_HISTORY_CAP) p.history = p.history.slice(-POLICY_HISTORY_CAP);
}

/** The parcel settings form save (the existing editor), with vehicles taken from the records once switched over. */
async function applyPolicySave(p, op, { actor, note, session, source = 'settings', mustChange = false }) {
  if (op.baseVersion !== p.version) failParcel('Policy changed; reload', 409);
  const input = plain(op.input || {});
  // Booking types and the service name have their own screen (services/parcelBookingTypes.service.js): the form and
  // a settings version restore always keep the current ones.
  input.bookingTypes = plain(p.config?.bookingTypes);
  input.service = plain(p.config?.service);
  // The document-blocking switch has its own approval-guarded endpoint; the form never changes it.
  if (input.compliance && typeof input.compliance === 'object') input.compliance = { ...input.compliance, blockWork: p.config?.compliance?.blockWork === true };
  let config;
  if (catalogMigrated(p)) {
    const { categories, riderTypes } = await loadRecords(session);
    config = validateParcelPolicy(composeCatalogConfig(input, categories, riderTypes));
  } else {
    config = validateParcelPolicy(input);
    // An added rider vehicle type a rider is registered with can be closed for new registrations, never deleted.
    const kept = new Set(config.riderVehicleTypes.map(t => t.key));
    for (const t of (p.config?.riderVehicleTypes || []).filter(x => !x.builtIn && !kept.has(x.key))) {
      const riders = await DeliveryPartner.countDocuments({ vehicleType: t.key }).session(session);
      if (riders) failParcel(`${t.name || t.key} is used by ${riders} rider${riders === 1 ? '' : 's'}. Close it for new registrations instead of deleting it.`, 409);
    }
  }
  const before = plain(p.config || {});
  if (mustChange) {
    const ignore = catalogMigrated(p) ? ['effectiveAt', 'vehicles', 'riderVehicleTypes', 'bookingTypes', 'service'] : ['effectiveAt', 'bookingTypes', 'service'];
    if (canon(omit(before, ignore)) === canon(omit(plain(config), ignore))) failParcel('The settings are already the same as that version', 409);
  }
  bumpPolicy(p, config, { actor, note: note || config.approvalReference, source });
  await p.save({ session });
  return { p, kind: 'policy', before, after: plain(config) };
}

/**
 * Brings back an older version of the whole parcel settings, saved as a NEW version (history is never rewritten).
 * It goes through the same checks as a form save: the current version must still be the one the admin looked at,
 * the old settings must pass today's rules, and the document-blocking switch is never changed by it. Once vehicles
 * are records, vehicles and rider vehicle types stay as they are (each has its own versions).
 */
async function applyPolicyRestore(p, op, { actor, note, session }) {
  const v = Number(op.version);
  const h = (p.history || []).find(x => x.version === v) || failParcel('Version not found', 404);
  if (v === p.version) failParcel('That is the current version', 409);
  const text = `Restored version ${v}${note ? `: ${note}` : ''}`.slice(0, 500);
  const out = await applyPolicySave(p, { ...op, input: plain(h.config) }, { actor, note: text, session, source: 'restore', mustChange: true });
  return { ...out, restoredFrom: v };
}

async function afterPolicyChange(config) {
  // The bike-licence switch, rider types and blocking take effect at once in this process (others within a minute).
  await import('./vehicleCompliance.service.js').then(m => m.refreshRiderLicenceRule(config)).catch(() => {});
}

const flatDiff = (before, after) => {
  const keys = [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])];
  return diffAuditFields(before || {}, after || {}, keys);
};

async function auditChange({ op, result, actor, note, req, requestId, soleSuperAdmin }) {
  const { kind } = result;
  const label = kind === 'category' ? 'Vehicle' : kind === 'rider_type' ? 'Rider vehicle type' : kind === 'blocking' ? 'Document blocking' : 'Parcel settings';
  const diff = kind === 'policy' ? flatDiff(omit(result.before, ['vehicles', 'riderVehicleTypes']), omit(result.after, ['vehicles', 'riderVehicleTypes'])) : flatDiff(result.before, result.after);
  const name = result.target?.name || (kind === 'blocking' ? 'Document blocking' : 'Parcel settings');
  const changedText = op.action === 'reorder' ? 'new order' : diff.changedFields.length ? `changed: ${diff.changedFields.slice(0, 12).join(', ')}` : '';
  await recordDomainAudit({
    req, actorId: actor?._id, actorName: actor ? actorName(actor) : undefined, actorRole: actor?.role,
    module: 'parcels', action: kind === 'policy' ? (op.action === 'restore_version' ? 'parcels.policy_restored' : 'parcels.policy_updated') : `parcels.${kind}.${op.action}`,
    recordType: kind === 'category' ? 'vehicle_category' : kind === 'rider_type' ? 'rider_vehicle_type' : 'parcel_policy',
    recordId: result.target?._id ? String(result.target._id) : 'parcel', recordName: name,
    before: op.action === 'create' ? null : diff.before, after: op.action === 'create' ? result.after : diff.after,
    reason: note || undefined,
    detail: `${label} ${op.action.replace(/_/g, ' ')}${op.code ? ` (${op.code})` : ''} → parcel settings version ${result.p.version}${result.target ? `, record version ${result.target.version}` : ''}${op.version ? `, from version ${op.version}` : ''}${changedText ? `; ${changedText}` : ''}${requestId ? '; approved request' : ''}${soleSuperAdmin ? '; Sole Super Admin – no second approver' : ''}`.slice(0, 500),
  });
}

/* ------------------------------------------------------------------ sensitivity & approval --------------------- */

/** Which approval operation a change needs (or null): money, eligibility, documents, restores, blocking. */
export async function approvalOperationFor(op) {
  op = normaliseOp(op);
  if (op.kind === 'blocking') return 'compliance_blocking_change';
  if (op.action === 'restore_version') return 'vehicle_version_restore';
  if (op.action === 'reorder' || op.action === 'archive' || op.action === 'unarchive') return null;
  if (op.kind === 'policy') {
    const p = await loadPolicy();
    const before = omit(plain(p.config), [...POLICY_WORDING_FIELDS, 'vehicles', 'riderVehicleTypes', 'effectiveAt']);
    let next;
    try { next = validateParcelPolicy(plain(op.input)); } catch { return 'vehicle_config_change'; } // invalid input fails later with its own message
    const keep = catalogMigrated(p) ? [...POLICY_WORDING_FIELDS, 'vehicles', 'riderVehicleTypes', 'effectiveAt'] : [...POLICY_WORDING_FIELDS, 'effectiveAt'];
    const after = omit(next, keep);
    if (!catalogMigrated(p)) { before.vehicles = p.config.vehicles; before.riderVehicleTypes = p.config.riderVehicleTypes; }
    if (after.compliance) after.compliance = { ...after.compliance, blockWork: before.compliance?.blockWork };
    return canon(before) === canon(after) ? null : 'vehicle_config_change';
  }
  if (op.action === 'create') return 'vehicle_config_change';
  // update: build the whole policy with the change, validate it, and compare what the rules really become.
  const p = await loadPolicy();
  const { categories, riderTypes } = await loadRecords();
  const list = op.kind === 'category' ? categories : riderTypes;
  const rec = list.find(x => (x.code || x.key) === op.code);
  if (!rec) failParcel('Not found', 404);
  const input = op.input || {};
  const beforeConfig = validateParcelPolicy(composeCatalogConfig(p.config, categories, riderTypes));
  if (op.kind === 'category') {
    rec.config = omit(input, ['id', 'code', 'name', 'status', 'enabled']);
    if (typeof input.name === 'string' && input.name.trim()) rec.name = input.name.trim();
    if (['active', 'inactive', 'hidden'].includes(input.status) && rec.status !== 'archived') rec.status = input.status;
  } else {
    rec.config = { ...omit(input, ['key', 'code', 'builtIn']), ...(rec.builtIn ? { builtIn: true } : {}) };
  }
  let afterConfig;
  try { afterConfig = validateParcelPolicy(composeCatalogConfig(p.config, categories, riderTypes)); } catch { return 'vehicle_config_change'; } // fails later with its own message
  if (op.kind === 'category') {
    const view = c => { const v = (c.vehicles || []).find(x => x.id === op.code) || {}; return Object.fromEntries(SENSITIVE_CATEGORY_FIELDS.map(f => [f, f === 'bookingFieldCharges' ? bookingFieldCharges(v.bookingFields) : v[f] ?? null])); };
    return canon(view(beforeConfig)) === canon(view(afterConfig)) ? null : 'vehicle_config_change';
  }
  const rules = c => { const t = effectiveRiderVehicleTypes(c).find(x => x.key === op.code) || {}; return Object.fromEntries(SENSITIVE_RIDER_FIELDS.map(f => [f, Array.isArray(t[f]) ? [...t[f]].sort() : t[f] ?? null])); };
  return canon(rules(beforeConfig)) === canon(rules(afterConfig)) ? null : 'vehicle_config_change';
}

/**
 * Entry point for every admin change. Applies it, or (when approval is required and the actor is not the only
 * Super Admin) files an approval request and returns { pendingApproval }.
 */
export async function submitVehicleChange(req, op, { reason = '' } = {}) {
  op = normaliseOp(op);
  const actor = req.user;
  const note = String(reason || '').trim().slice(0, 500);
  if (op.kind === 'blocking' && !isSuperAdmin(actor)) failParcel('Only a Super Admin can switch document blocking on or off', 403);
  if (op.kind === 'policy' && op.action === 'restore_version' && !req.internalApprovalExecution) {
    // The admin compared against a version; if the settings moved on since, they must look again before restoring.
    const cur = await ParcelPolicy.findById('parcel').select('version').lean();
    if (!cur || Number(op.baseVersion) !== cur.version) failParcel(`The parcel settings changed since you opened this (now version ${cur?.version ?? 0}). Reload and compare again.`, 409);
  }
  if (req.internalApprovalExecution) return { applied: await applyOp(op, { actor, reason: note, req }) };
  const operation = await approvalOperationFor(op);
  if (!operation) return { applied: await applyOp(op, { actor, reason: note, req }) };
  const { isApprovalRequired, createApprovalRequest } = await import('./approval.service.js');
  if (!(await isApprovalRequired(operation))) {
    if (op.kind === 'blocking' && note.length < 5) failParcel('Give a reason (at least 5 characters)');
    return { applied: await applyOp(op, { actor, reason: note, req }) };
  }
  if (note.length < 5) failParcel('Give a reason (at least 5 characters). This change needs approval or a recorded reason.', 400);
  const { countActiveSuperAdmins } = await import('./recordDeleteApproval.service.js');
  if (isSuperAdmin(actor) && actor.isActive !== false && (await countActiveSuperAdmins()) <= 1) {
    return { applied: await applyOp(op, { actor, reason: note, req, soleSuperAdmin: true }), soleSuperAdmin: true };
  }
  // Freeze the record version the request was made against, so an approval can never overwrite a later change.
  const rec = await recordFor(op);
  const policy = op.kind === 'policy' || op.kind === 'blocking' ? await ParcelPolicy.findById('parcel').select('version').lean() : null;
  const frozen = { ...op, ...(rec ? { baseVersion: rec.version } : {}), ...(policy && op.kind === 'policy' ? { baseVersion: policy.version } : {}) };
  const request = await createApprovalRequest({
    input: { operation, recordId: rec?._id ? String(rec._id) : undefined, reason: note, submit: true, payload: { op: frozen } },
    req, meta: undefined,
  });
  return { pendingApproval: { requestNo: request.requestNo, _id: request._id, operation } };
}

async function recordFor(op) {
  if (op.kind === 'category' && op.code && op.action !== 'create') return VehicleCategory.findOne({ code: op.code }).select('_id version name code').lean();
  if (op.kind === 'rider_type' && op.code && op.action !== 'create') return RiderVehicleType.findOne({ key: op.code }).select('_id version name key').lean();
  return null;
}

/** For the approval request card: what the change is about. */
export async function vehicleApprovalTarget(payload) {
  const op = normaliseOp(payload?.op);
  const rec = await recordFor(op);
  const what = op.kind === 'category' ? 'Vehicle' : op.kind === 'rider_type' ? 'Rider vehicle type' : op.kind === 'blocking' ? 'Document blocking' : 'Parcel settings';
  const name = op.kind === 'blocking' ? `Document blocking ${op.on ? 'ON' : 'OFF'}` : op.kind === 'policy' && op.action === 'restore_version' ? `restore version ${op.version}` : rec?.name || op.input?.name || (op.kind === 'policy' ? 'Parcel settings' : op.code);
  return {
    recordType: op.kind === 'category' ? 'vehicle_category' : op.kind === 'rider_type' ? 'rider_vehicle_type' : 'parcel_policy',
    recordName: `${what}: ${name}`.slice(0, 200), recordRef: op.code || 'parcel',
    beforeSnapshot: { kind: op.kind, action: op.action, code: op.code || null, baseVersion: op.baseVersion ?? null, ...(op.version ? { version: op.version } : {}) },
  };
}

/** Runs an approved request (called by approval.service). The record must still be at the version it was asked for. */
export async function executeApprovedVehicleChange({ doc, executor }) {
  const op = normaliseOp(doc.payload?.op);
  const requester = await Admin.findById(doc.requestedBy).select('name email role').lean();
  const actor = { _id: executor?._id, role: executor?.role, isActive: executor?.isActive, email: executor?.email,
    name: `${actorName(executor)} (approved ${doc.requestNo}, asked by ${actorName(requester) || 'staff'})` };
  const out = await applyOp(op, { actor, reason: doc.reason, requestId: doc._id });
  return {
    afterSnapshot: { policyVersion: out.p.version, ...(out.target ? { code: out.target.code || out.target.key, version: out.target.version } : {}) },
    result: { applied: true, policyVersion: out.p.version },
  };
}

/* ------------------------------------------------------------------ versions --------------------------------- */

export async function vehicleVersions(kind, code) {
  const rec = await (kind === 'category' ? VehicleCategory.findOne({ code }) : RiderVehicleType.findOne({ key: code })).lean();
  if (!rec) failParcel('Not found', 404);
  return { code, name: rec.name, version: rec.version, versions: [...(rec.versions || [])].reverse().map(v => ({ version: v.version, action: v.action, name: v.name, status: v.status, at: v.at, byName: v.byName, note: v.note, restoredFrom: v.restoredFrom })) };
}

/** What restoring a version would change, whether the result is valid, and how many bookings are under way. */
export async function previewVehicleVersion(kind, code, version) {
  const rec = await (kind === 'category' ? VehicleCategory.findOne({ code, isDeleted: { $ne: true } }) : RiderVehicleType.findOne({ key: code, isDeleted: { $ne: true } }));
  if (!rec) failParcel('Not found', 404);
  const v = rec.versions.find(x => x.version === Number(version));
  if (!v) failParcel('Version not found', 404);
  const current = kind === 'category' ? categoryView(rec) : riderView(rec);
  const target = kind === 'category' ? categoryView({ name: v.name, status: rec.status === 'archived' ? 'archived' : (v.status || rec.status), position: rec.position, config: v.config }) : riderView({ name: v.name, position: rec.position, config: v.config });
  const diff = flatDiff(current, target);
  let valid = true, problem = '';
  try {
    const p = await loadPolicy();
    const { categories, riderTypes } = await loadRecords();
    const list = kind === 'category' ? categories : riderTypes;
    const me = list.find(x => String(x._id) === String(rec._id));
    me.config = plain(v.config); me.name = v.name; if (kind === 'category' && me.status !== 'archived' && v.status && v.status !== 'archived') me.status = v.status;
    validateParcelPolicy(composeCatalogConfig(p.config, categories, riderTypes));
  } catch (e) { valid = false; problem = e.message; }
  const activeBookings = kind === 'category' ? await ParcelDelivery.countDocuments({ 'details.vehicle.id': code, status: { $in: ACTIVE_PARCEL_STATES } }) : 0;
  const riders = kind === 'rider_type' ? await DeliveryPartner.countDocuments({ vehicleType: code, isDeleted: { $ne: true } }) : 0;
  return { code, currentVersion: rec.version, version: v.version, changedFields: diff.changedFields, before: diff.before, after: diff.after, valid, problem,
    activeBookings, riders, sensitive: true,
    note: 'Bookings already made keep the price and rules they were booked with. Only new quotes use the restored settings.' };
}

/* ------------------------------------------------------------------ parcel settings history ------------------- */

export async function policyHistory() {
  const p = await ParcelPolicy.findById('parcel').select('version history.version history.at history.by history.note history.source').lean();
  if (!p) return { version: 0, history: [] };
  const ids = [...new Set((p.history || []).map(h => String(h.by || '')).filter(Boolean))];
  const admins = new Map((await Admin.find({ _id: { $in: ids } }).select('name email').lean()).map(a => [String(a._id), a.name || a.email]));
  return { version: p.version, history: [...(p.history || [])].reverse().map(h => ({ version: h.version, at: h.at, by: admins.get(String(h.by)) || '', note: h.note || '', source: h.source || 'settings' })) };
}
export async function policyHistoryVersion(version) {
  const p = await ParcelPolicy.findById('parcel').select({ version: 1, catalogSource: 1, history: { $elemMatch: { version: Number(version) } } }).lean();
  const h = p?.history?.[0];
  if (!h) failParcel('Version not found', 404);
  const current = await ParcelPolicy.findById('parcel').select('config').lean();
  const diff = flatDiff(omit(current.config, ['vehicles', 'riderVehicleTypes']), omit(h.config, ['vehicles', 'riderVehicleTypes']));
  // Can it be restored as it is? Old settings must still pass today's rules.
  let valid = true, problem = '';
  try { validateParcelPolicy(plain(h.config)); } catch (e) { valid = false; problem = e.message || 'It does not pass the current rules'; }
  return { version: h.version, at: h.at, config: h.config, currentVersion: p.version, changedFields: diff.changedFields, before: diff.before, after: diff.after,
    vehiclesManagedSeparately: catalogMigrated(p), valid, problem };
}

/* ------------------------------------------------------------------ Recycle Bin hooks -------------------------- */

/** Recycle Bin: soft-deletes a vehicle or added rider type and removes it from the policy, in one transaction. */
export async function softDeleteVehicleRecord(recordType, id, { actorId, reason = '', requestId = null } = {}) {
  const kind = recordType === 'vehicle_category' ? 'category' : 'rider_type';
  return financialTransaction(async session => {
    const p = await loadPolicy(session);
    if (!catalogMigrated(p)) failParcel('Switch on vehicle records first', 409);
    const { categories, riderTypes } = await loadRecords(session);
    const list = kind === 'category' ? categories : riderTypes;
    const rec = list.find(x => String(x._id) === String(id));
    if (!rec) failParcel(kind === 'category' ? 'Vehicle not found' : 'Rider vehicle type not found', 404);
    if (kind === 'category' && isBuiltInVehicleCategory(rec)) failParcel(`${rec.name} is a built-in vehicle and cannot be deleted. Hide or archive it instead.`, 409);
    if (kind === 'rider_type') {
      if (rec.builtIn) failParcel('Built-in rider vehicle types cannot be deleted. Close them for new riders instead.', 409);
      const riders = await DeliveryPartner.countDocuments({ vehicleType: rec.key }).session(session);
      if (riders) failParcel(`${rec.name} is used by ${riders} rider${riders === 1 ? '' : 's'}. Close it for new registrations instead of deleting it.`, 409);
    }
    const snapshot = { status: rec.status, code: rec.code || rec.key, name: rec.name, version: rec.version };
    rec.isDeleted = true; rec.deletedAt = new Date(); rec.deletedBy = actorId || null; rec.deleteReason = String(reason || ''); rec.deleteRequestId = requestId || null;
    const config = validateParcelPolicy(composeCatalogConfig(p.config, categories, riderTypes));
    if (!config.vehicles.some(v => v.status === 'active')) failParcel('Make another vehicle active before deleting the last active one', 409);
    rec.version += 1;
    rec.versions.push({ version: rec.version, action: 'deleted', name: rec.name, status: rec.status, position: rec.position, config: plain(rec.config), by: actorId || null, at: new Date(), note: String(reason || '').slice(0, 500), requestId });
    await rec.save({ session });
    bumpPolicy(p, config, { actor: { _id: actorId }, note: `Deleted ${rec.name} (moved to the Recycle Bin)`, source: `vehicles:${kind}:delete` });
    await p.save({ session });
    return { rec, snapshot, config };
  }).then(async out => { await afterPolicyChange(out.config); return out; });
}

/** Recycle Bin restore: brings the record back (a vehicle comes back hidden) and rebuilds the policy. */
export async function restoreVehicleRecord(recordType, id, { actorId, reason = '' } = {}) {
  const kind = recordType === 'vehicle_category' ? 'category' : 'rider_type';
  return financialTransaction(async session => {
    const p = await loadPolicy(session);
    if (!catalogMigrated(p)) failParcel('Switch on vehicle records first', 409);
    const Model = kind === 'category' ? VehicleCategory : RiderVehicleType;
    const rec = await Model.findById(id).session(session);
    if (!rec || !rec.isDeleted) failParcel('Deleted record not found in Recycle Bin', 404);
    const { categories, riderTypes } = await loadRecords(session);
    rec.isDeleted = false; rec.deletedAt = null; rec.deletedBy = null; rec.deleteReason = ''; rec.deleteRequestId = null;
    if (kind === 'category' && rec.status !== 'archived') rec.status = 'hidden';
    (kind === 'category' ? categories : riderTypes).push(rec);
    const config = validateParcelPolicy(composeCatalogConfig(p.config, categories, riderTypes));
    rec.version += 1;
    rec.versions.push({ version: rec.version, action: 'restored_from_recycle_bin', name: rec.name, status: rec.status, position: rec.position, config: plain(rec.config), by: actorId || null, at: new Date(), note: String(reason || '').slice(0, 500) });
    await rec.save({ session });
    bumpPolicy(p, config, { actor: { _id: actorId }, note: `Restored ${rec.name} from the Recycle Bin`, source: `vehicles:${kind}:restore` });
    await p.save({ session });
    return { rec, config };
  }).then(async out => { await afterPolicyChange(out.config); return out; });
}

/** Permanent delete is allowed only when nothing refers to the code (no booking, rider or vehicle change). */
export async function vehicleRecordDependencies(recordType, id) {
  const Model = recordType === 'vehicle_category' ? VehicleCategory : RiderVehicleType;
  const rec = await Model.findById(id).select('code key').lean();
  if (!rec) return [];
  const deps = [];
  if (recordType === 'vehicle_category') {
    const n = await ParcelDelivery.countDocuments({ 'details.vehicle.id': rec.code });
    if (n) deps.push({ label: 'parcel bookings', count: n });
  } else {
    const [riders, changes, bookings] = await Promise.all([
      DeliveryPartner.countDocuments({ vehicleType: rec.key }),
      DeliveryPartner.countDocuments({ $or: [{ 'vehicleChanges.fromType': rec.key }, { 'vehicleChanges.toType': rec.key }] }),
      ParcelDelivery.countDocuments({ 'details.vehicle.riderVehicleTypes': rec.key }),
    ]);
    if (riders) deps.push({ label: 'riders', count: riders });
    if (changes) deps.push({ label: 'rider vehicle changes', count: changes });
    if (bookings) deps.push({ label: 'parcel bookings', count: bookings });
  }
  return deps;
}

export const isValidCode = code => CODE.test(String(code || '')) && RIDER_VEHICLE_KEY.test(String(code || ''));
