import { assertReviewCheckout } from './_reviewAccounts.js';
import mongoose from "mongoose";
import { istYmd } from "../utils/istYmd.js";
import { validateProductTaxSnapshot } from "../services/productGst.service.js";
import { ORDER_TYPES, DELIVERY_TYPES, DELIVERY_MODES, DELIVERY_METHODS, FULFILLMENT_OWNERS, PAYMENT_METHODS, OFFER_ATTEMPT_STATUSES } from "../constants/enums.js";

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * What was promised, and what it cost, at the moment the order was placed.
 *
 * A snapshot on purpose. Every number here is computed from rules that live in
 * environment variables and can be re-tuned in an afternoon — the incentive, the
 * fee, the rider's rates. Reading them live when displaying an old order would
 * quietly restate history: a customer opening a receipt from last month would
 * see today's prices against last month's purchase. So the figures are frozen
 * here and never recomputed.
 *
 * The four amounts stay four fields rather than one total, because they answer
 * to different people. `fee` is charged for carrying the parcel;
 * `sellerIncentive` is charged for fulfilling it quickly; `riderPayoutQuoted` is
 * what the platform expects to pay out and is not customer money at all. Summing
 * them into a single column would make every later question — what did the
 * customer pay for delivery, what did we owe the rider — unanswerable.
 *
 * `riderPayoutQuoted` is what the offer promised, not what was settled. The
 * amount actually paid is written to `Delivery.partnerEarnings` on completion by
 * the existing rider flow; keeping the quote separate is what makes it possible
 * to notice when the two disagree.
 *
 * Absent on every Quick order and on everything placed before Same-Day existed,
 * which is why nothing here is required.
 */
const orderDeliverySchema = new Schema(
  {
    /** What the customer chose. See DELIVERY_MODE — distinct from deliveryType. */
    mode: { type: String, enum: DELIVERY_MODES },

    /**
     * The ordinary delivery charge this order would have carried anyway.
     *
     * Recorded because Same-Day is added on top of it rather than replacing it,
     * so without this the delivery line does not add up: a ₹80 charge made of a
     * ₹40 standard fee and a ₹40 premium would show only the premium's ₹40 of
     * explanation. With it the three parts reconcile exactly to
     * `pricing.deliveryCharge`, which stays the single figure the payment is
     * taken against.
     *
     * Already net of the spend threshold and any free-shipping coupon — those
     * waive this part and only this part.
     */
    standardFee: { type: Number, min: 0 },

    /** The Same-Day premium for carrying it today. Never waived. */
    fee: { type: Number, min: 0 },

    /**
     * Charged to the customer for Same-Day fulfilment, on the seller's behalf.
     * Recorded here; no settlement engine exists yet to pay it onward.
     */
    sellerIncentive: { type: Number, min: 0 },

    /** What the rider was offered. Platform cost, never charged to the customer. */
    riderPayoutQuoted: { type: Number, min: 0 },

    /** Shop to doorstep, as measured when the promise was made. */
    distanceKm: { type: Number, min: 0 },

    /** The delivery promise shown at checkout. */
    promisedBy: Date,
  },
  { _id: false }
);

const orderItemSchema = new Schema({
  productId:  { type: ObjectId },
  variantId:  { type: ObjectId },
  sku:        String,
  variantName: String,
  variantAttributes: [{ name: String, value: String }],
  unitSnapshot: String,
  weightSnapshot: Number,
  name:       String,
  image:      String,
  qty:        Number,
  price:      Number,
  productTax: { type: Schema.Types.Mixed },
  wholesaleSnapshot: {
    type: new Schema({
      minimumQuantity: { type: Number, required: true },
      quantityIncrement: { type: Number, required: true },
      tierMinimumQuantity: { type: Number, required: true },
      unitPrice: { type: Number, required: true },
    }, { _id: false }),
    default: undefined,
    immutable: true,
  },
  // Set only when `price` reflects an accepted Campaign deal rather than
  // the product's normal price — a receipt-time record of why this line
  // charged what it did. The deal itself lives in CampaignParticipation;
  // this is only a pointer, never a second copy of the discount math.
  campaignId: { type: ObjectId, ref: "Campaign" },
  sellerId:   { type: ObjectId, ref: "Seller" },
  type:       String,
  fulfillmentType: { type: String, enum: ['physical', 'digital'], default: 'physical' },
  // The product's delivery method when this line was bought (services/deliveryMethod.service.js).
  // Frozen: a later change to the product never changes how this line is fulfilled. Absent on
  // Quick, digital and pre-feature lines (an e-commerce one reads as Easy Ship).
  deliveryMethod: { type: String, enum: DELIVERY_METHODS, immutable: true },
  // An e-book line that took one of the seller's limited copies at checkout;
  // only these give a copy back on cancellation.
  stockReserved: { type: Boolean },
  digitalSnapshot: {
    author: String,
    language: String,
    licenseTerms: String,
    format: String,
  },
  digitalFile: {
    type: new Schema({
      fileId: String,
      sha256: String,
      sizeBytes: Number,
      status: { type: String, enum: ['uploaded'] },
    }, { _id: false }),
    select: false,
  },
  additionalMessage: { type: String, default: "" },

  /**
   * Easy Returns terms frozen at checkout (services/easyReturns.service.js). Returns use these,
   * never the product's current settings. Absent on orders for products without the feature.
   */
  returnOption: { type: String, enum: ['EASY_RETURN', 'NO_EASY_RETURN'] },
  returnPolicySnapshot: {
    type: new Schema({ policyText: String, conditions: [String], allowedReasons: { type: [String], default: undefined } }, { _id: false }),
    default: undefined,
  },
  returnEligibilityDays: Number,
  returnExtraCharge: Number,   // per unit, already included in `price`
  finalItemPrice: Number,      // unit price paid, including the Easy Returns charge

  /**
   * The Return & Refund category policy, frozen at the moment THIS order
   * was created — never a live join to CategoryReturnPolicy. Resolved via
   * services/returnPolicy.service.js::buildReturnPolicySnapshot, the same
   * header-category walk (leaf/mid -> parent:null) Admin's own policy
   * screen uses; never recomputed later, so an Admin editing the category's
   * window afterwards can never move this order's own deadline.
   *
   * `returnWindowDays: null` means no policy was configured for this
   * item's header at all when the order was placed — distinct from an
   * admin's own explicit `0` (still non-returnable, but a deliberate
   * choice, not an absence). Both read as `returnEligible: false`.
   */
  returnPolicy: {
    headerCategoryId:   { type: ObjectId, ref: "Category" },
    headerCategoryName: String,
    returnEligible:     { type: Boolean, default: false },
    returnWindowDays:   { type: Number, default: null },
    source: { type: String, enum: ['global'] },

    /**
   * Seller return preference at purchase time. The resolved eligibility and
     * window above are immutable order terms, independent of later product edits.
   */
    sellerReturnable: { type: Boolean },
  },

  /**
   * When THIS item was actually delivered — set once, by whichever of the
   * two existing DELIVERED transitions applies (deliveryPartner.controller.js
   * ::verifyDeliveryOtp for rider-carried orders, seller.controller.js
   * ::updateOrderStatus for courier-carried ones). Always stamped on
   * delivery regardless of return eligibility; `returnEligibleUntil` is the
   * one that stays null for a non-returnable item.
   */
  deliveredAt: Date,

  /** deliveredAt + returnPolicy.returnWindowDays, computed once at delivery time. Null when not return-eligible. */
  returnEligibleUntil: Date,

  /**
   * Quantity of THIS item currently reserved by a Return that hasn't been
   * rejected/cancelled — i.e. RETURN_REQUESTED through REFUNDED, every
   * status except REJECTED/CANCELLED (see RETURN_QUANTITY_RELEASING_STATUSES
   * in constants/enums.js). Mutated ONLY via the atomic
   * `Order.updateOne({..., 'items._id':..., returnedQty:{$lte: qty-requested}}, {$inc:{'items.$.returnedQty': requested}})`
   * pattern in services/return.service.js — never read-then-written — so two
   * concurrent return requests for the same item can never together exceed
   * `qty`. Decremented back on REJECTED/CANCELLED. `qty - returnedQty` is
   * the live "still returnable" amount.
   */
  returnedQty: { type: Number, default: 0 },
  // The exchange that used this line's one allowed exchange (business rule: one exchange per purchased item).
  // Claimed atomically with the quantity reservation; released only if that exchange is rejected or cancelled.
  exchangeReturnId: { type: ObjectId, ref: 'Return' },

});

const timelineSchema = new Schema({
  status:    String,
  timestamp: { type: Date, default: Date.now },
  note:      String,
});

/**
 * One rider's response to being offered this order.
 *
 * Lives here rather than on `Delivery` because a `Delivery` document does not
 * exist until a rider actually accepts — every OFFERED/DECLINED_BY_RIDER/
 * OFFER_EXPIRED attempt happens before that, so `Order` is the only document
 * around for the whole pre-accept phase to attach to.
 *
 * `respondedAt` and `expiredAt` are separate fields rather than one shared
 * timestamp so a later read never has to infer which kind of ending it was
 * from which field happens to be set — the `status` says that, the field
 * name confirms it.
 */
const offerAttemptSchema = new Schema({
  riderId:     { type: ObjectId, ref: "DeliveryPartner", required: true },
  status:      { type: String, enum: OFFER_ATTEMPT_STATUSES, default: "OFFERED" },
  offeredAt:   { type: Date, default: Date.now },
  respondedAt: Date, // set when the rider accepts or declines
  expiredAt:   Date, // set when the offer times out unanswered
  reason:      String, // only ever set on a decline
  // The order's dispatchRound when this rider was (last) offered it; absent on older orders = round 0.
  round:       Number,
});

const orderSchema = new Schema(
  {
    orderNo: { type: String, unique: true }, // ORD-YYYYMMDD-RANDOM6
    userId:  { type: ObjectId, ref: "User", required: true },
    // Placed by a store review account (models/_reviewAccounts.js): kept out of payouts, reports and GST.
    isReview: { type: Boolean },

    /**
     * The checkout this order came out of, when one checkout produced several.
     *
     * A unified basket can hold two shops and two delivery modes, and each of
     * those is a separate journey — a separate pickup, status, carrier and
     * rider. They cannot be one order, because seven places downstream read
     * "the first item with a seller" as *the* pickup. So checkout creates one
     * order per fulfilment group and ties them together with this.
     *
     * Absent on every order placed the ordinary way, which is all 121 of them
     * today. Nothing reads it unless it is there.
     */
    groupRef: { type: String, index: true },

    /**
     * Set only on a replacement order created by an exchange (returnExchange.service.js). The customer pays
     * nothing (100% exchange credit, ₹0 prepaid), there is no finance snapshot so no seller earnings or
     * commission are posted (the original sale already did that), and cancelling it turns the exchange into
     * a normal refund of the original item instead of refunding this order.
     */
    exchange: {
      type: new Schema({
        returnId:        { type: ObjectId, ref: 'Return', required: true },
        returnNumber:    String,
        originalOrderId: { type: ObjectId, ref: 'Order', required: true },
        originalItemId:  { type: ObjectId, required: true },
      }, { _id: false }),
      default: undefined,
    },

    /**
     * The subscription this order was generated from, when it was one.
     *
     * Absent on every ordinary order — nothing existing reads either field.
     * They exist only so the rider's OTP-completion step (which already
     * knows nothing about subscriptions) can, as one small additive step,
     * write the outcome back onto the matching `Subscription.deliverySchedule`
     * row once this order is delivered.
     */
    subscriptionId:             { type: ObjectId, ref: "Subscription" },
    subscriptionDeliveryEntryId: { type: ObjectId },
    type:    { type: String, enum: ORDER_TYPES, required: true },
    // Physical channel remains unchanged for delivery, returns and commission.
    salesChannel: { type: String, enum: ['retail', 'wholesale'], default: 'retail', immutable: true },
    items:   [orderItemSchema],

    shippingAddress: {
      name:          String,
      phone:         String,
      line1:         String,
      line2:         String,
      city:          String,
      state:         String,
      pincode:       String,
      lat:           Number,
      lng:           Number,
      landmarkImage: { type: String, default: null },

      /**
       * How the coordinates were arrived at.
       *
       *   gps      — the customer stood there and tapped the button
       *   manual   — they typed it and a pin was placed
       *   geocoded — nobody pinned anything; checkout looked the text up
       *
       * Worth keeping apart. A geocoded pincode can land most of a kilometre
       * from the actual door, so a rider who cannot find the place, or a
       * distance that looks wrong, is explained by this field rather than
       * blamed on the rider.
       */
      locationSource: { type: String, enum: ['gps', 'manual', 'geocoded'] },
    },

    productTax: { type: Schema.Types.Mixed, immutable: true },
    pricing: {
      subtotal:       { type: Number, default: 0 },
      discountRepresentation: { type: String, enum: ['components-v1'] },
      discount:       { type: Number, default: 0 }, // distinct promotion component; coupon stored separately
      couponDiscount: { type: Number, default: 0 },
      couponCode:     String,
      cdsDiscount:    { type: Number, default: 0 }, // CDS member discount
      deliveryCharge: { type: Number, default: 0 },
      // Help Wallet / Social Work contribution — additive, never discounted
      // or waived by a coupon. donationTitle is a snapshot of the prompt's
      // title at the moment of the order, same discipline the delivery
      // snapshot uses, so an old receipt reads as it did then.
      donationAmount: { type: Number, default: 0 },
      donationTitle:  String,
      donationComment: { type: String, maxlength: 250, default: "" },
      /**
       * A tip for the rider, chosen by the customer at checkout.
       *
       * Additive and never discounted, exactly like donationAmount above —
       * and deliberately kept out of deliveryCharge. The delivery charge is
       * the platform's fee for carrying the parcel; this is the customer's
       * money for the person who carried it, and it is paid out to that rider
       * in full on delivery (see deliveryPartner.controller.js's
       * verifyDeliveryOtp). Keeping them as two fields is what makes "the
       * rider gets 100% of the tip" a thing the code can actually state.
       */
      tipAmount:      { type: Number, default: 0 },
      // Coins are retired. Always 0 on new orders; kept so old orders still
      // add up to what the customer actually paid.
      coinsUsed:      { type: Number, default: 0 },
      coinDiscount:   { type: Number, default: 0 },
      /**
       * Cash on Delivery handling fee (services/codCharge.service.js), frozen at checkout.
       * Only COD orders carry it; it is included in totalAmount, never discounted, and is
       * platform income (its own financial component), not seller earnings.
       * Absent on online orders and on orders placed before the feature.
       */
      codFeeEnabled:     Boolean,
      codFeeType:        { type: String, enum: ['FIXED', 'PERCENTAGE'] },
      codFeeValue:       Number,   // ₹ (FIXED) or % (PERCENTAGE) configured at checkout
      codFeeAmount:      Number,   // fee before GST
      codFeeTaxRate:     Number,
      codFeeTaxAmount:   Number,
      codFeeTotal:       Number,   // fee + GST, included in totalAmount
      codFeeDescription: String,
      codFeeSettingId:   { type: ObjectId, ref: "CodChargeSetting" },
      totalAmount:    { type: Number, default: 0 }, // already net of coinDiscount; includes codFeeTotal
    },

    coupon:        { type: ObjectId, ref: "Coupon" },
    paymentMethod: { type: String, enum: PAYMENT_METHODS },
    paymentId:     { type: ObjectId, ref: "Payment" },
    financialSnapshot: { type: Schema.Types.Mixed, immutable: true },
    financialOperationLog: { type: [Schema.Types.Mixed], default: undefined },
    // Audit trail of the checkout COD fee moving between sibling orders when the order carrying it
    // is cancelled (services/codFeeTransfer.service.js). Present on both the giving and receiving order.
    codFeeTransfers: { type: [Schema.Types.Mixed], default: undefined },
    financialRevision: { type: Number, default: 0 },
    financialPosting: { type: String, enum: ['held', 'eligible', 'reversed'] },
    financialReturnQuantities: { type: Schema.Types.Mixed, default: {} },
    // Cash evidence is separate from customer payment and seller payable.
    codFinance: { type: Schema.Types.Mixed },
    /**
     * COD paid by UPI at the door: the one-time Razorpay QR the rider showed (services/codUpiQr.service.js).
     * { qrId, amountPaise, imageUrl, closeBy, status: 'active'|'paid'|'closed', createdAt, partnerId,
     *   gatewayPaymentId?, paidAt? }. Payment evidence itself lives in codFinance.upi once verified.
     */
    codUpiQr: { type: Schema.Types.Mixed },
    // Last attempt by the finance automation job; an error explains why the
    // order still needs admin attention. Never holds money values.
    financeAutomation: { type: Schema.Types.Mixed },
    // Why the breakdown could not be frozen at checkout (order still placed).
    financialSnapshotError: { type: Schema.Types.Mixed },

    // Vendor acceptance is deliberately separate from payment state. Online
    // payment may complete before the shop responds; it must never count as
    // the shop accepting the work.
    vendorDecision: {
      status: { type: String, enum: ["pending", "accepted", "rejected"], default: "pending" },
      sellerId: { type: ObjectId, ref: "Seller" },
      reason: String,
      decidedAt: Date,
    },

    /**
     * Delivery routing — who carries this parcel.
     *
     * `internal` is one of our own riders, `shiprocket` is a courier. Absent
     * until seller selection on new regular e-commerce orders. `delivery.mode` below
     * records what the customer was offered and picked, which is a different
     * question with a different audience.
     */
    deliveryType: { type: String, enum: DELIVERY_TYPES },

    /**
     * The product delivery method this order was placed under (Easy Ship / Self Delivery / FBB)
     * and who runs its fulfilment. Frozen at placement: checkout groups lines by method, so an
     * order has exactly one. Absent on Quick orders and on everything placed before delivery
     * methods existed — services/deliveryMethod.service.js::orderDeliveryMethod reads those.
     */
    deliveryMethod: { type: String, enum: DELIVERY_METHODS, immutable: true },
    fulfillmentOwner: { type: String, enum: FULFILLMENT_OWNERS, immutable: true },
    /**
     * Where the parcel leaves from: the seller's shop, or an FBB warehouse. Frozen at placement (the warehouse
     * whose stock was reserved). services/fulfilmentOrigin.service.js is the one reader for pickup, tracking
     * and return destinations. Absent = the seller's shop, as for every order before FBB.
     */
    origin: {
      type: new Schema({ kind: { type: String, enum: ['seller', 'warehouse'], required: true }, warehouseId: { type: ObjectId, ref: 'Warehouse' } }, { _id: false }),
      default: undefined, immutable: true,
    },
    /**
     * FBB warehouse fulfilment (admin only; the seller sees, never acts). chargeTerms freezes the packaging
     * and fulfilment rates at placement when FBB charging was on; handedOverAt is set once, when the parcel
     * leaves the warehouse with a provider (stock leaves reserved, the fulfilment charge accrues).
     */
    fbb: {
      type: new Schema({
        status: { type: String, enum: ['awaiting_acceptance', 'accepted', 'picking', 'packed', 'handed_over'] },
        acceptedAt: Date, acceptedBy: { type: ObjectId, ref: 'Admin' },
        pickingAt: Date, packedAt: Date, packedBy: { type: ObjectId, ref: 'Admin' },
        handedOverAt: Date, handoffSource: String,
        // A parcel that came back to the warehouse undelivered (RTO): its units wait in quarantine until an
        // admin inspects them once (pending → done) and splits each line into sellable and damaged.
        returnInspection: {
          type: new Schema({
            status: { type: String, enum: ['pending', 'done'], required: true },
            arrivedAt: Date,
            lines: [new Schema({
              productId: { type: ObjectId, ref: 'Product' }, variantId: ObjectId, sellerId: { type: ObjectId, ref: 'Seller' },
              qty: Number, sellableQty: Number, damagedQty: Number,
            }, { _id: false })],
            inspectedAt: Date, inspectedBy: { type: ObjectId, ref: 'Admin' }, note: String,
          }, { _id: false }),
          default: undefined,
        },
        chargeTerms: {
          type: new Schema({
            configVersion: Number,
            packaging: { amountPaise: Number, basis: String },
            fulfillment: { amountPaise: Number, basis: String },
          }, { _id: false }),
          default: undefined,
        },
      }, { _id: false }),
      default: undefined,
    },

    // What was promised and charged at placement. Absent on Quick orders.
    delivery: { type: orderDeliverySchema, default: undefined },

    // Shiprocket (E-Commerce only)
    shiprocket: {
      environment: { type: String, enum: ['mock', 'sandbox', 'live'] },
      orderId:     String,
      shipmentId:  String,
      awb:         String,
      courier:     String,
      labelUrl:    String,
      trackingUrl: String,
      status:      String,
      // Latest courier scan from the webhook (never Bulkimart's own setup state).
      trackingStatus: String,
      trackingUpdatedAt: Date,
      // Shiprocket shipment_status_id of the latest applied scan, and its rank in the forward journey
      // (courierTracking.service.js). Scans ranked below the current one are recorded but never applied.
      trackingStatusId: Number,
      trackingRank: Number,
      // Last scheduled reconciliation poll (for shipments whose webhooks were missed).
      trackingCheckedAt: Date,
      // Shiprocket confirmed delivery: the only way a Shiprocket-booked order becomes Delivered.
      deliveredConfirmedAt: Date,
      /**
       * RTO / lost / damaged / destroyed / cancelled / undelivered shipment, waiting for an admin decision.
       * Nothing is refunded, restocked, cancelled or released automatically: the admin decides in
       * resolveShipmentException, which claims the exception before acting so a decision runs once.
       */
      exception: {
        status: { type: String, enum: ['open', 'resolving', 'resolved'] },
        type: { type: String, enum: ['UNDELIVERED', 'RTO_INITIATED', 'RTO_DELIVERED', 'LOST', 'DAMAGED', 'DESTROYED', 'CANCELLED'] },
        statusId: Number,
        providerStatus: String,
        detectedAt: Date,
        updatedAt: Date,
        history: [{ _id: false, type: { type: String }, statusId: Number, providerStatus: String, at: Date }],
        resolution: {
          decision: { type: String, enum: ['CANCEL_AND_REFUND', 'CLOSE_WITHOUT_REFUND', 'DELIVERED'] },
          restock: Boolean,
          sellerSettlement: { type: String, enum: ['NO_EARNING', 'FINANCE_REVIEW'] },
          customerMessage: String,
          note: String,
          by: { type: ObjectId, ref: 'Admin' },
          at: Date,
          token: String,
          outcome: String,
        },
      },
      /**
       * Cancelling a booked forward shipment (services/shipmentCancellation.service.js). Shiprocket is the source
       * of truth: the Bulkimart order is cancelled (refund + stock, once) only after Shiprocket confirms.
       *   requested         customer or seller asked; waits for an admin
       *   request_rejected  an admin declined the request (order unchanged)
       *   cancelling        an admin's cancel call to Shiprocket is in flight (claimed by `token`)
       *   awaiting_provider Shiprocket accepted the request but has not confirmed it yet
       *   uncertain         the call timed out / failed mid-way: check Shiprocket before trying again
       *   provider_rejected Shiprocket refused (e.g. already picked up); order unchanged
       *   provider_error    the call never reached Shiprocket (login failed); safe to retry
       *   confirmed         Shiprocket confirmed; finishing the Bulkimart cancellation (retryable)
       *   completed         order cancelled, refund and stock handled
       */
      cancellation: {
        state: { type: String, enum: ['requested', 'request_rejected', 'cancelling', 'awaiting_provider', 'uncertain', 'provider_rejected', 'provider_error', 'confirmed', 'completed'] },
        requestedBy: { kind: { type: String, enum: ['customer', 'seller', 'admin'] }, id: ObjectId },
        requestReason: String,
        requestedAt: Date,
        processedBy: { type: ObjectId, ref: 'Admin' },
        reason: String,
        decisionNote: String,
        restock: Boolean,
        token: String,
        attempts: { type: Number, default: 0 },
        lastAttemptAt: Date,
        providerMessage: String,
        confirmedAt: Date,
        confirmedVia: { type: String, enum: ['api', 'order_lookup', 'webhook'] },
        completedAt: Date,
        completionError: String,
        history: [{ _id: false, state: String, at: Date, by: String, note: String }],
      },
      idempotencyKey: String,
      operationId: String,
      requestedAt: Date,
      lastError: String,
      lastErrorAt: Date,
      pickupScheduledAt: Date,
      pickupLocation: String,
      pickupAddress: { address: String, address_2: String, city: String, state: String, pin_code: String, pickup_location: String, verificationMode: String },
      package: { length: Number, breadth: Number, height: Number, weight: Number },
      webhookEvents: [{
        eventId: String,
        status: String,
        receivedAt: Date,
        // Audit: provider status id, where it came from and what it changed.
        statusId: Number,
        source: { type: String, enum: ['webhook', 'reconciliation'] },
        outcome: String,
      }],
    },

    fulfillment: {
      requestedRiderId: { type: ObjectId, ref: 'DeliveryPartner' },
      // Set once the requested rider has been pushed the acceptable offer, so
      // repeated broadcasts for the same request do not ring them again.
      requestedRiderNotifiedAt: Date,
      readyAt: Date,
      assignmentPolicy: { type: String, enum: ['seller_after_acceptance', 'warehouse_after_acceptance'] },
      method: { type: String, enum: ["manual", "shiprocket", "third_party", "external_courier"] },
      selectedBy: { type: String, enum: ["seller", "admin", "system"] },
      selectedAt: Date,
      quote: {
        provider: String,
        courierCharge: Number,
        serviceFee: Number,
        customerDeliveryCharge: Number,
        customerAdditionalCharge: Number,
        quotedAt: Date,
        billingPolicy: { type: String, enum: ['checkout_charge_unchanged'] },
        currency: { type: String, default: "INR" },
        expiresAt: Date,
      },
      vendorConfirmedAt: Date,
      feeRuleVersion: String,
      chargeStatus: { type: String, enum: ["not_applicable", "pending", "blocked", "collected", "refunded"] },
      failureReason: String,
      financialSnapshotId: { type: ObjectId, ref: "QuickCommerceFinancialSnapshot" },
    },

    /**
     * A Self Delivery parcel the seller handed to a courier they arranged and pay for themselves
     * (deliveryType 'external'). Kept apart from `shiprocket`, which only ever holds Bulkimart's own
     * Shiprocket bookings. The seller reports each step; `events` is the audit trail of those reports.
     * Absent on every other order.
     */
    externalShipment: {
      type: new Schema({
        courierName: { type: String, required: true },
        awb: { type: String, required: true },
        trackingUrl: { type: String, required: true },
        dispatchedAt: { type: Date, required: true },
        deliveredAt: Date,
        status: { type: String, enum: ['dispatched', 'out_for_delivery', 'delivered', 'delivery_failed'], required: true },
        enteredBy: { type: ObjectId, ref: 'Seller' },
        events: [{ _id: false, status: String, at: Date, by: { type: String, enum: ['seller', 'admin', 'customer'] }, note: String }],
        /**
         * Who the customer's delivery charge is credited to when earnings post: the seller (who paid the
         * courier) or the platform. Fixed once, at hand-off, from SELF_DELIVERY_FEE_CREDIT_ENABLED, so later
         * changes to that switch never re-route a fee already promised (orderFinance.service.js).
         */
        deliveryFeePayee: { type: String, enum: ['seller', 'platform'] },
        /**
         * 'seller_self': a Quick order the store delivered itself because no rider was available (2026-12-15).
         * Delivered only with the customer's OTP; the store keeps the delivery charge (deliveryFeePayee 'seller').
         * The code is never read by default, so it cannot reach the seller in any order listing.
         */
        kind: { type: String, enum: ['courier', 'seller_self'] },
        otp: { type: String, select: false },
        otpIssuedAt: Date,
        otpAttempts: Number,
        otpVerifiedAt: Date,
        // Tracking corrections after hand-off: what was replaced, by whom and why. The current values are above.
        corrections: [{ _id: false, at: Date, by: { type: String, enum: ['seller', 'admin'] }, reason: String,
          previous: { courierName: String, awb: String, trackingUrl: String, dispatchedAt: Date } }],
        // The latest failed delivery attempt reported by the seller or an admin.
        failure: { reason: String, at: Date, by: { type: String, enum: ['seller', 'admin'] } },
        /**
         * The customer says a seller-reported delivery never arrived. While open, seller earnings for the
         * order are not posted; an admin resolves it (confirm delivered, or cancel and refund).
         */
        dispute: {
          status: { type: String, enum: ['open', 'resolved'] },
          reason: String, openedAt: Date,
          resolution: { type: String, enum: ['confirmed_delivered', 'cancelled_refunded'] },
          resolvedAt: Date, resolvedBy: { type: ObjectId, ref: 'Admin' }, note: String,
        },
      }, { _id: false }),
      default: undefined,
    },

    // Internal delivery (QCommerce)
    deliveryPartnerId: { type: ObjectId, ref: "DeliveryPartner" },
    deliveryId:        { type: ObjectId, ref: "Delivery" },

    assignmentHistory: [{
      partnerId: { type: ObjectId, ref: "DeliveryPartner" },
      assignedBy: { type: ObjectId },
      assignedByRole: { type: String, enum: ["admin", "seller", "system", "rider"] },
      assignedAt: { type: Date, default: Date.now },
      unassignedAt: Date,
      reason: String,
    }],

    // Every rider this order was offered to, and how each one resolved.
    offerAttempts: [offerAttemptSchema],
    /**
     * Fair assignment round (riderDispatch.service.js). Each rider is offered the order once per round; when every
     * rider within reach has answered, the order goes back to the seller, and sending it again starts a new round.
     */
    dispatchRound: { type: Number, default: 0 },
    // When the order was last flagged as stuck with no rider (admin urgent alert sent once per flag).
    stuckAlertAt: Date,

    // Status + Timeline
    status: {
      type: String,
      enum: [
        "placed", "confirmed", "preparing", "dispatched",
        "out_for_delivery", "delivered", "cancelled",
        "return_requested", "returned", "refunded",
      ],
      default: "placed",
    },
    timeline:     [timelineSchema],
    // When the order reached "delivered" (audit P5). Every delivery path already wrote it (stampDelivered, the rider
    // OTP update, digital activation) but it was not in the schema, so strict mode dropped it. Older orders fall back
    // to the delivered timeline entry or the item deliveredAt.
    deliveredAt:  { type: Date, index: true },
    cancelReason: String,

    /**
     * Money this order owes back, when the payment cannot be touched.
     *
     * A unified checkout takes one payment for several orders. Cancelling one of
     * them must not queue a refund for the whole payment — the other two are
     * still being delivered, and marking the shared record refund-pending would
     * be false about both of them.
     *
     * So the debt is recorded here instead, on the order that actually owes it,
     * with the amount that order was worth. A future refund phase reads this;
     * nothing today acts on it, and nothing pretends the customer has been paid.
     *
     * Absent on ordinary single-order payments, which keep queueing the refund
     * on the Payment exactly as they do now.
     */
    refundPending: {
      status: String,
      providerRefundId: String,
      amount:   { type: Number, min: 0 },
      reason:   String,
      markedAt: Date,
    },

    /**
     * Nobody could be found to carry this.
     *
     * Set when the widening rider search gives up. The order is deliberately
     * left alive — the shop has packed it and the customer has paid — so this
     * is the flag that stops it disappearing into the "dispatched" pile
     * unnoticed, and it is what an admin assignment board would query on.
     */
    needsManualAssignment: { type: Boolean, default: false },
    // Quick orders accepted but not packed in time: how many "order is delayed" reminders the seller got, and when
    // (services/quickOrderDelay.service.js).
    quickDelay: { reminders: { type: Number, default: 0 }, lastAt: Date },
    returnReason: String,
    returnImages: [String],
    notes:        String,
  },
  { timestamps: true }
);

orderSchema.index({ userId: 1, createdAt: -1 });
orderSchema.index({ status: 1 });
// Seller screens (order list newest first, dashboard, delayed Quick orders) look orders up by the seller on
// their items; without this every seller request read the whole collection (load test 2026-12-23).
orderSchema.index({ 'items.sellerId': 1, createdAt: -1 });
// Rider screens and the rider money summary look orders up by the assigned rider (profile refresh every 30 s).
orderSchema.index({ deliveryPartnerId: 1, status: 1 });
// Duplicate external tracking-number check (Self Delivery courier hand-off). Sparse: only those orders carry it.
orderSchema.index({ 'externalShipment.awb': 1 }, { sparse: true });
// Shiprocket webhooks, COD remittance lines and the admin tracking search all look orders up by AWB.
orderSchema.index({ 'shiprocket.awb': 1 }, { sparse: true });
orderSchema.index({ deliveryType: 1, updatedAt: -1 });

const itemFinancialEvidence = items => JSON.stringify((items || []).map(item => ({ id: String(item._id), product: String(item.productId), seller: String(item.sellerId || ''), variant: String(item.variantId || ''), qty: item.qty, price: item.price, tax: item.productTax })));
orderSchema.pre('save', async function () {
  if (!this.isNew && (this.isModified('financialSnapshot') || this.isModified('productTax'))) throw new Error('Order financial snapshots are immutable');
  if (!this.isNew && this.isModified('items')) {
    const previous = await this.constructor.findById(this._id).select('items').session(this.$session()).lean();
    if (itemFinancialEvidence(previous?.items) !== itemFinancialEvidence(this.items)) throw new Error('Order item financial snapshots are immutable');
  }
});
/**
 * The one sanctioned exception to the financial lock: moving the checkout's COD handling fee
 * off a cancelled order onto a not-yet-dispatched sibling (services/codFeeTransfer.service.js).
 * Only an updateOne carrying the `codFeeTransfer` option may do it, and only on these paths;
 * anything else in the same update is refused.
 */
const COD_FEE_TRANSFER_PATH = /^(pricing\.(codFee[A-Za-z]+|totalAmount)|financialSnapshot\.(expectedPaise|components\.codFeePaise)|timeline|codFeeTransfers|updatedAt)$/;
const assertCodFeeTransferUpdate = (update) => {
  for (const [operator, value] of Object.entries(update || {})) {
    if (!['$set', '$unset', '$push'].includes(operator)) throw new Error('COD fee transfer may only set, unset or append');
    for (const path of Object.keys(value || {})) if (!COD_FEE_TRANSFER_PATH.test(path)) throw new Error(`COD fee transfer cannot change ${path}`);
  }
};
for (const operation of ['updateOne', 'updateMany', 'findOneAndUpdate']) {
  orderSchema.pre(operation, async function () {
    const update = this.getUpdate();
    if (this.getOptions().codFeeTransfer) {
      if (operation !== 'updateOne' || Array.isArray(update)) throw new Error('COD fee transfer must be a single-order update');
      return assertCodFeeTransferUpdate(update);
    }
    if (Array.isArray(update)) throw new Error('Order pipeline replacement requires explicit financial history review');
    const snapshotPath = path => ['financialSnapshot', 'productTax'].some(root => path === root || String(path).startsWith(root + '.')) || /^items(?:\.[^.]+)?\.productTax(?:\.|$)/.test(path) || /^items\.[^.]+\.(price|qty|productId|sellerId|variantId)(\.|$)/.test(path);
    for (const [operator, value] of Object.entries(update || {})) {
      const paths = operator.startsWith('$') ? Object.entries(value || {}) : [[operator, value]];
      for (const [path, target] of paths) if (path === 'items') {
        if (operator !== '$set' || !Array.isArray(target)) throw new Error('Order items cannot be removed');
        const previous = await this.model.findOne(this.getFilter()).select('items').session(this.getOptions().session || null).lean();
        if (previous && itemFinancialEvidence(previous.items) !== itemFinancialEvidence(target)) throw new Error('Order item financial snapshots are immutable');
      }
      if (paths.some(([path, target]) => snapshotPath(path) || operator === '$rename' && snapshotPath(target))) throw new Error('Order financial snapshots are immutable');
    }
  });
}
for (const operation of ['replaceOne', 'findOneAndReplace']) orderSchema.pre(operation, function () { throw new Error('Order replacement would discard financial history'); });

// Generate orderNo BEFORE validation — `unique` + required checks run at validate time,
// so a pre('save') hook would fire too late and the first two orders would collide on null.
orderSchema.pre("validate", async function () {
  if (this.isNew) validateProductTaxSnapshot(this);
  // Store review accounts: only from the review store, and marked so it never counts as real business.
  if (this.isNew && await assertReviewCheckout(this.userId, (this.items || []).map((item) => item.sellerId), this.$session())) this.isReview = true;
  // An exchange replacement is not a sale: the original order's snapshot already carries the seller's earning.
  // Freezing one here would book the goods again as gross revenue with a 100% platform-funded discount.
  if (this.isNew && !this.financialSnapshot && !this.exchange?.returnId) {
    const { buildOrderFinancialSnapshot } = await import('../services/vendorCommission.service.js');
    try {
      this.financialSnapshot = await buildOrderFinancialSnapshot(this, this.$session());
    } catch (error) {
      // Finance bookkeeping must never block a customer's checkout. An order
      // whose breakdown cannot be frozen (unusual quantity, price precision,
      // a rule larger than the item) is settled through the reviewed
      // old-order process instead; the reason is kept for the admin.
      // Database errors are not swallowed.
      if (!error?.status) throw error;
      this.financialSnapshotError = { message: error.message, at: new Date() };
      console.error(`[FINANCE] Order breakdown not recorded: ${error.message}`);
    }
  }
  if (!this.orderNo) {
    const ymd = istYmd();
    const rand = Math.random().toString(36).slice(2, 8).toUpperCase().padEnd(6, "0");
    this.orderNo = `ORD-${ymd}-${rand}`;
  }
});

const Order = model("Order", orderSchema);
export default Order;
