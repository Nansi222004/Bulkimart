import mongoose from "mongoose";
import { advertisingPackageSchema } from './advertising.schema.js';
import { softDeleteFields } from './_softDeleteFields.js';

const { Schema, model } = mongoose;

/**
 * Admin-managed price list for Seller Promotion (paid advertisement) slots.
 *
 * A purchased SellerPromotion snapshots
 * this package's name/duration/price at the moment of purchase (see
 * SellerPromotion.js's packageNameSnapshot/durationDaysSnapshot/
 * amountSnapshot) — raising a price here only ever affects future
 * purchases, never a promotion already bought.
 *
 * `placement` is deliberately restricted to the same enum Banner.placement
 * already uses ('HOME_HERO') — the only slot any frontend component
 * actually renders. A package cannot promise a placement nothing displays.
 *
 * `module` (V1): QUICK and E-commerce are priced and configured completely
 * separately — a package belongs to exactly one module, and a seller
 * choosing that module only ever sees packages scoped to it (Section 5/6).
 */
const promotionPackageSchema = new Schema(
  {
    advertisingVersion: { type: Number, enum: [2] },
    advertising: { type: advertisingPackageSchema, default: undefined },
    name:         { type: String, required: true },
    module:       { type: String, enum: ['QUICK', 'ECOMMERCE'], required: true },
    durationDays: { type: Number, required: true, min: 1 },
    price:        { type: Number, required: true, min: 0 },
    placement:    { type: String, enum: ['HOME_HERO', 'CATEGORY_SPONSORED'], default: 'HOME_HERO' },
    maxProducts:  { type: Number, required: true, min: 1 },
    isActive:     { type: Boolean, default: true },
    ...softDeleteFields(),
  },
  { timestamps: true }
);

promotionPackageSchema.index({ module: 1, isActive: 1 });
promotionPackageSchema.pre('validate', function () {
  if (this.advertisingVersion === 2 && (!this.advertising || this.placement !== 'CATEGORY_SPONSORED')) this.invalidate('advertising', 'Versioned advertising package configuration is required');
  if (this.advertisingVersion !== 2 && (this.advertising || this.placement === 'CATEGORY_SPONSORED')) this.invalidate('advertising', 'Advertising packages require explicit version 2');
});

const PromotionPackage = model("PromotionPackage", promotionPackageSchema);
export default PromotionPackage;
