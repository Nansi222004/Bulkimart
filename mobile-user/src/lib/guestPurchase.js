import { session } from './storage';

/**
 * What a guest was buying when we sent them to sign up: { productId, variantId, returnOption, type, next, nav }.
 * After sign-up (or sign-in) the item goes into their cart and `next` ('checkout' or 'cart') opens.
 * It is dropped when they leave the sign-in page (`nav`), so a later sign-in never buys something by surprise.
 */
const KEY = 'bulkimart:guest-purchase';
export const rememberGuestPurchase = purchase => session.setItem(KEY, JSON.stringify(purchase));
export const forgetGuestPurchase = () => session.removeItem(KEY);
export const guestPurchase = () => {
  try {
    const saved = JSON.parse(session.getItem(KEY) || 'null');
    return saved && /^[a-f0-9]{24}$/i.test(saved.productId) && ['cart', 'checkout'].includes(saved.next) ? saved : null;
  } catch { return null; }
};

/**
 * Puts the remembered item in the new customer's cart. `call(method, path, body)` → { ok, body }.
 * Buy Now does not add a second one when their cart already has it.
 */
export async function addGuestPurchase(purchase, call) {
  const { productId, variantId, returnOption, type, next } = purchase;
  try {
    if (next === 'checkout') {
      const cart = await call('GET', `/api/cart?channel=${type === 'grocery' ? 'grocery' : 'ecommerce'}`);
      const has = (cart.body?.data?.items || []).some(item => String(item.productId?._id || item.productId) === String(productId)
        && (!variantId || String(item.variantId || '') === String(variantId)));
      if (cart.ok && has) return { ok: true };
    }
    const added = await call('POST', '/api/cart', { productId, qty: 1, ...(variantId ? { variantId } : {}), ...(returnOption ? { returnOption } : {}) });
    return added.ok ? { ok: true } : { ok: false, message: added.body?.message || 'Could not add this item to your cart. Please try again.' };
  } catch {
    return { ok: false, message: 'Could not add this item to your cart. Please try again.' };
  }
}
