import User from '../models/User.js';
import Order from '../models/Order.js';
import Seller from '../models/Seller.js';

/**
 * Who counts as a customer in admin (Customers list, its filters, dashboard and consumer counts, reports).
 *
 * One phone number is one account; the seller and rider apps add their own profile to it, and every seller or
 * rider account also carries the buyer role. So the buyer role alone does not mean "shops with us". An account
 * that also sells or delivers counts as a customer only when it signed up in the customer app
 * (customerRegistered === true) or has placed at least one order. Plain buyer accounts count as before.
 */
export const OTHER_ROLES = ['delivery', 'seller'];

export async function customerAudienceFilter() {
  const mixed = await User.find({ $and: [{ roles: 'buyer' }, { roles: { $in: OTHER_ROLES } }], customerRegistered: { $ne: false } })
    .select('_id customerRegistered').lean();
  const signedUp = mixed.filter((u) => u.customerRegistered === true).map((u) => u._id);
  const others = mixed.filter((u) => u.customerRegistered !== true).map((u) => u._id);
  const shoppers = others.length ? await Order.distinct('userId', { userId: { $in: others } }) : [];
  return {
    roles: 'buyer',
    customerRegistered: { $ne: false },
    $or: [{ roles: { $nin: OTHER_ROLES } }, { _id: { $in: [...signedUp, ...shoppers] } }],
  };
}

/** Adds `alsoRoles` (e.g. [{ role: 'seller', name: 'Ritik' }]) to listed customers that also sell or deliver. */
export async function tagOtherRoles(users) {
  const mixed = users.filter((u) => (u.roles || []).some((r) => OTHER_ROLES.includes(r)));
  if (!mixed.length) return users;
  const sellers = await Seller.find({ userId: { $in: mixed.map((u) => u._id) } }).select('userId storeDetails.name businessName').lean();
  const storeOf = new Map(sellers.map((s) => [String(s.userId), s.storeDetails?.name || s.businessName || '']));
  for (const u of mixed) {
    u.alsoRoles = (u.roles || []).filter((r) => OTHER_ROLES.includes(r))
      .map((role) => ({ role, ...(role === 'seller' && storeOf.get(String(u._id)) ? { name: storeOf.get(String(u._id)) } : {}) }));
  }
  return users;
}
