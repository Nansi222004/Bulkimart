import mongoose from 'mongoose';
import { approvalSchema, changeSchema } from './TaxRule.js';

const { Schema } = mongoose;

/**
 * One record the accounts team enters by hand for the tax reports (Tax reports → Accounts entries): a purchase bill,
 * a GST / TDS / TCS challan, a return-filing row, a TDS certificate received, an expense, or a vendor / CA / CS
 * invoice. The fields of each type are defined in taxCompliance.service.js (ENTRY_TYPES) and validated there;
 * money is stored in integer paise.
 *
 * Maker-checker: every new or changed entry is 'pending' until a different admin approves it, and only approved
 * entries count in the reports. Corrections keep every earlier version in `history`; nothing is ever deleted
 * (a wrong entry is cancelled with a reason).
 */
const attachmentSchema = new Schema({
  ref: { type: String, required: true }, // media:<id> (private, signed links only)
  name: String,
  mime: String,
  sizeBytes: Number,
  by: { type: Schema.Types.ObjectId, ref: 'Admin' },
  byName: String,
  at: Date,
}, { _id: true });

const taxEntrySchema = new Schema({
  type: { type: String, required: true, enum: ['purchase_bill', 'gst_challan', 'filing', 'tds_receivable', 'expense', 'payee_invoice'] },
  data: { type: Schema.Types.Mixed, default: {} },
  date: { type: Date, required: true }, // the entry's main date (bill date, payment date, due date …), for period filters
  month: { type: String, required: true }, // YYYY-MM of the tax period the entry belongs to
  summary: { type: String, default: '' }, // short text for lists and the document index
  status: { type: String, enum: ['pending', 'approved', 'rejected', 'cancelled'], default: 'pending' },
  approval: { type: approvalSchema, default: () => ({}) },
  attachments: { type: [attachmentSchema], default: [] },
  version: { type: Number, default: 1 },
  history: { type: [changeSchema], default: [] },
}, { timestamps: true, collection: 'tax_entries', minimize: false });

taxEntrySchema.index({ type: 1, date: 1 });
taxEntrySchema.index({ type: 1, month: 1, status: 1 });
taxEntrySchema.index({ status: 1, updatedAt: -1 });

export default mongoose.models.TaxEntry || mongoose.model('TaxEntry', taxEntrySchema);
