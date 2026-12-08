import express from 'express';
import {
  listMySessions,
  revokeOtherMySessions,
  revokeMySession,
  listMyLoginHistory,
} from '../controllers/adminSelfSecurity.controller.js';

const router = express.Router();

router.get('/sessions', listMySessions);
router.post('/sessions/revoke-others', revokeOtherMySessions);
router.post('/sessions/:sessionId/revoke', revokeMySession);
router.get('/login-history', listMyLoginHistory);

export default router;
