import mongoose from 'mongoose';

/**
 * Activity log of a seller's bulk order actions (Shop All "Accept selected" / "Start preparing" / picklist).
 * Append-only. Each order also keeps its own timeline entry from the normal per-order status change; this row
 * records the bulk request as a whole: who, when, which orders, which succeeded and why the others did not.
 */
const { Schema, model } = mongoose;

const sellerBulkActionSchema = new Schema({
  sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true, immutable: true, index: true },
  actorId: { type: Schema.Types.ObjectId, ref: 'User', immutable: true },
  action: { type: String, enum: ['accept', 'start_preparing', 'picklist', 'labels'], required: true, immutable: true },
  requested: { type: Number, required: true, immutable: true },
  succeeded: { type: [{ _id: false, orderId: Schema.Types.ObjectId, orderNo: String }], immutable: true },
  failed: { type: [{ _id: false, orderId: String, orderNo: String, reason: String }], immutable: true },
}, { timestamps: { createdAt: true, updatedAt: false } });

sellerBulkActionSchema.index({ sellerId: 1, createdAt: -1 });

const denyMutation = () => { throw new Error('Bulk action history is append-only'); };
for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
  sellerBulkActionSchema.pre(op, denyMutation);
}
sellerBulkActionSchema.pre('save', function () { if (!this.isNew) denyMutation(); });

export default model('SellerBulkAction', sellerBulkActionSchema);
