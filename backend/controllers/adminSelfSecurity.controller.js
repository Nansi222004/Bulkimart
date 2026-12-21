import AdminAuditLog from '../models/AdminAuditLog.js';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { httpError, ok } from '../utils/response.js';
import {
  endOtherAdminSessions,
  listOwnAdminSessions,
  requestMeta,
  revokeOwnAdminSession,
  writeAudit,
} from '../services/adminSecurity.service.js';
import { removeAdminAvatar, updateAdminAvatar } from '../services/adminStaff.service.js';

export const listMySessions = asyncHandler(async (req, res) => {
  const rows = await listOwnAdminSessions({
    adminId: req.user._id,
    currentSessionId: req.adminAccess?.sessionId || null,
    includeEnded: req.query.status === 'all',
  });
  return ok(res, rows);
});

export const revokeOtherMySessions = asyncHandler(async (req, res) => {
  const result = await endOtherAdminSessions({
    adminId: req.user._id,
    currentSessionId: req.adminAccess?.sessionId || null,
    by: req.user._id,
  });
  void writeAudit({
    actorId: req.user._id,
    actorRole: req.user.role,
    category: 'security',
    action: 'security.other_sessions_revoked',
    outcome: 'success',
    status: 200,
    detail: `Signed out ${result.ended} other active session(s)`,
    ...requestMeta(req),
  });
  return ok(res, result, `Ended ${result.ended} other active session(s).`);
});

export const revokeMySession = asyncHandler(async (req, res) => {
  const sessionId = String(req.params.sessionId || '');
  if (!/^[\w-]{8,64}$/.test(sessionId)) throw httpError(400, 'Invalid session');
  const session = await revokeOwnAdminSession({ adminId: req.user._id, sessionId, by: req.user._id });
  if (!session) throw httpError(404, 'Session not found or already ended');
  const isCurrent = session._id === req.adminAccess?.sessionId;
  void writeAudit({
    actorId: req.user._id,
    actorRole: req.user.role,
    category: 'security',
    action: 'security.own_session_revoked',
    outcome: 'success',
    status: 200,
    detail: `Ended own session ${sessionId.slice(0, 8)}…${isCurrent ? ' (current)' : ''}`,
    ...requestMeta(req),
  });
  return ok(res, { ...session, revokedCurrent: isCurrent }, isCurrent ? 'Current session ended. Sign in again.' : 'Session ended.');
});

export const listMyLoginHistory = asyncHandler(async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const rows = await AdminAuditLog.find({ actorId: req.user._id, category: { $in: ['auth', 'security'] } })
    .sort({ at: -1 })
    .limit(limit)
    .lean();
  return ok(res, rows);
});

export const uploadMyAvatar = asyncHandler(async (req, res) => {
  const result = await updateAdminAvatar({
    adminId: req.user._id,
    file: req.file,
    actor: req.user,
    meta: requestMeta(req),
    self: true,
  });
  return ok(res, result, 'Profile picture updated.');
});

export const deleteMyAvatar = asyncHandler(async (req, res) => {
  const result = await removeAdminAvatar({
    adminId: req.user._id,
    actor: req.user,
    meta: requestMeta(req),
    self: true,
  });
  return ok(res, result, 'Profile picture removed.');
});
