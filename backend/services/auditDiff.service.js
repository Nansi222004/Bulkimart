import mongoose from 'mongoose';
import AdminAuditLog from '../models/AdminAuditLog.js';
import { requestMeta, routeShape } from './adminSecurity.service.js';

const SENSITIVE_KEY_PATTERN = /(password|passhash|otp|token|secret|apikey|api_key|privatekey|authorization|cookie|bank|accountno|account_no|ifsc|upi|pan|aadhaar|aadhar|cvv|card|signature|session|salt|(?:^|_)pin$|mpin|tpin|atmPin)/i;
const MAX_STRING_LEN = 500;
const MAX_ARRAY_LEN = 25;
const MAX_DEPTH = 4;

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof mongoose.Types.ObjectId);

const getByPath = (obj, path) => {
  if (!obj || typeof obj !== 'object') return undefined;
  const parts = String(path).split('.');
  let cur = obj;
  for (const key of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[key];
  }
  return cur;
};

const setByPath = (target, path, value) => {
  const parts = String(path).split('.');
  let cur = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    if (!cur[key] || typeof cur[key] !== 'object') cur[key] = {};
    cur = cur[key];
  }
  cur[parts[parts.length - 1]] = value;
};

/**
 * Recursively redacts sensitive keys and normalizes BSON/Date values for safe audit storage.
 */
export const redactAuditValue = (value, depth = 0, seen = new WeakSet()) => {
  if (value === null || value === undefined) return value ?? null;
  if (value instanceof mongoose.Types.ObjectId) return String(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value.length > MAX_STRING_LEN ? `${value.slice(0, MAX_STRING_LEN)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= MAX_DEPTH) return '[truncated]';

  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_LEN).map((item) => redactAuditValue(item, depth + 1, seen));
  }

  if (typeof value === 'object') {
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    const plain = typeof value.toObject === 'function' ? value.toObject({ virtuals: false }) : value;
    const out = {};
    for (const [k, v] of Object.entries(plain)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) continue;
      if (k === '__v') continue;
      out[k] = redactAuditValue(v, depth + 1, seen);
    }
    return out;
  }

  return String(value).slice(0, MAX_STRING_LEN);
};

/**
 * Extracts only allowlisted fields (dot-paths supported) and redacts any nested sensitive keys.
 */
export const pickAllowedFields = (doc, allowedFields = []) => {
  if (!doc || !Array.isArray(allowedFields) || allowedFields.length === 0) return null;
  const src = typeof doc.toObject === 'function' ? doc.toObject({ virtuals: false }) : doc;
  const out = {};
  for (const field of allowedFields) {
    const leaf = String(field).split('.').pop();
    if (SENSITIVE_KEY_PATTERN.test(field) || SENSITIVE_KEY_PATTERN.test(leaf)) continue;
    const val = getByPath(src, field);
    if (val !== undefined) setByPath(out, field, redactAuditValue(val));
  }
  return Object.keys(out).length ? out : null;
};

const canonicalEqual = (a, b) => {
  if (a === b) return true;
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
};

/**
 * Computes minimal { before, after, changedFields } strictly over `allowedFields`.
 */
export const diffAuditFields = (beforeDoc, afterDoc, allowedFields = []) => {
  if (!Array.isArray(allowedFields) || allowedFields.length === 0) {
    return { before: null, after: null, changedFields: [] };
  }
  const beforePicked = pickAllowedFields(beforeDoc, allowedFields) || {};
  const afterPicked = pickAllowedFields(afterDoc, allowedFields) || {};

  const beforeOut = {};
  const afterOut = {};
  const changedFields = [];

  for (const field of allowedFields) {
    const leaf = String(field).split('.').pop();
    if (SENSITIVE_KEY_PATTERN.test(field) || SENSITIVE_KEY_PATTERN.test(leaf)) continue;
    const prev = getByPath(beforePicked, field);
    const next = getByPath(afterPicked, field);
    if (!canonicalEqual(prev, next)) {
      changedFields.push(field);
      if (prev !== undefined) setByPath(beforeOut, field, prev);
      if (next !== undefined) setByPath(afterOut, field, next);
    }
  }

  if (changedFields.length === 0) {
    return { before: null, after: null, changedFields: [] };
  }
  return { before: beforeOut, after: afterOut, changedFields };
};

export const auditContextFromReq = (req) => {
  if (!req) return {};
  const meta = requestMeta(req);
  const path = String(req.originalUrl || req.path || '').split('?')[0];
  const { route, recordId: pathRecordId } = routeShape(path);
  const rawHeaderReqId = String(req.headers?.['x-request-id'] || '').trim();
  const safeHeaderReqId = /^[A-Za-z0-9._-]{8,128}$/.test(rawHeaderReqId) ? rawHeaderReqId : undefined;
  const requestId = String(req.requestId || safeHeaderReqId || '').trim().slice(0, 128) || undefined;
  return {
    actorId: req.user?._id,
    actorName: String(req.user?.name || req.user?.email || '').slice(0, 160) || undefined,
    actorRole: req.user?.role || undefined,
    method: req.method || undefined,
    route: route || undefined,
    pathRecordId,
    requestId,
    ip: meta.ip,
    userAgent: meta.userAgent,
  };
};

/**
 * Awaited audit writer for critical domain events.
 * Never swallows persistence failures silently: returns `{ ok: false, error }` and logs explicitly.
 */
export const writeAuditReliable = async (entry) => {
  if (mongoose.connection.readyState !== 1) {
    return { ok: false, error: new Error('Database is not connected for audit persistence') };
  }
  try {
    const doc = await AdminAuditLog.create({
      ...entry,
      detail: entry.detail ? String(entry.detail).slice(0, 500) : undefined,
      reason: entry.reason ? String(entry.reason).slice(0, 500) : undefined,
      errorMessage: entry.errorMessage ? String(entry.errorMessage).slice(0, 500) : undefined,
      recordName: entry.recordName ? String(entry.recordName).slice(0, 240) : undefined,
    });
    return { ok: true, doc };
  } catch (error) {
    console.error('[ADMIN AUDIT CRITICAL] Failed to persist domain audit log:', error.message);
    return { ok: false, error };
  }
};

/**
 * Records a domain-level administrative audit event using server-derived actor & request metadata.
 * Marks `req._domainAuditRecorded = true` on success so `enforceAdminRequest` avoids emitting a
 * duplicate generic `request` row for the same HTTP request.
 */
export const recordDomainAudit = async ({
  req = null,
  actorId,
  actorName,
  actorRole,
  source = 'domain',
  category = 'request',
  action,
  module,
  recordType,
  recordId,
  recordName,
  targetAdminId,
  before,
  after,
  allowedFields,
  reason,
  detail,
  outcome = 'success',
  status = 200,
  errorMessage,
  coverage,
}) => {
  const ctx = auditContextFromReq(req);
  const safeBefore = allowedFields?.length
    ? pickAllowedFields(before, allowedFields)
    : (isPlainObject(before) || Array.isArray(before) ? redactAuditValue(before) : (before ?? undefined));
  const safeAfter = allowedFields?.length
    ? pickAllowedFields(after, allowedFields)
    : (isPlainObject(after) || Array.isArray(after) ? redactAuditValue(after) : (after ?? undefined));

  const res = await writeAuditReliable({
    actorId: actorId ?? ctx.actorId,
    actorName: actorName ?? ctx.actorName,
    actorRole: actorRole ?? ctx.actorRole,
    source,
    category,
    action,
    method: ctx.method,
    route: ctx.route,
    module,
    recordType,
    recordId: recordId !== undefined && recordId !== null ? String(recordId).slice(0, 64) : ctx.pathRecordId,
    recordName,
    targetAdminId,
    requestId: ctx.requestId,
    status,
    outcome,
    coverage: coverage ?? req?.adminAccess?.coverage,
    detail,
    reason,
    errorMessage,
    before: safeBefore ?? undefined,
    after: safeAfter ?? undefined,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  if (req) {
    if (res.ok && outcome === 'success') {
      req._domainAuditRecorded = true;
    } else if (!res.ok) {
      req._auditWriteWarning = 'Audit log persistence failed after operation.';
    }
  }
  return res;
};

/* ------------------------------------------------------------------ audit-write warnings ---------------------- */

export const AUDIT_WARNING_CODE = 'AUDIT_WRITE_FAILED';

/** The admin-facing warning. Says what happened to the operation and to its audit entry; no internal details. */
export const auditWarningFor = (operationSucceeded) => ({
  code: AUDIT_WARNING_CODE,
  operationSucceeded,
  message: operationSucceeded
    ? 'The operation completed, but its audit entry could not be saved. Please contact the system administrator.'
    : 'The operation did not complete, and its audit entry could not be saved either. Please contact the system administrator.',
});

/**
 * Express middleware (mounted once on the API router): when an audit write failed during the request
 * (`recordDomainAudit` sets `req._auditWriteWarning`), adds `meta.auditWarning` to the JSON reply and an
 * `X-Audit-Warning` header, and writes one structured line for server monitoring. The reply's status, `success`,
 * `data` and `message` are untouched, so the business outcome is reported exactly as before.
 */
export const attachAuditWarning = (req, res, next) => {
  const send = res.json.bind(res);
  res.json = (body) => {
    if (req._auditWriteWarning && body && typeof body === 'object' && !Array.isArray(body)) {
      const operationSucceeded = res.statusCode < 400 && body.success !== false;
      const warning = auditWarningFor(operationSucceeded);
      const meta = body.meta && typeof body.meta === 'object' && !Array.isArray(body.meta) ? body.meta : {};
      body = { ...body, meta: { ...meta, auditWarning: warning } };
      if (!res.headersSent) res.set('X-Audit-Warning', AUDIT_WARNING_CODE);
      console.error(JSON.stringify({
        event: 'admin_audit_write_failed',
        requestId: req.requestId,
        method: req.method,
        route: routeShape(String(req.originalUrl || '').split('?')[0]).route,
        status: res.statusCode,
        operationSucceeded,
        actorId: req.user?._id ? String(req.user._id) : undefined,
      }));
    }
    return send(body);
  };
  next();
};
