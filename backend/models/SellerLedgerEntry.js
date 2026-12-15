import { moneyPaise } from '../utils/financeMoney.js';
import mongoose from 'mongoose';

const { Schema, model } = mongoose;

export const SELLER_LEDGER_BUCKETS = ['pending', 'held', 'eligible', 'reserved', 'settled'];
export const SELLER_LEDGER_TYPES = [
  'advertising_receipt', 'advertising_tax', 'advertising_refund', 'advertising_recognition',
  'order_earning', 'platform_commission', 'quick_freight_obligation',
  'quick_service_fee', 'payout_reservation', 'payout_settlement',
  'adjustment', 'reversal', 'cod_hold', 'return_hold', 'quick_fee_tax', 'quick_fee_payment',
  'commission_tax', 'delivery_earning', 'cod_cash', 'customer_delivery', 'customer_cod_fee', 'cod_fee_tax', 'merchandise_gross',
  'tcs_deduction', 'tds_deduction', 'platform_discount', 'cod_shortage_writeoff',
  'same_day_incentive', 'courier_cost',
  // Customer delivery charge credited to a seller who arranged and paid their own courier (Self Delivery).
  'self_delivery_fee',
  // FBB service charges owed by a seller (account seller_fbb_obligation), their reversal, the seller's advance
  // payment, and settlement from eligible earnings (a balanced pair: seller_payable debit + obligation credit).
  'fbb_storage_fee', 'fbb_packaging_fee', 'fbb_fulfillment_fee', 'fbb_fee_reversal', 'fbb_fee_payment', 'fbb_fee_settlement',
  // Rider wallet (COD parcels): earning kept from cash, cash owed to Bulkimart, and the rider's payments of it.
  'parcel_earning', 'parcel_cash_due', 'rider_cash_payment',
  // FBB pickup subscription fee collected by Bulkimart (account fbb_subscription_collections) and its reversal.
  // Never a seller earning or an FBB obligation: these entries carry no sellerId.
  'fbb_subscription_fee', 'fbb_subscription_reversal',
  // New rider's joining fee: collected by Bulkimart (account rider_joining_fee_collections, online or from earnings)
  // and its refund; the share taken from a trip earning is a joining_fee_instalment debit on rider_payable.
  'rider_joining_fee', 'rider_joining_fee_refund', 'joining_fee_instalment',
  // New seller's joining fee: collected by Bulkimart (account seller_joining_fee_collections, online or from earnings)
  // and its refund; the share taken from a released order earning is a seller_joining_fee_instalment debit on seller_payable.
  'seller_joining_fee', 'seller_joining_fee_refund', 'seller_joining_fee_instalment',
  // Rider deposit to Bulkimart (services/riderDeposit.service.js): money received (UPI online or confirmed cash) goes into the
  // rider's deposit credit (account rider_deposit_credit) and leaves it as it is applied to shop COD orders or parcel debt.
  'rider_deposit', 'rider_deposit_applied',
  // Referral & Earn (services/referral.service.js): a reward credited to a rider (rider_payable) or seller (seller_payable)
  // and its reversal, each mirrored on Bulkimart's referral_expense account (customer rewards go to the customer wallet).
  'referral_reward', 'referral_reward_reversal',
  // Cancellation charges (services/cancellationCharges.service.js, owner decisions 2026-12-15). A rider's charge is
  // taken from their trip earnings (rider_payable debit, mirrored on rider_cancel_charge_collections) and never
  // touches COD debt or the joining fee; a seller's penalty is a seller_payable debit, mirrored on
  // seller_cancel_penalty_collections. Each has its own refund type for an admin reversal.
  'rider_cancel_charge', 'rider_cancel_charge_refund', 'seller_cancel_penalty', 'seller_cancel_penalty_refund',
  // COD a store collected on a Quick order it delivered itself: the cash it kept (seller_payable debit, leaves the
  // hold with the order) and its online payment of Bulkimart's share (seller_payable credit, eligible).
  'store_cash_held', 'store_cash_payment',
];
// Quick Shiprocket charges a seller prepays. They are a seller obligation with
// its own payment, never part of the seller's earnings buckets.
export const SELLER_FBB_OBLIGATION_TYPES = ['fbb_storage_fee', 'fbb_packaging_fee', 'fbb_fulfillment_fee', 'fbb_fee_reversal', 'fbb_fee_payment', 'fbb_fee_settlement'];
export const SELLER_COURIER_OBLIGATION_TYPES = ['quick_freight_obligation', 'quick_service_fee', 'quick_fee_tax', 'quick_fee_payment'];

const sellerLedgerEntrySchema = new Schema({
  entryNo: { type: String, required: true, unique: true, immutable: true },
  idempotencyKey: { type: String, required: true, unique: true, immutable: true },
  sellerId: { type: Schema.Types.ObjectId, ref: 'Seller', index: true, immutable: true },
  partnerId: { type: Schema.Types.ObjectId, ref: 'DeliveryPartner', immutable: true },
  deliveryId: { type: Schema.Types.ObjectId, ref: 'Delivery', immutable: true },
  account: { type: String, enum: ['service_collections', 'gst_assistance_collections', 'advertising_cash', 'advertising_liability', 'advertising_tax', 'advertising_revenue', 'seller_payable', 'rider_payable', 'commission_revenue', 'tax_liability', 'tcs_liability', 'tds_liability', 'platform_discount_expense', 'cod_shortage_expense', 'customer_delivery', 'customer_cod_fee', 'cod_custody', 'cod_excess_liability', 'merchandise_gross', 'legal_provider_payable', 'legal_collections', 'parcel_collections', 'parcel_cash_custody', 'parcel_driver_payable', 'parcel_revenue', 'seller_courier_obligation', 'courier_expense', 'seller_fbb_obligation', 'fbb_subscription_collections', 'rider_joining_fee_collections', 'seller_joining_fee_collections', 'rider_deposit_credit', 'referral_expense', 'rider_cancel_charge_collections', 'seller_cancel_penalty_collections'], default: 'seller_payable', immutable: true },
  advertisingCampaignId: { type: Schema.Types.ObjectId, ref: 'SellerPromotion', immutable: true },
  advertiserSellerId: { type: Schema.Types.ObjectId, ref: 'Seller', immutable: true },
  advertisingRevision: { type: Number, immutable: true },
  parcelDeliveryId: { type: Schema.Types.ObjectId, ref: 'ParcelDelivery', immutable: true },
  gstAssistanceRequestId: { type: Schema.Types.ObjectId, ref: 'GstAssistanceRequest', immutable: true },
  fbbSubscriptionId: { type: Schema.Types.ObjectId, ref: 'SellerFbbSubscription', immutable: true },
  orderId: { type: Schema.Types.ObjectId, ref: 'Order', index: true, immutable: true },
  payoutId: { type: Schema.Types.ObjectId, ref: 'SellerPayout', index: true, immutable: true },
  deliveryPayoutId: { type: Schema.Types.ObjectId, ref: 'DeliveryPayout', immutable: true },
  paymentId: { type: Schema.Types.ObjectId, ref: 'Payment', immutable: true },
  serviceApplicationId: { type: Schema.Types.ObjectId, ref: 'ServiceApplication', immutable: true },
  providerId: { type: Schema.Types.ObjectId, ref: 'LegalProvider', immutable: true },
  snapshotId: { type: Schema.Types.ObjectId, ref: 'QuickCommerceFinancialSnapshot', immutable: true },
  type: { type: String, enum: SELLER_LEDGER_TYPES, required: true, immutable: true },
  direction: { type: String, enum: ['credit', 'debit'], required: true, immutable: true },
  bucket: { type: String, enum: SELLER_LEDGER_BUCKETS, required: true, immutable: true },
  amount: { type: Number, required: true, min: 0.01, immutable: true },
  currency: { type: String, default: 'INR', immutable: true },
  status: { type: String, enum: ['posted', 'reversal'], default: 'posted', immutable: true },
  reversesEntryId: { type: Schema.Types.ObjectId, ref: 'SellerLedgerEntry', immutable: true },
  reference: { type: String, immutable: true },
  description: { type: String, required: true, immutable: true },
  metadata: { type: Schema.Types.Mixed, default: {}, immutable: true },
  postedBy: { type: Schema.Types.ObjectId, immutable: true },
  postedByRole: { type: String, enum: ['system', 'admin'], default: 'system', immutable: true },
}, { timestamps: true, collection: 'seller_ledger_entries' });

sellerLedgerEntrySchema.index({ sellerId: 1, createdAt: -1 });
sellerLedgerEntrySchema.index({ orderId: 1, type: 1 });

const denyMutation = function denyMutation() {
  throw new Error('Seller ledger entries are append-only; post a compensating entry instead');
};
sellerLedgerEntrySchema.pre('updateOne', denyMutation);
sellerLedgerEntrySchema.pre('updateMany', denyMutation);
sellerLedgerEntrySchema.pre('findOneAndUpdate', denyMutation);
sellerLedgerEntrySchema.pre('deleteOne', denyMutation);
sellerLedgerEntrySchema.pre('deleteMany', denyMutation);
for (const operation of ['replaceOne', 'findOneAndReplace', 'findOneAndDelete']) sellerLedgerEntrySchema.pre(operation, denyMutation);
sellerLedgerEntrySchema.pre('bulkWrite', denyMutation);
sellerLedgerEntrySchema.pre('save', function () { if (!this.isNew) denyMutation(); });
sellerLedgerEntrySchema.pre('validate', function () {
  if (this.account === 'service_collections' && (!this.serviceApplicationId || !this.paymentId || this.bucket !== 'held' || ['sellerId','partnerId','orderId','parcelDeliveryId','gstAssistanceRequestId','providerId','advertisingCampaignId','snapshotId'].some(k => this[k]))) throw new Error('Service collections require exclusive held application and payment references');
  if (this.gstAssistanceRequestId && (this.account !== 'gst_assistance_collections' || this.bucket !== 'held' || !this.paymentId || ['sellerId','partnerId','orderId','parcelDeliveryId','serviceApplicationId','advertisingCampaignId','advertiserSellerId','snapshotId'].some(k=>this[k]))) throw new Error('GST service collections require exclusive held service references');
  if (this.account === 'gst_assistance_collections' && !this.gstAssistanceRequestId) throw new Error('GST service collections require a GST assistance request');
  if ((this.account === 'fbb_subscription_collections' || this.fbbSubscriptionId || ['fbb_subscription_fee', 'fbb_subscription_reversal'].includes(this.type))
    && (this.account !== 'fbb_subscription_collections' || !this.fbbSubscriptionId || !this.paymentId || this.bucket !== 'held' || !['fbb_subscription_fee', 'fbb_subscription_reversal'].includes(this.type)
      || ['sellerId','partnerId','orderId','payoutId','deliveryId','deliveryPayoutId','parcelDeliveryId','serviceApplicationId','gstAssistanceRequestId','providerId','advertisingCampaignId','advertiserSellerId','snapshotId'].some(k => this[k]))) {
    throw new Error('FBB subscription collections require exclusive held subscription and payment references and no seller balance');
  }
  // Rider joining fee: Bulkimart's collection carries no rider balance (the rider is named in metadata only), and the
  // share taken from a trip earning is a rider_payable debit from the available bucket.
  if ((this.account === 'rider_joining_fee_collections' || ['rider_joining_fee', 'rider_joining_fee_refund'].includes(this.type))
    && (this.account !== 'rider_joining_fee_collections' || this.bucket !== 'held' || !['rider_joining_fee', 'rider_joining_fee_refund'].includes(this.type) || !this.metadata?.riderJoiningFeeId
      || ['sellerId','partnerId','orderId','payoutId','deliveryId','deliveryPayoutId','parcelDeliveryId','serviceApplicationId','gstAssistanceRequestId','fbbSubscriptionId','providerId','advertisingCampaignId','advertiserSellerId','snapshotId'].some(k => this[k]))) {
    throw new Error('Rider joining fee collections require the held collection account, a joining fee reference and no seller or rider balance');
  }
  if (this.type === 'joining_fee_instalment' && (this.account !== 'rider_payable' || !this.partnerId || this.bucket !== 'eligible' || this.direction !== 'debit')) {
    throw new Error('A joining fee instalment is a debit from the rider\'s available earnings');
  }
  // Seller joining fee: the same rules. Bulkimart's collection carries no seller balance (the seller is named in metadata
  // only), and the share taken from an order earning is a seller_payable debit from the available (eligible) bucket.
  if ((this.account === 'seller_joining_fee_collections' || ['seller_joining_fee', 'seller_joining_fee_refund'].includes(this.type))
    && (this.account !== 'seller_joining_fee_collections' || this.bucket !== 'held' || !['seller_joining_fee', 'seller_joining_fee_refund'].includes(this.type) || !this.metadata?.sellerJoiningFeeId
      || ['sellerId','partnerId','orderId','payoutId','deliveryId','deliveryPayoutId','parcelDeliveryId','serviceApplicationId','gstAssistanceRequestId','fbbSubscriptionId','providerId','advertisingCampaignId','advertiserSellerId','snapshotId'].some(k => this[k]))) {
    throw new Error('Seller joining fee collections require the held collection account, a joining fee reference and no seller or rider balance');
  }
  if (this.type === 'seller_joining_fee_instalment' && (this.account !== 'seller_payable' || !this.sellerId || this.partnerId || this.bucket !== 'eligible' || this.direction !== 'debit' || !this.metadata?.sellerJoiningFeeId)) {
    throw new Error('A seller joining fee instalment is a debit from the seller\'s available earnings');
  }
  // Rider deposit credit: the rider's money Bulkimart has received and not yet applied. Rider only, held, never negative
  // in total; each entry names the deposit (credit) or the deposit run (applied) in metadata.
  if ((this.account === 'rider_deposit_credit' || ['rider_deposit', 'rider_deposit_applied'].includes(this.type))
    && (this.account !== 'rider_deposit_credit' || !this.partnerId || this.bucket !== 'held' || !['rider_deposit', 'rider_deposit_applied'].includes(this.type) || !this.metadata?.riderDepositId
      || (this.type === 'rider_deposit' && this.direction !== 'credit') || (this.type === 'rider_deposit_applied' && this.direction !== 'debit')
      || ['sellerId','orderId','payoutId','deliveryId','deliveryPayoutId','parcelDeliveryId','serviceApplicationId','gstAssistanceRequestId','fbbSubscriptionId','providerId','advertisingCampaignId','advertiserSellerId','snapshotId'].some(k => this[k]))) {
    throw new Error('Rider deposit credit entries require a rider, the held bucket and a deposit reference');
  }
  // Referral rewards: a credit to the referrer's available earnings (reversal: a debit), and Bulkimart's cost on
  // referral_expense (held, no seller or rider balance; the reward is named in metadata).
  if (this.account === 'referral_expense' && (this.bucket !== 'held' || !['referral_reward', 'referral_reward_reversal'].includes(this.type) || !this.metadata?.referralRewardId
    || ['sellerId','partnerId','orderId','payoutId','deliveryId','deliveryPayoutId','parcelDeliveryId','serviceApplicationId','gstAssistanceRequestId','fbbSubscriptionId','providerId','advertisingCampaignId','advertiserSellerId','snapshotId'].some(k => this[k]))) {
    throw new Error('Referral expense entries require the held expense account, a reward reference and no seller or rider balance');
  }
  if (['referral_reward', 'referral_reward_reversal'].includes(this.type) && this.account !== 'referral_expense'
    && !(this.bucket === 'eligible' && this.metadata?.referralRewardId && ((this.account === 'rider_payable' && this.partnerId && !this.sellerId) || (this.account === 'seller_payable' && this.sellerId && !this.partnerId)))) {
    throw new Error('A referral reward belongs to a rider\'s or seller\'s available earnings');
  }
  moneyPaise(this.amount);
  if (this.currency !== 'INR') throw new Error('Only INR ledger entries are supported');
  if (this.advertisingCampaignId || this.account?.startsWith('advertising_')) {
    if (!this.advertisingCampaignId || !this.advertiserSellerId || !this.advertisingRevision || !this.paymentId || !this.account?.startsWith('advertising_') || !this.type?.startsWith('advertising_') || this.bucket !== 'held' || this.currency !== 'INR'
      || ['sellerId','partnerId','orderId','payoutId','deliveryId','deliveryPayoutId','parcelDeliveryId','serviceApplicationId','providerId','snapshotId'].some(k=>this[k])) throw Error('Advertising postings require exclusive advertising references and accounts');
  }
  if (this.parcelDeliveryId && (this.bucket!=='held' || this.currency!=='INR' || !['parcel_collections','parcel_cash_custody','parcel_driver_payable','parcel_revenue','tax_liability'].includes(this.account) || ['sellerId','orderId','deliveryId','payoutId','deliveryPayoutId','serviceApplicationId','providerId','snapshotId'].some(k=>this[k]))) throw new Error('Parcel postings require held INR balances and exclusive parcel references and accounts');
  if (this.account === 'seller_payable' && !this.sellerId) throw new Error('Seller payable requires sellerId');
  if (this.account === 'seller_courier_obligation' && (!this.sellerId || !SELLER_COURIER_OBLIGATION_TYPES.includes(this.type))) throw new Error('Seller courier obligations require a seller and a courier obligation type');
  if (this.account === 'seller_fbb_obligation' && (!this.sellerId || !SELLER_FBB_OBLIGATION_TYPES.includes(this.type))) throw new Error('FBB obligations require a seller and an FBB charge type');
  if (SELLER_FBB_OBLIGATION_TYPES.includes(this.type) && this.account !== 'seller_fbb_obligation' && !(this.type === 'fbb_fee_settlement' && this.account === 'seller_payable' && this.direction === 'debit' && this.bucket === 'eligible')) throw new Error('FBB charge entries belong to the FBB obligation account');
  if (this.account === 'courier_expense' && (this.type !== 'courier_cost' || !this.orderId || this.sellerId || this.partnerId)) throw new Error('Courier expense requires an order and no seller or rider');
  if (this.account === 'rider_payable' && !this.partnerId) throw new Error('Rider payable requires partnerId');
  if (this.account?.startsWith('parcel_') && !this.parcelDeliveryId) throw new Error('Parcel account requires parcelDeliveryId');
  if (this.account === 'parcel_driver_payable' && !this.partnerId) throw new Error('Parcel driver payable requires partnerId');
  if (this.account === 'legal_provider_payable' && !this.providerId) throw new Error('Legal payable requires providerId');
});

const SellerLedgerEntry = model('SellerLedgerEntry', sellerLedgerEntrySchema);
export default SellerLedgerEntry;
