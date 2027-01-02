import express from 'express';
import rateLimit from 'express-rate-limit';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { verifySessionToken } from '../config/jwt.js';
import { CLIENT_ALLOWED_EVENTS, recordFunnelEvent } from '../services/funnelTracking.service.js';

const router = express.Router();

const trackingLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many tracking events' },
});

// @desc    Record a client screen/funnel event (signup screen view, register tab, checkout started)
// @route   POST /api/tracking/event
// @access  Public
router.post('/event', trackingLimiter, asyncHandler(async (req, res) => {
  const { app, platform, event, sessionId, meta } = req.body || {};
  const allowed = CLIENT_ALLOWED_EVENTS[app];
  if (!allowed || !allowed.has(event)) {
    return res.status(204).end();
  }
  let actorId;
  try {
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) {
      const decoded = verifySessionToken(auth.slice(7).trim());
      if (decoded?.id) actorId = decoded.id;
    }
  } catch {
    // optional auth for tracking only
  }
  await recordFunnelEvent({
    app,
    platform: platform === 'mobile' ? 'mobile' : 'web',
    event,
    sessionId,
    actorId,
    meta,
  });
  return res.status(204).end();
}));

export default router;
