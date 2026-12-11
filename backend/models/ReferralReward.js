import mongoose from 'mongoose';
import { REFERRAL_PROGRAMMES } from './ReferralProgramme.js';

const { Schema, model } = mongoose;

/**
 * One step a referrer earned (or is waiting for). Exactly one per referral and step (unique key REFERRAL:<id>:<step>).
 *
 * status  credited          — money is in the referrer's wallet (customer wallet, rider wallet or seller earnings)
 *         pending_approval  — waits for an admin (programme setting, or the referrer is no longer active)
 *         held_limit        — over the monthly limit; waits for an admin
 *         held_paused       — reached while the programme was paused; paid on resume
 *         rejected          — an admin declined it
 *         reversed          — taken back by an admin (reversal.*)
 */
export const REFERRAL_REWARD_STATUSES = ['credited', 'pending_approval', 'held_limit', 'held_paused', 'rejected', 'reversed'];
export const REFERRAL_REWARD_WAITING = ['pending_approval', 'held_limit', 'held_paused'];

const referralRewardSchema = new Schema({
  key: { type: String, required: true, unique: true, immutable: true },
  referralId: { type: Schema.Types.ObjectId, ref: 'Referral', required: true, immutable: true, index: true },
  programme: { type: String, enum: REFERRAL_PROGRAMMES, required: true, immutable: true },
  referrerUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  step: { type: String, required: true, immutable: true },
  label: { type: String, required: true },
  amountPaise: { type: Number, required: true, min: 1, immutable: true },
  reachedAt: { type: Date, required: true },
  status: { type: String, enum: REFERRAL_REWARD_STATUSES, required: true, index: true },
  waitReason: String,
  creditedAt: Date,
  // Where the money went: { kind: 'wallet' | 'rider' | 'seller', ledgerKey, partnerId?, sellerId? }
  credit: { type: Schema.Types.Mixed },
  reversal: {
    at: Date, by: Schema.Types.ObjectId, reason: String, recoveredPaise: Number, unrecoveredPaise: Number,
  },
  decidedBy: Schema.Types.ObjectId,
  history: [{ _id: false, at: Date, event: String, actorType: String, actorId: Schema.Types.ObjectId, note: String }],
}, { timestamps: true, collection: 'referral_rewards' });

referralRewardSchema.index({ referrerUserId: 1, programme: 1, status: 1, creditedAt: 1 });
referralRewardSchema.index({ status: 1, programme: 1, createdAt: -1 });

export default mongoose.models.ReferralReward || model('ReferralReward', referralRewardSchema);
