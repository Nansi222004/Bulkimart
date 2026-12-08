import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Seller from '../models/Seller.js';
import SellerPayout from '../models/SellerPayout.js';
import SellerLedgerEntry from '../models/SellerLedgerEntry.js';
import { httpError } from '../utils/response.js';
import { destinationFingerprint, payoutPublic, assertBeneficiaryReview, approvedBeneficiaryProcess } from './payoutEvidence.service.js';
import { assertSellerSettlementClear } from './sellerSettlementEligibility.service.js';
import { postLedgerEntry, sellerBalances } from './sellerLedger.service.js';
import { requireFinanceOperation } from './financeSafety.service.js';
import { getFinancePolicy } from './financePolicy.service.js';
import { notifySeller, NOTIFICATION_EVENT } from './notification.service.js';

/**
 * Shared transactional seller-payout settlement execution.
 * Used by both direct settlement (when Maker-Checker is not required) and
 * ApprovalRequest execution (when Maker-Checker is required), preserving all
 * existing eligibility, beneficiary review, ledger, receipt and notification rules.
 */
export const executeSellerPayoutSettlement = async ({ payoutId, actorId, transactionRef, reason, verified }) => {
  requireFinanceOperation('payouts');
  const reconciliationReason = String(reason || '').trim();
  if (verified !== true || reconciliationReason.length < 5) {
    throw httpError(400, 'Verified bank transfer evidence and reconciliation reason are required');
  }
  const cleanRef = String(transactionRef || '').trim();
  if (cleanRef.length < 4 || cleanRef.length > 200) {
    throw httpError(400, 'Confirmed bank transaction reference is required');
  }
  const { requireIndependentPayoutReviewer: requireIndependent } = await getFinancePolicy();
  const session = await mongoose.startSession();
  let payout;
  try {
    await session.withTransaction(async () => {
      payout = await SellerPayout.findOne({ _id: payoutId, status: 'PENDING' }).session(session);
      if (!payout) {
        const existing = await SellerPayout.findById(payoutId).session(session);
        if (
          existing?.status === 'APPROVED'
          && existing.transactionRef?.toUpperCase() === cleanRef.toUpperCase()
          && existing.reconciliationReason === reconciliationReason
          && String(existing.processedBy) === String(actorId)
        ) {
          payout = existing;
          return;
        }
        throw httpError(409, 'Payout is not pending');
      }
      assertBeneficiaryReview(payout, actorId, { requireIndependent });
      const processDoc = await approvedBeneficiaryProcess(mongoose.connection, payout.beneficiaryVerification.approvalReference, session);
      if (processDoc.version !== payout.beneficiaryVerification.processVersion) {
        throw httpError(409, 'Beneficiary verification process changed; renewed review is required');
      }
      if ((payout.currency || 'INR') !== 'INR') throw httpError(409, 'Payout currency requires reconciliation');
      const normalizedRef = cleanRef.toUpperCase();
      const duplicate = await SellerPayout.aggregate([
        { $match: { _id: { $ne: payout._id }, status: 'APPROVED' } },
        { $match: { $expr: { $eq: [{ $toUpper: { $trim: { input: { $ifNull: ['$transactionRef', ''] } } } }, normalizedRef] } } },
      ]).session(session);
      if (duplicate.length) throw httpError(409, 'Transfer reference already belongs to another payout');

      const receiptId = crypto.createHash('sha256').update(normalizedRef).digest('hex');
      const receipts = mongoose.connection.collection('seller_payout_receipts');
      const claimed = await receipts.findOne({ _id: receiptId }, { session });
      if (claimed && String(claimed.payoutId) !== String(payout._id)) {
        throw httpError(409, 'Transfer reference already allocated');
      }
      if (await mongoose.connection.collection('rider_payout_receipts').findOne({ _id: receiptId }, { session })) {
        throw httpError(409, 'Transfer reference already allocated to a rider payout');
      }
      if (!claimed) {
        await receipts.insertOne({
          _id: receiptId,
          payoutId: payout._id,
          sellerId: payout.sellerId,
          amount: payout.amount,
          currency: payout.currency || 'INR',
          destinationFingerprint: destinationFingerprint(payout.bankDetails),
          actorId,
          at: new Date(),
        }, { session });
      }
      const reservation = await SellerLedgerEntry.findOne({
        payoutId: payout._id,
        sellerId: payout.sellerId?._id || payout.sellerId,
        account: 'seller_payable',
        currency: 'INR',
        type: 'payout_reservation',
        direction: 'credit',
        bucket: 'reserved',
        amount: payout.amount,
      }).session(session);
      if (!reservation) throw httpError(409, 'Payout has no matching ledger reservation and cannot be marked paid');

      await Seller.updateOne({ _id: payout.sellerId }, { $inc: { financialLedgerVersion: 1 } }, { session });
      const balances = await sellerBalances(payout.sellerId, { session });
      if (balances.reserved < payout.amount) throw httpError(409, 'Reserved funds require reconciliation');
      if (balances.held < 0) throw httpError(409, 'Seller refund debt requires reconciliation before payout');
      await assertSellerSettlementClear(payout.sellerId, session);

      const out = await postLedgerEntry({
        idempotencyKey: `PAYOUT:${payout._id}:SETTLE_OUT`,
        sellerId: payout.sellerId,
        payoutId: payout._id,
        type: 'payout_settlement',
        direction: 'debit',
        bucket: 'reserved',
        amount: payout.amount,
        reference: cleanRef,
        description: `Payout ${payout.payoutNo} sent`,
        postedBy: actorId,
        postedByRole: 'admin',
      }, { session });
      const paid = await postLedgerEntry({
        idempotencyKey: `PAYOUT:${payout._id}:SETTLED`,
        sellerId: payout.sellerId,
        payoutId: payout._id,
        type: 'payout_settlement',
        direction: 'credit',
        bucket: 'settled',
        amount: payout.amount,
        reference: cleanRef,
        description: `Payout ${payout.payoutNo} confirmed`,
        postedBy: actorId,
        postedByRole: 'admin',
      }, { session });

      payout.status = 'APPROVED';
      payout.transactionRef = cleanRef;
      payout.reconciliationReason = reconciliationReason;
      payout.processedAt = new Date();
      payout.processedBy = actorId;
      payout.ledgerEntryIds.push(out.entry._id, paid.entry._id);
      await payout.save({ session });
    });
  } finally {
    await session.endSession();
  }

  if (payout?.status === 'APPROVED') {
    const amountText = `₹${Number(payout.amount).toFixed(2)}`;
    notifySeller(payout.sellerId, {
      event: NOTIFICATION_EVENT.PAYOUT_COMPLETED,
      title: 'Payout Processed',
      message: `Your payout of ${amountText} has been transferred to your bank account. Ref: ${cleanRef}.`,
      metadata: { payoutId: payout._id, transactionRef: cleanRef },
      route: '/seller/earnings',
    }).catch((err) => console.error('[NOTIFICATION] notifySeller (payout settled) failed:', err.message));
  }

  return payoutPublic(payout);
};
