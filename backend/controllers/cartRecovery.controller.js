import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok } from '../utils/response.js';
import { httpError } from '../utils/response.js';
import CartReminderSetting from '../models/CartReminderSetting.js';
import {
  listAbandonedCarts, abandonedCartDetail, cartRecoveryStats, sendCartReminders, abandonedCartUserIds,
  getCartReminderSetting, validateCartReminderSetting,
} from '../services/cartRecovery.service.js';
import { assertRecordAccess, getRecordScopeContext } from '../services/recordAccess.service.js';
import { maskPayloadForRequest } from '../services/masking.service.js';

const filtersFrom = (src = {}) => ({
  inactiveHours: src.inactiveHours, channel: src.channel || undefined, minValue: src.minValue,
  reminded: ['yes', 'no'].includes(src.reminded) ? src.reminded : undefined, q: src.q,
});

// GET /api/admin/abandoned-carts?inactiveHours&channel&minValue&reminded&q&page&limit
export const listAbandonedCartsAdmin = asyncHandler(async (req, res) => {
  const customerScope = await getRecordScopeContext(req, 'customers');
  if (customerScope.scope === 'none' || (customerScope.scope !== 'all' && !customerScope.allowedIds?.length)) {
    return ok(res, { rows: [], totals: { customers: 0, value: 0, items: 0 }, page: 1, limit: 20, totalPages: 1 });
  }
  const allowedUserIds = customerScope.scope === 'all' ? undefined : customerScope.allowedIds;
  const data = await listAbandonedCarts({ ...filtersFrom(req.query), allowedUserIds, page: req.query.page, limit: req.query.limit });
  return ok(res, {
    ...data,
    rows: await maskPayloadForRequest(req, 'customers', data.rows || []),
  });
});

// GET /api/admin/abandoned-carts/stats?inactiveHours
export const abandonedCartStatsAdmin = asyncHandler(async (req, res) => {
  const customerScope = await getRecordScopeContext(req, 'customers');
  if (customerScope.scope === 'none' || (customerScope.scope !== 'all' && !customerScope.allowedIds?.length)) {
    return ok(res, { waiting: { customers: 0, value: 0 }, lastDays: 30, reminders: 0, recovered: 0, recoveredValue: 0, recoveryRate: 0 });
  }
  const allowedUserIds = customerScope.scope === 'all' ? undefined : customerScope.allowedIds;
  return ok(res, await cartRecoveryStats({ inactiveHours: req.query.inactiveHours, allowedUserIds }));
});

// GET /api/admin/abandoned-carts/:userId -> cart items, add/remove history, reminders, recent orders
export const abandonedCartDetailAdmin = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'customers', req.params.userId);
  const data = await abandonedCartDetail(req.params.userId);
  return ok(res, { ...data, customer: await maskPayloadForRequest(req, 'customers', data.customer) });
});

// POST /api/admin/abandoned-carts/remind { userIds:[...] | filters:{...}, title?, message? }
export const remindAbandonedCartsAdmin = asyncHandler(async (req, res) => {
  const customerScope = await getRecordScopeContext(req, 'customers');
  if (customerScope.scope === 'none') throw httpError(403, 'You do not have access to customer records');
  const allowedUserIds = customerScope.scope === 'all' ? undefined : customerScope.allowedIds;
  const body = req.body || {};
  let userIds = Array.isArray(body.userIds) ? body.userIds : [];
  if (userIds.length && allowedUserIds) {
    const allowedSet = new Set(allowedUserIds.map(String));
    for (const uid of userIds) if (!allowedSet.has(String(uid))) throw httpError(403, 'One or more selected customers are outside your assigned scope');
  }
  if (!userIds.length && body.filters && typeof body.filters === 'object') {
    userIds = await abandonedCartUserIds({ ...filtersFrom(body.filters), allowedUserIds });
  }
  if (!userIds.length) throw httpError(400, 'No customers to remind');
  const result = await sendCartReminders({ userIds, title: body.title, message: body.message, source: 'admin', adminId: req.user?._id });
  const skipped = result.skipped.length;
  return ok(res, result, `${result.sent} reminder${result.sent === 1 ? '' : 's'} sent${skipped ? ` · ${skipped} skipped` : ''}`);
});

// GET / POST /api/admin/abandoned-carts/settings
export const getCartReminderSettingAdmin = asyncHandler(async (_req, res) => ok(res, await getCartReminderSetting()));
export const setCartReminderSettingAdmin = asyncHandler(async (req, res) => {
  const values = validateCartReminderSetting(req.body);
  await CartReminderSetting.updateMany({ isActive: true }, { $set: { isActive: false } });
  await CartReminderSetting.create({ ...values, isActive: true, updatedBy: req.user?._id });
  return ok(res, await getCartReminderSetting(), 'Reminder settings saved');
});
