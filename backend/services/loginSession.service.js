import DeliveryPartner from '../models/DeliveryPartner.js';
import Seller from '../models/Seller.js';
import { httpError } from '../utils/response.js';
import { VENDOR_STATUSES } from '../constants/enums.js';

// Membership comes from live records, never from a role selected in the browser.
export async function resolveLoginSession(user, claimedRole) {
  if (!Array.isArray(user.roles) || !user.roles.length || user.roles.some(role => !['buyer', 'seller', 'shg', 'delivery'].includes(role))) {
    throw httpError(403, 'Account has no supported login role. Please contact support.');
  }
  const role = claimedRole || (user.roles.includes('delivery') ? 'delivery' : user.roles.includes('buyer') ? 'buyer' : null);
  if (role === 'delivery') {
    const partner = await DeliveryPartner.findOne({ userId: user._id });
    if (!partner || !VENDOR_STATUSES.includes(partner.status) || (partner.status === 'approved' && !user.roles.includes('delivery'))) {
      throw httpError(403, 'Delivery membership could not be verified. Please sign in again or contact support.');
    }
    return { sessionRole: role, dashboard: '/delivery/dashboard', deliveryState: { status: partner.status, onboardingStep: partner.onboardingStep } };
  }
  if (role === 'seller') {
    const seller = await Seller.findOne({ userId: user._id }).select('status onboardingStep').lean();
    if (seller && (!VENDOR_STATUSES.includes(seller.status) || (seller.status === 'approved' && !user.roles.includes('seller')))) {
      throw httpError(403, 'Seller membership could not be verified. Please sign in again or contact support.');
    }
    return { sessionRole: 'seller', dashboard: '/seller' };
  }
  if (role !== 'buyer' || !user.roles.includes('buyer') || user.customerRegistered === false) {
    throw httpError(403, 'Account role is not authorized for this session. Please sign in again.');
  }
  return { sessionRole: role, dashboard: '/' };
}
