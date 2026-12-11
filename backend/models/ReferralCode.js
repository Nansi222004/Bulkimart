import mongoose from 'mongoose';

const { Schema, model } = mongoose;

/**
 * A person's own referral code: one per login (shared by the customer, seller and rider programmes, since one login
 * can be all three). Made the first time they open Refer & Earn. The retired User.referralCode field is not used.
 */
const referralCodeSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true, immutable: true },
  code: { type: String, required: true, unique: true, uppercase: true, trim: true, immutable: true },
}, { timestamps: true, collection: 'referral_codes' });

export default mongoose.models.ReferralCode || model('ReferralCode', referralCodeSchema);
