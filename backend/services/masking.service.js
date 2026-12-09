import AdminMaskingPolicy, { MASKING_FIELDS } from '../models/AdminMaskingPolicy.js';
import { MASKING_FIELD_LABELS } from '../constants/adminRoleTemplates.js';
import { isSuperAdmin } from '../constants/adminPermissions.js';
import { isRoleAccount } from './adminRbac.service.js';
import { writeAudit } from './adminSecurity.service.js';
import { httpError } from '../utils/response.js';

/**
 * RBAC Phase 2 — Server-side sensitive data masking.
 *
 * Applies consistent masking to phone numbers, emails, addresses, seller contacts/bank,
 * and delivery partner contacts/bank across list APIs, detail APIs, search, reports, and exports.
 * Super Admin and legacy (pre-migration) accounts see unmasked data; RBAC staff see masked
 * values unless their role/staff grants unmasked access for that field category or the
 * masking rule is disabled by the Super Admin.
 */

const DEFAULT_RULES = {
  customer_phone: { enabled: true, showLastDigits: 4 },
  customer_email: { enabled: true, showLastDigits: 0 },
  customer_address: { enabled: true, showLastDigits: 0 },
  seller_contact: { enabled: true, showLastDigits: 4 },
  seller_bank: { enabled: true, showLastDigits: 4 },
  delivery_contact: { enabled: true, showLastDigits: 4 },
  delivery_bank: { enabled: true, showLastDigits: 4 },
};

let policyCache = { doc: null, at: 0 };
const CACHE_TTL_MS = 5000;

export const invalidateMaskingPolicyCache = () => {
  policyCache = { doc: null, at: 0 };
};

export const getMaskingPolicy = async ({ fresh = false } = {}) => {
  if (!fresh && policyCache.doc && Date.now() - policyCache.at < CACHE_TTL_MS) {
    return policyCache.doc;
  }
  const saved = await AdminMaskingPolicy.findById('current').lean().catch(() => null);
  const doc = {
    _id: 'current',
    enabled: saved?.enabled ?? true,
    rules: Object.fromEntries(
      MASKING_FIELDS.map((key) => [
        key,
        {
          enabled: saved?.rules?.[key]?.enabled ?? DEFAULT_RULES[key].enabled,
          showLastDigits: saved?.rules?.[key]?.showLastDigits ?? DEFAULT_RULES[key].showLastDigits,
        },
      ]),
    ),
    revision: saved?.revision || 1,
    note: saved?.note || '',
    updatedAt: saved?.updatedAt || null,
    history: saved?.history || [],
    fields: MASKING_FIELDS.map((key) => ({ key, label: MASKING_FIELD_LABELS[key] || key })),
  };
  policyCache = { doc, at: Date.now() };
  return doc;
};

export const updateMaskingPolicy = async ({ input, actor, meta }) => {
  const note = String(input?.note || '').trim();
  if (note.length < 5 || note.length > 500) {
    throw httpError(400, 'Provide a change reason of 5–500 characters');
  }
  const current = await getMaskingPolicy({ fresh: true });
  const nextEnabled = input?.enabled !== undefined ? Boolean(input.enabled) : current.enabled;
  const nextRules = {};
  for (const key of MASKING_FIELDS) {
    const incoming = input?.rules?.[key];
    const prev = current.rules[key];
    const showLastDigits = incoming?.showLastDigits !== undefined
      ? Math.min(Math.max(Number(incoming.showLastDigits) || 0, 0), 6)
      : prev.showLastDigits;
    nextRules[key] = {
      enabled: incoming?.enabled !== undefined ? Boolean(incoming.enabled) : prev.enabled,
      showLastDigits,
    };
  }
  const before = { enabled: current.enabled, rules: current.rules };
  const updated = await AdminMaskingPolicy.findByIdAndUpdate(
    'current',
    {
      $set: { enabled: nextEnabled, rules: nextRules, note, updatedBy: actor._id, revision: (current.revision || 1) + 1 },
      $push: { history: { $each: [{ revision: current.revision || 1, changedAt: new Date(), changedBy: actor._id, note, before }], $slice: -50 } },
    },
    { upsert: true, returnDocument: 'after', runValidators: true },
  ).lean();
  invalidateMaskingPolicyCache();
  void writeAudit({
    actorId: actor._id,
    actorRole: actor.role,
    category: 'masking',
    action: 'masking.policy_updated',
    outcome: 'success',
    status: 200,
    detail: `Masking policy updated (rev ${updated.revision}): ${note}`.slice(0, 500),
    reason: note,
    before,
    after: { enabled: nextEnabled, rules: nextRules },
    ...(meta || {}),
  });
  return getMaskingPolicy({ fresh: true });
};

/* ------------------------------------------------------------------ masking primitives ------------------------ */

export const maskPhoneValue = (phone, showLast = 4) => {
  if (!phone) return phone;
  const str = String(phone).trim();
  const digits = str.replace(/\D/g, '');
  if (!digits) return str;
  const keep = Math.min(Math.max(Number(showLast) || 4, 0), Math.max(digits.length - 2, 0));
  if (digits.length <= keep) return '•'.repeat(digits.length);
  return `${'•'.repeat(Math.max(digits.length - keep, 4))}${digits.slice(-keep)}`;
};

export const maskEmailValue = (email) => {
  if (!email) return email;
  const str = String(email).trim();
  const at = str.indexOf('@');
  if (at <= 0) return '•••';
  const local = str.slice(0, at);
  const domain = str.slice(at);
  return `${local[0]}${'•'.repeat(Math.min(Math.max(local.length - 1, 2), 6))}${domain}`;
};

export const maskAddressValue = (addr) => {
  if (!addr) return addr;
  if (typeof addr === 'string') {
    const parts = addr.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length <= 2) return '••••••';
    return `••••••, ${parts.slice(-2).join(', ')}`;
  }
  if (typeof addr !== 'object') return addr;
  const out = { ...addr };
  if (out.name) out.name = `${String(out.name)[0] || ''}•••`;
  if (out.phone) out.phone = maskPhoneValue(out.phone);
  if (out.line1) out.line1 = '••••••';
  if (out.line2) out.line2 = '••••••';
  if (out.address) out.address = '••••••';
  if (out.addressLine1) out.addressLine1 = '••••••';
  if (out.landmark) out.landmark = '••••••';
  if (out.placeName) out.placeName = '••••••';
  return out;
};

export const maskBankDetails = (bank, showLast = 4) => {
  if (!bank || typeof bank !== 'object') return bank;
  const out = { ...bank };
  if (out.accountNo) {
    const s = String(out.accountNo);
    out.accountNo = s.length > showLast ? `${'•'.repeat(Math.max(s.length - showLast, 4))}${s.slice(-showLast)}` : '••••';
  }
  if (out.ifsc) {
    const s = String(out.ifsc);
    out.ifsc = s.length > 4 ? `${s.slice(0, 4)}${'•'.repeat(s.length - 4)}` : '••••';
  }
  if (out.upiId) {
    out.upiId = maskEmailValue(out.upiId);
  }
  return out;
};

/* ------------------------------------------------------------------ viewer capability check ------------------- */

/**
 * Determine which sensitive field categories are masked for this request.
 * Returns a Set of field keys that MUST BE MASKED. Empty set = full unmasked view.
 */
export const resolveMaskedFieldsForRequest = async (req) => {
  const admin = req?.user;
  if (!admin || isSuperAdmin(admin) || !isRoleAccount(admin)) return new Set();
  const policy = await getMaskingPolicy();
  if (!policy.enabled) return new Set();
  const roleUnmasked = new Set([
    ...(req.adminPermissions?.role?.unmaskedFields || []),
    ...(admin.rbac?.unmaskedFields || []),
  ]);
  const masked = new Set();
  for (const field of MASKING_FIELDS) {
    if (policy.rules?.[field]?.enabled && !roleUnmasked.has(field)) {
      masked.add(field);
    }
  }
  return masked;
};

export const hasUnmaskedField = (maskedSet, field) => !maskedSet || !maskedSet.has(field);

/* ------------------------------------------------------------------ record masking ---------------------------- */

const maskUserShape = (u, maskedSet, policy) => {
  if (!u || typeof u !== 'object') return u;
  const out = { ...u };
  const pDigits = policy?.rules?.customer_phone?.showLastDigits ?? 4;
  if (maskedSet.has('customer_phone') && out.phone) out.phone = maskPhoneValue(out.phone, pDigits);
  if (maskedSet.has('customer_phone') && out.userPhone) out.userPhone = maskPhoneValue(out.userPhone, pDigits);
  if (maskedSet.has('customer_email') && out.email) out.email = maskEmailValue(out.email);
  if (out.customer && typeof out.customer === 'object') out.customer = maskUserShape(out.customer, maskedSet, policy);
  if (Array.isArray(out.addresses)) {
    out.addresses = out.addresses.map((a) => {
      let next = a && typeof a.toObject === 'function' ? a.toObject() : { ...a };
      if (maskedSet.has('customer_address')) next = maskAddressValue(next);
      else if (maskedSet.has('customer_phone') && next.phone) next.phone = maskPhoneValue(next.phone, pDigits);
      return next;
    });
  }
  return out;
};

const maskSellerShape = (s, maskedSet, policy) => {
  if (!s || typeof s !== 'object') return s;
  const out = { ...s };
  const sDigits = policy?.rules?.seller_contact?.showLastDigits ?? 4;
  const bDigits = policy?.rules?.seller_bank?.showLastDigits ?? 4;
  if (maskedSet.has('seller_contact')) {
    if (out.phone) out.phone = maskPhoneValue(out.phone, sDigits);
    if (out.storePhone) out.storePhone = maskPhoneValue(out.storePhone, sDigits);
    if (out.sellerPhone && out.sellerPhone !== '—') out.sellerPhone = maskPhoneValue(out.sellerPhone, sDigits);
    if (out.email) out.email = maskEmailValue(out.email);
    if (out.account && typeof out.account === 'object') {
      out.account = {
        ...out.account,
        ...(out.account.phone ? { phone: maskPhoneValue(out.account.phone, sDigits) } : {}),
        ...(out.account.email ? { email: maskEmailValue(out.account.email) } : {}),
      };
    }
    if (out.business?.store && typeof out.business.store === 'object') {
      out.business = {
        ...out.business,
        store: {
          ...out.business.store,
          ...(out.business.store.phone ? { phone: maskPhoneValue(out.business.store.phone, sDigits) } : {}),
          ...(out.business.store.email ? { email: maskEmailValue(out.business.store.email) } : {}),
          ...(out.business.store.address ? { address: '••••••' } : {}),
        },
      };
    }
    if (out.storeDetails && typeof out.storeDetails === 'object') {
      out.storeDetails = {
        ...out.storeDetails,
        ...(out.storeDetails.phone ? { phone: maskPhoneValue(out.storeDetails.phone, sDigits) } : {}),
        ...(out.storeDetails.address ? { address: '••••••' } : {}),
      };
    }
    if (out.userId && typeof out.userId === 'object') {
      out.userId = {
        ...out.userId,
        ...(out.userId.phone ? { phone: maskPhoneValue(out.userId.phone, sDigits) } : {}),
        ...(out.userId.email ? { email: maskEmailValue(out.userId.email) } : {}),
      };
    }
  }
  if (maskedSet.has('seller_bank')) {
    if (out.bankDetails) out.bankDetails = maskBankDetails(out.bankDetails, bDigits);
    if (out.bank) out.bank = maskBankDetails(out.bank, bDigits);
  }
  return out;
};

const maskDeliveryShape = (d, maskedSet, policy) => {
  if (!d || typeof d !== 'object') return d;
  const out = { ...d };
  const dDigits = policy?.rules?.delivery_contact?.showLastDigits ?? 4;
  const bDigits = policy?.rules?.delivery_bank?.showLastDigits ?? 4;
  if (maskedSet.has('delivery_contact')) {
    if (out.phone) out.phone = maskPhoneValue(out.phone, dDigits);
    if (out.riderPhone) out.riderPhone = maskPhoneValue(out.riderPhone, dDigits);
    if (out.email) out.email = maskEmailValue(out.email);
    if (out.account && typeof out.account === 'object') {
      out.account = {
        ...out.account,
        ...(out.account.phone ? { phone: maskPhoneValue(out.account.phone, dDigits) } : {}),
        ...(out.account.email ? { email: maskEmailValue(out.account.email) } : {}),
      };
    }
    if (out.rider && typeof out.rider === 'object' && out.rider.phone) {
      out.rider = { ...out.rider, phone: maskPhoneValue(out.rider.phone, dDigits) };
    }
    if (out.userId && typeof out.userId === 'object') {
      out.userId = {
        ...out.userId,
        ...(out.userId.phone ? { phone: maskPhoneValue(out.userId.phone, dDigits) } : {}),
        ...(out.userId.email ? { email: maskEmailValue(out.userId.email) } : {}),
      };
    }
    if (out.baseLocation && typeof out.baseLocation === 'object') {
      out.baseLocation = { ...out.baseLocation, address: out.baseLocation.address ? '••••••' : out.baseLocation.address, landmark: out.baseLocation.landmark ? '••••••' : out.baseLocation.landmark };
    }
  }
  if (maskedSet.has('delivery_contact') && out.profile?.emergencyContact?.phone) {
    out.profile = { ...out.profile, emergencyContact: { ...out.profile.emergencyContact, phone: maskPhoneValue(out.profile.emergencyContact.phone, dDigits) } };
  }
  if (maskedSet.has('delivery_bank')) {
    if (out.pendingBank) out.pendingBank = maskBankDetails(out.pendingBank, bDigits);
    if (out.bank) out.bank = maskBankDetails(out.bank, bDigits);
    if (out.bankDetails) out.bankDetails = maskBankDetails(out.bankDetails, bDigits);
    if (out.payoutMethod) out.payoutMethod = maskBankDetails(out.payoutMethod, bDigits);
  }
  return out;
};

const maskOrderShape = (o, maskedSet, policy) => {
  if (!o || typeof o !== 'object') return o;
  const out = { ...o };
  const cDigits = policy?.rules?.customer_phone?.showLastDigits ?? 4;
  const sDigits = policy?.rules?.seller_contact?.showLastDigits ?? 4;
  const dDigits = policy?.rules?.delivery_contact?.showLastDigits ?? 4;
  if (maskedSet.has('customer_phone') && out.customerPhone && out.customerPhone !== '—') {
    out.customerPhone = maskPhoneValue(out.customerPhone, cDigits);
  }
  if (out.userId && typeof out.userId === 'object') {
    out.userId = maskUserShape(out.userId, maskedSet, policy);
  }
  if (out.shippingAddress && typeof out.shippingAddress === 'object') {
    if (maskedSet.has('customer_address')) {
      out.shippingAddress = maskAddressValue(out.shippingAddress);
    } else if (maskedSet.has('customer_phone') && out.shippingAddress.phone) {
      out.shippingAddress = { ...out.shippingAddress, phone: maskPhoneValue(out.shippingAddress.phone, cDigits) };
    }
  }
  if (Array.isArray(out.items)) {
    out.items = out.items.map((item) => {
      if (item?.sellerId && typeof item.sellerId === 'object') {
        return { ...item, sellerId: maskSellerShape(item.sellerId, maskedSet, policy) };
      }
      return item;
    });
  }
  if (out.deliveryPartnerId && typeof out.deliveryPartnerId === 'object') {
    const dp = { ...out.deliveryPartnerId };
    if (dp.userId && typeof dp.userId === 'object' && maskedSet.has('delivery_contact')) {
      dp.userId = { ...dp.userId, phone: maskPhoneValue(dp.userId.phone, dDigits) };
    }
    out.deliveryPartnerId = dp;
  }
  if (out.sellerId && typeof out.sellerId === 'object') {
    out.sellerId = maskSellerShape(out.sellerId, maskedSet, policy);
  }
  if (out.pickupAddress && maskedSet.has('seller_contact')) {
    out.pickupAddress = maskAddressValue(out.pickupAddress);
  }
  if (out.dropAddress && maskedSet.has('customer_address')) {
    out.dropAddress = maskAddressValue(out.dropAddress);
  }
  if (out.customerId && typeof out.customerId === 'object') {
    out.customerId = maskUserShape(out.customerId, maskedSet, policy);
  }
  if (out.pickup?.partnerId && typeof out.pickup.partnerId === 'object' && maskedSet.has('delivery_contact')) {
    const p = { ...out.pickup.partnerId };
    if (p.userId && typeof p.userId === 'object') {
      p.userId = { ...p.userId, phone: maskPhoneValue(p.userId.phone, dDigits) };
    }
    out.pickup = { ...out.pickup, partnerId: p };
  }
  if (out.order && typeof out.order === 'object') {
    out.order = maskOrderShape(out.order, maskedSet, policy);
  }
  void sDigits;
  return out;
};

const maskTicketShape = (t, maskedSet, policy) => {
  if (!t || typeof t !== 'object') return t;
  const out = { ...t };
  const cDigits = policy?.rules?.customer_phone?.showLastDigits ?? 4;
  if (maskedSet.has('customer_email') && out.userEmail) out.userEmail = maskEmailValue(out.userEmail);
  if (maskedSet.has('customer_phone') && out.userPhone) out.userPhone = maskPhoneValue(out.userPhone, cDigits);
  if (out.userId && typeof out.userId === 'object') {
    out.userId = maskUserShape(out.userId, maskedSet, policy);
  }
  return out;
};

export const maskPayloadForRequest = async (req, kind, data) => {
  const maskedSet = await resolveMaskedFieldsForRequest(req);
  if (!maskedSet.size || data == null) return data;
  const policy = await getMaskingPolicy();
  const maskOne = (item) => {
    const plain = item && typeof item.toObject === 'function' ? item.toObject() : item;
    if (kind === 'users' || kind === 'customers') return maskUserShape(plain, maskedSet, policy);
    if (kind === 'sellers') return maskSellerShape(plain, maskedSet, policy);
    if (kind === 'delivery') return maskDeliveryShape(plain, maskedSet, policy);
    if (kind === 'orders' || kind === 'returns' || kind === 'parcels') return maskOrderShape(plain, maskedSet, policy);
    if (kind === 'support' || kind === 'tickets') return maskTicketShape(plain, maskedSet, policy);
    if (kind === 'payouts') {
      let next = maskSellerShape(plain, maskedSet, policy);
      next = maskDeliveryShape(next, maskedSet, policy);
      if (maskedSet.has('delivery_bank') && next.destination) next.destination = maskBankDetails(next.destination, policy?.rules?.delivery_bank?.showLastDigits ?? 4);
      if (maskedSet.has('seller_bank') && next.destination) next.destination = maskBankDetails(next.destination, policy?.rules?.seller_bank?.showLastDigits ?? 4);
      return next;
    }
    return plain;
  };
  return Array.isArray(data) ? data.map(maskOne) : maskOne(data);
};
