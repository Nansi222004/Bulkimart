import { apiUrl } from './api';
import { boundedFetch, clearPortalRequests } from './portalRequests';
import { disablePushSession } from './pushSessionState';

/**
 * Thin client for the /api/admin surface.
 *
 * The backend answers with a standard envelope:
 *   { success, data, message, meta }
 * These helpers unwrap it so callers just get `data`, and throw an Error
 * carrying `message` on failure.
 */

const authHeaders = (json = true) => {
  const token = localStorage.getItem('adminToken');
  return {
    ...(json ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
};

/**
 * FormData needs no Content-Type header at all — the browser sets one with
 * the correct multipart boundary itself. Setting it manually (or via the
 * json:true default) strips that boundary and the server can't parse the
 * body, so a FormData payload always calls authHeaders(false).
 */
const isFormData = (payload) => typeof FormData !== 'undefined' && payload instanceof FormData;

/** Keeps why a signed-in session ended (revoked, timed out) so the sign-in page can say so once. */
const rememberSignedOutReason = (message) => {
  if (!localStorage.getItem('adminToken')) return;
  const text = String(message || 'Your session ended. Please sign in again.').replace(/^Not authorized\s*[—-]\s*/i, '');
  try { sessionStorage.setItem('adminSignedOutReason', text.charAt(0).toUpperCase() + text.slice(1)); } catch { /* storage unavailable */ }
};

/** Event raised when the server could not save an action's audit entry (shown to the admin as a warning). */
export const ADMIN_AUDIT_WARNING_EVENT = 'bulkimart:admin-audit-warning';
export const reportAuditWarning = (body, response = null) => {
  let warning = body?.meta?.auditWarning;
  if (!warning?.message && response?.headers?.get) {
    const headerMsg = response.headers.get('x-audit-warning');
    if (headerMsg) warning = { message: headerMsg };
  }
  if (warning?.message && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(ADMIN_AUDIT_WARNING_EVENT, { detail: warning }));
  }
};

const handle = async (response) => {
  const body = await response.json().catch(() => ({}));
  reportAuditWarning(body, response);

  if (response.status === 401) {
    void disablePushSession('admin');
    clearPortalRequests('admin');
    rememberSignedOutReason(body.message);
    // token expired or invalid — force a re-login
    localStorage.removeItem('adminToken');
    localStorage.removeItem('adminUser');
    window.dispatchEvent(new Event('bulkimart:admin-session-changed'));
    throw new Error(body.message || 'Session expired. Please sign in again.');
  }

  if (!response.ok || body.success === false) {
    const err = new Error(body.message || `Request failed (${response.status})`);
    err.code = body.meta?.code || body.code;
    err.status = response.status;
    throw err;
  }

  // Newer endpoints use the { success, data, message, meta } envelope, but the
  // six original controllers still answer with a bare array or an ad-hoc object
  // (e.g. /api/categories/tree). Accept both so callers always get `data`.
  if (Array.isArray(body)) return { data: body, meta: {}, message: '' };
  if (body.data === undefined) {
    return { data: body, meta: body.meta || {}, message: body.message || '' };
  }

  return { data: body.data, meta: body.meta || {}, message: body.message };
};

export const adminGet = async (path, options = {}) => {
  const token = localStorage.getItem('adminToken');
  const response = await boundedFetch(apiUrl(`/api/admin${path}`), { ...options, headers: authHeaders(false) });
  if (token !== localStorage.getItem('adminToken')) throw new Error('Admin session changed. Sign in again.');
  return handle(response);
};

/** Fetch a private admin-only file without ever turning it into a public URL. */
export const adminGetBlob = (path) => authGetBlob(`/api/admin${path}`);

/** The same for an admin-guarded file outside /api/admin. */
export const authGetBlob = async (path) => {
  const response = await fetch(apiUrl(path), { headers: authHeaders(false) });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    reportAuditWarning(body, response);
    if (response.status === 401) {
      void disablePushSession('admin');
      rememberSignedOutReason(body.message);
      localStorage.removeItem('adminToken');
      localStorage.removeItem('adminUser');
    }
    const err = new Error(body.message || `File request failed (${response.status})`);
    err.code = body.meta?.code || body.code;
    err.status = response.status;
    throw err;
  }
  reportAuditWarning(null, response);
  const disposition = response.headers.get('content-disposition') || '';
  const filename = disposition.match(/filename="?([^";]+)"?/i)?.[1] || 'ebook.pdf';
  return { blob: await response.blob(), filename };
};

export const adminPatch = async (path, payload = {}) =>
  handle(
    await fetch(apiUrl(`/api/admin${path}`), {
      method: 'PATCH',
      headers: authHeaders(!isFormData(payload)),
      body: isFormData(payload) ? payload : JSON.stringify(payload),
    })
  );

export const adminPost = async (path, payload = {}) =>
  handle(
    await fetch(apiUrl(`/api/admin${path}`), {
      method: 'POST',
      headers: authHeaders(!isFormData(payload)),
      body: isFormData(payload) ? payload : JSON.stringify(payload),
    })
  );

export const adminPut = async (path, payload = {}) =>
  handle(
    await fetch(apiUrl(`/api/admin${path}`), {
      method: 'PUT',
      headers: authHeaders(!isFormData(payload)),
      body: isFormData(payload) ? payload : JSON.stringify(payload),
    })
  );

export const adminDelete = async (path, payload) =>
  handle(await fetch(apiUrl(`/api/admin${path}`), {
    method: 'DELETE',
    headers: authHeaders(payload !== undefined),
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  }));

/** Build a query string, dropping empty/undefined values. */
export const qs = (params = {}) => {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '' && v !== 'All') search.append(k, v);
  });
  const str = search.toString();
  return str ? `?${str}` : '';
};

/* --------------------------------------------------------------------------
 * Generic authenticated calls for admin-guarded endpoints that do NOT live
 * under /api/admin — categories are at /api/categories with requireAdmin.
 * ----------------------------------------------------------------------- */

export const authGet = async (path) =>
  handle(await fetch(apiUrl(path), { headers: authHeaders(false) }));

export const authPost = async (path, payload = {}) =>
  handle(
    await fetch(apiUrl(path), {
      method: 'POST',
      headers: authHeaders(!isFormData(payload)),
      body: isFormData(payload) ? payload : JSON.stringify(payload),
    })
  );

export const authPut = async (path, payload = {}) =>
  handle(
    await fetch(apiUrl(path), {
      method: 'PUT',
      headers: authHeaders(!isFormData(payload)),
      body: isFormData(payload) ? payload : JSON.stringify(payload),
    })
  );

export const authDelete = async (path, payload) =>
  handle(await fetch(apiUrl(path), {
    method: 'DELETE',
    headers: authHeaders(payload !== undefined),
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  }));
