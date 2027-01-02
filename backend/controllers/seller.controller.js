import { itemGrossPaise } from '../services/productGst.service.js';
import { sellerDashboardMetrics, SELLER_PENDING_STATUSES } from '../services/sellerDashboard.service.js';
import { queueSellerPickupSync } from '../services/sellerPickupSync.service.js';
import { stampDelivered, isShiprocketBooked } from '../services/courierTracking.service.js';
import { recordSellerCancellation, sellerCancelStanding } from '../services/cancellationCharges.service.js';
import { parseGstChoice, createGstRequest } from '../services/gstAssistance.service.js';
import { financialTransaction } from '../services/financeSafety.service.js';
import { storePickup, pickupLocationError, pickupCoordinates } from '../services/storePickup.service.js';
import { saveWholesaleTransition } from '../services/wholesaleLifecycle.service.js';
import { parseStoreProfile } from '../services/sellerProfile.service.js';
import { notifyAllAdmins, notifyUser, stopSellerQuickRing, NOTIFICATION_EVENT } from '../services/notification.service.js';
import { sellerDelayedQuickOrders } from '../services/quickOrderDelay.service.js';
import { cancellationPending, sellerOrderActions, shipmentLocked, unclaimedRiderDispatch } from '../services/sellerOrderActions.service.js';
import { sellerOrderAmounts } from '../services/sellerOrderAmounts.service.js';
import { eligiblePaymentStages, orderPaymentReady, paymentCoversOrder, PAYMENT_COVER_FIELDS, sellerHistoryPaymentStages } from '../services/orderPaymentEligibility.service.js';
import Delivery from '../models/Delivery.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import Return from '../models/Return.js';
import mongoose from 'mongoose';
import Seller from '../models/Seller.js';
import User from '../models/User.js';
import Product from '../models/Product.js';
import Order from '../models/Order.js';
import Payment from '../models/Payment.js';
import Notification from '../models/Notification.js';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { escapeRegex } from '../utils/regex.js';
import { recordFunnelEvent } from '../services/funnelTracking.service.js';
import { uploadToCloudinary } from '../services/cloudinary.service.js';
import { mediaContext } from '../services/media.service.js';
import {
  CHANNEL, CHANNELS, LOW_STOCK_THRESHOLD, ORDER_STATUS, vendorTransitions, VENDOR_CANCELLABLE_STATUSES,
  SAME_DAY_MAX_PROCESSING_MINUTES, WHOLESALE_CHANNEL, WHOLESALE_REQUEST_STATUS, COURIER_DELIVERY_TYPES, DELIVERY_METHOD, DELIVERY_METHODS,
} from '../constants/enums.js';
import { parseLocation } from '../utils/geo.js';
import { parseSellerSameDay } from '../services/sameDay.service.js';
import { getRadiusSetting } from '../services/radiusSetting.service.js';
import { quickRadiusMaxKm, parseQuickRadiusKm } from '../services/quickRadius.service.js';
import { httpError } from '../utils/response.js';
import {
  orderDeliveryMethod, shipmentView, parseRegistrationDeliveryMethod, sellerDeliveryDefaultView, DELIVERY_METHOD_DETAILS, LABELS as DELIVERY_METHOD_LABELS,
  deliveryMethodsEnabled, fbbAvailable, fbbSellable,
} from '../services/deliveryMethod.service.js';
import { parseSelfDeliveryArea, selfDeliveryAreaView, selfDeliveryAreaConfigured } from '../services/selfDeliveryArea.service.js';

/**
 * Onboarding steps and /submit only change an application that has not been reviewed yet (or was rejected).
 * Once a seller is under review, approved or suspended, these endpoints must not overwrite audited KYC
 * documents or put the store back into the pending queue.
 */
const ONBOARDING_EDITABLE = ['incomplete', 'rejected', 'pending'];
const assertOnboardingEditable = (seller) => {
  if (seller?.isDeleted) throw httpError(403, 'This seller account has been deleted and cannot continue onboarding.', { code: 'SELLER_DELETED' });
  if (!ONBOARDING_EDITABLE.includes(seller.status)) throw httpError(409, 'Your seller application can no longer be changed here. Contact support to update your details.', { code: 'SELLER_ONBOARDING_LOCKED' });
};

// @desc    Start seller onboarding
// @route   POST /api/sellers/start
// @access  Private
const queuePickupSafely = async seller => {
  try { const state = await queueSellerPickupSync(seller._id); if (state) seller.pickupSync = state; }
  catch { console.warn('[PICKUP SYNC] Scheduling unavailable; retry from the seller profile.'); }
};

/**
 * The default delivery method a registering Shop All seller chooses (Easy Ship / Self Delivery / FBB).
 * Set only while the application is still being filled in (or re-filled after a rejection, if none was ever
 * recorded); afterwards it is fixed: resending the same value is a no-op, anything else is refused. Choosing FBB
 * records the accepted charges but never grants FBB — an admin still approves it (Seller.fbbPilot).
 */
const applyRegistrationDeliveryMethod = async (seller, body) => {
  const sellsEcom = (seller.salesChannels || []).includes(CHANNEL.ECOM);
  const editable = seller.status === 'incomplete' || (seller.status === 'rejected' && !DELIVERY_METHODS.includes(seller.defaultDeliveryMethod));
  const sent = body.defaultDeliveryMethod !== undefined && body.defaultDeliveryMethod !== null && String(body.defaultDeliveryMethod).trim() !== '';
  if (!sent) {
    // A Quick Commerce-only store has no delivery method; drop one left over from an earlier channel choice.
    if (editable && !sellsEcom && seller.defaultDeliveryMethod) {
      seller.defaultDeliveryMethod = undefined; seller.defaultDeliveryMethodSetAt = undefined; seller.fbbRegistration = undefined;
      await seller.save();
    }
    return;
  }
  const wantsFbb = String(body.defaultDeliveryMethod).trim().toLowerCase() === DELIVERY_METHOD.FBB;
  const { currentChargeConfig } = await import('../services/warehouse.service.js');
  const config = wantsFbb ? await currentChargeConfig() : null;
  const parsed = parseRegistrationDeliveryMethod(body, { salesChannels: seller.salesChannels || [], chargeVersion: config?.version ?? null });
  if (!editable) {
    const current = DELIVERY_METHODS.includes(seller.defaultDeliveryMethod) ? seller.defaultDeliveryMethod : DELIVERY_METHOD.EASY_SHIP;
    if (parsed.method !== current) throw httpError(409, 'Your default delivery method was set at registration. After approval you can change it from Store profile → Default delivery method, and individual products from Products.', { code: 'DEFAULT_DELIVERY_METHOD_LOCKED' });
    return;
  }
  seller.defaultDeliveryMethod = parsed.method;
  seller.defaultDeliveryMethodSetAt = new Date();
  seller.fbbRegistration = parsed.fbbRegistration;
  if (parsed.method === DELIVERY_METHOD.FBB && seller.fbbRegistration) {
    seller.fbbRegistration.applicationStatus = seller.fbbPilot?.enabled ? 'approved' : 'pending';
  }
  await seller.save();
};

export const startOnboarding = asyncHandler(async (req, res) => {
  const hasChannelSelection = Object.prototype.hasOwnProperty.call(req.body || {}, 'salesChannels');
  let requestedChannels;
  if (hasChannelSelection) {
    const { salesChannels } = req.body;
    const allowedChannels = [CHANNEL.ECOM, CHANNEL.GROCERY];
    if (!Array.isArray(salesChannels) || salesChannels.length === 0 || salesChannels.some((channel) => !allowedChannels.includes(channel))) {
      throw httpError(400, 'salesChannels must contain ecommerce, grocery, or both');
    }
    requestedChannels = [...new Set(salesChannels)];
  }

  let seller = await Seller.findOne({ userId: req.user._id });
  if (seller?.isDeleted) {
    throw httpError(403, 'This seller account has been deleted and cannot restart onboarding.', { code: 'SELLER_DELETED' });
  }
  let channelSelectionDefaulted = false;
  if (!seller) {
    seller = await Seller.create({
      userId: req.user._id,
      phone: req.user.phone,
      onboardingStep: 1,
      status: 'incomplete',
      salesChannels: requestedChannels || [CHANNEL.ECOM],
    });
    channelSelectionDefaulted = !hasChannelSelection;
    requestedChannels = null; // already persisted by Seller.create
  } else if (requestedChannels) {
    const currentChannels = Array.isArray(seller.salesChannels) ? [...new Set(seller.salesChannels)] : [];
    const sameSelection = currentChannels.length === requestedChannels.length &&
      currentChannels.every((channel) => requestedChannels.includes(channel));
    if (seller.status !== 'incomplete' && !sameSelection) {
      throw httpError(409, 'Sales channels can only be selected during initial onboarding');
    }
    if (seller.status !== 'incomplete') requestedChannels = null;
  }

  if (seller && requestedChannels) {
    seller.salesChannels = requestedChannels;
    await seller.save();
  } else if (seller && (!Array.isArray(seller.salesChannels) || seller.salesChannels.length === 0)) {
    // Legacy clients did not send channels. Preserve their established default,
    // but make the fallback explicit in the response rather than silently
    // misclassifying a submitted Quick/Hybrid selection.
    seller.salesChannels = [CHANNEL.ECOM];
    await seller.save();
    channelSelectionDefaulted = true;
  }

  await applyRegistrationDeliveryMethod(seller, req.body || {});
  await applyRegistrationQuickRadius(seller, req.body || {});

  // Link the profile, but DO NOT grant the 'seller' role here.
  // The role is what unlocks the seller panel, so it is granted only when an
  // admin approves the application (see admin.controller.js approveSeller).
  // Registering must never by itself hand out panel access.
  await User.updateOne({ _id: req.user._id }, { $set: { sellerId: seller._id } });

  res.status(200).json({
    success: true,
    seller,
    salesChannels: seller.salesChannels,
    channelSelectionDefaulted,
  });
});

// @desc    Step 1: Business info
// @route   PUT /api/sellers/step/1
// @access  Private
export const submitStep1 = asyncHandler(async (req, res) => {
  const seller = await Seller.findOne({ userId: req.user._id });
  if (!seller) {
    res.status(404);
    throw new Error('Seller profile not initiated');
  }
  assertOnboardingEditable(seller);

  const { businessName, businessType, storeDetails } = req.body;
  if (!businessName || !businessType || !storeDetails) {
    res.status(400);
    throw new Error('Please fill all fields');
  }

  /**
   * The store's position, validated the same way a rider's is.
   *
   * Quick Commerce cannot function without it: a shopper is shown stores within
   * range of them, and a rider is rung for pickups near where they are. A store
   * with no coordinates is invisible to both, so this is required rather than
   * optional — but either a GPS fix or a typed address with a pincode satisfies
   * it, so nobody is blocked by a denied permission prompt.
   */
  const parsed = parseLocation(storeDetails);
  if (!parsed.ok) {
    res.status(400);
    throw new Error(parsed.message);
  }

  const loc = parsed.location;
  const hasCoords = loc.lat !== undefined && loc.lng !== undefined;
  if (!hasCoords && !loc.pincode) {
    res.status(400);
    throw new Error('Pin your store on the map, or enter its 6-digit pincode');
  }

  seller.businessName = businessName;
  seller.businessType = businessType;

  // Merge, so editing only the store name does not wipe coordinates captured on
  // an earlier pass through this step.
  seller.storeDetails = {
    ...(seller.storeDetails?.toObject?.() ?? seller.storeDetails ?? {}),
    ...storeDetails,
    ...(hasCoords
      ? { lat: loc.lat, lng: loc.lng, point: loc.point, locationSource: loc.source }
      : {}),
    ...(loc.pincode ? { pincode: loc.pincode } : {}),
  };
  
  if (seller.onboardingStep < 2) {
    seller.onboardingStep = 2;
  }

  await seller.save();
  await queuePickupSafely(seller);
  res.status(200).json({ success: true, seller });
});

// @desc    Step 2: Aadhaar upload
// @route   PUT /api/sellers/step/2
// @access  Private
export const submitStep2 = asyncHandler(async (req, res) => {
  const seller = await Seller.findOne({ userId: req.user._id });
  if (!seller) {
    res.status(404);
    throw new Error('Seller profile not initiated');
  }
  assertOnboardingEditable(seller);

  const { aadhaarNumber } = req.body;
  if (!aadhaarNumber) {
    res.status(400);
    throw new Error('Please provide Aadhaar number');
  }

  if (!req.files || !req.files.aadhaarFront || !req.files.aadhaarBack) {
    res.status(400);
    throw new Error('Please upload Aadhaar front and back documents');
  }

  const frontUrl = await uploadToCloudinary(req.files.aadhaarFront[0].buffer, `seller-kyc/${req.user._id}`, mediaContext(req, req.files.aadhaarFront[0]));
  const backUrl = await uploadToCloudinary(req.files.aadhaarBack[0].buffer, `seller-kyc/${req.user._id}`, mediaContext(req, req.files.aadhaarBack[0]));

  seller.aadhaar = {
    number: `XXXX-XXXX-${aadhaarNumber.slice(-4)}`,
    frontUrl,
    backUrl
  };

  if (seller.onboardingStep < 3) {
    seller.onboardingStep = 3;
  }

  await seller.save();
  res.status(200).json({ success: true, seller });
});

// @desc    Step 3: Bank Details
// @route   PUT /api/sellers/step/3
// @access  Private
export const submitStep3 = asyncHandler(async (req, res) => {
  const seller = await Seller.findOne({ userId: req.user._id });
  if (!seller) {
    res.status(404);
    throw new Error('Seller profile not initiated');
  }
  assertOnboardingEditable(seller);

  const { accountNo, ifsc, holderName, bankName, upiId } = req.body;
  if (!accountNo || !ifsc || !holderName || !bankName) {
    res.status(400);
    throw new Error('Please fill all bank fields');
  }

  if (!req.file) {
    res.status(400);
    throw new Error('Please upload passbook or cancelled cheque document');
  }

  const passbookUrl = await uploadToCloudinary(req.file.buffer, `seller-bank/${req.user._id}`, mediaContext(req, req.file));

  seller.bankDetails = {
    accountNo,
    ifsc,
    holderName,
    bankName,
    upiId,
    passbookUrl
  };

  if (seller.onboardingStep < 4) {
    seller.onboardingStep = 4;
  }

  await seller.save();
  res.status(200).json({ success: true, seller });
});

// @desc    Step 4: Documents upload
// @route   PUT /api/sellers/step/4
// @access  Private
export const submitStep4 = asyncHandler(async (req, res) => {
  const seller = await Seller.findOne({ userId: req.user._id });
  if (!seller) {
    res.status(404);
    throw new Error('Seller profile not initiated');
  }
  assertOnboardingEditable(seller);

  const { gstin, pan, fssai, tradeLicense } = req.body;
  const gstChoice = parseGstChoice(req.body);
  if (gstChoice?.choice === 'assistance') gstChoice.contactPhone = req.user.phone;
  if (gstChoice && !['incomplete', 'rejected'].includes(seller.status)) throw httpError(409, 'GST registration choices can only be changed during onboarding');
  if (gstChoice?.choice === 'assistance' && seller.gstin) throw httpError(409, 'A GSTIN is already recorded. Contact support to review it before requesting assistance.');
  if (!pan) {
    res.status(400);
    throw new Error('PAN number is required');
  }

  seller.gstin = gstChoice ? gstChoice.gstin : gstin;
  if (gstChoice) seller.gstRegistrationChoice = gstChoice.choice;
  seller.pan = pan;
  seller.fssai = fssai;
  seller.tradeLicense = tradeLicense;

  const uploadedDocs = [];
  if (req.files) {
    for (const [key, files] of Object.entries(req.files)) {
      const file = files[0];
      const url = await uploadToCloudinary(file.buffer, `seller-docs/${req.user._id}`, mediaContext(req, file));
      uploadedDocs.push({ type: key, url, uploadedAt: new Date() });
    }
    seller.documents = seller.documents.concat(uploadedDocs);
  }

  if (seller.onboardingStep < 5) {
    seller.onboardingStep = 5;
  }

  if (gstChoice?.choice === 'assistance') {
    let created = false;
    // Serialize the seller application and its singleton request together.
    // Re-read on retries; Mongoose document state from an aborted attempt is
    // not reused as the authoritative application state.
    await financialTransaction(async session => {
      const fresh = await Seller.findById(seller._id).session(session);
      if (!fresh || !['incomplete', 'rejected'].includes(fresh.status) || fresh.gstin) throw httpError(409, 'Seller application changed; reload before requesting assistance');
      created = (await createGstRequest(fresh, gstChoice, session)).created;
      await Seller.updateOne({ _id: fresh._id }, { $set: { gstin: seller.gstin, pan: seller.pan, fssai: seller.fssai,
        tradeLicense: seller.tradeLicense, documents: [...fresh.documents, ...uploadedDocs], onboardingStep: Math.max(fresh.onboardingStep, 5),
        gstRegistrationChoice: gstChoice.choice }, $inc: { __v: 1 } }, { session, runValidators: true });
    });
    if (created) {
      try { await notifyAllAdmins({ event: NOTIFICATION_EVENT.SYSTEM, title: 'GST assistance requested',
        message: 'A vendor application has requested GST registration assistance. Authorized reviewers can open the GST assistance workspace.', route: '/admin' }); }
      catch { /* committed request is visible through the authorized queue */ }
    }
  } else await seller.save();
  res.status(200).json({ success: true, seller });
});

// @desc    Submit application for review
// @route   POST /api/sellers/submit
// @access  Private
export const submitApplication = asyncHandler(async (req, res) => {
  const seller = await Seller.findOne({ userId: req.user._id });
  if (!seller) {
    res.status(404);
    throw new Error('Seller profile not found');
  }
  assertOnboardingEditable(seller);

  if (seller.onboardingStep < 5) {
    res.status(400);
    throw new Error('Please complete all onboarding steps first');
  }
  // Shop All sellers choose exactly one default delivery method at registration (POST /api/sellers/start).
  if ((seller.salesChannels || []).includes(CHANNEL.ECOM) && !DELIVERY_METHODS.includes(seller.defaultDeliveryMethod)) {
    throw httpError(400, 'Choose your default delivery method (Easy Ship, Self Delivery or Fulfilled by Bulkimart) before submitting. If you are using the seller app, update it to the latest version.', { code: 'DEFAULT_DELIVERY_METHOD_REQUIRED' });
  }

  // Quick Commerce stores say how far they deliver Quick orders (POST /api/sellers/start quickRadiusKm).
  if ((seller.salesChannels || []).includes(CHANNEL.GROCERY) && !(Number(seller.quickRadiusKm) > 0)) {
    throw httpError(400, 'Enter how far you will deliver Quick Commerce orders (km) before submitting. If you are using the seller app, update it to the latest version.', { code: 'QUICK_RADIUS_REQUIRED' });
  }

  // Joining fee (when switched on): paid online, or "pay from earnings" chosen.
  const { assertSellerJoiningFeeReady } = await import('../services/sellerJoiningFee.service.js');
  await assertSellerJoiningFeeReady(seller);

  seller.status = 'pending';
  await seller.save();
  void recordFunnelEvent({ app: 'seller', event: 'submitted', actorId: seller._id });
  await queuePickupSafely(seller);

  // The application is already saved; a notification failure must not fail the submission.
  try {
    await notifyAllAdmins({
      event: NOTIFICATION_EVENT.SYSTEM,
      title: 'New seller registration',
      message: `"${seller.storeDetails?.name || seller.businessName}" submitted a seller application. Review it in Vendors Pending.`,
      route: '/admin/vendors-pending',
      metadata: { sellerId: String(seller._id) },
    });
  } catch (e) { console.error('[NOTIFICATION] new seller application:', e.message); }

  res.status(200).json({
    success: true,
    message: 'Application submitted for admin review successfully',
    seller
  });
});

// @desc    Get current seller profile status
// @route   GET /api/sellers/me
// @access  Private
const deliveryDefaultFor = async (seller) => {
  try {
    let readiness;
    if (seller.defaultDeliveryMethod === DELIVERY_METHOD.FBB) {
      const { fbbReadiness } = await import('../services/warehouse.service.js');
      readiness = await fbbReadiness({ seller });
      const { activeSubscription } = await import('../services/fbbSubscription.service.js');
      readiness.subscriptionActive = Boolean(await activeSubscription(seller._id));
    }
    return sellerDeliveryDefaultView(seller, { readiness, selfDeliveryAreaSet: selfDeliveryAreaConfigured(seller) });
  } catch (error) {
    console.error('[DELIVERY METHOD] default view unavailable:', error.message);
    return null;
  }
};

// @desc    The delivery methods a registering Shop All seller chooses from, with COD rules, duties and FBB charges
// @route   GET /api/sellers/registration/delivery-methods
// @access  Private (any signed-in seller account, before approval)
export const getRegistrationDeliveryMethods = asyncHandler(async (req, res) => {
  const fbbOpen = fbbAvailable();
  let fbbCharges = null;
  if (fbbOpen) {
    const { chargePreview } = await import('../services/fbbCharges.service.js');
    fbbCharges = await chargePreview();
  }
  res.status(200).json({ success: true, data: {
    options: DELIVERY_METHODS.map((value) => ({
      value,
      label: DELIVERY_METHOD_LABELS[value],
      ...DELIVERY_METHOD_DETAILS[value],
      available: value === DELIVERY_METHOD.EASY_SHIP || (deliveryMethodsEnabled() && (value !== DELIVERY_METHOD.FBB || fbbOpen)),
      prepaidOnly: value === DELIVERY_METHOD.SELF_DELIVERY,
      requiresApproval: value === DELIVERY_METHOD.FBB,
      requiresChargeAcceptance: value === DELIVERY_METHOD.FBB,
    })),
    fbbCharges,
    // After approval the store's default can be changed from Store profile (PUT /api/sellers/delivery-default).
    changeableLater: true,
    // Highest Quick Commerce delivery radius a Quick Commerce store may choose at registration.
    quickMaxRadiusKm: quickRadiusMaxKm(),
  } });
});

// @desc    Change the store's default delivery method (new products only; existing products and orders unchanged)
// @route   PUT /api/sellers/delivery-default { method, fbbChargesAccepted?, acceptedChargeVersion? }
// @access  Private (approved seller)
export const changeDeliveryDefault = asyncHandler(async (req, res) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller) throw httpError(404, 'Seller profile not found');
  const { changeSellerDefaultDeliveryMethod } = await import('../services/sellerDeliveryDefault.service.js');
  const result = await changeSellerDefaultDeliveryMethod({ seller, userId: req.user._id, body: req.body || {} });
  const label = DELIVERY_METHOD_LABELS[result.to];
  res.status(200).json({
    success: true,
    message: result.changed ? `Default delivery method changed to ${label}. New products will use it.` : `Your default delivery method is already ${label}.`,
    data: { changed: result.changed, from: result.from, to: result.to, deliveryDefault: await deliveryDefaultFor(result.seller) },
  });
});

export const getMySellerProfile = asyncHandler(async (req, res) => {
  const sellerDoc = await Seller.findOne({ userId: req.user._id }).populate('userId', 'name phone email avatar emailVerified passwordSetAt');
  if (!sellerDoc) {
    // Registration checks for an optional profile before creating the store.
    return res.status(200).json({ success: true, seller: null });
  }
  const seller = sellerDoc.toObject();
  if (seller.userId && typeof seller.userId === 'object') {
    seller.userId = {
      ...seller.userId,
      emailVerified: Boolean(seller.userId.emailVerified),
      hasPassword: Boolean(seller.userId.passwordSetAt),
    };
    delete seller.userId.passwordSetAt;
  }

  res.status(200).json({
    success: true,
    seller,
    // Read-only: the registered default delivery method and what it still needs (e.g. FBB awaiting approval).
    deliveryDefault: await deliveryDefaultFor(sellerDoc),
    /**
     * The platform's ceilings, sent rather than hardcoded in the panel.
     *
     * The seller form needs these to validate as somebody types, and a second
     * copy living in the frontend is a copy that drifts — this codebase has
     * already paid for that with claimable statuses, the payout formula, the DNS
     * fix and address parsing. The server stays the authority; this is only so
     * the form can say "no more than 20 km" without guessing what 20 is.
     */
    limits: {
      sameDayMaxRadiusKm: getRadiusSetting().sameDayMaxRadiusKm,
      sameDayMaxProcessingMinutes: SAME_DAY_MAX_PROCESSING_MINUTES,
      // Highest Quick Commerce delivery radius the seller may set.
      quickMaxRadiusKm: quickRadiusMaxKm(),
    },
  });
});

/**
 * The Quick Commerce radius chosen at registration (POST /api/sellers/start). Saved while the application is
 * still being filled in or re-filled after a rejection; afterwards it is changed from Business settings / Profile.
 * A store that no longer sells on Quick Commerce has it cleared.
 */
const applyRegistrationQuickRadius = async (seller, body) => {
  if (!['incomplete', 'rejected'].includes(seller.status)) return;
  const quick = (seller.salesChannels || []).includes(CHANNEL.GROCERY);
  if (!quick) { if (seller.quickRadiusKm != null) { seller.quickRadiusKm = undefined; await seller.save(); } return; }
  if (body.quickRadiusKm === undefined) return;
  seller.quickRadiusKm = parseQuickRadiusKm(body.quickRadiusKm);
  await seller.save();
};

// @desc    Update store logo or banner details
// @route   PUT /api/sellers/profile
// @access  Private
export const updateStoreProfile = asyncHandler(async (req, res) => {
  const seller = await Seller.findOne({ userId: req.user._id });
  if (!seller) {
    res.status(404);
    throw new Error('Seller profile not found');
  }

  const { name, description, address, phone, lat, lng, city, state, pincode, sameDay, email } = req.body;
  const fields = parseStoreProfile(req.body);
  if (req.body.version !== undefined && Number(req.body.version) !== (seller.__v ?? 0)) throw httpError(409, 'Profile changed. Refresh before saving again.');

  /**
   * The shop's Same-Day hours and reach.
   *
   * Kept on the seller rather than repeated on every listing, so closing
   * Same-Day for a week is one change instead of one per product. Guarded on
   * `!== undefined` because switching it off is an edit that has to be saved;
   * a profile update that says nothing about Same-Day leaves it untouched.
   *
   * The radius ceiling is checked in the parser for a readable message and again
   * by the schema, which is the check that cannot be talked around.
   */
  if (sameDay !== undefined) {
    fields.sameDay = parseSellerSameDay(sameDay, seller.sameDay);
  }

  /**
   * Quick Commerce delivery radius, set by the seller (Quick Commerce or hybrid stores only). Blank / null clears
   * it. Capped by the admin's seller maximum and the 100 km Quick ceiling (quickRadiusMaxKm).
   */
  const unset = {};
  if (req.body.quickRadiusKm !== undefined) {
    const raw = req.body.quickRadiusKm;
    if (raw === null || raw === '') unset.quickRadiusKm = 1;
    else {
      if (!(seller.salesChannels || []).includes(CHANNEL.GROCERY)) throw httpError(400, 'Turn on Quick Commerce for your store before setting a Quick Commerce delivery radius');
      fields.quickRadiusKm = parseQuickRadiusKm(raw);
    }
  }

  if (lat !== undefined || lng !== undefined) {
    if (!pickupCoordinates({lat,lng})) throw httpError(400, 'Valid numeric latitude and longitude are required together');
    fields['storeDetails.lat'] = Number(lat);
    fields['storeDetails.lng'] = Number(lng);
    fields['storeDetails.point'] = { type: 'Point', coordinates: [Number(lng), Number(lat)] };
    fields['storeDetails.locationSource'] = 'gps';
  }

  if (req.files) {
    if (req.files.logo) {
      fields['storeDetails.logo'] = await uploadToCloudinary(req.files.logo[0].buffer, `seller-branding/${req.user._id}`, mediaContext(req, req.files.logo[0]));
    }
    if (req.files.banner) {
      fields['storeDetails.banner'] = await uploadToCloudinary(req.files.banner[0].buffer, `seller-branding/${req.user._id}`, mediaContext(req, req.files.banner[0]));
    }
  }

  const updated = await Seller.findOneAndUpdate({ _id: seller._id, userId: req.user._id, __v: seller.__v == null ? { $in: [null, 0] } : seller.__v }, { $set: fields, ...(Object.keys(unset).length ? { $unset: unset } : {}), $inc: { __v: 1 } }, { returnDocument: 'after', runValidators: true }).populate('userId', 'name phone email avatar');
  if (!updated) throw httpError(409, 'Profile changed. Refresh before saving again.');
  await queuePickupSafely(updated);

  // Keep every one of this seller's products' denormalized `sellerName` in
  // sync — see Product.js's field comment. A no-op query (matches nothing)
  // when this seller has no products yet or didn't rename their shop.
  if (name) {
    await Product.updateMany({ sellerId: seller._id }, { $set: { sellerName: updated.storeDetails.name } });
  }

  res.status(200).json({
    success: true,
    seller: updated
  });
});

// @desc    Get dashboard metrics
// @route   GET /api/sellers/dashboard
// @access  Private
export const getDashboard = asyncHandler(async (req, res) => {
  const seller = await Seller.findOne({ userId: req.user._id });
  if (!seller) {
    res.status(404);
    throw new Error('Seller profile not found');
  }

  // The seller panel has a Shop All / Quick toggle. ?type= scopes every counter
  // to the active channel, so switching the toggle changes the numbers while the
  // layout stays identical.
  const channel = CHANNELS.includes(req.query.type) ? req.query.type : null;
  const scope = { sellerId: seller._id, isDeleted: false, ...(channel ? { type: channel } : {}) };

  // Product counters, order metrics and the delayed-Quick list are independent reads: fetched together.
  const [productCount, liveCount, lowStockCount, outOfStockCount, metrics, quickDelayed] = await Promise.all([
    Product.countDocuments(scope),
    Product.countDocuments({ ...scope, status: 'approved', isActive: true }),
    Product.countDocuments({ ...scope, stock: { $gt: 0, $lt: LOW_STOCK_THRESHOLD } }),
    Product.countDocuments({ ...scope, stock: 0 }),
    sellerDashboardMetrics(seller._id, channel),
    // Quick orders accepted but not packed in time (the same rule as the "order is delayed" ring).
    channel === CHANNEL.ECOM ? [] : sellerDelayedQuickOrders(seller._id),
  ]);
  res.status(200).json({
    success: true, channel,
    kpis: { ...metrics.kpis, rating: seller.rating, productCount, liveCount, lowStockCount, outOfStockCount },
    byChannel: metrics.byChannel,
    salesPerformance: metrics.salesPerformance,
    quickDelayed,
  });
});

// @desc    Save which storefronts this seller sells through (Shop All / Quick)
// @route   PATCH /api/sellers/channels
// @access  Private (approved sellers)
export const updateSalesChannels = asyncHandler(async (req, res) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller) {
    res.status(404);
    throw new Error('Seller profile not found');
  }

  const { channels } = req.body;
  if (!Array.isArray(channels)) {
    res.status(400);
    throw new Error('channels must be an array');
  }

  // The existing self-service toggle may only change already-supported retail
  // channels. Wholesale is approved separately by an administrator.
  const ALLOWED = [CHANNEL.ECOM, CHANNEL.GROCERY];
  if (channels.some((channel) => !ALLOWED.includes(channel))) {
    throw httpError(403, 'Wholesale must be requested and approved separately');
  }
  const cleaned = [...new Set(channels)];

  // A seller must sell somewhere — an empty selection would strand their
  // catalogue with no storefront to appear in.
  if (cleaned.length === 0) {
    res.status(400);
    throw new Error('Select at least one sales channel');
  }

  // Retain the separately approved wholesale capability when a seller toggles
  // their existing E-Commerce / Quick Commerce choices.
  const wholesaleApproved = seller.wholesaleChannel?.status === WHOLESALE_REQUEST_STATUS.APPROVED;
  const updated = await saveWholesaleTransition(seller, { salesChannels: wholesaleApproved ? [...cleaned, WHOLESALE_CHANNEL] : cleaned });

  res.status(200).json({
    success: true,
    message: 'Sales channels updated',
    salesChannels: updated.salesChannels,
  });
});

// @desc    Request access to the Wholesale seller channel
// @route   POST /api/sellers/wholesale-request
// @access  Private (approved seller)
export const requestWholesaleChannel = asyncHandler(async (req, res) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller || seller.status !== 'approved') throw httpError(403, 'An approved seller account is required');

  if (seller.wholesaleChannel?.status === WHOLESALE_REQUEST_STATUS.APPROVED && seller.salesChannels?.includes(WHOLESALE_CHANNEL)) {
    return res.status(200).json({ success: true, status: WHOLESALE_REQUEST_STATUS.APPROVED, salesChannels: seller.salesChannels });
  }
  if (seller.wholesaleChannel?.status === WHOLESALE_REQUEST_STATUS.SUSPENDED) {
    throw httpError(409, 'Wholesale access is suspended; contact an administrator to restore it');
  }
  if (seller.wholesaleChannel?.status !== WHOLESALE_REQUEST_STATUS.PENDING) {
    const state = {
      status: WHOLESALE_REQUEST_STATUS.PENDING,
      requestedAt: new Date(),
    };
    const updated = await saveWholesaleTransition(seller, { wholesaleChannel: state });
    seller.wholesaleChannel = updated.wholesaleChannel;
    try { await notifyAllAdmins({ event: 'SYSTEM', title: 'Wholesale access requested', message: 'A seller requested Wholesale access. Review the Wholesale management page.', route: '/admin/wholesale' }); } catch { /* request is already durable */ }
  }

  return res.status(202).json({
    success: true,
    message: 'Wholesale access request submitted for admin review',
    status: seller.wholesaleChannel.status,
    salesChannels: seller.salesChannels || [],
  });
});

// @desc    Orders containing this seller's items
// @route   GET /api/sellers/orders?status=&type=&page=&limit=
// @access  Private (approved sellers)
// A COD order's Payment record stays "pending" until finance settles it, which read as unpaid after
// delivery. Until the Payment record is settled as paid, show where the cash actually is instead
// (orders.codFinance, see orderFinance.service.js).
const codPaymentStatus = (order) => {
  const status = order.codFinance?.status;
  if (order.status === 'cancelled' && (!status || status === 'expected')) return 'not collected (order cancelled)';
  if (status === 'collected') return 'cash collected by rider';
  if (status === 'remittance_reported') return 'cash handed to Bulkimart, being checked';
  if (status === 'verified' || status === 'allocated') return 'cash received by Bulkimart';
  if (status === 'discrepancy' || status === 'disputed') return 'cash under review by Bulkimart';
  // No cash record yet: before delivery the customer still pays at the door; after it (delivered,
  // return requested, returned, refunded) the rider collected the cash.
  return ['placed', 'confirmed', 'preparing', 'dispatched', 'out_for_delivery'].includes(order.status) ? 'pay on delivery' : 'cash collected by rider';
};

export const getSellerOrders = asyncHandler(async (req, res) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller) {
    res.status(404);
    throw new Error('Seller profile not found');
  }

  const page = Math.max(Number(req.query.page) || 1, 1);
  const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
  const skip = (page - 1) * limit;

  const filter = { 'items.sellerId': seller._id };
  if (req.params.id) {
    if (!mongoose.isValidObjectId(req.params.id)) throw httpError(400, 'Invalid order reference');
    filter._id = new mongoose.Types.ObjectId(req.params.id);
  }
  if (req.query.status === 'pending') filter.status = { $in: SELLER_PENDING_STATUSES };
  else if (req.query.status === 'returns') filter.status = { $in: ['return_requested', 'returned', 'refunded'] };
  else if (req.query.status === 'cancelled') filter.status = { $in: ['cancelled', 'rejected'] };
  else if (req.query.status === 'dispatched') filter.status = { $in: ['dispatched', 'out_for_delivery'] };
  else if (req.query.status && req.query.status !== 'all') filter.status = req.query.status;
  if (CHANNELS.includes(req.query.type)) filter.type = req.query.type;
  if (req.query.search && String(req.query.search).trim()) {
    const rx = new RegExp(escapeRegex(String(req.query.search).trim()), 'i');
    filter.$or = [{ orderNo: rx }, { 'shippingAddress.name': rx }, { 'items.name': rx }];
  }

  const actionableQueue = ['pending', ORDER_STATUS.PLACED].includes(req.query.status) && !req.params.id;
  const [history] = await Order.aggregate([{ $match: filter },
    ...(actionableQueue ? eligiblePaymentStages() : sellerHistoryPaymentStages()),
    { $facet: { rows: [{ $sort: { createdAt: -1 } }, { $skip: skip }, { $limit: limit }], count: [{ $count: 'total' }] } }]);
  const orders = history?.rows || [];
  const total = history?.count?.[0]?.total || 0;
  const paymentIds = [...new Set(orders.map((o) => String(o.paymentId || '')).filter(Boolean))];
  const payments = paymentIds.length
    ? new Map((await Payment.find({ _id: { $in: paymentIds } }).select(`${PAYMENT_COVER_FIELDS} method`).lean()).map((p) => [String(p._id), p]))
    : new Map();

  /**
   * Reshape before answering, for two separate reasons.
   *
   * Privacy: an order can hold several sellers' goods. Returning it whole would
   * show this seller what a competitor sold to the same shopper, so the items
   * are filtered down to their own. The order-level pricing is dropped for the
   * same reason — it covers the whole basket, not this seller's share.
   *
   * Contact detail: the seller needs a name and a delivery address to pack and
   * hand over the parcel, so those stay. Nothing else about the shopper does.
   */
  const deliveryIds = orders.map(o => o.deliveryId).filter(Boolean);
  const partnerIds = orders.map(o => o.deliveryPartnerId).filter(Boolean);
  const returnOrderIds = orders.filter(o => ['return_requested', 'returned', 'refunded'].includes(o.status) || o.returnReason).map(o => o._id).filter(Boolean);
  const isDbConnected = mongoose.connection?.readyState === 1;

  const [deliveries, partners, returns] = await Promise.all([
    deliveryIds.length && isDbConnected ? Delivery.find({ _id: { $in: deliveryIds } }).populate({ path: 'partnerId', select: 'userId', populate: { path: 'userId', select: 'name phone' } }).lean().catch(() => []) : [],
    partnerIds.length && isDbConnected ? DeliveryPartner.find({ _id: { $in: partnerIds } }).populate({ path: 'userId', select: 'name phone' }).lean().catch(() => []) : [],
    returnOrderIds.length && isDbConnected ? Return.find({ orderId: { $in: returnOrderIds } }).select('orderId reason customerDescription status createdAt returnNumber').lean().catch(() => []) : [],
  ]);

  const deliveryMap = new Map(deliveries.map(d => [String(d._id), d]));
  const partnerMap = new Map(partners.map(p => [String(p._id), p]));
  const returnMap = new Map();
  for (const r of returns) {
    const k = String(r.orderId);
    if (!returnMap.has(k)) returnMap.set(k, []);
    returnMap.get(k).push(r);
  }

  const rows = orders.map((o) => {
    const trip = deliveryMap.get(String(o.deliveryId));
    const directPartner = partnerMap.get(String(o.deliveryPartnerId));
    const rider = trip?.partnerId?.userId || directPartner?.userId;
    const riderName = rider?.name || null;
    const riderPhone = rider?.phone || null;
    const courierName = o.externalShipment?.courierName || o.shiprocket?.courier || o.fulfillment?.courierName || o.fulfillment?.trackingPartner || (o.deliveryType === 'shiprocket' ? 'Shiprocket' : null);

    const orderReturns = returnMap.get(String(o._id)) || [];
    const latestReturn = orderReturns[orderReturns.length - 1];

    const releasedDelivery = !o.deliveryPartnerId && trip?.status === 'rejected' && String(trip.orderId) === String(o._id);
    const mine = (o.items || []).filter((i) => String(i.sellerId) === String(seller._id));
    const subtotal = mine.reduce((sum, i) => sum + itemGrossPaise(i) / 100, 0);

    return {
      _id: o._id,
      version: o.__v,
      permittedActions: (o.items || []).every(i => String(i.sellerId) === String(seller._id)) ? sellerOrderActions(releasedDelivery ? { ...o, deliveryId: null } : o, o.paymentMethod === 'cod' || paymentCoversOrder(o, payments.get(String(o.paymentId)))) : [],
      displayStatus: o.deliveryType === 'external' && o.status === 'dispatched' ? 'Handed to your courier'
        : !COURIER_DELIVERY_TYPES.includes(o.deliveryType) && o.status === 'dispatched' ? (o.deliveryPartnerId ? 'Delivery assigned' : 'Awaiting rider acceptance') : o.status === 'preparing' && o.fulfillment?.readyAt ? 'Ready for pickup'
        // Otherwise none: the seller app and web fall back to their own labels ("New", "Delivered");
        // sending the raw status showed "placed" / "delivered" to sellers.
        : undefined,
      pricing: (o.items || []).every(i => String(i.sellerId) === String(seller._id)) ? o.pricing : undefined,
      store: { name: seller.storeDetails?.name || seller.businessName, pickupAddress: seller.storeDetails, pickupLocation: seller.thirdPartyFulfillment?.shiprocketPickupLocation, pickupEnabled: seller.thirdPartyFulfillment?.enabled },
      cancellationReason: o.cancelReason || o.vendorDecision?.reason,
      returnRequest: latestReturn ? {
        returnNumber: latestReturn.returnNumber,
        reason: latestReturn.reason,
        customerDescription: latestReturn.customerDescription,
        status: latestReturn.status,
        createdAt: latestReturn.createdAt,
      } : null,
      returnReason: latestReturn?.reason || o.returnReason || null,
      returnDescription: latestReturn?.customerDescription || o.returnDescription || null,
      deliveryAssignment: (() => {
        if (trip && String(trip.orderId) === String(o._id)) {
          return { status: trip.status, assignedAt: trip.createdAt, completedAt: trip.endTime, otpVerified: trip.otpVerified, rider: { name: riderName, phone: riderPhone }, timeline: trip.timeline };
        }
        if (riderName) {
          return { status: o.status === 'delivered' ? 'completed' : 'assigned', rider: { name: riderName, phone: riderPhone } };
        }
        return null;
      })(),
      deliveryPartner: {
        name: riderName || courierName || null,
        phone: riderPhone || null,
        type: riderName ? 'rider' : (courierName ? 'courier' : null),
      },
      orderNo: o.orderNo,
      channel: o.type,
      salesChannel: o.salesChannel || 'retail',
      status: o.status,
      paymentMethod: o.paymentMethod,
      paymentStatus: o.paymentMethod === 'cod' && payments.get(String(o.paymentId))?.status !== 'paid' ? codPaymentStatus(o) : o.paymentMethod !== 'cod' && paymentCoversOrder(o, payments.get(String(o.paymentId))) ? 'paid' : payments.get(String(o.paymentId))?.status || 'pending',
      vendorDecision: o.vendorDecision || { status: 'pending' },
      placedAt: o.createdAt,
      items: mine.map((i) => ({
        productId: i.productId, sku: i.sku, variantName: i.variantName, variantAttributes: i.variantAttributes, unit: i.unitSnapshot,
        name: i.name,
        image: i.image,
        qty: i.qty,
        price: i.price,
        wholesaleSnapshot: i.wholesaleSnapshot,
        additionalMessage: i.additionalMessage || '',
        returnOption: i.returnOption, returnExtraCharge: i.returnExtraCharge, returnEligibilityDays: i.returnEligibilityDays,
        lineTotal: Number((itemGrossPaise(i) / 100).toFixed(2)),
      })),
      itemCount: mine.reduce((n, i) => n + (i.qty || 0), 0),
      subtotal: Number(subtotal.toFixed(2)),
      productTax: o.productTax,
      sellerAmounts: sellerOrderAmounts(o, seller._id),
      customer: {
        name: o.shippingAddress?.name,
        city: o.shippingAddress?.city,
        pincode: o.shippingAddress?.pincode,
      },
      shippingAddress: o.shippingAddress,
      // The status trail, so a seller can see when each step happened.
      timeline: o.timeline || [],
      deliveryPartnerId: o.deliveryPartnerId,
      /**
       * Who is carrying this, and what the customer was promised.
       *
       * Without these the panel could only see the storefront, and Shop All has
       * two carriers — so a Same-Day parcel, which one of our riders collects,
       * was offered a "Hand to courier" button and a form demanding a waybill
       * the seller does not have. They could not complete it, the order never
       * reached `dispatched`, and no rider was ever rung.
       */
      deliveryType: o.deliveryType,
      // Easy Ship / Self Delivery / FBB as frozen at placement (older Shop All orders read as Easy Ship).
      deliveryMethod: orderDeliveryMethod(o) || null,
      // FBB orders are fulfilled by Bulkimart; the seller sees the warehouse stage, read only.
      fbbStatus: o.fbb?.status || undefined,
      shipment: shipmentView(o, trip && String(trip.orderId) === String(o._id) ? trip : null),
      fulfillment: o.fulfillment,
      deliveryMode: o.delivery?.mode,
      promisedBy: o.delivery?.promisedBy,
      // Courier and waybill for a Shop All parcel, so the shop can read back
      // what it entered rather than having to remember it.
      shiprocket: o.shiprocket?.status || o.shiprocket?.awb ? o.shiprocket : undefined,
      // Self Delivery hand-off to the seller's own courier (tracking the seller entered).
      externalShipment: o.externalShipment || undefined,
    };
  });

  if (req.params.id) {
    if (!rows.length) throw httpError(404, 'Order unavailable');
    return res.status(200).json({ success: true, data: rows[0] });
  }
  res.status(200).json({
    success: true,
    data: rows,
    meta: { page, limit, total, pages: Math.ceil(total / limit) },
  });
});

/**
 * A Quick Commerce order is always carried by a Bulkimart rider, so "Ready for pickup" sends it straight to
 * nearby riders instead of asking the seller to choose a delivery method. Quick orders never go by courier.
 * The seller sends it by hand only when the store has no pinned pickup location (the delivery screen explains
 * how to fix that) or when another change won the race.
 * Returns the dispatched order, or null when the seller should choose delivery as before.
 */
async function sendQuickOrderToRiders(order, seller) {
  if (order.type !== CHANNEL.GROCERY || !storePickup(seller)) return null;
  const { sendToBulkimartRiders } = await import('./fulfillment.controller.js');
  try {
    const { updated } = await sendToBulkimartRiders(order, seller, { note: 'Quick order ready — sent to nearby Bulkimart delivery partners' });
    return updated;
  } catch (error) {
    // Lost a race with another change: the parcel is still marked ready and the seller can send it by hand.
    if (error.statusCode === 409 || error.status === 409) return null;
    throw error;
  }
}

// @desc    Update order status (Accept / Prepare / Dispatch)
// @route   PATCH /api/sellers/orders/:id/status
// @access  Private (Approved Sellers only)
export const updateOrderStatus = asyncHandler(async (req, res) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller) {
    res.status(404);
    throw new Error('Seller profile not found');
  }

  const { id } = req.params;
  const { status } = req.body;

  if (!status) {
    res.status(400);
    throw new Error('Status is required');
  }

  const order = await Order.findById(id);
  if (!order) {
    res.status(404);
    throw new Error('Order not found');
  }

  // Ensure this seller owns items in the order
  const hasItems = order.items.some(item => String(item.sellerId) === String(seller._id));
  if (!hasItems) {
    res.status(403);
    throw new Error('You do not have permission to update this order');
  }

  if (!order.items.every(item => String(item.sellerId) === String(seller._id))) throw httpError(409, 'Multi-store order changes require platform support');
  if (order.fulfillmentOwner === 'bulkimart') throw httpError(403, 'Bulkimart fulfils this order from its warehouse; you can follow it but not change it.', { code: 'FBB_SELLER_READ_ONLY' });
  if (status !== ORDER_STATUS.CANCELLED && !await orderPaymentReady(order)) throw httpError(409, 'Payment must be verified before seller processing');
  if (req.body.version !== undefined && req.body.version !== order.__v) throw httpError(409, 'The order changed. Refresh before acting.');
  if (status === 'ready_for_pickup') {
    if (order.status !== 'preparing' || order.vendorDecision?.status !== 'accepted' || shipmentLocked(order) || order.deliveryId) throw httpError(409, 'Only an accepted, preparing order can be marked ready');
    const payment = order.paymentId ? await Payment.findById(order.paymentId).select(PAYMENT_COVER_FIELDS) : null;
    if (order.paymentMethod !== 'cod' && !paymentCoversOrder(order, payment)) throw httpError(409, 'Payment is not verified');
    if (order.fulfillment?.readyAt) return res.json({ success: true, data: order, message: 'Parcel already ready for pickup' });
    const updated = await Order.findOneAndUpdate({ _id: order._id, status: 'preparing', __v: order.__v, 'shiprocket.orderId': null, 'shiprocket.shipmentId': null, 'shiprocket.status': { $nin: ['creating', 'assigning', 'reconciliation_required'] }, deliveryId: null }, { $set: { 'fulfillment.readyAt': new Date() }, $inc: { __v: 1 }, $push: { timeline: { status: 'preparing', timestamp: new Date(), note: 'Seller marked the parcel ready for pickup' } } }, { returnDocument: 'after' });
    if (!updated) throw httpError(409, 'Order changed. Refresh before acting.');
    const sent = await sendQuickOrderToRiders(updated, seller);
    if (sent) return res.json({ success: true, data: sent, message: 'Ready for pickup. Sent to nearby Bulkimart delivery partners.' });
    return res.json({ success: true, data: updated, message: 'Ready for pickup. Choose delivery.' });
  }
  // A trip the rider gave back (status 'rejected') no longer holds the order, same as the seller order list.
  const releasedTrip = status === 'cancelled' && order.deliveryId && !order.deliveryPartnerId
    && (await Delivery.findById(order.deliveryId).select('status orderId').lean())?.status === 'rejected';
  const heldDeliveryId = releasedTrip ? null : order.deliveryId;
  // Sent to riders but none has taken it: the seller may still cancel (the "No rider has taken this order" screen).
  const unclaimedDispatch = status === 'cancelled' && unclaimedRiderDispatch({ ...order.toObject(), deliveryId: heldDeliveryId });
  // A booked Shiprocket shipment (setup finished, no rider) goes to the cancellation-request flow below instead.
  const shiprocketRequest = status === 'cancelled' && order.shiprocket?.orderId && !['creating', 'assigning', 'reconciliation_required'].includes(order.shiprocket?.status)
    && !heldDeliveryId && !order.deliveryPartnerId;
  if (status === 'cancelled' && !shiprocketRequest && (shipmentLocked(order) || heldDeliveryId || order.deliveryPartnerId)) throw httpError(409, 'Delivery assignment or shipment exists. Contact support to cancel safely.');
  if (status === 'preparing' && order.vendorDecision?.status !== 'accepted') throw httpError(409, 'Accept this order first');
  const currentStatus = order.status;
  // Include the state and courier lock in save's atomic predicate, so a stale
  // seller action cannot race shipment setup or overwrite a cancellation.
  order.$where = { status: currentStatus, ...(req.body.version !== undefined ? { __v: order.__v } : {}), 'shiprocket.status': { $nin: ['creating', 'assigning', 'reconciliation_required'] } };
  const saveOrderState = async () => {
    try { await order.save(); }
    catch (error) {
      if (['DocumentNotFoundError', 'VersionError'].includes(error.name)) throw httpError(409, 'The order changed. Refresh it before trying this action again.');
      throw error;
    }
  };
  if (['creating', 'assigning', 'reconciliation_required'].includes(order.shiprocket?.status)) {
    throw httpError(409, 'Shipment setup is in progress or requires reconciliation. Refresh this order before changing its status.');
  }
  if (status === ORDER_STATUS.DISPATCHED && cancellationPending(order)) {
    throw httpError(409, 'This order is being cancelled. Do not hand over the parcel.', { code: 'CANCELLATION_IN_PROGRESS' });
  }
  if (status === ORDER_STATUS.DISPATCHED && order.fulfillment?.assignmentPolicy === 'seller_after_acceptance'
    && !order.fulfillment?.method) {
    throw httpError(409, 'Choose delivery after accepting and preparing this order before dispatching it.');
  }

  // A duplicate vendor decision returns the result already committed. This is
  // important on mobile connections where the first response is often lost.
  if (status === ORDER_STATUS.CONFIRMED && order.vendorDecision?.status === 'accepted') {
    return res.status(200).json({ success: true, message: 'Order already accepted.', data: order });
  }
  if (status === ORDER_STATUS.CANCELLED && order.vendorDecision?.status === 'rejected') {
    return res.status(200).json({ success: true, message: 'Order already rejected.', data: order });
  }
  // Shop All parcels travel further under the shop's own reporting than Quick
  // ones do, because no rider takes over. The order's channel picks the rules.
  /**
   * How far the shop reports depends on who is carrying the parcel.
   *
   * A rider takes over at `dispatched` and reports everything after it, so the
   * shop's moves end there. A courier reports nothing back to this system, so
   * the shop stays the reporter to the end and needs the two extra states. That
   * is a carrier question, not a channel one — a Same-Day order is e-commerce
   * but hands over to a rider exactly like a Quick order does.
   */
  /**
   * "Accept" on an order the customer paid online can lose a race with the
   * payment itself. New orders keep payment state separate, while the
   * same-state branch remains for legacy orders that older payment code had
   * already moved to CONFIRMED before the vendor responded.
   */
  if (status === ORDER_STATUS.CONFIRMED && currentStatus === ORDER_STATUS.CONFIRMED) {
    const payment = order.paymentId ? await Payment.findById(order.paymentId).select(PAYMENT_COVER_FIELDS) : null;
    if (order.paymentMethod !== 'cod' && !paymentCoversOrder(order, payment)) {
      throw httpError(409, 'Online payment has not been verified yet. Accept the order after payment succeeds.');
    }
    order.vendorDecision = { status: 'accepted', sellerId: seller._id, decidedAt: new Date() };
    await saveOrderState();
    stopSellerQuickRing(order);
    return res.status(200).json({
      success: true,
      message: 'Order already confirmed.',
      data: order,
    });
  }

  const allowedTransitions = vendorTransitions(order.deliveryType)[currentStatus] || [];
  if (!allowedTransitions.includes(status) && !unclaimedDispatch) {
    res.status(400);
    throw new Error(`Invalid status transition from ${currentStatus} to ${status}`);
  }
  // A store self-delivery (no rider available) is delivered only with the customer's OTP (completeSelfDelivery).
  if (status === ORDER_STATUS.DELIVERED && order.externalShipment?.kind === 'seller_self') {
    throw httpError(409, 'Enter the customer\'s delivery OTP to mark this order delivered.', { code: 'SELF_DELIVERY_OTP_REQUIRED' });
  }
  // A Shiprocket-booked shipment is delivered only on Shiprocket's confirmation (courierTracking.service.js),
  // which marks the order Delivered automatically. Couriers outside Shiprocket keep the seller's manual step.
  if (status === ORDER_STATUS.DELIVERED && isShiprocketBooked(order) && !order.shiprocket?.deliveredConfirmedAt) {
    throw httpError(409, 'Shiprocket has not confirmed delivery yet. The order is marked delivered automatically as soon as it does.', { code: 'COURIER_DELIVERY_UNCONFIRMED' });
  }

  /**
   * Declining is not just another status write.
   *
   * Checkout already took the stock, spent the coupon and may have taken the
   * money. Setting `status = 'cancelled'` here and saving would leave all three
   * exactly as they were — units missing from a shelf that still holds them, a
   * coupon nobody can reuse, and a customer charged for nothing. So it goes
   * through the shared undo path instead.
   */
  if (status === ORDER_STATUS.CANCELLED) {
    const reason = (req.body.reason || '').trim();
    if (!reason) {
      res.status(400);
      throw new Error('Please give a reason — the customer is shown this');
    }

    // Booked with Shiprocket: the courier booking is cancelled first, then the order (shipmentCancellation.service.js).
    // Ownership was checked when the order was loaded. If Shiprocket is slow we answer "in progress"
    // and the cancellation finishes in the background.
    if (order.shiprocket?.orderId) {
      const { cancelByRequesterPromptly } = await import('../services/shipmentCancellation.service.js');
      const provider = await import('../services/shiprocket.service.js');
      const result = await cancelByRequesterPromptly({ orderId: order._id, kind: 'seller', actorId: seller._id, reason, provider });
      const cancelled = result.state === 'completed';
      return res.status(cancelled ? 200 : 202).json({ success: true, message: result.message, data: await Order.findById(order._id), ...(cancelled ? {} : { cancellationRequested: true }) });
    }

    // Cancelling an order the store had already accepted is counted (and may carry a penalty, admin is alerted).
    const wasAccepted = order.vendorDecision?.status === 'accepted';
    const { cancelOrderAndRestore } = await import('./order.controller.js');
    const result = await cancelOrderAndRestore(order._id, {
      reason: `${wasAccepted ? 'Cancelled by the store' : 'Declined by the store'}: ${reason}`,
      allowedFrom: unclaimedDispatch ? [...VENDOR_CANCELLABLE_STATUSES, ORDER_STATUS.DISPATCHED] : VENDOR_CANCELLABLE_STATUSES,
      riderUnclaimed: unclaimedDispatch,
      cancelledBy: 'seller',
      vendorDecision: { status: 'rejected', sellerId: seller._id, reason, decidedAt: new Date() },
    });

    if (!result.ok) {
      res.status(400);
      throw new Error(result.reason);
    }

    const cancelled = await Order.findById(order._id);
    const charge = wasAccepted
      ? await recordSellerCancellation({ order: cancelled, seller, reason }).catch((e) => { console.error('[CANCEL CHARGE] seller:', e.message); return null; })
      : null;
    return res.status(200).json({
      success: true,
      message: charge?.status === 'charged'
        ? `Order cancelled. A ₹${charge.amountPaise / 100} cancellation penalty was deducted from your earnings.`
        : wasAccepted ? 'Order cancelled. Stock has been returned to your shelf.' : 'Order declined. Stock has been returned to your shelf.',
      data: cancelled,
      ...(charge ? { cancellation: { status: charge.status, countNo: charge.countNo, amountPaise: charge.amountPaise } } : {}),
    });
  }


  if (status === ORDER_STATUS.CONFIRMED) {
    const payment = order.paymentId ? await Payment.findById(order.paymentId).select(PAYMENT_COVER_FIELDS) : null;
    const paymentVerified = order.paymentMethod === 'cod' || paymentCoversOrder(order, payment);
    if (!paymentVerified) {
      throw httpError(409, 'Online payment has not been verified yet. Accept the order after payment succeeds.');
    }
    order.vendorDecision = { status: 'accepted', sellerId: seller._id, decidedAt: new Date() };
  }

  /**
   * Handing a parcel to a courier is the one status change that carries facts
   * with it.
   *
   * Once it leaves the shop this system cannot see it again — there is no rider
   * reporting position, and the courier does not talk to us. The waybill number
   * is the only thread the customer has left, so it is required rather than
   * optional: a "dispatched" with nothing attached tells them their parcel has
   * gone somewhere unknowable.
   *
   * These fields already existed on the order for the Shiprocket integration
   * that was never wired up. Filling them by hand now means that integration can
   * later write the same places without changing anything downstream.
   */
  /**
   * A courier hand-off, not an e-commerce order.
   *
   * This asked `order.type === ECOM`, which was right while Shop All had exactly
   * one carrier. It now has two: a Same-Day parcel is an e-commerce order that a
   * rider collects, and demanding a waybill number for it would block the
   * dispatch entirely. The carrier is the question, so `deliveryType` is what is
   * asked.
   */
  const goesByCourier = order.deliveryType === 'shiprocket';
  if (status === ORDER_STATUS.DISPATCHED && order.fulfillment?.financialSnapshotId && !goesByCourier) throw httpError(409, 'Reconcile the Shiprocket fee obligation before switching to rider delivery');
  if (!goesByCourier && status === ORDER_STATUS.DISPATCHED && !storePickup(seller)) throw pickupLocationError(seller);
  if (goesByCourier && status === ORDER_STATUS.DISPATCHED) {
    if (order.fulfillment?.assignmentPolicy && (!order.shiprocket?.orderId || !order.shiprocket?.shipmentId || !order.shiprocket?.awb || !order.shiprocket?.courier)) throw httpError(409, 'A confirmed provider shipment is required before hand-off');
    const courier = (order.fulfillment?.assignmentPolicy ? order.shiprocket?.courier : req.body.courier || order.shiprocket?.courier || '').trim();
    const awb = (order.fulfillment?.assignmentPolicy ? order.shiprocket?.awb : req.body.awb || order.shiprocket?.awb || '').trim();

    if (!courier || !awb) {
      res.status(400);
      throw new Error('Please enter the courier name and the tracking number before dispatching');
    }

    order.shiprocket = {
      ...(order.shiprocket?.toObject?.() || order.shiprocket || {}),
      courier,
      awb,
      trackingUrl: order.fulfillment?.assignmentPolicy ? order.shiprocket?.trackingUrl : (req.body.trackingUrl || order.shiprocket?.trackingUrl || '').trim() || undefined,
      status: order.fulfillment?.assignmentPolicy ? order.shiprocket?.status : 'dispatched',
    };
  }

  order.status = status;
  // The seller's own courier: keep the external shipment's status and audit trail in step.
  if (order.deliveryType === 'external' && order.externalShipment && [ORDER_STATUS.OUT_FOR_DELIVERY, ORDER_STATUS.DELIVERED].includes(status)) {
    const at = new Date();
    order.externalShipment.status = status;
    if (status === ORDER_STATUS.DELIVERED) order.externalShipment.deliveredAt = at;
    order.externalShipment.events.push({ status, at, by: 'seller' });
  }
  order.timeline.push({
    status,
    timestamp: new Date(),
    note: goesByCourier && status === ORDER_STATUS.DISPATCHED
      ? `Handed to ${order.shiprocket.courier} · ${order.shiprocket.awb}`
      : `Order status updated to ${status} by seller`,
  });

  /**
   * Return & Refund — Phase 3: the courier-carried counterpart to
   * deliveryPartner.controller.js::verifyDeliveryOtp's own delivery stamp.
   * Guarded so it runs only on an actual
   * DISPATCHED-ish -> DELIVERED transition, which `currentStatus !==
   * DELIVERED` plus the transition-table check above already guarantee
   * happens at most once per order.
   */
  if (status === ORDER_STATUS.DELIVERED && currentStatus !== ORDER_STATUS.DELIVERED) {
    // Return window — the same stamps Shiprocket's confirmed delivery applies
    // (courierTracking.service.js::stampDelivered); see deliveryPartner.controller.js for the rider case.
    stampDelivered(order, new Date());
  }

  await saveOrderState();
  // Accepted: stop the repeating Quick order ring on the seller's other devices too (QA #51).
  if (status === ORDER_STATUS.CONFIRMED) stopSellerQuickRing(order);

  // Socket notification to the buyer
  try {
    const { emitToUser } = await import('../socket/rooms.js');
    emitToUser(order.userId, 'order_status_updated', {
      orderId: order._id,
      status,
      timeline: order.timeline
    });
    notifyUser(order.userId, {
      event: NOTIFICATION_EVENT.ORDER_STATUS_UPDATED,
      title: 'Order update',
      message: `Order ${order.orderNo} is now ${status}.`,
      metadata: { orderId: order._id },
      route: '/orders',
    }).catch((e) => console.error('[NOTIFICATION] notifyUser (order status) failed:', e.message));

    /**
     * Ring riders only for the orders our own riders carry.
     *
     * This used to fire on `dispatched` for any channel. Now that a Shop All
     * parcel reaches `dispatched` too — on its way to a courier — that would
     * offer riders a job nobody can do: no pickup window, no Delivery record,
     * and a parcel already handed over. Internal delivery is the test, not the
     * status.
     */
    /**
     * Ring riders only for parcels our own riders carry.
     *
     * The test used to be the channel, which excluded every Shop All order. A
     * Same-Day order is Shop All and does need a rider, so the carrier decides.
     *
     * Both channels ring at `dispatched`: accepted, prepared, and explicitly
     * ready for pickup.
     */
    const usesOwnRiders = !COURIER_DELIVERY_TYPES.includes(order.deliveryType);
    if (usesOwnRiders && status === ORDER_STATUS.DISPATCHED) {
      const { broadcastNewOrderToRiders } = await import('./deliveryPartner.controller.js');
      // Run in background asynchronously so it doesn't block response
      broadcastNewOrderToRiders(order._id).catch(console.error);
    }
  } catch (err) {
    console.error('Socket notification failed:', err.message);
  }

  res.status(200).json({
    success: true,
    message: `Order status updated to ${status}`,
    data: order
  });
});

// @desc    Where this seller delivers Self Delivery products (pincodes and/or whole states)
// @route   GET /api/sellers/self-delivery-area
// @access  Private (Approved Sellers only)
export const getSelfDeliveryArea = asyncHandler(async (req, res) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller) throw httpError(404, 'Seller profile not found');
  res.status(200).json({ success: true, data: selfDeliveryAreaView(seller) });
});

// @desc    Replace the Self Delivery area. At least one pincode or state; it cannot be emptied, so
//          Self Delivery products always keep somewhere they can be delivered.
// @route   PUT /api/sellers/self-delivery-area
// @access  Private (Approved Sellers only)
export const updateSelfDeliveryArea = asyncHandler(async (req, res) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller) throw httpError(404, 'Seller profile not found');
  const area = parseSelfDeliveryArea(req.body || {});
  const updated = await Seller.findOneAndUpdate({ _id: seller._id }, { $set: { selfDelivery: area } }, { returnDocument: 'after', runValidators: true });
  res.status(200).json({ success: true, message: 'Self Delivery area saved', data: selfDeliveryAreaView(updated) });
});

// @desc    Seller's FBB view: warehouse stock (read only), receipts with discrepancies, charges and what is owed
// @route   GET /api/sellers/fbb
export const getSellerFbb = asyncHandler(async (req, res) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller) throw httpError(404, 'Seller profile not found');
  const { sellerWarehouseView } = await import('../services/warehouse.service.js');
  const { fbbObligationSummary, listCharges, chargePreview } = await import('../services/fbbCharges.service.js');
  const [warehouse, obligation, charges, preview] = await Promise.all([sellerWarehouseView(seller._id), fbbObligationSummary(seller._id),
    listCharges({ sellerId: seller._id, page: Math.max(1, Number(req.query.page) || 1), limit: 50 }), chargePreview()]);
  const { outstandingPaise: _p, ...summary } = obligation;
  const { fbbSellableFor, fbbSellerEligible } = await import('../services/deliveryMethod.service.js');
  const { fbbApplicationApproved } = await import('../services/fbbSubscription.service.js');
  // Open to this seller only when the switches are on AND the seller is in the FBB pilot (or FBB is open to all).
  // A seller who has stock, receipts or charges keeps the view either way, so obligations stay visible.
  const eligible = fbbApplicationApproved(seller);
  const available = fbbSellableFor(seller) && eligible;
  const applicationStatus = seller.fbbRegistration?.applicationStatus || (fbbSellerEligible(seller) ? 'approved'
    : seller.defaultDeliveryMethod === 'fbb' ? (seller.fbbPilot?.changedAt ? 'rejected' : 'pending') : 'not_applied');
  // "Send stock" guide: where to ship (active warehouses) and each FBB product's progress
  // (waiting for stock → being checked → in warehouse / out of stock).
  const { default: Warehouse } = await import('../models/Warehouse.js');
  const { sellerShipments } = await import('../services/fbbShipment.service.js');
  const [fbbProducts, warehouses, shipments] = await Promise.all([
    Product.find({ sellerId: seller._id, deliveryMethod: 'fbb', isDeleted: { $ne: true } })
      .select('name images status isActive isDraft createdAt variants._id variants.name fbb.convertedAt').sort({ createdAt: -1 }).limit(200).lean(),
    Warehouse.find({ isActive: true }).select('name code phone address.line1 address.line2 address.city address.state address.pincode').sort({ name: 1 }).lean(),
    sellerShipments(seller._id),
  ]);
  // Units the seller says are on the way (shipments not yet counted by the warehouse), per product.
  const onTheWay = new Map();
  for (const sh of shipments.filter((x) => x.status === 'in_transit')) for (const l of sh.lines) onTheWay.set(String(l.productId), (onTheWay.get(String(l.productId)) || 0) + l.qty);
  const checking = new Set(warehouse.receipts.filter((r) => r.status === 'draft').flatMap((r) => r.lines.map((l) => String(l.productId))));
  const received = new Set(warehouse.receipts.filter((r) => r.status === 'posted').flatMap((r) => r.lines.map((l) => String(l.productId))));
  // Products on an open Bulkimart pickup (requested or scheduled, not collected yet).
  const pickupBooked = new Set(shipments.filter((x) => ['pickup_requested', 'pickup_scheduled'].includes(x.status)).flatMap((x) => x.lines.map((l) => String(l.productId))));
  const products = fbbProducts.map((p) => {
    const rows = warehouse.stock.filter((s) => String(s.productId) === String(p._id));
    const forSale = rows.reduce((n, s) => n + (s.sellable || 0), 0);
    const reserved = rows.reduce((n, s) => n + (s.reserved || 0), 0);
    const inTransit = onTheWay.get(String(p._id)) || 0;
    const stage = checking.has(String(p._id)) ? 'being_checked' : forSale > 0 ? 'on_sale' : inTransit > 0 ? 'on_the_way'
      : pickupBooked.has(String(p._id)) ? 'pickup_booked'
        : received.has(String(p._id)) || reserved > 0 ? 'out_of_stock' : 'waiting_for_stock';
    return { _id: p._id, name: p.name, image: p.images?.[0] || null, variants: (p.variants || []).map((v) => v.name).filter(Boolean),
      variantOptions: (p.variants || []).map((v) => ({ _id: v._id, name: v.name || 'Default' })),
      listing: p.isDraft ? 'draft' : p.status, isActive: p.isActive, addedAt: p.fbb?.convertedAt || p.createdAt, forSale, reserved, onTheWay: inTransit, stage };
  });
  const active = available || seller.defaultDeliveryMethod === 'fbb' || products.length > 0 || warehouse.stock.length > 0 || warehouse.receipts.length > 0 || charges.total > 0;
  // Bulkimart Pickup: packages, the seller's subscription, and the address the rider will collect from.
  const { sellerSubscriptionOverview } = await import('../services/fbbSubscription.service.js');
  const { pickupAddressFor, PICKUP_SLOTS, PICKUP_SLOT_LABELS } = await import('../services/fbbShipment.service.js');
  const subscription = await sellerSubscriptionOverview(seller);
  const address = pickupAddressFor(seller, { contactName: req.user?.name, contactPhone: req.user?.phone });
  const pickup = { ...subscription, applicationStatus, address: address.address, addressComplete: address.complete, addressMissing: address.missing,
    slots: PICKUP_SLOTS.map((value) => ({ value, label: PICKUP_SLOT_LABELS[value] })) };
  // programmeOpen: FBB is open platform-wide. `available` is also false while this store's own FBB application
  // is pending, so the seller apps show the "FBB is closed" notice only when the programme itself is closed.
  res.status(200).json({ success: true, data: { available, programmeOpen: fbbSellable(), active, applicationStatus, operationalAccess: Boolean(available && pickup.current?.state === 'active'), ...warehouse, products, warehouses, shipments, sellerName: seller.storeDetails?.name || seller.businessName, obligation: summary, charges, rates: preview, pickup } });
});

// @desc    Tell Bulkimart that FBB stock is on its way to a warehouse (information only; stock comes from the receipt)
// @route   POST /api/sellers/fbb/shipments  { idempotencyKey, warehouseId, lines: [{ productId, variantId, qty }], courier?, trackingNo?, invoiceNo?, expectedBy?, note? }
export const createSellerFbbShipment = asyncHandler(async (req, res) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller) throw httpError(404, 'Seller profile not found');
  const { createSellerShipment } = await import('../services/fbbShipment.service.js');
  const result = await createSellerShipment({ seller, input: req.body });
  res.status(result.alreadyRecorded ? 200 : 201).json({ success: true, message: result.alreadyRecorded ? 'Shipment already recorded' : 'Bulkimart has been told your stock is on the way', data: result.shipment });
});

// @desc    Cancel a shipment notice sent by mistake (only before the warehouse counts it)
// @route   POST /api/sellers/fbb/shipments/:id/cancel
export const cancelSellerFbbShipment = asyncHandler(async (req, res) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller) throw httpError(404, 'Seller profile not found');
  const { cancelSellerShipment } = await import('../services/fbbShipment.service.js');
  res.status(200).json({ success: true, message: 'Shipment cancelled', data: await cancelSellerShipment({ seller, shipmentId: req.params.id }) });
});

// @desc    Pay outstanding FBB charges in advance (Razorpay)
// @route   POST /api/sellers/fbb/payments  { amount }
export const startSellerFbbPayment = asyncHandler(async (req, res) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller) throw httpError(404, 'Seller profile not found');
  const { startFbbObligationPayment } = await import('../services/fbbCharges.service.js');
  res.status(200).json({ success: true, data: await startFbbObligationPayment({ seller, userId: req.user._id, amount: req.body?.amount }) });
});

// @desc    Verify an FBB charge payment returned by Razorpay Checkout
// @route   POST /api/sellers/fbb/payments/verify
export const verifySellerFbbPayment = asyncHandler(async (req, res) => {
  const { orderId, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  const payment = mongoose.isValidObjectId(orderId) && await Payment.findOne({ _id: orderId, userId: req.user._id, fbbObligationSellerId: { $exists: true } });
  if (!payment || payment.gateway?.orderId !== razorpay_order_id) throw httpError(404, 'FBB payment not found');
  const { verifyRazorpayPaymentSignature, getRazorpayPaymentStatus } = await import('../services/razorpay.service.js');
  if (!verifyRazorpayPaymentSignature({ orderId: razorpay_order_id, paymentId: razorpay_payment_id, signature: razorpay_signature })) throw httpError(401, 'Payment verification failed');
  const live = await getRazorpayPaymentStatus({ orderId: razorpay_order_id, paymentId: razorpay_payment_id });
  if (live.orderId !== razorpay_order_id || live.paymentId !== razorpay_payment_id) throw httpError(400, 'Payment association mismatch');
  const { settleFbbObligationPayment } = await import('../services/fbbCharges.service.js');
  res.status(200).json({ success: true, data: await settleFbbObligationPayment({ payment, state: live.state, gatewayOrderId: live.orderId, gatewayPaymentId: live.paymentId, amountPaise: live.amountPaise, currency: live.currency }) });
});

// @desc    Buyer questions asked on this seller's own products
// @route   GET /api/sellers/faqs
// @access  Private (Approved Sellers only)
export const getSellerFaqs = asyncHandler(async (req, res) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller) {
    res.status(404);
    throw new Error('Seller profile not found');
  }

  const rows = await Product.aggregate([
    { $match: { sellerId: seller._id, 'faqs.0': { $exists: true } } },
    { $unwind: '$faqs' },
    { $project: {
      _id: '$faqs._id',
      productId: '$_id',
      productName: '$name',
      userName: '$faqs.userName',
      question: '$faqs.question',
      answer: '$faqs.answer',
      status: '$faqs.status',
      createdAt: '$faqs.createdAt',
      answeredAt: '$faqs.answeredAt',
    } },
    { $sort: { createdAt: -1 } },
  ]);

  res.status(200).json({ success: true, data: { faqs: rows } });
});

// @desc    Seller answers a buyer's question on their own product
// @route   PATCH /api/sellers/faqs/:faqId/answer
// @access  Private (Approved Sellers only)
export const answerSellerFaq = asyncHandler(async (req, res) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller) {
    res.status(404);
    throw new Error('Seller profile not found');
  }

  const answer = String(req.body.answer || '').trim();
  if (!answer) {
    res.status(400);
    throw new Error('Please type an answer');
  }

  // Scoped to this seller's own products — matching a faqId that lives on
  // someone else's listing must fail exactly like a non-existent one.
  const product = await Product.findOne({ sellerId: seller._id, 'faqs._id': req.params.faqId });
  if (!product) {
    res.status(404);
    throw new Error('Question not found');
  }

  const answeredAt = new Date();

  // A targeted update, not `product.save()` — answering a question never
  // touches this product's own pricing/variants, so it must not be able to
  // fail on, or rewrite, unrelated fields via the pre-validate hook.
  await Product.updateOne(
    { _id: product._id, 'faqs._id': req.params.faqId },
    {
      $set: {
        'faqs.$.answer': answer,
        'faqs.$.answeredBy': seller.storeDetails?.name || '',
        'faqs.$.status': 'answered',
        'faqs.$.answeredAt': answeredAt,
      },
    }
  );

  res.status(200).json({ success: true, message: 'Answer submitted' });
});


// @desc    Before cancelling an accepted order: how many cancellations are counted and whether a penalty applies
// @route   GET /api/sellers/cancel-standing
// @access  Private (Approved Sellers only)
export const getSellerCancelStanding = asyncHandler(async (req, res) => {
  const seller = req.seller || await Seller.findOne({ userId: req.user._id });
  if (!seller) throw httpError(404, 'Seller profile not found');
  res.status(200).json({ success: true, data: await sellerCancelStanding(seller._id) });
});
