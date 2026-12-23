import mongoose from 'mongoose';

const { Schema } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * Bulkimart's OWN GST invoice or credit note for its fees (commission, parcel, ads, subscriptions …). Sellers'
 * invoices for their goods are TaxInvoice; this is the other side. Issued from Tax reports → Bulkimart invoices,
 * once Bulkimart's GSTIN and invoice series are set, either one per transaction or one per party per month
 * (Tax settings → invoice mode). Immutable once issued: a correction is a credit note.
 *
 * `supplier` is a snapshot of Tax settings at the time of issue, so later changes never alter an issued invoice.
 */
const partySchema = new Schema({ type: String, name: String, gstin: String, pan: String, stateCode: String, stateName: String }, { _id: false });

const bulkimartInvoiceSchema = new Schema({
  kind: { type: String, enum: ['invoice', 'credit_note'], required: true },
  number: { type: String, required: true },
  financialYear: { type: String, required: true },
  sequence: { type: Number, required: true },
  issuedAt: { type: Date, required: true }, // the document date
  month: { type: String, required: true }, // YYYY-MM the supply belongs to
  stream: { type: String, required: true }, // income type (taxReports STREAMS key)
  mode: { type: String, enum: ['transaction', 'monthly'], required: true },
  sourceKey: { type: String, required: true }, // stops the same income being invoiced twice
  sources: { type: [String], default: [] }, // income-register document ids covered
  party: { type: partySchema, default: () => ({}) },
  supplier: { type: Schema.Types.Mixed, default: {} },
  placeOfSupply: { code: String, name: String },
  sac: { type: String, default: '' },
  description: { type: String, default: '' },
  ratePercent: { type: Number, default: 0 },
  taxablePaise: { type: Number, required: true },
  cgstPaise: { type: Number, default: 0 },
  sgstPaise: { type: Number, default: 0 },
  igstPaise: { type: Number, default: 0 },
  totalPaise: { type: Number, required: true },
  reverseCharge: { type: Boolean, default: false },
  linkedInvoiceId: { type: ObjectId, ref: 'BulkimartInvoice', default: null }, // credit note → original invoice
  linkedInvoiceNumber: { type: String, default: '' },
  ruleId: { type: ObjectId, ref: 'TaxRule', default: null },
  caStatus: { type: String, enum: ['pending_ca', 'ca_approved'], default: 'pending_ca' }, // of the rule used, at issue
  createdBy: { type: ObjectId, ref: 'Admin' },
  createdByName: String,
}, { timestamps: true, collection: 'bulkimart_invoices' });

bulkimartInvoiceSchema.index({ sourceKey: 1 }, { unique: true });
bulkimartInvoiceSchema.index({ kind: 1, financialYear: 1, sequence: 1 }, { unique: true });
bulkimartInvoiceSchema.index({ issuedAt: 1 });

bulkimartInvoiceSchema.pre(['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne'], function blockEdits() {
  throw new Error('Bulkimart invoices are immutable');
});

const counterSchema = new Schema({ _id: String, sequence: { type: Number, default: 0 }, until: Date }, { collection: 'bulkimart_invoice_counters' });

export const BulkimartInvoiceCounter = mongoose.models.BulkimartInvoiceCounter || mongoose.model('BulkimartInvoiceCounter', counterSchema);
export default mongoose.models.BulkimartInvoice || mongoose.model('BulkimartInvoice', bulkimartInvoiceSchema);
