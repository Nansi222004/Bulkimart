import mongoose from 'mongoose';
import TaxRule from '../models/TaxRule.js';
import TaxEntry from '../models/TaxEntry.js';
import TaxSettings from '../models/TaxSettings.js';
import BulkimartInvoice, { BulkimartInvoiceCounter } from '../models/BulkimartInvoice.js';
import {
  STREAMS, taxAccess, toIsoDay, validDay, paise, istMonth, financialYearRange, isValidGstin, isValidPan, isValidTan, buildIncomeRegister,
} from './taxReports.service.js';
import { storeUpload, removeByReference } from './media.service.js';
import { indianStateByCode, resolveIndianState } from '../utils/indianStates.js';
import { httpError } from '../utils/response.js';
import { isSuperAdmin } from '../constants/adminPermissions.js';

/** Maker-checker applies to staff. The Super Admin is the owner: what they enter or change is approved at once (recorded as such). */
const SELF_NOTE = 'Entered by the Super Admin: approved directly';

/**
 * Tax compliance data behind reports 10–18, 21, 22 and 25–29 (Bulkimart_Tax_Reports_Developer_Reply_Sheet):
 *   – tax rules (GST on each fee, GST TCS, TDS), versioned by effective date, maker-checker, "Pending CA Review";
 *   – the accounts team's entry screens (purchase bills, challans, filings, TDS receivable, expenses, payee invoices);
 *   – Bulkimart's own GST invoices and credit notes for its fees.
 *
 * Nothing about the company or the law is written into code: rates, SAC codes, sections, thresholds, invoice series
 * and the company's identity are all entered in the admin panel. Money is integer paise; days are India days.
 */

const IST_MS = 330 * 60 * 1000;
const istDay = (d) => new Date(new Date(d).getTime() + IST_MS).toISOString().slice(0, 10);
const dayStart = (iso) => new Date(`${iso}T00:00:00.000+05:30`);
const who = (actor) => actor?.name || actor?.email || 'Admin';
const oidOk = (id) => mongoose.isValidObjectId(String(id || ''));
const clean = (v, max = 200) => String(v ?? '').trim().slice(0, max);

/** "Q1".."Q4" of a financial year → its last day. */
const quarterEnd = (fy, q) => {
  const s = Number(fy.slice(0, 4));
  return { Q1: `${s}-06-30`, Q2: `${s}-09-30`, Q3: `${s}-12-31`, Q4: `${s + 1}-03-31` }[q];
};
export const quarterOfMonth = (month) => { const m = Number(month.slice(5, 7)); return m >= 4 && m <= 6 ? 'Q1' : m >= 7 && m <= 9 ? 'Q2' : m >= 10 ? 'Q3' : 'Q4'; };
export const fyOfMonth = (month) => { const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7)); const s = m >= 4 ? y : y - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
const FY_RX = /^(\d{4})-(\d{2})$/;
const isFy = (v) => { const m = String(v).match(FY_RX); return Boolean(m && (Number(m[1]) + 1) % 100 === Number(m[2])); };

/* ================================================================================================ tax rules */

const TDS_PAYEES = ['seller', 'rider', 'professional', 'contractor', 'other'];
const BUSINESS_TYPES = ['individual', 'proprietorship', 'partnership', 'company'];
const RULE_KEY_RX = /^[a-z0-9_]{2,60}$/;

const num = (v, label, { min = 0, max = 100 } = {}) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw httpError(400, `${label} must be a number from ${min} to ${max}`);
  return Math.round(n * 1000) / 1000;
};

/** Validated rule fields for one kind (exported for tests). */
export const normaliseRule = (input = {}) => {
  const kind = input.kind;
  if (!['fee_gst', 'tcs', 'tds'].includes(kind)) throw httpError(400, 'Choose a rule type');
  const effectiveFrom = toIsoDay(input.effectiveFrom);
  if (!effectiveFrom || !validDay(effectiveFrom)) throw httpError(400, 'Give the date the rule starts from');
  const effectiveTo = input.effectiveTo ? toIsoDay(input.effectiveTo) : '';
  if (effectiveTo && (!validDay(effectiveTo) || effectiveTo < effectiveFrom)) throw httpError(400, 'The end date must be on or after the start date');
  const caStatus = input.caStatus === 'ca_approved' ? 'ca_approved' : 'pending_ca';
  const base = { kind, label: clean(input.label, 120), effectiveFrom, effectiveTo, caStatus, notes: clean(input.notes, 1000) };
  if (kind === 'fee_gst') {
    const key = String(input.key || '');
    if (!STREAMS[key]) throw httpError(400, 'Choose which fee this GST rule is for');
    const taxability = ['taxable', 'exempt', 'nil', 'non_gst'].includes(input.taxability) ? input.taxability : '';
    if (!taxability) throw httpError(400, 'Say whether the fee is taxable, exempt, nil-rated or outside GST');
    const sac = clean(input.sac, 8);
    if (sac && !/^\d{4,8}$/.test(sac)) throw httpError(400, 'SAC must be 4 to 8 digits');
    const ratePercent = num(input.ratePercent, 'GST rate', { max: 40 });
    const priceMode = ['inclusive', 'exclusive'].includes(input.priceMode) ? input.priceMode : '';
    if (taxability === 'taxable') {
      if (ratePercent === null || ratePercent <= 0) throw httpError(400, 'Give the GST rate for a taxable fee');
      if (!priceMode) throw httpError(400, 'Say whether the fee\'s price includes GST or GST is added on top');
    }
    const valuation = ['full_fare', 'margin'].includes(input.valuation) ? input.valuation : '';
    return { ...base, key, taxability, sac, ratePercent: taxability === 'taxable' ? ratePercent : 0, priceMode: taxability === 'taxable' ? priceMode : '',
      invoiceRequired: input.invoiceRequired === true || input.invoiceRequired === 'true', rcm: input.rcm === true || input.rcm === 'true', valuation };
  }
  if (kind === 'tcs') {
    const ratePercent = num(input.ratePercent, 'TCS rate', { max: 5 });
    if (ratePercent === null) throw httpError(400, 'Give the TCS rate (total of CGST + SGST, or IGST)');
    const appliesTo = ['registered', 'all'].includes(input.appliesTo) ? input.appliesTo : '';
    if (!appliesTo) throw httpError(400, 'Say which sellers TCS applies to');
    return { ...base, key: 'gst_tcs', ratePercent, appliesTo };
  }
  const key = String(input.key || '').trim().toLowerCase();
  if (!RULE_KEY_RX.test(key)) throw httpError(400, 'Give the TDS rule a short code: lower-case letters, digits and _ (e.g. 194o_sellers)');
  const section = clean(input.section, 20).toUpperCase();
  if (!section) throw httpError(400, 'Give the TDS section (e.g. 194-O)');
  const payeeType = TDS_PAYEES.includes(input.payeeType) ? input.payeeType : '';
  if (!payeeType) throw httpError(400, 'Say who the TDS is deducted from');
  const ratePercent = num(input.ratePercent, 'TDS rate', { max: 40 });
  if (ratePercent === null) throw httpError(400, 'Give the TDS rate when the payee has a PAN');
  const noPanRatePercent = num(input.noPanRatePercent, 'TDS rate without PAN', { max: 40 });
  const baseOn = ['gross', 'taxable'].includes(input.base) ? input.base : '';
  if (!baseOn) throw httpError(400, 'Say whether TDS is on the amount with GST or without it');
  const threshold = input.threshold === '' || input.threshold === null || input.threshold === undefined ? null : paise(input.threshold);
  if (threshold !== null && (!Number.isSafeInteger(threshold) || threshold < 0)) throw httpError(400, 'The threshold must be an amount');
  const types = (Array.isArray(input.thresholdBusinessTypes) ? input.thresholdBusinessTypes : []).filter((t) => BUSINESS_TYPES.includes(t));
  return { ...base, key, section, payeeType, transactionType: clean(input.transactionType, 120), ratePercent, noPanRatePercent, base: baseOn,
    thresholdPaise: threshold, thresholdBusinessTypes: [...new Set(types)] };
};

const RULE_VIEW_FIELDS = ['kind', 'key', 'label', 'effectiveFrom', 'effectiveTo', 'caStatus', 'taxability', 'sac', 'ratePercent', 'priceMode', 'invoiceRequired', 'rcm', 'valuation',
  'appliesTo', 'section', 'payeeType', 'transactionType', 'noPanRatePercent', 'base', 'thresholdPaise', 'thresholdBusinessTypes', 'notes'];
const snapshot = (doc, fields) => Object.fromEntries(fields.map((k) => [k, doc?.[k] ?? null]));

const assertAccess = async (actor, what, message) => {
  const access = await taxAccess(actor);
  if (!access[what]) throw httpError(403, message);
  return access;
};

export const listRules = async ({ actor, kind } = {}) => {
  const access = await assertAccess(actor, 'view', 'You do not have permission to view tax rules');
  const q = kind ? { kind } : {};
  const rules = await TaxRule.find(q).sort({ kind: 1, key: 1, effectiveFrom: -1, createdAt: -1 }).limit(1000).lean();
  return { rules, access, streams: Object.entries(STREAMS).map(([key, s]) => ({ key, label: s.label })), businessTypes: BUSINESS_TYPES, payeeTypes: TDS_PAYEES };
};

export const createRule = async ({ input, actor }) => {
  await assertAccess(actor, 'rules', 'You need Finance manage permission to propose tax rules');
  const fields = normaliseRule(input);
  const now = new Date();
  const doc = await TaxRule.create({ ...fields, approval: { status: 'pending', makerId: actor._id, makerName: who(actor), makerAt: now },
    history: [{ version: 1, action: 'created', by: actor._id, byName: who(actor), at: now, reason: clean(input.reason, 500), after: snapshot(fields, RULE_VIEW_FIELDS) }] });
  // The Super Admin (owner) needs nobody's approval: their rule applies at once.
  if (isSuperAdmin(actor)) return decideRule({ id: doc._id, decision: 'approve', note: SELF_NOTE, actor });
  return doc.toObject();
};

const loadRule = async (id) => {
  if (!oidOk(id)) throw httpError(404, 'Tax rule not found');
  const rule = await TaxRule.findById(id).lean();
  if (!rule) throw httpError(404, 'Tax rule not found');
  return rule;
};

/** Edits a rule that is still waiting for approval (or was rejected). Approved rules change by a new version. */
export const updateRule = async ({ id, input, actor }) => {
  await assertAccess(actor, 'rules', 'You need Finance manage permission to change tax rules');
  const rule = await loadRule(id);
  if (!['pending', 'rejected'].includes(rule.approval?.status)) throw httpError(409, 'An approved rule cannot be edited. Add a new version instead.');
  const reason = clean(input.reason, 500);
  if (reason.length < 5) throw httpError(400, 'Give a reason for the change (at least 5 characters)');
  const fields = normaliseRule({ ...input, kind: rule.kind });
  if (fields.key !== rule.key) throw httpError(400, 'The fee or code of a rule cannot change; add a new rule instead');
  const now = new Date();
  const version = (rule.version || 1) + 1;
  const res = await TaxRule.updateOne({ _id: rule._id, version: rule.version || 1 }, {
    $set: { ...fields, version, approval: { status: 'pending', makerId: actor._id, makerName: who(actor), makerAt: now } },
    $push: { history: { version, action: 'edited', by: actor._id, byName: who(actor), at: now, reason, before: snapshot(rule, RULE_VIEW_FIELDS), after: snapshot(fields, RULE_VIEW_FIELDS) } },
  });
  if (!res.modifiedCount) throw httpError(409, 'Someone else changed this rule. Reload and try again.');
  if (isSuperAdmin(actor)) return decideRule({ id: rule._id, decision: 'approve', note: SELF_NOTE, actor });
  return TaxRule.findById(rule._id).lean();
};

const dayBefore = (iso) => istDay(dayStart(iso).getTime() - 1);

export const decideRule = async ({ id, decision, note, actor }) => {
  await assertAccess(actor, 'approve', 'You need Finance approve permission to approve tax rules');
  const rule = await loadRule(id);
  if (rule.approval?.status !== 'pending') throw httpError(409, 'This rule is not waiting for approval');
  if (String(rule.approval.makerId) === String(actor._id) && !isSuperAdmin(actor)) throw httpError(403, 'Someone other than the person who entered this rule must approve it');
  const text = clean(note, 500);
  if (decision === 'reject' && text.length < 5) throw httpError(400, 'Give a reason for rejecting (at least 5 characters)');
  const now = new Date();
  const status = decision === 'approve' ? 'approved' : 'rejected';
  const version = (rule.version || 1) + 1;
  const res = await TaxRule.updateOne({ _id: rule._id, 'approval.status': 'pending', version: rule.version || 1 }, {
    $set: { 'approval.status': status, 'approval.checkerId': actor._id, 'approval.checkerName': who(actor), 'approval.checkerAt': now, 'approval.note': text, version },
    $push: { history: { version, action: status, by: actor._id, byName: who(actor), at: now, reason: text } },
  });
  if (!res.modifiedCount) throw httpError(409, 'Someone else decided this rule first. Reload.');
  if (status === 'approved') {
    // A version with the same start date replaces the older approved one; an earlier open-ended version now ends
    // the day before this one starts.
    const others = await TaxRule.find({ _id: { $ne: rule._id }, kind: rule.kind, key: rule.key, 'approval.status': 'approved', supersededBy: null }).lean();
    for (const o of others) {
      if (o.effectiveFrom === rule.effectiveFrom) {
        await TaxRule.updateOne({ _id: o._id }, { $set: { supersededBy: rule._id }, $push: { history: { version: o.version, action: 'superseded', by: actor._id, byName: who(actor), at: now, reason: 'Replaced by a corrected version with the same start date' } } });
      } else if (o.effectiveFrom < rule.effectiveFrom && (!o.effectiveTo || o.effectiveTo >= rule.effectiveFrom)) {
        const end = dayBefore(rule.effectiveFrom);
        await TaxRule.updateOne({ _id: o._id }, { $set: { effectiveTo: end }, $push: { history: { version: o.version, action: 'ended', by: actor._id, byName: who(actor), at: now, reason: `Ends ${end}: a newer version starts ${rule.effectiveFrom}` } } });
      }
    }
  }
  return TaxRule.findById(rule._id).lean();
};

export const withdrawRule = async ({ id, reason, actor }) => {
  await assertAccess(actor, 'rules', 'You need Finance manage permission to withdraw tax rules');
  const rule = await loadRule(id);
  if (!['pending', 'rejected'].includes(rule.approval?.status)) throw httpError(409, 'Only a rule waiting for approval can be withdrawn');
  const now = new Date();
  await TaxRule.updateOne({ _id: rule._id }, { $set: { 'approval.status': 'withdrawn' }, $push: { history: { version: rule.version, action: 'withdrawn', by: actor._id, byName: who(actor), at: now, reason: clean(reason, 500) } } });
  return TaxRule.findById(rule._id).lean();
};

/** Approved, current rules of a kind; ruleFor picks the version in force on a day. */
export const loadActiveRules = async (kind) => TaxRule.find({ kind, 'approval.status': 'approved', supersededBy: null }).sort({ effectiveFrom: -1 }).lean();
export const ruleFor = (rules, key, isoDay) => rules.find((r) => r.key === key && r.effectiveFrom <= isoDay && (!r.effectiveTo || r.effectiveTo >= isoDay)) || null;
export const pendingRuleCount = async () => TaxRule.countDocuments({ 'approval.status': 'pending' });

/* ================================================================================================ entry screens */

const F = (key, label, type, extra = {}) => ({ key, label, type, ...extra });
const PAYMENT_STATUS = [{ value: 'unpaid', label: 'Unpaid' }, { value: 'partly_paid', label: 'Partly paid' }, { value: 'paid', label: 'Paid' }];
const RECON = [{ value: 'unreconciled', label: 'Not reconciled' }, { value: 'matched', label: 'Matched' }, { value: 'mismatch', label: 'Mismatch' }];

/**
 * The six accounts-team screens (reply sheet, section 3). The admin screen is drawn from these definitions, and
 * every save is validated against them. `money` fields are rupees on screen and paise in the database.
 */
export const ENTRY_TYPES = {
  purchase_bill: {
    label: 'Purchase bills & ITC', reports: [10, 14, 17, 25], dateField: 'billDate',
    fields: [
      F('supplierName', 'Supplier name', 'text', { required: true }),
      F('supplierGstin', 'Supplier GSTIN', 'gstin'),
      F('supplierPan', 'Supplier PAN', 'pan'),
      F('billNo', 'Bill number', 'text', { required: true }),
      F('billDate', 'Bill date', 'date', { required: true }),
      F('expenseHead', 'Expense head', 'text', { required: true, hint: 'e.g. Rent, Software, Packaging, Marketing' }),
      F('sacHsn', 'SAC / HSN', 'text'),
      F('placeOfSupply', 'Place of supply', 'state', { hint: 'Leave blank to use the supplier GSTIN\'s state' }),
      F('taxableValue', 'Taxable value', 'money', { required: true }),
      F('gstRate', 'GST rate %', 'percent', { required: true }),
      F('cgst', 'CGST', 'money', { hint: 'Leave CGST, SGST and IGST blank to calculate them from the rate' }),
      F('sgst', 'SGST', 'money'),
      F('igst', 'IGST', 'money'),
      F('reverseCharge', 'Reverse charge (RCM)', 'bool'),
      F('itcEligibility', 'Input tax credit', 'select', { required: true, options: [{ value: 'eligible', label: 'Eligible' }, { value: 'ineligible', label: 'Not eligible' }, { value: 'blocked', label: 'Blocked (s.17(5))' }] }),
      F('itcReason', 'Reason ITC is not eligible', 'text'),
      F('paymentStatus', 'Payment status', 'select', { required: true, options: PAYMENT_STATUS }),
      F('businessVertical', 'Business vertical', 'text'),
      F('remarks', 'Remarks', 'textarea'),
    ],
  },
  gst_challan: {
    label: 'Tax payments & challans (GST, TCS, TDS)', reports: [14, 15, 22, 26, 28], dateField: 'paymentDate', monthField: 'taxPeriod',
    fields: [
      F('taxPeriod', 'Tax period (month)', 'month', { required: true }),
      F('taxHead', 'Tax head', 'select', { required: true, options: [
        { value: 'igst', label: 'GST – IGST' }, { value: 'cgst', label: 'GST – CGST' }, { value: 'sgst', label: 'GST – SGST' }, { value: 'cess', label: 'GST – Cess' },
        { value: 'tcs_igst', label: 'GST TCS – IGST' }, { value: 'tcs_cgst', label: 'GST TCS – CGST' }, { value: 'tcs_sgst', label: 'GST TCS – SGST' },
        { value: 'tds', label: 'Income-tax TDS' }, { value: 'interest', label: 'Interest' }, { value: 'late_fee', label: 'Late fee' }, { value: 'penalty', label: 'Penalty' }, { value: 'other', label: 'Other' }] }),
      F('tdsSection', 'TDS section', 'text', { hint: 'For TDS payments, e.g. 194-O' }),
      F('amount', 'Amount', 'money', { required: true }),
      F('paymentDate', 'Payment date', 'date', { required: true }),
      F('cpin', 'CPIN', 'text'),
      F('cin', 'CIN / challan number', 'text'),
      F('bankRef', 'Bank reference', 'text'),
      F('reconciliationStatus', 'Reconciliation', 'select', { required: true, options: RECON }),
      F('remarks', 'Remarks', 'textarea'),
    ],
  },
  filing: {
    label: 'Return filing calendar & status', reports: [16, 22, 28], dateField: 'dueDate',
    fields: [
      F('form', 'Return / form', 'select', { required: true, options: ['GSTR-1', 'GSTR-3B', 'GSTR-8', 'GSTR-9', 'GSTR-9C', 'TDS 24Q', 'TDS 26Q', 'TDS 27Q', 'TCS 27EQ', 'Income tax return', 'LLP Form 8', 'LLP Form 11', 'Other'].map((v) => ({ value: v, label: v })) }),
      F('formOther', 'Form name (if Other)', 'text'),
      F('registration', 'GSTIN / TAN used', 'text', { hint: 'The registration this return is filed under' }),
      F('fy', 'Financial year', 'fy', { required: true }),
      F('periodType', 'Period', 'select', { required: true, options: [{ value: 'month', label: 'Monthly' }, { value: 'quarter', label: 'Quarterly' }, { value: 'year', label: 'Yearly' }] }),
      F('periodMonth', 'Month', 'month'),
      F('periodQuarter', 'Quarter', 'quarter'),
      F('dueDate', 'Due date', 'date', { required: true }),
      F('assignedTo', 'Assigned to (staff / CA)', 'text'),
      F('status', 'Status', 'select', { required: true, options: [{ value: 'not_started', label: 'Not started' }, { value: 'preparing', label: 'Preparing' }, { value: 'in_review', label: 'In review' },
        { value: 'filed', label: 'Filed' }, { value: 'paid', label: 'Tax paid, not filed' }, { value: 'filed_and_paid', label: 'Filed and paid' }] }),
      F('arn', 'ARN / acknowledgement number', 'text'),
      F('filedDate', 'Filed on', 'date'),
      F('paymentDate', 'Tax paid on', 'date'),
      F('challanRef', 'Challan reference', 'text'),
      F('remarks', 'Remarks', 'textarea'),
    ],
  },
  tds_receivable: {
    label: 'TDS receivable (deducted from Bulkimart)', reports: [27], dateField: 'creditDate',
    fields: [
      F('deductorName', 'Deductor name', 'text', { required: true }),
      F('deductorTan', 'Deductor TAN', 'tan', { required: true }),
      F('invoiceRef', 'Invoice / payment reference', 'text'),
      F('section', 'Section', 'text', { required: true }),
      F('grossAmount', 'Gross amount', 'money', { required: true }),
      F('tdsAmount', 'TDS deducted', 'money', { required: true }),
      F('fy', 'Financial year', 'fy', { required: true }),
      F('quarter', 'Quarter', 'quarter', { required: true }),
      F('creditDate', 'Date of credit / payment', 'date'),
      F('certificateRef', 'Form 16A / certificate number', 'text'),
      F('bookedAmount', 'Amount booked in accounts', 'money'),
      F('reconciliationStatus', 'Matches Form 26AS / AIS?', 'select', { required: true, options: [{ value: 'unreconciled', label: 'Not checked' }, { value: 'matched', label: 'Matches' }, { value: 'mismatch', label: 'Mismatch' }, { value: 'missing', label: 'Not in 26AS / AIS' }] }),
      F('remarks', 'Remarks', 'textarea'),
    ],
  },
  expense: {
    label: 'Expenses (P&L)', reports: [25], dateField: 'date',
    fields: [
      F('date', 'Date', 'date', { required: true }),
      F('payeeName', 'Supplier / payee', 'text', { required: true }),
      F('category', 'Expense category', 'text', { required: true, hint: 'e.g. Salaries, Rent, Travel, Bank charges' }),
      F('amount', 'Amount before GST', 'money', { required: true }),
      F('gstAmount', 'GST', 'money'),
      F('itcClaimed', 'GST claimed as ITC', 'bool'),
      F('paymentStatus', 'Payment status', 'select', { required: true, options: PAYMENT_STATUS }),
      F('businessVertical', 'Business vertical', 'text'),
      F('description', 'Description', 'textarea'),
    ],
  },
  payee_invoice: {
    label: 'Vendor / CA / CS invoices', reports: [25, 26, 28, 29], dateField: 'invoiceDate',
    fields: [
      F('payeeType', 'Payee type', 'select', { required: true, options: [{ value: 'vendor', label: 'Vendor' }, { value: 'ca', label: 'CA' }, { value: 'cs', label: 'CS' }, { value: 'advocate', label: 'Advocate' }, { value: 'contractor', label: 'Contractor' }, { value: 'other', label: 'Other' }] }),
      F('payeeName', 'Payee name', 'text', { required: true }),
      F('payeePan', 'Payee PAN', 'pan'),
      F('payeeGstin', 'Payee GSTIN', 'gstin'),
      F('invoiceNo', 'Invoice number', 'text', { required: true }),
      F('invoiceDate', 'Invoice date', 'date', { required: true }),
      F('service', 'Service', 'text', { required: true }),
      F('grossFee', 'Fee before GST', 'money', { required: true }),
      F('gstAmount', 'GST', 'money'),
      F('itcEligible', 'GST eligible as ITC', 'bool'),
      F('tdsSection', 'TDS section', 'text', { hint: 'Leave blank if no TDS is deducted' }),
      F('tdsRate', 'TDS rate %', 'percent'),
      F('tdsAmount', 'TDS amount', 'money', { hint: 'Leave blank to calculate from the rate' }),
      F('paymentStatus', 'Payment status', 'select', { required: true, options: PAYMENT_STATUS }),
      F('paymentDate', 'Payment date', 'date'),
      F('paymentRef', 'Payment reference', 'text'),
      F('remarks', 'Remarks', 'textarea'),
    ],
  },
};

const monthOk = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

/** Validates and normalises one entry's data (exported for tests). Returns { data, date, month, summary }. */
export const normaliseEntry = (type, input = {}, { bulkimartStateCode = '' } = {}) => {
  const spec = ENTRY_TYPES[type];
  if (!spec) throw httpError(404, 'Unknown entry type');
  const data = {};
  for (const f of spec.fields) {
    const raw = input[f.key];
    const empty = raw === undefined || raw === null || String(raw).trim() === '';
    if (f.type === 'bool') { data[f.key] = raw === true || raw === 'true'; continue; }
    if (empty) { if (f.required) throw httpError(400, `${f.label} is required`); data[f.key] = f.type === 'money' || f.type === 'percent' ? null : ''; continue; }
    const s = String(raw).trim();
    switch (f.type) {
      case 'text': data[f.key] = s.slice(0, 200); break;
      case 'textarea': data[f.key] = s.slice(0, 1000); break;
      case 'date': { const d = toIsoDay(s); if (!validDay(d)) throw httpError(400, `${f.label}: that date does not exist`); data[f.key] = d; break; }
      case 'month': if (!monthOk(s)) throw httpError(400, `${f.label} must look like 2026-04`); data[f.key] = s; break;
      case 'money': { const p = paise(s.replace(/,/g, '')); if (!Number.isSafeInteger(p) || p < 0) throw httpError(400, `${f.label} must be an amount of 0 or more`); data[f.key] = p; break; }
      case 'percent': data[f.key] = num(s, f.label); break;
      case 'select': if (!f.options.some((o) => o.value === s)) throw httpError(400, `Choose a valid ${f.label.toLowerCase()}`); data[f.key] = s; break;
      case 'gstin': { const v = s.toUpperCase(); if (!isValidGstin(v)) throw httpError(400, `${f.label} does not look right (15 characters)`); data[f.key] = v; break; }
      case 'pan': { const v = s.toUpperCase(); if (!isValidPan(v)) throw httpError(400, `${f.label} does not look right (10 characters)`); data[f.key] = v; break; }
      case 'tan': { const v = s.toUpperCase(); if (!isValidTan(v)) throw httpError(400, `${f.label} does not look right (10 characters, e.g. ABCD12345E)`); data[f.key] = v; break; }
      case 'state': if (!indianStateByCode(s)) throw httpError(400, `Choose a state for ${f.label.toLowerCase()}`); data[f.key] = s; break;
      case 'fy': if (!isFy(s)) throw httpError(400, `${f.label} must look like 2026-27`); data[f.key] = s; break;
      case 'quarter': if (!['Q1', 'Q2', 'Q3', 'Q4'].includes(s)) throw httpError(400, `Choose a quarter for ${f.label.toLowerCase()}`); data[f.key] = s; break;
      default: data[f.key] = s;
    }
  }
  let date = data[spec.dateField];
  let month = spec.monthField ? data[spec.monthField] : '';
  let summary = '';
  switch (type) {
    case 'purchase_bill': {
      if (data.supplierGstin && data.supplierPan && data.supplierGstin.slice(2, 12) !== data.supplierPan) throw httpError(400, 'The supplier PAN must be the 10 characters inside the supplier GSTIN');
      if (data.itcEligibility !== 'eligible' && !data.itcReason) throw httpError(400, 'Say why input tax credit is not eligible');
      const given = ['cgst', 'sgst', 'igst'].some((k) => data[k] !== null);
      if (!given) {
        const gst = Math.round((data.taxableValue * (data.gstRate || 0)) / 100);
        const supplierState = data.placeOfSupply || (data.supplierGstin ? data.supplierGstin.slice(0, 2) : '');
        if (gst && (!supplierState || !bulkimartStateCode)) throw httpError(400, 'Enter CGST, SGST and IGST yourself, or set Bulkimart\'s state (Tax settings) and the supplier\'s GSTIN or place of supply');
        const intra = supplierState === bulkimartStateCode;
        data.cgst = intra ? Math.floor(gst / 2) : 0; data.sgst = intra ? gst - Math.floor(gst / 2) : 0; data.igst = intra ? 0 : gst;
        data.taxCalculated = true;
      } else { for (const k of ['cgst', 'sgst', 'igst']) data[k] = data[k] || 0; data.taxCalculated = false; }
      data.totalValue = data.taxableValue + data.cgst + data.sgst + data.igst;
      summary = `${data.supplierName} · bill ${data.billNo}`;
      break;
    }
    case 'gst_challan':
      if (data.taxHead === 'tds' && !data.tdsSection) throw httpError(400, 'Give the TDS section for a TDS payment');
      data.tdsSection = data.tdsSection ? data.tdsSection.toUpperCase() : '';
      summary = `${ENTRY_TYPES.gst_challan.fields[1].options.find((o) => o.value === data.taxHead)?.label} · ${data.taxPeriod}${data.cin ? ` · CIN ${data.cin}` : ''}`;
      break;
    case 'filing':
      if (data.form === 'Other' && !data.formOther) throw httpError(400, 'Give the form name');
      if (data.periodType === 'month' && !data.periodMonth) throw httpError(400, 'Choose the month this return is for');
      if (data.periodType === 'quarter' && !data.periodQuarter) throw httpError(400, 'Choose the quarter this return is for');
      if (data.periodMonth && fyOfMonth(data.periodMonth) !== data.fy) throw httpError(400, 'The month is not in the chosen financial year');
      if (['filed', 'filed_and_paid'].includes(data.status) && (!data.arn || !data.filedDate)) throw httpError(400, 'A filed return needs its ARN and filing date');
      if (data.periodType !== 'month') data.periodMonth = '';
      if (data.periodType !== 'quarter') data.periodQuarter = '';
      month = data.periodMonth || istMonth(dayStart(data.dueDate));
      summary = `${data.form === 'Other' ? data.formOther : data.form} · ${data.periodType === 'month' ? data.periodMonth : data.periodType === 'quarter' ? `${data.periodQuarter} ${data.fy}` : `FY ${data.fy}`}`;
      break;
    case 'tds_receivable':
      if (data.tdsAmount > data.grossAmount) throw httpError(400, 'TDS cannot be more than the gross amount');
      data.section = data.section.toUpperCase();
      if (!date) date = quarterEnd(data.fy, data.quarter);
      summary = `${data.deductorName} · ${data.section} · ${data.quarter} ${data.fy}`;
      break;
    case 'expense':
      summary = `${data.payeeName} · ${data.category}`;
      break;
    case 'payee_invoice': {
      if (data.payeeGstin && data.payeePan && data.payeeGstin.slice(2, 12) !== data.payeePan) throw httpError(400, 'The payee PAN must be the 10 characters inside the payee GSTIN');
      data.tdsSection = data.tdsSection ? data.tdsSection.toUpperCase() : '';
      if ((data.tdsRate || data.tdsAmount) && !data.tdsSection) throw httpError(400, 'Give the TDS section');
      if (data.tdsAmount === null) data.tdsAmount = data.tdsRate ? Math.round((data.grossFee * data.tdsRate) / 100) : 0;
      if (data.tdsAmount > data.grossFee) throw httpError(400, 'TDS cannot be more than the fee');
      data.gstAmount = data.gstAmount || 0;
      data.netPayable = data.grossFee + data.gstAmount - data.tdsAmount;
      summary = `${data.payeeName} · invoice ${data.invoiceNo}`;
      break;
    }
    default: break;
  }
  if (!month) month = istMonth(dayStart(date));
  return { data, date: dayStart(date), month, summary };
};

/** Things a reviewer should look at (missing GSTIN / PAN, no document attached …). Not errors: the entry still saves. */
export const entryWarnings = (entry) => {
  const d = entry.data || {}, w = [];
  const noDoc = !(entry.attachments || []).length;
  switch (entry.type) {
    case 'purchase_bill':
      if (!d.supplierGstin && d.itcEligibility === 'eligible') w.push('ITC marked eligible but no supplier GSTIN');
      if (!d.sacHsn) w.push('No SAC / HSN');
      if (noDoc) w.push('No bill attached');
      break;
    case 'gst_challan':
      if (!d.cin && !d.cpin) w.push('No CPIN / CIN');
      if (noDoc) w.push('No challan attached');
      break;
    case 'filing':
      if (['filed', 'filed_and_paid'].includes(d.status) && noDoc) w.push('No acknowledgement attached');
      if (!d.registration) w.push('GSTIN / TAN not given');
      break;
    case 'tds_receivable':
      if (!d.certificateRef) w.push('No Form 16A / certificate number');
      break;
    case 'expense':
      if (noDoc) w.push('No bill attached');
      break;
    case 'payee_invoice':
      if (d.tdsAmount && !d.payeePan) w.push('TDS deducted but payee has no PAN (higher rate may apply)');
      if (noDoc) w.push('No invoice attached');
      break;
    default: break;
  }
  return w;
};

const entryView = (e) => ({ ...e, warnings: entryWarnings(e) });

const bulkimartState = async () => (await TaxSettings.findById('bulkimart').select('stateCode').lean())?.stateCode || '';

export const listEntries = async ({ actor, type, query = {} }) => {
  const access = await assertAccess(actor, 'view', 'You do not have permission to view tax records');
  const spec = ENTRY_TYPES[type];
  if (!spec) throw httpError(404, 'Unknown entry type');
  const q = { type };
  if (['pending', 'approved', 'rejected', 'cancelled'].includes(query.status)) q.status = query.status;
  else q.status = { $ne: 'cancelled' };
  if (query.month && monthOk(query.month)) q.month = query.month;
  else if (query.fy && isFy(query.fy)) { const r = financialYearRange(query.fy); q.date = { $gte: dayStart(r.from), $lte: new Date(`${r.to}T23:59:59.999+05:30`) }; }
  const search = clean(query.search, 80);
  if (search) q.summary = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 200);
  const page = Math.max(Number(query.page) || 1, 1);
  const [items, total] = await Promise.all([
    TaxEntry.find(q).sort({ date: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    TaxEntry.countDocuments(q),
  ]);
  return { type, spec: { label: spec.label, reports: spec.reports, fields: spec.fields }, items: items.map(entryView), total, page, limit, pages: Math.max(1, Math.ceil(total / limit)), access };
};

export const entryTypes = () => Object.entries(ENTRY_TYPES).map(([key, s]) => ({ key, label: s.label, reports: s.reports }));

const loadEntry = async (type, id) => {
  if (!ENTRY_TYPES[type]) throw httpError(404, 'Unknown entry type');
  if (!oidOk(id)) throw httpError(404, 'Record not found');
  const entry = await TaxEntry.findOne({ _id: id, type }).lean();
  if (!entry) throw httpError(404, 'Record not found');
  return entry;
};

export const createEntry = async ({ type, input, actor }) => {
  await assertAccess(actor, 'enter', 'You need Finance create or edit permission to enter tax records');
  const norm = normaliseEntry(type, input, { bulkimartStateCode: await bulkimartState() });
  const now = new Date();
  const doc = await TaxEntry.create({ type, ...norm, status: 'pending', approval: { status: 'pending', makerId: actor._id, makerName: who(actor), makerAt: now },
    history: [{ version: 1, action: 'created', by: actor._id, byName: who(actor), at: now, after: norm.data }] });
  if (isSuperAdmin(actor)) return decideEntry({ type, id: doc._id, decision: 'approve', note: SELF_NOTE, actor });
  return entryView(doc.toObject());
};

/** A correction: any status but cancelled. The entry goes back to "waiting for approval"; the old values stay in history. */
export const updateEntry = async ({ type, id, input, actor }) => {
  await assertAccess(actor, 'enter', 'You need Finance create or edit permission to change tax records');
  const entry = await loadEntry(type, id);
  if (entry.status === 'cancelled') throw httpError(409, 'A cancelled record cannot be changed');
  const reason = clean(input.reason, 500);
  if (entry.status === 'approved' && reason.length < 5) throw httpError(400, 'Give a reason for correcting an approved record (at least 5 characters)');
  const norm = normaliseEntry(type, input, { bulkimartStateCode: await bulkimartState() });
  if (JSON.stringify(norm.data) === JSON.stringify(entry.data)) throw httpError(409, 'Nothing changed');
  const now = new Date();
  const version = (entry.version || 1) + 1;
  const res = await TaxEntry.updateOne({ _id: entry._id, version: entry.version || 1 }, {
    $set: { ...norm, status: 'pending', version, approval: { status: 'pending', makerId: actor._id, makerName: who(actor), makerAt: now } },
    $push: { history: { version, action: 'edited', by: actor._id, byName: who(actor), at: now, reason, before: entry.data, after: norm.data } },
  });
  if (!res.modifiedCount) throw httpError(409, 'Someone else changed this record. Reload and try again.');
  if (isSuperAdmin(actor)) return decideEntry({ type, id: entry._id, decision: 'approve', note: SELF_NOTE, actor });
  return entryView(await TaxEntry.findById(entry._id).lean());
};

export const decideEntry = async ({ type, id, decision, note, actor }) => {
  await assertAccess(actor, 'approve', 'You need Finance approve permission to approve tax records');
  const entry = await loadEntry(type, id);
  if (entry.status !== 'pending') throw httpError(409, 'This record is not waiting for approval');
  if (String(entry.approval?.makerId) === String(actor._id) && !isSuperAdmin(actor)) throw httpError(403, 'Someone other than the person who entered or last changed this record must approve it');
  const text = clean(note, 500);
  if (decision === 'reject' && text.length < 5) throw httpError(400, 'Give a reason for rejecting (at least 5 characters)');
  const status = decision === 'approve' ? 'approved' : 'rejected';
  const now = new Date();
  const version = (entry.version || 1) + 1;
  const res = await TaxEntry.updateOne({ _id: entry._id, status: 'pending', version: entry.version || 1 }, {
    $set: { status, version, 'approval.status': status, 'approval.checkerId': actor._id, 'approval.checkerName': who(actor), 'approval.checkerAt': now, 'approval.note': text },
    $push: { history: { version, action: status, by: actor._id, byName: who(actor), at: now, reason: text } },
  });
  if (!res.modifiedCount) throw httpError(409, 'Someone else decided this record first. Reload.');
  return entryView(await TaxEntry.findById(entry._id).lean());
};

export const cancelEntry = async ({ type, id, reason, actor }) => {
  await assertAccess(actor, 'enter', 'You need Finance create or edit permission to cancel tax records');
  const entry = await loadEntry(type, id);
  if (entry.status === 'cancelled') throw httpError(409, 'Already cancelled');
  const text = clean(reason, 500);
  if (text.length < 5) throw httpError(400, 'Give a reason for cancelling (at least 5 characters)');
  const now = new Date();
  const version = (entry.version || 1) + 1;
  await TaxEntry.updateOne({ _id: entry._id }, { $set: { status: 'cancelled', version }, $push: { history: { version, action: 'cancelled', by: actor._id, byName: who(actor), at: now, reason: text } } });
  return entryView(await TaxEntry.findById(entry._id).lean());
};

export const MAX_ATTACHMENTS = 10;

export const addAttachment = async ({ type, id, file, actor }) => {
  await assertAccess(actor, 'enter', 'You need Finance create or edit permission to attach documents');
  if (!file) throw httpError(400, 'Choose a file (PDF, JPG, PNG or WEBP, up to 5 MB)');
  const entry = await loadEntry(type, id);
  if (entry.status === 'cancelled') throw httpError(409, 'A cancelled record cannot take documents');
  if ((entry.attachments || []).length >= MAX_ATTACHMENTS) throw httpError(400, `At most ${MAX_ATTACHMENTS} documents per record`);
  const { media, reference } = await storeUpload({ source: { buffer: file.buffer }, category: 'admin.taxdoc', owner: { id: actor._id, role: 'admin' }, originalName: file.originalname, declaredMime: file.mimetype });
  const now = new Date();
  const att = { ref: reference, name: media.originalName || 'document', mime: media.mimeType, sizeBytes: media.sizeBytes, by: actor._id, byName: who(actor), at: now };
  const res = await TaxEntry.updateOne({ _id: entry._id, status: { $ne: 'cancelled' }, [`attachments.${MAX_ATTACHMENTS - 1}`]: { $exists: false } }, {
    $push: { attachments: att, history: { version: entry.version, action: 'attachment_added', by: actor._id, byName: who(actor), at: now, reason: att.name } },
  });
  if (!res.modifiedCount) { await removeByReference(reference).catch(() => {}); throw httpError(409, 'The record changed. Reload and try again.'); }
  return entryView(await TaxEntry.findById(entry._id).lean());
};

/** Removing a document from an approved record sends it back for approval (the evidence changed). The file is kept. */
export const removeAttachment = async ({ type, id, attachmentId, reason, actor }) => {
  await assertAccess(actor, 'enter', 'You need Finance create or edit permission to remove documents');
  const entry = await loadEntry(type, id);
  const att = (entry.attachments || []).find((a) => String(a._id) === String(attachmentId));
  if (!att) throw httpError(404, 'Document not found');
  const text = clean(reason, 500);
  if (text.length < 5) throw httpError(400, 'Give a reason for removing the document (at least 5 characters)');
  const now = new Date();
  const version = (entry.version || 1) + 1;
  const reopen = entry.status === 'approved' && !isSuperAdmin(actor);
  await TaxEntry.updateOne({ _id: entry._id }, {
    $pull: { attachments: { _id: att._id } },
    $set: { version, ...(reopen ? { status: 'pending', approval: { status: 'pending', makerId: actor._id, makerName: who(actor), makerAt: now } } : {}) },
    $push: { history: { version, action: 'attachment_removed', by: actor._id, byName: who(actor), at: now, reason: text, before: { attachment: att.name, ref: att.ref } } },
  });
  return entryView(await TaxEntry.findById(entry._id).lean());
};

/** Approved entries of a type whose main date falls in the period (for the reports). */
export const approvedEntries = (type, f, extra = {}) => TaxEntry.find({ type, status: 'approved', date: { $gte: f.fromAt, $lte: f.toAt }, ...extra }).sort({ date: 1, _id: 1 }).lean();
export const pendingEntryCount = (types, f) => TaxEntry.countDocuments({ type: { $in: types }, status: 'pending', date: { $gte: f.fromAt, $lte: f.toAt } });

/* ================================================================================================ Bulkimart invoices */

/**
 * GST on one income-register row under a fee rule: taxable value, rate and tax. Booked GST is used where the
 * ledger has it (unless the CA chose "margin only" valuation); otherwise the rule's rate and price mode decide.
 * Exported for tests.
 */
export const taxOfRow = (row, rule) => {
  const total = row.totalPaise;
  if (!rule || rule.taxability !== 'taxable') return { taxablePaise: row.gstRecorded && row.gstPaise !== null ? row.taxablePaise : total, gstPaise: 0, ratePercent: 0, category: rule?.taxability || 'no_rule' };
  const rate = rule.ratePercent;
  if (['parcel', 'legal', 'service_fee'].includes(row.stream) && rule.valuation === 'margin') {
    const own = row.ownIncomePaise;
    return { taxablePaise: own, gstPaise: Math.round((own * rate) / 100), ratePercent: rate, category: 'taxable' };
  }
  if (row.gstRecorded && row.gstPaise !== null && row.gstPaise !== 0) return { taxablePaise: row.taxablePaise, gstPaise: row.gstPaise, ratePercent: rate, category: 'taxable' };
  if (rule.priceMode === 'inclusive') { const gst = Math.round((total * rate) / (100 + rate)); return { taxablePaise: total - gst, gstPaise: gst, ratePercent: rate, category: 'taxable' }; }
  return { taxablePaise: total, gstPaise: Math.round((total * rate) / 100), ratePercent: rate, category: 'taxable' };
};

/** CGST + SGST when the place of supply is Bulkimart's state, else IGST. Unknown place → Bulkimart's state (supplier's location). */
export const splitGst = (gstPaise, placeCode, supplierCode) => {
  const intra = !placeCode || placeCode === supplierCode;
  const half = Math.trunc(gstPaise / 2);
  return intra ? { cgstPaise: half, sgstPaise: gstPaise - half, igstPaise: 0 } : { cgstPaise: 0, sgstPaise: 0, igstPaise: gstPaise };
};

const partyKey = (r) => (r.gstin ? `G:${r.gstin}` : `${r.partyType}:${(r.partyName || '').toLowerCase()}`);

/**
 * The invoice lines a period should have: income rows whose fee rule asks for an invoice, grouped by the chosen
 * invoice mode, minus what was already issued. Used for the "not yet invoiced" preview and by issueInvoices.
 */
export const pendingInvoiceDocs = async (f, settings) => {
  const reg = await buildIncomeRegister(f);
  const rules = await loadActiveRules('fee_gst');
  const mode = settings?.invoiceMode || 'transaction';
  const supplierCode = settings?.stateCode || '';
  const groups = new Map();
  const noRule = new Set();
  for (const r of reg.rows) {
    if (!r.totalPaise) continue;
    const day = istDay(r.date);
    const rule = ruleFor(rules, r.stream, day);
    if (!rule) { noRule.add(r.streamLabel); continue; }
    if (!rule.invoiceRequired || rule.taxability === 'non_gst') continue;
    const tax = taxOfRow(r, rule);
    const kind = r.totalPaise < 0 ? 'credit_note' : 'invoice';
    const placeCode = resolveIndianState(r.partyState)?.code || (r.gstin ? r.gstin.slice(0, 2) : '');
    const key = mode === 'monthly' ? `${kind === 'invoice' ? 'inv' : 'cn'}|m|${r.stream}|${partyKey(r)}|${r.month}` : `${kind === 'invoice' ? 'inv' : 'cn'}|${r.stream}|${r.docId}|${r.month}`;
    let g = groups.get(key);
    if (!g) {
      g = { sourceKey: key, kind, mode, stream: r.stream, streamLabel: r.streamLabel, month: r.month, date: r.date, sources: [], party: { type: r.partyType, name: r.partyName, gstin: r.gstin, pan: r.pan, stateCode: placeCode, stateName: indianStateByCode(placeCode)?.name || '' },
        placeOfSupply: { code: placeCode || supplierCode, name: indianStateByCode(placeCode || supplierCode)?.name || '' }, sac: rule.sac, ratePercent: tax.ratePercent, taxablePaise: 0, gstPaise: 0, reverseCharge: Boolean(rule.rcm),
        ruleId: rule._id, caStatus: rule.caStatus, refs: [] };
      groups.set(key, g);
    }
    g.sources.push(r.docId); if (r.ref) g.refs.push(r.ref);
    if (new Date(r.date) > new Date(g.date)) g.date = r.date;
    g.taxablePaise += Math.abs(tax.taxablePaise);
    g.gstPaise += Math.abs(tax.gstPaise);
    if (rule.caStatus === 'pending_ca') g.caStatus = 'pending_ca';
  }
  const keys = [...groups.keys()];
  const issued = new Set((await BulkimartInvoice.find({ sourceKey: { $in: keys } }).select('sourceKey').lean()).map((d) => d.sourceKey));
  const docs = [...groups.values()].filter((g) => !issued.has(g.sourceKey) && g.taxablePaise > 0).map((g) => {
    const split = splitGst(g.gstPaise, g.placeOfSupply.code, supplierCode);
    return { ...g, ...split, totalPaise: g.taxablePaise + g.gstPaise, description: `${g.streamLabel}${g.refs.length ? ` (${[...new Set(g.refs)].slice(0, 5).join(', ')}${g.refs.length > 5 ? '…' : ''})` : ''}` };
  });
  return { docs, noRule: [...noRule] };
};

/** Prefix + running number; {FY} in the prefix becomes the short financial year ("2026-27" → "26-27"). */
export const formatDocNumber = (prefix, fy, sequence) => `${prefix.replace('{FY}', fy.slice(2))}${String(sequence).padStart(5, '0')}`;
const monthEnd = (month) => { const [y, m] = month.split('-').map(Number); const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); return `${month}-${String(last).padStart(2, '0')}`; };

/** What stops Bulkimart's own invoices from being issued, as plain sentences (empty = ready). */
export const invoiceReadiness = (settings) => {
  const missing = [];
  if (!settings?.legalName) missing.push('legal name');
  if (!settings?.gstin) missing.push('GSTIN');
  if (!settings?.stateCode) missing.push('state');
  if (!settings?.address) missing.push('address');
  if (!settings?.invoicePrefix) missing.push('invoice prefix');
  if (!settings?.creditNotePrefix) missing.push('credit note prefix');
  if (!settings?.invoiceMode) missing.push('invoice mode (per transaction or monthly)');
  return missing.length ? [`Set Bulkimart's ${missing.join(', ')} under Tax settings first.`] : [];
};

const LOCK_ID = 'lock|issue';
const acquireLock = async (now) => {
  try {
    await BulkimartInvoiceCounter.findOneAndUpdate({ _id: LOCK_ID, $or: [{ until: { $lt: now } }, { until: null }] }, { $set: { until: new Date(now.getTime() + 5 * 60 * 1000) } }, { upsert: true });
    return true;
  } catch (e) { if (e.code === 11000) return false; throw e; }
};
const releaseLock = () => BulkimartInvoiceCounter.updateOne({ _id: LOCK_ID }, { $set: { until: null } });

/**
 * Issues Bulkimart's invoices and credit notes for one completed month. Numbers run per financial year with no
 * gaps (one issuer at a time); an income already invoiced is never invoiced again.
 */
export const issueInvoices = async ({ month, actor, now = new Date() }) => {
  await assertAccess(actor, 'invoices', 'You need Finance manage permission to issue Bulkimart invoices');
  if (!monthOk(String(month || ''))) throw httpError(400, 'Choose a month');
  if (month >= istMonth(now)) throw httpError(400, 'Invoices are issued for a month that is over');
  const settings = await TaxSettings.findById('bulkimart').lean();
  const blockers = invoiceReadiness(settings);
  if (blockers.length) throw httpError(409, blockers[0]);
  if (!(await acquireLock(now))) throw httpError(409, 'Invoices are being issued by someone else. Try again in a few minutes.');
  try {
    const f = { fromAt: dayStart(`${month}-01`), toAt: new Date(`${monthEnd(month)}T23:59:59.999+05:30`) };
    const { docs } = await pendingInvoiceDocs(f, settings);
    docs.sort((a, b) => (a.kind === b.kind ? new Date(a.date) - new Date(b.date) : a.kind === 'invoice' ? -1 : 1));
    const supplier = { legalName: settings.legalName, gstin: settings.gstin, pan: settings.pan, address: settings.address, stateCode: settings.stateCode, stateName: indianStateByCode(settings.stateCode)?.name || '' };
    let invoices = 0, creditNotes = 0;
    for (const d of docs) {
      const issuedAt = d.mode === 'monthly' ? dayStart(monthEnd(month)) : dayStart(istDay(d.date));
      const fy = financialYearRange(undefined, issuedAt).fy;
      let linked = null;
      if (d.kind === 'credit_note') {
        linked = await BulkimartInvoice.findOne({ kind: 'invoice', stream: d.stream, ...(d.mode === 'monthly' ? { 'party.name': d.party.name, 'party.gstin': d.party.gstin || '' } : { sources: { $in: d.sources } }) }).sort({ issuedAt: -1 }).select('number').lean();
      }
      const counter = await BulkimartInvoiceCounter.findOneAndUpdate({ _id: `${fy}|${d.kind}` }, { $inc: { sequence: 1 } }, { upsert: true, returnDocument: 'after' }).lean();
      const prefix = d.kind === 'invoice' ? settings.invoicePrefix : settings.creditNotePrefix;
      try {
        await BulkimartInvoice.create({ kind: d.kind, number: formatDocNumber(prefix, fy, counter.sequence), financialYear: fy, sequence: counter.sequence, issuedAt, month, stream: d.stream, mode: d.mode,
          sourceKey: d.sourceKey, sources: d.sources, party: d.party, supplier, placeOfSupply: d.placeOfSupply, sac: d.sac, description: d.description, ratePercent: d.ratePercent,
          taxablePaise: d.taxablePaise, cgstPaise: d.cgstPaise, sgstPaise: d.sgstPaise, igstPaise: d.igstPaise, totalPaise: d.totalPaise, reverseCharge: d.reverseCharge,
          linkedInvoiceId: linked?._id || null, linkedInvoiceNumber: linked?.number || '', ruleId: d.ruleId, caStatus: d.caStatus, createdBy: actor._id, createdByName: who(actor) });
      } catch (e) {
        // Already invoiced (should not happen under the lock): give the number back so the series has no gap.
        if (e.code === 11000) { await BulkimartInvoiceCounter.updateOne({ _id: `${fy}|${d.kind}`, sequence: counter.sequence }, { $inc: { sequence: -1 } }); continue; }
        throw e;
      }
      if (d.kind === 'invoice') invoices += 1; else creditNotes += 1;
    }
    return { month, invoices, creditNotes };
  } finally { await releaseLock(); }
};

export const invoiceStatus = async ({ actor }) => {
  const access = await assertAccess(actor, 'view', 'You do not have permission to view Bulkimart invoices');
  const settings = await TaxSettings.findById('bulkimart').lean();
  const fy = financialYearRange().fy;
  const [invoices, creditNotes] = await Promise.all([BulkimartInvoice.countDocuments({ kind: 'invoice', financialYear: fy }), BulkimartInvoice.countDocuments({ kind: 'credit_note', financialYear: fy })]);
  return { access, blockers: invoiceReadiness(settings), mode: settings?.invoiceMode || '', fy, invoices, creditNotes };
};
