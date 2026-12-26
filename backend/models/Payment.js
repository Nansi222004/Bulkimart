import mongoose from "mongoose";
import { adPaymentSchema } from './advertisingBilling.schema.js';
import { stampReviewOwner } from './_reviewAccounts.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

const paymentSchema = new Schema(
  {
    advertising: { type: adPaymentSchema, default: undefined },
    userId:         { type: ObjectId, ref: "User", required: true },
    // Paid by a store review account with the Razorpay test key (models/_reviewAccounts.js): never real money.
    isReview:       { type: Boolean },
    parcelDeliveryId: { type: ObjectId, ref: 'ParcelDelivery' },
    serviceApplicationId: { type: ObjectId, ref: 'ServiceApplication' },
    servicePaymentKind: { type: String, enum: ['vendor_service'] },
    serviceGatewayMode: { type: String, enum: ['test', 'live'] },
    gstAssistanceRequestId: { type: ObjectId, ref: 'GstAssistanceRequest' },
    quotationVersion: Number,
    // Separate seller collection; never replaces the customer's order payment.
    quickFeeSnapshotId: { type: ObjectId, ref: 'QuickCommerceFinancialSnapshot' },
    // Seller's advance payment of outstanding FBB service charges (services/fbbCharges.service.js). Exclusive purpose.
    fbbObligationSellerId: { type: ObjectId, ref: 'Seller' },
    // Seller's purchase of an FBB pickup subscription (services/fbbSubscription.service.js). Exclusive purpose:
    // its own collection account, never an FBB charge payment or anything in the seller's earnings.
    fbbSubscriptionId: { type: ObjectId, ref: 'SellerFbbSubscription' },
    // A new rider's joining fee, paid online (services/riderJoiningFee.service.js). Exclusive purpose: its own
    // collection account, never an order payment or anything in the rider's wallet.
    riderJoiningFeeId: { type: ObjectId, ref: 'RiderJoiningFee' },
    // A new seller's joining fee, paid online (services/sellerJoiningFee.service.js). Exclusive purpose: its own
    // collection account, never an order payment, an FBB payment or anything in the seller's earnings.
    sellerJoiningFeeId: { type: ObjectId, ref: 'SellerJoiningFee' },
    // A rider's UPI deposit to Bulkimart (services/riderDeposit.service.js): settles the rider's shop COD cash and
    // parcel debt. Exclusive purpose: never a customer order payment.
    riderDepositId: { type: ObjectId, ref: 'RiderDeposit' },
    // A store paying Bulkimart's share of COD it collected itself (storeCash.service.js).
    storeCashSellerId: { type: ObjectId, ref: 'Seller' },
    orderId:       { type: ObjectId, ref: "Order" },

    /**
     * The set of orders this one payment covers.
     *
     * A unified checkout is one payment across several fulfilment orders, so
     * confirming it has to reach all of them — `orderId` names only the first.
     * That field stays and still points somewhere valid, so everything that
     * walks payment → order keeps working; this is what the confirmation reads
     * when it needs to reach the rest.
     *
     * Absent on every ordinary payment, and its absence is what makes the old
     * single-order path the default.
     */
    groupRef:       { type: String, index: true },
    subscriptionId: { type: ObjectId, ref: "Subscription" },
    // Historical references retained only so older payment documents can be
    // read without rewriting financial records. No active flow creates them.
    premiumMembershipId: { type: ObjectId, ref: "PremiumMembership" },
    // A fourth payment purpose: a seller paying for a Seller Promotion
    // (advertisement) slot. Absent on every other payment, same as the
    // three above — which of these is set is what the shared PhonePe
    // webhook branches on.
    sellerPromotionId: { type: ObjectId, ref: "SellerPromotion" },
    // A fifth payment purpose: a seller buying NHCONE branded packaging
    // materials (a predefined package or a custom bulk order). Absent on
    // every other payment, same as the four above.
    packagingOrderId: { type: ObjectId, ref: "PackagingOrder" },
    // A sixth payment purpose: customer adding real money to their NHCONE Wallet.
    isWalletTopup:    { type: Boolean, default: false },
    // ₹0 "paid" record for an exchange replacement order, so it passes the paid-or-COD fulfilment gate.
    // No money moved; nothing is ever refunded from it.
    exchangeReturnId: { type: Schema.Types.ObjectId, ref: 'Return' },
    amount:         { type: Number, required: true },
    method:         { type: String, enum: ["online", "wallet", "cod"], required: true },

    // Coins are retired. Always 0 on new payments; kept for old records.
    coinsUsed:    { type: Number, default: 0 },
    coinDiscount: { type: Number, default: 0 },

    /**
     * Gateway-specific data. PhonePe is the configured provider; the shape is
     * kept generic so a second gateway does not need a schema change.
     */
    gateway: {
      provider:        String,   // 'phonepe'
      merchantOrderId: String,   // our id for this attempt: ORD-...-A1
      orderId:         String,   // PhonePe's id
      paymentId:       String,   // Razorpay payment id after verified capture/webhook
      signatureVerifiedAt: Date,
      initiatedAt:     Date,
      errorCode:       String,
      paymentDetails:  [mongoose.Schema.Types.Mixed],
    },

    // A shopper who abandons the PhonePe page retries with a new attempt id,
    // because PhonePe rejects a reused merchantOrderId.
    attempts: { type: Number, default: 0 },
    // Additive attempt journal. gateway remains the legacy/current projection.
    gatewayAttempts: [{
      _id: false, attemptId: String, provider: String, merchantOrderId: String,
      gatewayOrderId: String, orderId: ObjectId, amountPaise: Number, currency: String,
      status: String, createdAt: Date, resolvedAt: Date,
      recoveryToken: String, recoveryLockedAt: Date,
      history: [{ _id: false, status: String, at: Date, actor: ObjectId, result: String, providerId: String, receipt: String }],
    }],
    captures: [{
      _id: false, gatewayOrderId: String, gatewayPaymentId: String,
      amountPaise: Number, currency: String, disposition: String, receivedAt: Date,
      refundedPaise: Number,
    }],
    // Durable debts only. No automatic provider refund is initiated here.
    refundObligations: [{
      _id: false, key: String, orderId: ObjectId, gatewayOrderId: String,
      gatewayPaymentId: String, amountPaise: Number, currency: String, reason: String,
      status: { type: String, enum: ['pending', 'processing', 'processed', 'failed', 'reconciliation_required'] },
      createdAt: Date, providerRefundId: String,
      receipt: String, returnId: { type: ObjectId, ref: 'Return' },
      legacyRefund: Boolean,
      // 'cod_upi_qr': refund of a COD order the customer paid by UPI QR at the door. That Razorpay
      // payment has no Razorpay order; gatewayOrderId holds the QR id and capturedPaise the QR amount.
      source: String, capturedPaise: Number,
      attemptCount: { type: Number, default: 0 }, requestDispatchedAt: Date,
      processedAt: Date, verifiedAt: Date, lastResult: String,
      // Razorpay's own words when it refused the last request (e.g. not enough balance), for the admin refund list.
      failureReason: String,
      // Second look at a completed refund (orderRefund.service.js): how often, when, and what was wrong.
      recheckCount: Number, recheckedAt: Date,
      missingAt: Date, missingReason: { type: String, enum: ['missing', 'failed'] },
      // A refund made by hand in the Razorpay dashboard that settled a missing one.
      replacedBy: String,
      history: [{ _id: false, status: String, at: Date, actor: ObjectId, result: String, providerId: String, receipt: String }],
    }],
    // No automatic lease takeover may issue another refund. Expired claims
    // can only be taken by the read/reconcile operation.
    refundOperation: { token: String, key: String, startedAt: Date },
    settlementRevision: { type: Number, default: 0 },
    merchandiseDisputes: [{ _id: false, providerId: String, gatewayPaymentId: String, event: String, receivedAt: Date }],
    merchandiseSettlementHold: { type: Boolean, default: false },
    // Explicit checkout dismissal fences retries; later captures remain auditable
    // and become refund obligations rather than reviving the cancelled order.
    checkoutAbandonedAt: Date,

    status: {
      type: String,
      enum: ["pending", "paid", "failed", "refunded", "partial_refund"],
      default: "pending",
    },
    paidAt: Date,

    refund: {
      amount:        Number,
      reason:        String,
      status:        { type: String, enum: ["pending", "processed", "failed"] },
      razorpayRefId: String,
      processedAt:   Date,
      // Additive fields for real Return-refund execution (Phase 6). A single
      // Payment can back several fulfilment orders in a unified checkout
      // (`groupRef`), so it may be partially refunded more than once — one
      // per returned order/item — hence a running total rather than a
      // single amount.
      merchantRefundId:     String, // our idempotency key sent to PhonePe: RETRF-<returnId>
      phonepeRefundId:      String, // PhonePe's own refundId from the last successful call
      gatewayState:         String, // PhonePe's last reported refund state (raw, informational)
      totalRefundedAmount:  { type: Number, default: 0 },
    },
  },
  { timestamps: true }
);

paymentSchema.pre('validate', function () {
  if (this.storeCashSellerId && (this.method !== 'online' || this.advertising || this.isWalletTopup || this.coinsUsed || this.coinDiscount || ['orderId','groupRef','subscriptionId','premiumMembershipId','sellerPromotionId','packagingOrderId','quickFeeSnapshotId','serviceApplicationId','parcelDeliveryId','gstAssistanceRequestId','fbbObligationSellerId','fbbSubscriptionId','exchangeReturnId','riderJoiningFeeId','sellerJoiningFeeId','riderDepositId'].some(k => this[k]) || this.gatewayAttempts?.some(a => a.orderId) || this.refundObligations?.some(r => r.orderId || r.returnId))) throw new Error('Store cash payments require an exclusive online payment');
  if (this.riderDepositId && (this.method !== 'online' || this.advertising || this.isWalletTopup || this.coinsUsed || this.coinDiscount || ['orderId','groupRef','subscriptionId','premiumMembershipId','sellerPromotionId','packagingOrderId','quickFeeSnapshotId','serviceApplicationId','parcelDeliveryId','gstAssistanceRequestId','fbbObligationSellerId','fbbSubscriptionId','exchangeReturnId','riderJoiningFeeId','sellerJoiningFeeId'].some(k => this[k]) || this.gatewayAttempts?.some(a => a.orderId) || this.refundObligations?.some(r => r.orderId || r.returnId))) throw new Error('Rider deposit payments require an exclusive online payment');
  if (this.sellerJoiningFeeId && (this.method !== 'online' || this.advertising || this.isWalletTopup || this.coinsUsed || this.coinDiscount || ['orderId','groupRef','subscriptionId','premiumMembershipId','sellerPromotionId','packagingOrderId','quickFeeSnapshotId','serviceApplicationId','parcelDeliveryId','gstAssistanceRequestId','fbbObligationSellerId','fbbSubscriptionId','exchangeReturnId','riderJoiningFeeId'].some(k => this[k]) || this.gatewayAttempts?.some(a => a.orderId) || this.refundObligations?.some(r => r.orderId || r.returnId))) throw new Error('Seller joining fee payments require an exclusive online payment');
  if (this.riderJoiningFeeId && (this.method !== 'online' || this.advertising || this.isWalletTopup || this.coinsUsed || this.coinDiscount || ['orderId','groupRef','subscriptionId','premiumMembershipId','sellerPromotionId','packagingOrderId','quickFeeSnapshotId','serviceApplicationId','parcelDeliveryId','gstAssistanceRequestId','fbbObligationSellerId','fbbSubscriptionId','exchangeReturnId','sellerJoiningFeeId'].some(k => this[k]) || this.gatewayAttempts?.some(a => a.orderId) || this.refundObligations?.some(r => r.orderId || r.returnId))) throw new Error('Rider joining fee payments require an exclusive online payment');
  if (this.fbbSubscriptionId && (this.method !== 'online' || this.advertising || this.isWalletTopup || this.coinsUsed || this.coinDiscount || ['orderId','groupRef','subscriptionId','premiumMembershipId','sellerPromotionId','packagingOrderId','quickFeeSnapshotId','serviceApplicationId','parcelDeliveryId','gstAssistanceRequestId','fbbObligationSellerId','exchangeReturnId','sellerJoiningFeeId'].some(k => this[k]) || this.gatewayAttempts?.some(a => a.orderId) || this.refundObligations?.some(r => r.orderId || r.returnId))) throw new Error('FBB pickup subscription payments require an exclusive online payment');
  if (this.fbbObligationSellerId && (this.method !== 'online' || this.advertising || this.isWalletTopup || this.coinsUsed || this.coinDiscount || ['orderId','groupRef','subscriptionId','premiumMembershipId','sellerPromotionId','packagingOrderId','quickFeeSnapshotId','serviceApplicationId','parcelDeliveryId','gstAssistanceRequestId','fbbSubscriptionId'].some(k => this[k]))) throw new Error('FBB charge payments require an exclusive online payment');
  if (this.servicePaymentKind && (!this.serviceApplicationId || this.method !== 'online' || this.isWalletTopup || this.coinsUsed || this.coinDiscount || this.advertising || ['orderId','groupRef','subscriptionId','premiumMembershipId','sellerPromotionId','packagingOrderId','quickFeeSnapshotId','parcelDeliveryId','gstAssistanceRequestId'].some(k => this[k]))) throw new Error('Service fees require an exclusive online service payment');
  if (this.gstAssistanceRequestId && (this.method !== 'online' || this.advertising || this.isWalletTopup || this.coinsUsed || this.coinDiscount || ['orderId','groupRef','subscriptionId','premiumMembershipId','sellerPromotionId','packagingOrderId','quickFeeSnapshotId','serviceApplicationId','parcelDeliveryId'].some(k=>this[k]))) throw new Error('GST assistance requires an exclusive online service payment');
  if (this.advertising && (this.method !== 'online' || this.isWalletTopup || this.coinsUsed || this.coinDiscount || ['orderId','groupRef','subscriptionId','premiumMembershipId','sellerPromotionId','packagingOrderId','quickFeeSnapshotId','serviceApplicationId','parcelDeliveryId'].some(k=>this[k]) || this.gatewayAttempts?.some(a=>a.orderId) || this.refundObligations?.some(r=>r.orderId || r.returnId))) throw new Error('Advertising payments require an exclusive online advertising purpose');
  if(this.advertising&&String(this._id)!==String(this.advertising.campaignId))throw new Error('Advertising payment identity must equal its campaign identity');
  if (this.parcelDeliveryId && (this.method !== 'online' || this.isWalletTopup || this.coinsUsed || this.coinDiscount || ['orderId','groupRef','subscriptionId','premiumMembershipId','sellerPromotionId','packagingOrderId','quickFeeSnapshotId','serviceApplicationId'].some(k=>this[k]) || this.gatewayAttempts?.some(a=>a.orderId) || this.refundObligations?.some(r=>r.orderId || r.returnId))) throw new Error('Parcel payment requires an exclusive online parcel reference');
});
stampReviewOwner(paymentSchema, 'userId');
paymentSchema.index({ userId: 1, createdAt: -1 });
// Refund sweep and the admin refund list: only payments that owe a refund are indexed.
paymentSchema.index({ 'refundObligations.status': 1 }, { sparse: true });
paymentSchema.index({ 'refundObligations.processedAt': 1 }, { sparse: true });
paymentSchema.index({ 'refundObligations.missingAt': 1 }, { sparse: true });
paymentSchema.index({'gateway.orderId':1},{unique:true,name:'advertising_gateway_order_unique',partialFilterExpression:{'advertising.campaignId':{$type:'objectId'},'gateway.orderId':{$type:'string'}}});
paymentSchema.index({'captures.gatewayPaymentId':1},{unique:true,name:'advertising_capture_unique',partialFilterExpression:{'advertising.campaignId':{$type:'objectId'},'captures.gatewayPaymentId':{$type:'string'}}});
paymentSchema.index({ fbbSubscriptionId: 1 }, { unique: true, partialFilterExpression: { fbbSubscriptionId: { $type: 'objectId' } } });
paymentSchema.index({ riderJoiningFeeId: 1 }, { partialFilterExpression: { riderJoiningFeeId: { $type: 'objectId' } } });
paymentSchema.index({ sellerJoiningFeeId: 1 }, { partialFilterExpression: { sellerJoiningFeeId: { $type: 'objectId' } } });
paymentSchema.index({ storeCashSellerId: 1 }, { partialFilterExpression: { storeCashSellerId: { $type: 'objectId' } } });
paymentSchema.index({ riderDepositId: 1 }, { unique: true, partialFilterExpression: { riderDepositId: { $type: 'objectId' } } });
paymentSchema.index({ quickFeeSnapshotId: 1 }, { unique: true, partialFilterExpression: { quickFeeSnapshotId: { $type: 'objectId' } } });
// the webhook arrives with only this id to go on
paymentSchema.index({ 'gateway.merchantOrderId': 1 });

const Payment = model("Payment", paymentSchema);
export default Payment;
