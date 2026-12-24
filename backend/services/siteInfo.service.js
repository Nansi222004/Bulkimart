import SiteInfo from '../models/SiteInfo.js';
import TaxSettings from '../models/TaxSettings.js';
import { DEFAULT_HELPLINE_CONFIG, getActiveHelplineSetting } from './helpline.service.js';
import { httpError } from '../utils/response.js';
import { sellerJoiningFeeTerms } from './sellerJoiningFee.service.js';

const playLink = (id) => `https://play.google.com/store/apps/details?id=${id}`;
const DEFAULT_LINKS = {
  playCustomer: playLink('com.Bulkimart.user'),
  playSeller: playLink('com.Bulkimart.seller'),
  playDelivery: playLink('com.Bulkimart.delivery'),
};
const LINK_HOSTS = {
  playCustomer: 'play.google.com', playSeller: 'play.google.com', playDelivery: 'play.google.com',
  appStoreCustomer: 'apps.apple.com', appStoreSeller: 'apps.apple.com', appStoreDelivery: 'apps.apple.com',
};
const LIMITS = { supportEmail: 254, supportHours: 120, sellerFeesNote: 600 };
export const SITE_INFO_FIELDS = [...Object.keys(LIMITS), ...Object.keys(LINK_HOSTS)];

const view = (row) => Object.fromEntries(SITE_INFO_FIELDS.map((k) => [k, row?.[k] || DEFAULT_LINKS[k] || '']));

/** Kept on their own admin pages, so each is typed once. Only these three values leave those records. */
const sharedDetails = async () => {
  const [company, helpline] = await Promise.all([
    TaxSettings.findById('bulkimart').select('legalName address').lean(),
    getActiveHelplineSetting(),
  ]);
  const phone = helpline.bulkimartHelplineNumber;
  return {
    legalName: company?.legalName || '',
    address: company?.address || '',
    // The built-in sample number is not a real helpline, so the website never prints it.
    supportPhone: phone === DEFAULT_HELPLINE_CONFIG.bulkimartHelplineNumber ? '' : phone,
  };
};

export const getSiteInfoForAdmin = async () => {
  const [row, shared] = await Promise.all([SiteInfo.findById('site').lean(), sharedDetails()]);
  return { ...view(row), ...shared, version: row?.version || 0, updatedAt: row?.updatedAt || null };
};

/** Public: only what the website prints, plus the joining fee a new seller would be asked for today. */
export const getPublicSiteInfo = async () => {
  const [row, shared, fee] = await Promise.all([SiteInfo.findById('site').lean(), sharedDetails(), sellerJoiningFeeTerms().catch(() => null)]);
  return {
    ...view(row),
    ...shared,
    // null = could not be read, so the page says nothing rather than "no fee".
    sellerJoiningFee: fee && (fee.enabled
      ? { enabled: true, feePaise: fee.feePaise, payNowPaise: fee.payNowPaise, deductionPercent: fee.deductionPercent }
      : { enabled: false }),
  };
};

const storeLink = (key, value) => {
  let url;
  try { url = new URL(value); } catch { throw httpError(400, 'App links must be full web links'); }
  if (url.protocol !== 'https:' || url.hostname !== LINK_HOSTS[key] || url.username || url.password) {
    throw httpError(400, `This link must start with https://${LINK_HOSTS[key]}/`);
  }
  return url.toString();
};

export const saveSiteInfo = async (input, adminId) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw httpError(400, 'Website details are required');
  if (!Number.isSafeInteger(input.version) || input.version < 0) throw httpError(400, 'Reload the page before saving');
  const set = {};
  for (const [key, max] of Object.entries(LIMITS)) {
    const value = input[key] ?? '';
    if (typeof value !== 'string' || value.trim().length > max) throw httpError(400, `Check ${key}: text of at most ${max} characters`);
    set[key] = value.trim();
  }
  if (set.supportEmail && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(set.supportEmail)) throw httpError(400, 'Enter a valid support email');
  for (const key of Object.keys(LINK_HOSTS)) {
    const value = input[key] ?? '';
    if (typeof value !== 'string' || value.length > 300) throw httpError(400, 'App links must be at most 300 characters');
    set[key] = value.trim() ? storeLink(key, value.trim()) : '';
  }
  const conflict = () => httpError(409, 'Someone else changed these details. Reload before saving.');
  const update = { ...set, version: input.version + 1, updatedBy: adminId };
  if (input.version === 0) {
    try { await SiteInfo.create({ _id: 'site', ...update }); } catch (error) { if (error.code === 11000) throw conflict(); throw error; }
  } else {
    const row = await SiteInfo.findOneAndUpdate({ _id: 'site', version: input.version }, { $set: update }, { runValidators: true });
    if (!row) throw conflict();
  }
  return getSiteInfoForAdmin();
};
