// Razorpay checkout with the official native SDK, same as the seller and user apps (mobile-seller/src/services/razorpay.js).
// The gateway result is never proof of payment: it is sent to the backend's verify endpoint, which checks the
// signature and fetches the payment from Razorpay before counting anything as paid.
import RazorpayCheckout from 'react-native-razorpay';
import { api } from './apiClient';

const VERIFY_PATHS = ['/api/delivery/joining-fee/verify', '/api/delivery/deposits/verify'];

let opening = false;

export function isRazorpayOpen() {
  return opening;
}

/** Opens checkout for a server-issued Razorpay order and verifies the result. Returns { ok, cancelled?, message? }. */
export async function openRazorpayCheckout(checkout, { prefill } = {}) {
  if (!checkout?.keyId || !checkout?.razorpayOrderId) return { ok: false, message: 'Payment details are missing. Refresh and try again.' };
  if (!VERIFY_PATHS.includes(checkout.verificationPath)) return { ok: false, message: 'Unsupported payment. Refresh and try again.' };
  if (opening) return { ok: false, message: 'A payment window is already open.' };
  opening = true;
  let result;
  try {
    result = await RazorpayCheckout.open({
      key: checkout.keyId,
      order_id: checkout.razorpayOrderId,
      amount: checkout.amountPaise,
      currency: checkout.currency,
      name: checkout.name,
      description: checkout.description,
      ...(prefill ? { prefill } : {}),
      retry: { enabled: false },
      theme: { color: '#08B9E8' },
    });
  } catch (error) {
    const description = String(error?.description || error?.error?.description || '');
    // Android SDK: code 0 = the rider closed the payment sheet.
    if (error?.code === 0 || /cancel/i.test(description)) return { ok: false, cancelled: true, message: 'Payment cancelled' };
    let message = description;
    try { message = JSON.parse(description)?.error?.description || description; } catch { /* plain text */ }
    return { ok: false, message: message || 'Payment failed' };
  } finally {
    opening = false;
  }
  try {
    const body = await api.post(checkout.verificationPath, {
      orderId: checkout.orderId,
      razorpay_payment_id: result?.razorpay_payment_id,
      razorpay_order_id: result?.razorpay_order_id,
      razorpay_signature: result?.razorpay_signature,
    }, { timeout: 30000 });
    if (body?.data?.status !== 'paid') return { ok: false, message: body?.message || 'Payment has not been confirmed yet. Check again before paying again.' };
    return { ok: true };
  } catch (error) {
    return { ok: false, message: error.message || 'Could not confirm the payment. Check again before paying again.' };
  }
}
