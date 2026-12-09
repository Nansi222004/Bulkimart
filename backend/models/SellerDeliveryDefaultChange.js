import mongoose from 'mongoose';
import { DELIVERY_METHODS } from '../constants/enums.js';

/**
 * Audit trail of a seller's DEFAULT delivery method (Seller.defaultDeliveryMethod) changing after registration.
 * Append-only. Only new products follow the default: existing products and orders are never touched by it.
 */
const { Schema, model } = mongoose;

const sellerDeliveryDefaultChangeSchema = new Schema({
  sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true, immutable: true },
  from: { type: String, enum: DELIVERY_METHODS, required: true, immutable: true },
  to: { type: String, enum: DELIVERY_METHODS, required: true, immutable: true },
  actorType: { type: String, enum: ['seller', 'admin'], required: true, immutable: true },
  actorId: { type: Schema.Types.ObjectId, immutable: true },
  // FBB only: the charge version the seller accepted when choosing it.
  fbbChargeVersionAccepted: { type: Number, immutable: true },
  // Leaving FBB while its application was still waiting for Bulkimart withdraws that application.
  fbbApplicationWithdrawn: { type: Boolean, immutable: true },
}, { timestamps: { createdAt: true, updatedAt: false } });

sellerDeliveryDefaultChangeSchema.index({ sellerId: 1, createdAt: -1 });

const denyMutation = () => { throw new Error('Default delivery method history is append-only'); };
for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
  sellerDeliveryDefaultChangeSchema.pre(op, denyMutation);
}
sellerDeliveryDefaultChangeSchema.pre('save', function () { if (!this.isNew) denyMutation(); });

export default model('SellerDeliveryDefaultChange', sellerDeliveryDefaultChangeSchema);
