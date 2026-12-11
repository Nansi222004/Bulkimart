import { api } from './apiClient';

/**
 * Referral & Earn (backend routes/referral.routes.js). The seller app's session is the seller programme:
 *   GET  /api/referrals/me          → { canRefer, reason, offer: { steps, upToPaise }, share: { code, message }, totals, referrals[] }
 *   GET  /api/referrals/me/:id      → one referral with its steps
 *   GET  /api/referrals/joined      → the code this seller joined with, or null
 *   POST /api/referrals/apply       { code, deviceId } → add a missed code before submitting the application
 */
const data = (body) => body?.data ?? null;
export const getMyReferrals = () => api.get('/api/referrals/me').then(data);
export const getMyReferral = (id) => api.get(`/api/referrals/me/${encodeURIComponent(String(id))}`).then(data);
export const getJoinedReferral = () => api.get('/api/referrals/joined').then(data);
export const applyReferralCode = (code, deviceId) => api.post('/api/referrals/apply', { code, deviceId }).then(data);
