import express from 'express';
import {
  listMySessions,
  revokeOtherMySessions,
  revokeMySession,
  listMyLoginHistory,
  uploadMyAvatar,
  deleteMyAvatar,
} from '../controllers/adminSelfSecurity.controller.js';
import { uploadAdminAvatar } from '../middlewares/upload.middleware.js';

const router = express.Router();

router.get('/sessions', listMySessions);
router.post('/sessions/revoke-others', revokeOtherMySessions);
router.post('/sessions/:sessionId/revoke', revokeMySession);
router.get('/login-history', listMyLoginHistory);
router.post('/avatar', uploadAdminAvatar, uploadMyAvatar);
router.delete('/avatar', deleteMyAvatar);

export default router;
