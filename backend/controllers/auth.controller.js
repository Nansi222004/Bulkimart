import User from "../models/User.js";
import Admin from "../models/Admin.js";
import Seller from "../models/Seller.js";
import DeliveryPartner from "../models/DeliveryPartner.js";
import { resolveLoginSession } from "../services/loginSession.service.js";
import { asyncHandler } from "../middlewares/error.middleware.js";
import { httpError } from "../utils/response.js";
import { sendLoginOtp, verifyLoginOtp } from "../services/reviewLogin.service.js";
import { revokeSessionToken } from "../services/sessionRevocation.service.js";
import { signSessionToken, verifySessionToken } from "../config/jwt.js";
import { createAdminSession, revokeAdminSession, writeAudit, requestMeta } from "../services/adminSecurity.service.js";
import { getSecurityConfig, sendAdminSecurityAlert } from "../services/adminSecurityAlert.service.js";
import { accessSummary } from "../services/adminRbac.service.js";
import { checkPasswordLink, completePasswordLink } from "../services/adminStaff.service.js";
import { isMockIntegrationEnabled } from "../config/runtime.js";
import { normalizePhone, phoneLookupCandidates } from "../utils/phone.js";
import { recordFunnelEvent } from "../services/funnelTracking.service.js";

const findUserByPhone = async (rawPhone) => {
  const phone = normalizePhone(rawPhone);
  if (!phone) return { phone: '', user: null };

  // Canonical records take the indexed exact-match path. Only databases with
  // legacy formatted values pay for the compatibility lookup.
  let user = await User.findOne({ phone });
  if (!user) {
    const legacy = phoneLookupCandidates(rawPhone).filter((candidate) => candidate !== phone);
    if (legacy.length) user = await User.findOne({ phone: { $in: legacy } });
  }
  return { phone, user };
};

const hasCustomerAccount = (user) => user?.roles?.includes('buyer') && user.customerRegistered !== false;

const checkCustomerEntry = (user, isLogin) => {
  if (user && !user.isActive) throw httpError(403, 'Access denied — user account is deactivated');
  if (user && (!Array.isArray(user.roles) || !user.roles.length || user.roles.some(role => !['buyer', 'seller', 'delivery'].includes(role)))) {
    throw httpError(403, 'Account has no supported login role. Please contact support.');
  }
  if (isLogin === true && !hasCustomerAccount(user)) {
    throw httpError(404, 'Mobile number not registered as a customer. Please register your account first.', { code: 'NOT_REGISTERED' });
  }
  // Older delivery signups automatically received the buyer role. Let those
  // identities complete customer registration once without duplicating them.
  const legacyDelivery = user && user.customerRegistered === undefined && (user.deliveryPartnerId || user.roles.includes('delivery'));
  if (isLogin === false && hasCustomerAccount(user) && !legacyDelivery) {
    throw httpError(400, 'Mobile number is already registered. Please sign in instead.', { code: 'ALREADY_REGISTERED' });
  }
};

/**
 * `role`, when given, is a claim the caller has already verified at THIS
 * exact moment (e.g. verifySellerOTP only reaches this call after confirming
 * an approved Seller record) — never a value handed straight through from
 * request input. It rides in the JWT so later requests (e.g. creating a
 * support ticket) can trust "this session authenticated as a seller"
 * without re-deriving it from a client-supplied hint. Each entry point verifies
 * membership for its own portal.
 */
const generateToken = (id, type, role, extra = {}) => {
  return signSessionToken({ id, type, ...(role ? { role } : {}), ...extra });
};

/** Public, non-secret OTP parameters the apps use for their input and timers. */
const otpMeta = ({ otpLength, expiresIn, resendAfter }) => ({ otpLength, expiresIn, resendAfter });

/** A failed OTP check: 400 with OTP_INVALID / OTP_EXPIRED / OTP_NOT_FOUND / OTP_ATTEMPTS_EXCEEDED. */
const otpFailure = (verification) =>
  httpError(400, verification.message || 'Invalid OTP verification', verification.code ? { code: verification.code } : undefined);

/**
 * The profile the app is allowed to hold.
 *
 * Hand-picking fields here used to omit `addresses`, so a shopper with a saved
 * address still hit "a delivery address is required" at checkout — the client
 * had simply never been told about it. Everything the app needs now comes from
 * this one function; only the wallet ledger is withheld (it can be long, and
 * has its own endpoint).
 */
// Referral & Earn: loaded only when a code is sent, so signing in never depends on the referral and wallet modules.
const attachReferral = async (input) => (await import('../services/referral.service.js')).attachReferral(input);

export const publicUser = (user) => ({
  _id: user._id,
  phone: user.phone,
  name: user.name,
  email: user.email,
  avatar: user.avatar,
  roles: user.roles,
  addresses: user.addresses || [],
  walletBalance: user.wallet?.balance ?? 0,
  isActive: user.isActive,
  createdAt: user.createdAt,
});

// @desc    Send OTP to phone
// @route   POST /api/auth/send-otp
// @access  Public
export const requestOTP = asyncHandler(async (req, res) => {
  const { isLogin } = req.body;
  const { phone, user: existingUser } = await findUserByPhone(req.body.phone);
  if (!phone) {
    res.status(400);
    throw new Error("Please provide a valid phone number");
  }

  checkCustomerEntry(existingUser, isLogin);

  const result = await sendLoginOtp(phone, { appHash: req.body.appHash, app: 'user' });
  if (isLogin === false) void recordFunnelEvent({ app: 'customer', event: 'otp_requested' });

  if (isMockIntegrationEnabled('OTP_MODE')) {
    return res.status(200).json({
      success: true,
      message: "OTP sent (mock mode)",
      otp: result.otp,
      ...otpMeta(result),
    });
  }

  res.status(200).json({
    success: true,
    message: "OTP sent successfully",
    ...otpMeta(result),
  });
});

// @desc    Verify OTP and authenticate
// @route   POST /api/auth/verify-otp
// @access  Public
export const verifyAndLogin = asyncHandler(async (req, res) => {
  const { otp, isLogin, name, email } = req.body;
  const normalized = normalizePhone(req.body.phone);

  if (!normalized || !otp) {
    res.status(400);
    throw new Error("Please provide phone and OTP");
  }

  const verification = await verifyLoginOtp(normalized, otp, 'user');
  if (!verification.valid) throw otpFailure(verification);

  // Find or Create User
  const { phone, user: foundUser } = await findUserByPhone(req.body.phone);
  let user = foundUser;
  let isNewUser = false;

  checkCustomerEntry(user, isLogin);

  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!user) {
    user = await User.create({
      phone,
      name: (name || "").trim(),
      // A sparse unique index ignores an absent field, but an empty string is
      // a real duplicate value. Phone-only registration must omit email.
      ...(normalizedEmail ? { email: normalizedEmail } : {}),
      roles: ["buyer"],
      customerRegistered: true,
      wallet: { balance: 0, transactions: [] }
    });
    isNewUser = true;
  } else if (isLogin === false) {
    // OTP has been verified. Extend this identity while retaining its delivery
    // profile, wallet and other memberships. Concurrent signups cannot overwrite
    // an already completed customer registration.
    user = await User.findOneAndUpdate(
      { _id: user._id, customerRegistered: { $ne: true } },
      {
        $set: {
          customerRegistered: true,
          ...(typeof name === 'string' && name.trim() ? { name: name.trim() } : {}),
          ...(normalizedEmail ? { email: normalizedEmail } : {}),
        },
        $addToSet: { roles: 'buyer' },
      },
      { new: true, runValidators: true },
    );
    if (!user) throw httpError(400, 'Mobile number is already registered. Please sign in instead.', { code: 'ALREADY_REGISTERED' });
    isNewUser = true;
  }

  if (!user.isActive) {
    res.status(403);
    throw new Error("Access denied — user account is deactivated");
  }

  // Referral & Earn: a new customer may have entered a friend's code. A bad code never stops signup.
  const referral = isNewUser && req.body.referralCode
    ? await attachReferral({ programme: 'customer', refereeUserId: user._id, code: req.body.referralCode, deviceId: req.body.deviceId || req.headers['x-device-id'] })
    : undefined;

  const session = await resolveLoginSession(user, 'buyer');
  if (isNewUser) void recordFunnelEvent({ app: 'customer', event: 'registered', actorId: user._id });
  const token = generateToken(user._id, "user", session.sessionRole);

  res.status(200).json({
    success: true,
    isNewUser,
    ...(referral ? { referral } : {}),
    ...session,
    token,
    user: publicUser(user),
  });
});

/**
 * Seller entry point — User is the base identity — a seller account is
 * always an EXTENSION of an existing customer, never created fresh from
 * this screen. This is the opposite of `requestOTP`/`verifyAndLogin` above
 * (which auto-create a User on a new phone — correct for the customer app,
 * where "enter phone → OTP" IS registration). Mirrors the existing
 * — any registered phone qualifies here, since becoming a seller is
 * something an existing buyer does for the FIRST time, not something that
 * requires already holding the seller role.
 */

// @desc    Send OTP for seller entry — allows new sellers to register directly or existing sellers to sign in
// @route   POST /api/auth/seller/send-otp
// @access  Public
export const requestSellerOTP = asyncHandler(async (req, res) => {
  const { intent } = req.body;
  const sellerIntent = intent === 'register' ? 'register' : 'login';
  const { phone, user } = await findUserByPhone(req.body.phone);
  if (!phone) {
    res.status(400);
    throw new Error("Please provide a valid phone number");
  }

  if (!user) {
    if (sellerIntent === 'register') {
      // New user registering a store — allow OTP to be sent directly so they can onboard immediately.
    } else {
      throw httpError(
        404,
        "No seller account found with this mobile number. Please choose 'Register Store' to begin onboarding.",
        { code: "NOT_A_MEMBER" }
      );
    }
  }

  let seller = null;
  if (user) {
    seller = await Seller.findOne({ userId: user._id }).select('status onboardingStep').lean();
    if (sellerIntent === 'register' && seller) {
      throw httpError(409, 'A seller profile already exists for this mobile number. Sign in to continue that application or open the seller dashboard.', {
        code: 'SELLER_EXISTS', sellerStatus: seller.status,
      });
    }
    if (sellerIntent === 'login' && !seller) {
      throw httpError(404, 'No seller profile is linked to this mobile number. Choose Register Store to begin onboarding.', {
        code: 'SELLER_NOT_FOUND',
      });
    }
  }

  const result = await sendLoginOtp(phone, { appHash: req.body.appHash, app: 'seller' });
  if (sellerIntent === 'register') void recordFunnelEvent({ app: 'seller', event: 'otp_requested' });

  if (isMockIntegrationEnabled('OTP_MODE')) {
    return res.status(200).json({
      success: true,
      message: "OTP sent (mock mode)",
      otp: result.otp,
      ...otpMeta(result),
    });
  }

  res.status(200).json({
    success: true,
    message: "OTP sent successfully",
    ...otpMeta(result),
    sellerState: seller ? { exists: true, status: seller.status, onboardingStep: seller.onboardingStep } : { exists: false },
  });
});

// @desc    Verify OTP for seller entry — authenticates existing sellers or creates account for new store registration
// @route   POST /api/auth/seller/verify-otp
// @access  Public
export const verifySellerOTP = asyncHandler(async (req, res) => {
  const { otp, intent } = req.body;
  const sellerIntent = intent === 'register' ? 'register' : 'login';
  const normalized = normalizePhone(req.body.phone);

  if (!normalized || !otp) {
    res.status(400);
    throw new Error("Please provide phone and OTP");
  }

  const { phone, user: foundUser } = await findUserByPhone(req.body.phone);
  let user = foundUser;

  if (!user && sellerIntent !== 'register') {
    throw httpError(
      404,
      "No seller account found with this mobile number. Please choose 'Register Store' to begin onboarding.",
      { code: "SELLER_NOT_FOUND" }
    );
  }

  const verification = await verifyLoginOtp(phone, otp, 'seller');
  if (!verification.valid) throw otpFailure(verification);

  if (user && !user.isActive) {
    res.status(403);
    throw new Error("Access denied — user account is deactivated");
  }

  const seller = user
    ? await Seller.findOne({ userId: user._id }).select('status onboardingStep').lean()
    : null;
  if (sellerIntent === 'register' && seller) {
    throw httpError(409, 'A seller profile already exists for this mobile number. Sign in to continue.', {
      code: 'SELLER_EXISTS', sellerStatus: seller.status,
    });
  }
  if (sellerIntent === 'login' && !seller) {
    throw httpError(404, 'No seller profile is linked to this mobile number. Choose Register Store to begin onboarding.', {
      code: 'SELLER_NOT_FOUND',
    });
  }

  if (!user) {
    // Automatically create user account for a new seller registering their store.
    // Do NOT grant 'seller' role yet — admin approval grants ROLE.SELLER.
    user = await User.create({
      phone,
      roles: ["buyer"],
      customerRegistered: false,
      wallet: { balance: 0, transactions: [] }
    });
  }

  // Referral & Earn: a new seller may have entered a seller friend's code. A bad code never stops registration.
  const referral = sellerIntent === 'register' && !seller && req.body.referralCode
    ? await attachReferral({ programme: 'seller', refereeUserId: user._id, code: req.body.referralCode, deviceId: req.body.deviceId || req.headers['x-device-id'] })
    : undefined;
  if (sellerIntent === 'register' && !seller) void recordFunnelEvent({ app: 'seller', event: 'registered', actorId: user._id });

  // "seller" here means "authenticated through the seller entry point" —
  // not yet proof of an *approved* Seller record.
  const token = generateToken(user._id, "user", "seller");

  res.status(200).json({
    success: true,
    ...(referral ? { referral } : {}),
    token,
    sessionRole: 'seller',
    user: publicUser(user),
    sellerState: seller ? { exists: true, status: seller.status, onboardingStep: seller.onboardingStep } : { exists: false },
  });
});

// Login must not silently create a Delivery profile. Registration remains explicit.
const deliveryEntry = async (req, verify) => {
  const intent = req.body.intent;
  if (!['login', 'register'].includes(intent)) throw httpError(400, 'Choose login or register.');
  const { phone, user } = await findUserByPhone(req.body.phone);
  if (!phone) throw httpError(400, 'Please provide a valid phone number');
  if (user && !user.isActive) throw httpError(403, 'Access denied — user account is deactivated');
  const partner = user ? await DeliveryPartner.findOne({ userId: user._id }) : null;
  if (intent === 'login' && !partner) throw httpError(404, 'No delivery profile found. Choose Register to apply.');
  if (intent === 'register' && partner) throw httpError(409, 'A delivery profile already exists. Choose Sign In.');
  if (user && (!Array.isArray(user.roles) || !user.roles.length || user.roles.some(role => !['buyer', 'seller', 'delivery'].includes(role)))) {
    throw httpError(403, 'Account has no supported login role. Please contact support.');
  }
  if (verify) {
    if (!req.body.otp) throw httpError(400, 'Please provide phone and OTP');
    const result = await verifyLoginOtp(phone, req.body.otp, 'delivery');
    if (!result.valid) throw otpFailure(result);
  }
  return { phone, user, partner };
};

export const requestDeliveryOTP = asyncHandler(async (req, res) => {
  const { phone } = await deliveryEntry(req, false);
  const result = await sendLoginOtp(phone, { appHash: req.body.appHash, app: 'delivery' });
  if (req.body.intent === 'register') void recordFunnelEvent({ app: 'rider', event: 'otp_requested' });
  res.json({ success: true, message: 'OTP sent successfully', ...otpMeta(result), ...(isMockIntegrationEnabled('OTP_MODE') ? { otp: result.otp } : {}) });
});

export const verifyDeliveryOTP = asyncHandler(async (req, res) => {
  const entry = await deliveryEntry(req, true);
  const user = entry.user || await User.create({ phone: entry.phone, roles: ['buyer'], customerRegistered: false, wallet: { balance: 0, transactions: [] } });
  let referral;
  if (!entry.partner) {
    // Explicit registration creates only an incomplete application, never approval.
    const partner = await DeliveryPartner.findOneAndUpdate({ userId: user._id },
      { $setOnInsert: { status: 'incomplete', onboardingStep: 1 } }, { upsert: true, new: true, setDefaultsOnInsert: true });
    await User.updateOne({ _id: user._id }, { $set: { deliveryPartnerId: partner._id } });
    void recordFunnelEvent({ app: 'rider', event: 'registered', actorId: partner._id });
    // Referral & Earn: a new rider may have entered a rider friend's code. A bad code never stops registration.
    if (req.body.referralCode) referral = await attachReferral({ programme: 'rider', refereeUserId: user._id, refereePartnerId: partner._id, code: req.body.referralCode, deviceId: req.body.deviceId || req.headers['x-device-id'] });
  }
  const session = await resolveLoginSession(user, 'delivery');
  res.json({ success: true, token: generateToken(user._id, 'user', session.sessionRole), user: publicUser(user), ...session, ...(referral ? { referral } : {}) });
});

// Existing dual-role people may intentionally shop; the server verifies buyer
// membership instead of accepting an arbitrary role supplied by the browser.
export const customerSession = asyncHandler(async (req, res) => {
  if (req.userType !== 'user') throw httpError(403, 'A customer account is required.');
  const session = await resolveLoginSession(req.user, 'buyer');
  res.json({ success: true, token: generateToken(req.user._id, 'user', 'buyer'), user: publicUser(req.user), ...session });
});

// @desc    Admin login (email/password)
// @route   POST /api/auth/admin/login
// @access  Public
export const adminLogin = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalizedEmail || typeof password !== 'string' || !password) {
    res.status(400);
    throw new Error("Please provide email and password");
  }

  const admin = await Admin.findOne({ email: normalizedEmail });

  if (admin && (await admin.matchPassword(password))) {
    if (!admin.isActive) {
      // Keep public login failures non-enumerating. Operators can inspect the
      // account state through authorized administration channels.
      res.status(401);
      throw new Error("Invalid admin credentials");
    }

    const meta = requestMeta(req); const prevKnown = Array.isArray(admin.knownDevices) ? admin.knownDevices : []; const isNewDevice = Boolean(meta.device && prevKnown.length > 0 && !prevKnown.includes(meta.device)); admin.lastLogin = new Date(); admin.consecutiveFailedLogins = 0; if (meta.device && !prevKnown.includes(meta.device)) { admin.knownDevices = [...prevKnown, meta.device].slice(-20); }
    await admin.save();

    // RBAC Phase 0: the token carries the account's session epoch, and the sign-in is recorded as a session.
    const token = generateToken(admin._id, "admin", undefined, { se: Number(admin.sessionEpoch) || 0 });
    try {
      await createAdminSession({ admin, token, req });
      void writeAudit({ actorId: admin._id, actorRole: admin.role, category: 'auth', action: 'auth.login', outcome: 'success', status: 200, ...meta });
      if (isNewDevice) {
        void (async () => {
          try {
            const secCfg = await getSecurityConfig();
            if (!secCfg.loginAlertsEnabled || !secCfg.alertOnNewDevice) return;
            void writeAudit({ actorId: admin._id, actorRole: admin.role, category: 'security', action: 'security.new_device_login', outcome: 'success', status: 200, detail: `New browser/device sign-in: ${meta.device}`, ...meta });
            await sendAdminSecurityAlert({ to: admin.email, name: admin.name, subject: 'New browser or device sign-in on Bulkimart Admin', heading: 'New sign-in detected', intro: 'Your Bulkimart Admin account was just signed into from a browser or device we have not seen before.', rows: [['Device / Browser', meta.device || 'Unknown'], ['IP Address', meta.ip || 'Unknown'], ['Time (IST)', new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })]] });
          } catch (alertErr) {
            console.error('[ADMIN SECURITY ALERT] new-device alert error:', alertErr.message);
          }
        })();
      }
    } catch (error) {
      console.error('[ADMIN SESSION] could not record sign-in:', error.message);
    }

    res.status(200).json({
      success: true,
      token,
      admin: {
        _id: admin._id,
        name: admin.name,
        email: admin.email,
        role: admin.role,
        avatar: admin.avatar || null,
      },
      // RBAC Phase 1: what this account may open (the server checks every request regardless).
      access: await accessSummary(admin)
    });
  } else {
    // Failed sign-ins are recorded with the account when it exists (never the password or the typed email).
    void writeAudit({ ...(admin ? { actorId: admin._id, actorRole: admin.role } : {}), category: 'auth', action: 'auth.login_failed', outcome: 'failed', status: 401,
      detail: admin ? 'Wrong password' : 'Unknown account', ...requestMeta(req) });
    if (admin && typeof Admin.findByIdAndUpdate === 'function') {
      try {
        const failMeta = requestMeta(req);
        const updatedFail = await Admin.findByIdAndUpdate(admin._id, { $inc: { consecutiveFailedLogins: 1 }, $set: { lastFailedLoginAt: new Date() } }, { returnDocument: 'after' }).select('consecutiveFailedLogins lastFailedAlertAt email name role').lean();
        const secCfg = await getSecurityConfig();
        const cooldownMs = (Number(secCfg.alertCooldownMinutes) || 15) * 60000;
        const canAlert = !updatedFail?.lastFailedAlertAt || (Date.now() - new Date(updatedFail.lastFailedAlertAt).getTime() >= cooldownMs);
        if (secCfg.loginAlertsEnabled && updatedFail && updatedFail.consecutiveFailedLogins >= secCfg.failedLoginThreshold && canAlert) {
          await Admin.updateOne({ _id: admin._id }, { $set: { lastFailedAlertAt: new Date() } });
          void writeAudit({ actorId: admin._id, actorRole: admin.role, category: 'security', action: 'security.failed_login_alert', outcome: 'failed', status: 401, detail: `${updatedFail.consecutiveFailedLogins} consecutive failed login attempts`, ...failMeta });
          void sendAdminSecurityAlert({ to: admin.email, name: admin.name, subject: 'Multiple failed login attempts on your Bulkimart Admin account', heading: 'Failed sign-in alert', intro: `There have been ${updatedFail.consecutiveFailedLogins} consecutive failed sign-in attempts on your Bulkimart Admin account.`, rows: [['Attempts', String(updatedFail.consecutiveFailedLogins)], ['Device / Browser', failMeta.device || 'Unknown'], ['IP Address', failMeta.ip || 'Unknown'], ['Time (IST)', new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })]] });
        }
      } catch (alertErr) {
        console.error('[ADMIN SECURITY ALERT] failed-login tracking error:', alertErr.message);
      }
    }
    res.status(401);
    throw new Error("Invalid admin credentials");
  }
});

// @desc    Get currently logged in profile
// @route   GET /api/auth/me
// @access  Private
export const getMe = asyncHandler(async (req, res) => {
  if (!req.user) {
    res.status(404);
    throw new Error("Profile not found");
  }

  if (req.userType === 'admin') {
    return res.status(200).json({
      success: true,
      userType: 'admin',
      profile: req.user,
      access: await accessSummary(req.user)
    });
  }

  res.status(200).json({
    success: true,
    userType: 'user',
    ...(await resolveLoginSession(req.user, req.tokenRole)),
    profile: publicUser(req.user)
  });
});

// @desc    Logout user/seller and invalidate session
// @route   POST /api/auth/logout
// @access  Public
// Server-side logout: the presented session token is revoked, so a copy of it can no longer be used. Other devices
// and other accounts stay signed in. Always succeeds (idempotent); an absent or invalid token has nothing to revoke.
export const logout = asyncHandler(async (req, res) => {
  // Same Bearer syntax protect() accepts.
  const bearer = typeof req.headers.authorization === 'string' && /^Bearer[\t ]+([^\s,]+)[\t ]*$/i.exec(req.headers.authorization);
  const result = bearer ? await revokeSessionToken(bearer[1]) : { revoked: false };
  // An admin session is also closed in the session list (login history keeps it).
  if (bearer) {
    try {
      const decoded = verifySessionToken(bearer[1]);
      if (decoded?.type === 'admin' && decoded.jti) await revokeAdminSession({ sessionId: decoded.jti, by: decoded.id, reason: 'logout' });
    } catch { /* an invalid token has no session to close */ }
  }
  res.status(200).json({
    success: true,
    data: { sessionRevoked: result.revoked },
    message: "Logged out successfully"
  });
});


// @desc    Check an emailed admin set-password link (RBAC Phase 1)
// @route   POST /api/auth/admin/password-link/check
// @access  Public (the one-time token is the proof)
export const checkAdminPasswordLink = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await checkPasswordLink(req.body?.token) });
});

// @desc    Choose a password through an emailed admin set-password link (RBAC Phase 1)
// @route   POST /api/auth/admin/password-link
// @access  Public (the one-time token is the proof). Ends every existing session of the account.
export const completeAdminPasswordLink = asyncHandler(async (req, res) => {
  await completePasswordLink({ token: req.body?.token, password: req.body?.password, meta: requestMeta(req) });
  res.status(200).json({ success: true, message: 'Password saved. Sign in with your email and new password.' });
});
