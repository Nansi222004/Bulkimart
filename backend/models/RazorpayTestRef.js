import mongoose from 'mongoose';

/**
 * Razorpay ids (order_, pay_, qr_) that were created with the TEST key while the site runs on the live key
 * (store review accounts, services/razorpayAccount.service.js). Any id not listed here belongs to the main key.
 */
const schema = new mongoose.Schema({ _id: { type: String, required: true } }, { timestamps: { createdAt: true, updatedAt: false }, versionKey: false });

export default mongoose.model('RazorpayTestRef', schema);
