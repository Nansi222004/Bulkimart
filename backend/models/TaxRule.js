import mongoose from 'mongoose';

const { Schema } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * One version of a tax rule (Tax reports → Tax rules). Rates and classifications are never written into code: a
 * finance admin enters them here, a different admin approves them (maker-checker), and each rule is marked either
 * "Pending CA Review" or "CA approved". A change is a NEW version with its own effective date; old versions stay,
 * so a report for an earlier period uses the rule that applied then.
 *
 *  fee_gst – GST on one of Bulkimart's own fees (key = income type, e.g. commission, parcel, fbb_subscription)
 *  tcs     – GST TCS under section 52 on sellers' supplies (key = 'gst_tcs')
 *  tds     – income-tax TDS (key = a short code the admin chooses, e.g. '194O_sellers')
 */
export const approvalSchema = new Schema({
  status: { type: String, enum: ['pending', 'approved', 'rejected', 'withdrawn'], default: 'pending' },
  makerId: { type: ObjectId, ref: 'Admin' },
  makerName: String,
  makerAt: Date,
  checkerId: { type: ObjectId, ref: 'Admin' },
  checkerName: String,
  checkerAt: Date,
  note: String, // the checker's reason (always given on reject)
}, { _id: false });

export const changeSchema = new Schema({
  version: Number,
  action: String, // created | edited | approved | rejected | withdrawn | cancelled | attachment_added | attachment_removed
  by: { type: ObjectId, ref: 'Admin' },
  byName: String,
  at: Date,
  reason: String,
  before: Schema.Types.Mixed,
  after: Schema.Types.Mixed,
}, { _id: false });

const taxRuleSchema = new Schema({
  kind: { type: String, enum: ['fee_gst', 'tcs', 'tds'], required: true },
  key: { type: String, required: true, trim: true, maxlength: 60 },
  label: { type: String, default: '', maxlength: 120 },
  effectiveFrom: { type: String, required: true }, // YYYY-MM-DD (India day)
  effectiveTo: { type: String, default: '' }, // YYYY-MM-DD or '' = open
  caStatus: { type: String, enum: ['pending_ca', 'ca_approved'], default: 'pending_ca' },
  // fee_gst
  taxability: { type: String, enum: ['taxable', 'exempt', 'nil', 'non_gst', ''], default: '' },
  sac: { type: String, default: '' },
  ratePercent: { type: Number, default: null }, // GST rate (fee_gst), TCS total rate (tcs), TDS rate with PAN (tds)
  priceMode: { type: String, enum: ['inclusive', 'exclusive', ''], default: '' },
  invoiceRequired: { type: Boolean, default: false },
  rcm: { type: Boolean, default: false },
  valuation: { type: String, enum: ['full_fare', 'margin', ''], default: '' }, // parcel / legal: GST on the whole fare or only Bulkimart's share
  // tcs
  appliesTo: { type: String, enum: ['registered', 'all', ''], default: '' },
  // tds
  section: { type: String, default: '' },
  payeeType: { type: String, enum: ['seller', 'rider', 'professional', 'contractor', 'other', ''], default: '' },
  transactionType: { type: String, default: '' },
  noPanRatePercent: { type: Number, default: null },
  base: { type: String, enum: ['gross', 'taxable', ''], default: '' }, // TDS on the amount with GST, or without it
  thresholdPaise: { type: Number, default: null }, // yearly threshold below which listed business types are exempt
  thresholdBusinessTypes: { type: [String], default: [] },
  notes: { type: String, default: '', maxlength: 1000 },
  approval: { type: approvalSchema, default: () => ({}) },
  // An approved version with the same type, key and start date replaces this one (a correction); it then stops applying.
  supersededBy: { type: ObjectId, ref: 'TaxRule', default: null },
  version: { type: Number, default: 1 },
  history: { type: [changeSchema], default: [] },
}, { timestamps: true, collection: 'tax_rules' });

taxRuleSchema.index({ kind: 1, key: 1, effectiveFrom: -1 });
taxRuleSchema.index({ 'approval.status': 1, updatedAt: -1 });

export default mongoose.models.TaxRule || mongoose.model('TaxRule', taxRuleSchema);
