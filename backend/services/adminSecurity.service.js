import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import AdminSession from '../models/AdminSession.js';
import AdminAuditLog from '../models/AdminAuditLog.js';
import AdminLegacyUsage from '../models/AdminLegacyUsage.js';
import { verifySessionToken } from '../config/jwt.js';
import { authFailure } from '../utils/authFailure.js';
import { resolveRouteDeclaration, legacyCoverage } from '../constants/adminPermissions.js';
import { canDo, derivedLegacyTags, effectiveAccess, isRoleAccount, permissionLabel } from './adminRbac.service.js';
import { getSecurityConfig } from './adminSecurityAlert.service.js';

/**
 * RBAC Phase 0 — admin session tracking, the admin activity log, and route-declaration checks for admin tokens.
 *
 * Applied in auth.middleware.js::protect to admin tokens only. Seller, customer and rider sign-in is untouched.
 * Inside the admin panel nothing new is allowed or refused: every existing permission check still runs as before.
 * What this adds:
 *   - an admin token works only while its session is live (not signed out, not revoked, epoch unchanged);
 *   - an admin token may reach only routes the registry declares for admins (constants/adminPermissions.js);
 *     customer / seller / rider routes and undeclared routes are refused (deny by default);
 *   - every admin change, export and Access & Security action is written to AdminAuditLog (never bodies);
 *   - per-account module usage is counted for the owner's migration review (AdminLegacyUsage).
 */

const dbReady = () => mongoose.connection.readyState === 1;
const TOUCH_EVERY_MS = 5 * 60 * 1000;
const OBJECT_ID = /^[a-f\d]{24}$/i;

export const requestMeta = (req) => {
  const userAgent = String(req.headers?.['user-agent'] || '').slice(0, 300);
  const device = /iphone|ipad/i.test(userAgent) ? 'iOS' : /android/i.test(userAgent) ? 'Android'
    : /windows/i.test(userAgent) ? 'Windows' : /mac os/i.test(userAgent) ? 'Mac' : /linux/i.test(userAgent) ? 'Linux' : (userAgent ? 'Other' : 'Unknown');
  const browser = /edg\//i.test(userAgent) ? 'Edge' : /chrome\//i.test(userAgent) ? 'Chrome' : /firefox\//i.test(userAgent) ? 'Firefox' : /safari\//i.test(userAgent) ? 'Safari' : '';
  return { ip: String(req.ip || req.socket?.remoteAddress || '').slice(0, 64), userAgent, device: [device, browser].filter(Boolean).join(' · ') };
};

/** "/api/admin/orders/66f…/status" → "/api/admin/orders/:id/status", plus the first id found. */
export const routeShape = (path) => {
  let recordId;
  const route = String(path || '').split('?')[0].split('/').map((segment) => {
    if (OBJECT_ID.test(segment) || /^\d{3,}$/.test(segment) || /^[A-Z]{2,5}-[\w-]{4,}$/.test(segment)) { recordId ??= segment; return ':id'; }
    return segment;
  }).join('/');
  return { route: route.slice(0, 300), recordId };
};

export const writeAudit = (entry, { throwOnError = false } = {}) => {
  if (!dbReady()) return throwOnError ? Promise.reject(new Error('Admin audit database is unavailable')) : Promise.resolve();
  return AdminAuditLog.create(entry).catch((error) => {
    console.error('[ADMIN AUDIT] write failed:', error.message);
    if (throwOnError) throw error;
    return null;
  });
};

/* ------------------------------------------------------------------ sessions ---------------------------------- */

/** Record a new admin sign-in for the token just issued. */
export const createAdminSession = async ({ admin, token, req }) => {
  const decoded = verifySessionToken(token);
  const meta = requestMeta(req);
  await AdminSession.create({ _id: decoded.jti, adminId: admin._id, expiresAt: new Date(decoded.exp * 1000), lastSeenAt: new Date(), ...meta });
  return decoded.jti;
};

/** End one session. */
export const revokeAdminSession = async ({ sessionId, by, reason = 'revoked_by_admin' }) => AdminSession.findOneAndUpdate(
  { _id: String(sessionId), revokedAt: null },
  { $set: { revokedAt: new Date(), revokedBy: by, revokeReason: reason } },
  { returnDocument: 'after' },
).lean();

/** End every session of an account: raise its epoch (covers tokens issued before tracking too) and mark rows. */
export const endAllAdminSessions = async ({ adminId, by, reason = 'all_sessions_ended' }) => {
  const updated = await Admin.findByIdAndUpdate(adminId, { $inc: { sessionEpoch: 1 } }, { returnDocument: 'after' }).select('sessionEpoch').lean();
  if (!updated) return null;
  const result = await AdminSession.updateMany({ adminId, revokedAt: null }, { $set: { revokedAt: new Date(), revokedBy: by, revokeReason: reason } });
  return { sessionEpoch: updated.sessionEpoch, ended: result.modifiedCount };
};

/** End all OTHER active sessions of an account, keeping the current session alive. */
export const endOtherAdminSessions = async ({ adminId, currentSessionId, by }) => {
  const filter = { adminId, revokedAt: null };
  if (currentSessionId) filter._id = { $ne: String(currentSessionId) };
  const result = await AdminSession.updateMany(filter, {
    $set: { revokedAt: new Date(), revokedBy: by || adminId, revokeReason: 'other_sessions_ended' },
  });
  return { ended: result.modifiedCount };
};

export const listOwnAdminSessions = async ({ adminId, currentSessionId, includeEnded = false }) => {
  const filter = { adminId };
  if (!includeEnded) Object.assign(filter, { revokedAt: null, expiresAt: { $gt: new Date() } });
  const rows = await AdminSession.find(filter).sort({ createdAt: -1 }).limit(100).lean();
  return rows.map((s) => ({ ...s, current: Boolean(currentSessionId && s._id === currentSessionId) }));
};

export const revokeOwnAdminSession = async ({ adminId, sessionId, by }) => AdminSession.findOneAndUpdate(
  { _id: String(sessionId), adminId, revokedAt: null },
  { $set: { revokedAt: new Date(), revokedBy: by || adminId, revokeReason: 'revoked_by_self' } },
  { returnDocument: 'after' },
).lean();

/* ------------------------------------------------------------------ per request ------------------------------- */

const countUsage = (admin, declaration, coverage) => {
  if (!dbReady() || coverage === 'none') return;
  const day = new Date().toISOString().slice(0, 10);
  AdminLegacyUsage.updateOne(
    { adminId: admin._id, module: declaration.module, action: declaration.action, day },
    { $inc: { count: 1 }, $set: { lastAt: new Date(), coverage } },
    { upsert: true },
  ).catch(() => { /* usage counting never blocks a request */ });
};

/**
 * Socket handshake check for an admin token: the same account, epoch and session rules as an HTTP request,
 * so an admin who was deactivated, signed out everywhere or had this session ended gets no live socket either.
 */
export const adminSocketAllowed = async (decoded) => {
  const admin = await Admin.findById(decoded?.id).select('isActive sessionEpoch').lean();
  if (!admin || !admin.isActive) return false;
  if ((Number(decoded.se) || 0) !== (Number(admin.sessionEpoch) || 0)) return false;
  if (decoded.jti) {
    const session = await AdminSession.findById(decoded.jti).select('revokedAt').lean();
    if (session?.revokedAt) return false;
  }
  return true;
};

/**
 * Checks and bookkeeping for one request made with an admin token. Throws 401 for a dead session and 403 for a
 * route admins may not use. Requests outside /api (test harnesses mounting a router directly) skip the route
 * check; the production app serves every authenticated route under /api.
 */
export const enforceAdminRequest = async (req, res, decoded) => {
  if (req.adminAccess) return; // protect can run twice in one chain
  const admin = req.user;
  if ((Number(decoded.se) || 0) !== (Number(admin.sessionEpoch) || 0)) {
    throw authFailure(req, 'AUTH_SESSION_REVOKED', 'Not authorized — your sessions were ended. Please sign in again.');
  }
  if (dbReady() && decoded.jti) {
    const session = await AdminSession.findById(decoded.jti).select('revokedAt lastSeenAt createdAt').lean();
    if (session?.revokedAt) throw authFailure(req, 'AUTH_SESSION_REVOKED', 'Not authorized — this session was ended. Please sign in again.');
    if (session) {
      const secCfg = await getSecurityConfig();
      const nowMs = Date.now();
      const maxLifeMs = (Number(secCfg.maxLifetimeHours) || 720) * 3600000;
      if (session.createdAt && nowMs - new Date(session.createdAt).getTime() > maxLifeMs) {
        await AdminSession.updateOne({ _id: decoded.jti, revokedAt: null }, { $set: { revokedAt: new Date(), revokeReason: 'max_lifetime' } }).catch(() => {});
        void writeAudit({ actorId: admin._id, actorRole: admin.role, category: 'security', action: 'security.session_expired_lifetime', outcome: 'denied', status: 401, detail: 'Session exceeded maximum configured lifetime', ...requestMeta(req) });
        throw authFailure(req, 'AUTH_SESSION_EXPIRED', 'Not authorized — your session reached the maximum lifetime. Please sign in again.');
      }
      const idleMin = Number(secCfg.idleTimeoutMinutes) || 0;
      if (idleMin > 0 && session.lastSeenAt && nowMs - new Date(session.lastSeenAt).getTime() > idleMin * 60000) {
        await AdminSession.updateOne({ _id: decoded.jti, revokedAt: null }, { $set: { revokedAt: new Date(), revokeReason: 'idle_timeout' } }).catch(() => {});
        void writeAudit({ actorId: admin._id, actorRole: admin.role, category: 'security', action: 'security.session_idle_timeout', outcome: 'denied', status: 401, detail: 'Session expired due to inactivity', ...requestMeta(req) });
        throw authFailure(req, 'AUTH_SESSION_EXPIRED', 'Not authorized — session timed out due to inactivity. Please sign in again.');
      }
      const touchEvery = idleMin > 0 ? Math.min(TOUCH_EVERY_MS, Math.max(1000, Math.floor((idleMin * 60000) / 3))) : TOUCH_EVERY_MS;
      if (!session.lastSeenAt || nowMs - new Date(session.lastSeenAt).getTime() > touchEvery) {
        AdminSession.updateOne({ _id: decoded.jti }, { $set: { lastSeenAt: new Date() } }).catch(() => {});
      }
    }
  }

  const path = String(req.originalUrl || '').split('?')[0];
  const declaration = path.startsWith('/api/') ? resolveRouteDeclaration(req.method, path) : { audience: 'admin', module: 'unmapped', action: 'view', key: 'unmapped' };
  const meta = requestMeta(req);
  const requestId = String(req.requestId || req.headers?.['x-request-id'] || '').trim().slice(0, 128) || undefined;
  const actorName = String(admin.name || admin.email || '').slice(0, 160) || undefined;
  const { route, recordId } = routeShape(path);
  if (!declaration || declaration.audience !== 'admin') {
    void writeAudit({ actorId: admin._id, actorName, actorRole: admin.role, source: 'request', category: 'request', action: 'route.refused', method: req.method, route, recordId, requestId, status: 403, outcome: 'denied',
      coverage: 'none', detail: declaration ? 'Customer / seller / rider route' : 'Route not declared for admins', ...meta });
    throw authFailure(req, 'ADMIN_ROUTE_NOT_ALLOWED', declaration ? 'Forbidden — this endpoint is not part of the admin panel' : 'Forbidden — this endpoint is not declared for admin access', 403);
  }
  // RBAC Phase 1: a role account may use only what its role and unexpired extra permissions grant (deny by default).
  // Its old permission tags are recomputed from those grants for this request, so expiry takes effect at once.
  let coverage = legacyCoverage(admin, declaration);
  if (isRoleAccount(admin)) {
    const access = await effectiveAccess(admin);
    admin.permissions = derivedLegacyTags(access.permissions);
    req.adminPermissions = access;
    coverage = 'explicit';
    if (declaration.module !== 'unmapped' && !canDo(access, declaration.key)) {
      void writeAudit({ actorId: admin._id, actorName, actorRole: admin.role, source: 'request', category: 'request', action: declaration.key, method: req.method, route, module: declaration.module, recordId, requestId,
        status: 403, outcome: 'denied', coverage: 'none', detail: 'Not granted by the role or an extra permission', ...meta });
      throw authFailure(req, 'ADMIN_PERMISSION_DENIED', `Forbidden — your role does not allow this (${permissionLabel(declaration.key)}). Ask the Super Admin for access.`, 403);
    }
  }
  req.adminAccess = { declaration, coverage, sessionId: decoded.jti || null };
  if (declaration.module === 'unmapped') return;

  countUsage(admin, declaration, coverage);
  const logged = req.method !== 'GET' || declaration.action === 'export' || declaration.module === 'access';
  if (logged && typeof res?.on === 'function') {
    res.on('finish', () => {
      if (req._domainAuditRecorded && res.statusCode < 400) return;
      void writeAudit({ actorId: admin._id, actorName, actorRole: admin.role, source: 'request', category: 'request', action: declaration.key, method: req.method, route, module: declaration.module,
        recordId, requestId, status: res.statusCode, outcome: res.statusCode < 400 ? 'success' : res.statusCode === 401 || res.statusCode === 403 ? 'denied' : 'failed', coverage, ...meta });
    });
  }
};
