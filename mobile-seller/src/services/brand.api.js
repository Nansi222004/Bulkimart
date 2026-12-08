import { api } from './apiClient';
import { UPLOAD_TIMEOUT_MS } from '../config/env';

// Brand registration (backend routes/seller.routes.js → /api/sellers/brands). A seller with a trademark registers
// the brand with proof; once an admin approves it, only that seller (and other approved sellers of it) can choose it
// as the Brand of a product. Sellers without a trademark use "Generic / Unbranded".

/** { rows: [registrations, newest first], approved: [brand names usable in the product form] } */
export const getMyBrands = () => api.get('/api/sellers/brands').then((body) => ({
  rows: Array.isArray(body?.data?.rows) ? body.data.rows : [],
  approved: Array.isArray(body?.data?.approved) ? body.data.approved : [],
}));

export const BRAND_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];

/** The first thing missing from the registration form, in screen order, or null when it can be sent. */
export const brandFormIssue = (form) => {
  if (String(form.name || '').trim().length < 2) return 'Enter the brand name.';
  if (!form.relation) return 'Say whether you own the trademark or are authorised by the owner.';
  if (!form.trademarkStatus) return 'Say whether the trademark is registered or applied for.';
  if (!/^[A-Za-z0-9/-]{4,30}$/.test(String(form.trademarkNumber || '').trim())) return 'Enter the trademark number (4–30 letters or digits).';
  const cls = String(form.trademarkClass ?? '').trim();
  if (cls && !(Number.isInteger(Number(cls)) && Number(cls) >= 1 && Number(cls) <= 45)) return 'Trademark class must be a number from 1 to 45.';
  if (String(form.holderName || '').trim().length < 2) return 'Enter the trademark holder’s name.';
  if (!form.proof) return form.trademarkStatus === 'applied' ? 'Attach the trademark application receipt.' : 'Attach the trademark registration certificate.';
  if (!BRAND_FILE_TYPES.includes(form.proof.type)) return 'Attach the proof as a PDF, JPG or PNG.';
  if (form.relation === 'authorised' && !form.authorisation) return 'Attach the authorisation letter from the trademark owner.';
  if (form.authorisation && !BRAND_FILE_TYPES.includes(form.authorisation.type)) return 'Attach the authorisation letter as a PDF, JPG or PNG.';
  return null;
};

/** Multipart body for POST /api/sellers/brands: a JSON `payload` field plus `proof` and, for resellers, `authorisation`. */
export const buildBrandFormData = (form) => {
  const fd = new FormData();
  fd.append('payload', JSON.stringify({
    name: String(form.name).trim(), relation: form.relation, trademarkStatus: form.trademarkStatus, trademarkNumber: String(form.trademarkNumber).trim(),
    ...(String(form.trademarkClass ?? '').trim() ? { trademarkClass: Number(form.trademarkClass) } : {}),
    holderName: String(form.holderName).trim(), note: String(form.note || '').trim(),
  }));
  fd.append('proof', { uri: form.proof.uri, name: form.proof.name, type: form.proof.type });
  if (form.relation === 'authorised' && form.authorisation) fd.append('authorisation', { uri: form.authorisation.uri, name: form.authorisation.name, type: form.authorisation.type });
  return fd;
};

export const registerBrand = (form) => api.post('/api/sellers/brands', buildBrandFormData(form), {
  timeout: UPLOAD_TIMEOUT_MS, headers: { 'Content-Type': 'multipart/form-data' }, transformRequest: (data) => data,
}).then((body) => body?.data);

export const withdrawBrand = (brandId) => api.post(`/api/sellers/brands/${encodeURIComponent(brandId)}/withdraw`).then((body) => body?.data);

/**
 * The category fields with the seller's approved brands at the top of the Brand dropdown (the server accepts
 * exactly these; another seller's brand is refused).
 */
export const mergeBrandOptions = (fields, approved = []) => {
  if (!approved.length) return fields;
  return fields.map((f) => {
    if (f.code !== 'brand' || f.fieldType !== 'select') return f;
    const taken = new Set((f.options || []).map((o) => String(o.value).toLowerCase()));
    const own = approved.filter((n) => !taken.has(String(n).toLowerCase())).map((n) => ({ value: n, label: `${n} (your brand)` }));
    return { ...f, options: [...own, ...(f.options || [])] };
  });
};

export const BRAND_STATUS = {
  pending: { label: 'Waiting for review', tone: '#b45309', bg: '#fff7ed' },
  approved: { label: 'Approved', tone: '#15803d', bg: '#f0fdf4' },
  rejected: { label: 'Not approved', tone: '#b91c1c', bg: '#fef2f2' },
  revoked: { label: 'Approval withdrawn', tone: '#b91c1c', bg: '#fef2f2' },
  withdrawn: { label: 'Withdrawn by you', tone: '#475569', bg: '#f1f5f9' },
};
