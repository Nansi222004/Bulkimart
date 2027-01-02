import { deleteMySellerAccount } from '../controllers/accountManagement.controller.js';
import { getProfile, updateProfile } from '../controllers/user.controller.js';
import express from 'express';
import { getPickupStatus, retryPickupSync } from '../controllers/sellerPickup.controller.js';
import {
  startOnboarding,
  submitStep1,
  submitStep2,
  submitStep3,
  submitStep4,
  submitApplication,
  getMySellerProfile,
  updateStoreProfile,
  getDashboard,
  getSellerOrders,
  updateOrderStatus, getSellerCancelStanding,
  updateSalesChannels,
  requestWholesaleChannel,
  getSellerFaqs,
  answerSellerFaq,
  getSelfDeliveryArea,
  updateSelfDeliveryArea,
  getSellerFbb,
  startSellerFbbPayment,
  verifySellerFbbPayment,
  createSellerFbbShipment,
  cancelSellerFbbShipment,
  getRegistrationDeliveryMethods,
  changeDeliveryDefault,
} from '../controllers/seller.controller.js';
import { listSellerReturns, getSellerReturn, sellerDecideReturnCtrl, assignRiderForReturn, sellerConfirmReturnReceived, selectReturnPickup, refreshReturnCourier, cancelReturnPickup, getReturnPickupOptions } from '../controllers/return.controller.js';
import {
  getFulfillmentOptions, selectManualFulfillment, createShiprocketShipment,
  dispatchExternalCourier, updateExternalCourier, startSelfDelivery, completeSelfDelivery,
} from '../controllers/fulfillment.controller.js';
import { protect, requireSellerSession } from '../middlewares/auth.middleware.js';
import { getMySellerJoiningFee, chooseMySellerJoiningFee, startMySellerJoiningFeeCheckout, verifyMySellerJoiningFeePayment } from '../controllers/sellerJoiningFee.controller.js';
import { requireApprovedSeller } from '../middlewares/vendor.middleware.js';
import { listCampaignsForSeller, getCampaignForSeller, acceptCampaignParticipation, rejectCampaignParticipation, withdrawCampaignParticipation } from '../controllers/campaign.controller.js';
import { getSellerOrderInvoice, createSellerInvoicePrintLink, getSellerOrderCreditNotes } from '../controllers/taxInvoice.controller.js';
import {
  getSellerFinanceSummary, listSellerLedger, getSellerOrderFinance, requestSellerPayout, getSellerTaxStatement, createSellerReportDownloadLink,
} from '../controllers/sellerFinance.controller.js';
import { uploadFields, uploadSingle, uploadPickupInvoice, uploadBrandDocuments } from '../middlewares/upload.middleware.js';
import * as sellerBrands from '../controllers/sellerBrand.controller.js';
import * as fbbPickup from '../controllers/sellerFbbPickup.controller.js';
import { bulkUpdateOrderStatus, getPicklist, createPicklistPrintLink, getShippingLabels } from '../controllers/sellerBulkOrders.controller.js';
import Seller from '../models/Seller.js';
import { getMyStoreCash, startMyStoreCashPayment, verifyMyStoreCashPayment } from '../controllers/storeCash.controller.js';

const router = express.Router();
router.delete('/account', protect, requireSellerSession, deleteMySellerAccount);
router.delete('/profile', protect, requireSellerSession, deleteMySellerAccount);

// Public store details for checkout & order tracking
router.get('/public/:id', async (req, res) => {
  try {
    if (!/^[a-f\d]{24}$/i.test(String(req.params.id || ''))) {
      return res.status(400).json({ success: false, message: 'Invalid seller reference' });
    }
    const s = await Seller.findOne({ _id: req.params.id, status: 'approved', isDeleted: { $ne: true } }).populate('userId', 'phone name').lean();
    if (!s) {
      return res.status(404).json({ success: false, message: 'Seller not found' });
    }
    const name = s.storeDetails?.name || s.businessName || 'Local Partner Store';
    const phone = s.storeDetails?.phone || s.userId?.phone || '';
    const addressParts = [
      s.storeDetails?.address,
      s.storeDetails?.city,
      s.storeDetails?.state,
      s.storeDetails?.pincode,
    ].filter(Boolean);
    const address = addressParts.length > 0 ? addressParts.join(', ') : (s.storeDetails?.city || '');
    return res.json({
      success: true,
      data: {
        _id: s._id,
        name,
        phone,
        address,
        city: s.storeDetails?.city || '',
        // Where the store is, for the Quick delivery time at checkout. The same point is already
        // shown to buyers as the store pin on the order-tracking map.
        ...(Number.isFinite(s.storeDetails?.lat) && Number.isFinite(s.storeDetails?.lng)
          ? { lat: s.storeDetails.lat, lng: s.storeDetails.lng } : {}),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Apply auth to all subsequent seller routes
router.use(protect, requireSellerSession);
router.get('/account-profile', getProfile);
router.put('/account-profile', uploadSingle('avatar'), updateProfile);

router.post('/start', startOnboarding);
// Registration: the default delivery methods (with COD rules, duties and FBB charges) a Shop All seller picks from.
router.get('/registration/delivery-methods', getRegistrationDeliveryMethods);
router.put('/step/1', submitStep1);

router.put('/step/2', uploadFields([
  { name: 'aadhaarFront', maxCount: 1 },
  { name: 'aadhaarBack', maxCount: 1 }
]), submitStep2);

router.put('/step/3', uploadSingle('passbookUrl'), submitStep3);

router.put('/step/4', uploadFields([
  { name: 'gstin_cert', maxCount: 1 },
  { name: 'trade_license', maxCount: 1 },
  { name: 'pan_card', maxCount: 1 },
  { name: 'fssai_cert', maxCount: 1 }
]), submitStep4);

router.post('/submit', submitApplication);
// Joining fee (when switched on): chosen and paid during registration; "pay the rest" stays open after approval.
router.get('/joining-fee', getMySellerJoiningFee);
router.post('/joining-fee/choice', chooseMySellerJoiningFee);
router.post('/joining-fee/checkout', startMySellerJoiningFeeCheckout);
router.post('/joining-fee/verify', verifyMySellerJoiningFeePayment);
router.get('/me', getMySellerProfile);
router.get('/pickup-sync', getPickupStatus);
router.post('/pickup-sync/retry', retryPickupSync);

router.put('/profile', uploadFields([
  { name: 'logo', maxCount: 1 },
  { name: 'banner', maxCount: 1 }
]), updateStoreProfile);

// ---------------------------------------------------------------------------
// SELLER PANEL — approved sellers only.
// Everything above this line is onboarding and stays open to any signed-in user,
// otherwise they could never complete registration or check their own status.
// ---------------------------------------------------------------------------
router.get('/dashboard', requireApprovedSeller, getDashboard);
router.get('/orders', requireApprovedSeller, getSellerOrders);
// Shop All bulk processing: accept / start preparing several orders, and a read-only pick list with packing slips.
router.post('/orders/bulk-status', requireApprovedSeller, bulkUpdateOrderStatus);
router.post('/orders/picklist', requireApprovedSeller, getPicklist);
router.post('/orders/picklist/print-link', requireApprovedSeller, createPicklistPrintLink);
router.post('/orders/labels', requireApprovedSeller, getShippingLabels);
router.get('/orders/:id', requireApprovedSeller, getSellerOrders);
// Campaign participation: a deal applies to a product only after the seller accepts it.
router.get('/campaigns', requireApprovedSeller, listCampaignsForSeller);
router.get('/campaigns/:id', requireApprovedSeller, getCampaignForSeller);
router.patch('/campaigns/:id/accept', requireApprovedSeller, acceptCampaignParticipation);
router.patch('/campaigns/:id/reject', requireApprovedSeller, rejectCampaignParticipation);
router.patch('/campaigns/:id/withdraw', requireApprovedSeller, withdrawCampaignParticipation);
router.patch('/orders/:id/status', requireApprovedSeller, updateOrderStatus);
router.get('/cancel-standing', requireApprovedSeller, getSellerCancelStanding);
// COD the store collected itself: Bulkimart's share comes out of payouts, or the store pays it now (Razorpay).
router.get('/store-cash', requireApprovedSeller, getMyStoreCash);
router.post('/store-cash/payments', requireApprovedSeller, startMyStoreCashPayment);
router.post('/store-cash/payments/verify', requireApprovedSeller, verifyMyStoreCashPayment);
router.get('/orders/:id/fulfillment-options', requireApprovedSeller, getFulfillmentOptions);
router.post('/orders/:id/fulfillment/manual', requireApprovedSeller, selectManualFulfillment);
router.post('/orders/:id/fulfillment/shiprocket', requireApprovedSeller, createShiprocketShipment);
// Self Delivery: the seller's own courier (tracking required) and the area they deliver to.
router.post('/orders/:id/fulfillment/external', requireApprovedSeller, dispatchExternalCourier);
router.patch('/orders/:id/fulfillment/external', requireApprovedSeller, updateExternalCourier);
router.post('/orders/:id/self-delivery/start', requireApprovedSeller, startSelfDelivery);
router.post('/orders/:id/self-delivery/complete', requireApprovedSeller, completeSelfDelivery);
router.get('/self-delivery-area', requireApprovedSeller, getSelfDeliveryArea);
router.put('/self-delivery-area', requireApprovedSeller, updateSelfDeliveryArea);
// The store's default delivery method (new products only); the seller decides, no admin approval.
router.put('/delivery-default', requireApprovedSeller, changeDeliveryDefault);
// Fulfilled by Bulkimart: warehouse stock and receipts (read only), charges, and advance payment of what is owed.
router.get('/fbb', requireApprovedSeller, getSellerFbb);
router.post('/fbb/payments', requireApprovedSeller, startSellerFbbPayment);
router.post('/fbb/payments/verify', requireApprovedSeller, verifySellerFbbPayment);
// Old "I've sent stock" notice: retired while Bulkimart Pickup is on (410 for older apps); cancel still works for old records.
router.post('/fbb/shipments', requireApprovedSeller, createSellerFbbShipment);
router.post('/fbb/shipments/:id/cancel', requireApprovedSeller, cancelSellerFbbShipment);
// Bulkimart Pickup: pickup packages (Razorpay), and stock pickup requests under an active package.
router.get('/fbb/subscriptions', requireApprovedSeller, fbbPickup.getSellerFbbSubscriptions);
router.post('/fbb/subscriptions/checkout', requireApprovedSeller, fbbPickup.startSellerFbbSubscription);
router.post('/fbb/subscriptions/verify', requireApprovedSeller, fbbPickup.verifySellerFbbSubscription);
router.post('/fbb/pickups', requireApprovedSeller, uploadPickupInvoice, fbbPickup.createSellerFbbPickup);
router.get('/fbb/pickups/:id', requireApprovedSeller, fbbPickup.getSellerFbbPickup);
router.get('/fbb/pickups/:id/invoice', requireApprovedSeller, fbbPickup.getSellerFbbPickupInvoice);
router.post('/fbb/pickups/:id/cancel', requireApprovedSeller, fbbPickup.cancelSellerFbbPickup);
// Brand registration with trademark proof; approved brands become choosable in the product form (exclusive).
router.get('/brands', requireApprovedSeller, sellerBrands.getMyBrands);
router.post('/brands', requireApprovedSeller, uploadBrandDocuments, sellerBrands.registerBrand);
router.post('/brands/:id/withdraw', requireApprovedSeller, sellerBrands.withdrawMyBrand);
router.get('/brands/:id/documents/:kind', requireApprovedSeller, sellerBrands.myBrandDocument);
router.get('/orders/:id/financial-breakdown', requireApprovedSeller, getSellerOrderFinance);
router.get('/orders/:id/invoice', requireApprovedSeller, getSellerOrderInvoice);
router.get('/orders/:id/credit-notes', requireApprovedSeller, getSellerOrderCreditNotes);
router.post('/orders/:id/invoice/print-link', requireApprovedSeller, createSellerInvoicePrintLink);
router.get('/finances/summary', requireApprovedSeller, getSellerFinanceSummary);
router.get('/finances/ledger', requireApprovedSeller, listSellerLedger);
router.get('/finances/tax-statement', requireApprovedSeller, getSellerTaxStatement);
// Downloads (GST, revenue, payments to date, outstanding): a signed 10-minute link to GET /api/seller-report/:token.
router.post('/reports/:kind/link', requireApprovedSeller, createSellerReportDownloadLink);
router.post('/payouts', requireApprovedSeller, requestSellerPayout);
router.patch('/channels', requireApprovedSeller, updateSalesChannels);
router.post('/wholesale-request', requireApprovedSeller, requestWholesaleChannel);
router.get('/faqs', requireApprovedSeller, getSellerFaqs);
router.patch('/faqs/:faqId/answer', requireApprovedSeller, answerSellerFaq);

// ---- Packaging Material -------------------------------------------------
// Registered before /packaging/packages/:id so "orders" is never parsed as an id.

// ---- Return & Refund — read-only visibility (Phase 4) -------------------
router.get('/returns', requireApprovedSeller, listSellerReturns);
router.get('/returns/:returnId/pickup-options', requireApprovedSeller, getReturnPickupOptions);
router.get('/returns/:returnId', requireApprovedSeller, getSellerReturn);
router.post('/returns/:returnId/decision', requireApprovedSeller, sellerDecideReturnCtrl);
// Quick Commerce reverse pickup — Seller triggers/confirms these two steps;
// every other transition stays Admin-only (services/return.service.js).
router.post('/returns/:returnId/assign-rider', requireApprovedSeller, assignRiderForReturn);
router.post('/returns/:returnId/pickup', requireApprovedSeller, selectReturnPickup);
router.post('/returns/:returnId/pickup/refresh', requireApprovedSeller, refreshReturnCourier);
router.post('/returns/:returnId/pickup/cancel', requireApprovedSeller, cancelReturnPickup);
router.post('/returns/:returnId/mark-received', requireApprovedSeller, sellerConfirmReturnReceived);

export default router;
