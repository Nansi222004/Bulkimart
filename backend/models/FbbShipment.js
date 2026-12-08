import mongoose from 'mongoose';

/**
 * Stock on its way from a seller to a Bulkimart warehouse (FBB inbound).
 *
 * Two kinds, told apart by `pickupMode` (absent on old records = `seller_dispatch`):
 *   - bulkimart_pickup (the only kind sellers can create now): the seller requests a pickup under an active
 *     FBB pickup subscription; Bulkimart schedules a rider or driver, collects it and brings it in.
 *       pickup_requested → pickup_scheduled → in_transit → received
 *       pickup_requested | pickup_scheduled → cancelled  (before collection; the pickup allowance is restored once)
 *   - seller_dispatch (historical, read only for new work): the seller's old "I've sent stock" notice with their
 *     own courier. Created as in_transit.
 *
 * A shipment never changes stock or charges. Stock still comes only from the receipt the warehouse counts and
 * posts (models/WarehouseReceipt.js). "Count this delivery" links a draft receipt here (`receiptId`, status
 * stays in_transit); only posting that receipt moves the shipment to `received`, in the same transaction as the
 * stock. Cancelling the draft unlinks it again.
 */
const { Schema, model } = mongoose;

export const SHIPMENT_STATUSES = ['pickup_requested', 'pickup_scheduled', 'in_transit', 'received', 'cancelled'];
export const PICKUP_SLOTS = ['09-12', '12-15', '15-18', '18-21'];
export const PICKUP_SLOT_LABELS = { '09-12': '9 AM – 12 PM', '12-15': '12 PM – 3 PM', '15-18': '3 PM – 6 PM', '18-21': '6 PM – 9 PM' };

const lineSchema = new Schema({
  productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
  variantId: { type: Schema.Types.ObjectId, required: true },
  productName: String,
  variantName: String,
  qty: { type: Number, required: true, min: 1, max: 100000 },
}, { _id: false });

const addressSchema = new Schema({
  storeName: String,
  contactName: String,
  phone: String,
  line: String,
  city: String,
  state: String,
  pincode: String,
  lat: Number,
  lng: Number,
}, { _id: false });

const documentSchema = new Schema({
  fileId: String,
  name: String,
  format: String,
  sizeBytes: Number,
  sha256: String,
  uploadedAt: Date,
}, { _id: false });

const dispatchSchema = new Schema({
  // rider = a Bulkimart delivery partner; manual = a driver or vehicle the admin arranged outside the app;
  // courier = a courier company the admin booked outside the app (courier name + AWB, shown to the seller for tracking).
  method: { type: String, enum: ['rider', 'manual', 'courier'] },
  courierName: String,
  awbNumber: String,
  partnerId: { type: Schema.Types.ObjectId, ref: 'DeliveryPartner' },
  driverName: String,
  driverPhone: String,
  vehicleNo: String,
  pickupDate: String, // YYYY-MM-DD, India time
  slot: { type: String, enum: PICKUP_SLOTS },
  notes: String,
  assignedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
  assignedAt: Date,
}, { _id: false });

const historySchema = new Schema({
  at: { type: Date, default: Date.now },
  status: String,
  action: String,
  actorType: { type: String, enum: ['seller', 'admin', 'system'] },
  actorId: Schema.Types.ObjectId,
  note: String,
}, { _id: false });

const shipmentSchema = new Schema({
  shipmentNo: { type: String, required: true, unique: true },
  sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', required: true },
  warehouseId: { type: Schema.Types.ObjectId, ref: 'Warehouse', required: true },
  // Retries of the same submit return the first shipment instead of creating a second one.
  idempotencyKey: { type: String, required: true },
  status: { type: String, enum: SHIPMENT_STATUSES, default: 'in_transit' },
  pickupMode: { type: String, enum: ['seller_dispatch', 'bulkimart_pickup'] },
  lines: { type: [lineSchema], validate: [(v) => v.length > 0 && v.length <= 50, 'A shipment needs 1–50 products'] },
  // Seller's own courier (historical seller_dispatch notices only).
  courier: { type: String, trim: true, maxlength: 80 },
  trackingNo: { type: String, trim: true, maxlength: 80 },
  invoiceNo: { type: String, trim: true, maxlength: 80 },
  expectedBy: Date,
  note: { type: String, trim: true, maxlength: 300 },

  // ---- Bulkimart pickup ----
  subscriptionId: { type: Schema.Types.ObjectId, ref: 'SellerFbbSubscription' },
  // True once this request used one pickup of the subscription; allowanceRestoredAt is set when it is given back.
  allowanceConsumed: { type: Boolean },
  allowanceRestoredAt: Date,
  // Copied from the seller's store profile when requested; later profile edits do not change it.
  pickupAddress: addressSchema,
  packageDetails: {
    boxes: { type: Number, min: 1, max: 10000 },
    totalWeightKg: { type: Number, min: 0.1, max: 100000 },
    lengthCm: { type: Number, min: 1, max: 1000 },
    widthCm: { type: Number, min: 1, max: 1000 },
    heightCm: { type: Number, min: 1, max: 1000 },
  },
  preferredPickupDate: String, // YYYY-MM-DD, India time
  preferredSlot: { type: String, enum: PICKUP_SLOTS },
  invoiceDocument: documentSchema,
  pickupDispatch: dispatchSchema,
  scheduledAt: Date,
  pickedUpAt: Date,
  pickedUpBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
  cancellation: {
    actorType: { type: String, enum: ['seller', 'admin'] },
    actorId: Schema.Types.ObjectId,
    reason: { type: String, maxlength: 300 },
    at: Date,
  },
  history: [historySchema],

  // ---- warehouse ----
  receiptId: { type: Schema.Types.ObjectId, ref: 'WarehouseReceipt' },
  countingStartedAt: Date,
  receivedAt: Date,
  cancelledAt: Date,
}, { timestamps: true });

shipmentSchema.index({ sellerId: 1, idempotencyKey: 1 }, { unique: true });
shipmentSchema.index({ sellerId: 1, createdAt: -1 });
shipmentSchema.index({ status: 1, createdAt: -1 });
shipmentSchema.index({ receiptId: 1 }, { sparse: true });

export default model('FbbShipment', shipmentSchema);
