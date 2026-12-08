import express from 'express';
import { requestOTP, verifyAndLogin, adminLogin, getMe, requestSellerOTP, verifySellerOTP, requestDeliveryOTP, verifyDeliveryOTP, customerSession, logout, checkAdminPasswordLink, completeAdminPasswordLink } from '../controllers/auth.controller.js';
import { protect } from '../middlewares/auth.middleware.js';
import { otpLimiter, authLimiter, adminLoginLimiter, adminPasswordLinkLimiter } from '../middlewares/rateLimit.middleware.js';

const router = express.Router();

  router.post('/send-otp', otpLimiter, requestOTP);
router.post('/verify-otp', authLimiter, verifyAndLogin);
router.post('/logout', logout);
router.post('/delivery/send-otp', otpLimiter, requestDeliveryOTP);
router.post('/delivery/verify-otp', authLimiter, verifyDeliveryOTP);
router.post('/seller/send-otp', otpLimiter, requestSellerOTP);
router.post('/seller/verify-otp', authLimiter, verifySellerOTP);
router.post('/admin/login', adminLoginLimiter, adminLogin);
// RBAC Phase 1: set-password link emailed to new staff (or for a reset). Public; the one-time token is the proof.
router.post('/admin/password-link/check', adminPasswordLinkLimiter, checkAdminPasswordLink);
router.post('/admin/password-link', adminPasswordLinkLimiter, completeAdminPasswordLink);
router.get('/me', protect, getMe);
router.post('/customer-session', protect, customerSession);

export default router;
