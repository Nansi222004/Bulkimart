import mongoose from 'mongoose';
import { softDeleteFields } from './_softDeleteFields.js';

/**
 * A vehicle a delivery partner can register with (Bicycle, Bike … and types the admin adds), one record each.
 *
 * Source of truth once the parcel policy is switched to vehicle records; every change rebuilds the policy's
 * `config.riderVehicleTypes` in the same transaction (see services/vehicleCatalog.service.js). The six built-in
 * types always exist and can never be deleted; their legal rules (motor vehicle, driving licence) stay in code.
 * `key` is what riders' profiles store: it never changes and is never reused.
 */
const versionSchema = new mongoose.Schema({
  version: { type: Number, required: true },
  action: { type: String, maxlength: 40, default: 'update' },
  name: String,
  position: Number,
  config: mongoose.Schema.Types.Mixed,
  by: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  byName: { type: String, default: '' },
  at: { type: Date, default: Date.now },
  note: { type: String, maxlength: 500, default: '' },
  requestId: { type: mongoose.Schema.Types.ObjectId, ref: 'ApprovalRequest', default: null },
  restoredFrom: { type: Number, default: null },
}, { _id: false });

const riderVehicleTypeSchema = new mongoose.Schema({
  key: { type: String, required: true, trim: true, lowercase: true, immutable: true, match: /^[a-z0-9][a-z0-9_-]{0,39}$/ },
  name: { type: String, required: true, trim: true, maxlength: 40 },
  builtIn: { type: Boolean, default: false, immutable: true },
  position: { type: Number, default: 0 },
  // The type's settings exactly as the parcel policy validates them (riderVehicleTypes entry), without key.
  config: { type: mongoose.Schema.Types.Mixed, required: true },
  version: { type: Number, default: 1 },
  versions: { type: [versionSchema], default: [] },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  ...softDeleteFields(),
}, { timestamps: true, minimize: false });

riderVehicleTypeSchema.index({ key: 1 }, { unique: true });

export default mongoose.model('RiderVehicleType', riderVehicleTypeSchema);
