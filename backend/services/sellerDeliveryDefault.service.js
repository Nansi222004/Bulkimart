import mongoose from 'mongoose';
import Seller from '../models/Seller.js';
import SellerDeliveryDefaultChange from '../models/SellerDeliveryDefaultChange.js';
import { CHANNEL, DELIVERY_METHOD, DELIVERY_METHODS } from '../constants/enums.js';
import { httpError } from '../utils/response.js';
import { LABELS, deliveryMethodsEnabled, fbbAvailable, sellerDefaultDeliveryMethod } from './deliveryMethod.service.js';
import { selfDeliveryAreaConfigured } from './selfDeliveryArea.service.js';
import { notifyAllAdmins, NOTIFICATION_EVENT } from './notification.service.js';

/**
 * An approved seller changes the store's DEFAULT delivery method (the one new products inherit) after
 * registration. Owner decision 2026-12-09: the seller decides alone, no admin approval, no limit on how often.
 *
 * - Easy Ship: always.
 * - Self Delivery: needs the Self Delivery area (pincodes or states) saved first.
 * - FBB: needs the current FBB charges accepted. Choosing it does NOT grant FBB: unless the store is already
 *   approved for FBB, it files a new application that Bulkimart approves (Admin → FBB → Pilot sellers).
 * - Leaving FBB while that application is still pending withdraws it. An approved or rejected FBB record stays.
 *
 * Only the default changes. Existing products keep their own method (FBB products stay FBB; stock in the
 * warehouse is untouched) and orders keep the method they were placed with. Every change is written to the
 * append-only SellerDeliveryDefaultChange history; admins are told when a store applies for or leaves FBB.
 */

const parseTarget = (raw) => {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!DELIVERY_METHODS.includes(value)) throw httpError(400, 'Choose Easy Ship, Self Delivery or Fulfilled by Bulkimart');
  return value;
};

const sellerName = (seller) => seller.storeDetails?.name || seller.businessName || 'A seller';

const alertAdmins = (seller, { to, from, applied, withdrawn }) => {
  if (from !== DELIVERY_METHOD.FBB && to !== DELIVERY_METHOD.FBB) return;
  const leaving = from === DELIVERY_METHOD.FBB;
  const message = leaving
    ? `${sellerName(seller)} changed their default delivery method from Fulfilled by Bulkimart to ${LABELS[to]}. New products will use ${LABELS[to]}; their existing FBB products and warehouse stock are unchanged.${withdrawn ? ' Their pending FBB application was withdrawn.' : ''}`
    : `${sellerName(seller)} changed their default delivery method to Fulfilled by Bulkimart.${applied ? ' Review their FBB application under Pilot sellers.' : ''}`;
  notifyAllAdmins({
    event: NOTIFICATION_EVENT.SYSTEM,
    dedupeKey: `seller-default-method:${seller._id}:${Date.now()}`,
    title: leaving ? 'Seller left FBB as default' : 'Seller chose FBB as default',
    message,
    metadata: { sellerId: seller._id, from, to },
    route: '/admin/fbb?section=pilot',
  }).catch((error) => console.error('[NOTIFICATION] default delivery method alert failed:', error.message));
};

/**
 * @param {{ seller: object, userId: any, body: { method: string, fbbChargesAccepted?: boolean, acceptedChargeVersion?: number } }}
 * @returns {Promise<{ changed: boolean, from: string, to: string, seller: object }>}
 */
export const changeSellerDefaultDeliveryMethod = async ({ seller, userId, body = {} }) => {
  if (!(seller.salesChannels || []).includes(CHANNEL.ECOM)) {
    throw httpError(400, 'A default delivery method applies only to stores selling on Shop All (E-Commerce)', { code: 'NOT_SHOP_ALL' });
  }
  const to = parseTarget(body.method);
  const from = sellerDefaultDeliveryMethod(seller);
  if (to === from) return { changed: false, from, to, seller };

  if (to !== DELIVERY_METHOD.EASY_SHIP && !deliveryMethodsEnabled()) {
    throw httpError(409, 'Only Easy Ship can be chosen right now', { code: 'DELIVERY_METHODS_PAUSED' });
  }
  if (to === DELIVERY_METHOD.SELF_DELIVERY && !selfDeliveryAreaConfigured(seller)) {
    throw httpError(409, 'Add the pincodes or states you deliver to (Store profile → Self Delivery area) before choosing Self Delivery.', { code: 'SELF_DELIVERY_AREA_REQUIRED' });
  }

  const set = { defaultDeliveryMethod: to, defaultDeliveryMethodSetAt: new Date() };
  const unset = {};
  let chargeVersion;
  let applied = false;
  let withdrawn = false;

  if (to === DELIVERY_METHOD.FBB) {
    if (!fbbAvailable()) throw httpError(409, 'Fulfilled by Bulkimart cannot be chosen right now', { code: 'FBB_PAUSED' });
    if (body.fbbChargesAccepted !== true && body.fbbChargesAccepted !== 'true') {
      throw httpError(400, 'Accept the Fulfilled by Bulkimart charges to choose FBB', { code: 'FBB_CHARGES_NOT_ACCEPTED' });
    }
    const { currentChargeConfig } = await import('./warehouse.service.js');
    const config = await currentChargeConfig();
    if (config && body.acceptedChargeVersion != null && Number(body.acceptedChargeVersion) !== config.version) {
      throw httpError(409, 'The FBB charges changed. Review the current charges and confirm again.', { code: 'FBB_CHARGES_CHANGED' });
    }
    chargeVersion = config?.version ?? undefined;
    const now = new Date();
    const alreadyApproved = seller.fbbRegistration?.applicationStatus === 'approved' || seller.fbbPilot?.enabled === true;
    set.fbbRegistration = {
      requestedAt: now,
      chargesAcceptedAt: now,
      ...(chargeVersion != null ? { chargeVersionAccepted: chargeVersion } : {}),
      applicationStatus: alreadyApproved ? 'approved' : 'pending',
      ...(alreadyApproved && seller.fbbRegistration?.reviewedAt ? { reviewedAt: seller.fbbRegistration.reviewedAt, reviewedBy: seller.fbbRegistration.reviewedBy } : {}),
    };
    applied = !alreadyApproved;
  } else if (from === DELIVERY_METHOD.FBB && seller.fbbRegistration?.applicationStatus === 'pending') {
    unset.fbbRegistration = 1;
    withdrawn = true;
  }

  const session = await mongoose.startSession();
  let updated;
  try {
    await session.withTransaction(async (s) => {
      // Conditional on the default read above, so a double tap or a second device cannot apply twice.
      const current = from === DELIVERY_METHOD.EASY_SHIP ? { $in: [null, DELIVERY_METHOD.EASY_SHIP] } : from;
      updated = await Seller.findOneAndUpdate(
        { _id: seller._id, defaultDeliveryMethod: current },
        { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
        { session, returnDocument: 'after', runValidators: true },
      );
      if (!updated) throw httpError(409, 'Your default delivery method was just changed. Refresh and try again.', { code: 'DEFAULT_DELIVERY_METHOD_CONFLICT' });
      await SellerDeliveryDefaultChange.create([{
        sellerId: seller._id, from, to, actorType: 'seller', actorId: userId,
        ...(chargeVersion != null ? { fbbChargeVersionAccepted: chargeVersion } : {}),
        ...(withdrawn ? { fbbApplicationWithdrawn: true } : {}),
      }], { session: s });
    });
  } finally {
    await session.endSession();
  }

  alertAdmins(updated, { to, from, applied, withdrawn });
  return { changed: true, from, to, seller: updated };
};
