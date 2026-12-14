import express from "express";
import { renderInvoicePrintPage } from '../controllers/taxInvoice.controller.js';
import { downloadSellerReport } from '../controllers/sellerFinance.controller.js';
import { renderPicklistPrintPage } from '../controllers/sellerBulkOrders.controller.js';
import { storefrontRouter, storefrontAdminRouter } from './storefront.routes.js';
import { mediaApiRouter, mediaAdminRouter } from './media.routes.js';
import { advertisingRouter } from './advertising.routes.js';
import { advertisingPublicRouter } from './advertisingPublic.routes.js';
import { gstAssistanceRouter } from './gstAssistance.routes.js';
import { customerParcelRouter, driverParcelRouter, adminParcelRouter } from './parcelDelivery.routes.js';
import { customerLegalRouter, adminLegalRouter, providerLegalRouter } from './legalServices.routes.js';
import serviceRoutes, { serviceRouter } from './serviceManagement.routes.js';
import authRoutes from "./auth.routes.js";
import userRoutes from "./user.routes.js";
import sellerRoutes from "./seller.routes.js";
import categoryRoutes from "./category.routes.js";
import productRoutes from "./product.routes.js";
import adminRoutes from "./admin.routes.js";
import cartRoutes from "./cart.routes.js";
import wishlistRoutes from "./wishlist.routes.js";
import tipRoutes from "./tip.routes.js";
import codChargeRoutes from "./codCharge.routes.js";
import campaignRoutes from "./campaign.routes.js";
import orderRoutes from "./order.routes.js";
import couponRoutes from "./coupon.routes.js";
import deliveryRoutes from "./delivery.routes.js";
import paymentRoutes from "./payment.routes.js";
import geoRoutes from "./geo.routes.js";
import bannerRoutes from "./banner.routes.js";
import promotionRoutes from "./promotion.routes.js";
import notificationRoutes from "./notification.routes.js";
import ticketRoutes from "./ticket.routes.js";
import supportChatRoutes from "./supportChat.routes.js";
import packagingRoutes from "./packaging.routes.js";
import returnRoutes from "./return.routes.js";
import privacyPolicyRoutes from "./privacyPolicy.routes.js";
import walletRoutes from "./wallet.routes.js";
import referralRoutes from "./referral.routes.js";
import shiprocketRoutes from "./shiprocket.routes.js";
import digitalCommerceRoutes from './digitalCommerce.routes.js';
import helplineRoutes from './helpline.routes.js';
import { catalogPublicRouter, catalogAdminRouter } from './catalog.routes.js';
import { trainingRouter, adminTrainingRouter } from './training.routes.js';

const router = express.Router();
// Printable seller invoice for the seller app; reachable only through a signed, 10-minute link.
router.get('/invoice-print/:token', renderInvoicePrintPage);
// Seller report downloads (CSV), through a signed 10-minute link (POST /api/sellers/reports/:kind/link).
router.get('/seller-report/:token', downloadSellerReport);
// Seller pick list + packing slips, through a signed 10-minute link (POST /api/sellers/orders/picklist/print-link).
router.get('/picklist-print/:token', renderPicklistPrintPage);
router.use('/catalog', catalogPublicRouter);
router.use('/admin/catalog', catalogAdminRouter);
router.use('/training', trainingRouter);
router.use('/admin/training-videos', adminTrainingRouter);
router.use('/media', mediaApiRouter);
router.use('/admin/media', mediaAdminRouter);
router.use('/storefront', storefrontRouter);
router.use('/admin/storefront', storefrontAdminRouter);
router.use('/advertising', advertisingPublicRouter);
router.use('/sellers/advertising', advertisingRouter());
router.use('/admin/advertising', advertisingRouter(true));
router.use('/sellers/gst-assistance', gstAssistanceRouter());
router.use('/admin/gst-assistance', gstAssistanceRouter(true));
router.use('/parcel-delivery', customerParcelRouter);
router.use('/delivery/parcels', driverParcelRouter);
router.use('/admin/parcel-delivery', adminParcelRouter);
router.use('/customer-services', customerLegalRouter);
router.use('/admin/services/legal', adminLegalRouter);
router.use('/legal-provider', providerLegalRouter);
router.use('/admin/services', serviceRouter(true));
router.use('/services', serviceRoutes);

// Register active Day 1 routers
router.use("/auth", authRoutes);
router.use("/users", userRoutes);
router.use("/sellers", sellerRoutes);
router.use("/categories", categoryRoutes);
router.use("/products", productRoutes);
router.use("/admin", adminRoutes);
router.use("/cart", cartRoutes);
router.use("/wishlist", wishlistRoutes);
router.use("/tip-setting", tipRoutes);
router.use("/cod-charge", codChargeRoutes);
router.use("/campaigns", campaignRoutes);
router.use("/orders", orderRoutes);
router.use("/coupons", couponRoutes);
router.use("/delivery", deliveryRoutes);
router.use("/payments", paymentRoutes);
router.use("/geo", geoRoutes);
router.use("/banners", bannerRoutes);
router.use("/promotions", promotionRoutes);
router.use("/packaging", packagingRoutes);
router.use("/returns", returnRoutes);
router.use("/privacy-policy", privacyPolicyRoutes);
router.use("/wallet", walletRoutes);
router.use("/referrals", referralRoutes);
// Shiprocket explicitly disallows its brand keywords in callback URLs.
router.use("/courier-events", shiprocketRoutes);
router.use('/digital', digitalCommerceRoutes);
router.use('/helpline', helplineRoutes);

// Placeholder stub lists for Day 2 modules
router.use("/notifications", notificationRoutes);
router.use("/tickets", ticketRoutes);
router.use("/support-chat", supportChatRoutes);
router.use("/analytics", (req, res) => res.json({ message: "Analytics API placeholder (Day 2)" }));

export default router;
