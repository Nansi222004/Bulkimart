import Seller from '../models/Seller.js';
import Order from '../models/Order.js';
import Payment from '../models/Payment.js';
import TaxEntry from '../models/TaxEntry.js';
import TaxSettings from '../models/TaxSettings.js';
import BulkimartInvoice from '../models/BulkimartInvoice.js';
import {
  TAX_REPORTS, STREAMS, buildIncomeRegister, ledgerRows, signed, paise, istMonth, monthLabel, sellerName, inr, sum, isValidGstin, isValidPan, financialYearRange,
} from './taxReports.service.js';
import {
  ENTRY_TYPES, approvedEntries, pendingEntryCount, loadActiveRules, ruleFor, taxOfRow, pendingInvoiceDocs, invoiceReadiness, entryWarnings, quarterOfMonth, fyOfMonth,
} from './taxCompliance.service.js';
import { indianStateByCode, resolveIndianState } from '../utils/indianStates.js';

/**
 * Tax reports 10–18, 21, 22, 25–30 (Bulkimart_Tax_Reports_Developer_Reply_Sheet, section 4). They join three sources:
 * the financial ledger (what the system booked), the accounts team's approved entries (purchases, challans,
 * filings, TDS certificates, expenses, payee invoices) and the approved tax rules. Unconfirmed rules are used but
 * labelled "Pending CA Review"; while Tax settings has not been marked CA-approved for filing every report says
 * it is a draft. Registered into TAX_REPORTS when this module is imported (by the tax reports controller).
 */

const IST_MS = 330 * 60 * 1000;
const istDay = (d) => new Date(new Date(d).getTime() + IST_MS).toISOString().slice(0, 10);
const yn = (v) => (v ? 'Yes' : 'No');
const CA = { pending_ca: 'Pending CA Review', ca_approved: 'CA approved' };
const label = (type, field, value) => ENTRY_TYPES[type].fields.find((f) => f.key === field)?.options?.find((o) => o.value === value)?.label || value || '';
const docs = (e) => (e.attachments || []).length;
const checks = (e) => entryWarnings(e).join('; ');

/** Each month (YYYY-MM) the filter period touches. */
const monthsOf = (f) => {
  const out = [];
  let m = istMonth(f.fromAt);
  const last = istMonth(f.toAt);
  while (m <= last) { out.push(m); const [y, mo] = m.split('-').map(Number); m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; }
  return out;
};

async function pendingNote(types, f) {
  const n = await pendingEntryCount(types, f);
  return n ? [`${n} record${n === 1 ? ' is' : 's are'} waiting for approval in this period and ${n === 1 ? 'is' : 'are'} not counted until approved by a different admin or the Super Admin (Accounts entries).`] : [];
}

/* ------------------------------------------------------------------------------------------- invoice lines */

/** Issued invoices / credit notes dated in the period, plus income not yet invoiced (preview, unnumbered). */
async function invoiceLines(f) {
  const settings = await TaxSettings.findById('bulkimart').lean();
  const issued = await BulkimartInvoice.find({ issuedAt: { $gte: f.fromAt, $lte: f.toAt } }).sort({ issuedAt: 1, kind: 1, sequence: 1 }).lean();
  const { docs: preview, noRule } = await pendingInvoiceDocs(f, settings);
  const lines = [
    ...issued.map((d) => ({ ...d, status: 'issued', date: d.issuedAt, streamLabel: STREAMS[d.stream]?.label || d.stream, gstPaise: d.cgstPaise + d.sgstPaise + d.igstPaise })),
    ...preview.map((d) => ({ ...d, status: 'preview', number: '', gstPaise: d.cgstPaise + d.sgstPaise + d.igstPaise })),
  ].map((l) => ({ ...l, month: l.month || istMonth(l.date), sign: l.kind === 'credit_note' ? -1 : 1 }));
  const notes = [];
  if (preview.length) notes.push(`${preview.length} line${preview.length === 1 ? '' : 's'} marked "Not issued yet" are what Bulkimart should invoice under the approved GST rules; they get numbers when invoices are issued (Tax reports → Bulkimart invoices).`);
  notes.push(...invoiceReadiness(settings));
  if (noRule.length) notes.push(`No approved GST rule yet for: ${noRule.join(', ')}. Add one under Tax rules; until then these fees are left out of invoices and GST returns.`);
  if (lines.some((l) => l.caStatus === 'pending_ca')) notes.push('Some lines use GST rules still marked "Pending CA Review".');
  return { lines, notes, settings };
}

const STATUS_LABEL = { issued: 'Issued', preview: 'Not issued yet' };
const KIND_LABEL = { invoice: 'Invoice', credit_note: 'Credit note' };

/* ------------------------------------------------------------------------------------------- 10 ITC */

const itcOf = (d) => (d.itcEligibility === 'eligible' ? (d.cgst || 0) + (d.sgst || 0) + (d.igst || 0) : 0);

const itcReport = {
  key: 'itc', number: 10, label: 'Input tax credit (purchase bills)', group: 'accounts', filters: ['period', 'search'],
  description: 'Purchase and expense bills the accounts team entered: supplier, GSTIN, tax split, whether ITC is eligible, and supporting documents.',
  run: async (f) => {
    let entries = await approvedEntries('purchase_bill', f);
    if (f.search) entries = entries.filter((e) => `${e.summary} ${e.data.supplierGstin}`.toLowerCase().includes(f.search.toLowerCase()));
    const rows = entries.map((e) => ({ ...e.data, e, itcPaise: itcOf(e.data), gst: (e.data.cgst || 0) + (e.data.sgst || 0) + (e.data.igst || 0) }));
    return {
      columns: [
        { label: 'Bill date', get: (r) => r.billDate }, { label: 'Supplier', get: (r) => r.supplierName, width: 26 }, { label: 'GSTIN', get: (r) => r.supplierGstin },
        { label: 'Bill no.', get: (r) => r.billNo }, { label: 'Expense head', get: (r) => r.expenseHead }, { label: 'SAC / HSN', get: (r) => r.sacHsn },
        { label: 'Place of supply', get: (r) => indianStateByCode(r.placeOfSupply || (r.supplierGstin || '').slice(0, 2))?.name || '' },
        { label: 'Taxable value', type: 'rupees', get: (r) => inr(r.taxableValue) }, { label: 'GST rate %', type: 'number', get: (r) => r.gstRate },
        { label: 'CGST', type: 'rupees', get: (r) => inr(r.cgst) }, { label: 'SGST', type: 'rupees', get: (r) => inr(r.sgst) }, { label: 'IGST', type: 'rupees', get: (r) => inr(r.igst) },
        { label: 'Total', type: 'rupees', get: (r) => inr(r.totalValue) }, { label: 'Reverse charge', get: (r) => yn(r.reverseCharge) },
        { label: 'ITC', get: (r) => label('purchase_bill', 'itcEligibility', r.itcEligibility) }, { label: 'Eligible ITC', type: 'rupees', get: (r) => inr(r.itcPaise) },
        { label: 'Reason not eligible', get: (r) => r.itcReason }, { label: 'Payment', get: (r) => label('purchase_bill', 'paymentStatus', r.paymentStatus) },
        { label: 'Documents', type: 'number', get: (r) => docs(r.e) }, { label: 'Checks', get: (r) => checks(r.e), width: 30 },
      ],
      rows, totals: { count: rows.length, taxablePaise: sum(rows, 'taxableValue'), gstPaise: sum(rows, 'gst'), itcPaise: sum(rows, 'itcPaise'), totalPaise: sum(rows, 'totalValue') },
      notes: ['From purchase bills entered and approved under Accounts entries.', ...(await pendingNote(['purchase_bill'], f))],
    };
  },
};

/* ------------------------------------------------------------------------------------------- 11 invoice register */

const invoiceRegisterReport = {
  key: 'invoice_register', number: 11, label: 'Invoice & credit note register', group: 'gst_returns', filters: ['period', 'stream', 'search'],
  description: 'Bulkimart\'s own GST invoices and credit notes for its fees, and the income still to be invoiced under the approved GST rules.',
  run: async (f) => {
    const { lines, notes } = await invoiceLines(f);
    const rows = lines.filter((l) => (!f.stream || l.stream === f.stream) && (!f.search || `${l.number} ${l.party?.name} ${l.party?.gstin}`.toLowerCase().includes(f.search.toLowerCase())));
    return {
      columns: [
        { label: 'Status', get: (r) => STATUS_LABEL[r.status] }, { label: 'Type', get: (r) => KIND_LABEL[r.kind] }, { label: 'Number', get: (r) => r.number },
        { label: 'Date', type: 'date', get: (r) => r.date }, { label: 'Income type', get: (r) => r.streamLabel }, { label: 'Recipient', get: (r) => r.party?.name, width: 26 },
        { label: 'Recipient GSTIN', get: (r) => r.party?.gstin }, { label: 'Place of supply', get: (r) => r.placeOfSupply?.name }, { label: 'SAC', get: (r) => r.sac },
        { label: 'GST rate %', type: 'number', get: (r) => r.ratePercent }, { label: 'Taxable value', type: 'rupees', get: (r) => inr(r.taxablePaise) },
        { label: 'CGST', type: 'rupees', get: (r) => inr(r.cgstPaise) }, { label: 'SGST', type: 'rupees', get: (r) => inr(r.sgstPaise) }, { label: 'IGST', type: 'rupees', get: (r) => inr(r.igstPaise) },
        { label: 'Total', type: 'rupees', get: (r) => inr(r.totalPaise) }, { label: 'Reverse charge', get: (r) => yn(r.reverseCharge) },
        { label: 'Against invoice', get: (r) => r.linkedInvoiceNumber || '' }, { label: 'GST rule', get: (r) => CA[r.caStatus] || '' },
      ],
      rows,
      totals: { count: rows.length, taxablePaise: rows.reduce((s, r) => s + r.sign * r.taxablePaise, 0), gstPaise: rows.reduce((s, r) => s + r.sign * r.gstPaise, 0), totalPaise: rows.reduce((s, r) => s + r.sign * r.totalPaise, 0) },
      notes: ['Totals are net: credit notes are subtracted.', ...notes],
    };
  },
};

/* ------------------------------------------------------------------------------------------- 12 sales reconciliation */

const salesReconReport = {
  key: 'sales_recon', number: 12, label: 'Sales reconciliation', group: 'gst_returns', filters: ['period'],
  description: 'Month by month: online payments received, sellers\' sales and refunds, Bulkimart\'s fees and GST as booked, payouts, and what was invoiced.',
  run: async (f) => {
    const [goods, payouts, reg, inv, payments] = await Promise.all([
      ledgerRows({ account: 'merchandise_gross', createdAt: { $gte: f.fromAt, $lte: f.toAt } }, 'direction amount createdAt orderId'),
      ledgerRows({ account: 'seller_payable', type: 'payout_settlement', createdAt: { $gte: f.fromAt, $lte: f.toAt } }, 'direction amount createdAt'),
      buildIncomeRegister(f),
      BulkimartInvoice.find({ issuedAt: { $gte: f.fromAt, $lte: f.toAt } }).select('kind issuedAt taxablePaise cgstPaise sgstPaise igstPaise totalPaise').lean(),
      Payment.find({ isReview: { $ne: true }, method: 'online', status: { $in: ['paid', 'refunded', 'partial_refund'] }, paidAt: { $gte: f.fromAt, $lte: f.toAt } }).select('amount paidAt refund.amount refund.status').lean(),
    ]);
    const by = new Map();
    const row = (m) => { if (!by.has(m)) by.set(m, { month: m, onlinePaise: 0, onlineRefundPaise: 0, orders: new Set(), salesPaise: 0, returnsPaise: 0, feesPaise: 0, feesGstPaise: 0, payoutsPaise: 0, invoicedTaxablePaise: 0, invoicedGstPaise: 0, invoices: 0 }); return by.get(m); };
    for (const p of payments) { const r = row(istMonth(p.paidAt)); r.onlinePaise += paise(p.amount); if (p.refund?.status === 'processed') r.onlineRefundPaise += paise(p.refund.amount || 0); }
    for (const e of goods) { const r = row(istMonth(e.createdAt)); if (e.direction === 'credit') { r.salesPaise += paise(e.amount); r.orders.add(String(e.orderId)); } else r.returnsPaise += paise(e.amount); }
    for (const e of payouts) row(istMonth(e.createdAt)).payoutsPaise += -signed(e);
    for (const x of reg.rows) { const r = row(x.month); r.feesPaise += x.taxablePaise; r.feesGstPaise += x.gstPaise || 0; }
    for (const d of inv) { const r = row(istMonth(d.issuedAt)); const s = d.kind === 'credit_note' ? -1 : 1; r.invoicedTaxablePaise += s * d.taxablePaise; r.invoicedGstPaise += s * (d.cgstPaise + d.sgstPaise + d.igstPaise); r.invoices += 1; }
    const rows = [...by.values()].sort((a, b) => a.month.localeCompare(b.month)).map((r) => ({ ...r, orders: r.orders.size, gstDiffPaise: r.invoicedGstPaise - r.feesGstPaise }));
    return {
      columns: [
        { label: 'Month', get: (r) => monthLabel(r.month) },
        { label: 'Online payments received', type: 'rupees', get: (r) => inr(r.onlinePaise) }, { label: 'Online refunds', type: 'rupees', get: (r) => inr(r.onlineRefundPaise) },
        { label: 'Orders with sales booked', type: 'number', get: (r) => r.orders }, { label: 'Seller sales', type: 'rupees', get: (r) => inr(r.salesPaise) },
        { label: 'Sales refunded', type: 'rupees', get: (r) => inr(r.returnsPaise) }, { label: 'Bulkimart fees (taxable)', type: 'rupees', get: (r) => inr(r.feesPaise) },
        { label: 'GST booked on fees', type: 'rupees', get: (r) => inr(r.feesGstPaise) }, { label: 'Seller payouts', type: 'rupees', get: (r) => inr(r.payoutsPaise) },
        { label: 'Documents issued', type: 'number', get: (r) => r.invoices }, { label: 'Invoiced taxable value', type: 'rupees', get: (r) => inr(r.invoicedTaxablePaise) },
        { label: 'Invoiced GST', type: 'rupees', get: (r) => inr(r.invoicedGstPaise) }, { label: 'Invoiced GST − booked GST', type: 'rupees', get: (r) => inr(r.gstDiffPaise) },
      ],
      rows, totals: { count: rows.length, salesPaise: sum(rows, 'salesPaise'), taxablePaise: sum(rows, 'feesPaise'), gstPaise: sum(rows, 'feesGstPaise'), payoutsPaise: sum(rows, 'payoutsPaise') },
      notes: ['Online payments cover every purpose (orders, parcels, ads, subscriptions, fees); cash collected on delivery is reconciled under Finance → COD.',
        'A non-zero "Invoiced GST − booked GST" means invoices and the ledger disagree for that month, or invoices are not issued yet.'],
    };
  },
};

/* ------------------------------------------------------------------------------------------- 13 GSTR-1 */

export const GSTR1_SECTIONS = { b2b: 'B2B', b2cl: 'B2CL', b2cs: 'B2CS', cdnr: 'CDNR', cdnur: 'CDNUR', hsn: 'HSN/SAC summary', docs: 'Documents issued' };

/** Puts invoice lines into GSTR-1 tables (exported for tests). */
export const gstr1Rows = (lines, settings) => {
  const supplier = settings?.stateCode || '';
  const threshold = settings?.b2clThresholdPaise ?? null;
  const out = [];
  const b2cs = new Map();
  const hsn = new Map();
  for (const l of lines) {
    const registered = isValidGstin(l.party?.gstin);
    const inter = Boolean(l.placeOfSupply?.code && l.placeOfSupply.code !== supplier);
    let section;
    if (registered) section = l.kind === 'credit_note' ? 'cdnr' : 'b2b';
    else if (inter && threshold !== null && l.totalPaise > threshold) section = l.kind === 'credit_note' ? 'cdnur' : 'b2cl';
    else section = 'b2cs';
    if (section === 'b2cs') {
      const k = `${l.month}|${l.placeOfSupply?.code}|${l.ratePercent}|${l.status}`;
      const g = b2cs.get(k) || { section, status: l.status, month: l.month, number: '', date: null, gstin: '', name: '', count: 0, pos: l.placeOfSupply?.name || '', sac: '', ratePercent: l.ratePercent, taxablePaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0, totalPaise: 0 };
      g.count += 1; for (const x of ['taxablePaise', 'igstPaise', 'cgstPaise', 'sgstPaise', 'totalPaise']) g[x] += l.sign * l[x];
      b2cs.set(k, g);
    } else out.push({ section, status: l.status, month: l.month, number: l.number, date: l.date, gstin: l.party?.gstin || '', name: l.party?.name || '', count: 1, pos: l.placeOfSupply?.name || '', sac: l.sac, ratePercent: l.ratePercent,
      taxablePaise: l.taxablePaise, igstPaise: l.igstPaise, cgstPaise: l.cgstPaise, sgstPaise: l.sgstPaise, totalPaise: l.totalPaise, against: l.linkedInvoiceNumber || '' });
    const hk = `${l.sac || '(no SAC)'}|${l.ratePercent}`;
    const h = hsn.get(hk) || { section: 'hsn', status: '', month: '', number: '', date: null, gstin: '', name: '', count: 0, pos: '', sac: l.sac || '(no SAC)', ratePercent: l.ratePercent, taxablePaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0, totalPaise: 0 };
    h.count += 1; for (const x of ['taxablePaise', 'igstPaise', 'cgstPaise', 'sgstPaise', 'totalPaise']) h[x] += l.sign * l[x];
    hsn.set(hk, h);
  }
  for (const g of b2cs.values()) out.push({ ...g, name: `${g.count} document${g.count === 1 ? '' : 's'} (${monthLabel(g.month)})` });
  for (const h of hsn.values()) out.push({ ...h, name: `${h.count} document${h.count === 1 ? '' : 's'}` });
  for (const kind of ['invoice', 'credit_note']) {
    const issued = lines.filter((l) => l.status === 'issued' && l.kind === kind).sort((a, b) => a.sequence - b.sequence);
    if (issued.length) out.push({ section: 'docs', status: 'issued', month: '', number: `${issued[0].number} to ${issued[issued.length - 1].number}`, date: null, gstin: '', name: `${KIND_LABEL[kind]}s: ${issued.length} issued, 0 cancelled`, count: issued.length, pos: '', sac: '', ratePercent: null, taxablePaise: null, igstPaise: null, cgstPaise: null, sgstPaise: null, totalPaise: null });
  }
  return out;
};

const gstr1Report = {
  key: 'gstr1', number: 13, label: 'GSTR-1 support', group: 'gst_returns', filters: ['period', 'section'],
  sections: Object.entries(GSTR1_SECTIONS).map(([key, l]) => ({ key, label: l })),
  description: 'Bulkimart\'s outward supplies in GSTR-1 tables: B2B, B2CL, B2CS, credit notes (CDNR / CDNUR), HSN/SAC summary and documents issued.',
  run: async (f) => {
    const { lines, notes, settings } = await invoiceLines(f);
    const rows = gstr1Rows(lines, settings).filter((r) => !f.section || r.section === f.section);
    const extra = [];
    if (settings?.b2clThresholdPaise == null) extra.push('B2CL threshold is not set (Tax settings), so every invoice to an unregistered buyer is in B2CS.');
    return {
      columns: [
        { label: 'Table', get: (r) => GSTR1_SECTIONS[r.section] }, { label: 'Status', get: (r) => STATUS_LABEL[r.status] || '' }, { label: 'Number', get: (r) => r.number },
        { label: 'Date', type: 'date', get: (r) => r.date }, { label: 'Recipient GSTIN', get: (r) => r.gstin }, { label: 'Recipient / details', get: (r) => r.name, width: 28 },
        { label: 'Place of supply', get: (r) => r.pos }, { label: 'SAC', get: (r) => r.sac }, { label: 'Rate %', type: 'number', get: (r) => r.ratePercent },
        { label: 'Taxable value', type: 'rupees', get: (r) => inr(r.taxablePaise) }, { label: 'IGST', type: 'rupees', get: (r) => inr(r.igstPaise) },
        { label: 'CGST', type: 'rupees', get: (r) => inr(r.cgstPaise) }, { label: 'SGST', type: 'rupees', get: (r) => inr(r.sgstPaise) }, { label: 'Total', type: 'rupees', get: (r) => inr(r.totalPaise) },
        { label: 'Against invoice', get: (r) => r.against || '' },
      ],
      rows, totals: { count: rows.length },
      notes: ['Support for preparing GSTR-1; the CA files on the GST portal. B2CS and HSN rows are net of credit notes.', ...extra, ...notes],
    };
  },
};

/* ------------------------------------------------------------------------------------------- 14 GSTR-3B, 17 GSTR-9 */

const TCS_HEADS = ['tcs_igst', 'tcs_cgst', 'tcs_sgst'];

/** Per-month GST position: outward tax, exempt supplies, RCM, ITC, challans, TCS (kept separate). */
async function gstPosition(f) {
  const [{ lines, notes }, reg, rules, bills, expenses, payeeInv, challans, tcs] = await Promise.all([
    invoiceLines(f), buildIncomeRegister(f), loadActiveRules('fee_gst'),
    approvedEntries('purchase_bill', f), approvedEntries('expense', f), approvedEntries('payee_invoice', f),
    TaxEntry.find({ type: 'gst_challan', status: 'approved', month: { $in: monthsOf(f) } }).lean(),
    tcsLines(f),
  ]);
  const by = new Map();
  const blank = (m) => ({ month: m, outTaxable: 0, outIgst: 0, outCgst: 0, outSgst: 0, creditTaxable: 0, creditTax: 0, exempt: 0, rcmTaxable: 0, rcmIgst: 0, rcmCgst: 0, rcmSgst: 0,
    itcIgst: 0, itcCgst: 0, itcSgst: 0, itcOther: 0, itcIneligible: 0, paidIgst: 0, paidCgst: 0, paidSgst: 0, paidCess: 0, paidOther: 0, tcsCollected: 0, tcsDeposited: 0 });
  for (const m of monthsOf(f)) by.set(m, blank(m));
  const row = (m) => { if (!by.has(m)) by.set(m, blank(m)); return by.get(m); };
  for (const l of lines) {
    const r = row(l.month);
    if (l.kind === 'credit_note') { r.creditTaxable += l.taxablePaise; r.creditTax += l.gstPaise; }
    r.outTaxable += l.sign * l.taxablePaise; r.outIgst += l.sign * l.igstPaise; r.outCgst += l.sign * l.cgstPaise; r.outSgst += l.sign * l.sgstPaise;
  }
  for (const x of reg.rows) {
    const rule = ruleFor(rules, x.stream, istDay(x.date));
    if (rule && ['exempt', 'nil', 'non_gst'].includes(rule.taxability)) row(x.month).exempt += x.totalPaise;
  }
  for (const e of bills) {
    const d = e.data, r = row(e.month);
    if (d.reverseCharge) { r.rcmTaxable += d.taxableValue; r.rcmIgst += d.igst; r.rcmCgst += d.cgst; r.rcmSgst += d.sgst; }
    if (d.itcEligibility === 'eligible') { r.itcIgst += d.igst; r.itcCgst += d.cgst; r.itcSgst += d.sgst; } else r.itcIneligible += d.igst + d.cgst + d.sgst;
  }
  for (const e of expenses) if (e.data.itcClaimed) row(e.month).itcOther += e.data.gstAmount || 0;
  for (const e of payeeInv) if (e.data.itcEligible) row(e.month).itcOther += e.data.gstAmount || 0;
  for (const c of challans) {
    const r = row(c.month), a = c.data.amount || 0;
    if (c.data.taxHead === 'igst') r.paidIgst += a; else if (c.data.taxHead === 'cgst') r.paidCgst += a; else if (c.data.taxHead === 'sgst') r.paidSgst += a; else if (c.data.taxHead === 'cess') r.paidCess += a;
    else if (TCS_HEADS.includes(c.data.taxHead)) r.tcsDeposited += a;
    else if (['interest', 'late_fee', 'penalty'].includes(c.data.taxHead)) r.paidOther += a;
  }
  for (const t of tcs.lines) row(t.month).tcsCollected += t.tcsPaise;
  const rows = [...by.values()].sort((a, b) => a.month.localeCompare(b.month)).map((r) => {
    const output = r.outIgst + r.outCgst + r.outSgst + r.rcmIgst + r.rcmCgst + r.rcmSgst;
    const itc = r.itcIgst + r.itcCgst + r.itcSgst + r.itcOther;
    const net = output - itc;
    const paid = r.paidIgst + r.paidCgst + r.paidSgst + r.paidCess;
    return { ...r, outputTax: output, itcTotal: itc, netPayable: net, paidTotal: paid, difference: Math.max(net, 0) - paid };
  });
  return { rows, notes: [...notes, ...tcs.notes] };
}

const gstr3bReport = {
  key: 'gstr3b', number: 14, label: 'GSTR-3B support', group: 'gst_returns', filters: ['period'],
  description: 'Month by month: output tax on Bulkimart\'s invoices, exempt supplies, reverse charge, eligible ITC, net tax payable and GST paid by challan. TCS is shown separately.',
  run: async (f) => {
    const { rows, notes } = await gstPosition(f);
    return {
      columns: [
        { label: 'Month', get: (r) => monthLabel(r.month) },
        { label: '3.1(a) Taxable value', type: 'rupees', get: (r) => inr(r.outTaxable) }, { label: '3.1(a) IGST', type: 'rupees', get: (r) => inr(r.outIgst) },
        { label: '3.1(a) CGST', type: 'rupees', get: (r) => inr(r.outCgst) }, { label: '3.1(a) SGST', type: 'rupees', get: (r) => inr(r.outSgst) },
        { label: '3.1(c) Exempt / nil / non-GST', type: 'rupees', get: (r) => inr(r.exempt) },
        { label: '3.1(d) RCM taxable value', type: 'rupees', get: (r) => inr(r.rcmTaxable) }, { label: '3.1(d) RCM tax', type: 'rupees', get: (r) => inr(r.rcmIgst + r.rcmCgst + r.rcmSgst) },
        { label: '4(A) ITC IGST', type: 'rupees', get: (r) => inr(r.itcIgst) }, { label: '4(A) ITC CGST', type: 'rupees', get: (r) => inr(r.itcCgst) }, { label: '4(A) ITC SGST', type: 'rupees', get: (r) => inr(r.itcSgst) },
        { label: '4(A) ITC not split', type: 'rupees', get: (r) => inr(r.itcOther) }, { label: '4(B) ITC not eligible', type: 'rupees', get: (r) => inr(r.itcIneligible) },
        { label: 'Output + RCM tax', type: 'rupees', get: (r) => inr(r.outputTax) }, { label: 'Eligible ITC', type: 'rupees', get: (r) => inr(r.itcTotal) },
        { label: 'Net tax payable (before set-off)', type: 'rupees', get: (r) => inr(r.netPayable) }, { label: 'GST paid by challan', type: 'rupees', get: (r) => inr(r.paidTotal) },
        { label: 'Interest / late fee paid', type: 'rupees', get: (r) => inr(r.paidOther) }, { label: 'Unpaid (payable − paid)', type: 'rupees', get: (r) => inr(r.difference) },
        { label: 'TCS collected (separate)', type: 'rupees', get: (r) => inr(r.tcsCollected) }, { label: 'TCS deposited (separate)', type: 'rupees', get: (r) => inr(r.tcsDeposited) },
      ],
      rows, totals: { count: rows.length, taxablePaise: sum(rows, 'outTaxable'), gstPaise: sum(rows, 'outputTax'), itcPaise: sum(rows, 'itcTotal'), paidPaise: sum(rows, 'paidTotal') },
      notes: ['Support for preparing GSTR-3B. The order in which ITC is set off against IGST / CGST / SGST is applied by the CA on the portal; "Net tax payable" is before that set-off.',
        '"ITC not split" is GST on expenses and payee invoices entered as one amount.', ...notes, ...(await pendingNote(['purchase_bill', 'gst_challan', 'expense', 'payee_invoice'], f))],
    };
  },
};

const gstr9Report = {
  key: 'gstr9', number: 17, label: 'GSTR-9 support (annual)', group: 'gst_returns', filters: ['period'],
  description: 'The financial year\'s outward supplies, credit notes, exempt supplies, ITC and GST paid, month by month with a year total. The CA confirms applicability and final figures.',
  run: async (f) => {
    const { rows: months, notes } = await gstPosition(f);
    const keys = ['outTaxable', 'outIgst', 'outCgst', 'outSgst', 'creditTaxable', 'creditTax', 'exempt', 'rcmTaxable', 'itcTotal', 'itcIneligible', 'paidTotal', 'paidOther'];
    const total = { month: 'total', ...Object.fromEntries(keys.map((k) => [k, sum(months, k)])) };
    const rows = [...months, total];
    return {
      columns: [
        { label: 'Month', get: (r) => (r.month === 'total' ? 'Year total' : monthLabel(r.month)) },
        { label: 'Outward taxable value (net)', type: 'rupees', get: (r) => inr(r.outTaxable) }, { label: 'IGST', type: 'rupees', get: (r) => inr(r.outIgst) },
        { label: 'CGST', type: 'rupees', get: (r) => inr(r.outCgst) }, { label: 'SGST', type: 'rupees', get: (r) => inr(r.outSgst) },
        { label: 'Credit notes – taxable', type: 'rupees', get: (r) => inr(r.creditTaxable) }, { label: 'Credit notes – tax', type: 'rupees', get: (r) => inr(r.creditTax) },
        { label: 'Exempt / nil / non-GST', type: 'rupees', get: (r) => inr(r.exempt) }, { label: 'Inward supplies on RCM', type: 'rupees', get: (r) => inr(r.rcmTaxable) },
        { label: 'ITC availed', type: 'rupees', get: (r) => inr(r.itcTotal) }, { label: 'ITC not eligible', type: 'rupees', get: (r) => inr(r.itcIneligible) },
        { label: 'GST paid by challan', type: 'rupees', get: (r) => inr(r.paidTotal) }, { label: 'Interest / late fee', type: 'rupees', get: (r) => inr(r.paidOther) },
      ],
      rows, totals: { count: months.length, taxablePaise: total.outTaxable, itcPaise: total.itcTotal, paidPaise: total.paidTotal },
      notes: ['Choose a whole financial year for GSTR-9. Amendments made in the following year\'s returns are not included.', ...notes],
    };
  },
};

/* ------------------------------------------------------------------------------------------- 15 challans, 16 filings */

const challanReport = {
  key: 'challans', number: 15, label: 'Tax payments & challans', group: 'gst_returns', filters: ['period', 'search'],
  description: 'Every GST, TCS and TDS payment entered by the accounts team: tax head, period, amount, payment date, CPIN / CIN and reconciliation status.',
  run: async (f) => {
    let entries = await approvedEntries('gst_challan', f);
    if (f.search) entries = entries.filter((e) => `${e.summary} ${e.data.cpin} ${e.data.cin} ${e.data.bankRef}`.toLowerCase().includes(f.search.toLowerCase()));
    const rows = entries.map((e) => ({ ...e.data, e }));
    const byHead = new Map();
    for (const r of rows) byHead.set(r.taxHead, (byHead.get(r.taxHead) || 0) + r.amount);
    return {
      columns: [
        { label: 'Tax period', get: (r) => monthLabel(r.taxPeriod) }, { label: 'Tax head', get: (r) => label('gst_challan', 'taxHead', r.taxHead) }, { label: 'TDS section', get: (r) => r.tdsSection },
        { label: 'Amount', type: 'rupees', get: (r) => inr(r.amount) }, { label: 'Payment date', get: (r) => r.paymentDate }, { label: 'CPIN', get: (r) => r.cpin }, { label: 'CIN', get: (r) => r.cin },
        { label: 'Bank reference', get: (r) => r.bankRef }, { label: 'Reconciliation', get: (r) => label('gst_challan', 'reconciliationStatus', r.reconciliationStatus) },
        { label: 'Approved by', get: (r) => r.e.approval?.checkerName || '' }, { label: 'Documents', type: 'number', get: (r) => docs(r.e) }, { label: 'Checks', get: (r) => checks(r.e), width: 28 },
      ],
      rows, totals: { count: rows.length, paidPaise: sum(rows, 'amount') },
      notes: [...[...byHead.entries()].map(([h, p]) => `${label('gst_challan', 'taxHead', h)}: ₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`),
        ...(rows.some((r) => r.reconciliationStatus !== 'matched') ? ['Some payments are not yet marked "Matched" with the bank / portal.'] : []), ...(await pendingNote(['gst_challan'], f))],
    };
  },
};

const FILED = ['filed', 'filed_and_paid'];
export const dueStatus = (d, today) => {
  if (FILED.includes(d.status)) return d.filedDate && d.filedDate > d.dueDate ? 'Filed late' : 'Filed';
  if (d.dueDate < today) return 'Overdue';
  const days = Math.round((new Date(`${d.dueDate}T00:00:00Z`) - new Date(`${today}T00:00:00Z`)) / 86400000);
  return days <= 7 ? `Due in ${days} day${days === 1 ? '' : 's'}` : 'Upcoming';
};

const filingReport = {
  key: 'filing_calendar', number: 16, label: 'Filing status & due-date calendar', group: 'gst_returns', filters: ['period', 'search'],
  description: 'Every return on the calendar: due date, who it is assigned to, status, ARN and filing date, with overdue and due-soon returns flagged.',
  run: async (f, { now = new Date() } = {}) => {
    const today = istDay(now);
    let entries = await TaxEntry.find({ type: 'filing', status: { $in: ['approved', 'pending'] }, date: { $gte: f.fromAt, $lte: f.toAt } }).sort({ date: 1 }).lean();
    if (f.search) entries = entries.filter((e) => `${e.summary} ${e.data.assignedTo} ${e.data.arn}`.toLowerCase().includes(f.search.toLowerCase()));
    const rows = entries.map((e) => ({ ...e.data, e, due: dueStatus(e.data, today) }));
    return {
      columns: [
        { label: 'Due date', get: (r) => r.dueDate }, { label: 'Return', get: (r) => (r.form === 'Other' ? r.formOther : r.form) },
        { label: 'Period', get: (r) => (r.periodType === 'month' ? monthLabel(r.periodMonth) : r.periodType === 'quarter' ? `${r.periodQuarter} FY ${r.fy}` : `FY ${r.fy}`) },
        { label: 'GSTIN / TAN', get: (r) => r.registration }, { label: 'Assigned to', get: (r) => r.assignedTo }, { label: 'Status', get: (r) => label('filing', 'status', r.status) },
        { label: 'Due status', get: (r) => r.due }, { label: 'ARN', get: (r) => r.arn }, { label: 'Filed on', get: (r) => r.filedDate }, { label: 'Tax paid on', get: (r) => r.paymentDate },
        { label: 'Challan', get: (r) => r.challanRef }, { label: 'Documents', type: 'number', get: (r) => docs(r.e) },
        { label: 'Record', get: (r) => (r.e.status === 'approved' ? 'Approved' : 'Waiting for approval') }, { label: 'Remarks', get: (r) => r.remarks, width: 28 },
      ],
      rows, totals: { count: rows.length, overdue: rows.filter((r) => r.due === 'Overdue').length, dueSoon: rows.filter((r) => r.due.startsWith('Due in')).length },
      notes: ['Due dates are entered by the accounts team (Accounts entries → Return filing calendar) so they follow the current law and any extensions.',
        'Records waiting for approval are shown here too, so nothing on the calendar is missed.'],
    };
  },
};

/* ------------------------------------------------------------------------------------------- 21 TCS, 22 GSTR-8 */

/** GST TCS on sellers' supplies, one line per seller per month, under the approved TCS rule (exported for tests). */
async function tcsLines(f) {
  const rules = await loadActiveRules('tcs');
  const entries = await ledgerRows({ account: { $in: ['merchandise_gross', 'tcs_liability'] }, sellerId: { $exists: true }, createdAt: { $gte: f.fromAt, $lte: f.toAt } }, 'account direction amount createdAt sellerId orderId metadata');
  const sellerIds = [...new Set(entries.map((e) => String(e.sellerId)))];
  const orderIds = [...new Set(entries.map((e) => e.orderId).filter(Boolean).map(String))];
  const [sellers, orders] = await Promise.all([
    Seller.find({ _id: { $in: sellerIds } }).select('businessName storeDetails.name storeDetails.state gstin pan').lean(),
    Order.find({ _id: { $in: orderIds } }).select('shippingAddress.state').lean(),
  ]);
  const sMap = new Map(sellers.map((s) => [String(s._id), s]));
  const oMap = new Map(orders.map((o) => [String(o._id), o]));
  const by = new Map();
  let noRule = 0;
  const pendingCa = new Set();
  for (const e of entries) {
    const s = sMap.get(String(e.sellerId)) || {};
    const gstin = (s.gstin || '').toUpperCase();
    const month = istMonth(e.createdAt);
    const k = `${e.sellerId}|${month}`;
    const g = by.get(k) || { sellerId: String(e.sellerId), month, sellerName: sellerName(s), gstin, pan: (s.pan || '').toUpperCase(), state: resolveIndianState(s.storeDetails?.state)?.name || '',
      suppliesPaise: 0, returnsPaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0, tcsPaise: 0, bookedPaise: 0, ratePercent: null, caStatus: '', excluded: '' };
    if (e.account === 'tcs_liability') { g.bookedPaise += signed(e); by.set(k, g); continue; }
    const taxable = Number.isSafeInteger(e.metadata?.taxableValuePaise) ? e.metadata.taxableValuePaise : paise(e.amount);
    const sign = e.direction === 'credit' ? 1 : -1;
    if (sign > 0) g.suppliesPaise += taxable; else g.returnsPaise += taxable;
    const rule = ruleFor(rules, 'gst_tcs', istDay(e.createdAt));
    if (!rule) { noRule += 1; by.set(k, g); continue; }
    if (rule.appliesTo === 'registered' && !isValidGstin(gstin)) { g.excluded = 'No GSTIN (rule covers registered sellers only)'; by.set(k, g); continue; }
    if (rule.caStatus === 'pending_ca') pendingCa.add(1);
    g.ratePercent = rule.ratePercent; g.caStatus = rule.caStatus;
    const sellerState = isValidGstin(gstin) ? gstin.slice(0, 2) : resolveIndianState(s.storeDetails?.state)?.code;
    const place = resolveIndianState(oMap.get(String(e.orderId))?.shippingAddress?.state)?.code;
    const intra = Boolean(sellerState && place && sellerState === place);
    const tcs = Math.round((taxable * rule.ratePercent) / 100);
    if (intra) { const half = Math.round((taxable * rule.ratePercent) / 200); g.cgstPaise += sign * half; g.sgstPaise += sign * half; g.tcsPaise += sign * half * 2; } else { g.igstPaise += sign * tcs; g.tcsPaise += sign * tcs; }
    by.set(k, g);
  }
  const lines = [...by.values()].map((g) => ({ ...g, netPaise: g.suppliesPaise - g.returnsPaise })).sort((a, b) => a.month.localeCompare(b.month) || b.netPaise - a.netPaise);
  const notes = [];
  if (noRule) notes.push('No approved GST TCS rule covers some of these dates, so TCS is 0 there. Add one under Tax rules.');
  if (pendingCa.size) notes.push('The TCS rule used is still marked "Pending CA Review": do not file from these figures until the CA confirms it.');
  notes.push('Place of supply is the customer\'s delivery state: same state as the seller → CGST + SGST, otherwise IGST.');
  return { lines, notes };
}

const tcsReport = {
  key: 'gst_tcs', number: 21, label: 'GST TCS (section 52)', group: 'tcs_tds', filters: ['period', 'search'],
  description: 'TCS on each seller\'s supplies through Bulkimart, per month: supplies, returns, net value, TCS rate and TCS split into IGST / CGST / SGST, against what the ledger booked.',
  run: async (f) => {
    const { lines, notes } = await tcsLines(f);
    const rows = lines.filter((r) => !f.search || `${r.sellerName} ${r.gstin} ${r.pan}`.toLowerCase().includes(f.search.toLowerCase()));
    return {
      columns: [
        { label: 'Month', get: (r) => monthLabel(r.month) }, { label: 'Seller', get: (r) => r.sellerName, width: 26 }, { label: 'GSTIN', get: (r) => r.gstin }, { label: 'PAN', get: (r) => r.pan },
        { label: 'State', get: (r) => r.state }, { label: 'Supplies (taxable)', type: 'rupees', get: (r) => inr(r.suppliesPaise) }, { label: 'Returns (taxable)', type: 'rupees', get: (r) => inr(r.returnsPaise) },
        { label: 'Net taxable supplies', type: 'rupees', get: (r) => inr(r.netPaise) }, { label: 'TCS rate %', type: 'number', get: (r) => r.ratePercent },
        { label: 'TCS IGST', type: 'rupees', get: (r) => inr(r.igstPaise) }, { label: 'TCS CGST', type: 'rupees', get: (r) => inr(r.cgstPaise) }, { label: 'TCS SGST', type: 'rupees', get: (r) => inr(r.sgstPaise) },
        { label: 'TCS total', type: 'rupees', get: (r) => inr(r.tcsPaise) }, { label: 'TCS booked in ledger', type: 'rupees', get: (r) => inr(r.bookedPaise) },
        { label: 'Not covered because', get: (r) => r.excluded }, { label: 'Rule', get: (r) => CA[r.caStatus] || '' },
      ],
      rows, totals: { count: rows.length, netPaise: sum(rows, 'netPaise'), tcsPaise: sum(rows, 'tcsPaise') }, notes,
    };
  },
};

const filingFor = (filings, form, pred) => filings.find((e) => e.data.form === form && pred(e.data));
const filingText = (e) => (e ? `${label('filing', 'status', e.data.status)}${e.data.arn ? ` · ARN ${e.data.arn}` : ''}` : 'Not on calendar');

const gstr8Report = {
  key: 'gstr8', number: 22, label: 'GSTR-8 support', group: 'tcs_tds', filters: ['period'],
  description: 'Month by month: sellers covered, net supplies, TCS due by head, TCS deposited by challan, the difference, and the GSTR-8 filing status.',
  run: async (f) => {
    const [{ lines, notes }, challans, filings] = await Promise.all([
      tcsLines(f), TaxEntry.find({ type: 'gst_challan', status: 'approved', 'data.taxHead': { $in: TCS_HEADS }, month: { $in: monthsOf(f) } }).lean(),
      TaxEntry.find({ type: 'filing', status: { $in: ['approved', 'pending'] }, 'data.form': 'GSTR-8' }).lean(),
    ]);
    const by = new Map(monthsOf(f).map((m) => [m, { month: m, sellers: new Set(), netPaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0, tcsPaise: 0, depositedPaise: 0 }]));
    for (const l of lines) { const r = by.get(l.month); if (!r) continue; if (l.tcsPaise) r.sellers.add(l.gstin || l.sellerId); r.netPaise += l.netPaise; r.igstPaise += l.igstPaise; r.cgstPaise += l.cgstPaise; r.sgstPaise += l.sgstPaise; r.tcsPaise += l.tcsPaise; }
    for (const c of challans) { const r = by.get(c.month); if (r) r.depositedPaise += c.data.amount || 0; }
    const rows = [...by.values()].map((r) => ({ ...r, sellers: r.sellers.size, diffPaise: r.tcsPaise - r.depositedPaise, filing: filingText(filingFor(filings, 'GSTR-8', (d) => d.periodMonth === r.month)) }));
    return {
      columns: [
        { label: 'Month', get: (r) => monthLabel(r.month) }, { label: 'Sellers with TCS', type: 'number', get: (r) => r.sellers }, { label: 'Net taxable supplies', type: 'rupees', get: (r) => inr(r.netPaise) },
        { label: 'TCS IGST', type: 'rupees', get: (r) => inr(r.igstPaise) }, { label: 'TCS CGST', type: 'rupees', get: (r) => inr(r.cgstPaise) }, { label: 'TCS SGST', type: 'rupees', get: (r) => inr(r.sgstPaise) },
        { label: 'TCS due', type: 'rupees', get: (r) => inr(r.tcsPaise) }, { label: 'TCS deposited', type: 'rupees', get: (r) => inr(r.depositedPaise) },
        { label: 'Not yet deposited', type: 'rupees', get: (r) => inr(r.diffPaise) }, { label: 'GSTR-8 status', get: (r) => r.filing },
      ],
      rows, totals: { count: rows.length, tcsPaise: sum(rows, 'tcsPaise'), paidPaise: sum(rows, 'depositedPaise') },
      notes: ['Seller-wise detail is in report 21. TCS deposits are challans with a "GST TCS" tax head; filing status comes from the return calendar.', ...notes],
    };
  },
};

/* ------------------------------------------------------------------------------------------- 26 TDS payable, 28 26Q */

/**
 * TDS lines: (a) on sellers' sales under every approved TDS rule for payee type "seller" (e.g. s.194-O), worked out
 * on the financial year's running total so a yearly threshold is respected; (b) on vendor / CA / CS invoices as
 * entered. Exported for tests via _test.
 */
async function tdsLines(f) {
  const rules = (await loadActiveRules('tds')).filter((r) => r.payeeType === 'seller');
  const out = [];
  const notes = [];
  if (rules.length) {
    const fyStart = new Date(`${financialYearRange(fyOfMonth(istMonth(f.fromAt))).from}T00:00:00.000+05:30`);
    const entries = await ledgerRows({ account: { $in: ['merchandise_gross', 'tds_liability'] }, sellerId: { $exists: true }, createdAt: { $gte: fyStart, $lte: f.toAt } }, 'account direction amount createdAt sellerId metadata');
    const sellers = new Map((await Seller.find({ _id: { $in: [...new Set(entries.map((e) => String(e.sellerId)))] } }).select('businessName storeDetails.name businessType pan').lean()).map((s) => [String(s._id), s]));
    const months = new Map();
    for (const e of entries) {
      const k = `${e.sellerId}|${istMonth(e.createdAt)}`;
      const m = months.get(k) || { sellerId: String(e.sellerId), month: istMonth(e.createdAt), grossPaise: 0, taxablePaise: 0, bookedPaise: 0, lastAt: e.createdAt };
      if (e.account === 'tds_liability') m.bookedPaise += signed(e);
      else {
        const sign = e.direction === 'credit' ? 1 : -1;
        m.grossPaise += sign * paise(e.amount);
        m.taxablePaise += sign * (Number.isSafeInteger(e.metadata?.taxableValuePaise) ? e.metadata.taxableValuePaise : paise(e.amount));
      }
      if (e.createdAt > m.lastAt) m.lastAt = e.createdAt;
      months.set(k, m);
    }
    const ordered = [...months.values()].sort((a, b) => a.month.localeCompare(b.month));
    const running = new Map(); // sellerId|ruleKey|fy → { base, tds }
    let pendingCa = false;
    for (const m of ordered) {
      const s = sellers.get(m.sellerId) || {};
      const pan = (s.pan || '').toUpperCase();
      const day = `${m.month}-15`;
      for (const key of [...new Set(rules.map((r) => r.key))]) {
        const rule = ruleFor(rules, key, day);
        if (!rule) continue;
        const fy = fyOfMonth(m.month);
        const rk = `${m.sellerId}|${key}|${fy}`;
        const acc = running.get(rk) || { base: 0, tds: 0 };
        const base = rule.base === 'gross' ? m.grossPaise : m.taxablePaise;
        acc.base += base;
        const hasPan = isValidPan(pan);
        const rate = hasPan ? rule.ratePercent : (rule.noPanRatePercent ?? rule.ratePercent);
        const exempt = hasPan && rule.thresholdPaise !== null && rule.thresholdBusinessTypes.includes(s.businessType) && acc.base <= rule.thresholdPaise;
        const dueToDate = exempt ? 0 : Math.round((acc.base * rate) / 100);
        const tds = dueToDate - acc.tds;
        acc.tds = dueToDate;
        running.set(rk, acc);
        if (m.month < istMonth(f.fromAt)) continue; // only used to build the year's running total
        if (rule.caStatus === 'pending_ca') pendingCa = true;
        out.push({ source: 'seller', month: m.month, date: istDay(m.lastAt), payeeType: 'Seller', payee: sellerName(s), pan, section: rule.section, rule: rule.label || rule.key, basePaise: base, thresholdPaise: rule.thresholdPaise,
          ratePercent: rate, tdsPaise: tds, bookedPaise: m.bookedPaise, exempt, caStatus: rule.caStatus });
      }
    }
    if (pendingCa) notes.push('Seller TDS uses a rule still marked "Pending CA Review": do not deposit or file from these figures until the CA confirms it.');
    notes.push('Seller TDS follows the financial year\'s running total: when a yearly threshold is crossed, TDS on the whole year so far falls in that month.');
  } else notes.push('No approved TDS rule for sellers (e.g. section 194-O), so no TDS is worked out on sellers\' sales. Add one under Tax rules if the CA confirms it applies.');
  const invoices = await approvedEntries('payee_invoice', f);
  for (const e of invoices) {
    const d = e.data;
    if (!d.tdsAmount) continue;
    out.push({ source: 'invoice', month: e.month, date: d.invoiceDate, payeeType: label('payee_invoice', 'payeeType', d.payeeType), payee: d.payeeName, pan: d.payeePan || '', section: d.tdsSection, rule: `Invoice ${d.invoiceNo}`,
      basePaise: d.grossFee, thresholdPaise: null, ratePercent: d.tdsRate, tdsPaise: d.tdsAmount, bookedPaise: null, exempt: false, caStatus: '' });
  }
  return { lines: out, notes };
}

const sectionKey = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const tdsPayableReport = {
  key: 'tds_payable', number: 26, label: 'TDS deducted & payable', group: 'tcs_tds', filters: ['period', 'search'],
  description: 'TDS Bulkimart must deduct: on sellers\' sales under the approved TDS rules, and on vendor / CA / CS invoices. Shows what was deposited for each section and month, and the 26Q status.',
  run: async (f) => {
    const [{ lines, notes }, challans, filings] = await Promise.all([
      tdsLines(f), TaxEntry.find({ type: 'gst_challan', status: 'approved', 'data.taxHead': 'tds', month: { $in: monthsOf(f) } }).lean(),
      TaxEntry.find({ type: 'filing', status: { $in: ['approved', 'pending'] }, 'data.form': 'TDS 26Q' }).lean(),
    ]);
    const payable = new Map(), deposited = new Map(), cins = new Map();
    for (const l of lines) { const k = `${sectionKey(l.section)}|${l.month}`; payable.set(k, (payable.get(k) || 0) + l.tdsPaise); }
    for (const c of challans) { const k = `${sectionKey(c.data.tdsSection)}|${c.month}`; deposited.set(k, (deposited.get(k) || 0) + (c.data.amount || 0)); if (c.data.cin) cins.set(k, [...(cins.get(k) || []), c.data.cin]); }
    let rows = lines.map((l) => {
      const k = `${sectionKey(l.section)}|${l.month}`, due = payable.get(k) || 0, dep = deposited.get(k) || 0;
      const q = quarterOfMonth(l.month), fy = fyOfMonth(l.month);
      return { ...l, groupPaise: due, depositedPaise: dep, depositStatus: !due ? '' : dep >= due ? 'Deposited' : dep ? `Short by ₹${((due - dep) / 100).toFixed(2)}` : 'Not deposited', cins: (cins.get(k) || []).join(', '),
        returnStatus: filingText(filingFor(filings, 'TDS 26Q', (d) => d.fy === fy && d.periodQuarter === q)) };
    });
    if (f.search) rows = rows.filter((r) => `${r.payee} ${r.pan} ${r.section}`.toLowerCase().includes(f.search.toLowerCase()));
    return {
      columns: [
        { label: 'Month', get: (r) => monthLabel(r.month) }, { label: 'Payee type', get: (r) => r.payeeType }, { label: 'Payee', get: (r) => r.payee, width: 26 }, { label: 'PAN', get: (r) => r.pan },
        { label: 'Section', get: (r) => r.section }, { label: 'Rule / source', get: (r) => r.rule }, { label: 'Amount paid / credited', type: 'rupees', get: (r) => inr(r.basePaise) },
        { label: 'Yearly threshold', type: 'rupees', get: (r) => inr(r.thresholdPaise) }, { label: 'Rate %', type: 'number', get: (r) => r.ratePercent }, { label: 'TDS', type: 'rupees', get: (r) => inr(r.tdsPaise) },
        { label: 'Below threshold', get: (r) => (r.exempt ? 'Yes' : '') }, { label: 'TDS booked in ledger', type: 'rupees', get: (r) => inr(r.bookedPaise) },
        { label: 'Section-month TDS due', type: 'rupees', get: (r) => inr(r.groupPaise) }, { label: 'Section-month deposited', type: 'rupees', get: (r) => inr(r.depositedPaise) },
        { label: 'Deposit status', get: (r) => r.depositStatus }, { label: 'Challan CIN', get: (r) => r.cins }, { label: '26Q status', get: (r) => r.returnStatus }, { label: 'Rule', get: (r) => CA[r.caStatus] || '' },
      ],
      rows, totals: { count: rows.length, tdsPaise: sum(rows, 'tdsPaise'), paidPaise: [...deposited.values()].reduce((s, v) => s + v, 0) },
      notes: ['Deposits are TDS challans (Accounts entries → Tax payments) matched by section and tax period.', ...notes, ...(await pendingNote(['payee_invoice', 'gst_challan'], f))],
    };
  },
};

const form26qReport = {
  key: 'form26q', number: 28, label: 'TDS challans & 26Q support', group: 'tcs_tds', filters: ['period', 'search'],
  description: 'Quarter by quarter, per deductee and section: amount paid or credited, TDS, the challans deposited for that section and quarter, and the 26Q filing status.',
  run: async (f) => {
    const [{ lines, notes }, challans, filings] = await Promise.all([
      tdsLines(f), TaxEntry.find({ type: 'gst_challan', status: 'approved', 'data.taxHead': 'tds', month: { $in: monthsOf(f) } }).lean(),
      TaxEntry.find({ type: 'filing', status: { $in: ['approved', 'pending'] }, 'data.form': 'TDS 26Q' }).lean(),
    ]);
    const by = new Map();
    for (const l of lines) {
      if (!l.tdsPaise && !l.basePaise) continue;
      const fy = fyOfMonth(l.month), q = quarterOfMonth(l.month);
      const k = `${fy}|${q}|${l.pan || l.payee}|${sectionKey(l.section)}`;
      const g = by.get(k) || { fy, quarter: q, payee: l.payee, pan: l.pan, section: l.section, lastDate: l.date, basePaise: 0, tdsPaise: 0 };
      g.basePaise += l.basePaise; g.tdsPaise += l.tdsPaise; if (l.date > g.lastDate) g.lastDate = l.date;
      by.set(k, g);
    }
    const chq = new Map();
    for (const c of challans) {
      const k = `${fyOfMonth(c.month)}|${quarterOfMonth(c.month)}|${sectionKey(c.data.tdsSection)}`;
      const g = chq.get(k) || { amount: 0, refs: [] };
      g.amount += c.data.amount || 0; g.refs.push([c.data.cin, c.data.paymentDate].filter(Boolean).join(' on '));
      chq.set(k, g);
    }
    let rows = [...by.values()].map((g) => {
      const c = chq.get(`${g.fy}|${g.quarter}|${sectionKey(g.section)}`);
      const filing = filingFor(filings, 'TDS 26Q', (d) => d.fy === g.fy && d.periodQuarter === g.quarter);
      return { ...g, challanPaise: c?.amount || 0, challans: (c?.refs || []).join('; '), status: filingText(filing), noPan: !isValidPan(g.pan) };
    }).sort((a, b) => `${a.fy}${a.quarter}`.localeCompare(`${b.fy}${b.quarter}`) || a.payee.localeCompare(b.payee));
    if (f.search) rows = rows.filter((r) => `${r.payee} ${r.pan} ${r.section}`.toLowerCase().includes(f.search.toLowerCase()));
    return {
      columns: [
        { label: 'FY', get: (r) => r.fy }, { label: 'Quarter', get: (r) => r.quarter }, { label: 'Deductee', get: (r) => r.payee, width: 26 }, { label: 'PAN', get: (r) => r.pan },
        { label: 'PAN missing', get: (r) => (r.noPan ? 'Yes' : '') }, { label: 'Section', get: (r) => r.section }, { label: 'Last payment / credit date', get: (r) => r.lastDate },
        { label: 'Amount paid / credited', type: 'rupees', get: (r) => inr(r.basePaise) }, { label: 'TDS', type: 'rupees', get: (r) => inr(r.tdsPaise) },
        { label: 'Challans for section & quarter', get: (r) => r.challans, width: 30 }, { label: 'Challan total (section & quarter)', type: 'rupees', get: (r) => inr(r.challanPaise) },
        { label: '26Q status', get: (r) => r.status },
      ],
      rows, totals: { count: rows.length, basePaise: sum(rows, 'basePaise'), tdsPaise: sum(rows, 'tdsPaise') },
      notes: ['Support for preparing Form 26Q; the CA prepares the statement in the government utility. Corrections are tracked through the return calendar remarks.', ...notes],
    };
  },
};

/* ------------------------------------------------------------------------------------------- 27 TDS receivable, 29 payee invoices */

const tdsReceivableReport = {
  key: 'tds_receivable', number: 27, label: 'TDS receivable', group: 'tcs_tds', filters: ['period', 'search'],
  description: 'TDS that others deducted from payments to Bulkimart: deductor and TAN, section, quarter, certificate, amount booked, and whether it matches Form 26AS / AIS.',
  run: async (f) => {
    let entries = await approvedEntries('tds_receivable', f);
    if (f.search) entries = entries.filter((e) => `${e.summary} ${e.data.deductorTan} ${e.data.certificateRef}`.toLowerCase().includes(f.search.toLowerCase()));
    const rows = entries.map((e) => ({ ...e.data, e, diff: e.data.bookedAmount === null ? null : e.data.bookedAmount - e.data.tdsAmount }));
    return {
      columns: [
        { label: 'Deductor', get: (r) => r.deductorName, width: 26 }, { label: 'TAN', get: (r) => r.deductorTan }, { label: 'Invoice / payment ref', get: (r) => r.invoiceRef }, { label: 'Section', get: (r) => r.section },
        { label: 'FY', get: (r) => r.fy }, { label: 'Quarter', get: (r) => r.quarter }, { label: 'Credited on', get: (r) => r.creditDate }, { label: 'Gross amount', type: 'rupees', get: (r) => inr(r.grossAmount) },
        { label: 'TDS', type: 'rupees', get: (r) => inr(r.tdsAmount) }, { label: 'Booked in accounts', type: 'rupees', get: (r) => inr(r.bookedAmount) }, { label: 'Booked − TDS', type: 'rupees', get: (r) => inr(r.diff) },
        { label: 'Certificate', get: (r) => r.certificateRef }, { label: '26AS / AIS', get: (r) => label('tds_receivable', 'reconciliationStatus', r.reconciliationStatus) },
        { label: 'Documents', type: 'number', get: (r) => docs(r.e) }, { label: 'Checks', get: (r) => checks(r.e), width: 28 },
      ],
      rows, totals: { count: rows.length, grossPaise: sum(rows, 'grossAmount'), tdsPaise: sum(rows, 'tdsAmount') },
      notes: ['Entered by the accounts team from Form 16A / 26AS / AIS.', ...(await pendingNote(['tds_receivable'], f))],
    };
  },
};

const payeeInvoiceReport = {
  key: 'payee_invoices', number: 29, label: 'Vendor / CA / CS invoices & expenses', group: 'accounts', filters: ['period', 'search'],
  description: 'Invoices from vendors, CAs, CSs and other professionals: fee, GST, ITC, TDS, net payable, payment and documents.',
  run: async (f) => {
    let entries = await approvedEntries('payee_invoice', f);
    if (f.search) entries = entries.filter((e) => `${e.summary} ${e.data.payeePan} ${e.data.payeeGstin}`.toLowerCase().includes(f.search.toLowerCase()));
    const rows = entries.map((e) => ({ ...e.data, e }));
    return {
      columns: [
        { label: 'Payee type', get: (r) => label('payee_invoice', 'payeeType', r.payeeType) }, { label: 'Payee', get: (r) => r.payeeName, width: 26 }, { label: 'PAN', get: (r) => r.payeePan },
        { label: 'GSTIN', get: (r) => r.payeeGstin }, { label: 'Invoice', get: (r) => r.invoiceNo }, { label: 'Invoice date', get: (r) => r.invoiceDate }, { label: 'Service', get: (r) => r.service },
        { label: 'Fee before GST', type: 'rupees', get: (r) => inr(r.grossFee) }, { label: 'GST', type: 'rupees', get: (r) => inr(r.gstAmount) }, { label: 'GST as ITC', get: (r) => yn(r.itcEligible) },
        { label: 'TDS section', get: (r) => r.tdsSection }, { label: 'TDS rate %', type: 'number', get: (r) => r.tdsRate }, { label: 'TDS', type: 'rupees', get: (r) => inr(r.tdsAmount) },
        { label: 'Net payable', type: 'rupees', get: (r) => inr(r.netPayable) }, { label: 'Payment', get: (r) => label('payee_invoice', 'paymentStatus', r.paymentStatus) },
        { label: 'Paid on', get: (r) => r.paymentDate }, { label: 'Payment ref', get: (r) => r.paymentRef }, { label: 'Documents', type: 'number', get: (r) => docs(r.e) }, { label: 'Checks', get: (r) => checks(r.e), width: 28 },
      ],
      rows, totals: { count: rows.length, grossPaise: sum(rows, 'grossFee'), gstPaise: sum(rows, 'gstAmount'), tdsPaise: sum(rows, 'tdsAmount'), payablePaise: sum(rows, 'netPayable') },
      notes: [...(await pendingNote(['payee_invoice'], f))],
    };
  },
};

/* ------------------------------------------------------------------------------------------- 25 P&L */

/** How each cost account is booked: +1 when a credit is a cost, −1 when a debit is. */
const COST_ACCOUNTS = { platform_discount_expense: ['Discounts funded by Bulkimart', 1], courier_expense: ['Courier costs', 1], cod_shortage_expense: ['COD cash shortages written off', 1], referral_expense: ['Referral rewards', -1] };

const profitLossReport = {
  key: 'profit_loss', number: 25, label: 'Profit & loss', group: 'accounts', filters: ['period'],
  description: 'Bulkimart\'s revenue by fee (its own share, without GST), money collected for riders and CA/CS providers (shown separately, not revenue), costs booked by the system, and expenses entered by the accounts team.',
  run: async (f) => {
    const [reg, rules, costs, expenses, bills, payee] = await Promise.all([
      buildIncomeRegister(f), loadActiveRules('fee_gst'),
      ledgerRows({ account: { $in: Object.keys(COST_ACCOUNTS) }, createdAt: { $gte: f.fromAt, $lte: f.toAt } }, 'account direction amount'),
      approvedEntries('expense', f), approvedEntries('purchase_bill', f), approvedEntries('payee_invoice', f),
    ]);
    const rows = [];
    const revenue = new Map(), passRider = { v: 0 }, passProvider = { v: 0 };
    for (const r of reg.rows) {
      let own = r.ownIncomePaise;
      if (!r.gstRecorded) {
        const rule = ruleFor(rules, r.stream, istDay(r.date));
        if (rule?.taxability === 'taxable' && rule.priceMode === 'inclusive') own -= taxOfRow(r, rule).gstPaise;
      }
      revenue.set(r.streamLabel, (revenue.get(r.streamLabel) || 0) + own);
      if (r.stream === 'parcel') passRider.v += r.taxablePaise - r.ownIncomePaise;
      if (r.stream === 'legal') passProvider.v += r.taxablePaise - r.ownIncomePaise;
    }
    let totalRevenue = 0;
    for (const [head, v] of revenue) { rows.push({ section: 'Revenue', head, amountPaise: v }); totalRevenue += v; }
    rows.push({ section: 'Revenue', head: 'Total revenue', amountPaise: totalRevenue, bold: true });
    rows.push({ section: 'Collected for others (not revenue)', head: 'Riders\' share of parcel fares', amountPaise: passRider.v });
    rows.push({ section: 'Collected for others (not revenue)', head: 'CA / CS providers\' share of legal fees', amountPaise: passProvider.v });
    const costBy = new Map();
    for (const e of costs) { const [head, sign] = COST_ACCOUNTS[e.account]; costBy.set(head, (costBy.get(head) || 0) + sign * signed(e)); }
    const expBy = new Map();
    const add = (head, v) => expBy.set(head, (expBy.get(head) || 0) + v);
    for (const e of expenses) add(e.data.category, e.data.amount + (e.data.itcClaimed ? 0 : e.data.gstAmount || 0));
    for (const e of bills) { const d = e.data; add(d.expenseHead, d.taxableValue + (d.itcEligibility === 'eligible' ? 0 : d.cgst + d.sgst + d.igst)); }
    for (const e of payee) { const d = e.data; add(`Professional / vendor fees – ${label('payee_invoice', 'payeeType', d.payeeType)}`, d.grossFee + (d.itcEligible ? 0 : d.gstAmount || 0)); }
    let totalCost = 0;
    for (const [head, v] of costBy) { rows.push({ section: 'Costs booked by the system', head, amountPaise: v }); totalCost += v; }
    for (const [head, v] of [...expBy.entries()].sort((a, b) => b[1] - a[1])) { rows.push({ section: 'Expenses entered by accounts', head, amountPaise: v }); totalCost += v; }
    rows.push({ section: 'Costs & expenses', head: 'Total costs & expenses', amountPaise: totalCost, bold: true });
    rows.push({ section: 'Result', head: totalRevenue - totalCost >= 0 ? 'Net profit' : 'Net loss', amountPaise: totalRevenue - totalCost, bold: true });
    return {
      columns: [{ label: 'Section', get: (r) => r.section, width: 30 }, { label: 'Head', get: (r) => r.head, width: 40 }, { label: 'Amount', type: 'rupees', get: (r) => inr(r.amountPaise) }],
      rows, totals: { count: rows.length, revenuePaise: totalRevenue, costPaise: totalCost, profitPaise: totalRevenue - totalCost },
      notes: ['A management view for the accountant, not audited accounts. Revenue excludes GST; where a fee\'s GST is not booked and its rule says the price includes GST, the GST is taken out.',
        'Riders\' and providers\' shares are collected for them and are not Bulkimart\'s revenue. Sellers\' sales are not included at all.',
        'GST that is eligible as ITC is not a cost; GST that is not eligible is added to the expense.', ...(await pendingNote(['expense', 'purchase_bill', 'payee_invoice'], f))],
    };
  },
};

/* ------------------------------------------------------------------------------------------- 18 audit export */

const auditIndexReport = {
  key: 'audit_index', number: 18, label: 'Audit / CA export & document index', group: 'gst_returns', filters: ['period', 'search'],
  description: 'Every accounts record in the period with its status, who entered and approved it, and each supporting document. "Download audit workbook" adds all registers, issued invoices and the full change history.',
  run: async (f) => {
    let entries = await TaxEntry.find({ date: { $gte: f.fromAt, $lte: f.toAt } }).sort({ type: 1, date: 1 }).lean();
    if (f.search) entries = entries.filter((e) => (e.summary || '').toLowerCase().includes(f.search.toLowerCase()));
    const rows = [];
    for (const e of entries) {
      const base = { type: ENTRY_TYPES[e.type]?.label || e.type, date: e.date, summary: e.summary, status: e.status, version: e.version, maker: e.approval?.makerName || '', checker: e.approval?.checkerName || '' };
      if (!(e.attachments || []).length) rows.push({ ...base, file: '', uploadedBy: '', uploadedAt: null });
      for (const a of e.attachments || []) rows.push({ ...base, file: a.name, uploadedBy: a.byName, uploadedAt: a.at });
    }
    const STATUS = { pending: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled' };
    return {
      columns: [
        { label: 'Record type', get: (r) => r.type }, { label: 'Date', type: 'date', get: (r) => r.date }, { label: 'Record', get: (r) => r.summary, width: 30 }, { label: 'Status', get: (r) => STATUS[r.status] },
        { label: 'Version', type: 'number', get: (r) => r.version }, { label: 'Entered / changed by', get: (r) => r.maker }, { label: 'Approved / rejected by', get: (r) => r.checker },
        { label: 'Document', get: (r) => r.file || '(none attached)' }, { label: 'Uploaded by', get: (r) => r.uploadedBy }, { label: 'Uploaded at', type: 'datetime', get: (r) => r.uploadedAt },
      ],
      rows, totals: { count: rows.length, records: entries.length, missingDocs: rows.filter((r) => !r.file).length },
      notes: ['Documents open from Accounts entries (signed links, admins only).'],
    };
  },
};

/* ------------------------------------------------------------------------------------------- 30 annual summary */

/** [section, line, report the figure comes from, that report's total]. */
const ANNUAL_LINES = [
  ['Income', 'Taxable value of Bulkimart\'s services', 'own_summary', 'taxablePaise'],
  ['Income', 'Bulkimart\'s own share of those services', 'own_summary', 'ownIncomePaise'],
  ['Profit & loss', 'Revenue (excluding GST)', 'profit_loss', 'revenuePaise'],
  ['Profit & loss', 'Costs & expenses', 'profit_loss', 'costPaise'],
  ['Profit & loss', 'Net profit / loss', 'profit_loss', 'profitPaise'],
  ['GST', 'Output GST booked', 'output_gst', 'gstPaise'],
  ['GST', 'Eligible input tax credit', 'itc', 'itcPaise'],
  ['TCS & TDS', 'GST TCS on sellers\' supplies', 'gst_tcs', 'tcsPaise'],
  ['TCS & TDS', 'TDS deducted by Bulkimart', 'tds_payable', 'tdsPaise'],
  ['TCS & TDS', 'TDS deducted by Bulkimart: deposited', 'tds_payable', 'paidPaise'],
  ['TCS & TDS', 'TDS receivable (deducted from Bulkimart)', 'tds_receivable', 'tdsPaise'],
  ['Tax payments', 'Tax paid through challans', 'challans', 'paidPaise'],
  ['Professional & vendor invoices', 'Fees before GST', 'payee_invoices', 'grossPaise'],
  ['Professional & vendor invoices', 'Net payable after TDS', 'payee_invoices', 'payablePaise'],
  ['Sellers (not Bulkimart\'s turnover)', 'Sellers\' gross sales', 'vendor_sales', 'grossPaise'],
  ['Sellers (not Bulkimart\'s turnover)', 'Sellers\' net sales after returns', 'vendor_sales', 'netPaise'],
];

const annualSummaryReport = {
  key: 'annual_summary', number: 30, label: 'Annual tax summary & CA export', group: 'accounts', filters: ['fy'],
  description: 'Financial-year totals and the list of supporting schedules for ITR / tax preparation. "Annual CA workbook" downloads this summary with every ledger and schedule in one Excel file.',
  run: async (f, ctx) => {
    const byKey = new Map(TAX_REPORTS.map((r) => [r.key, r]));
    const keys = [...new Set(ANNUAL_LINES.map(([, , key]) => key))];
    const results = new Map(await Promise.all(keys.map(async (key) => [key, await byKey.get(key).run(f, ctx)])));
    const source = (r) => `${r.number}. ${r.label}`;
    const rows = ANNUAL_LINES.map(([section, head, key, total]) => ({ section, head, source: source(byKey.get(key)), amountPaise: results.get(key).totals[total] ?? 0 }));
    for (const r of TAX_REPORTS) if (r.key !== 'annual_summary') rows.push({ section: 'Supporting schedules', head: r.label, source: source(r), amountPaise: null });
    const total = (key, name) => results.get(key).totals[name] ?? 0;
    return {
      columns: [
        { label: 'Section', get: (r) => r.section, width: 34 }, { label: 'Particulars', get: (r) => r.head, width: 44 },
        { label: 'Amount for the year', type: 'rupees', get: (r) => (r.amountPaise === null ? null : inr(r.amountPaise)) }, { label: 'From report', get: (r) => r.source, width: 44 },
      ],
      rows, totals: { count: rows.length, revenuePaise: total('profit_loss', 'revenuePaise'), costPaise: total('profit_loss', 'costPaise'), profitPaise: total('profit_loss', 'profitPaise'),
        gstPaise: total('output_gst', 'gstPaise'), itcPaise: total('itc', 'itcPaise'), tcsPaise: total('gst_tcs', 'tcsPaise'), tdsPaise: total('tds_payable', 'tdsPaise') },
      notes: ['Always covers one whole financial year. Every amount is the total of the report named beside it; open that report for the detail. Sellers\' sales are not Bulkimart\'s turnover.',
        ...(await pendingNote(Object.keys(ENTRY_TYPES), f))],
    };
  },
};

/* ------------------------------------------------------------------------------------------- register */

const NEW_REPORTS = [itcReport, invoiceRegisterReport, salesReconReport, gstr1Report, gstr3bReport, challanReport, filingReport, gstr9Report, auditIndexReport,
  tcsReport, gstr8Report, profitLossReport, tdsPayableReport, tdsReceivableReport, form26qReport, payeeInvoiceReport, annualSummaryReport];
for (const r of NEW_REPORTS) if (!TAX_REPORTS.some((x) => x.key === r.key)) TAX_REPORTS.push(r);
TAX_REPORTS.sort((a, b) => a.number - b.number);

/** The audit workbook (report 18): every register, issued invoices, and the change history, for one period. */
export const auditWorkbookSheets = async (f) => {
  const sheets = [];
  for (const [type, spec] of Object.entries(ENTRY_TYPES)) {
    const entries = await TaxEntry.find({ type, date: { $gte: f.fromAt, $lte: f.toAt } }).sort({ date: 1 }).lean();
    const fields = spec.fields;
    sheets.push({ sheet: spec.label.slice(0, 31), title: spec.label,
      columns: [{ label: 'Status' }, { label: 'Version', type: 'number' }, ...fields.map((fl) => ({ label: fl.label, type: fl.type === 'money' ? 'rupees' : fl.type === 'percent' ? 'number' : 'text' })), { label: 'Entered by' }, { label: 'Approved by' }, { label: 'Documents', type: 'number' }],
      rows: entries.map((e) => [e.status, e.version, ...fields.map((fl) => {
        const v = e.data?.[fl.key];
        if (fl.type === 'money') return v === null || v === undefined ? null : v / 100;
        if (fl.type === 'percent') return v ?? null;
        if (fl.type === 'bool') return v ? 'Yes' : 'No';
        if (fl.type === 'select') return fl.options.find((o) => o.value === v)?.label || v || '';
        if (fl.type === 'state') return indianStateByCode(v)?.name || '';
        return v ?? '';
      }), e.approval?.makerName || '', e.approval?.checkerName || '', (e.attachments || []).length]) });
  }
  const inv = await BulkimartInvoice.find({ issuedAt: { $gte: f.fromAt, $lte: f.toAt } }).sort({ kind: 1, sequence: 1 }).lean();
  sheets.push({ sheet: 'Bulkimart invoices', title: 'Bulkimart invoices & credit notes issued',
    columns: ['Type', 'Number', 'Date', 'Recipient', 'GSTIN', 'Place of supply', 'SAC', 'Rate %', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total', 'Against invoice'].map((l, i) => ({ label: l, type: i >= 8 && i <= 12 ? 'rupees' : i === 7 ? 'number' : 'text' })),
    rows: inv.map((d) => [KIND_LABEL[d.kind], d.number, istDay(d.issuedAt), d.party?.name || '', d.party?.gstin || '', d.placeOfSupply?.name || '', d.sac, d.ratePercent, d.taxablePaise / 100, d.cgstPaise / 100, d.sgstPaise / 100, d.igstPaise / 100, d.totalPaise / 100, d.linkedInvoiceNumber || '']) });
  const all = await TaxEntry.find({ date: { $gte: f.fromAt, $lte: f.toAt } }).select('type summary history').lean();
  const trail = [];
  for (const e of all) for (const h of e.history || []) trail.push([ENTRY_TYPES[e.type]?.label || e.type, e.summary, h.version, h.action, h.byName || '', h.at ? new Date(h.at).toISOString() : '', h.reason || '',
    h.before ? JSON.stringify(h.before).slice(0, 2000) : '', h.after ? JSON.stringify(h.after).slice(0, 2000) : '']);
  trail.sort((a, b) => String(a[5]).localeCompare(String(b[5])));
  sheets.push({ sheet: 'Change history', title: 'Audit trail of accounts records', columns: ['Record type', 'Record', 'Version', 'Action', 'By', 'At (UTC)', 'Reason', 'Before', 'After'].map((l) => ({ label: l })), rows: trail });
  return sheets;
};

export const _test = { tcsLines, tdsLines, gstPosition, monthsOf };
