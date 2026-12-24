import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const text = (max) => ({ type: String, trim: true, maxlength: max, default: '' });

/**
 * What the public website shows about Bulkimart itself: footer, Contact page and app download links (one row).
 * Not stored here: the legal name and address (Tax reports > Setup) and the support phone (Helpline settings).
 */
const siteInfoSchema = new Schema({
  _id: { type: String, default: 'site' },
  supportEmail: text(254),
  supportHours: text(120),
  // Shown on "Become a seller": how commission or other charges work, in the owner's words.
  sellerFeesNote: text(600),
  playCustomer: text(300),
  playSeller: text(300),
  playDelivery: text(300),
  appStoreCustomer: text(300),
  appStoreSeller: text(300),
  appStoreDelivery: text(300),
  version: { type: Number, default: 0 },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'Admin' },
}, { timestamps: true });

export default model('SiteInfo', siteInfoSchema);
