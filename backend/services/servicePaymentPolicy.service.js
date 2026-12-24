import { validateRazorpayConfig } from './razorpay.service.js';
import { fail } from './serviceForms.service.js';
import { razorpayModeAllowed } from '../config/paymentMode.js';

export function requireServiceGateway() {
  if (!razorpayModeAllowed()) {
    fail('Service payments need Razorpay test or live mode to be set, and live mode in production', 503);
  }
  try { validateRazorpayConfig(); } catch { fail('Service payment gateway is not configured. Contact support.', 503); }
}
