import { CHANNEL, DELIVERY_METHOD, DELIVERY_METHODS } from '../constants/enums.js';
import { httpError } from '../utils/response.js';

/**
 * Product delivery methods (Easy Ship / Self Delivery / FBB) — the one place their rules live.
 *
 * A delivery method belongs to a physical Shop All product. Quick Commerce and e-books never
 * have one. An absent value means Easy Ship, so every product and order that existed before
 * this feature keeps exactly its current behaviour without a data migration.
 *
 * The whole feature is always on; only DELIVERY_METHODS_ENABLED=false (emergency stop) turns it off. While off a
 * seller cannot choose anything other than Easy Ship, and nothing is written to products.
 */

export const LABELS = {
  [DELIVERY_METHOD.EASY_SHIP]: 'Easy Ship',
  [DELIVERY_METHOD.SELF_DELIVERY]: 'Self Delivery',
  [DELIVERY_METHOD.FBB]: 'Fulfilled by Bulkimart',
};

// Delivery methods and FBB are a permanent feature: ON with nothing in .env. Only an explicit "false"
// (emergency stop) turns one off.
const onByDefault = (name) => String(process.env[name] ?? '').trim().toLowerCase() !== 'false';
export const deliveryMethodsEnabled = () => onByDefault('DELIVERY_METHODS_ENABLED');

/**
 * Credit the customer's delivery charge to the seller when the seller arranged and paid the courier
 * (Self Delivery, own courier). Business direction approved 2026-11-25; GST treatment awaits accountant
 * review, so SELF_DELIVERY_FEE_CREDIT_ENABLED stays off until then. Read once per order at hand-off.
 */
export const selfDeliveryFeeCreditEnabled = () => String(process.env.SELF_DELIVERY_FEE_CREDIT_ENABLED || '').trim().toLowerCase() === 'true';

const flag = (name) => String(process.env[name] || '').trim().toLowerCase() === 'true';
/**
 * FBB switches, all ON by default (only an explicit "false" stops one) and independent:
 *   FBB_ENABLED                    sellers may choose/convert to FBB and customers may buy FBB stock
 *   WAREHOUSE_OPERATIONS_ENABLED   admins may receive stock and approve adjustments (fulfilment, returns and
 *                                  cancellations of orders that already exist never depend on a switch)
 *   FBB_CHARGES_ENABLED            new FBB service charges are booked (existing obligations always settle)
 * FBB is offered only when delivery methods are on too. Conversion additionally checks real readiness
 * (an active warehouse, a charge version when charging is on): services/warehouse.service.js::fbbReadiness.
 */
export const fbbEnabled = () => onByDefault('FBB_ENABLED');
export const warehouseOperationsEnabled = () => onByDefault('WAREHOUSE_OPERATIONS_ENABLED');
export const fbbChargesEnabled = () => onByDefault('FBB_CHARGES_ENABLED');
export const fbbAvailable = () => deliveryMethodsEnabled() && fbbEnabled();
/**
 * Customers can buy FBB stock only when FBB is open AND charging is on: FBB is a paid service, and an order
 * placed without frozen charge terms could never be billed. Placement also refuses when no rates are in force.
 * Switching any of these off stops new FBB sales only; existing orders, stock, returns and charges carry on.
 */
export const fbbSellable = () => fbbAvailable() && fbbChargesEnabled();

/**
 * Seller-level FBB eligibility (pilot). The switches above are global; on top of them FBB is open only to
 * sellers an admin enabled (Seller.fbbPilot.enabled, set through /api/admin/fbb/pilot-sellers), unless
 * FBB_ALL_SELLERS_ENABLED=true opens it to every seller (general rollout). Both default to closed.
 * It gates NEW activity only: listing or converting to FBB, receiving new stock, and customers buying FBB
 * stock. Orders already placed, their charges, returns, refunds and obligations never depend on it.
 */
export const fbbAllSellersEnabled = () => flag('FBB_ALL_SELLERS_ENABLED');
export const FBB_SELLER_NOT_ENABLED = 'FBB_SELLER_NOT_ENABLED';
export const fbbSellerEligible = (seller) => {
  const applicationStatus = seller?.fbbRegistration?.applicationStatus;
  if (applicationStatus === 'pending' || applicationStatus === 'rejected') return false;
  return applicationStatus === 'approved' || fbbAllSellersEnabled() || seller?.fbbPilot?.enabled === true;
};
export const fbbSellableFor = (seller) => fbbSellable() && fbbSellerEligible(seller);
export const assertFbbSellerEligible = (seller) => {
  if (!fbbSellerEligible(seller)) throw httpError(403, 'Fulfilled by Bulkimart is not enabled for this store yet. Contact Bulkimart to join the FBB programme.', { code: FBB_SELLER_NOT_ENABLED });
};

/** Does a delivery method apply to this product at all? Physical e-commerce only. */
export const deliveryMethodApplies = (product) => Boolean(product)
  && product.type === CHANNEL.ECOM && (product.fulfillmentType || 'physical') !== 'digital';

/** The method a product is sold under right now, or undefined when none applies. */
export const effectiveDeliveryMethod = (product) => (deliveryMethodApplies(product)
  ? (product.deliveryMethod || DELIVERY_METHOD.EASY_SHIP)
  : undefined);

/** The method an order (or order item) was placed under. Older e-commerce orders read as Easy Ship. */
export const orderDeliveryMethod = (order) => {
  if (order?.deliveryMethod) return order.deliveryMethod;
  if (order?.type !== CHANNEL.ECOM) return undefined;
  const physical = (order.items || []).some((item) => (item.fulfillmentType || 'physical') !== 'digital');
  return physical || !order.items?.length ? DELIVERY_METHOD.EASY_SHIP : undefined;
};

export const fulfillmentOwnerFor = (method) => (method === DELIVERY_METHOD.FBB ? 'bulkimart' : method ? 'seller' : undefined);

/**
 * Which changes a seller may make. FBB is one-way: stock sits in Bulkimart's warehouse, so a
 * product can never go back to seller fulfilment.
 */
const ALLOWED = {
  [DELIVERY_METHOD.EASY_SHIP]: [DELIVERY_METHOD.SELF_DELIVERY, DELIVERY_METHOD.FBB],
  [DELIVERY_METHOD.SELF_DELIVERY]: [DELIVERY_METHOD.EASY_SHIP, DELIVERY_METHOD.FBB],
  [DELIVERY_METHOD.FBB]: [],
};
export const canSwitchDeliveryMethod = (from, to) => from === to || Boolean(ALLOWED[from]?.includes(to));

/**
 * Validate a seller's requested delivery method for a product.
 *
 * @param {*} raw              what the request sent (undefined = not sent)
 * @param {object} product     { type, fulfillmentType, deliveryMethod? } — the product as it will be
 * @param {object} [opts]
 * @param {boolean} [opts.isNew] creating, rather than editing
 * @returns {string|undefined}   the method to store, or undefined to leave the field untouched/absent
 */
export const resolveDeliveryMethodInput = (raw, product, { isNew = false } = {}) => {
  const sent = raw !== undefined && raw !== null && String(raw).trim() !== '';
  if (!sent) return undefined;
  const requested = String(raw).trim().toLowerCase();
  if (!DELIVERY_METHODS.includes(requested)) throw httpError(400, 'Choose Easy Ship, Self Delivery or Fulfilled by Bulkimart');
  if (!deliveryMethodApplies(product)) {
    // Older clients may send the default for any product; anything else is a mistake.
    if (requested === DELIVERY_METHOD.EASY_SHIP) return undefined;
    throw httpError(400, 'Delivery methods apply only to physical E-Commerce products');
  }
  const current = isNew ? DELIVERY_METHOD.EASY_SHIP : (product.deliveryMethod || DELIVERY_METHOD.EASY_SHIP);
  // An edit that resends the current value changes nothing, whatever the switch says.
  if (requested === current) return isNew && requested !== DELIVERY_METHOD.EASY_SHIP ? requested : undefined;
  if (current === DELIVERY_METHOD.FBB) throw httpError(409, 'A Fulfilled by Bulkimart product cannot be moved back to seller delivery');
  if (!deliveryMethodsEnabled()) {
    // Switched off: only moving back to the default stays possible (a rollback path).
    if (requested === DELIVERY_METHOD.EASY_SHIP) return requested;
    throw httpError(400, 'Only Easy Ship is available right now');
  }
  if (requested === DELIVERY_METHOD.FBB) {
    if (!fbbSellable()) throw httpError(409, 'Fulfilled by Bulkimart is not available yet');
    // An existing listing moves to FBB only through the conversion, which shows the charges and keeps the
    // seller's own stock aside. A new listing may start as FBB (createProduct checks the accepted charges).
    if (!isNew) throw httpError(409, 'Use "Convert to Fulfilled by Bulkimart", which shows the charges first', { code: 'FBB_CONVERSION_REQUIRED' });
    return requested;
  }
  if (!canSwitchDeliveryMethod(current, requested)) throw httpError(409, `A product cannot change from ${LABELS[current]} to ${LABELS[requested]}`);
  return requested;
};

/**
 * What the seller panel needs to render the selector. With a seller, FBB is offered only when that seller is
 * eligible (pilot); without one (an admin view) only the global switches count.
 */
export const deliveryMethodOptions = (seller) => {
  const fbbOpen = seller === undefined ? fbbSellable() : fbbSellableFor(seller);
  return ({
  enabled: deliveryMethodsEnabled(),
  default: DELIVERY_METHOD.EASY_SHIP,
  // What every new product of this seller is created under (read-only; set at registration).
  sellerDefault: seller === undefined ? undefined : sellerDefaultDeliveryMethod(seller),
  options: DELIVERY_METHODS.map((value) => ({
    value,
    label: LABELS[value],
    available: value === DELIVERY_METHOD.EASY_SHIP || (deliveryMethodsEnabled() && (value !== DELIVERY_METHOD.FBB || fbbOpen)),
    reason: value === DELIVERY_METHOD.FBB && !fbbOpen ? 'Coming soon' : undefined,
    prepaidOnly: value === DELIVERY_METHOD.SELF_DELIVERY,
    oneWay: value === DELIVERY_METHOD.FBB,
  })),
  });
};

/* ---------------------------------------------------------------- seller default ----------------------------- */

/**
 * The seller's default delivery method (Seller.defaultDeliveryMethod), chosen at registration; an approved seller
 * can change it later (services/sellerDeliveryDefault.service.js), which affects new products only.
 * Sellers registered before this existed have none and default to Easy Ship; their existing products keep
 * whatever method each already has. Every NEW physical Shop All product inherits this value on the server.
 */
export const sellerDefaultDeliveryMethod = (seller) => (DELIVERY_METHODS.includes(seller?.defaultDeliveryMethod)
  ? seller.defaultDeliveryMethod
  : DELIVERY_METHOD.EASY_SHIP);

/** What each method means for a seller choosing it at registration. Shown on web and in the seller app. */
export const DELIVERY_METHOD_DETAILS = {
  [DELIVERY_METHOD.EASY_SHIP]: {
    summary: 'You pack each order at your store; Shiprocket picks it up and delivers it.',
    responsibilities: ['Keep stock at your store and update it', 'Pack orders and keep them ready for pickup'],
    cod: 'Prepaid orders, and Cash on Delivery where the courier offers it.',
    charges: 'No extra Bulkimart service charge. The customer pays the usual delivery charge.',
  },
  [DELIVERY_METHOD.SELF_DELIVERY]: {
    summary: 'You pack and deliver each order yourself, with a Bulkimart rider or your own courier.',
    responsibilities: ['Keep stock at your store and update it', 'Deliver every order within your declared delivery area',
      'Add the pincodes or states you deliver to (Store profile → Self Delivery area) before adding products'],
    cod: 'Prepaid (online payment) orders only. Cash on Delivery is not available.',
    charges: 'No extra Bulkimart service charge.',
  },
  [DELIVERY_METHOD.FBB]: {
    summary: 'You send stock to the Bulkimart warehouse; Bulkimart stores, packs and delivers every order.',
    responsibilities: ['Wait for Bulkimart to approve FBB for your store', 'Accept the FBB charges for each product',
      'Send stock to the Bulkimart warehouse. Products go on sale only after the warehouse receives and verifies it'],
    cod: 'Prepaid orders, and Cash on Delivery where available.',
    charges: 'Paid service: storage, packaging and fulfilment charges are taken from your earnings before payout. A product moved to FBB cannot go back to Easy Ship or Self Delivery.',
  },
};

/**
 * Read and check the default delivery method a registering seller chose. Required whenever the seller sells
 * physical products on Shop All; never stored for a Quick Commerce-only store. FBB needs the charges accepted,
 * but selecting it never grants FBB (Seller.fbbPilot stays the admin's decision).
 * @returns {{ method, fbbRegistration? } | undefined} undefined when the request did not send one
 */
export const parseRegistrationDeliveryMethod = (body = {}, { salesChannels = [], chargeVersion = null, now = new Date() } = {}) => {
  const raw = body.defaultDeliveryMethod;
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  if (!salesChannels.includes(CHANNEL.ECOM)) throw httpError(400, 'A default delivery method applies only to stores selling on Shop All (E-Commerce)');
  const method = String(raw).trim().toLowerCase();
  if (!DELIVERY_METHODS.includes(method)) throw httpError(400, 'Choose Easy Ship, Self Delivery or Fulfilled by Bulkimart as your default delivery method');
  if (method !== DELIVERY_METHOD.EASY_SHIP && !deliveryMethodsEnabled()) throw httpError(409, 'Only Easy Ship can be chosen right now', { code: 'DELIVERY_METHODS_PAUSED' });
  if (method === DELIVERY_METHOD.FBB) {
    if (!fbbAvailable()) throw httpError(409, 'Fulfilled by Bulkimart cannot be chosen right now', { code: 'FBB_PAUSED' });
    if (body.fbbChargesAccepted !== true && body.fbbChargesAccepted !== 'true') {
      throw httpError(400, 'Accept the Fulfilled by Bulkimart charges to choose FBB', { code: 'FBB_CHARGES_NOT_ACCEPTED' });
    }
    return { method, fbbRegistration: { requestedAt: now, chargesAcceptedAt: now, ...(chargeVersion != null ? { chargeVersionAccepted: chargeVersion } : {}) } };
  }
  return { method };
};

/**
 * The seller's default, read-only, with what it needs before new products can be added under it.
 * `readiness` is services/warehouse.service.js::fbbReadiness({ seller }) (only read for FBB).
 */
export const sellerDeliveryDefaultView = (seller, { readiness, selfDeliveryAreaSet } = {}) => {
  if (!seller?.salesChannels?.includes(CHANNEL.ECOM)) return null;
  const method = sellerDefaultDeliveryMethod(seller);
  const view = {
    method,
    label: LABELS[method],
    registered: DELIVERY_METHODS.includes(seller.defaultDeliveryMethod),
    // An approved seller can change the default (PUT /api/sellers/delivery-default); new products only.
    changeable: seller.status === 'approved',
    status: 'active',
    nextSteps: [],
  };
  if (method === DELIVERY_METHOD.SELF_DELIVERY && !selfDeliveryAreaSet) {
    view.status = 'area_required';
    view.nextSteps.push('Add the pincodes or states you deliver to (Store profile → Self Delivery area). Products can be added after that.');
  }
  if (method === DELIVERY_METHOD.FBB) {
    const eligible = fbbSellerEligible(seller);
    if (seller.status !== 'approved') view.nextSteps.push('Bulkimart reviews and approves your seller application.');
    if (!eligible) {
      view.status = 'pending_approval';
      view.nextSteps.push('Bulkimart approves Fulfilled by Bulkimart for your store. Until then new products cannot be added.');
      return view;
    }
    if (readiness && !readiness.ready) {
      view.status = 'setup_pending';
      view.nextSteps.push(`Bulkimart is finishing FBB setup: ${readiness.blockers.join('; ')}.`);
      return view;
    }
    if (!readiness?.subscriptionActive) {
      view.status = 'subscription_required';
      view.nextSteps.push('Buy an FBB Service Subscription before adding products or requesting new stock pickups.');
      return view;
    }
    view.nextSteps.push('Add products. Each new product shows the current FBB charges for you to accept.');
    view.nextSteps.push('Send stock to the Bulkimart warehouse (Seller → FBB). Products go on sale only after the warehouse receives and verifies your stock.');
  }
  return view;
};

/* ---------------------------------------------------------------- COD ---------------------------------------- */

/**
 * Self Delivery is prepaid only (approved 2026-11-25): the seller's own rider or courier never collects
 * cash for Bulkimart. A checkout holding ANY Self Delivery item therefore cannot be Cash on Delivery —
 * there is one payment per checkout and no split payment. Read from the product's method at checkout
 * (never from a client flag), so a stale cart or an old app cannot bypass it. Independent of the
 * DELIVERY_METHODS_ENABLED switch: a product that is Self Delivery stays prepaid even if the switch is
 * later turned off.
 */
export const COD_UNAVAILABLE_SELF_DELIVERY = 'COD_UNAVAILABLE_SELF_DELIVERY';
export const SELF_DELIVERY_COD_REASON = 'Cash on Delivery is not available because your basket contains items delivered directly by the seller (Self Delivery). Pay online, or remove those items to use Cash on Delivery.';

/** { available, reason } for a list of delivery methods (one per line or group). */
export const codAvailabilityFor = (methods = []) => (methods.includes(DELIVERY_METHOD.SELF_DELIVERY)
  ? { available: false, code: COD_UNAVAILABLE_SELF_DELIVERY, reason: SELF_DELIVERY_COD_REASON }
  : { available: true });

/** Throw 409 when a COD checkout contains Self Delivery lines. */
export const assertPaymentMethodAllowed = (paymentMethod, methods = []) => {
  if (paymentMethod !== 'cod') return;
  const verdict = codAvailabilityFor(methods);
  if (!verdict.available) throw httpError(409, verdict.reason, { code: verdict.code });
};

/* ---------------------------------------------------------------- external courier ---------------------------- */

const EXTERNAL_TEXT = /^[\p{L}\p{N} .,&'()/-]+$/u;
const AWB_PATTERN = /^[A-Za-z0-9][A-Za-z0-9/_-]{2,39}$/;

/**
 * Validate the tracking a seller enters when handing a Self Delivery parcel to their own courier.
 * Every field is required (untracked local couriers are not allowed for now). The URL must be a public
 * https page, so customer and admin screens can link to it safely.
 */
export const parseExternalShipmentInput = (body = {}, { orderPlacedAt, now = new Date() } = {}) => {
  const courierName = String(body.courierName ?? '').trim().replace(/\s+/g, ' ');
  if (courierName.length < 2 || courierName.length > 60 || !EXTERNAL_TEXT.test(courierName)) throw httpError(400, 'Enter the courier company name (2–60 letters, numbers or spaces)');
  const awb = String(body.awb ?? '').trim();
  if (!AWB_PATTERN.test(awb)) throw httpError(400, 'Enter the tracking ID / AWB number (3–40 letters, numbers, - / _)');
  const rawUrl = String(body.trackingUrl ?? '').trim();
  let url;
  try { url = new URL(rawUrl); } catch { throw httpError(400, 'Enter the full tracking link, starting with https://'); }
  if (url.protocol !== 'https:' || url.username || url.password || rawUrl.length > 500 || !url.hostname.includes('.')
    || /^(localhost|127\.|10\.|192\.168\.|0\.)/i.test(url.hostname)) {
    throw httpError(400, 'The tracking link must be a public https:// web address');
  }
  const dispatchedAt = new Date(body.dispatchDate);
  if (!body.dispatchDate || Number.isNaN(dispatchedAt.getTime())) throw httpError(400, 'Enter the dispatch date');
  if (dispatchedAt.getTime() > now.getTime() + 5 * 60 * 1000) throw httpError(400, 'The dispatch date cannot be in the future');
  if (orderPlacedAt && dispatchedAt.getTime() < new Date(orderPlacedAt).getTime() - 24 * 60 * 60 * 1000) throw httpError(400, 'The dispatch date cannot be before the order was placed');
  return { courierName, awb, trackingUrl: url.toString(), dispatchedAt };
};

/** "Easy Ship" / "Self Delivery" / … from a sheet cell; empty = not given. */
export const parseDeliveryMethodText = (text) => {
  const value = String(text ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!value) return undefined;
  if (['easy_ship', 'easyship', 'shiprocket'].includes(value)) return DELIVERY_METHOD.EASY_SHIP;
  if (['self_delivery', 'self', 'selfdelivery'].includes(value)) return DELIVERY_METHOD.SELF_DELIVERY;
  if (['fbb', 'fulfilled_by_bulkimart'].includes(value)) return DELIVERY_METHOD.FBB;
  return value; // rejected by resolveDeliveryMethodInput with a clear message
};

/**
 * The shipment, read off the fields where each provider already records it — the PDF §8 fields
 * (delivery_method, shipping_provider, shipment_id, awb_number, tracking_url, shipment_status,
 * dispatch_date, delivered_date). A view, never stored: the provider records stay the source.
 */
export const shipmentView = (order, delivery = null) => {
  if (!order) return null;
  const method = orderDeliveryMethod(order);
  const timelineAt = (status) => (order.timeline || []).find((entry) => entry.status === status)?.timestamp || null;
  const ext = order.externalShipment;
  if (order.deliveryType === 'external' && ext) {
    return {
      deliveryMethod: method || null,
      fulfillmentOwner: order.fulfillmentOwner || fulfillmentOwnerFor(method) || null,
      shippingProvider: 'external_courier',
      courierName: ext.courierName || null,
      shipmentId: null,
      awbNumber: ext.awb || null,
      trackingUrl: ext.trackingUrl || null,
      shipmentStatus: ext.status || null,
      dispatchDate: ext.dispatchedAt || timelineAt('dispatched'),
      deliveredDate: ext.deliveredAt || order.deliveredAt || timelineAt('delivered'),
    };
  }
  const sr = order.shiprocket || {};
  const viaShiprocket = order.deliveryType === 'shiprocket' || Boolean(sr.awb || sr.shipmentId);
  const viaRider = !viaShiprocket && Boolean(order.deliveryId || order.deliveryPartnerId);
  const provider = viaShiprocket ? (sr.shipmentId ? 'shiprocket' : 'courier') : viaRider ? 'bulkimart_rider' : null;
  return {
    deliveryMethod: method || null,
    fulfillmentOwner: order.fulfillmentOwner || fulfillmentOwnerFor(method) || null,
    shippingProvider: provider,
    courierName: viaShiprocket ? (sr.courier || null) : null,
    shipmentId: viaShiprocket ? (sr.shipmentId || null) : (order.deliveryId ? String(order.deliveryId) : null),
    awbNumber: viaShiprocket ? (sr.awb || null) : null,
    trackingUrl: viaShiprocket ? (sr.trackingUrl || null) : null,
    shipmentStatus: viaShiprocket ? (sr.trackingStatus || sr.status || null) : (delivery?.status || null),
    dispatchDate: timelineAt('dispatched'),
    deliveredDate: order.deliveredAt || sr.deliveredConfirmedAt || timelineAt('delivered'),
  };
};
