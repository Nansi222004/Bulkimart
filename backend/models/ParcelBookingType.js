import mongoose from 'mongoose';
import { softDeleteFields } from './_softDeleteFields.js';

/**
 * A parcel booking type customers pick before booking (Send Parcel, Home Shifting, Wholesale Goods …), one record
 * each (docs/BOOKING_TYPES_FLOW.md). Every change rebuilds the parcel settings' `config.bookingTypes` in the same
 * transaction and raises the settings version (services/parcelBookingTypes.service.js), so open quotes are refused
 * and every booking keeps the copy it was made under.
 *
 * The built-in Send Parcel type (code "parcel") can be hidden, never deleted. Types the admin adds go to the
 * Recycle Bin when deleted. Codes are unique for ever and never reused.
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
  restoredFrom: { type: Number, default: null },
}, { _id: false });

const parcelBookingTypeSchema = new mongoose.Schema({
  code: { type: String, required: true, trim: true, lowercase: true, immutable: true, match: /^[a-z0-9][a-z0-9_-]{0,39}$/ },
  name: { type: String, required: true, trim: true, maxlength: 40 },
  builtIn: { type: Boolean, default: false },
  status: { type: String, enum: ['shown', 'hidden'], default: 'shown', index: true },
  position: { type: Number, default: 0 },
  // Everything else, exactly as the parcel settings validate it (vehicles, checks, payment, goods, form, questions,
  // charges, boost, terms, icon, picture, description), without code / name / status / position / builtIn.
  config: { type: mongoose.Schema.Types.Mixed, default: {} },
  version: { type: Number, default: 1 },
  versions: { type: [versionSchema], default: [] },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  ...softDeleteFields(),
}, { timestamps: true, minimize: false });

parcelBookingTypeSchema.index({ code: 1 }, { unique: true });

export default mongoose.model('ParcelBookingType', parcelBookingTypeSchema);
