import express from 'express';
import { listFinanceOrders, listFinanceLedger, getDeliveryFinance, collectCod, reportCodRemittance, createCodQr, getCodQr } from '../controllers/financeWorkflow.controller.js';
import {
  startOnboarding,
  submitStep1,
  changeVehicle,
  getVehicleTypes,
  submitStep2,
  submitStep3,
  updateMyProfileDetails, requestBankChange, withdrawBankChange,
  submitApplication,
  getMyProfile,
  updateLocation,
  updateServiceArea,
  updatePresence,
  acceptOrder,
  declineOrder,
  expireOrder,
  cancelDelivery, getCancelStanding,
  updateDeliveryStatus,
  generateDeliveryOtp,
  verifyDeliveryOtp,
  toggleAvailability,
  getPendingDeliveryOrders,
  updateDeliveryLocation,
  getActiveDelivery,
  getRiderHistory,
  getEarningsSummary,
  requestPayout,
  getMyPayouts
} from '../controllers/deliveryPartner.controller.js';
import {
  listReturnPickups,
  acceptReturnPickupCtrl,
  declineReturnPickupCtrl,
  expireReturnPickupCtrl,
  generateReturnPickupOtpCtrl,
  verifyReturnPickupOtpCtrl,
  updateReturnPickupLocationCtrl,
  updateReturnPickupStageCtrl,
} from '../controllers/returnDelivery.controller.js';
import { protect } from '../middlewares/auth.middleware.js';
import { uploadSingle, uploadFields } from '../middlewares/upload.middleware.js';
import { requireApprovedPartner, requireApprovedPartnerOnParcel } from '../middlewares/vendor.middleware.js';
import { deleteMyDeliveryAccount } from '../controllers/accountManagement.controller.js';
import { getMyGoTo, startMyGoTo, stopMyGoTo } from '../controllers/goTo.controller.js';
import { getMyWallet, payMyWallet } from '../controllers/riderWallet.controller.js';
import { uploadEvidence as uploadParcelEvidence } from '../controllers/parcelDelivery.controller.js';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { getMyVehicleDocuments, submitMyVehicleDocument } from '../controllers/riderDocument.controller.js';
import { rateCustomerByRider, customerRatingTags } from '../controllers/customerRating.controller.js';
import { getMyJoiningFee, chooseMyJoiningFee, startMyJoiningFeeCheckout, verifyMyJoiningFeePayment } from '../controllers/riderJoiningFee.controller.js';
import { getMyDeposits, startMyOnlineDeposit, verifyMyDepositPayment, createMyCashDeposit } from '../controllers/riderDeposit.controller.js';

const router = express.Router();

router.use(protect);
router.delete('/account', deleteMyDeliveryAccount);
router.delete('/profile', deleteMyDeliveryAccount);

// ---------------------------------------------------------------------------
// ONBOARDING — open to any signed-in user, otherwise nobody could ever apply.
// ---------------------------------------------------------------------------
router.post('/start', startOnboarding);
router.get('/me', getMyProfile);

router.get('/vehicle-types', getVehicleTypes);
router.put('/step/1', uploadSingle('license'), submitStep1);
router.put('/step/2', uploadFields([
  { name: 'aadhaarFront', maxCount: 1 },
  { name: 'aadhaarBack', maxCount: 1 },
]), submitStep2);
router.put('/step/3', uploadSingle('passbook'), submitStep3);

router.put('/location', updateLocation);
router.put('/service-area', updateServiceArea);
router.put('/presence', updatePresence);
router.post('/submit', submitApplication);
// Joining fee: chosen and paid during registration; "pay the rest" stays open after approval.
router.get('/joining-fee', getMyJoiningFee);
router.post('/joining-fee/choice', chooseMyJoiningFee);
router.post('/joining-fee/checkout', startMyJoiningFeeCheckout);
router.post('/joining-fee/verify', verifyMyJoiningFeePayment);

// ---------------------------------------------------------------------------
// RIDER APP — approved partners only. Added as those features are built.
// ---------------------------------------------------------------------------
router.put('/availability', requireApprovedPartner, toggleAvailability);
// Go To (destination) mode: only orders along the rider's route.
router.get('/go-to', requireApprovedPartner, getMyGoTo);
router.post('/go-to', requireApprovedPartner, startMyGoTo);
router.delete('/go-to', requireApprovedPartner, stopMyGoTo);
// Wallet: COD parcel cash owed to Bulkimart, earnings that clear it, and UPI / cash payments of it.
router.get('/wallet', requireApprovedPartner, getMyWallet);
router.post('/wallet/payments', requireApprovedPartner, payMyWallet);
// Deposit to Bulkimart: shop-order COD cash first, then parcel debt (UPI online and/or cash with a receipt).
router.get('/deposits', requireApprovedPartner, getMyDeposits);
router.post('/deposits/online/checkout', requireApprovedPartner, startMyOnlineDeposit);
router.post('/deposits/verify', requireApprovedPartner, verifyMyDepositPayment);
router.post('/deposits/cash', requireApprovedPartner, uploadSingle('receipt'), createMyCashDeposit);
router.put('/vehicle', requireApprovedPartner, uploadSingle('license'), changeVehicle);
// Vehicle documents (RC, insurance, permit, fitness, PUC, licence classes). Open to riders still under review too.
router.get('/vehicle-documents', getMyVehicleDocuments);
router.post('/vehicle-documents', uploadSingle('file'), submitMyVehicleDocument);
// QA #45: photo, emergency contact and language change at once; new bank details wait for an admin.
router.put('/profile/details', requireApprovedPartner, uploadSingle('photo'), updateMyProfileDetails);
router.post('/bank-change', requireApprovedPartner, uploadSingle('passbook'), requestBankChange);
router.delete('/bank-change', requireApprovedPartner, withdrawBankChange);
// Parcel photos (parking receipt, proof for a cancellation) for the rider's current parcel; the URL goes with the action.
router.get('/customer-ratings/tags', requireApprovedPartner, customerRatingTags);
router.post('/customer-ratings', requireApprovedPartner, rateCustomerByRider);
router.post('/parcel-evidence/:id', requireApprovedPartnerOnParcel, uploadSingle('photo'), asyncHandler(uploadParcelEvidence));
// Restores a trip already in progress after a refresh.
router.get('/orders/active', requireApprovedPartner, getActiveDelivery);
router.get('/orders/pending', requireApprovedPartner, getPendingDeliveryOrders);
router.get('/orders/history', requireApprovedPartner, getRiderHistory);
router.get('/earnings/summary', requireApprovedPartner, getEarningsSummary);
router.post('/orders/:id/accept', requireApprovedPartner, acceptOrder);
router.post('/orders/:id/decline', requireApprovedPartner, declineOrder);
router.post('/orders/:id/expire', requireApprovedPartner, expireOrder);
router.post('/orders/:id/cancel', requireApprovedPartner, cancelDelivery);
router.get('/cancel-standing', requireApprovedPartner, getCancelStanding);
router.put('/orders/:id/location', requireApprovedPartner, updateDeliveryLocation);
router.patch('/orders/:id/status', requireApprovedPartner, updateDeliveryStatus);
router.post('/orders/:id/generate-otp', requireApprovedPartner, generateDeliveryOtp);
router.post('/orders/:id/verify-otp', requireApprovedPartner, verifyDeliveryOtp);

router.post('/payouts', requireApprovedPartner, requestPayout);
router.get('/payouts', requireApprovedPartner, getMyPayouts);
router.get('/finances/cod', requireApprovedPartner, listFinanceOrders);
router.get('/finances/ledger', requireApprovedPartner, listFinanceLedger);
router.get('/finances/deliveries', requireApprovedPartner, getDeliveryFinance);
router.post('/orders/:id/cod/collect', requireApprovedPartner, collectCod);
router.post('/orders/:id/cod/remit', requireApprovedPartner, reportCodRemittance);
// COD paid by UPI at the door: create/reuse the one-time QR, and poll whether it was paid.
router.post('/orders/:id/cod-qr', requireApprovedPartner, createCodQr);
router.get('/orders/:id/cod-qr', requireApprovedPartner, getCodQr);

// ---------------------------------------------------------------------------
// QUICK COMMERCE REVERSE PICKUP — a Return's customer -> rider -> seller
// leg, same "approved partners only" gate as the forward-order routes above.
// ---------------------------------------------------------------------------
router.get('/return-pickups', requireApprovedPartner, listReturnPickups);
router.post('/return-pickups/:id/accept', requireApprovedPartner, acceptReturnPickupCtrl);
router.post('/return-pickups/:id/decline', requireApprovedPartner, declineReturnPickupCtrl);
router.post('/return-pickups/:id/expire', requireApprovedPartner, expireReturnPickupCtrl);
router.put('/return-pickups/:id/location', requireApprovedPartner, updateReturnPickupLocationCtrl);
router.patch('/return-pickups/:id/status', requireApprovedPartner, updateReturnPickupStageCtrl);
router.post('/return-pickups/:id/generate-otp', requireApprovedPartner, generateReturnPickupOtpCtrl);
router.post('/return-pickups/:id/verify-otp', requireApprovedPartner, verifyReturnPickupOtpCtrl);

export default router;
