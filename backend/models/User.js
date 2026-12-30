import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import reviewAccountLock from './_reviewAccountLock.js';
import { PUSH_CAPABILITIES } from "../constants/pushCapabilities.js";
import { softDeleteFields } from "./_softDeleteFields.js";

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

const addressSchema = new Schema({
  label:         { type: String, enum: ["Home", "Work", "Other"], default: "Home" },
  name:          String,
  phone:         String,
  line1:         String,
  line2:         String,
  city:          { type: String, trim: true },
  state:         { type: String, trim: true },
  pincode:       String,
  lat:           Number,
  lng:           Number,
  placeName:     String,
  landmarkImage: { type: String, default: null },

  /**
   * How the pin was obtained.
   *
   *   gps      — the shopper stood there and shared their location
   *   manual   — they placed it themselves
   *   geocoded — nobody pinned anything; the text was looked up
   *
   * A geocoded pincode can be most of a kilometre from the actual door, so a
   * rider who cannot find the place is explained by this rather than blamed.
   */
  locationSource: { type: String, enum: ['gps', 'manual', 'geocoded'] },

  isDefault: { type: Boolean, default: false },
});

const walletTransactionSchema = new Schema({
  type:        { type: String, enum: ["credit", "debit"], required: true },
  amount:      Number,
  description: String,
  refId:       String,
  createdAt:   { type: Date, default: Date.now },
});

const userSchema = new Schema(
  {
    // Primary identity — phone-based, OTP auth, optional email + password
    phone:         { type: String, required: true, index: true },
    name:          String,
    email:         { type: String, trim: true, lowercase: true },
    emailVerified: { type: Boolean, default: false },
    password:      { type: String, select: false },
    passwordSetAt: { type: Date },
    failedLoginAttempts: { type: Number, default: 0, select: false },
    lockUntil:     { type: Date, select: false },
    avatar:        String,

    roles: [{ type: String, enum: ["buyer", "seller", "delivery"] }],

    // Delivery registration creates a shared identity, not a customer signup.
    // Absent on older accounts; retain their existing buyer membership.
    customerRegistered: { type: Boolean },

    // Links to role-specific profiles
    sellerId:          { type: ObjectId, ref: "Seller" },
    deliveryPartnerId: { type: ObjectId, ref: "DeliveryPartner" },

    // Saved delivery addresses
    addresses: [addressSchema],

    // Saved-for-later products. References only — never a name/price/image
    // snapshot — so a wishlisted item always reflects the Product doc's
    // current state; the Product itself stays the single source of truth.
    wishlist: [{ type: ObjectId, ref: "Product" }],

    // In-app wallet
    wallet: {
      balance:      { type: Number, default: 0 },
      transactions: [walletTransactionSchema],
    },

    // Firebase push notification token — kept for backward compatibility;
    // superseded by `pushTokens` below, which supports multiple devices.
    // notification.service.js reads pushTokens first, falling back to this.
    fcmToken: String,
    fcmPlatform: { type: String, enum: ["app", "web"], default: "app" },

    // Multi-device push tokens. A device's token is upserted here (matched
    // by token string) rather than appended blindly, so re-registering the
    // same device updates its `lastUsedAt` instead of creating duplicates.
    pushTokens: [{
      token:      { type: String, required: true },
      platform:   { type: String, enum: ["app", "web"], default: "web" },
      active:     { type: Boolean, default: true },
      deviceId:   { type: String },
      // Missing on legacy installations; new registrations bind to the signed
      // entry-point roles so one portal can log out without silencing another.
      sessionRoles: { type: [String], enum: ['buyer', 'seller', 'delivery'], default: undefined },
      // What this app build can do with a push (fcm.service.js PUSH_CAPABILITIES), e.g. the seller's repeating
      // Quick order ring. Absent on older builds, which keep plain notifications.
      // Same list the server accepts (constants/pushCapabilities.js), so a new capability can never make the save fail.
      capabilities: { type: [String], enum: [...PUSH_CAPABILITIES], default: undefined },
      lastUsedAt: { type: Date, default: Date.now },
      createdAt:  { type: Date, default: Date.now },
    }],

    isActive: { type: Boolean, default: true },
    // An admin stopped this customer booking parcels (found dealing with a rider off the app).
    // Training videos per app: which ones this account watched to the end, and "Skip for now" (training.controller.js).
    training: {
      type: new Schema({
        seller: { watched: [{ type: ObjectId, ref: 'TrainingVideo' }], skippedUntil: Date, skips: { type: Number, default: 0 }, completedAt: Date },
        delivery: { watched: [{ type: ObjectId, ref: 'TrainingVideo' }], skippedUntil: Date, skips: { type: Number, default: 0 }, completedAt: Date },
      }, { _id: false }),
      default: undefined, select: false,
    },
    // How riders rated this customer (shop deliveries and parcels). Never sent to the customer: select:false,
    // read only by admin screens (customerRating.service.js).
    riderRatings: {
      type: new mongoose.Schema({ count: { type: Number, default: 0 }, total: { type: Number, default: 0 }, average: Number, low: { type: Number, default: 0 }, lastAt: Date }, { _id: false }),
      default: undefined, select: false,
    },
    parcelBan: { at: Date, reason: String, bookingId: { type: mongoose.Schema.Types.ObjectId, ref: 'ParcelDelivery' }, by: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' } },

    // Legacy, read-disabled fields retained solely so old user documents and
    // their existing index remain compatible. No active code reads or writes
    // them, and no database cleanup is performed by this removal.
    referralCode: { type: String, unique: true, sparse: true, index: true, uppercase: true, trim: true, select: false, immutable: true },
    referredBy: { type: ObjectId, ref: "User", select: false, immutable: true },
    ...softDeleteFields(),
  },
  { timestamps: true }
);

userSchema.index(
  { phone: 1 },
  { unique: true, name: 'phone_1_active_unique', partialFilterExpression: { isDeleted: false } },
);

userSchema.methods.matchPassword = async function (enteredPassword) {
  if (!this.password || typeof enteredPassword !== "string" || !enteredPassword) return false;
  return bcrypt.compare(enteredPassword, this.password);
};

userSchema.plugin(reviewAccountLock, { ownerField: '_id' });
const User = model("User", userSchema);
export default User;
