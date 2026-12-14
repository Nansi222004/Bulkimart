import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, httpError } from '../utils/response.js';
import User from '../models/User.js';
import { buildScopedMongoFilter } from '../services/recordAccess.service.js';
import { CUSTOMER_RATING_TAGS, customerRiderRatings, rateCustomer } from '../services/customerRating.service.js';

// POST /api/delivery/customer-ratings { kind: 'order'|'parcel', id, rating, tags?, note? } — the rider rates the customer.
export const rateCustomerByRider = asyncHandler(async (req, res) => {
  const rating = await rateCustomer(req.partner._id, req.body || {});
  return ok(res, rating, 'Thanks. Your rating is private and helps us keep riders safe.');
});

// GET /api/delivery/customer-ratings/tags — the quick reasons the rider can tick.
export const customerRatingTags = asyncHandler(async (_req, res) => ok(res, Object.entries(CUSTOMER_RATING_TAGS).map(([key, label]) => ({ key, label }))));

// GET /api/admin/users/:id/rider-ratings — admin: how riders rated this customer.
export const adminCustomerRiderRatings = asyncHandler(async (req, res) => {
  if (!/^[a-f\d]{24}$/i.test(String(req.params.id))) throw httpError(400, 'Invalid customer');
  // Same record scope as the customer list: staff see only customers they are allowed to see.
  const { filter } = await buildScopedMongoFilter(req, 'customers', { _id: req.params.id });
  if (!(await User.exists(filter))) throw httpError(404, 'Customer not found');
  return ok(res, await customerRiderRatings(req.params.id));
});
