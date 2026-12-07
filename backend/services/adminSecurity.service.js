import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import AdminSession from '../models/AdminSession.js';
import AdminAuditLog from '../models/AdminAuditLog.js';
import AdminLegacyUsage from '../models/AdminLegacyUsage.js';
import { verifySessionToken } from '../config/jwt.js';
import { authFailure } from '../utils/authFailure.js';
import { resolveRouteDeclaration, legacyCoverage } from '../constants/adminPermissions.js';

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

export const writeAudit = (entry) => {
  if (!dbReady()) return Promise.resolve();
  return AdminAuditLog.create(entry).catch((error) => console.error('[ADMIN AUDIT] write failed:', error.message));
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
export const endAllAdminSessions = async ({ adminId, by }) => {
  const updated = await Admin.findByIdAndUpdate(adminId, { $inc: { sessionEpoch: 1 } }, { returnDocument: 'after' }).select('sessionEpoch').lean();
  if (!updated) return null;
  const result = await AdminSession.updateMany({ adminId, revokedAt: null }, { $set: { revokedAt: new Date(), revokedBy: by, revokeReason: 'all_sessions_ended' } });
  return { sessionEpoch: updated.sessionEpoch, ended: result.modifiedCount };
};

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
    const session = await AdminSession.findById(decoded.jti).select('revokedAt lastSeenAt').lean();
    if (session?.revokedAt) throw authFailure(req, 'AUTH_SESSION_REVOKED', 'Not authorized — this session was ended. Please sign in again.');
    if (session && (!session.lastSeenAt || Date.now() - new Date(session.lastSeenAt).getTime() > TOUCH_EVERY_MS)) {
      AdminSession.updateOne({ _id: decoded.jti }, { $set: { lastSeenAt: new Date() } }).catch(() => {});
    }
  }

  const path = String(req.originalUrl || '').split('?')[0];
  const declaration = path.startsWith('/api/') ? resolveRouteDeclaration(req.method, path) : { audience: 'admin', module: 'unmapped', action: 'view', key: 'unmapped' };
  const meta = requestMeta(req);
  const { route, recordId } = routeShape(path);
  if (!declaration || declaration.audience !== 'admin') {
    void writeAudit({ actorId: admin._id, actorRole: admin.role, category: 'request', action: 'route.refused', method: req.method, route, recordId, status: 403, outcome: 'denied',
      coverage: 'none', detail: declaration ? 'Customer / seller / rider route' : 'Route not declared for admins', ...meta });
    throw authFailure(req, 'ADMIN_ROUTE_NOT_ALLOWED', declaration ? 'Forbidden — this endpoint is not part of the admin panel' : 'Forbidden — this endpoint is not declared for admin access', 403);
  }
  const coverage = legacyCoverage(admin, declaration);
  req.adminAccess = { declaration, coverage, sessionId: decoded.jti || null };
  if (declaration.module === 'unmapped') return;

  countUsage(admin, declaration, coverage);
  const logged = req.method !== 'GET' || declaration.action === 'export' || declaration.module === 'access';
  if (logged && typeof res?.on === 'function') {
    res.on('finish', () => {
      void writeAudit({ actorId: admin._id, actorRole: admin.role, category: 'request', action: declaration.key, method: req.method, route, module: declaration.module,
        recordId, status: res.statusCode, outcome: res.statusCode < 400 ? 'success' : res.statusCode === 401 || res.statusCode === 403 ? 'denied' : 'failed', coverage, ...meta });
    });
  }
};
