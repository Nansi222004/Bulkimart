import crypto from 'node:crypto';
import { destinationFingerprint, payoutPublic, assertBeneficiaryReview, approvedBeneficiaryProcess } from '../services/payoutEvidence.service.js';
import mongoose from 'mongoose';
import Seller from '../models/Seller.js';
import Order from '../models/Order.js';
import Payment from '../models/Payment.js';
import { assertSellerSettlementClear } from '../services/sellerSettlementEligibility.service.js';
import SellerPayout from '../models/SellerPayout.js';
import SellerLedgerEntry from '../models/SellerLedgerEntry.js';
import QuickCommerceFinancialSnapshot from '../models/QuickCommerceFinancialSnapshot.js';
import { asyncHandler } from '../middlewares/error.middleware.js';
import { ok, httpError, paginated } from '../utils/response.js';
import { getQuickCommerceConfig, saveQuickCommerceDraft } from '../services/quickCommerceFinance.service.js';
import { postLedgerEntry, sellerBalances } from '../services/sellerLedger.service.js';
import { requireFinanceOperation, financeFlags, financialTransaction } from '../services/financeSafety.service.js';
import { getFinancePolicy, BANK_VERIFICATION_PROCESS_ID } from '../services/financePolicy.service.js';
import { sellerDashboardMetrics } from '../services/sellerDashboard.service.js';
import { notifySeller, NOTIFICATION_EVENT } from '../services/notification.service.js';
import { assertRecordAccess, buildScopedMongoFilter } from '../services/recordAccess.service.js';
import { maskPayloadForRequest } from '../services/masking.service.js';
import { assertDirectExecutionAllowed } from '../services/approval.service.js';
import { executeSellerPayoutSettlement } from '../services/sellerPayoutAdmin.service.js';

export const getQuickCommerceDeliveryConfigAdmin = asyncHandler(async (req, res) => {
  return ok(res, await getQuickCommerceConfig(), 'Quick Commerce third-party configuration');
});

export const listQuickShiprocketFeesAdmin = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = 25;
  const snapshotQuery = {};
  const q = String(req.query.q || '').trim().slice(0, 100);
  if (q) {
    const literal = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const [orders, sellers] = await Promise.all([
      Order.find({ orderNo: { $regex: literal, $options: 'i' } }).select('_id').limit(200).lean(),
      Seller.find({ $or: [{ businessName: { $regex: literal, $options: 'i' } }, { 'storeDetails.name': { $regex: literal, $options: 'i' } }] }).select('_id').limit(200).lean(),
    ]);
    snapshotQuery.$or = [{ orderId: { $in: orders.map(row => row._id) } }, { sellerId: { $in: sellers.map(row => row._id) } }];
  }
  const match = { quickFeeSnapshotId: { $exists: true } };
  if (q) match.quickFeeSnapshotId = { $in: (await QuickCommerceFinancialSnapshot.find(snapshotQuery).select('_id').lean()).map(row => row._id) };
  if (['pending', 'paid', 'failed', 'refunded', 'partial_refund'].includes(req.query.status)) match.status = req.query.status;
  if (req.query.exceptions === 'true') match.$or = [{ 'gatewayAttempts.status': { $in: ['initializing', 'creation_unknown'] } }, { 'refundObligations.0': { $exists: true } }];
  const [rows, total] = await Promise.all([
    Payment.find(match).select('_id status amount paidAt createdAt gateway.orderId gateway.paymentId gatewayAttempts.status refundObligations.status quickFeeSnapshotId')
      .populate({ path: 'quickFeeSnapshotId', populate: [{ path: 'sellerId', select: 'businessName storeDetails.name' }, { path: 'orderId', select: 'orderNo shiprocket.status status' }] })
      .sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Payment.countDocuments(match),
  ]);
  return paginated(res, rows, { page, limit, total });
});

export const updateQuickCommerceDeliveryConfigAdmin = asyncHandler(async (req, res) => {
  const config = await saveQuickCommerceDraft({ fee: req.body?.fee, enabled: req.body?.enabled, adminId: req.user._id, currency: req.body?.currency, effectiveAt: req.body?.effectiveAt, paymentRequired: req.body?.paymentRequired, revision: req.body?.revision, policy: req.body?.policy });
  return ok(res, { ...(await getQuickCommerceConfig()), config }, 'Shiprocket fee configuration saved');
});

export const listSellerLedgerAdmin = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
  const baseQuery = { sellerId: { $exists: true }, advertisingCampaignId: { $exists: false } };
  if (mongoose.Types.ObjectId.isValid(req.query.sellerId)) baseQuery.sellerId = req.query.sellerId;
  if (req.query.bucket) baseQuery.bucket = req.query.bucket;
  if (req.query.type) baseQuery.type = req.query.type;
  const { filter: query } = await buildScopedMongoFilter(req, 'finance', baseQuery, { idField: 'payoutId' });
  const [rows, total] = await Promise.all([
    SellerLedgerEntry.find(query).populate('sellerId', 'businessName storeDetails.name').sort({ createdAt: -1 })
      .skip((page - 1) * limit).limit(limit).lean(),
    SellerLedgerEntry.countDocuments(query),
  ]);
  return paginated(res, rows, { page, limit, total });
});

export const getSellerBalancesAdmin = asyncHandler(async (req, res) => {
  const { filter: sellerFilter } = await buildScopedMongoFilter(req, 'sellers', { status: 'approved' });
  const sellers = await Seller.find(sellerFilter).select('businessName storeDetails.name').lean();
  const { sellerPayoutCoverage } = await import('../services/sellerPayoutCoverage.service.js');
  const coverage = new Map((await sellerPayoutCoverage(sellers.map(seller => seller._id))).map(row => [String(row.sellerId), row]));
  const rows = await Promise.all(sellers.map(async seller => {
    // The seller home, seller Earnings and Finance Center share one definition
    // of completed sales, payment eligibility and allocated customer discounts.
    const [balances, sales] = await Promise.all([sellerBalances(seller._id), sellerDashboardMetrics(seller._id, null)]);
    return { sellerId: seller._id, businessName: seller.businessName,
      storeName: seller.storeDetails?.name || seller.businessName, balances,
      salesMetrics: sales.kpis, salesByChannel: sales.byChannel,
      unpostedSales: coverage.get(String(seller._id)) || { orderCount: 0, grossPaise: 0, reasons: [] } };
  }));
  return ok(res, { rows, coverage: { historicalOrdersIncluded: false, authoritativeFrom: 'seller-ledger-v1' } });
});

export const getOrderFinanceAdmin = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'orders', req.params.id);
  const order = await Order.findById(req.params.id).select('_id orderNo groupRef type pricing fulfillment shiprocket financialSnapshot financialPosting codFinance').lean();
  if (!order) throw httpError(404, 'Order not found');
  const [snapshot, entries] = await Promise.all([
    QuickCommerceFinancialSnapshot.findOne({ orderId: order._id }).lean(),
    SellerLedgerEntry.find({ orderId: order._id }).sort({ createdAt: 1 }).lean(),
  ]);
  return ok(res, { order, snapshot, entries });
});

export const listFinancialReconciliationAdmin = asyncHandler(async (req, res) => {
  const snapshots = await QuickCommerceFinancialSnapshot.find({
    $or: [
      { accountingStatus: { $in: ['pending', 'held'] } },
      { finalProviderFreight: { $exists: false } },
    ],
  }).sort({ createdAt: -1 }).limit(100).lean();
  return ok(res, snapshots.map((snapshot) => ({
    ...snapshot,
    discrepancy: snapshot.finalProviderFreight == null ? 'Final provider freight not verified'
      : Number((snapshot.finalProviderFreight - snapshot.quotedCourierFreight).toFixed(2)),
    retryAllowed: false,
    reason: 'Automated reconciliation and provider cancellation are not approved',
  })));
});

export const listSellerPayoutsLedgerAdmin = asyncHandler(async (req, res) => {
  const flags = financeFlags();
  const enabled = flags.payouts && flags.policyApproved && flags.testsApproved;
  const { requireIndependentPayoutReviewer: requireIndependent } = await getFinancePolicy();
  // Paginated in the database with one batched reservation lookup per page (audit P1); the admin tab sends
  // page/limit/status/search and reads the summary below. UI status words map to the stored statuses.
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 15));
  const baseFilter = {};
  const statusMap = { pending: 'PENDING', paid: 'APPROVED', approved: 'APPROVED', rejected: 'REJECTED' };
  if (typeof req.query.status === 'string' && statusMap[req.query.status.toLowerCase()]) baseFilter.status = statusMap[req.query.status.toLowerCase()];
  const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
  if (search) {
    const rx = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const sellerIds = (await Seller.find({ $or: [{ businessName: rx }, { 'storeDetails.name': rx }] }).select('_id').limit(500).lean()).map((s) => s._id);
    baseFilter.$or = [{ payoutNo: rx }, { sellerId: { $in: sellerIds } }];
  }
  const { filter } = await buildScopedMongoFilter(req, 'finance', baseFilter);
  const [payouts, total, byStatus] = await Promise.all([
    SellerPayout.find(filter).populate('sellerId', 'businessName storeDetails.name').sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    SellerPayout.countDocuments(filter),
    SellerPayout.aggregate([{ $match: filter }, { $group: { _id: '$status', count: { $sum: 1 }, paise: { $sum: { $round: [{ $multiply: ['$amount', 100] }, 0] } } } }]),
  ]);
  const reservations = await SellerLedgerEntry.find({
    payoutId: { $in: payouts.map((p) => p._id) }, account: 'seller_payable', currency: 'INR', type: 'payout_reservation', direction: 'credit', bucket: 'reserved',
  }).select('payoutId sellerId amount').lean();
  const processes = new Map();
  const rows = [];
  for (const payout of payouts) {
    const sellerId = String(payout.sellerId?._id || payout.sellerId);
    const reservation = reservations.find((r) => String(r.payoutId) === String(payout._id) && String(r.sellerId) === sellerId && r.amount === payout.amount);
    let reviewBlocker = null, beneficiaryReviewRequired = !payout.beneficiaryVerification?.verifiedAt;
    try {
      assertBeneficiaryReview(payout, req.user._id, { requireIndependent });
      const ref = payout.beneficiaryVerification.approvalReference;
      if (!processes.has(ref)) processes.set(ref, await approvedBeneficiaryProcess(mongoose.connection, ref, null));
      if (processes.get(ref).version !== payout.beneficiaryVerification.processVersion) { reviewBlocker = 'Beneficiary process changed; reviewed evidence must be renewed'; beneficiaryReviewRequired = true; }
    } catch (error) { if (!error.status) throw error; reviewBlocker = error.message; }
    rows.push({
      ...payoutPublic(payout), destinationFingerprint: destinationFingerprint(payout.bankDetails, false), status: payout.status.toLowerCase(), payoutRef: payout.payoutNo,
      storeName: payout.sellerId?.storeDetails?.name || payout.sellerId?.businessName,
      beneficiaryReviewRequired, settlementEligible: Boolean(reservation) && enabled && !reviewBlocker,
      settlementBlocker: !enabled ? 'Payout reconciliation disabled pending approval' : reviewBlocker ? reviewBlocker : reservation ? null : 'No matching ledger reservation; legacy payout cannot be settled from the ledger',
    });
  }
  const stat = (status) => byStatus.find((row) => row._id === status) || { count: 0, paise: 0 };
  return ok(res, await maskPayloadForRequest(req, 'payouts', rows), '', {
    summary: { pendingAmount: stat('PENDING').paise / 100, paidAmount: stat('APPROVED').paise / 100, rejectedAmount: stat('REJECTED').paise / 100,
      pendingRequests: stat('PENDING').count, totalPayouts: total },
    page, limit, total, pages: Math.ceil(total / limit) || 1,
  });
});

export const settleSellerPayoutLedgerAdmin = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'finance', req.params.id);
  const existingPayout = await SellerPayout.findById(req.params.id).select('amount').lean();
  if (existingPayout) {
    await assertDirectExecutionAllowed({ operation: 'seller_payout', amount: existingPayout.amount, req });
  } else {
    await assertDirectExecutionAllowed({ operation: 'seller_payout', amount: 0, req });
  }
  const settled = await executeSellerPayoutSettlement({
    payoutId: req.params.id,
    actorId: req.user._id,
    transactionRef: req.body?.transactionRef,
    reason: req.body?.reason,
    verified: req.body?.verified,
  });
  return ok(res, settled, 'External transfer evidence reconciled; no transfer initiated by this application');
});

export const rejectSellerPayoutLedgerAdmin = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'finance', req.params.id);
  requireFinanceOperation('payouts');
  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 5 || reason.length > 1000) throw httpError(400, 'A rejection reason of 5–1000 characters is required');
  const payout = await financialTransaction(async session => {
    const payout = await SellerPayout.findById(req.params.id).session(session);
    if (!payout) throw httpError(404, 'Payout not found');
    if (payout.status === 'REJECTED') return payout;
    if (payout.status !== 'PENDING') throw httpError(409, 'Payout is already resolved');
    await Seller.updateOne({ _id: payout.sellerId }, { $inc: { financialLedgerVersion: 1 } }, { session });
    const reservation = await SellerLedgerEntry.findOne({ payoutId: payout._id, sellerId: payout.sellerId, account: 'seller_payable', currency: 'INR', type: 'payout_reservation', direction: 'credit', bucket: 'reserved', amount: payout.amount }).session(session);
    if (!reservation) throw httpError(409, 'Matching seller payout reservation is missing');
    if ((await sellerBalances(payout.sellerId, { session })).reserved < payout.amount) throw httpError(409, 'Reserved funds require reconciliation');
    const entries = [];
    for (const [bucket, direction] of [['reserved','debit'],['eligible','credit']]) {
      const { entry } = await postLedgerEntry({ idempotencyKey: `PAYOUT:${payout._id}:REJECT:${bucket}`, sellerId: payout.sellerId, payoutId: payout._id,
        type: 'payout_reservation', direction, bucket, amount: payout.amount, reference: payout.payoutNo,
        description: `Payout rejected: ${reason}`, postedBy: req.user._id, postedByRole: 'admin' }, { session });
      entries.push(entry._id);
    }
    payout.status = 'REJECTED'; payout.rejectionReason = reason; payout.processedBy = req.user._id; payout.processedAt = new Date();
    payout.ledgerEntryIds.push(...entries); await payout.save({ session }); return payout;
  });

  if (payout?.status === 'REJECTED') {
    const amountText = `₹${Number(payout.amount).toFixed(2)}`;
    notifySeller(payout.sellerId, {
      event: NOTIFICATION_EVENT.PAYOUT_REJECTED,
      title: 'Payout Request Rejected',
      message: `Your payout request for ${amountText} was not processed: ${reason}. The amount has been credited back to your balance.`,
      metadata: { payoutId: payout._id, reason },
      route: '/seller/earnings',
    }).catch((err) => console.error('[NOTIFICATION] notifySeller (payout rejected) failed:', err.message));
  }

  return ok(res, payoutPublic(payout), 'Payout rejected; reservation returned through compensating entries');
});

export const verifySellerPayoutBeneficiaryAdmin = asyncHandler(async (req, res) => {
  await assertRecordAccess(req, 'finance', req.params.id);
  requireFinanceOperation('payouts');
  const { evidenceReference, reason, fingerprint } = req.body || {};
  // The bank-verification method saved in Finance Settings is the default process.
  const approvalReference = req.body?.approvalReference || BANK_VERIFICATION_PROCESS_ID;
  if (![evidenceReference, approvalReference, reason].every(value => typeof value === 'string' && value.trim().length >= 5 && value.length <= 500)) throw httpError(400, 'Approved verification process reference, ownership evidence and reason are required');
  const payout = await financialTransaction(async session => {
    const row = await SellerPayout.findById(req.params.id).session(session);
    if (!row || row.status !== 'PENDING') throw httpError(409, 'Pending payout is required');
    const process = await approvedBeneficiaryProcess(mongoose.connection, approvalReference, session);
    const actual = destinationFingerprint(row.bankDetails);
    if (fingerprint !== actual) throw httpError(409, 'Destination changed; refresh the review');
    if (row.beneficiaryVerification?.verifiedAt) {
      const old = row.beneficiaryVerification;
      if (old.processVersion === process.version && old.approvalReference === approvalReference) {
        if (old.fingerprint === actual && old.evidenceReference === evidenceReference && old.reason === reason && String(old.reviewedBy) === String(req.user._id)) return row;
        throw httpError(409, 'Beneficiary review already recorded; conflicting evidence requires investigation');
      }
      if (old.evidenceReference === evidenceReference) throw httpError(409, 'Renewed verification requires new ownership evidence');
      row.beneficiaryVerificationHistory ||= [];
      row.beneficiaryVerificationHistory.push(old.toObject?.() || old);
    }
    row.beneficiaryVerification = { processVersion: process.version, fingerprint: actual, reviewedBy: req.user._id, verifiedAt: new Date(), evidenceReference, approvalReference, reason };
    await row.save({ session }); return row;
  });
  return ok(res, payoutPublic(payout), 'Beneficiary review recorded; independent transfer reconciliation still required');
});
