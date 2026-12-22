/**
 * Admin → Parcel delivery → Booking types and the service name (services/parcelBookingTypes.service.js).
 * Mounted on the admin parcel router (same permission as vehicles).
 */
import { ok } from '../utils/response.js';
import ParcelBookingType from '../models/ParcelBookingType.js';
import { failParcel } from '../services/parcelPolicy.service.js';
import { assertDirectDeleteAllowed, executeDirectSoftDelete } from '../services/recordDeleteApproval.service.js';
import {
  bookingTypesState, bookingTypeVersions, createBookingType, updateBookingType, setBookingTypeStatus,
  reorderBookingTypes, restoreBookingTypeVersion, saveServiceName,
} from '../services/parcelBookingTypes.service.js';

const noteOf = req => String(req.body?.reason || '').trim().slice(0, 500);
const done = (res, out, message) => ok(res, { policyVersion: out.p.version, ...(out.rec ? { record: { _id: out.rec._id, code: out.rec.code, name: out.rec.name, status: out.rec.status, version: out.rec.version } } : {}) }, message);

export async function state(_req, res) { return ok(res, await bookingTypesState()); }

export async function create(req, res) {
  const { code, reason, ...input } = req.body || {};
  return done(res, await createBookingType({ actor: req.user, req, code, input, note: String(reason || '').trim() }), 'Booking type added');
}

export async function update(req, res) {
  const { reason, baseVersion, ...input } = req.body || {};
  return done(res, await updateBookingType({ actor: req.user, req, code: req.params.code, input, baseVersion: Number.isSafeInteger(baseVersion) ? baseVersion : undefined, note: String(reason || '').trim() }), 'Saved');
}

export async function status(req, res) {
  const s = req.body?.status;
  return done(res, await setBookingTypeStatus({ actor: req.user, req, code: req.params.code, status: s, note: noteOf(req) }), s === 'shown' ? 'Shown to customers' : 'Hidden from customers');
}

export async function reorder(req, res) {
  return done(res, await reorderBookingTypes({ actor: req.user, req, codes: req.body?.codes, note: noteOf(req) }), 'Order saved');
}

export async function versions(req, res) { return ok(res, await bookingTypeVersions(req.params.code)); }

export async function restoreVersion(req, res) {
  return done(res, await restoreBookingTypeVersion({ actor: req.user, req, code: req.params.code, version: Number(req.params.version), note: noteOf(req) }), `Version ${req.params.version} restored as a new version`);
}

export async function service(req, res) {
  const { reason, ...input } = req.body || {};
  return done(res, await saveServiceName({ actor: req.user, req, input, note: String(reason || '').trim() }), 'Service name saved');
}

/** Moves an added booking type to the Recycle Bin (same approval rules as every other delete). */
export async function remove(req, res) {
  const rec = await ParcelBookingType.findOne({ code: String(req.params.code).toLowerCase(), isDeleted: { $ne: true } }).select('_id name builtIn').lean();
  if (!rec) failParcel('Booking type not found', 404);
  if (rec.builtIn) failParcel('Send Parcel is built in and cannot be deleted. Hide it instead.', 409);
  const gate = await assertDirectDeleteAllowed({ recordType: 'parcel_booking_type', recordId: rec._id, req, recordName: rec.name });
  const out = await executeDirectSoftDelete({ recordType: 'parcel_booking_type', recordId: rec._id, req, gate });
  return ok(res, out, `${rec.name} moved to the Recycle Bin`);
}
