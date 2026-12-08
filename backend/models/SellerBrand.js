import mongoose from 'mongoose';

const { Schema } = mongoose;

/** A private file kept by services/serviceStorage.service.js (never public, never Cloudinary). */
const documentSchema = new Schema({
  fileId: { type: String, required: true },
  name: String,
  format: String,
  sizeBytes: Number,
  sha256: String,
  uploadedAt: Date,
}, { _id: false });

/**
 * A brand a seller registered with trademark proof (owner decisions 2026-12-08):
 *  - the brand is exclusive: only sellers with an approved registration of it can list products under it;
 *  - proof may be a registration certificate (®) or a trademark application receipt (TM, applied);
 *  - an authorised distributor/reseller may register it with the owner's authorisation letter.
 * Sellers without a trademark keep using "Generic / Unbranded" (the common brand list in Category Fields).
 */
const sellerBrandSchema = new Schema({
  sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 60 },
  /** Lower case, single spaces: "Neelam  Herbals" and "neelam herbals" are the same brand. */
  nameKey: { type: String, required: true, index: true },
  relation: { type: String, enum: ['owner', 'authorised'], required: true },
  trademarkStatus: { type: String, enum: ['registered', 'applied'], required: true },
  trademarkNumber: { type: String, required: true, trim: true, maxlength: 30 },
  trademarkClass: { type: Number, min: 1, max: 45 },
  /** The trademark holder as written on the certificate or application (the seller, or the brand owner). */
  holderName: { type: String, required: true, trim: true, maxlength: 120 },
  note: { type: String, trim: true, maxlength: 500 },
  documents: {
    proof: { type: documentSchema, required: true },
    authorisation: { type: documentSchema },
  },
  status: { type: String, enum: ['pending', 'approved', 'rejected', 'revoked', 'withdrawn'], default: 'pending', index: true },
  reviewNote: { type: String, trim: true, maxlength: 500 },
  reviewedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
  reviewedAt: Date,
  history: [{
    _id: false,
    at: { type: Date, default: Date.now },
    status: String,
    actorType: { type: String, enum: ['seller', 'admin', 'system'] },
    actorId: Schema.Types.ObjectId,
    note: String,
  }],
}, { timestamps: true });

// One live (pending or approved) registration of a brand per seller.
sellerBrandSchema.index({ sellerId: 1, nameKey: 1 }, { unique: true, partialFilterExpression: { status: { $in: ['pending', 'approved'] } } });
sellerBrandSchema.index({ nameKey: 1, status: 1 });

export const brandKey = (name) => String(name || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export default mongoose.models.SellerBrand || mongoose.model('SellerBrand', sellerBrandSchema);
