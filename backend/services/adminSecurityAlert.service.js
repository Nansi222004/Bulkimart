import AdminSecurityConfig from '../models/AdminSecurityConfig.js';
import { layout, mailer } from './email.service.js';
import { httpError } from '../utils/response.js';
import { writeAudit } from './adminSecurity.service.js';

/**
 * RBAC Phase 4 — Basic Security Configuration & Login Alert Emails.
 * Reuses the existing Nodemailer infrastructure (email.service.js).
 * No TOTP, 2FA, IP allowlists, CIDR policies, or device fingerprinting.
 */

const DEFAULTS = {
  idleTimeoutMinutes: 480,
  maxLifetimeHours: 720,
  loginAlertsEnabled: true,
  failedLoginThreshold: 3,
  alertCooldownMinutes: 15,
  alertOnNewDevice: true,
  alertOnPasswordReset: true,
  alertOnPasswordChange: true,
  alertOnAccountDisable: true,
};

let configCache = { doc: null, at: 0 };
const CACHE_TTL_MS = 5000;
export const invalidateSecurityConfigCache = () => { configCache = { doc: null, at: 0 }; };

export const getSecurityConfig = async ({ fresh = false } = {}) => {
  if (!fresh && configCache.doc && Date.now() - configCache.at < CACHE_TTL_MS) return configCache.doc;
  const saved = await AdminSecurityConfig.findById('current').lean().catch(() => null);
  const doc = {
    _id: 'current',
    idleTimeoutMinutes: saved?.idleTimeoutMinutes ?? DEFAULTS.idleTimeoutMinutes,
    maxLifetimeHours: saved?.maxLifetimeHours ?? DEFAULTS.maxLifetimeHours,
    loginAlertsEnabled: saved?.loginAlertsEnabled ?? DEFAULTS.loginAlertsEnabled,
    failedLoginThreshold: saved?.failedLoginThreshold ?? DEFAULTS.failedLoginThreshold,
    alertCooldownMinutes: saved?.alertCooldownMinutes ?? DEFAULTS.alertCooldownMinutes,
    alertOnNewDevice: saved?.alertOnNewDevice ?? DEFAULTS.alertOnNewDevice,
    alertOnPasswordReset: saved?.alertOnPasswordReset ?? DEFAULTS.alertOnPasswordReset,
    alertOnPasswordChange: saved?.alertOnPasswordChange ?? DEFAULTS.alertOnPasswordChange,
    alertOnAccountDisable: saved?.alertOnAccountDisable ?? DEFAULTS.alertOnAccountDisable,
    revision: saved?.revision || 1,
    note: saved?.note || '',
    updatedAt: saved?.updatedAt || null,
  };
  configCache = { doc, at: Date.now() };
  return doc;
};

export const updateSecurityConfig = async ({ input, actor, meta }) => {
  const note = String(input?.note || '').trim();
  if (note.length < 5 || note.length > 500) {
    throw httpError(400, 'Provide a change reason of 5–500 characters');
  }
  const current = await getSecurityConfig({ fresh: true });
  const idle = input?.idleTimeoutMinutes !== undefined ? Number(input.idleTimeoutMinutes) : current.idleTimeoutMinutes;
  const maxLife = input?.maxLifetimeHours !== undefined ? Number(input.maxLifetimeHours) : current.maxLifetimeHours;
  const threshold = input?.failedLoginThreshold !== undefined ? Number(input.failedLoginThreshold) : current.failedLoginThreshold;
  const cooldown = input?.alertCooldownMinutes !== undefined ? Number(input.alertCooldownMinutes) : current.alertCooldownMinutes;

  if (!Number.isFinite(idle) || idle < 0 || idle > 43200) throw httpError(400, 'Idle timeout must be between 0 and 43200 minutes');
  if (!Number.isFinite(maxLife) || maxLife < 1 || maxLife > 8760) throw httpError(400, 'Max session lifetime must be between 1 and 8760 hours');
  if (!Number.isInteger(threshold) || threshold < 2 || threshold > 20) throw httpError(400, 'Failed login threshold must be between 2 and 20');
  if (!Number.isFinite(cooldown) || cooldown < 1 || cooldown > 1440) throw httpError(400, 'Alert cooldown must be between 1 and 1440 minutes');

  const next = {
    idleTimeoutMinutes: idle,
    maxLifetimeHours: maxLife,
    loginAlertsEnabled: input?.loginAlertsEnabled !== undefined ? Boolean(input.loginAlertsEnabled) : current.loginAlertsEnabled,
    failedLoginThreshold: threshold,
    alertCooldownMinutes: cooldown,
    alertOnNewDevice: input?.alertOnNewDevice !== undefined ? Boolean(input.alertOnNewDevice) : current.alertOnNewDevice,
    alertOnPasswordReset: input?.alertOnPasswordReset !== undefined ? Boolean(input.alertOnPasswordReset) : current.alertOnPasswordReset,
    alertOnPasswordChange: input?.alertOnPasswordChange !== undefined ? Boolean(input.alertOnPasswordChange) : current.alertOnPasswordChange,
    alertOnAccountDisable: input?.alertOnAccountDisable !== undefined ? Boolean(input.alertOnAccountDisable) : current.alertOnAccountDisable,
  };

  await AdminSecurityConfig.findByIdAndUpdate(
    'current',
    { $set: { ...next, note, updatedBy: actor._id, revision: (current.revision || 1) + 1 } },
    { upsert: true, returnDocument: 'after', runValidators: true },
  ).lean();
  invalidateSecurityConfigCache();

  void writeAudit({
    actorId: actor._id,
    actorRole: actor.role,
    category: 'security',
    action: 'security.config_updated',
    outcome: 'success',
    status: 200,
    detail: `Session & alert settings updated: ${note}`.slice(0, 500),
    reason: note,
    before: { idleTimeoutMinutes: current.idleTimeoutMinutes, maxLifetimeHours: current.maxLifetimeHours, loginAlertsEnabled: current.loginAlertsEnabled, failedLoginThreshold: current.failedLoginThreshold },
    after: next,
    ...(meta || {}),
  });

  return getSecurityConfig({ fresh: true });
};

export async function sendAdminSecurityAlert({ to, name, subject, heading, intro, rows = [] }) {
  const transport = mailer();
  if (!transport || !to) return { sent: false, reason: 'Email is not configured on the server.' };
  const textRows = rows.map(([k, v]) => `${k}: ${v}`).join('\n');
  try {
    await transport.sendMail({
      from: `"${(process.env.MAIL_FROM_NAME || 'Bulkimart').replace(/"/g, '')}" <${process.env.MAIL_FROM || process.env.SMTP_USER}>`,
      to,
      subject,
      html: layout({
        name,
        heading,
        intro,
        rows,
        footer: 'If you did not expect this activity, sign out other sessions and contact your Bulkimart Super Admin.',
      }),
      text: `${intro}\n\n${textRows}`.trim(),
    });
    return { sent: true };
  } catch (error) {
    console.error('[ADMIN SECURITY ALERT] send failed:', error.message);
    return { sent: false, reason: error.message };
  }
}
