import { layout, mailer, siteUrl } from './email.service.js';

/**
 * RBAC Phase 1 — the set-password email for a new staff account (invite) or a password reset. The link carries a
 * one-time token; only its hash is stored. The token is never returned by the API, never logged, and never shown
 * to the Super Admin. Returns { sent, reason } and never throws: a mail problem must not undo the account change.
 */
export async function sendAdminPasswordEmail({ to, name, token, purpose, expiresAt }) {
  const transport = mailer();
  if (!transport) return { sent: false, reason: 'Email is not configured on the server (SMTP settings missing).' };
  const link = siteUrl(`/admin/set-password?token=${encodeURIComponent(token)}`);
  const hours = Math.max(1, Math.round((new Date(expiresAt).getTime() - Date.now()) / 3600000));
  const invite = purpose === 'invite';
  const intro = invite
    ? 'A Bulkimart admin account has been created for you. Use the button below to choose your password. The link works once.'
    : 'A password reset was requested for your Bulkimart admin account by the Super Admin. Use the button below to choose a new password. The link works once.';
  try {
    await transport.sendMail({
      from: `"${(process.env.MAIL_FROM_NAME || 'Bulkimart').replace(/"/g, '')}" <${process.env.MAIL_FROM || process.env.SMTP_USER}>`,
      to,
      subject: invite ? 'Set up your Bulkimart admin account' : 'Reset your Bulkimart admin password',
      html: layout({ name, heading: invite ? 'Set your password' : 'Reset your password', intro, button: { url: link, label: 'Choose my password' },
        footer: `This link expires in about ${hours} hour(s). If you did not expect this email, ignore it and tell your Bulkimart administrator.` }),
      text: `${intro}\n\n${link}\n\nThis link expires in about ${hours} hour(s).`,
    });
    return { sent: true };
  } catch (error) {
    console.error('[ADMIN ACCESS EMAIL] send failed:', error.message);
    return { sent: false, reason: 'The mail server refused the message. Try again later.' };
  }
}
