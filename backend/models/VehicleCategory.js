import mongoose from 'mongoose';
import { softDeleteFields } from './_softDeleteFields.js';

/**
 * A parcel vehicle category customers can book (Bike, Auto, Mini truck …), one record each.
 *
 * Source of truth once the parcel policy is switched to vehicle records (ParcelPolicy.catalogSource = 'records').
 * Every change rebuilds the parcel policy's `config.vehicles` in the same transaction and raises the policy version,
 * so pricing, booking, assignment and the apps keep reading exactly what they read before, and open quotes made
 * under the old settings are refused at booking ("Policy changed; request a new quotation").
 *
 * `code` is the vehicle id customers' bookings and riders' offers carry. It never changes and is never reused:
 * the unique index covers deleted records too, and a record can only be removed for good while nothing refers to it.
 *
 * Status: active (bookable), inactive (shown greyed "Not available"), hidden (not shown), archived (kept for
 * history, not offered for new bookings, left out of the policy). Deleted records sit in the Recycle Bin.
 */
const versionSchema = new mongoose.Schema({
  version: { type: Number, required: true },
  action: { type: String, maxlength: 40, default: 'update' },
  name: String,
  status: String,
  position: Number,
  config: mongoose.Schema.Types.Mixed,
  by: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  byName: { type: String, default: '' },
  at: { type: Date, default: Date.now },
  note: { type: String, maxlength: 500, default: '' },
  requestId: { type: mongoose.Schema.Types.ObjectId, ref: 'ApprovalRequest', default: null },
  restoredFrom: { type: Number, default: null },
}, { _id: false });

export const VEHICLE_CATEGORY_STATUSES = ['active', 'inactive', 'hidden', 'archived'];

const vehicleCategorySchema = new mongoose.Schema({
  code: { type: String, required: true, trim: true, lowercase: true, immutable: true, match: /^[a-z0-9][a-z0-9_-]{0,39}$/ },
  name: { type: String, required: true, trim: true, maxlength: 60 },
  status: { type: String, enum: VEHICLE_CATEGORY_STATUSES, default: 'active', index: true },
  // Came over from the parcel settings at switch-on: hide or archive only, never delete (client 2026-12-22).
  builtIn: { type: Boolean, default: false },
  // List order (the admin's arrows). The optional customer display order lives in config.sortOrder, as before.
  position: { type: Number, default: 0 },
  // Everything else the vehicle carries, exactly as the parcel policy validates it (rates, capacity, rider types,
  // booking questions, documents …), without id / name / status.
  config: { type: mongoose.Schema.Types.Mixed, required: true },
  version: { type: Number, default: 1 },
  versions: { type: [versionSchema], default: [] },
  archivedAt: { type: Date, default: null },
  archivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  ...softDeleteFields(),
}, { timestamps: true, minimize: false });

// Unique for ever, deleted records included: a code is never handed to a different vehicle.
vehicleCategorySchema.index({ code: 1 }, { unique: true });

export default mongoose.model('VehicleCategory', vehicleCategorySchema);
