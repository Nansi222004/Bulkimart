import mongoose from 'mongoose';

const { Schema, model } = mongoose;

/**
 * Admin-controlled temporary pause of Bulkimart Pickup (Admin → FBB → Pickups), one document (key 'pickup_service').
 * No document, or paused=false, means pickups run normally. While paused, sellers cannot request a new stock pickup
 * or buy an FBB subscription (services/fbbPickupService.service.js). Nothing else is affected: existing pickups,
 * receiving, warehouse stock, orders, dispatch, delivery, returns, payments and history carry on as usual.
 * `history` keeps every pause and resume with the admin and reason.
 */
const changeSchema = new Schema({
  at: { type: Date, default: Date.now },
  paused: { type: Boolean, required: true },
  reason: { type: String, trim: true, maxlength: 300 },
  adminId: { type: Schema.Types.ObjectId, ref: 'Admin' },
}, { _id: false });

const fbbPickupServiceSettingSchema = new Schema({
  key: { type: String, required: true, unique: true, default: 'pickup_service' },
  paused: { type: Boolean, default: false },
  reason: { type: String, trim: true, maxlength: 300 },
  pausedAt: Date,
  pausedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
  history: { type: [changeSchema], default: [] },
}, { timestamps: true });

export default model('FbbPickupServiceSetting', fbbPickupServiceSettingSchema);
