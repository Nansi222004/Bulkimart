import mongoose from 'mongoose';

const { Schema, model } = mongoose;

/**
 * Referral & Earn settings, one document per programme (_id 'customer' | 'seller' | 'rider').
 * Everything here is set by an admin (admin panel → Referrals); nothing about amounts or steps is in code.
 * A referral copies the steps it can earn when it starts (Referral.terms), so later changes never alter it.
 *
 *   status  off    — no new referrals, and nothing more is earned
 *           on     — normal
 *           paused — no new referrals; rewards reached meanwhile wait (held_paused) and are paid on resume
 *
 * Steps per programme:
 *   customer: signup (phone verified) and first_order (first order that is final: delivered, return window over,
 *             no return; at least firstOrderMinPaise), within expiryDays of signup.
 *   seller:   signup (store registered) and approval (admin approved), within expiryDays of signup.
 *   rider:    schemes by the new rider's vehicle type; each step is "N deliveries within D days of approval".
 */
export const REFERRAL_PROGRAMMES = ['customer', 'seller', 'rider'];
export const REFERRAL_PROGRAMME_STATUSES = ['off', 'on', 'paused'];

const milestoneSchema = new Schema({
  key: { type: String, required: true, trim: true, maxlength: 40 },
  deliveries: { type: Number, required: true, min: 1, max: 100000 },
  days: { type: Number, required: true, min: 1, max: 365 },
  rewardPaise: { type: Number, required: true, min: 0 },
}, { _id: false });

const schemeSchema = new Schema({
  key: { type: String, required: true, trim: true, maxlength: 40 },
  name: { type: String, required: true, trim: true, maxlength: 60 },
  vehicleTypes: { type: [String], default: [] },
  active: { type: Boolean, default: true },
  milestones: { type: [milestoneSchema], default: [] },
}, { _id: false });

const referralProgrammeSchema = new Schema({
  _id: { type: String, enum: REFERRAL_PROGRAMMES },
  status: { type: String, enum: REFERRAL_PROGRAMME_STATUSES, default: 'off' },
  version: { type: Number, default: 0 },

  // customer
  signupRewardPaise: { type: Number, min: 0, default: 0 },
  firstOrderRewardPaise: { type: Number, min: 0, default: 0 },
  firstOrderMinPaise: { type: Number, min: 0, default: 0 },
  // seller
  approvalRewardPaise: { type: Number, min: 0, default: 0 },
  // customer + seller: how long after signup the steps can still be reached
  expiryDays: { type: Number, min: 1, max: 730, default: 90 },
  // rider
  schemes: { type: [schemeSchema], default: [] },

  // Limits per referrer per calendar month (India time). 0 = no limit. Rewards over a limit wait for an admin.
  monthlyRewardLimit: { type: Number, min: 0, default: 0 },
  monthlyAmountLimitPaise: { type: Number, min: 0, default: 0 },
  // Every reward waits for an admin before it is credited.
  requireAdminApproval: { type: Boolean, default: false },
  // Shown on the Refer screen.
  termsNote: { type: String, trim: true, maxlength: 1000, default: '' },

  updatedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
  history: [{
    _id: false, at: Date, by: Schema.Types.ObjectId, version: Number, note: String,
    before: Schema.Types.Mixed, after: Schema.Types.Mixed,
  }],
}, { timestamps: true, collection: 'referral_programmes' });

export default mongoose.models.ReferralProgramme || model('ReferralProgramme', referralProgrammeSchema);
