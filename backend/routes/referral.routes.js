import express from 'express';
import rateLimit from 'express-rate-limit';
import { protect } from '../middlewares/auth.middleware.js';
import { getMyReferrals, getMyReferral, getJoinedReferral, checkCode, applyCode } from '../controllers/referral.controller.js';

/** Referral & Earn for customers, sellers and riders (services/referral.service.js). Admin routes: admin.routes.js. */
const router = express.Router();

// Code check from the signup screens (before sign-in): limited so codes cannot be guessed in bulk.
const checkLimiter = rateLimit({
  windowMs: 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Too many code checks. Please wait a minute.' },
});

router.get('/check', checkLimiter, checkCode);
router.get('/me', protect, getMyReferrals);
router.get('/me/:id', protect, getMyReferral);
router.get('/joined', protect, getJoinedReferral);
router.post('/apply', protect, checkLimiter, applyCode);

export default router;
