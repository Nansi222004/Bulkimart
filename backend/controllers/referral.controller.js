import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, httpError } from '../utils/response.js';
import {
  myReferrals, myReferral, myJoinedReferral, checkReferralCode, applyReferralCodeLater,
  programmeForAdmin, saveProgramme, listReferralsAdmin, referralForAdmin, listRewardsAdmin,
  overrideReferralBlock, cancelReferral, approveReward, rejectReward, reverseReward, sweepReferralsOnce,
} from '../services/referral.service.js';

/** The programme follows the app the person signed in to: customer app → customer, seller → seller, rider → rider. */
const PROGRAMME_FOR_ROLE = { buyer: 'customer', seller: 'seller', delivery: 'rider' };
const programmeOf = (req) => {
  const programme = PROGRAMME_FOR_ROLE[req.tokenRole || 'buyer'];
  if (!programme) throw httpError(403, 'Referrals are not available for this sign-in');
  return programme;
};

// ---------------------------------------------------------------- people (/api/referrals)
// GET /me → code, share links, what can be earned, my referrals and totals
export const getMyReferrals = asyncHandler(async (req, res) => ok(res, await myReferrals({ programme: programmeOf(req), userId: req.user._id, page: req.query.page, limit: req.query.limit })));

// GET /me/:id → one referral with its step timeline
export const getMyReferral = asyncHandler(async (req, res) => ok(res, await myReferral({ userId: req.user._id, referralId: req.params.id })));

// GET /joined → the code this account joined with (registration screens)
export const getJoinedReferral = asyncHandler(async (req, res) => ok(res, await myJoinedReferral({ programme: programmeOf(req), userId: req.user._id })));

// GET /check?code=&programme= (public, rate limited) → { valid, referrerName? , message? }
export const checkCode = asyncHandler(async (req, res) => {
  const programme = String(req.query.programme || 'customer');
  return ok(res, await checkReferralCode({ programme, code: req.query.code, userId: req.user?._id }));
});

// POST /apply { code, deviceId } → seller / rider who skipped the code at signup
export const applyCode = asyncHandler(async (req, res) => {
  const programme = programmeOf(req);
  const result = await applyReferralCodeLater({ programme, userId: req.user._id, code: req.body?.code, deviceId: req.body?.deviceId || req.headers['x-device-id'] });
  return ok(res, result, result.message);
});

// ---------------------------------------------------------------- admin (/api/admin/referrals, finance permission)
export const getProgrammeAdmin = asyncHandler(async (req, res) => ok(res, await programmeForAdmin(req.params.programme)));

export const saveProgrammeAdmin = asyncHandler(async (req, res) => {
  await saveProgramme(req.params.programme, req.body || {}, req.user._id, { note: req.body?.note });
  return ok(res, await programmeForAdmin(req.params.programme), 'Referral settings saved');
});

export const listReferralsAdminCtrl = asyncHandler(async (req, res) => ok(res, await listReferralsAdmin(req.query)));
export const getReferralAdmin = asyncHandler(async (req, res) => ok(res, await referralForAdmin(req.params.id)));
export const listRewardsAdminCtrl = asyncHandler(async (req, res) => ok(res, await listRewardsAdmin(req.query)));

export const overrideBlockAdmin = asyncHandler(async (req, res) =>
  ok(res, await overrideReferralBlock({ referralId: req.params.id, adminId: req.user._id, reason: req.body?.reason }), 'Referral released'));
export const cancelReferralAdmin = asyncHandler(async (req, res) =>
  ok(res, await cancelReferral({ referralId: req.params.id, adminId: req.user._id, reason: req.body?.reason }), 'Referral cancelled'));
export const approveRewardAdmin = asyncHandler(async (req, res) =>
  ok(res, await approveReward({ rewardId: req.params.id, adminId: req.user._id, note: req.body?.note }), 'Reward credited'));
export const rejectRewardAdmin = asyncHandler(async (req, res) =>
  ok(res, await rejectReward({ rewardId: req.params.id, adminId: req.user._id, reason: req.body?.reason }), 'Reward rejected'));
export const reverseRewardAdmin = asyncHandler(async (req, res) =>
  ok(res, await reverseReward({ rewardId: req.params.id, adminId: req.user._id, reason: req.body?.reason }), 'Reward reversed'));

// POST /refresh → bring every active referral up to date now (normally every few minutes)
export const refreshReferralsAdmin = asyncHandler(async (req, res) => ok(res, await sweepReferralsOnce({ force: true }), 'Referrals updated'));
