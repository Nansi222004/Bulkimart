import mongoose from 'mongoose';
const schema = new mongoose.Schema({
  _id: { type: String, default: 'parcel' },
  version: { type: Number, required: true },
  config: { type: mongoose.Schema.Types.Mixed, required: true },
  history: [{ _id: false, version: Number, config: mongoose.Schema.Types.Mixed, by: mongoose.Schema.Types.ObjectId, at: Date, note: String, source: String }],
  // Where vehicles and rider vehicle types are edited. Absent = inside this policy (as before). 'records' = one
  // VehicleCategory / RiderVehicleType record each (services/vehicleCatalog.service.js); `config.vehicles` and
  // `config.riderVehicleTypes` are then rebuilt from those records on every change and never edited directly.
  catalogSource: { type: String, enum: ['policy', 'records'], default: undefined },
  catalogSwitchedAt: { type: Date, default: undefined },
  catalogSwitchedBy: { type: mongoose.Schema.Types.ObjectId, default: undefined },
}, { timestamps: true, optimisticConcurrency: true, autoIndex: false, autoCreate: false });
export default mongoose.model('ParcelPolicy', schema);
