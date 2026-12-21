import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import AdminAuditLog from '../models/AdminAuditLog.js';
import {
  ADMIN_MODULES,
  LEGACY_BROAD_MODULES,
  explicitModulesFor,
  isSuperAdmin,
} from '../constants/adminPermissions.js';
import { canDo, effectiveAccess, isRoleAccount } from './adminRbac.service.js';
import { redactAuditValue } from './auditDiff.service.js';
import {
  maskAddressValue,
  maskEmailValue,
  maskPhoneValue,
  resolveMaskedFieldsForRequest,
} from './masking.service.js';
import { httpError } from '../utils/response.js';

const escapeRegex = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const VALID_CATEGORIES = ['request', 'auth', 'access', 'assignment', 'masking', 'approval', 'security'];
const VALID_SOURCES = ['domain', 'request', 'auth', 'security', 'access', 'approval', 'system'];
const VALID_OUTCOMES = ['success', 'denied', 'failed'];

export const allowedAuditModulesFor = async (admin) => {
  const allModules = Object.keys(ADMIN_MODULES).filter((m) => m !== 'self');
  if (isSuperAdmin(admin)) {
    return { isSuper: true, modules: allModules };
  }
  if (isRoleAccount(admin)) {
    const access = await effectiveAccess(admin);
    const modules = allModules.filter((m) => canDo(access, `${m}.view`));
    return { isSuper: false, modules };
  }
  // Legacy non-RBAC admin: explicit + legacy broad modules (excluding 'access' which is Super Admin only).
  const set = new Set([...explicitModulesFor(admin), ...LEGACY_BROAD_MODULES]);
  set.delete('self');
  set.delete('access');
  return { isSuper: false, modules: [...set].filter((m) => Boolean(ADMIN_MODULES[m])) };
};

const PHONE_KEY_RE = /^(phone|mobile|contactPhone|whatsapp|customerPhone|sellerPhone|riderPhone)$/i;
const EMAIL_KEY_RE = /^(email|contactEmail|customerEmail|sellerEmail)$/i;
const ADDR_KEY_RE = /^(address|line1|line2|addressLine1|shippingAddress|landmark)$/i;

const maskFlagsForModule = (maskedSet, moduleKey) => {
  if (!maskedSet || maskedSet.size === 0) {
    return { maskPhone: false, maskEmail: false, maskAddr: false };
  }
  if (moduleKey === 'customers') {
    return {
      maskPhone: maskedSet.has('customer_phone'),
      maskEmail: maskedSet.has('customer_email'),
      maskAddr: maskedSet.has('customer_address'),
    };
  }
  if (moduleKey === 'sellers') {
    return {
      maskPhone: maskedSet.has('seller_contact'),
      maskEmail: maskedSet.has('customer_email') || maskedSet.has('seller_contact'),
      maskAddr: maskedSet.has('customer_address'),
    };
  }
  if (moduleKey === 'delivery' || moduleKey === 'parcels') {
    return {
      maskPhone: maskedSet.has('delivery_contact'),
      maskEmail: maskedSet.has('customer_email') || maskedSet.has('delivery_contact'),
      maskAddr: maskedSet.has('customer_address'),
    };
  }
  return {
    maskPhone: maskedSet.has('customer_phone') || maskedSet.has('seller_contact') || maskedSet.has('delivery_contact'),
    maskEmail: maskedSet.has('customer_email'),
    maskAddr: maskedSet.has('customer_address'),
  };
};

const maskAuditSnapshot = (val, flags, depth = 0) => {
  if (val === null || val === undefined || depth > 5) return val;
  if (Array.isArray(val)) return val.map((item) => maskAuditSnapshot(item, flags, depth + 1));
  if (typeof val !== 'object') return val;

  const { maskPhone, maskEmail, maskAddr } = flags;
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (maskPhone && PHONE_KEY_RE.test(k) && typeof v === 'string') {
      out[k] = maskPhoneValue(v);
    } else if (maskEmail && EMAIL_KEY_RE.test(k) && typeof v === 'string') {
      out[k] = maskEmailValue(v);
    } else if (maskAddr && ADDR_KEY_RE.test(k)) {
      out[k] = maskAddressValue(v);
    } else {
      out[k] = maskAuditSnapshot(v, flags, depth + 1);
    }
  }
  return out;
};

const FREE_TEXT_EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const FREE_TEXT_PHONE_RE = /(?<!\w)(?:\+?\d{1,3}[\s-]?)?\d{10,12}(?!\w)/g;

const maskFreeTextPii = (text, { maskPhone, maskEmail }) => {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  if (maskEmail) out = out.replace(FREE_TEXT_EMAIL_RE, (m) => maskEmailValue(m));
  if (maskPhone) out = out.replace(FREE_TEXT_PHONE_RE, (m) => maskPhoneValue(m));
  return out;
};

export const sanitizeAuditEntry = (doc, maskedSet) => {
  if (!doc) return doc;
  const safe = { ...doc };
  const flags = maskFlagsForModule(maskedSet, safe.module);

  // Defense-in-depth redaction of before/after snapshots
  if (safe.before !== undefined) {
    const redactedBefore = redactAuditValue(safe.before);
    safe.before = (flags.maskPhone || flags.maskEmail || flags.maskAddr)
      ? maskAuditSnapshot(redactedBefore, flags)
      : redactedBefore;
  }
  if (safe.after !== undefined) {
    const redactedAfter = redactAuditValue(safe.after);
    safe.after = (flags.maskPhone || flags.maskEmail || flags.maskAddr)
      ? maskAuditSnapshot(redactedAfter, flags)
      : redactedAfter;
  }

  if (maskedSet?.size) {
    if (safe.actorId && typeof safe.actorId === 'object' && safe.actorId.email && maskedSet.has('customer_email')) {
      safe.actorId = { ...safe.actorId, email: maskEmailValue(safe.actorId.email) };
    }
    if (safe.targetAdminId && typeof safe.targetAdminId === 'object' && safe.targetAdminId.email && maskedSet.has('customer_email')) {
      safe.targetAdminId = { ...safe.targetAdminId, email: maskEmailValue(safe.targetAdminId.email) };
    }
    if (safe.recordName && typeof safe.recordName === 'string') {
      if (flags.maskEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safe.recordName.trim())) {
        safe.recordName = maskEmailValue(safe.recordName);
      } else if (flags.maskPhone && /^\+?\d[\d\s-]{6,}$/.test(safe.recordName.trim())) {
        safe.recordName = maskPhoneValue(safe.recordName);
      } else if (flags.maskPhone || flags.maskEmail) {
        safe.recordName = maskFreeTextPii(safe.recordName, flags);
      }
    }
    if (flags.maskPhone || flags.maskEmail) {
      if (safe.detail) safe.detail = maskFreeTextPii(safe.detail, flags);
      if (safe.reason) safe.reason = maskFreeTextPii(safe.reason, flags);
      if (safe.errorMessage) safe.errorMessage = maskFreeTextPii(safe.errorMessage, flags);
    }
  }

  return safe;
};

const isPhoneLikeQuery = (q) => /^\+?\d[\d\s-]{5,}$/.test(q) || /\d{6,}/.test(q.replace(/\D/g, ''));
const isEmailLikeQuery = (q) => /@/.test(q);

export const queryAuditLogs = async ({ req, query = {}, maxLimit = 100 }) => {
  const [{ isSuper, modules: allowedModules }, maskedSet] = await Promise.all([
    allowedAuditModulesFor(req.user),
    resolveMaskedFieldsForRequest(req),
  ]);

  const filter = {};
  const requestedModule = String(query.module || '').trim();
  if (requestedModule && requestedModule !== 'all') {
    if (!ADMIN_MODULES[requestedModule]) {
      throw httpError(400, `Unknown module: ${requestedModule}`);
    }
    if (!isSuper && !allowedModules.includes(requestedModule)) {
      throw httpError(403, `Forbidden — missing permission ${requestedModule}.view`);
    }
    filter.module = requestedModule;
  } else if (!isSuper) {
    if (allowedModules.length === 0) {
      return { rows: [], total: 0, page: 1, limit: 25, pages: 1 };
    }
    filter.module = { $in: allowedModules };
  }

  if (query.action) {
    const act = String(query.action).trim();
    if (act) filter.action = new RegExp(escapeRegex(act), 'i');
  }
  if (query.category && VALID_CATEGORIES.includes(query.category)) {
    filter.category = query.category;
  }
  if (query.source && VALID_SOURCES.includes(query.source)) {
    filter.source = query.source;
  }
  if (query.outcome && VALID_OUTCOMES.includes(query.outcome)) {
    filter.outcome = query.outcome;
  }
  if (query.actorId) {
    if (!mongoose.isValidObjectId(query.actorId)) throw httpError(400, 'Invalid actorId');
    filter.actorId = new mongoose.Types.ObjectId(String(query.actorId));
  }
  if (query.recordId) {
    filter.recordId = String(query.recordId).trim();
  }

  if (query.from !== undefined && String(query.from).trim() !== '') {
    // A bare YYYY-MM-DD is an India day (admins pick dates in IST), so it starts at 00:00 IST, not 00:00 UTC.
    const rawFrom = String(query.from).trim();
    const fromDate = new Date(/^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? `${rawFrom}T00:00:00.000+05:30` : rawFrom);
    if (!Number.isFinite(fromDate.getTime())) throw httpError(400, 'Invalid "from" date');
    filter.at = { ...(filter.at || {}), $gte: fromDate };
  }
  if (query.to !== undefined && String(query.to).trim() !== '') {
    const rawTo = String(query.to).trim();
    const toDate = new Date(/^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? `${rawTo}T23:59:59.999+05:30` : rawTo);
    if (!Number.isFinite(toDate.getTime())) throw httpError(400, 'Invalid "to" date');
    filter.at = { ...(filter.at || {}), $lte: toDate };
  }
  if (filter.at?.$gte && filter.at?.$lte && filter.at.$gte > filter.at.$lte) {
    throw httpError(400, '"from" date cannot be after "to" date');
  }

  if (query.search) {
    const rawSearch = String(query.search).trim().slice(0, 120);
    if (rawSearch) {
      const rx = new RegExp(escapeRegex(rawSearch), 'i');
      const phoneMaskedForCaller = maskedSet.has('customer_phone') || maskedSet.has('seller_contact') || maskedSet.has('delivery_contact');
      const emailMaskedForCaller = maskedSet.has('customer_email');
      const piiProbe = (phoneMaskedForCaller && isPhoneLikeQuery(rawSearch)) || (emailMaskedForCaller && isEmailLikeQuery(rawSearch));

      // Search-oracle protection: masked callers cannot probe phone/email values against recordName, detail, or reason.
      filter.$or = piiProbe
        ? [{ recordId: rx }, { action: rx }, { route: rx }, { requestId: rx }]
        : [
          { recordId: rx },
          { recordName: rx },
          { actorName: rx },
          { action: rx },
          { detail: rx },
          { reason: rx },
          { route: rx },
          { requestId: rx },
        ];
    }
  }

  const limit = Math.min(Math.max(Number(query.limit) || 25, 1), maxLimit);
  const page = Math.max(Number(query.page) || 1, 1);
  const skip = (page - 1) * limit;
  const sortOrder = query.sort === 'oldest' ? { at: 1, _id: 1 } : { at: -1, _id: -1 };

  const [rawRows, total] = await Promise.all([
    AdminAuditLog.find(filter)
      .sort(sortOrder)
      .skip(skip)
      .limit(limit)
      .populate('actorId', 'name email role')
      .populate('targetAdminId', 'name email role')
      .lean(),
    AdminAuditLog.countDocuments(filter),
  ]);

  const rows = rawRows.map((row) => sanitizeAuditEntry(row, maskedSet));
  return { rows, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
};

export const getAuditLogById = async ({ req, id }) => {
  if (!mongoose.isValidObjectId(id)) throw httpError(400, 'Invalid audit log id');
  const [{ isSuper, modules: allowedModules }, maskedSet, doc] = await Promise.all([
    allowedAuditModulesFor(req.user),
    resolveMaskedFieldsForRequest(req),
    AdminAuditLog.findById(id)
      .populate('actorId', 'name email role')
      .populate('targetAdminId', 'name email role')
      .lean(),
  ]);
  if (!doc) throw httpError(404, 'Audit log entry not found');
  if (!isSuper && (!doc.module || !allowedModules.includes(doc.module))) {
    throw httpError(403, `Forbidden — missing permission to view ${doc.module || 'this'} audit log`);
  }
  return sanitizeAuditEntry(doc, maskedSet);
};

export const getAuditLogMeta = async ({ req }) => {
  const [{ isSuper, modules: allowedModules }, maskedSet] = await Promise.all([
    allowedAuditModulesFor(req.user),
    resolveMaskedFieldsForRequest(req),
  ]);

  const modules = allowedModules.map((key) => ({
    key,
    label: ADMIN_MODULES[key]?.label || key,
  }));

  let actors = [];
  if (isSuper) {
    actors = await Admin.find({}).select('name email role isActive').sort({ name: 1 }).lean();
  } else {
    const actorIdsInScope = allowedModules.length
      ? await AdminAuditLog.distinct('actorId', { module: { $in: allowedModules }, actorId: { $ne: null } })
      : [];
    const allowedActorIds = new Set(actorIdsInScope.map(String));
    if (req.user?._id) allowedActorIds.add(String(req.user._id));
    const rawActors = await Admin.find({ _id: { $in: [...allowedActorIds] }, isActive: true })
      .select('name role')
      .sort({ name: 1 })
      .lean();
    actors = rawActors.map((a) => ({ _id: a._id, name: a.name, role: a.role }));
  }

  if (maskedSet.has('customer_email')) {
    actors = actors.map((a) => (a.email ? { ...a, email: maskEmailValue(a.email) } : a));
  }

  return {
    modules,
    categories: VALID_CATEGORIES,
    sources: VALID_SOURCES,
    outcomes: VALID_OUTCOMES,
    actors,
  };
};
