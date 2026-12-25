import mongoose from 'mongoose';
import SellerLedgerEntry from '../models/SellerLedgerEntry.js';
import Seller from '../models/Seller.js';
import User from '../models/User.js';
import Order from '../models/Order.js';
import ParcelDelivery from '../models/ParcelDelivery.js';
import ServiceApplication from '../models/ServiceApplication.js';
import Service from '../models/Service.js';
import SellerPromotion from '../models/SellerPromotion.js';
import SellerFbbSubscription from '../models/SellerFbbSubscription.js';
import DeliveryPartner from '../models/DeliveryPartner.js';
import TaxSettings from '../models/TaxSettings.js';
import BulkimartInvoice from '../models/BulkimartInvoice.js';
import { SELLER_COURIER_OBLIGATION_TYPES } from '../models/SellerLedgerEntry.js';
import { isSuperAdmin, explicitModulesFor } from '../constants/adminPermissions.js';
import { canDo, effectiveAccess } from './adminRbac.service.js';
import { indianStateByCode, resolveIndianState, INDIAN_STATE_NAMES } from '../utils/indianStates.js';
import { istDate, istDateTime } from '../utils/xlsxReport.js';
import { httpError } from '../utils/response.js';

/**
 * Tax reports, Phase 1 (Bulkimart_Tax_Reports_Admin_Requirements.pdf, reports 1–9, 19, 20, 23, 24, 30).
 *
 * Everything is read from the append-only financial ledger (seller_ledger_entries) — the same books the finance
 * screens use — so a figure here is exactly what the system has booked, never a fresh calculation. Bulkimart sells
 * no goods of its own: its taxable income is its SERVICES (commission, parcel fares, legal/business services, ads,
 * FBB subscription, joining fees, COD fee, cancellation charges). Sellers' product sales are reported separately
 * (reports 19, 20, 23, 24) and are not Bulkimart's turnover.
 *
 * Not decided by these reports (they need Bulkimart's CA, see the PDF's design note): principal/agent treatment of
 * parcel and legal fares, GST TCS (s.52) / GSTR-8, TDS. TCS and TDS show what is booked (0 while the rates are held
 * at 0 "awaiting CA confirmation"). Streams whose GST is not booked separately are flagged "GST not recorded".
 *
 * Money is handled in integer paise throughout. Dates are India days; a refund falls in the month it was booked.
 */

const DAY_MS = 24 * 3600 * 1000;
const IST_MS = 330 * 60 * 1000;
export const MAX_RANGE_DAYS = 400; // one financial year plus a little
export const MAX_ROWS = 20000;

export const paise = (amount) => Math.round(Number(amount) * 100);
export const signed = (e) => (e.direction === 'credit' ? 1 : -1) * paise(e.amount);
export const istMonth = (d) => { const t = new Date(new Date(d).getTime() + IST_MS); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`; };
export const monthLabel = (m) => { const [y, mo] = m.split('-'); return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(mo) - 1]} ${y}`; };
export const sellerName = (s) => s?.storeDetails?.name || s?.businessName || '';
const oid = (v) => (v && mongoose.isValidObjectId(String(v)) ? String(v) : null);
const STANDARD_RATES = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 12, 18, 28];

/** GST rate from the booked amounts, snapped to a standard slab when it is within half a percent. */
export const rateOf = (taxablePaise, gstPaise) => {
  if (gstPaise === null || !taxablePaise) return null;
  const r = Math.round((gstPaise / taxablePaise) * 10000) / 100;
  const slab = STANDARD_RATES.find((s) => Math.abs(s - Math.abs(r)) <= 0.5);
  return slab ?? Math.abs(r);
};

/* ------------------------------------------------------------------------------------------- streams */

/** Bulkimart's income streams, the PDF report each belongs to, and who pays it. */
export const STREAMS = {
  commission: { label: 'Commission on orders', report: 'commission', party: 'seller' },
  cod_fee: { label: 'COD handling fee', report: 'platform_fees', party: 'customer' },
  delivery_charge: { label: 'Customer delivery charge', report: 'platform_fees', party: 'customer' },
  parcel: { label: 'Parcel delivery', report: 'parcel', party: 'customer' },
  legal: { label: 'Legal services (with CA/CS provider)', report: 'legal', party: 'applicant' },
  service_fee: { label: 'Business services (fixed fee)', report: 'legal', party: 'applicant' },
  gst_assistance: { label: 'GST registration assistance', report: 'legal', party: 'seller' },
  advertising: { label: 'Advertising', report: 'other', party: 'seller' },
  fbb_subscription: { label: 'FBB pickup subscription', report: 'subscription', party: 'seller' },
  seller_joining_fee: { label: 'Seller joining fee', report: 'registration', party: 'seller' },
  rider_joining_fee: { label: 'Rider joining fee', report: 'registration', party: 'rider' },
  seller_cancel_penalty: { label: 'Seller cancellation penalty', report: 'other', party: 'seller' },
  rider_cancel_charge: { label: 'Rider cancellation charge', report: 'other', party: 'rider' },
};

const INCOME_ACCOUNTS = ['commission_revenue', 'tax_liability', 'customer_cod_fee', 'customer_delivery', 'parcel_revenue', 'legal_collections',
  'service_collections', 'gst_assistance_collections', 'advertising_cash', 'advertising_tax', 'advertising_revenue', 'fbb_subscription_collections',
  'seller_joining_fee_collections', 'rider_joining_fee_collections', 'seller_cancel_penalty_collections', 'rider_cancel_charge_collections', 'parcel_driver_payable'];
/** The rider's share of a parcel fare, as booked when the parcel (or an extra charge) is delivered. */
const PARCEL_RIDER_SHARE_KEY = /^PARCEL:[^:]+:(driver-earned|charge-.+-driver)$/;

/**
 * Which stream, document and part (own income / GST / gross collected) one ledger entry belongs to, or null.
 * Exported for tests.
 */
export const classifyEntry = (e) => {
  const m = e.metadata || {};
  switch (e.account) {
    case 'commission_revenue':
      return e.serviceApplicationId ? { stream: 'legal', doc: String(e.serviceApplicationId), part: 'own' }
        : e.orderId ? { stream: 'commission', doc: `${e.orderId}:${e.sellerId || ''}`, part: 'own' } : null;
    case 'tax_liability':
      if (e.parcelDeliveryId) return { stream: 'parcel', doc: String(e.parcelDeliveryId), part: 'gst' };
      if (e.serviceApplicationId) return { stream: 'legal', doc: String(e.serviceApplicationId), part: 'gst' };
      if (e.orderId && e.sellerId) return { stream: 'commission', doc: `${e.orderId}:${e.sellerId}`, part: 'gst' };
      if (e.orderId) return { stream: 'cod_fee', doc: String(e.orderId), part: 'gst' };
      return { stream: null, doc: String(e._id), part: 'gst' }; // booked tax we cannot place: reported as unclassified
    case 'customer_cod_fee': return e.orderId ? { stream: 'cod_fee', doc: String(e.orderId), part: 'own' } : null;
    case 'customer_delivery': return e.orderId ? { stream: 'delivery_charge', doc: String(e.orderId), part: 'own' } : null;
    case 'parcel_driver_payable':
      return e.parcelDeliveryId && e.direction === 'credit' && PARCEL_RIDER_SHARE_KEY.test(e.idempotencyKey || '') ? { stream: 'parcel', doc: String(e.parcelDeliveryId), part: 'rider' } : null;
    case 'parcel_revenue': return e.parcelDeliveryId ? { stream: 'parcel', doc: String(e.parcelDeliveryId), part: 'own' } : null;
    case 'legal_collections': return e.serviceApplicationId ? { stream: 'legal', doc: String(e.serviceApplicationId), part: 'gross' } : null;
    case 'service_collections': return e.serviceApplicationId ? { stream: 'service_fee', doc: String(e.serviceApplicationId), part: 'gross' } : null;
    case 'gst_assistance_collections': return e.gstAssistanceRequestId ? { stream: 'gst_assistance', doc: String(e.gstAssistanceRequestId), part: 'gross' } : null;
    case 'advertising_cash': return { stream: 'advertising', doc: String(e.paymentId || e.advertisingCampaignId), part: 'gross' };
    case 'advertising_tax': return { stream: 'advertising', doc: String(e.paymentId || e.advertisingCampaignId), part: 'gst' };
    case 'advertising_revenue': return { stream: 'advertising', doc: String(e.paymentId || e.advertisingCampaignId), part: 'own' };
    case 'fbb_subscription_collections': return { stream: 'fbb_subscription', doc: String(e.fbbSubscriptionId), part: 'gross' };
    case 'seller_joining_fee_collections': return { stream: 'seller_joining_fee', doc: String(m.sellerJoiningFeeId || m.sellerRef || e._id), part: 'gross' };
    case 'rider_joining_fee_collections': return { stream: 'rider_joining_fee', doc: String(m.riderJoiningFeeId || m.partnerId || e._id), part: 'gross' };
    case 'seller_cancel_penalty_collections': return { stream: 'seller_cancel_penalty', doc: String(m.cancellationChargeId || e._id), part: 'gross' };
    case 'rider_cancel_charge_collections': return { stream: 'rider_cancel_charge', doc: String(m.cancellationChargeId || e._id), part: 'gross' };
    default: return null;
  }
};

/* ------------------------------------------------------------------------------------------- filters */

const DAY_RX = /^\d{4}-\d{2}-\d{2}$/;
const DMY_RX = /^(\d{2})-(\d{2})-(\d{4})$/;
export const toIsoDay = (v) => { const s = String(v || '').trim(); if (!s) return ''; if (DAY_RX.test(s)) return s; const m = s.match(DMY_RX); if (m) return `${m[3]}-${m[2]}-${m[1]}`; throw httpError(400, 'Dates must be in DD-MM-YYYY format'); };
export const validDay = (iso) => { const d = new Date(`${iso}T00:00:00.000+05:30`); const t = new Date(d.getTime() + IST_MS); return !Number.isNaN(d.getTime()) && t.toISOString().slice(0, 10) === iso; };

/** "2026-27" → its April–March range; the current FY when none is given. */
export const financialYearRange = (fy, now = new Date()) => {
  let start;
  if (fy) {
    const m = String(fy).match(/^(\d{4})-(\d{2})$/);
    if (!m || (Number(m[1]) + 1) % 100 !== Number(m[2])) throw httpError(400, 'Financial year must look like 2026-27');
    start = Number(m[1]);
  } else {
    const t = new Date(now.getTime() + IST_MS);
    start = t.getUTCMonth() >= 3 ? t.getUTCFullYear() : t.getUTCFullYear() - 1;
  }
  return { fy: `${start}-${String((start + 1) % 100).padStart(2, '0')}`, from: `${start}-04-01`, to: `${start + 1}-03-31` };
};

/** Validated filters. Period = from/to days, else month (YYYY-MM), else the financial year. */
export const parseTaxFilters = (query = {}, now = new Date()) => {
  let from = toIsoDay(query.from), to = toIsoDay(query.to);
  const fyRange = financialYearRange(query.fy || undefined, now);
  if (!from && !to && query.month) {
    const m = String(query.month).match(/^(\d{4})-(\d{2})$/);
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) throw httpError(400, 'Month must look like 2026-04');
    const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
    from = `${m[1]}-${m[2]}-01`; to = `${m[1]}-${m[2]}-${String(last).padStart(2, '0')}`;
  }
  if (!from) from = fyRange.from;
  if (!to) to = fyRange.to;
  if (!validDay(from) || !validDay(to)) throw httpError(400, 'That date does not exist');
  if (from > to) throw httpError(400, 'The From date is after the To date');
  const fromAt = new Date(`${from}T00:00:00.000+05:30`), toAt = new Date(`${to}T23:59:59.999+05:30`);
  if ((toAt - fromAt) / DAY_MS > MAX_RANGE_DAYS) throw httpError(400, 'Choose at most one financial year');
  const stream = String(query.stream || '').trim();
  if (stream && stream !== 'all' && !STREAMS[stream]) throw httpError(400, 'Unknown income type');
  const gst = ['recorded', 'not_recorded'].includes(query.gst) ? query.gst : '';
  const kind = ['earned', 'reversed'].includes(query.kind) ? query.kind : '';
  const missing = ['gstin', 'pan', 'any'].includes(query.missing) ? query.missing : '';
  const section = /^[a-z0-9_]{1,20}$/.test(String(query.section || '')) ? String(query.section) : '';
  return { fy: query.fy ? fyRange.fy : '', from, to, fromAt, toAt, stream: stream === 'all' ? '' : stream, gst, kind, missing,
    section, search: String(query.search || '').trim().slice(0, 80) };
};

/* ------------------------------------------------------------------------------------------- settings */

const GSTIN_RX = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PAN_RX = /^[A-Z]{5}\d{4}[A-Z]$/;
const TAN_RX = /^[A-Z]{4}\d{5}[A-Z]$/;
export const isValidGstin = (v) => GSTIN_RX.test(String(v || '').trim().toUpperCase());
export const isValidPan = (v) => PAN_RX.test(String(v || '').trim().toUpperCase());
export const isValidTan = (v) => TAN_RX.test(String(v || '').trim().toUpperCase());
/** Invoice prefix: letters, digits, / and -, optionally with {FY} (replaced by e.g. 26-27). */
const PREFIX_RX = /^[A-Z0-9/-]*(\{FY\})?[A-Z0-9/-]*$/;

const EMPTY_SETTINGS = { legalName: '', gstin: '', pan: '', tan: '', panDate: '', stateCode: '', address: '', invoicePrefix: '', creditNotePrefix: '', invoiceMode: '',
  b2clThresholdPaise: null, caApprovedForFiling: false, caApprovalNote: '', version: 0, history: [] };

export const getTaxSettings = async () => {
  const s = await TaxSettings.findById('bulkimart').lean();
  const view = { ...EMPTY_SETTINGS, ...(s || {}) };
  return { ...view, stateName: indianStateByCode(view.stateCode)?.name || '', states: INDIAN_STATE_NAMES.map((name) => ({ name, code: resolveIndianState(name)?.code })) };
};

/** Fields saved by saveTaxSettings, normalised (exported for tests). */
export const normaliseTaxSettings = (input = {}) => {
  const up = (k, max) => String(input[k] ?? '').trim().toUpperCase().slice(0, max);
  const gstin = up('gstin', 15), pan = up('pan', 10), tan = up('tan', 10);
  const legalName = String(input.legalName || '').trim().slice(0, 200);
  const address = String(input.address || '').trim().slice(0, 500);
  const panDate = input.panDate ? toIsoDay(input.panDate) : '';
  const invoicePrefix = up('invoicePrefix', 12).replace('{fy}', '{FY}'), creditNotePrefix = up('creditNotePrefix', 12).replace('{fy}', '{FY}');
  const invoiceMode = ['transaction', 'monthly'].includes(input.invoiceMode) ? input.invoiceMode : '';
  const raw = input.b2clThreshold;
  const b2clThresholdPaise = raw === '' || raw === null || raw === undefined ? null : paise(raw);
  const caApprovedForFiling = input.caApprovedForFiling === true || input.caApprovedForFiling === 'true';
  const caApprovalNote = String(input.caApprovalNote || '').trim().slice(0, 500);
  let stateCode = String(input.stateCode || '').trim();
  if (gstin && !isValidGstin(gstin)) throw httpError(400, 'That GSTIN does not look right (15 characters, e.g. 27ABCDE1234F1Z5)');
  if (pan && !isValidPan(pan)) throw httpError(400, 'That PAN does not look right (10 characters, e.g. ABCDE1234F)');
  if (tan && !isValidTan(tan)) throw httpError(400, 'That TAN does not look right (10 characters, e.g. ABCD12345E)');
  if (panDate && !validDay(panDate)) throw httpError(400, 'That PAN date does not exist');
  if (gstin && !stateCode) stateCode = gstin.slice(0, 2);
  if (stateCode && !indianStateByCode(stateCode)) throw httpError(400, 'Choose a state from the list');
  if (gstin && stateCode && gstin.slice(0, 2) !== stateCode) throw httpError(400, 'The GSTIN\'s first two digits must match the state code');
  if (gstin && pan && gstin.slice(2, 12) !== pan) throw httpError(400, 'The PAN must be the 10 characters inside the GSTIN');
  for (const [label, p] of [['Invoice prefix', invoicePrefix], ['Credit note prefix', creditNotePrefix]]) {
    if (p && !PREFIX_RX.test(p)) throw httpError(400, `${label}: use letters, digits, / and - only (and {FY} for the financial year)`);
    // GST invoice numbers may be at most 16 characters; leave room for a 5-digit running number.
    if (p && p.replace('{FY}', '26-27').length > 11) throw httpError(400, `${label} is too long: with the running number the invoice number must fit in 16 characters`);
  }
  if (invoicePrefix && creditNotePrefix && invoicePrefix === creditNotePrefix) throw httpError(400, 'Invoices and credit notes need different prefixes');
  if (b2clThresholdPaise !== null && (!Number.isSafeInteger(b2clThresholdPaise) || b2clThresholdPaise <= 0)) throw httpError(400, 'The B2CL threshold must be a positive amount');
  if (caApprovedForFiling && caApprovalNote.length < 5) throw httpError(400, 'Say how the CA approved filing (at least 5 characters), e.g. the CA\'s name and the date');
  return { legalName, gstin, pan, tan, panDate, stateCode, address, invoicePrefix, creditNotePrefix, invoiceMode, b2clThresholdPaise, caApprovedForFiling, caApprovalNote };
};

export const saveTaxSettings = async ({ input = {}, actor }) => {
  if (!isSuperAdmin(actor)) throw httpError(403, 'Only a Super Admin can change Bulkimart\'s tax registration');
  const reason = String(input.reason || '').trim().slice(0, 500);
  if (reason.length < 5) throw httpError(400, 'Give a reason (at least 5 characters)');
  const next = normaliseTaxSettings(input);
  const before = await TaxSettings.findById('bulkimart').lean();
  if (input.baseVersion !== undefined && Number(input.baseVersion) !== (before?.version || 0)) throw httpError(409, 'Someone else changed these settings. Reload and try again.');
  const same = (k) => (before?.[k] ?? EMPTY_SETTINGS[k]) === next[k];
  if (before && Object.keys(next).every(same)) throw httpError(409, 'Nothing changed');
  // The series cannot change once a number has been issued from it this financial year.
  for (const [k, kind] of [['invoicePrefix', 'invoice'], ['creditNotePrefix', 'credit_note']]) {
    if (before?.[k] && before[k] !== next[k]) {
      if (await BulkimartInvoice.exists({ kind, financialYear: financialYearRange().fy })) throw httpError(409, `The ${kind === 'invoice' ? 'invoice' : 'credit note'} prefix cannot change in a financial year that already has numbers issued`);
    }
  }
  const version = (before?.version || 0) + 1;
  const doc = await TaxSettings.findOneAndUpdate({ _id: 'bulkimart', version: before?.version || 0 },
    { $set: { ...next, version, updatedBy: actor._id }, $push: { history: { $each: [{ ...next, version, by: actor._id, byName: actor.name || actor.email || '', at: new Date(), reason }], $slice: -50 } } },
    { upsert: !before, returnDocument: 'after' }).lean().catch((e) => { if (e.code === 11000) return null; throw e; });
  if (!doc) throw httpError(409, 'Someone else changed these settings. Reload and try again.');
  return { doc, before: before ? Object.fromEntries(Object.keys(next).map((k) => [k, before[k] ?? EMPTY_SETTINGS[k]])) : null, after: next, reason };
};

/* ------------------------------------------------------------------------------------------- access */

/**
 * Who may do what (PDF section 5): a Super Admin keeps company settings; accounts staff (finance.create / edit)
 * enter records and propose tax rules (finance.manage); a different admin with finance.approve checks them;
 * the CA / Reporting Manager reviews and exports (finance.view + finance.export or reports.export).
 */
export const taxAccess = async (admin) => {
  if (isSuperAdmin(admin)) return { view: true, export: true, settings: true, enter: true, approve: true, rules: true, invoices: true };
  const access = await effectiveAccess(admin);
  // A legacy (pre-roles) account reaches tax data only with its finance permission string (manage_finance).
  if (access.model === 'legacy' && !explicitModulesFor(admin).includes('finance')) return { view: false, export: false, settings: false, enter: false, approve: false, rules: false, invoices: false };
  const view = canDo(access, 'finance.view');
  return { view, export: view && (canDo(access, 'finance.export') || canDo(access, 'reports.export')), settings: false,
    enter: view && (canDo(access, 'finance.create') || canDo(access, 'finance.edit')),
    approve: view && canDo(access, 'finance.approve'),
    rules: view && canDo(access, 'finance.manage'),
    invoices: view && canDo(access, 'finance.manage') };
};

/* ------------------------------------------------------------------------------------------- income register */

export const ledgerRows = (match, select) => SellerLedgerEntry.find(match).select(select).sort({ createdAt: 1, _id: 1 }).lean();

/**
 * Bulkimart's income, one row per (income type, document, month): taxable value, GST, total, Bulkimart's own share,
 * and who paid it. The basis of reports 1–9.
 */
export const buildIncomeRegister = async (f) => {
  const entries = await ledgerRows({ account: { $in: INCOME_ACCOUNTS }, createdAt: { $gte: f.fromAt, $lte: f.toAt } },
    'account type direction amount createdAt metadata idempotencyKey sellerId orderId parcelDeliveryId serviceApplicationId gstAssistanceRequestId advertisingCampaignId advertiserSellerId paymentId fbbSubscriptionId providerId');
  const groups = new Map();
  const unclassified = { count: 0, gstPaise: 0 };
  for (const e of entries) {
    const c = classifyEntry(e);
    if (!c) continue;
    if (!c.stream) { unclassified.count += 1; unclassified.gstPaise += signed(e); continue; }
    const month = istMonth(e.createdAt);
    const key = `${c.stream}|${c.doc}|${month}`;
    let g = groups.get(key);
    if (!g) {
      g = { stream: c.stream, doc: c.doc, month, firstAt: e.createdAt, ownPaise: 0, gstPaise: 0, grossPaise: 0, riderPaise: 0, entries: 0, refs: {} };
      groups.set(key, g);
    }
    g[`${c.part}Paise`] += signed(e);
    g.entries += 1;
    for (const k of ['orderId', 'sellerId', 'parcelDeliveryId', 'serviceApplicationId', 'gstAssistanceRequestId', 'advertisingCampaignId', 'advertiserSellerId', 'fbbSubscriptionId']) if (e[k] && !g.refs[k]) g.refs[k] = String(e[k]);
    for (const k of ['sellerRef', 'sellerId', 'partnerId']) if (e.metadata?.[k] && !g.refs[`meta_${k}`]) g.refs[`meta_${k}`] = String(e.metadata[k]);
  }
  const rows = [...groups.values()];
  const ctx = await loadContext(rows);
  const settings = await TaxSettings.findById('bulkimart').select('stateCode').lean();
  const out = rows.map((g) => finishRow(g, ctx, settings?.stateCode || ''));
  return { rows: out, unclassified, bulkimartStateCode: settings?.stateCode || '' };
};

/** Loads every document and party the rows refer to, in a few batched queries. */
async function loadContext(rows) {
  const ids = (key) => [...new Set(rows.map((g) => g.refs[key]).filter(Boolean))].filter((v) => mongoose.isValidObjectId(v));
  const sellerIds = new Set([...ids('gstAssistanceRequestId'), ...ids('sellerId'), ...ids('advertiserSellerId'), ...ids('meta_sellerRef'), ...ids('meta_sellerId')]);
  const [orders, parcels, apps, promos, subs] = await Promise.all([
    Order.find({ _id: { $in: ids('orderId') } }).select('orderNo userId shippingAddress.state shippingAddress.name').lean(),
    ParcelDelivery.find({ _id: { $in: ids('parcelDeliveryId') } }).select('reference customerId').lean(),
    ServiceApplication.find({ _id: { $in: ids('serviceApplicationId') } }).select('service vendor user applicantType billing.basePaise billing.taxPaise billing.amountPaise').lean(),
    SellerPromotion.find({ _id: { $in: ids('advertisingCampaignId') } }).select('title sellerId').lean(),
    SellerFbbSubscription.find({ _id: { $in: ids('fbbSubscriptionId') } }).select('subscriptionNo sellerId').lean(),
  ]);
  apps.forEach((a) => a.vendor && sellerIds.add(String(a.vendor)));
  promos.forEach((p) => p.sellerId && sellerIds.add(String(p.sellerId)));
  subs.forEach((s) => s.sellerId && sellerIds.add(String(s.sellerId)));
  const partnerIds = ids('meta_partnerId');
  const [sellers, services, partners] = await Promise.all([
    Seller.find({ _id: { $in: [...sellerIds] } }).select('businessName storeDetails.name storeDetails.state gstin pan').lean(),
    Service.find({ _id: { $in: [...new Set(apps.map((a) => String(a.service)))] } }).select('name').lean(),
    DeliveryPartner.find({ _id: { $in: partnerIds } }).select('userId vehicleNo').lean(),
  ]);
  const userIds = [...new Set([...orders.map((o) => o.userId), ...parcels.map((p) => p.customerId), ...apps.map((a) => a.user), ...partners.map((p) => p.userId)].filter(Boolean).map(String))];
  const users = await User.find({ _id: { $in: userIds } }).select('name phone').lean();
  const map = (list) => new Map(list.map((d) => [String(d._id), d]));
  return { orders: map(orders), parcels: map(parcels), apps: map(apps), promos: map(promos), subs: map(subs), sellers: map(sellers), services: map(services), partners: map(partners), users: map(users) };
}

const sellerParty = (s) => (s ? { type: 'Seller', name: sellerName(s), gstin: (s.gstin || '').toUpperCase(), pan: (s.pan || '').toUpperCase(), state: resolveIndianState(s.storeDetails?.state) } : null);

function finishRow(g, ctx, bulkimartState) {
  const def = STREAMS[g.stream];
  let party = null, ref = '', gstRecorded = true, taxable, gst = g.gstPaise, total, own = g.ownPaise;
  const order = ctx.orders.get(g.refs.orderId);
  switch (g.stream) {
    case 'commission':
      party = sellerParty(ctx.sellers.get(g.refs.sellerId)); ref = order?.orderNo || '';
      taxable = own; total = taxable + gst; break;
    case 'cod_fee':
    case 'delivery_charge': {
      const u = ctx.users.get(String(order?.userId || ''));
      party = { type: 'Customer', name: order?.shippingAddress?.name || u?.name || '', gstin: '', pan: '', state: resolveIndianState(order?.shippingAddress?.state) };
      ref = order?.orderNo || '';
      if (g.stream === 'delivery_charge') { gstRecorded = false; gst = null; }
      taxable = own; total = taxable + (gst || 0); break;
    }
    case 'parcel': {
      const p = ctx.parcels.get(g.refs.parcelDeliveryId);
      const u = ctx.users.get(String(p?.customerId || ''));
      party = { type: 'Customer', name: u?.name || '', gstin: '', pan: '', state: null };
      ref = p?.reference || '';
      // GST is charged on the whole fare, so the taxable value is the rider's share + Bulkimart's share.
      taxable = g.riderPaise + own; total = taxable + gst; break;
    }
    case 'legal':
    case 'service_fee': {
      const a = ctx.apps.get(g.refs.serviceApplicationId);
      const vendor = a?.vendor ? ctx.sellers.get(String(a.vendor)) : null;
      party = vendor ? sellerParty(vendor) : { type: 'Customer', name: ctx.users.get(String(a?.user || ''))?.name || '', gstin: '', pan: '', state: null };
      ref = ctx.services.get(String(a?.service || ''))?.name || 'Service';
      total = g.grossPaise;
      if (g.stream === 'service_fee') {
        // GST comes from the fee bill frozen on the application (base + GST = amount).
        const b = a?.billing;
        gst = b?.amountPaise ? Math.round((total * (b.taxPaise || 0)) / b.amountPaise) : 0;
        taxable = total - gst; own = taxable;
      } else taxable = total - gst;
      break;
    }
    case 'advertising': {
      const promo = ctx.promos.get(g.refs.advertisingCampaignId);
      party = sellerParty(ctx.sellers.get(g.refs.advertiserSellerId || String(promo?.sellerId || '')));
      ref = promo?.title || 'Campaign';
      total = g.grossPaise; taxable = total - gst; break;
    }
    case 'fbb_subscription': {
      const s = ctx.subs.get(g.refs.fbbSubscriptionId);
      party = sellerParty(ctx.sellers.get(String(s?.sellerId || ''))); ref = s?.subscriptionNo || '';
      gstRecorded = false; gst = null; total = g.grossPaise; taxable = total; own = total; break;
    }
    case 'gst_assistance':
      party = sellerParty(ctx.sellers.get(g.refs.gstAssistanceRequestId));
      gstRecorded = false; gst = null; total = g.grossPaise; taxable = total; own = total; break;
    case 'seller_joining_fee':
    case 'seller_cancel_penalty':
      party = sellerParty(ctx.sellers.get(g.refs.meta_sellerRef || g.refs.meta_sellerId || g.refs.sellerId));
      ref = g.stream === 'seller_cancel_penalty' ? (order?.orderNo || '') : '';
      gstRecorded = false; gst = null; total = g.grossPaise; taxable = total; own = total; break;
    case 'rider_joining_fee':
    case 'rider_cancel_charge': {
      const r = ctx.partners.get(g.refs.meta_partnerId);
      party = { type: 'Rider', name: ctx.users.get(String(r?.userId || ''))?.name || r?.vehicleNo || '', gstin: '', pan: '', state: null };
      gstRecorded = false; gst = null; total = g.grossPaise; taxable = total; own = total; break;
    }
    default: taxable = own; total = own;
  }
  const partyState = party?.state || null;
  let split = 'undetermined';
  if (gst === null || gst === 0) split = 'none';
  else if (bulkimartState && partyState) split = bulkimartState === partyState.code ? 'cgst_sgst' : 'igst';
  const half = gst ? Math.floor(gst / 2) : 0;
  return {
    stream: g.stream, streamLabel: def.label, report: def.report, month: g.month, date: g.firstAt, ref, docId: g.doc,
    partyType: party?.type || '', partyName: party?.name || '', gstin: party?.gstin || '', pan: party?.pan || '', partyState: partyState?.name || '',
    taxablePaise: taxable, gstPaise: gst, totalPaise: total, ownIncomePaise: own, ratePercent: rateOf(taxable, gst), gstRecorded,
    split, cgstPaise: split === 'cgst_sgst' ? half : 0, sgstPaise: split === 'cgst_sgst' ? gst - half : 0, igstPaise: split === 'igst' ? gst : 0,
    kind: total < 0 || (total === 0 && own < 0) ? 'reversed' : 'earned',
  };
}

const matchesRow = (r, f) => (!f.stream || r.stream === f.stream)
  && (!f.gst || (f.gst === 'recorded' ? r.gstRecorded : !r.gstRecorded))
  && (!f.kind || r.kind === f.kind)
  && (!f.search || `${r.partyName} ${r.gstin} ${r.pan} ${r.ref}`.toLowerCase().includes(f.search.toLowerCase()));

/* ------------------------------------------------------------------------------------------- report catalogue */

export const inr = (p) => (p === null || p === undefined ? null : p / 100);
export const sum = (rows, k) => rows.reduce((s, r) => s + (r[k] || 0), 0);

const registerColumns = [
  { label: 'Date', type: 'date', get: (r) => r.date },
  { label: 'Income type', get: (r) => r.streamLabel },
  { label: 'Reference', get: (r) => r.ref },
  { label: 'Paid by', get: (r) => r.partyType },
  { label: 'Name', get: (r) => r.partyName, width: 28 },
  { label: 'GSTIN', get: (r) => r.gstin },
  { label: 'State', get: (r) => r.partyState },
  { label: 'Taxable value', type: 'rupees', get: (r) => inr(r.taxablePaise) },
  { label: 'GST rate %', type: 'number', get: (r) => r.ratePercent },
  { label: 'GST', type: 'rupees', get: (r) => inr(r.gstPaise) },
  { label: 'CGST', type: 'rupees', get: (r) => inr(r.cgstPaise) },
  { label: 'SGST', type: 'rupees', get: (r) => inr(r.sgstPaise) },
  { label: 'IGST', type: 'rupees', get: (r) => inr(r.igstPaise) },
  { label: 'Total', type: 'rupees', get: (r) => inr(r.totalPaise) },
  { label: 'Bulkimart\'s share', type: 'rupees', get: (r) => inr(r.ownIncomePaise) },
  { label: 'GST booked?', get: (r) => (r.gstRecorded ? 'Yes' : 'No – not recorded') },
  { label: 'Entry', get: (r) => (r.kind === 'reversed' ? 'Refund / reversal' : 'Earned') },
];

const registerReport = (key, number, label, description, streams) => ({
  key, number, label, description, group: 'own', streams, filters: ['period', 'stream', 'gst', 'kind', 'search'],
  run: async (f) => {
    const reg = await buildIncomeRegister(f);
    const rows = reg.rows.filter((r) => streams.includes(r.stream) && matchesRow(r, f)).sort((a, b) => new Date(a.date) - new Date(b.date));
    return { columns: registerColumns, rows, totals: totalsOf(rows), notes: notesFor(rows, reg) };
  },
});

const totalsOf = (rows) => ({ count: rows.length, taxablePaise: sum(rows, 'taxablePaise'), gstPaise: rows.reduce((s, r) => s + (r.gstPaise || 0), 0), totalPaise: sum(rows, 'totalPaise'), ownIncomePaise: sum(rows, 'ownIncomePaise') });

function notesFor(rows, reg) {
  const notes = ['Figures are exactly as booked in Bulkimart\'s financial ledger. For CA review; not a tax opinion.'];
  const noGst = [...new Set(rows.filter((r) => !r.gstRecorded).map((r) => r.streamLabel))];
  if (noGst.length) notes.push(`GST is not booked separately for: ${noGst.join(', ')}. The full amount is shown as taxable value; ask the CA whether GST applies and whether these amounts include it.`);
  if (rows.some((r) => r.gstPaise && r.split === 'undetermined')) notes.push(reg.bulkimartStateCode ? 'CGST/SGST/IGST could not be split for some rows because the payer\'s state is not known.' : 'Set Bulkimart\'s GSTIN and state under Tax settings to split GST into CGST + SGST or IGST.');
  if (rows.some((r) => ['parcel', 'legal'].includes(r.stream))) notes.push('Parcel and legal services: GST is booked on the full fare; the "Bulkimart\'s share" column is Bulkimart\'s own margin. Whether Bulkimart is principal or agent is a CA question.');
  if (reg.unclassified.count) notes.push(`${reg.unclassified.count} GST entr${reg.unclassified.count === 1 ? 'y' : 'ies'} (₹${(reg.unclassified.gstPaise / 100).toFixed(2)}) could not be matched to an income type and are left out; finance should review them.`);
  return notes;
}

const ALL_STREAMS = Object.keys(STREAMS);
const streamsOf = (report) => ALL_STREAMS.filter((s) => STREAMS[s].report === report);

const summaryReport = {
  key: 'own_summary', number: 1, label: 'Bulkimart GST sales & revenue', group: 'own', filters: ['period', 'stream'],
  description: 'Bulkimart\'s own taxable income by type and month: taxable value, GST and Bulkimart\'s share.',
  run: async (f) => {
    const reg = await buildIncomeRegister(f);
    const rows0 = reg.rows.filter((r) => matchesRow(r, { ...f, kind: '', gst: '', search: '' }));
    const by = new Map();
    for (const r of rows0) {
      const k = `${r.month}|${r.stream}`;
      const s = by.get(k) || { month: r.month, stream: r.stream, streamLabel: r.streamLabel, count: 0, taxablePaise: 0, gstPaise: 0, totalPaise: 0, ownIncomePaise: 0, gstRecorded: r.gstRecorded };
      s.count += 1; s.taxablePaise += r.taxablePaise; s.gstPaise += r.gstPaise || 0; s.totalPaise += r.totalPaise; s.ownIncomePaise += r.ownIncomePaise;
      by.set(k, s);
    }
    const rows = [...by.values()].sort((a, b) => a.month.localeCompare(b.month) || ALL_STREAMS.indexOf(a.stream) - ALL_STREAMS.indexOf(b.stream));
    return {
      columns: [
        { label: 'Month', get: (r) => monthLabel(r.month) },
        { label: 'Income type', get: (r) => r.streamLabel },
        { label: 'Entries', type: 'number', get: (r) => r.count },
        { label: 'Taxable value', type: 'rupees', get: (r) => inr(r.taxablePaise) },
        { label: 'GST', type: 'rupees', get: (r) => (r.gstRecorded ? inr(r.gstPaise) : null) },
        { label: 'Total', type: 'rupees', get: (r) => inr(r.totalPaise) },
        { label: 'Bulkimart\'s share', type: 'rupees', get: (r) => inr(r.ownIncomePaise) },
        { label: 'GST booked?', get: (r) => (r.gstRecorded ? 'Yes' : 'No – not recorded') },
      ],
      rows, totals: totalsOf(rows), notes: notesFor(rows0, reg),
    };
  },
};

const outputGstReport = {
  key: 'output_gst', number: 9, label: 'Output GST', group: 'own', filters: ['period', 'stream'],
  description: 'GST booked on Bulkimart\'s own income, by month and GST rate, split into CGST + SGST or IGST.',
  run: async (f) => {
    const reg = await buildIncomeRegister(f);
    const rows0 = reg.rows.filter((r) => r.gstRecorded && matchesRow(r, { ...f, kind: '', gst: '', search: '' }));
    const by = new Map();
    for (const r of rows0) {
      const k = `${r.month}|${r.ratePercent ?? ''}|${r.split}`;
      const s = by.get(k) || { month: r.month, ratePercent: r.ratePercent, split: r.split, count: 0, taxablePaise: 0, gstPaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
      s.count += 1; for (const x of ['taxablePaise', 'gstPaise', 'cgstPaise', 'sgstPaise', 'igstPaise']) s[x] += r[x] || 0;
      by.set(k, s);
    }
    const SPLIT = { cgst_sgst: 'CGST + SGST (same state)', igst: 'IGST (other state)', undetermined: 'Not split (state unknown)', none: 'No GST' };
    const rows = [...by.values()].sort((a, b) => a.month.localeCompare(b.month) || (a.ratePercent ?? 0) - (b.ratePercent ?? 0));
    return {
      columns: [
        { label: 'Month', get: (r) => monthLabel(r.month) },
        { label: 'GST rate %', type: 'number', get: (r) => r.ratePercent },
        { label: 'Type', get: (r) => SPLIT[r.split] },
        { label: 'Entries', type: 'number', get: (r) => r.count },
        { label: 'Taxable value', type: 'rupees', get: (r) => inr(r.taxablePaise) },
        { label: 'CGST', type: 'rupees', get: (r) => inr(r.cgstPaise) },
        { label: 'SGST', type: 'rupees', get: (r) => inr(r.sgstPaise) },
        { label: 'IGST', type: 'rupees', get: (r) => inr(r.igstPaise) },
        { label: 'Total GST', type: 'rupees', get: (r) => inr(r.gstPaise) },
      ],
      rows, totals: { count: rows0.length, taxablePaise: sum(rows, 'taxablePaise'), gstPaise: sum(rows, 'gstPaise') }, notes: notesFor(rows0, reg),
    };
  },
};

/* ------------------------------------------------------------------------------------------- seller reports */

async function sellerFilterIds(f) {
  if (!f.search) return null;
  const rx = new RegExp(f.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  return (await Seller.find({ $or: [{ businessName: rx }, { 'storeDetails.name': rx }, { gstin: rx }, { pan: rx }] }).select('_id').limit(500).lean()).map((s) => s._id);
}

const sellerColumns = [
  { label: 'Seller', get: (r) => r.sellerName, width: 28 },
  { label: 'GSTIN', get: (r) => r.gstin },
  { label: 'PAN', get: (r) => r.pan },
  { label: 'State', get: (r) => r.state },
];

const vendorSalesReport = {
  key: 'vendor_sales', number: 19, label: 'Seller gross sales & transactions', group: 'marketplace', filters: ['period', 'search'],
  description: 'Each seller\'s product sales booked in the period, returns, net sales, Bulkimart\'s commission and the seller\'s earning. Sellers\' sales are not Bulkimart\'s revenue.',
  run: async (f) => {
    const sellerIds = await sellerFilterIds(f);
    const entries = await ledgerRows({ sellerId: sellerIds ? { $in: sellerIds } : { $exists: true }, orderId: { $exists: true }, createdAt: { $gte: f.fromAt, $lte: f.toAt },
      account: { $in: ['merchandise_gross', 'commission_revenue', 'tax_liability', 'tcs_liability', 'tds_liability', 'seller_payable'] } },
    'sellerId orderId account type direction amount metadata');
    const by = new Map();
    for (const e of entries) {
      if (e.account === 'seller_payable' && !['order_earning', 'reversal', 'same_day_incentive', 'self_delivery_fee'].includes(e.type)) continue;
      const k = String(e.sellerId);
      const s = by.get(k) || { sellerId: k, orders: new Set(), grossPaise: 0, returnsPaise: 0, taxablePaise: 0, commissionPaise: 0, commissionGstPaise: 0, tcsPaise: 0, tdsPaise: 0, earningPaise: 0 };
      const v = signed(e);
      if (e.account === 'merchandise_gross') {
        if (e.direction === 'credit') { s.grossPaise += v; s.orders.add(String(e.orderId)); } else s.returnsPaise -= v;
        const t = Number.isSafeInteger(e.metadata?.taxableValuePaise) ? e.metadata.taxableValuePaise : paise(e.amount);
        s.taxablePaise += (e.direction === 'credit' ? 1 : -1) * t;
      } else if (e.account === 'commission_revenue') s.commissionPaise += v;
      else if (e.account === 'tax_liability') s.commissionGstPaise += v;
      else if (e.account === 'tcs_liability') s.tcsPaise += v;
      else if (e.account === 'tds_liability') s.tdsPaise += v;
      else s.earningPaise += v;
      by.set(k, s);
    }
    const sellers = new Map((await Seller.find({ _id: { $in: [...by.keys()] } }).select('businessName storeDetails.name storeDetails.state gstin pan').lean()).map((s) => [String(s._id), s]));
    const rows = [...by.values()].map((s) => {
      const sel = sellers.get(s.sellerId) || {};
      return { ...s, orders: s.orders.size, netPaise: s.grossPaise - s.returnsPaise, productGstPaise: (s.grossPaise - s.returnsPaise) - s.taxablePaise,
        sellerName: sellerName(sel), gstin: (sel.gstin || '').toUpperCase(), pan: (sel.pan || '').toUpperCase(), state: resolveIndianState(sel.storeDetails?.state)?.name || sel.storeDetails?.state || '' };
    }).sort((a, b) => b.netPaise - a.netPaise);
    return {
      columns: [...sellerColumns,
        { label: 'Orders', type: 'number', get: (r) => r.orders },
        { label: 'Gross sales', type: 'rupees', get: (r) => inr(r.grossPaise) },
        { label: 'Returns refunded', type: 'rupees', get: (r) => inr(r.returnsPaise) },
        { label: 'Net sales', type: 'rupees', get: (r) => inr(r.netPaise) },
        { label: 'Taxable value', type: 'rupees', get: (r) => inr(r.taxablePaise) },
        { label: 'Product GST (seller\'s)', type: 'rupees', get: (r) => inr(r.productGstPaise) },
        { label: 'Bulkimart commission', type: 'rupees', get: (r) => inr(r.commissionPaise) },
        { label: 'GST on commission', type: 'rupees', get: (r) => inr(r.commissionGstPaise) },
        { label: 'TCS booked', type: 'rupees', get: (r) => inr(r.tcsPaise) },
        { label: 'TDS booked', type: 'rupees', get: (r) => inr(r.tdsPaise) },
        { label: 'Seller earning', type: 'rupees', get: (r) => inr(r.earningPaise) },
      ],
      rows, totals: { count: rows.length, grossPaise: sum(rows, 'grossPaise'), netPaise: sum(rows, 'netPaise'), commissionPaise: sum(rows, 'commissionPaise') },
      notes: ['Orders appear once their money is booked (delivered / completed orders); returns in the month they were refunded.',
        'TCS and TDS are booked at 0% until Bulkimart\'s CA confirms them (GST TCS s.52, TDS s.194-O).'],
    };
  },
};

/** Moves between a seller's own buckets (hold released, payout requested): not money earned or paid. */
const isBucketMove = (e) => e.type === 'payout_reservation' || /:RELEASE:/.test(e.idempotencyKey || '') || (e.type === 'payout_settlement' && e.direction === 'credit');

const vendorSettlementReport = {
  key: 'vendor_settlement', number: 20, label: 'Seller settlement & payable', group: 'marketplace', filters: ['period', 'search'],
  description: 'What each seller earned in the period, deductions, what was paid out, and what Bulkimart still owes them at the end of the period.',
  run: async (f) => {
    const sellerIds = await sellerFilterIds(f);
    const match = { sellerId: sellerIds ? { $in: sellerIds } : { $exists: true }, account: 'seller_payable', type: { $nin: SELLER_COURIER_OBLIGATION_TYPES }, createdAt: { $lte: f.toAt } };
    const entries = await ledgerRows(match, 'sellerId type direction amount bucket createdAt idempotencyKey');
    const by = new Map();
    for (const e of entries) {
      const k = String(e.sellerId);
      const s = by.get(k) || { sellerId: k, earnedPaise: 0, deductionsPaise: 0, paidPaise: 0, held: 0, eligible: 0, reserved: 0, pending: 0, settled: 0 };
      const v = signed(e);
      s[e.bucket] = (s[e.bucket] || 0) + v;
      if (e.createdAt >= f.fromAt && !isBucketMove(e)) {
        if (e.type === 'payout_settlement') s.paidPaise -= v;
        else if (v > 0) s.earnedPaise += v;
        else s.deductionsPaise -= v;
      }
      by.set(k, s);
    }
    const sellers = new Map((await Seller.find({ _id: { $in: [...by.keys()] } }).select('businessName storeDetails.name storeDetails.state gstin pan').lean()).map((s) => [String(s._id), s]));
    const rows = [...by.values()].map((s) => {
      const sel = sellers.get(s.sellerId) || {};
      return { ...s, payablePaise: (s.held || 0) + (s.eligible || 0) + (s.pending || 0) + (s.reserved || 0),
        sellerName: sellerName(sel), gstin: (sel.gstin || '').toUpperCase(), pan: (sel.pan || '').toUpperCase(), state: resolveIndianState(sel.storeDetails?.state)?.name || '' };
    }).filter((r) => r.earnedPaise || r.deductionsPaise || r.paidPaise || r.payablePaise).sort((a, b) => b.payablePaise - a.payablePaise);
    return {
      columns: [...sellerColumns,
        { label: 'Earned in period', type: 'rupees', get: (r) => inr(r.earnedPaise) },
        { label: 'Refunds & deductions in period', type: 'rupees', get: (r) => inr(r.deductionsPaise) },
        { label: 'Paid out in period', type: 'rupees', get: (r) => inr(r.paidPaise) },
        { label: 'On hold (not yet releasable)', type: 'rupees', get: (r) => inr((r.held || 0) + (r.pending || 0)) },
        { label: 'Ready to pay', type: 'rupees', get: (r) => inr(r.eligible) },
        { label: 'In a payout request', type: 'rupees', get: (r) => inr(r.reserved) },
        { label: 'Total payable at period end', type: 'rupees', get: (r) => inr(r.payablePaise) },
      ],
      rows, totals: { count: rows.length, earnedPaise: sum(rows, 'earnedPaise'), paidPaise: sum(rows, 'paidPaise'), payablePaise: sum(rows, 'payablePaise') },
      notes: ['Balances are as at the end of the chosen period. A negative payable means the seller owes Bulkimart (for example after a refund).'],
    };
  },
};

const vendorTaxProfileReport = {
  key: 'vendor_tax_profile', number: 23, label: 'Seller PAN / GSTIN / tax details', group: 'marketplace', filters: ['missing', 'search'],
  description: 'Every seller\'s tax details: GSTIN and PAN (and whether they look valid), state, GST choice and the tax documents uploaded.',
  run: async (f) => {
    const q = { status: { $ne: 'incomplete' } };
    if (f.search) { const rx = new RegExp(f.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); q.$or = [{ businessName: rx }, { 'storeDetails.name': rx }, { gstin: rx }, { pan: rx }]; }
    const list = await Seller.find(q).select('businessName businessType storeDetails.name storeDetails.state gstin pan gstRegistrationChoice documents.type status approvedAt').sort({ approvedAt: -1, _id: -1 }).limit(MAX_ROWS).lean();
    let rows = list.map((s) => {
      const gstin = (s.gstin || '').trim().toUpperCase(), pan = (s.pan || '').trim().toUpperCase();
      const docs = new Set((s.documents || []).map((d) => d.type));
      const gstState = gstin ? indianStateByCode(gstin.slice(0, 2))?.name || '' : '';
      const storeState = resolveIndianState(s.storeDetails?.state)?.name || s.storeDetails?.state || '';
      return { sellerName: sellerName(s), businessType: s.businessType || '', status: s.status, gstin, gstinValid: gstin ? isValidGstin(gstin) : null, pan, panValid: pan ? isValidPan(pan) : null,
        panMatchesGstin: gstin && pan ? gstin.slice(2, 12) === pan : null, state: storeState, gstState, stateMismatch: Boolean(gstState && storeState && gstState !== storeState),
        gstChoice: { has_gstin: 'Has GSTIN', assistance: 'Wants GST help', without_gstin: 'No GSTIN' }[s.gstRegistrationChoice] || '',
        panDoc: docs.has('pan_card'), gstDoc: docs.has('gstin_cert') || docs.has('gst_certificate') };
    });
    if (f.missing === 'gstin') rows = rows.filter((r) => !r.gstin || !r.gstinValid);
    if (f.missing === 'pan') rows = rows.filter((r) => !r.pan || !r.panValid);
    if (f.missing === 'any') rows = rows.filter((r) => !r.gstin || !r.gstinValid || !r.pan || !r.panValid || r.panMatchesGstin === false || r.stateMismatch);
    const yn = (v) => (v === null ? '' : v ? 'Yes' : 'No');
    return {
      columns: [
        { label: 'Seller', get: (r) => r.sellerName, width: 28 },
        { label: 'Business type', get: (r) => r.businessType },
        { label: 'Status', get: (r) => r.status },
        { label: 'GST choice', get: (r) => r.gstChoice },
        { label: 'GSTIN', get: (r) => r.gstin },
        { label: 'GSTIN looks valid', get: (r) => yn(r.gstinValid) },
        { label: 'PAN', get: (r) => r.pan },
        { label: 'PAN looks valid', get: (r) => yn(r.panValid) },
        { label: 'PAN matches GSTIN', get: (r) => yn(r.panMatchesGstin) },
        { label: 'Store state', get: (r) => r.state },
        { label: 'GSTIN state', get: (r) => r.gstState },
        { label: 'State mismatch', get: (r) => (r.stateMismatch ? 'Yes' : '') },
        { label: 'PAN card uploaded', get: (r) => yn(r.panDoc) },
        { label: 'GST certificate uploaded', get: (r) => yn(r.gstDoc) },
      ],
      rows, totals: { count: rows.length, missingGstin: rows.filter((r) => !r.gstin).length, missingPan: rows.filter((r) => !r.pan).length },
      notes: ['"Looks valid" checks the format only (15-character GSTIN, 10-character PAN). It is not a check against the GST portal.'],
    };
  },
};

const RECON_ACCOUNTS = ['merchandise_gross', 'seller_payable', 'commission_revenue', 'tax_liability', 'tcs_liability', 'tds_liability', 'customer_delivery', 'customer_cod_fee', 'platform_discount_expense'];

const marketplaceReconReport = {
  key: 'marketplace_recon', number: 24, label: 'Marketplace money summary', group: 'marketplace', filters: ['period'],
  description: 'Month by month: sellers\' sales and returns, what sellers earned, Bulkimart\'s commission and fees, TCS/TDS booked and payouts made.',
  run: async (f) => {
    const entries = await ledgerRows({ account: { $in: RECON_ACCOUNTS }, orderId: { $exists: true }, createdAt: { $gte: f.fromAt, $lte: f.toAt } }, 'account type direction amount createdAt sellerId');
    const payouts = await ledgerRows({ account: 'seller_payable', type: 'payout_settlement', createdAt: { $gte: f.fromAt, $lte: f.toAt } }, 'direction amount createdAt');
    const by = new Map();
    const row = (m) => { if (!by.has(m)) by.set(m, { month: m, salesPaise: 0, returnsPaise: 0, sellerEarnedPaise: 0, commissionPaise: 0, commissionGstPaise: 0, codFeePaise: 0, codFeeGstPaise: 0, deliveryPaise: 0, discountPaise: 0, tcsPaise: 0, tdsPaise: 0, payoutsPaise: 0 }); return by.get(m); };
    for (const e of entries) {
      const r = row(istMonth(e.createdAt)), v = signed(e);
      switch (e.account) {
        case 'merchandise_gross': if (e.direction === 'credit') r.salesPaise += v; else r.returnsPaise -= v; break;
        case 'seller_payable': if (['order_earning', 'same_day_incentive', 'self_delivery_fee'].includes(e.type) || (e.type === 'reversal')) r.sellerEarnedPaise += v; break;
        case 'commission_revenue': r.commissionPaise += v; break;
        case 'tax_liability': if (e.sellerId) r.commissionGstPaise += v; else r.codFeeGstPaise += v; break;
        case 'customer_cod_fee': r.codFeePaise += v; break;
        case 'customer_delivery': r.deliveryPaise += v; break;
        case 'platform_discount_expense': r.discountPaise += v; break;
        case 'tcs_liability': r.tcsPaise += v; break;
        case 'tds_liability': r.tdsPaise += v; break;
        default: break;
      }
    }
    for (const p of payouts) row(istMonth(p.createdAt)).payoutsPaise += -signed(p);
    const rows = [...by.values()].sort((a, b) => a.month.localeCompare(b.month));
    return {
      columns: [
        { label: 'Month', get: (r) => monthLabel(r.month) },
        { label: 'Seller sales (gross)', type: 'rupees', get: (r) => inr(r.salesPaise) },
        { label: 'Returns refunded', type: 'rupees', get: (r) => inr(r.returnsPaise) },
        { label: 'Seller earnings booked', type: 'rupees', get: (r) => inr(r.sellerEarnedPaise) },
        { label: 'Commission', type: 'rupees', get: (r) => inr(r.commissionPaise) },
        { label: 'GST on commission', type: 'rupees', get: (r) => inr(r.commissionGstPaise) },
        { label: 'COD fee', type: 'rupees', get: (r) => inr(r.codFeePaise) },
        { label: 'GST on COD fee', type: 'rupees', get: (r) => inr(r.codFeeGstPaise) },
        { label: 'Delivery charges', type: 'rupees', get: (r) => inr(r.deliveryPaise) },
        { label: 'Bulkimart-funded discounts', type: 'rupees', get: (r) => inr(r.discountPaise) },
        { label: 'TCS booked', type: 'rupees', get: (r) => inr(r.tcsPaise) },
        { label: 'TDS booked', type: 'rupees', get: (r) => inr(r.tdsPaise) },
        { label: 'Seller payouts made', type: 'rupees', get: (r) => inr(r.payoutsPaise) },
      ],
      rows, totals: { count: rows.length, salesPaise: sum(rows, 'salesPaise'), payoutsPaise: sum(rows, 'payoutsPaise') },
      notes: ['From the financial ledger. Customer payments at the payment gateway are reconciled separately under Finance.',
        'TCS and TDS stay at 0 until Bulkimart\'s CA confirms whether and at what rate they apply.'],
    };
  },
};

export const TAX_REPORTS = [
  summaryReport,
  registerReport('parcel_gst', 2, 'Parcel delivery GST', 'Every parcel delivery booked: fare without GST, GST, and Bulkimart\'s share after the rider\'s earning.', ['parcel']),
  registerReport('legal_gst', 3, 'Legal & business services GST', 'Legal services with a CA/CS provider, fixed-fee business services (Company Setup, Trademark, FSSAI…) and GST registration help.', streamsOf('legal')),
  registerReport('platform_fees', 4, 'Platform fees (COD fee, delivery charge)', 'Fees customers pay Bulkimart on orders: the COD handling fee (with GST) and the delivery charge.', streamsOf('platform_fees')),
  registerReport('commission_gst', 5, 'Commission GST', 'Commission Bulkimart earns from sellers on each order, and the GST on it. Refunded orders show as reversals.', ['commission']),
  registerReport('registration_fees', 6, 'Joining (registration) fees', 'Seller and rider joining fees collected by Bulkimart, and refunds.', streamsOf('registration')),
  registerReport('subscription_fees', 7, 'Subscription fees (FBB pickup)', 'FBB pickup subscription packages sellers buy, and refunds.', streamsOf('subscription')),
  registerReport('other_income', 8, 'Advertising & other income', 'Advertising campaigns (with GST) and cancellation charges.', streamsOf('other')),
  outputGstReport,
  vendorSalesReport,
  vendorSettlementReport,
  vendorTaxProfileReport,
  marketplaceReconReport,
];

export const findReport = (key) => TAX_REPORTS.find((r) => r.key === key) || (() => { throw httpError(404, 'Unknown tax report'); })();

/* ------------------------------------------------------------------------------------------- running */

const cell = (c, r) => {
  const v = c.get(r);
  if (c.type === 'date') return istDate(v);
  if (c.type === 'datetime') return istDateTime(v);
  if (c.type === 'rupees' || c.type === 'number') return v === null || v === undefined || v === '' ? null : Number(v);
  return v === null || v === undefined ? '' : String(v);
};

export const taxReportCatalogue = async (admin) => {
  const access = await taxAccess(admin);
  if (!access.view) throw httpError(403, 'You do not have permission to view tax reports');
  return {
    access,
    reports: TAX_REPORTS.map((r) => ({ key: r.key, number: r.number, label: r.label, description: r.description, group: r.group, filters: r.filters,
      streams: (r.streams || (r.filters.includes('stream') ? ALL_STREAMS : [])).map((s) => ({ key: s, label: STREAMS[s].label })), sections: r.sections || [] })),
    draft: !(await TaxSettings.findById('bulkimart').select('caApprovedForFiling').lean())?.caApprovedForFiling,
    pending: [],
  };
};

/** Runs one report. `exportAll` keeps every row (up to MAX_ROWS) instead of one page. */
export const runTaxReport = async ({ req, key, query = {}, exportAll = false, now = new Date() }) => {
  const report = findReport(key);
  const access = await taxAccess(req.user);
  if (!access.view) throw httpError(403, 'You do not have permission to view tax reports');
  if (exportAll && !access.export) throw httpError(403, 'You do not have permission to download tax reports');
  // A whole-year report ignores month and custom dates.
  const f = parseTaxFilters(report.filters.includes('fy') ? { fy: financialYearRange(query.fy || undefined, now).fy } : query, now);
  const out = await report.run(f, { now });
  const settings = await TaxSettings.findById('bulkimart').select('caApprovedForFiling caApprovalNote').lean();
  const draft = !settings?.caApprovedForFiling;
  if (draft) out.notes = [DRAFT_NOTE, ...(out.notes || [])];
  if (out.rows.length > MAX_ROWS) throw httpError(413, `This report has ${out.rows.length} rows. Narrow the period to download it.`, { code: 'EXPORT_TOO_LARGE' });
  const limit = exportAll ? out.rows.length || 1 : Math.min(Math.max(Number(query.limit) || 50, 1), 200);
  const page = exportAll ? 1 : Math.max(Number(query.page) || 1, 1);
  const slice = out.rows.slice((page - 1) * limit, page * limit);
  return {
    report: { key: report.key, number: report.number, label: report.label, description: report.description },
    filters: { fy: f.fy, from: f.from, to: f.to, stream: f.stream, gst: f.gst, kind: f.kind, missing: f.missing, section: f.section, search: f.search },
    columns: out.columns.map((c) => ({ label: c.label, type: c.type || 'text', width: c.width })),
    rows: slice.map((r) => out.columns.map((c) => cell(c, r))),
    totals: out.totals,
    notes: out.notes || [],
    total: out.rows.length, page, limit, pages: Math.max(1, Math.ceil(out.rows.length / limit)),
    canExport: access.export,
    draft,
  };
};

export const DRAFT_NOTE = 'DRAFT – Pending CA Review: not for statutory filing until a Super Admin marks the tax set-up as CA-approved (Tax settings).';

const dmy = (iso) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
export const describeTaxFilters = (out) => {
  const f = out.filters;
  const parts = [`Period: ${dmy(f.from)} to ${dmy(f.to)} (India time)${f.fy ? `, FY ${f.fy}` : ''}`];
  if (f.stream) parts.push(`Income type: ${STREAMS[f.stream]?.label}`);
  if (f.gst) parts.push(f.gst === 'recorded' ? 'GST booked only' : 'GST not booked only');
  if (f.kind) parts.push(f.kind === 'earned' ? 'Earned only' : 'Refunds / reversals only');
  if (f.missing) parts.push(`Missing: ${f.missing === 'any' ? 'any detail' : f.missing.toUpperCase()}`);
  if (f.section) parts.push(`Table: ${(findReport(out.report.key).sections || []).find((x) => x.key === f.section)?.label || f.section}`);
  if (f.search) parts.push(`Search: "${f.search}"`);
  return parts.join(' · ');
};

/** Report 30's workbook: the annual summary, then every other report for the financial year, for the CA. */
export const annualCaExport = async ({ req, fy, now = new Date() }) => {
  const access = await taxAccess(req.user);
  if (!access.export) throw httpError(403, 'You do not have permission to download tax reports');
  const range = financialYearRange(fy || undefined, now);
  const settings = await getTaxSettings();
  const sheets = [{
    sheet: 'About', title: `Bulkimart annual tax summary FY ${range.fy}`,
    meta: [['Legal name', settings.legalName || '(not set)'], ['GSTIN', settings.gstin || '(not set)'], ['PAN', settings.pan || '(not set)'], ['TAN', settings.tan || '(not set)'],
      ['State', settings.stateName || '(not set)'], ['Address', settings.address || '(not set)'], ['Period', `${dmy(range.from)} to ${dmy(range.to)}`],
      ['Status', settings.caApprovedForFiling ? `CA-approved for filing: ${settings.caApprovalNote}` : DRAFT_NOTE]],
    columns: [{ label: 'Note', width: 120 }],
    rows: [['Figures are exactly as booked in Bulkimart\'s financial ledger, for CA review. Not a tax opinion.'],
      ['Bulkimart sells no goods of its own. Its own taxable income is its services (sheets 1–9). Sellers\' sales (sheets 19–24) are not Bulkimart\'s turnover.'],
      ['Purchases, challans, filings, TDS certificates, expenses and payee invoices count once approved (staff entries need approval by a different admin; Super Admin entries apply at once). Rates come from the approved tax rules; rules marked "Pending CA Review" are labelled.']],
  }];
  const ordered = [...TAX_REPORTS.filter((r) => r.key === 'annual_summary'), ...TAX_REPORTS.filter((r) => r.key !== 'annual_summary')];
  for (const { key } of ordered) {
    const out = await runTaxReport({ req, key, query: { fy: range.fy }, exportAll: true, now });
    sheets.push({ sheet: `${out.report.number} ${out.report.label}`.slice(0, 31), title: `Report ${out.report.number}: ${out.report.label}`,
      meta: [['Filters', describeTaxFilters(out)], ...out.notes.map((n) => ['Note', n])], columns: out.columns, rows: out.rows });
  }
  return { fy: range.fy, sheets };
};

/** Plain CSV (formula-safe) for the CSV download. */
export const toTaxCsv = (columns, rows) => {
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s))) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `\uFEFF${[columns.map((c) => esc(c.label)).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\r\n')}\r\n`;
};

export const _test = { finishRow, istMonth };
