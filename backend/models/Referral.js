import mongoose from 'mongoose';
import { REFERRAL_PROGRAMMES } from './ReferralProgramme.js';

const { Schema, model } = mongoose;

/**
 * One person brought in by another, in one programme. A login can be referred once per programme (unique index).
 *
 * status  active     — steps can still be earned
 *         completed  — every step was earned or ran out of time
 *         blocked    — a fraud check stopped it (fraud.flags); an admin can release it with a reason
 *         cancelled  — an admin ended it
 *
 * terms is a copy of the programme's steps when the referral started; later admin changes do not affect it.
 */
export const REFERRAL_STATUSES = ['active', 'completed', 'blocked', 'cancelled'];

const referralSchema = new Schema({
  programme: { type: String, enum: REFERRAL_PROGRAMMES, required: true, immutable: true },
  referrerUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true, index: true },
  refereeUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  refereeSellerId: { type: Schema.Types.ObjectId, ref: 'Seller' },
  refereePartnerId: { type: Schema.Types.ObjectId, ref: 'DeliveryPartner' },
  code: { type: String, required: true, immutable: true },
  status: { type: String, enum: REFERRAL_STATUSES, default: 'active', index: true },

  terms: { type: Schema.Types.Mixed, required: true, immutable: true },
  // rider: the scheme picked by the new rider's vehicle type (set once approved)
  schemeKey: String,
  startedAt: Date, // rider: approval time (step days count from here)

  deviceId: { type: String, trim: true, maxlength: 200 },
  fraud: {
    flags: [{ _id: false, code: String, detail: String, at: Date }],
    overriddenBy: Schema.Types.ObjectId, overriddenAt: Date, overrideReason: String,
  },
  progress: { type: Schema.Types.Mixed, default: {} },
  lastEvaluatedAt: Date,
  history: [{ _id: false, at: Date, event: String, actorType: String, actorId: Schema.Types.ObjectId, note: String }],
}, { timestamps: true, collection: 'referrals', minimize: false });

referralSchema.index({ programme: 1, refereeUserId: 1 }, { unique: true });
referralSchema.index({ status: 1, lastEvaluatedAt: 1 });
referralSchema.index({ referrerUserId: 1, programme: 1, createdAt: -1 });

export default mongoose.models.Referral || model('Referral', referralSchema);
