import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * One vehicle or driver document a delivery partner holds (RC, insurance, permit, fitness, PUC, licence
 * classes, or a document type the admin added). services/vehicleCompliance.service.js decides which ones a
 * parcel vehicle needs and checks them when a booking is offered or assigned.
 *
 * `submission` is what the rider sent last and its review state. `approved` is the copy an admin accepted,
 * and the only one eligibility looks at: a rider who uploads a renewed insurance keeps the old, still valid
 * approval until the new one is reviewed. Every change is kept in `history` (audit trail).
 */
const copy = {
  number: String,
  fileUrl: String,
  expiryDate: Date,
  // Vehicle the document belongs to (vehicle-bound types only), so a document for an old vehicle stops counting.
  vehicleNo: String,
  vehicleType: String,
  meta: {
    // RC only: what the admin found when checking the registration (MV Act s.39). Only "valid" passes.
    registrationStatus: { type: String, enum: ['valid', 'suspended', 'cancelled'] },
    // RC only, optional: the payload the registration allows. Heavier bookings are refused.
    payloadKg: Number,
    // Licence classes the rider holds (licence document), e.g. MCWG, LMV-TR.
    classes: { type: [String], default: undefined },
  },
};

const riderDocumentSchema = new Schema({
  partnerId: { type: ObjectId, ref: 'DeliveryPartner', required: true },
  code: { type: String, required: true },
  submission: {
    ...copy,
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
    rejectionReason: String,
    submittedAt: Date,
  },
  approved: {
    type: new Schema({ ...copy, approvedAt: Date, approvedBy: ObjectId, approvedByName: String }, { _id: false }),
    default: undefined,
  },
  // Expiry reminders already sent, per expiry date, so each one goes once.
  alerts: { expiringFor: Date, expiredFor: Date },
  history: [{
    _id: false,
    action: { type: String, enum: ['submitted', 'approved', 'rejected', 'registration_status', 'revoked', 'expiry_corrected', 'expiring_alert', 'expired_alert'] },
    at: Date, by: ObjectId, byType: { type: String, enum: ['rider', 'admin', 'system'] }, byName: String,
    note: String, changes: Schema.Types.Mixed,
  }],
}, { timestamps: true });

riderDocumentSchema.index({ partnerId: 1, code: 1 }, { unique: true });
riderDocumentSchema.index({ 'submission.status': 1, updatedAt: -1 });
riderDocumentSchema.index({ 'approved.expiryDate': 1 });

export default model('RiderDocument', riderDocumentSchema);
