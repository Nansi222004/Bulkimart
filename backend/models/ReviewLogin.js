import mongoose from 'mongoose';

const { Schema, model } = mongoose;

/**
 * A phone number that signs in to ONE app with a fixed code instead of an SMS code, for Play Store /
 * App Store reviewers. Kept in the database only (scripts/setReviewLogins.mjs): there is no admin
 * screen or API for it. The code is stored as a salted hash, and the account itself is locked
 * against deletion and blocking (models/_reviewAccountLock.js).
 */
const reviewLoginSchema = new Schema({
  phone: { type: String, required: true, match: /^\d{10}$/ },
  app: { type: String, required: true, enum: ['user', 'seller', 'delivery'] },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  codeHash: { type: String, required: true, select: false },
  codeSalt: { type: String, required: true, select: false },
  isActive: { type: Boolean, default: true },
  failedCount: { type: Number, default: 0 },
  failedSince: { type: Date, default: null },
  lastUsedAt: { type: Date, default: null },
}, { timestamps: true });

reviewLoginSchema.index({ phone: 1, app: 1 }, { unique: true });

export default model('ReviewLogin', reviewLoginSchema);
