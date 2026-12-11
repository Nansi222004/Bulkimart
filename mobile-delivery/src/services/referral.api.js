import { api } from './apiClient';

/**
 * Referral & Earn (backend routes/referral.routes.js). The rider app's session is the rider programme:
 *   GET  /api/referrals/me          → { canRefer, reason, offer: { schemes }, share: { code, message, appLink }, totals, referrals[] }
 *   GET  /api/referrals/me/:id      → one referral with its steps
 *   GET  /api/referrals/joined      → the code this rider joined with, or null
 *   POST /api/referrals/apply       { code, deviceId } → add a missed code before submitting the application
 *   GET  /api/referrals/check       ?code=&programme=rider → { valid, referrerName?, message? } (no sign-in needed)
 */
const data = (body) => body?.data ?? null;
export const getMyReferrals = () => api.get('/api/referrals/me').then(data);
export const getMyReferral = (id) => api.get(`/api/referrals/me/${encodeURIComponent(String(id))}`).then(data);
export const getJoinedReferral = () => api.get('/api/referrals/joined').then(data);
export const applyReferralCode = (code, deviceId) => api.post('/api/referrals/apply', { code, deviceId }).then(data);
export const checkReferralCode = (code) => api.get(`/api/referrals/check?programme=rider&code=${encodeURIComponent(String(code || ''))}`, { skipAuth: true }).then(data);
