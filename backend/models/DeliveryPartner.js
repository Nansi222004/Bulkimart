import mongoose from "mongoose";
import reviewAccountLock from './_reviewAccountLock.js';
import { VENDOR_STATUSES, VENDOR_STATUS } from "../constants/enums.js";
import { softDeleteFields } from "./_softDeleteFields.js";
import { RADIUS_HARD_SAFETY_CEILING_KM } from "./RadiusSetting.js";
import geoPointSchema from "./geoPoint.schema.js";
import { RIDER_VEHICLE_KEY } from "../utils/riderVehicles.js";

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;


const deliveryPartnerSchema = new Schema(
  {
    userId:         { type: ObjectId, ref: "User", required: true, unique: true },
    onboardingStep: { type: Number, default: 0 },   // 0-3 in progress, 4 = ready to submit

    // ---- Step 1: Vehicle & licence -----------------------------------------
    // A built-in type or one the admin added (utils/riderVehicles.js); the controllers check it is open.
    vehicleType: { type: String, match: RIDER_VEHICLE_KEY },
    vehicleNo:   String,
    drivingLicense: {
      no:         String,
      url:        String,
      expiryDate: Date,
    },
    // QA #43: expiry dates an admin corrected after checking the licence document (newest last).
    licenceExpiryChanges: {
      type: [{ _id: false, from: Date, to: Date, by: ObjectId, byName: String, note: String, at: Date }],
      default: undefined,
    },

    // ---- Step 2: Identity ---------------------------------------------------
    aadhaar: {
      number:   String,   // stored masked: XXXX-XXXX-1234
      frontUrl: String,
      backUrl:  String,
    },

    // ---- Step 3: Where they deliver & how they get paid ---------------------
    zones: [String],      // serviceable pincodes

    /**
     * Where the rider actually starts their day.
     *
     * `zones` says which pincodes they are willing to serve; this says where
     * they physically are, which is what decides who gets a new order first.
     * Captured either from the device's GPS or typed by hand, and `source`
     * records which — a typed address is a claim, a GPS fix is evidence, and
     * an admin verifying a rider deserves to know the difference.
     */
    baseLocation: {
      address:  String,
      landmark: String,
      city:     { type: String, trim: true },
      state:    { type: String, trim: true },
      pincode:  String,
      lat:      Number,
      lng:      Number,
      accuracy: Number,   // metres, GPS only
      source:   { type: String, enum: ["gps", "manual"] },
      point:    geoPointSchema,
      updatedAt: Date,
    },
    bankDetails: {
      accountNo:   String,
      ifsc:        String,
      holderName:  String,
      bankName:    String,
      upiId:       String,
      passbookUrl: String,
    },
    /**
     * QA #45: an approved rider's new bank details wait here until an admin checks the passbook and approves them.
     * Payouts keep using bankDetails until then. Reviewed requests move to bankChangeHistory.
     */
    bankChangeRequest: {
      type: new Schema({
        accountNo: String, ifsc: String, holderName: String, bankName: String, upiId: String, passbookUrl: String,
        requestedAt: Date,
      }, { _id: false }),
      default: undefined,
    },
    bankChangeHistory: {
      type: [{
        _id: false, status: { type: String, enum: ['approved', 'rejected', 'withdrawn'] },
        accountLast4: String, ifsc: String, bankName: String, previousAccountLast4: String,
        requestedAt: Date, reviewedAt: Date, reviewedBy: ObjectId, reviewedByName: String, reason: String,
      }],
      default: undefined,
    },

    // ---- Profile the rider keeps up to date themselves (QA #45) ------------
    profilePhotoUrl: String,
    emergencyContact: { name: String, phone: String, relation: String },
    preferredLanguage: { type: String, enum: ['en', 'hi', 'bn', 'mr', 'gu', 'pa', 'ta', 'te', 'kn', 'ml', 'or'] },

    /**
     * How far this rider is willing to travel for a pickup, in km.
     *
     * Absent/undefined = unrestricted — dispatch falls back to the
     * existing global `PICKUP_RADIUS_METERS` search exactly as it always
     * has, so a rider nobody has configured this for keeps receiving
     * offers the same way they did before this field existed.
     *
     * `max` is the static hard safety ceiling, not the live business
     * ceiling — the real, admin-tunable ceiling is dynamic (RadiusSetting)
     * and enforced in admin.controller.js's setDeliveryPartnerRadius.
     */
    deliveryRadiusKm: { type: Number, min: 0.1, max: RADIUS_HARD_SAFETY_CEILING_KM },

    // ---- Live status --------------------------------------------------------
    isAvailable:     { type: Boolean, default: false },
    // Parcel-only reservation; existing order dispatch sees the duty switch off.
    parcelReservation: { bookingId: { type: ObjectId, ref: 'ParcelDelivery' }, previousDuty: Boolean },
    // Vehicle changes an approved rider made themselves (newest last); admins re-check the documents.
    vehicleChanges: [{
      _id: false,
      fromType: String, fromNo: String,
      toType: String, toNo: String,
      at: Date,
    }],
    parcelReturnClaim: { token: String, startedAt: Date },
    currentLocation: {
      lat:       Number,
      lng:       Number,
      updatedAt: Date,
    },
    /**
     * "Go To" (destination) mode: while `expiresAt` is in the future the rider
     * receives only orders along `path` (the route to `destination`, as
     * [lat, lng] points). `bbox` lets dispatch find riders whose route passes a
     * pickup. See services/goTo.service.js.
     */
    goTo: {
      destination: { lat: Number, lng: Number, address: String },
      path:        { type: [[Number]], default: undefined },
      routeKm:     Number,
      bbox:        { minLat: Number, maxLat: Number, minLng: Number, maxLng: Number },
      startedAt:   Date,
      expiresAt:   Date,
    },
    // Go To starts on `day` (YYYY-MM-DD, India time), for the admin's daily limit.
    goToUsage: { day: String, count: { type: Number, default: 0 } },

    /**
     * Approval status.
     *
     * Starts at "incomplete", not "pending": a partner who has only tapped
     * "become a rider" has not applied for anything yet, and would otherwise
     * clutter the admin's verification queue from the first screen.
     * Riders carry cash and customer goods, so nothing unlocks until an admin
     * has checked the licence and Aadhaar by hand.
     */
    status: {
      type: String,
      enum: VENDOR_STATUSES,
      default: VENDOR_STATUS.INCOMPLETE,
    },
    rejectionReason: String,
    approvedAt:      Date,
    approvedBy:      { type: ObjectId, ref: "Admin" },

    // ---- Financials ---------------------------------------------------------
    financialWorkflowVersion: Number,
    earnings: {
      held:    { type: Number, default: 0 },
      reserved: { type: Number, default: 0 },
      total:   { type: Number, default: 0 },
      pending: { type: Number, default: 0 },
      paid:    { type: Number, default: 0 },
      /**
       * Lifetime customer tips, already counted inside `total`.
       *
       * A running counter rather than a sum over Delivery rows, because the
       * rider's earnings screen shows this on every load and a scan of their
       * whole delivery history to render one number would get slower for
       * exactly the riders who have earned the most. Incremented in the same
       * atomic $inc that credits `total` (verifyDeliveryOtp), so the two can
       * never disagree. Not a separate pot of money — never add it to
       * `total` when computing what a rider is owed.
       */
      tips:    { type: Number, default: 0 },
    },
    /**
     * Parcel rides the rider cancelled (services/parcelCharges.service.js). `counted` ones within the
     * admin's window lead to a warning, then 24-hour and 7-day suspensions; each counted one is also a
     * 1-star rating. `excused` (proof given), `pending_review` (admin decides) and `waived` do not count.
     */
    cancelStrikes: [{
      at: Date, bookingId: { type: ObjectId, ref: 'ParcelDelivery' }, reference: String,
      reason: String, note: String, photoUrl: String,
      status: { type: String, enum: ['counted', 'excused', 'pending_review', 'waived'] },
      ratingApplied: Boolean, decidedBy: { type: ObjectId, ref: 'Admin' }, decidedAt: Date, decisionNote: String,
    }],
    /**
     * Temporary block on going on duty: too many cancellations, an admin decision, or a hold while a
     * suspected off-app deal is reviewed. Over once `until` has passed.
     */
    suspension: {
      until: Date, kind: { type: String, enum: ['cancellations', 'admin', 'fraud_review'] },
      reason: String, at: Date, bookingId: { type: ObjectId, ref: 'ParcelDelivery' },
    },
    // Set when the rider reached the admin-review number of cancellations; cleared by an admin.
    cancelReview: { at: Date, count: Number },
    /**
     * Parcel strict checks, set by an admin for a rider who looks suspicious: every parcel they accept needs the
     * pickup and delivery codes and a delivery photo (services/parcelProof.service.js).
     * { on, reason, by, byName, at, history: [{ on, reason, by, byName, at }] }
     */
    parcelStrictChecks: { type: mongoose.Schema.Types.Mixed, default: undefined },
    totalDeliveries: { type: Number, default: 0 },
    rating:          { type: Number, default: 0 },
    ratingCount:     { type: Number, default: 0 },
    ratingTotal:     { type: Number, default: 0 },
    ...softDeleteFields(),
  },
  { timestamps: true }
);

// The admin queue filters on status; riders are matched to orders by zone.
deliveryPartnerSchema.index({ status: 1, createdAt: -1 });
deliveryPartnerSchema.index({ status: 1, isAvailable: 1, zones: 1 });
// Finds available riders near a pickup point. Sparse because a rider who typed
// their address has no point, and 2dsphere would reject the document.
deliveryPartnerSchema.index({ "baseLocation.point": "2dsphere" }, { sparse: true });

deliveryPartnerSchema.plugin(reviewAccountLock, { ownerField: 'userId' });
const DeliveryPartner = model("DeliveryPartner", deliveryPartnerSchema);
export default DeliveryPartner;
