import { adminCustomerRiderRatings } from '../controllers/customerRating.controller.js';
import { getCodChargeForAdmin, setCodChargeForAdmin } from '../controllers/codCharge.controller.js';
import { previewRefundCompensation } from '../controllers/financeWorkflow.controller.js';
import { getHistoricalExceptions } from '../controllers/financeWorkflow.controller.js';
import { requireFinancePermission } from '../middlewares/financePermission.middleware.js';
import { getReport, getReportOrder, exportAdminReport } from '../controllers/adminReports.controller.js';
import * as sellerBrands from '../controllers/sellerBrand.controller.js';
import { getDashboardFinancialMetrics, getDashboardOrderAnalytics } from '../controllers/adminDashboardMetrics.controller.js';
import { getFunnelSummary } from '../services/funnelTracking.service.js';
import { verifySellerPayoutBeneficiaryAdmin } from '../controllers/adminSellerFinance.controller.js';
import express from 'express';
import { marketingPermission } from '../services/storefrontPolicy.service.js';
import { getCommissionConfiguration, createCommissionConfiguration, listFinanceOrders, listFinanceLedger,
  verifyCodRemittance, allocateOrder, releaseOrder, releaseRider, repriceRider, reverseReturn, getFinancialExceptions, disputeCod,
  writeOffCodShortage, getFinanceOverview, getFinancePolicySettings, saveFinancePolicySettings,
  getTaxReport, getAccountingJournal, getTrialBalance,
  getHistoricalBatches, postHistoricalBatch, reviewHistoricalBatchRoute, applyHistoricalBatchRoute, releaseHistoricalBatchRoute,
  getCourierCosts, recordCourierCost, disputeCourierCharge, recordCourierCodRemittanceAdmin, listCourierCodRemittances, getCourierCodReport, reapplyCourierCodRemittanceAdmin } from '../controllers/financeWorkflow.controller.js';
import { getShiprocketCapabilities } from '../services/shiprocket.service.js';
import { getPaymentRecovery, processRefundRecovery, reconcilePaymentCreation, listUnresolvedPaymentAttempts } from '../controllers/paymentRecovery.controller.js';
import { paymentRecoveryLimiter } from '../middlewares/rateLimit.middleware.js';
import {
  listSellers, getSellerDetail, approveSeller, rejectSeller, suspendSeller, setSellerRadius, setSellerThirdPartyFulfillment, decideSellerWholesaleChannel, getWholesaleManagementSummary, getCaptureRefundObligations,
  vendorDashboard, getVendorOrdersAdmin, getVendorSalesAdmin, getVendorEarningsAdmin,
  listProducts, getProductDetailAdmin, reviewDigitalProductFile, approveProduct, rejectProduct, featureProduct, deleteProductAdmin,
  listUsers, setUserStatus, getConsumerLocations,
  getPendingCounts,
  listDeliveryPartners,
  deliveryFleetStats, getDeliveryPartnerDetail, deliveryPerformanceStats, listDeliveryZones,
  approveDeliveryPartner, rejectDeliveryPartner, suspendDeliveryPartner, setDeliveryPartnerRadius, reviewRiderBankChange, updateRiderLicenceExpiry,
  getDeliveryRates, setDeliveryRate, previewDeliveryRate, deliveryRateImpact,
  getDeliveryChargeSettingForAdmin, setDeliveryChargeSettingForAdmin,
  getRadiusSettingForAdmin, setRadiusSettingForAdmin,
  getDashboardOverview,
  getConsumerStats, getCustomerActivityLog, getCustomerOrders, getConsumerOrdersSummary,
  getCustomerReviews, deleteCustomerReview, updateReviewStatus,
  getTickets, resolveTicket, getTicketDetailAdmin, replyToTicket, addInternalNote,
  assignTicket, changeTicketStatus,
  getAdminNotifications, getAdminUnreadCount, markAdminNotificationRead, markAllAdminNotificationsRead,
  listRiderPayouts, settleRiderPayout,
  listDeliveryPayoutRequests, completeDeliveryPayoutRequest, rejectDeliveryPayoutRequest,
} from '../controllers/admin.controller.js';
import { getGoToSettingForAdmin, setGoToSettingForAdmin } from '../controllers/goTo.controller.js';
import { getDispatchPolicyForAdmin, setDispatchPolicyForAdmin, listCancellationsForAdmin, decideCancellationForAdmin, listSellerCodForAdmin, recordSellerCodForAdminCtrl } from '../controllers/dispatchAdmin.controller.js';
import { getWholesaleSettingForAdmin, setWholesaleSettingForAdmin } from '../controllers/wholesaleSetting.controller.js';
import { listRidersOwingAdmin, listRiderCashPaymentsAdmin, riderWalletDetailAdmin, approveRiderCashPaymentAdmin, rejectRiderCashPaymentAdmin } from '../controllers/riderWallet.controller.js';
import { listRiderDepositsAdminCtrl, confirmRiderDepositAdmin, rejectRiderDepositAdmin, applyRiderDepositCreditAdmin } from '../controllers/riderDeposit.controller.js';
import { listSellerJoiningFeesAdminCtrl, getSellerJoiningFeeSettingsAdmin, saveSellerJoiningFeeSettingsAdmin, getSellerJoiningFeeAdmin, waiveSellerJoiningFeeAdmin } from '../controllers/sellerJoiningFee.controller.js';
import { listJoiningFeesAdminCtrl, getJoiningFeeSettingsAdmin, saveJoiningFeeSettingsAdmin, waiveJoiningFeeAdmin } from '../controllers/riderJoiningFee.controller.js';
import { getProgrammeAdmin, saveProgrammeAdmin, listReferralsAdminCtrl, getReferralAdmin, listRewardsAdminCtrl, overrideBlockAdmin, cancelReferralAdmin, approveRewardAdmin, rejectRewardAdmin, reverseRewardAdmin, refreshReferralsAdmin } from '../controllers/referral.controller.js';
import { listAbandonedCartsAdmin, abandonedCartStatsAdmin, abandonedCartDetailAdmin, remindAbandonedCartsAdmin, getCartReminderSettingAdmin, setCartReminderSettingAdmin } from '../controllers/cartRecovery.controller.js';
import { listReturnPolicies, upsertReturnPolicy, updateGlobalReturnPolicy } from '../controllers/returnPolicy.controller.js';
import {
  adminGetAgents, adminSetMyStatus, adminListChats, adminGetChat, adminGetMessages, adminGetMessage, adminPostMessage,
  adminReadChat, adminAcceptChat, adminAssignChat, adminResolveChat, adminCloseChat, adminReopenChat, adminCreateTicket, adminLinkTicket,
} from '../controllers/supportChat.controller.js';
import { supportChatMessageLimiter } from '../middlewares/rateLimit.middleware.js';
import { CHAT_MAX_ATTACHMENTS } from '../constants/enums.js';
import {
  listReturnsAdmin, getReturnAdmin, updateReturnStatusAdmin,
  processReturnRefundAdmin, codSettleReturnAdmin, sendExchangeReplacementAdmin,
} from '../controllers/return.controller.js';
import {
  createBroadcastAdmin, listBroadcastsAdmin, getBroadcastAdmin, sendBroadcastAdmin,
  cancelBroadcastAdmin, deleteBroadcastAdmin, exportBroadcastsCsvAdmin,
} from '../controllers/broadcast.controller.js';
import {
  listCoupons, createCoupon, updateCoupon, toggleCoupon, deleteCoupon, getCouponRedemptions,
} from '../controllers/coupon.controller.js';
import {
  getTipSettingForAdmin, setTipSettingForAdmin,
} from '../controllers/tip.controller.js';
import {
  listCampaignsForAdmin, getCampaignForAdmin, createCampaign, updateCampaign, deleteCampaign, auditAutoAcceptedParticipation,
} from '../controllers/campaign.controller.js';
import {
  getAllPolicies, getPolicyByRole, getPolicyBySlug, updatePolicy,
} from '../controllers/privacyPolicyController.js';
import {
  getAdminHelpline, updateAdminHelpline,
} from '../controllers/helpline.controller.js';
import { adminSiteInfo, updateSiteInfo } from '../controllers/siteInfo.controller.js';
import { protect, requireAdmin } from '../middlewares/auth.middleware.js';
import adminAccessRoutes from './adminAccess.routes.js';
import adminAssignmentRoutes from './adminAssignment.routes.js';
import adminApprovalRoutes from './adminApproval.routes.js';
import recycleBinRoutes from './recycleBin.routes.js';
import adminAuditRoutes from './adminAudit.routes.js';
import moduleReportsRoutes from './moduleReports.routes.js';
import taxReportsRoutes from './taxReports.routes.js';
import adminSelfSecurityRoutes from './adminSelfSecurity.routes.js';
import { uploadSingle, uploadMultiple } from '../middlewares/upload.middleware.js';
import {
  deleteCustomerAccount, deleteSellerAccount, deleteDeliveryAccount,
} from '../controllers/accountManagement.controller.js';
import { getManualAssignmentQueue, assignDeliveryPartner, setStorePickupLocation } from '../controllers/deliveryAssignment.controller.js';
import { listRiderDocumentsAdmin, getRiderDocumentsAdmin, reviewRiderDocumentAdmin, uploadParcelVehicleImage } from '../controllers/riderDocument.controller.js';
import { getLiveDispatch, getDeliveryHistory, exportDeliveryHistory } from '../controllers/adminDeliveryOps.controller.js';
import { getShipmentExceptions, getShipmentEvents, resolveShipmentExceptionAdmin, getExternalShipmentIssues, resolveExternalShipmentAdmin } from '../controllers/shipmentException.controller.js';
import { getCourierShipments, getCourierShipmentEvents, refreshCourierShipment, getShipmentCancellation, cancelShipmentAdmin, rejectShipmentCancellationAdmin } from '../controllers/courierShipments.controller.js';
import adminFbbRoutes from './adminFbb.routes.js';
import {
  listSellerLedgerAdmin, getSellerBalancesAdmin, getOrderFinanceAdmin,
  listFinancialReconciliationAdmin, listSellerPayoutsLedgerAdmin, settleSellerPayoutLedgerAdmin,
  rejectSellerPayoutLedgerAdmin,
} from '../controllers/adminSellerFinance.controller.js';

const router = express.Router();

// Every admin route is behind auth + admin check — applied once here.
router.use(protect, requireAdmin);
// Access & Security (RBAC Phase 0): accounts, sessions, login history, activity log. Super Admin only.
router.use('/access', adminAccessRoutes);
router.use('/security', adminSelfSecurityRoutes);
router.use('/assignments', adminAssignmentRoutes);
router.use('/approvals', adminApprovalRoutes);
router.use('/recycle-bin', recycleBinRoutes);
router.use('/audit-logs', adminAuditRoutes);
router.use('/module-reports', moduleReportsRoutes);
router.use('/tax-reports', taxReportsRoutes);
router.use('/campaigns', marketingPermission);
// Fulfilled by Bulkimart: warehouse (manage_warehouse) and FBB charges (manage_finance). See routes/adminFbb.routes.js.
router.use('/fbb', adminFbbRoutes);
// All finance surfaces, including legacy aliases and recovery controls.
router.use((req, res, next) => {
  if (/^\/(finance(?:\/|$)|reports(?:\/|$)|vendor-(?:sales|earnings|payouts)(?:\/|$)|seller-(?:balances|ledger)(?:\/|$)|orders\/[^/]+\/financial-breakdown|financial-reconciliation|payment-(?:refund-obligations|attempt-recovery|recovery)|delivery-payouts|rider-payouts|rider-wallets(?:\/|$)|referrals(?:\/|$)|delivery-rates|delivery-charge|cod-charge|returns\/[^/]+\/(?:refund|cod-settle)|shipment-exceptions(?:\/|$))/.test(req.path)) return requireFinancePermission(req, res, next);
  next();
});
router.patch('/vendor-payouts/:id/beneficiary-review', verifySellerPayoutBeneficiaryAdmin);
router.get('/finance/commissions', getCommissionConfiguration);
router.post('/finance/commissions', createCommissionConfiguration);
router.get('/finance/orders', listFinanceOrders);
router.get('/finance/ledger', listFinanceLedger);
router.get('/finance/historical-exceptions', getHistoricalExceptions);
router.get('/finance/reconciliation', getFinancialExceptions);
router.post('/finance/orders/:id/cod/verify', verifyCodRemittance);
// Courier COD remittance (finance permission via the /finance prefix): record from the provider report, list, and a
// read-only reconciliation report of every courier COD order.
router.post('/finance/courier-cod/remittances', recordCourierCodRemittanceAdmin);
router.post('/finance/courier-cod/remittances/:id/reapply', reapplyCourierCodRemittanceAdmin);
router.get('/finance/courier-cod/remittances', listCourierCodRemittances);
router.get('/finance/courier-cod/report', getCourierCodReport);
router.post('/finance/orders/:id/cod/dispute', disputeCod);
router.post('/finance/orders/:id/cod/writeoff', writeOffCodShortage);
// Reports: read-only, period-scoped; financial and personal data, so manage_finance (gate above).
router.get('/reports/overview', getReport('overview'));
router.get('/reports/customers', getReport('customers'));
router.get('/reports/vendors', getReport('vendors'));
router.get('/reports/delivery', getReport('delivery'));
router.get('/reports/orders', getReport('orders'));
router.get('/reports/orders/:orderId', getReportOrder);
router.get('/reports/export', exportAdminReport);
router.get('/finance/overview', getFinanceOverview);
router.get('/finance/policy', getFinancePolicySettings);
router.put('/finance/policy', saveFinancePolicySettings);
router.get('/finance/tax-report', getTaxReport);
router.get('/finance/journal', getAccountingJournal);
router.get('/finance/trial-balance', getTrialBalance);
router.get('/finance/historical-batches', getHistoricalBatches);
router.post('/finance/historical-batches', postHistoricalBatch);
router.post('/finance/historical-batches/:id/review', reviewHistoricalBatchRoute);
router.post('/finance/historical-batches/:id/apply', applyHistoricalBatchRoute);
router.post('/finance/historical-batches/:id/release', releaseHistoricalBatchRoute);
router.post('/finance/orders/:id/allocate', allocateOrder);
router.post('/finance/orders/:id/release', releaseOrder);
router.post('/finance/orders/:id/release-rider', releaseRider);
router.post('/finance/orders/:id/rider-earning', repriceRider);
router.get('/finance/returns/:id/preview', previewRefundCompensation);
router.post('/finance/returns/:id/reverse', reverseReturn);
router.get('/finance/courier-costs', getCourierCosts);
router.post('/finance/courier-costs/actual', recordCourierCost);
router.post('/finance/courier-costs/dispute', disputeCourierCharge);

// ---- dashboard -------------------------------------------------------------
router.get('/dashboard/pending-counts', getPendingCounts);
router.get('/dashboard/overview', getDashboardOverview);
router.get('/dashboard/financial-metrics', requireFinancePermission, getDashboardFinancialMetrics);
router.get('/dashboard/order-analytics', getDashboardOrderAnalytics);
router.get('/funnel-tracking', async (req, res, next) => {
  try {
    const data = await getFunnelSummary({ days: req.query.days });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
});

// ---- general vendors (sellers) ---------------------------------------------
// Static segment before /sellers/:id, same ordering rule as the fleet stats.
router.get('/vendor-dashboard', vendorDashboard);
router.get('/vendor-orders', getVendorOrdersAdmin);
router.get('/vendor-sales', getVendorSalesAdmin);
router.get('/vendor-earnings', getVendorEarningsAdmin);
router.get('/seller-balances', getSellerBalancesAdmin);
router.get('/vendor-payouts', listSellerPayoutsLedgerAdmin);
router.patch('/vendor-payouts/:id/settle', settleSellerPayoutLedgerAdmin);
router.patch('/vendor-payouts/:id/reject', rejectSellerPayoutLedgerAdmin);
router.get('/seller-ledger', listSellerLedgerAdmin);
router.get('/orders/:id/financial-breakdown', getOrderFinanceAdmin);
router.get('/financial-reconciliation', listFinancialReconciliationAdmin);
router.get('/sellers', listSellers);
// Seller brand registrations (before /sellers/:id). 'decision' makes approve/reject/revoke a Sellers approve action.
router.get('/sellers/brands', sellerBrands.adminListBrands);
router.post('/sellers/brands/:id/decision', sellerBrands.adminDecideBrand);
router.get('/sellers/brands/:id/documents/:kind', sellerBrands.adminBrandDocument);              // ?status=pending | approved | rejected | suspended
router.get('/wholesale/summary', getWholesaleManagementSummary);
router.get('/wholesale/settings', getWholesaleSettingForAdmin);
router.post('/wholesale/settings', setWholesaleSettingForAdmin);
router.get('/payment-refund-obligations', getCaptureRefundObligations);
router.get('/payment-attempt-recovery', listUnresolvedPaymentAttempts);
router.use('/payment-recovery', paymentRecoveryLimiter);
router.get('/payment-recovery/:paymentId', getPaymentRecovery);
router.post('/payment-recovery/:paymentId/refund/process', processRefundRecovery);
router.post('/payment-recovery/:paymentId/refund/reconcile', processRefundRecovery);
router.post('/payment-recovery/:paymentId/attempt/reconcile', reconcilePaymentCreation);
router.get('/sellers/:id', getSellerDetail);      // full registration data + documents
router.patch('/sellers/:id/radius', setSellerRadius);
router.patch('/sellers/:id/third-party-fulfillment', setSellerThirdPartyFulfillment);
// Shiprocket shipment exceptions (RTO / lost / damaged / destroyed / cancelled / undelivered). Finance permission:
// resolving one can cancel and refund the order.
router.get('/shipment-exceptions', getShipmentExceptions);
// Self Delivery (seller's own courier): same finance permission as Shiprocket exceptions.
router.get('/shipment-exceptions/external', getExternalShipmentIssues);
router.post('/shipment-exceptions/:orderId/external', resolveExternalShipmentAdmin);
router.get('/shipment-exceptions/:orderId/events', getShipmentEvents);
router.post('/shipment-exceptions/:orderId/resolve', resolveShipmentExceptionAdmin);
router.patch('/sellers/:id/wholesale', decideSellerWholesaleChannel);
router.patch('/sellers/:id/approve', approveSeller);
router.patch('/sellers/:id/reject', rejectSeller);
router.patch('/sellers/:id/suspend', suspendSeller);
router.delete('/sellers/:id', deleteSellerAccount);

// ---- product moderation ----------------------------------------------------
router.get('/products', listProducts);
router.get('/products/:id', getProductDetailAdmin);
router.get('/products/:id/digital-file', reviewDigitalProductFile);
router.patch('/products/:id/approve', approveProduct);
router.patch('/products/:id/reject', rejectProduct);
router.patch('/products/:id/feature', featureProduct);
router.all('/products/:id/sponsor', (_req, res) => res.status(410).json({ success: false, message: 'Seller sponsorship has been removed.' }));
router.delete('/products/:id', deleteProductAdmin);

// ---- delivery partners -----------------------------------------------------
router.get('/delivery-partners', listDeliveryPartners);
// Riders' vehicle documents: review queue, one rider's documents, approve / reject / revoke / RC status.
router.get('/delivery-partners/vehicle-documents', listRiderDocumentsAdmin);
router.post('/delivery-partners/vehicle-documents/:docId/review', reviewRiderDocumentAdmin);
router.get('/delivery-partners/:id/vehicle-documents', getRiderDocumentsAdmin);
// Picture for a parcel vehicle category (the parcel router accepts JSON bodies only).
router.post('/parcel-vehicle-image', uploadSingle('image'), uploadParcelVehicleImage);
// Registered before /:id — Express matches in order, so ":id" would otherwise
// swallow "stats" and try to look it up as an ObjectId.
router.get('/delivery-partners/stats', deliveryFleetStats);
router.get('/delivery-assignments', getManualAssignmentQueue);
// Live trips, riders on shift and today's outcomes (Live Dispatch, Active Deliveries, Tracking).
router.get('/delivery-live', getLiveDispatch);
router.get('/shiprocket/environment', (_req, res) => res.json({ success: true, data: getShiprocketCapabilities() }));
// Shiprocket tracking screen: every courier delivery and return pickup (orders permission, record scope applied).
router.get('/shiprocket/shipments', getCourierShipments);
router.get('/shiprocket/shipments/:orderId/events', getCourierShipmentEvents);
router.post('/shiprocket/shipments/:orderId/refresh', refreshCourierShipment);
// Cancelling a booked forward shipment (Shiprocket first, then the order): approval-level orders permission.
router.get('/shiprocket/shipments/:orderId/cancellation', getShipmentCancellation);
router.post('/shiprocket/shipments/:orderId/cancel', cancelShipmentAdmin);
router.post('/shiprocket/shipments/:orderId/cancel-request/reject', rejectShipmentCancellationAdmin);
router.post('/delivery-assignments/:id', assignDeliveryPartner);
router.patch('/sellers/:id/pickup-location', setStorePickupLocation);

// ---- rider pay rates (Delivery Fleet) ----------------------------------
// Above /delivery-partners/:id would not clash, but these are their own thing.
router.get('/delivery-rates', getDeliveryRates);
router.post('/delivery-rates', setDeliveryRate);
router.get('/delivery-rates/preview', previewDeliveryRate);
router.get('/delivery-rates/impact', deliveryRateImpact);

// ---- customer delivery charge — distinct from rider pay above -------------
router.get('/delivery-charge', getDeliveryChargeSettingForAdmin);
router.post('/delivery-charge', setDeliveryChargeSettingForAdmin);

router.get('/radius-settings', getRadiusSettingForAdmin);
router.post('/radius-settings', setRadiusSettingForAdmin);

// ---- Dynamic Tip Setting ----------------------------------------------------
router.get('/tip-setting', getTipSettingForAdmin);
router.get('/cod-charge', getCodChargeForAdmin);
router.post('/cod-charge', setCodChargeForAdmin);
router.post('/tip-setting', setTipSettingForAdmin);
// ---- Rider Go To (destination) mode ----------------------------------------
router.get('/go-to-setting', getGoToSettingForAdmin);
router.post('/go-to-setting', setGoToSettingForAdmin);
// ---- Rider assignment & cancellation rules, and the rider / seller cancellations list (2026-12-15) ----
router.get('/dispatch-policy', getDispatchPolicyForAdmin);
router.post('/dispatch-policy', setDispatchPolicyForAdmin);
router.get('/cancellations', listCancellationsForAdmin);
router.post('/cancellations/:id/decision', decideCancellationForAdmin);
// Cash the store collected on a COD order it delivered itself: list, and confirm Bulkimart received it.
router.get('/seller-cod', listSellerCodForAdmin);
router.post('/seller-cod/:id/record', recordSellerCodForAdminCtrl);
// ---- Abandoned carts: add-to-cart history and "your cart is waiting" reminders ----
router.get('/abandoned-carts', listAbandonedCartsAdmin);
router.get('/abandoned-carts/stats', abandonedCartStatsAdmin);
router.get('/abandoned-carts/settings', getCartReminderSettingAdmin);
router.post('/abandoned-carts/settings', setCartReminderSettingAdmin);
router.post('/abandoned-carts/remind', remindAbandonedCartsAdmin);
router.get('/abandoned-carts/:userId', abandonedCartDetailAdmin);
// ---- Rider wallets: COD parcel debts and riders' UPI / cash payments (finance permission) ----
router.get('/rider-wallets/joining-fees', listJoiningFeesAdminCtrl);
router.get('/rider-wallets/joining-fees/settings', getJoiningFeeSettingsAdmin);
router.put('/rider-wallets/joining-fees/settings', saveJoiningFeeSettingsAdmin);
router.post('/rider-wallets/joining-fees/:partnerId/waive', waiveJoiningFeeAdmin);
// Seller joining fee (finance permission: /finance/...)
router.get('/finance/seller-joining-fees', listSellerJoiningFeesAdminCtrl);
router.get('/finance/seller-joining-fees/settings', getSellerJoiningFeeSettingsAdmin);
router.put('/finance/seller-joining-fees/settings', saveSellerJoiningFeeSettingsAdmin);
router.get('/finance/seller-joining-fees/:sellerId', getSellerJoiningFeeAdmin);
router.post('/finance/seller-joining-fees/:sellerId/waive', waiveSellerJoiningFeeAdmin);
// Referral & Earn (finance permission; services/referral.service.js)
router.get('/referrals', listReferralsAdminCtrl);
router.get('/referrals/rewards', listRewardsAdminCtrl);
router.post('/referrals/refresh', refreshReferralsAdmin);
router.get('/referrals/programmes/:programme', getProgrammeAdmin);
router.put('/referrals/programmes/:programme', saveProgrammeAdmin);
router.post('/referrals/rewards/:id/approve', approveRewardAdmin);
router.post('/referrals/rewards/:id/reject', rejectRewardAdmin);
router.post('/referrals/rewards/:id/reverse', reverseRewardAdmin);
router.get('/referrals/:id', getReferralAdmin);
router.post('/referrals/:id/release', overrideBlockAdmin);
router.post('/referrals/:id/cancel', cancelReferralAdmin);
router.get('/rider-wallets', listRidersOwingAdmin);
router.get('/rider-wallets/payments', listRiderCashPaymentsAdmin);
router.post('/rider-wallets/payments/:id/approve', approveRiderCashPaymentAdmin);
router.post('/rider-wallets/payments/:id/reject', rejectRiderCashPaymentAdmin);
router.get('/rider-wallets/deposits', listRiderDepositsAdminCtrl);
router.post('/rider-wallets/deposits/:id/confirm', confirmRiderDepositAdmin);
router.post('/rider-wallets/deposits/:id/reject', rejectRiderDepositAdmin);
router.post('/rider-wallets/:partnerId/apply-deposit-credit', applyRiderDepositCreditAdmin);
router.get('/rider-wallets/:partnerId', riderWalletDetailAdmin);

// ---- Dynamic Helpline & SOS Emergency Setting ------------------------------
router.get('/helpline-setting', getAdminHelpline);
router.post('/helpline-setting', updateAdminHelpline);
router.put('/helpline-setting', updateAdminHelpline);

// ---- Campaigns / Deals -----------------------------------------------------
router.get('/campaigns', listCampaignsForAdmin);
// Read-only: rows accepted at publication without a seller decision (before the PENDING rule).
router.get('/campaigns/participation-audit', auditAutoAcceptedParticipation);
router.post('/campaigns', uploadSingle('image'), createCampaign);
router.get('/campaigns/:id', getCampaignForAdmin);
router.patch('/campaigns/:id', uploadSingle('image'), updateCampaign);
router.delete('/campaigns/:id', deleteCampaign);
// Seller-paid advertising and package management have been retired.
// Keep historical records, but reject old clients and bookmarked API actions.
router.use(['/promotions', '/promotion-packages'], (_req, res) => {
  res.status(410).json({ success: false, message: 'Seller promotions have been removed.' });
});

router.get('/delivery-partners/:id', getDeliveryPartnerDetail);
router.patch('/delivery-partners/:id/radius', setDeliveryPartnerRadius);
router.patch('/delivery-partners/:id/bank-change', reviewRiderBankChange); // QA #45
router.patch('/delivery-partners/:id/licence-expiry', updateRiderLicenceExpiry); // QA #43
router.patch('/delivery-partners/:id/approve', approveDeliveryPartner);
router.patch('/delivery-partners/:id/reject', rejectDeliveryPartner);
router.patch('/delivery-partners/:id/suspend', suspendDeliveryPartner);
router.delete('/delivery-partners/:id', deleteDeliveryAccount);

// ---- delivery performance (Fleet SLA scorecard) -----------------------------
router.get('/delivery-performance', deliveryPerformanceStats);

// ---- delivery hub zones (serviceable pincode coverage) ----------------------
router.get('/delivery-zones', listDeliveryZones);

// ---- delivery history (Completed Deliveries) --------------------------------
router.get('/delivery-history', getDeliveryHistory);
router.get('/delivery-history/export', exportDeliveryHistory);

// ---- rider payouts (Earnings & Payouts) --------------------------------------
router.get('/rider-payouts', listRiderPayouts);
router.patch('/rider-payouts/:id/settle', settleRiderPayout);
router.get('/delivery-payouts', listDeliveryPayoutRequests);
router.patch('/delivery-payouts/:id/complete', completeDeliveryPayoutRequest);
router.patch('/delivery-payouts/:id/reject', rejectDeliveryPayoutRequest);

// ---- Return & Refund — Category Return Policy (Phase 2 foundation) -----
router.get('/return-policies', listReturnPolicies);
router.patch('/return-policies/global', updateGlobalReturnPolicy);
router.patch('/return-policies/:categoryId', upsertReturnPolicy);

// ---- Return & Refund — item-level Return requests (Phase 4) ------------
router.get('/returns', listReturnsAdmin);
router.get('/returns/:id', getReturnAdmin);
router.patch('/returns/:id/status', updateReturnStatusAdmin);
router.post('/returns/:id/refund', processReturnRefundAdmin);
// Exchange: place (or retry) the free replacement order after inspection; falls back to a refund.
router.post('/returns/:id/exchange/replacement', sendExchangeReplacementAdmin);
router.post('/returns/:id/cod-settle', codSettleReturnAdmin);

// ---- Push Notifications Broadcaster --------------------------------------
// `/export` is registered before `/:id` for the same reason
// `deliveryFleetStats` is registered before `/delivery-partners/:id` above —
// otherwise Express would treat "export" as an `:id`.
router.get('/broadcasts/export', exportBroadcastsCsvAdmin);
router.get('/broadcasts', listBroadcastsAdmin);
router.post('/broadcasts', uploadSingle('media'), createBroadcastAdmin);
router.get('/broadcasts/:id', getBroadcastAdmin);
router.post('/broadcasts/:id/send', sendBroadcastAdmin);
router.patch('/broadcasts/:id/cancel', cancelBroadcastAdmin);
router.delete('/broadcasts/:id', deleteBroadcastAdmin);

// ---- coupons ---------------------------------------------------------------
router.get('/coupons', listCoupons);
router.post('/coupons', createCoupon);
router.get('/coupons/:id/redemptions', getCouponRedemptions);
router.put('/coupons/:id', updateCoupon);
router.patch('/coupons/:id/toggle', toggleCoupon);
router.delete('/coupons/:id', deleteCoupon);

// ---- customers -------------------------------------------------------------
router.get('/users', listUsers);
router.get('/users/:id/rider-ratings', adminCustomerRiderRatings);
router.patch('/users/:id/status', setUserStatus);
router.delete('/users/:id', deleteCustomerAccount);

// ---- consumer management (Consumer Users tab) ------------------------------
router.get('/consumers/stats', getConsumerStats);
router.get('/consumers/locations', getConsumerLocations);
router.get('/consumers/activity-log', getCustomerActivityLog);
router.get('/consumers/orders', getCustomerOrders);
router.get('/consumers/orders-summary', getConsumerOrdersSummary);
router.get('/consumers/reviews', getCustomerReviews);
router.patch('/consumers/reviews/:id/status', updateReviewStatus);
router.delete('/consumers/reviews/:id', deleteCustomerReview);

// ---- admin's own notification inbox -----------------------------------------
router.get('/notifications', getAdminNotifications);
router.get('/notifications/unread-count', getAdminUnreadCount);
router.patch('/notifications/read-all', markAllAdminNotificationsRead);
router.patch('/notifications/:id/read', markAdminNotificationRead);

// ---- support tickets --------------------------------------------------------
router.get('/tickets', getTickets);
router.get('/tickets/:id', getTicketDetailAdmin);
router.post('/tickets/:id/messages', uploadMultiple('attachments', 5), replyToTicket);
router.post('/tickets/:id/notes', uploadMultiple('attachments', 5), addInternalNote);
router.patch('/tickets/:id/assign', assignTicket);
router.patch('/tickets/:id/status', changeTicketStatus);
router.patch('/tickets/:id/resolve', resolveTicket);

// ---- live chat support (agent dashboard) ------------------------------------
router.get('/support-chat/agents', adminGetAgents);
router.patch('/support-chat/agents/me', adminSetMyStatus);
router.get('/support-chat/conversations', adminListChats);
router.get('/support-chat/conversations/:id', adminGetChat);
router.get('/support-chat/conversations/:id/messages', adminGetMessages);
router.get('/support-chat/conversations/:id/messages/:messageId', adminGetMessage);
router.post('/support-chat/conversations/:id/messages', supportChatMessageLimiter, uploadMultiple('attachments', CHAT_MAX_ATTACHMENTS), adminPostMessage);
router.post('/support-chat/conversations/:id/read', adminReadChat);
router.post('/support-chat/conversations/:id/accept', adminAcceptChat);
router.post('/support-chat/conversations/:id/assign', adminAssignChat);
router.post('/support-chat/conversations/:id/resolve', adminResolveChat);
router.post('/support-chat/conversations/:id/close', adminCloseChat);
router.post('/support-chat/conversations/:id/reopen', adminReopenChat);
router.post('/support-chat/conversations/:id/ticket', adminCreateTicket);
router.post('/support-chat/conversations/:id/link-ticket', adminLinkTicket);

// ---- privacy policy management (3 roles: user, seller, delivery) -------
router.get('/privacy-policy', getAllPolicies);
router.get('/privacy-policy/:identifier', getPolicyBySlug);
router.put('/privacy-policy/:identifier', updatePolicy);
router.get('/site-info', adminSiteInfo);
router.put('/site-info', updateSiteInfo);

export default router;
