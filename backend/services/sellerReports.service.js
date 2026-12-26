import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { JWT_SECRET } from '../config/jwt.js';
import Order from '../models/Order.js';
import Product from '../models/Product.js';
import Return from '../models/Return.js';
import Seller from '../models/Seller.js';
import SellerPayout from '../models/SellerPayout.js';
import SellerLedgerEntry, { SELLER_COURIER_OBLIGATION_TYPES } from '../models/SellerLedgerEntry.js';
import { PRODUCT_GST_VERSION } from './productGst.service.js';
import { issueCreditNote, sellerOrderInvoice } from './taxInvoice.service.js';
import { sellerOrderAmounts } from './sellerOrderAmounts.service.js';
import { sellerBalances } from './sellerLedger.service.js';
import { monthRange } from './financeReports.service.js';
import { toCsv } from './adminReports.service.js';
import { httpError } from '../utils/response.js';

/**
 * Seller downloads (client request 2026-12-13): GST report, revenue, payments to date, outstanding payments.
 *
 * Every figure is read from what the server already stores — the issued tax invoices and credit notes, the
 * order's frozen financial snapshot, payouts and the seller ledger. Nothing is recalculated here. An invoice or
 * credit note not opened yet is issued now, exactly as opening it would (numbers never skip or repeat).
 *
 * Files are CSV (opens in Excel / Google Sheets). The seller app has no file download of its own, so both the app
 * and the website ask for a signed 10-minute link (same design as invoice printing) and open it in the browser.
 */

export const SELLER_REPORTS = Object.freeze({
  gst: { title: 'GST report', monthly: true },
  revenue: { title: 'Revenue report', monthly: true },
  payments: { title: 'Payments to date', monthly: false },
  outstanding: { title: 'Outstanding payments', monthly: false },
  tax_invoices: { title: 'Tax invoice register', monthly: true },
  bulkimart_charges: { title: 'Bulkimart charges (supplier invoice details)', monthly: true },
  reviews: { title: 'Product reviews', monthly: false },
});
const MAX_ROWS = 5000;
const IST = 'Asia/Kolkata';
const inr = paise => (Number.isFinite(paise) ? Number((paise / 100).toFixed(2)) : null);
const day = value => (value ? new Date(value).toLocaleDateString('en-GB', { timeZone: IST, day: '2-digit', month: '2-digit', year: 'numeric' }) : '');
const rupeesToPaise = amount => Math.round(Number(amount || 0) * 100);
const SPLIT_TEXT = { cgst_sgst: 'CGST + SGST (same state)', igst: 'IGST (other state)', undetermined: 'State unknown — total GST only', none: 'Not GST registered' };

// ---------------------------------------------------------------- GST report
async function gstReport(sellerId, { from, to }) {
  const rows = [], skipped = [];
  const orders = await Order.find({ 'items.sellerId': sellerId, isReview: { $ne: true }, deliveredAt: { $gte: from, $lt: to }, 'productTax.version': PRODUCT_GST_VERSION,
    'exchange.originalOrderId': { $exists: false } }).select('_id orderNo deliveredAt').sort({ deliveredAt: 1, _id: 1 }).limit(MAX_ROWS).lean();
  for (const order of orders) {
    let invoice;
    try { invoice = await sellerOrderInvoice(order._id, sellerId); } catch (error) { skipped.push(`${order.orderNo}: ${error.message}`); continue; }
    const doc = invoice.document;
    for (const line of doc.lines || []) {
      rows.push(['Invoice', invoice.invoiceNumber, day(invoice.issuedAt), doc.orderNo || order.orderNo, day(order.deliveredAt), '', doc.placeOfSupply || '', SPLIT_TEXT[doc.gstSplit] || '',
        line.description, line.qty, line.gstRate ?? '', inr(line.taxableValuePaise), inr(line.cgstPaise), inr(line.sgstPaise), inr(line.igstPaise), inr(line.gstPaise), inr(line.grossPaise)]);
    }
  }
  const returns = await Return.find({ sellerId, isReview: { $ne: true }, status: 'REFUNDED', refundedAt: { $gte: from, $lt: to } }).select('_id returnNumber refundedAt').sort({ refundedAt: 1, _id: 1 }).limit(MAX_ROWS).lean();
  for (const ret of returns) {
    let note;
    try { note = await issueCreditNote(ret._id); } catch (error) { skipped.push(`${ret.returnNumber}: ${error.message}`); continue; }
    const doc = note.document;
    const neg = paise => (Number.isFinite(paise) ? -inr(paise) : null);
    for (const line of doc.lines || []) {
      rows.push(['Credit note', note.creditNoteNumber, day(note.issuedAt), doc.orderNo || '', day(ret.refundedAt), doc.originalInvoice?.invoiceNumber || '', doc.placeOfSupply || '', SPLIT_TEXT[doc.gstSplit] || '',
        line.description, -line.qty, line.gstRate ?? '', neg(line.taxableValuePaise), neg(line.cgstPaise), neg(line.sgstPaise), neg(line.igstPaise), neg(line.gstPaise), neg(line.grossPaise)]);
    }
  }
  const total = col => Number(rows.reduce((n, r) => n + (Number(r[col]) || 0), 0).toFixed(2));
  if (rows.length) rows.push(['TOTAL', '', '', '', '', '', '', '', '', '', '', total(11), total(12), total(13), total(14), total(15), total(16)]);
  for (const reason of skipped) rows.push(['NOT INCLUDED', '', '', '', '', '', '', '', reason]);
  return toCsv(['Document', 'Document no.', 'Document date', 'Order no.', 'Delivered / refunded on', 'Original invoice no.', 'Place of supply', 'GST type',
    'Item', 'Qty', 'GST rate %', 'Taxable value (INR)', 'CGST (INR)', 'SGST (INR)', 'IGST (INR)', 'Total GST (INR)', 'Value incl. GST (INR)'], rows);
}

// ---------------------------------------------------------------- Revenue
async function revenueReport(sellerId, { from, to }) {
  const orders = await Order.find({ 'items.sellerId': sellerId, isReview: { $ne: true }, deliveredAt: { $gte: from, $lt: to } })
    .select('orderNo createdAt deliveredAt type paymentMethod status items financialSnapshot pricing').sort({ deliveredAt: 1, _id: 1 }).limit(MAX_ROWS).lean();
  const sums = Array(7).fill(0);
  const rows = orders.map((order) => {
    const own = (order.items || []).filter(item => String(item.sellerId) === String(sellerId));
    const a = sellerOrderAmounts(order, sellerId);
    const values = [a.subtotal, a.totalDiscount, a.commission, a.commissionTax, a.tcs, a.tds, a.netEarnings];
    values.forEach((v, i) => { if (Number.isFinite(v)) sums[i] += rupeesToPaise(v); });
    return [order.orderNo, day(order.createdAt), day(order.deliveredAt), order.type === 'grocery' ? 'Quick Commerce' : 'Shop All',
      order.paymentMethod === 'cod' ? 'Cash on delivery' : 'Online', own.reduce((n, item) => n + Number(item.qty || 0), 0),
      ...values.map(v => (Number.isFinite(v) ? v : null)), a.netEarnings == null ? 'Being calculated by finance' : ''];
  });
  if (rows.length) rows.push(['TOTAL', '', '', '', '', rows.reduce((n, r) => n + r[5], 0), ...sums.map(inr), '']);
  return toCsv(['Order no.', 'Ordered on', 'Delivered on', 'Storefront', 'Payment', 'Units', 'Item value (INR)', 'Discounts paid by Bulkimart (INR)',
    'Commission (INR)', 'GST on commission (INR)', 'TCS (INR)', 'TDS (INR)', 'Net earning (INR)', 'Note'], rows);
}

// ---------------------------------------------------------------- Tax invoice register
// One row per tax invoice (and credit note) issued for the month: what a seller files and keeps, with the totals of
// each document. The line-by-line detail is in the GST report.
async function taxInvoiceRegister(sellerId, { from, to }) {
  const rows = [], skipped = [];
  const orders = await Order.find({ 'items.sellerId': sellerId, isReview: { $ne: true }, deliveredAt: { $gte: from, $lt: to }, 'productTax.version': PRODUCT_GST_VERSION,
    'exchange.originalOrderId': { $exists: false } }).select('_id orderNo deliveredAt').sort({ deliveredAt: 1, _id: 1 }).limit(MAX_ROWS).lean();
  const docRow = (type, number, issuedAt, doc, sign, original = '') => {
    const t = doc.totals || {}, v = key => (Number.isFinite(t[key]) ? sign * inr(t[key]) : null);
    return [type, number, day(issuedAt), doc.orderNo || '', original, doc.customer?.name || '', doc.placeOfSupply || '', SPLIT_TEXT[doc.gstSplit] || '',
      (doc.lines || []).reduce((n, l) => n + Number(l.qty || 0), 0) * sign, v('taxableValuePaise'), v('cgstPaise'), v('sgstPaise'), v('igstPaise'), v('gstPaise'), v('customerPaidPaise')];
  };
  for (const order of orders) {
    try { const inv = await sellerOrderInvoice(order._id, sellerId); rows.push(docRow(inv.document.title || 'Invoice', inv.invoiceNumber, inv.issuedAt, inv.document, 1)); }
    catch (error) { skipped.push(`${order.orderNo}: ${error.message}`); }
  }
  const returns = await Return.find({ sellerId, isReview: { $ne: true }, status: 'REFUNDED', refundedAt: { $gte: from, $lt: to } }).select('_id returnNumber').sort({ refundedAt: 1, _id: 1 }).limit(MAX_ROWS).lean();
  for (const ret of returns) {
    try { const note = await issueCreditNote(ret._id); rows.push(docRow('Credit note', note.creditNoteNumber, note.issuedAt, note.document, -1, note.document.originalInvoice?.invoiceNumber || '')); }
    catch (error) { skipped.push(`${ret.returnNumber}: ${error.message}`); }
  }
  const total = col => Number(rows.reduce((n, r) => n + (Number(r[col]) || 0), 0).toFixed(2));
  if (rows.length) rows.push(['TOTAL', `${rows.length} documents`, '', '', '', '', '', '', total(8), total(9), total(10), total(11), total(12), total(13), total(14)]);
  for (const reason of skipped) rows.push(['NOT INCLUDED', '', '', '', '', '', '', '', reason]);
  return toCsv(['Document', 'Document no.', 'Date', 'Order no.', 'Original invoice no.', 'Customer', 'Place of supply', 'GST type', 'Units',
    'Taxable value (INR)', 'CGST (INR)', 'SGST (INR)', 'IGST (INR)', 'Total GST (INR)', 'Invoice value (INR)'], rows);
}

// ---------------------------------------------------------------- Bulkimart charges
// What Bulkimart charged the seller in the month, order by order: commission and the GST on it (the figures a
// supplier invoice from Bulkimart carries), plus TCS and TDS. Read from each order's frozen financial snapshot.
async function bulkimartChargesReport(sellerId, { from, to }) {
  const orders = await Order.find({ 'items.sellerId': sellerId, isReview: { $ne: true }, deliveredAt: { $gte: from, $lt: to } })
    .select('orderNo deliveredAt type items financialSnapshot pricing').sort({ deliveredAt: 1, _id: 1 }).limit(MAX_ROWS).lean();
  const sums = [0, 0, 0, 0];
  const rows = orders.map((order) => {
    const a = sellerOrderAmounts(order, sellerId);
    const values = [a.commission, a.commissionTax, a.tcs, a.tds];
    values.forEach((v, i) => { if (Number.isFinite(v)) sums[i] += rupeesToPaise(v); });
    const charged = Number.isFinite(a.commission) && Number.isFinite(a.commissionTax) ? Number((a.commission + a.commissionTax).toFixed(2)) : null;
    return [order.orderNo, day(order.deliveredAt), order.type === 'grocery' ? 'Quick Commerce' : 'Shop All', ...values.map(v => (Number.isFinite(v) ? v : null)), charged,
      a.commission == null ? 'Being calculated by finance' : ''];
  });
  if (rows.length) rows.push(['TOTAL', '', '', ...sums.map(inr), inr(sums[0] + sums[1]), '']);
  return toCsv(['Order no.', 'Delivered on', 'Storefront', 'Commission (INR)', 'GST on commission (INR)', 'TCS (INR)', 'TDS (INR)', 'Commission incl. GST (INR)', 'Note'], rows);
}

// ---------------------------------------------------------------- Product reviews
const REVIEW_STATUS = { approved: 'Published', pending: 'Waiting for approval', rejected: 'Not published' };
async function reviewsReport(sellerId) {
  const products = await Product.find({ sellerId, 'ratings.reviews.0': { $exists: true } }).select('name sku variants.sku ratings').lean();
  const found = [];
  for (const p of products) for (const r of p.ratings?.reviews || []) found.push({ p, r });
  found.sort((x, y) => new Date(y.r.createdAt || 0) - new Date(x.r.createdAt || 0)); // newest first
  const rows = found.slice(0, MAX_ROWS).map(({ p, r }) => [day(r.createdAt), p.name, p.sku || p.variants?.[0]?.sku || '', r.rating, String(r.comment || '').replace(/\s+/g, ' ').trim(), r.userName || 'Customer',
    REVIEW_STATUS[r.status] || r.status || '', (r.images || []).length]);
  const published = products.reduce((n, p) => n + (p.ratings?.reviews || []).filter(r => r.status === 'approved').length, 0);
  const avg = published ? (products.reduce((n, p) => n + (p.ratings?.reviews || []).filter(r => r.status === 'approved').reduce((m, r) => m + r.rating, 0), 0) / published).toFixed(2) : '';
  rows.push([], ['SUMMARY', `${found.length} reviews, ${published} published`, '', avg ? `Average ${avg}` : '']);
  return toCsv(['Date', 'Product', 'SKU', 'Rating (1-5)', 'Review', 'Customer', 'Status', 'Photos'], rows);
}

// ---------------------------------------------------------------- Payments to date
const PAYOUT_STATUS = { PENDING: 'Requested', APPROVED: 'Paid', REJECTED: 'Rejected' };
async function paymentsReport(sellerId) {
  const payouts = await SellerPayout.find({ sellerId }).sort({ requestedAt: 1, _id: 1 }).limit(MAX_ROWS).lean();
  const rows = payouts.map(p => [p.payoutNo, day(p.requestedAt || p.createdAt), PAYOUT_STATUS[p.status] || p.status, Number(p.amount),
    p.status === 'APPROVED' ? day(p.processedAt) : '', p.transactionRef || '', p.bankDetails?.bankName || '',
    p.bankDetails?.accountNo ? `••••${String(p.bankDetails.accountNo).slice(-4)}` : (p.bankDetails?.upiId ? 'UPI' : ''), p.rejectionReason || p.failureReason || '']);
  const paid = payouts.filter(p => p.status === 'APPROVED').reduce((n, p) => n + rupeesToPaise(p.amount), 0);
  const requested = payouts.filter(p => p.status === 'PENDING').reduce((n, p) => n + rupeesToPaise(p.amount), 0);
  rows.push([], ['TOTAL PAID TO DATE', '', '', inr(paid)], ['REQUESTED, NOT YET PAID', '', '', inr(requested)]);
  return toCsv(['Payout no.', 'Requested on', 'Status', 'Amount (INR)', 'Paid on', 'Bank reference (UTR)', 'Bank', 'Account', 'Reason'], rows);
}

// ---------------------------------------------------------------- Outstanding payments
async function outstandingReport(sellerId) {
  const balances = await sellerBalances(sellerId);
  // Earnings not yet released for payout, per order (payouts are not tied to orders, so released money is a total).
  const paise = { $toLong: { $round: [{ $multiply: ['$amount', 100] }, 0] } };
  const perOrder = await SellerLedgerEntry.aggregate([
    { $match: { sellerId: new mongoose.Types.ObjectId(String(sellerId)), orderId: { $exists: true }, bucket: { $in: ['pending', 'held'] },
      $or: [{ account: 'seller_payable' }, { account: { $exists: false } }], type: { $nin: SELLER_COURIER_OBLIGATION_TYPES } } },
    { $group: { _id: { orderId: '$orderId', bucket: '$bucket' }, amount: { $sum: { $cond: [{ $eq: ['$direction', 'credit'] }, paise, { $multiply: [paise, -1] }] } } } },
    { $match: { amount: { $ne: 0 } } },
  ]);
  const orders = new Map((await Order.find({ _id: { $in: perOrder.map(r => r._id.orderId) } }).select('orderNo deliveredAt status').lean()).map(o => [String(o._id), o]));
  const rows = perOrder.map(r => ({ r, o: orders.get(String(r._id.orderId)) }))
    .sort((x, y) => new Date(x.o?.deliveredAt || 0) - new Date(y.o?.deliveredAt || 0))
    .map(({ r, o }) => ['Order earning not yet released', o?.orderNo || String(r._id.orderId), day(o?.deliveredAt), o?.status || '',
      r._id.bucket === 'held' ? 'On hold (return window or review)' : 'Waiting for release', inr(r.amount)]);
  rows.push([],
    ['SUMMARY', '', '', '', 'Available for payout now', balances.eligible],
    ['SUMMARY', '', '', '', 'Payout requested, being processed', balances.reserved],
    ['SUMMARY', '', '', '', 'Waiting for release', balances.pending],
    ['SUMMARY', '', '', '', 'On hold', balances.held],
    ['SUMMARY', '', '', '', 'Total outstanding', Number((balances.eligible + balances.reserved + balances.pending + balances.held).toFixed(2))]);
  return toCsv(['Type', 'Order no.', 'Delivered on', 'Order status', 'Stage', 'Amount (INR)'], rows);
}

/** The CSV for one report: { filename, csv }. `month` (YYYY-MM, IST) is required for the monthly reports. */
export async function sellerReportCsv(sellerId, kind, month) {
  const report = SELLER_REPORTS[kind];
  if (!report) throw httpError(404, 'Unknown report');
  const range = report.monthly ? monthRange(month) : null;
  const seller = await Seller.findById(sellerId).select('_id').lean();
  if (!seller) throw httpError(404, 'Seller not found');
  const build = { gst: gstReport, revenue: revenueReport, payments: paymentsReport, outstanding: outstandingReport,
    tax_invoices: taxInvoiceRegister, bulkimart_charges: bulkimartChargesReport, reviews: reviewsReport }[kind];
  const csv = await build(seller._id, range);
  const stamp = report.monthly ? month : new Date().toLocaleDateString('en-CA', { timeZone: IST });
  // A byte-order mark so Excel reads ₹ and accented names correctly.
  return { filename: `bulkimart-${kind}-${stamp}.csv`, csv: `﻿${csv}` };
}

// ---------------------------------------------------------------- signed download links
const LINK_TTL_SECONDS = 10 * 60;
const signingKey = crypto.createHmac('sha256', JWT_SECRET).update('bulkimart:seller-report:v1').digest();
const sign = payload => crypto.createHmac('sha256', signingKey).update(payload).digest('base64url');

export function createSellerReportLink({ sellerId, kind, month, now = Date.now() }) {
  const report = SELLER_REPORTS[kind];
  if (!report) throw httpError(404, 'Unknown report');
  if (report.monthly) monthRange(month); // validates the month before a link is handed out
  const payload = Buffer.from(JSON.stringify({ s: String(sellerId), k: kind, m: report.monthly ? month : null, e: Math.floor(now / 1000) + LINK_TTL_SECONDS })).toString('base64url');
  return { path: `/api/seller-report/${payload}.${sign(payload)}`, expiresInSeconds: LINK_TTL_SECONDS };
}

export function verifySellerReportToken(token, now = Date.now()) {
  const [payload, signature, extra] = String(token || '').split('.');
  const invalid = () => httpError(404, 'This download link is not valid');
  if (!payload || !signature || extra !== undefined) throw invalid();
  const expected = Buffer.from(sign(payload)), received = Buffer.from(signature);
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) throw invalid();
  let claims;
  try { claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { throw invalid(); }
  if (!/^[a-f\d]{24}$/i.test(claims?.s || '') || !SELLER_REPORTS[claims?.k] || !Number.isSafeInteger(claims?.e)) throw invalid();
  if (claims.e * 1000 < now) throw httpError(410, 'This download link has expired. Tap Download again.');
  return { sellerId: claims.s, kind: claims.k, month: claims.m };
}
