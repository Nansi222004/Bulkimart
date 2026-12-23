import mongoose from 'mongoose';

/**
 * Bulkimart's own tax registration, used by the Tax reports (Admin → Reports → Tax reports): the GSTIN and state
 * decide whether GST on Bulkimart's fees is shown as CGST + SGST (same state) or IGST (other state). One document,
 * edited by a Super Admin only; every save is versioned here and written to the admin audit log.
 *
 * Nothing about the company is written into code: every value here is typed in by a Super Admin. The invoice
 * series stays empty until Bulkimart's CA confirms it, and Bulkimart's own invoices cannot be issued until it is set.
 */
const SETTINGS_FIELDS = {
  legalName: String, gstin: String, pan: String, tan: String, panDate: String, stateCode: String, address: String,
  invoicePrefix: String, creditNotePrefix: String, invoiceMode: String, b2clThresholdPaise: Number,
  caApprovedForFiling: Boolean, caApprovalNote: String,
};

const historySchema = new mongoose.Schema({
  version: Number,
  ...SETTINGS_FIELDS,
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
  tan: { type: String, default: '' },
  panDate: { type: String, default: '' }, // YYYY-MM-DD, the PAN / entity formation date
  stateCode: { type: String, default: '' }, // GST state code, e.g. "27" for Maharashtra
  address: { type: String, default: '' },
  // Bulkimart's own invoice series (empty until the CA confirms it). Numbers run per financial year.
  invoicePrefix: { type: String, default: '' },
  creditNotePrefix: { type: String, default: '' },
  invoiceMode: { type: String, enum: ['', 'transaction', 'monthly'], default: '' }, // one invoice per transaction, or one per party per month
  // GSTR-1: inter-state invoices to unregistered buyers above this value are B2CL. Null = not set (all go to B2CS).
  b2clThresholdPaise: { type: Number, default: null },
  // Off until Bulkimart's CA approves: while off, every tax export is marked "Draft – Pending CA Review".
  caApprovedForFiling: { type: Boolean, default: false },
  caApprovalNote: { type: String, default: '' },
  version: { type: Number, default: 0 },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  history: { type: [historySchema], default: [] },
}, { timestamps: true, collection: 'tax_settings' });

export const TAX_SETTINGS_KEYS = Object.keys(SETTINGS_FIELDS);
export default mongoose.models.TaxSettings || mongoose.model('TaxSettings', taxSettingsSchema);
