import express from 'express';
import { protect, requireCustomerSession } from '../middlewares/auth.middleware.js';
import { createDigitalOrder, downloadDigitalBook, getDigitalLibrary } from '../controllers/digitalCommerce.controller.js';

const router = express.Router();
router.use(protect, requireCustomerSession);
router.post('/checkout', createDigitalOrder);
router.get('/library', getDigitalLibrary);
router.get('/library/:entitlementId/download', downloadDigitalBook);

export default router;
