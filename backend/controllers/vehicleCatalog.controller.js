/**
 * Admin → Parcel delivery → Vehicles: vehicle categories and rider vehicle types as records
 * (services/vehicleCatalog.service.js). Mounted on the admin parcel router (manage_finance, module "parcels").
 */
import { ok } from '../utils/response.js';
import { isSuperAdmin } from '../constants/adminPermissions.js';
import VehicleCategory from '../models/VehicleCategory.js';
import RiderVehicleType from '../models/RiderVehicleType.js';
import { failParcel } from '../services/parcelPolicy.service.js';
import { recordDomainAudit } from '../services/auditDiff.service.js';
import { assertDirectDeleteAllowed, executeDirectSoftDelete } from '../services/recordDeleteApproval.service.js';
import {
  vehicleCatalogState, switchToVehicleRecords, switchBackToPolicy, submitVehicleChange,
  vehicleVersions, previewVehicleVersion, policyHistory, policyHistoryVersion, isBuiltInVehicleCategory,
} from '../services/vehicleCatalog.service.js';

const KIND = { categories: 'category', 'rider-types': 'rider_type' };
const kindOf = req => KIND[req.params.kind] || failParcel('Unknown list', 404);
const reasonOf = req => String(req.body?.reason || '').trim();

/** 200 with the result, or 202 when the change waits for Super Admin approval. */
const reply = (res, out, message) => {
  if (out.pendingApproval) {
    return res.status(202).json({ success: true, message: `Sent for Super Admin approval (${out.pendingApproval.requestNo}). Nothing changes until it is approved.`, data: { pendingApproval: out.pendingApproval } });
  }
  const r = out.applied;
  return ok(res, {
    policyVersion: r.p.version,
    ...(r.target ? { record: { _id: r.target._id, code: r.target.code || r.target.key, name: r.target.name, status: r.target.status, version: r.target.version } } : {}),
    ...(out.soleSuperAdmin ? { soleSuperAdmin: true } : {}),
  }, message);
};

export async function state(req, res) { return ok(res, await vehicleCatalogState(req.user)); }

export async function switchOn(req, res) {
  if (!isSuperAdmin(req.user)) failParcel('Only a Super Admin can switch on vehicle records', 403);
  const apply = req.body?.apply === true;
  const out = await switchToVehicleRecords({ actor: req.user, apply });
  if (apply && out.switched) {
    await recordDomainAudit({ req, module: 'parcels', action: 'parcels.vehicle_records_switched_on', recordType: 'parcel_policy', recordId: 'parcel', recordName: 'Vehicle records',
      after: { vehicles: out.vehicles.length, riderTypes: out.riderTypes.length }, reason: reasonOf(req) || undefined,
      detail: `Vehicles and rider vehicle types moved into records (${out.vehicles.length} vehicles, ${out.riderTypes.length} rider types); parcel settings version ${out.policyVersion} unchanged` });
  }
  return ok(res, out, apply ? 'Vehicle records are switched on' : 'Dry run: nothing was changed');
}

export async function switchOff(req, res) {
  if (!isSuperAdmin(req.user)) failParcel('Only a Super Admin can switch vehicle records off', 403);
  if (reasonOf(req).length < 5) failParcel('Give a reason (at least 5 characters)');
  const out = await switchBackToPolicy({ actor: req.user });
  if (out.switchedBack) {
    await recordDomainAudit({ req, module: 'parcels', action: 'parcels.vehicle_records_switched_off', recordType: 'parcel_policy', recordId: 'parcel', recordName: 'Vehicle records',
      reason: reasonOf(req), detail: `Vehicles are edited inside the parcel settings again (rollback); parcel settings version ${out.policyVersion}` });
  }
  return ok(res, out, 'Vehicles are edited in the parcel settings again');
}

export async function create(req, res) {
  const kind = kindOf(req);
  const { code, reason, ...input } = req.body || {};
  const out = await submitVehicleChange(req, { kind, action: 'create', code, input }, { reason });
  return reply(res, out, 'Added');
}

export async function update(req, res) {
  const kind = kindOf(req);
  const { reason, baseVersion, ...input } = req.body || {};
  const out = await submitVehicleChange(req, { kind, action: 'update', code: req.params.code, input, baseVersion }, { reason });
  return reply(res, out, 'Saved');
}

export async function archive(req, res) {
  if (kindOf(req) !== 'category') failParcel('Only vehicles can be archived. Close a rider vehicle type for new riders instead.');
  const out = await submitVehicleChange(req, { kind: 'category', action: req.body?.archived === false ? 'unarchive' : 'archive', code: req.params.code, baseVersion: req.body?.baseVersion }, { reason: req.body?.reason });
  return reply(res, out, req.body?.archived === false ? 'Back from the archive (hidden until you show it)' : 'Archived');
}

export async function reorder(req, res) {
  const kind = kindOf(req);
  const out = await submitVehicleChange(req, { kind, action: 'reorder', codes: req.body?.codes }, { reason: req.body?.reason });
  return reply(res, out, 'Order saved');
}

export async function versions(req, res) { return ok(res, await vehicleVersions(kindOf(req), String(req.params.code).toLowerCase())); }
export async function preview(req, res) { return ok(res, await previewVehicleVersion(kindOf(req), String(req.params.code).toLowerCase(), Number(req.params.version))); }

export async function restoreVersion(req, res) {
  const kind = kindOf(req);
  const out = await submitVehicleChange(req, { kind, action: 'restore_version', code: req.params.code, version: Number(req.params.version), baseVersion: req.body?.baseVersion }, { reason: req.body?.reason });
  return reply(res, out, `Version ${req.params.version} restored as a new version`);
}

/** Moves a vehicle or an added rider type to the Recycle Bin (same approval rules as every other delete). */
export async function remove(req, res) {
  const kind = kindOf(req);
  const code = String(req.params.code).toLowerCase();
  const rec = kind === 'category'
    ? await VehicleCategory.findOne({ code, isDeleted: { $ne: true } }).select('_id name builtIn versions.action').lean()
    : await RiderVehicleType.findOne({ key: code, isDeleted: { $ne: true } }).select('_id name builtIn').lean();
  if (!rec) failParcel('Not found', 404);
  if (kind === 'category' && isBuiltInVehicleCategory(rec)) failParcel(`${rec.name} is a built-in vehicle and cannot be deleted. Hide or archive it instead.`, 409);
  if (rec.builtIn) failParcel('Built-in rider vehicle types cannot be deleted. Close them for new riders instead.', 409);
  const recordType = kind === 'category' ? 'vehicle_category' : 'rider_vehicle_type';
  const gate = await assertDirectDeleteAllowed({ recordType, recordId: rec._id, req, recordName: rec.name });
  const out = await executeDirectSoftDelete({ recordType, recordId: rec._id, req, gate });
  return ok(res, out, `${rec.name} moved to the Recycle Bin`);
}

export async function blocking(req, res) {
  const out = await submitVehicleChange(req, { kind: 'blocking', action: 'set_blocking', on: req.body?.on === true }, { reason: req.body?.reason });
  return reply(res, out, req.body?.on === true ? 'Riders with missing, rejected or expired documents are now blocked' : 'Document checks now only warn');
}

export async function history(_req, res) { return ok(res, await policyHistory()); }
export async function historyVersion(req, res) { return ok(res, await policyHistoryVersion(Number(req.params.version))); }
/** Restores an older parcel settings version as a new version (Super Admin approval: vehicle_version_restore). */
export async function restorePolicyVersion(req, res) {
  const out = await submitVehicleChange(req, { kind: 'policy', action: 'restore_version', version: Number(req.params.version), baseVersion: Number(req.body?.baseVersion) }, { reason: req.body?.reason });
  return reply(res, out, `Version ${req.params.version} restored as a new version`);
}
