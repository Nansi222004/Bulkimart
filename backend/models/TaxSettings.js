import mongoose from 'mongoose';

/**
 * Bulkimart's own tax registration, used by the Tax reports (Admin → Reports → Tax reports): the GSTIN and state
 * decide whether GST on Bulkimart's fees is shown as CGST + SGST (same state) or IGST (other state). One document,
 * edited by a Super Admin only; every save is versioned here and written to the admin audit log.
 */
const historySchema = new mongoose.Schema({
  version: Number,
  legalName: String, gstin: String, pan: String, stateCode: String, address: String,
  by: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
  byName: String,
  at: Date,
  reason: String,
}, { _id: false });

const taxSettingsSchema = new mongoose.Schema({
  _id: { type: String, default: 'bulkimart' },
  legalName: { type: String, default: '' },
  gstin: { type: String, default: '' },
  pan: { type: String, default: '' },
  stateCode: { type: String, default: '' }, // GST state code, e.g. "27" for Maharashtra
  address: { type: String, default: '' },
  version: { type: Number, default: 0 },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  history: { type: [historySchema], default: [] },
}, { timestamps: true, collection: 'tax_settings' });

export default mongoose.models.TaxSettings || mongoose.model('TaxSettings', taxSettingsSchema);
