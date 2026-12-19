// Delivery methods in the seller app. Same rules as the web (frontend/src/modules/Seller/components/
// ChangeDeliveryMethodDialog.jsx); the server enforces all of them (backend/services/productDeliveryMethodChange.service.js).

export const DELIVERY_METHODS = ['easy_ship', 'self_delivery', 'fbb'];
export const DELIVERY_LABELS = { easy_ship: 'Easy Ship', self_delivery: 'Self Delivery', fbb: 'Fulfilled by Bulkimart' };
export const DELIVERY_HINTS = {
  easy_ship: 'You pack the order; Shiprocket picks it up and delivers it. Prepaid and Cash on Delivery where available.',
  self_delivery: 'You pack and deliver the order yourself, with a Bulkimart rider or your own courier. Online payment only (no Cash on Delivery).',
  fbb: 'Send stock to the Bulkimart warehouse; Bulkimart packs and delivers. Paid service. A product moved to FBB cannot go back.',
};

/** Older products have no method stored: they are Easy Ship. */
export const currentDeliveryMethod = (product) => product?.deliveryMethod || 'easy_ship';

/** Physical Shop All retail products can change method; FBB products are locked (one-way). */
export const deliveryMethodChangeable = (product) => Boolean(product) && product.type === 'ecommerce'
  && product.fulfillmentType !== 'digital'
  && !(product.sellingChannels?.length === 1 && product.sellingChannels[0] === 'wholesale')
  && product.deliveryMethod !== 'fbb';

/**
 * "Select all" in the product list: every changeable product currently shown (after the status and search
 * filters). The list is not paginated, so nothing hidden by a filter is ever included.
 */
export const selectAllShown = (shown, selected = []) => [...new Set([...selected, ...shown.filter(deliveryMethodChangeable).map((p) => String(p._id))])];

/** Registration: is the default delivery method choice complete? Returns the problems, if any. */
export const registrationDeliveryIssues = (channels = [], choice = {}) => {
  if (!channels.includes('ecommerce')) return [];
  if (!DELIVERY_METHODS.includes(choice.method)) return ['Choose your default delivery method for Shop All products.'];
  if (choice.method === 'fbb' && choice.fbbChargesAccepted !== true) return ['Accept the Fulfilled by Bulkimart charges to choose FBB.'];
  return [];
};

/** The body POST /api/sellers/start expects for a channel selection and a delivery choice. */
export const startOnboardingBody = (channels, choice = {}, quickRadius) => ({
  salesChannels: channels,
  // How far a Quick Commerce store delivers Quick orders (required for Quick Commerce; the server checks the maximum).
  ...(channels.includes('grocery') && String(quickRadius ?? '').trim() ? { quickRadiusKm: Number(quickRadius) } : {}),
  ...(channels.includes('ecommerce') && choice.method ? {
    defaultDeliveryMethod: choice.method,
    ...(choice.method === 'fbb' ? { fbbChargesAccepted: choice.fbbChargesAccepted === true } : {}),
  } : {}),
});

/** One line per skipped product, for the result of a bulk change. */
export const describeSkipped = (skipped = []) => skipped.map((s) => `• ${s.name || 'Unknown product'}: ${s.reason}`).join('\n');
