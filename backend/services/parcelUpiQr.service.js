import Parcel from '../models/ParcelDelivery.js';
import { getRazorpayClient } from './razorpay.service.js';
import { razorpayEnvForRef, razorpayEnvForUser, rememberRazorpayRef } from './razorpayAccount.service.js';
import { financialTransaction } from './financeSafety.service.js';
import { notifyAllAdmins, NOTIFICATION_EVENT } from './notification.service.js';
import { requireParcel, failParcel } from './parcelPolicy.service.js';
import { parcelEvent, postParcel, touchParcel } from './parcelWorkflow.service.js';
import { autoRefundParcelToWallet } from './parcelPayment.service.js';

/**
 * Cash ("pay driver") parcels paid by UPI QR (owner decision 2026-12-11; same design as COD orders,
 * codUpiQr.service.js).
 *
 * At the collection point the customer chose (pickup or delivery) the rider can show a ONE-TIME Razorpay UPI QR
 * for exactly the parcel fare (boosts included). Payment is confirmed only from Razorpay itself (the QR's captured
 * payments, by polling from the rider app or the `qr_code.credited` webhook), never from the app.
 *
 * Once confirmed it is recorded as the parcel's collection, settled through the gateway: `cash.method` 'upi_qr',
 * `cash.status` 'reconciled', credited to parcel_collections. The rider holds no cash and owes nothing; their
 * earning still goes to their wallet at delivery. A later cancellation refunds it to the customer's Bulkimart
 * wallet like any parcel refund. Cash stays available: recording cash first settles or closes an open QR.
 */

export const PARCEL_QR_PURPOSE = 'PARCEL_UPI_QR';
const QR_MINUTES = 15;
const REUSE_MARGIN_MS = 60 * 1000; // a QR closing within a minute is replaced rather than shown

const unavailable = () => failParcel('Online payment is not available right now. Collect cash instead.', 503);
const atCollectionPoint = (b) => b.status === ((b.cash?.collectionPoint || 'delivery') === 'pickup' ? 'arrived_at_pickup' : 'arrived_at_dropoff');
export const parcelPaidByQr = (b) => b?.cash?.method === 'upi_qr' && Boolean(b.cash.collectedAt);

/** What the rider app (and the booking views) show about the QR. */
export const parcelQrView = (b) => {
  if (parcelPaidByQr(b)) return { status: 'paid', amountPaise: b.cash.amountPaise, paidAt: b.cash.upi?.paidAt || b.cash.collectedAt };
  const qr = b?.upiQr;
  if (!qr) return { status: 'none' };
  const expired = qr.status === 'active' && new Date(qr.closeBy).getTime() <= Date.now();
  return {
    status: expired ? 'expired' : qr.status,
    amountPaise: qr.amountPaise,
    ...(qr.status === 'active' && !expired ? { imageUrl: qr.imageUrl, closeBy: qr.closeBy } : {}),
  };
};

const riderParcel = async (id, partnerId) => {
  const b = await Parcel.findOne({ _id: id, partnerId });
  if (!b) failParcel('Assigned booking not found', 404);
  if (b.paymentMethod !== 'pay_driver') failParcel('This parcel is already paid online', 409);
  return b;
};

const closeQr = async (qrId) => {
  try { await getRazorpayClient(await razorpayEnvForRef(qrId)).qrCode.close(qrId); } catch { /* already closed or expired */ }
};

/**
 * Records a captured QR payment on its parcel (idempotent per payment). A payment that cannot be applied
 * (the parcel was already paid in cash, cancelled or moved on) is kept on the booking and sent to admins.
 */
export async function recordParcelQrPayment({ parcelId, qrId, gatewayPaymentId, amountPaise, vpa }) {
  let late = null;
  const b = await financialTransaction(async (session) => {
    const b = await Parcel.findById(parcelId).session(session);
    if (!b || b.upiQr?.qrId !== qrId) return null;
    if (b.cash?.upi?.paymentId === gatewayPaymentId) return b; // already recorded
    const now = new Date();
    // Paid twice (cash already recorded) or a wrong amount: the booking cannot take it. Keep the facts and let
    // finance refund it by hand. A payment on a cancelled or paused booking is recorded normally below, so the
    // usual refund-to-wallet rules apply to it.
    if (b.paymentMethod !== 'pay_driver' || b.cash?.collectedAt || b.paymentStatus === 'paid' || amountPaise !== b.pricing.totalPaise) {
      late = { paymentId: gatewayPaymentId, amountPaise, vpa: vpa || '', at: now, bookingStatus: b.status, cashStatus: b.cash?.status };
      if ((b.upiQr.unappliedPayments || []).some((p) => p.paymentId === gatewayPaymentId)) { late = null; return b; }
      b.upiQr.unappliedPayments = [...(b.upiQr.unappliedPayments || []), late];
      b.upiQr.status = 'paid';
      b.markModified('upiQr'); await b.save({ session }); return b;
    }
    const collectionPoint = b.cash?.collectionPoint || 'delivery';
    b.cash = {
      collectionPoint, method: 'upi_qr', settlement: 'gateway', status: 'reconciled', amountPaise,
      collectedAt: now, collectorId: b.partnerId, reconciledAt: now,
      evidence: `Paid by UPI QR (Razorpay payment ${gatewayPaymentId})`,
      upi: { qrId, paymentId: gatewayPaymentId, vpa: vpa || '', amountPaise, paidAt: now },
    };
    b.paymentStatus = 'paid';
    b.upiQr.status = 'paid';
    await postParcel(b, `upi-qr-${gatewayPaymentId}`, 'parcel_collections', 'credit', amountPaise, session);
    parcelEvent(b, { type: 'system' }, 'paid_by_upi_qr');
    // Paid after a customer cancellation was approved: the refund goes to their wallet at once, as for any
    // parcel. (Other cancellations: an admin refunds it to the wallet from the parcel panel.)
    await autoRefundParcelToWallet(b, { type: 'system' }, session);
    b.markModified('upiQr'); touchParcel(b); await b.save({ session }); return b;
  });
  if (late) {
    console.error('[PARCEL QR] payment could not be applied', String(parcelId), gatewayPaymentId);
    notifyAllAdmins({
      event: NOTIFICATION_EVENT.SYSTEM, dedupeKey: `parcel-qr-unapplied:${gatewayPaymentId}`, title: 'Parcel UPI payment needs a manual refund',
      message: `A customer paid ₹${(amountPaise / 100).toFixed(2)} by UPI QR for parcel ${b?.reference || parcelId} (payment ${gatewayPaymentId}), but the booking could not take it (${late.bookingStatus}${late.cashStatus ? ', cash ' + late.cashStatus : ''}). Refund it from the Razorpay dashboard.`,
      metadata: { parcelDeliveryId: String(parcelId), qrId, gatewayPaymentId }, route: '/admin/parcel-delivery?parcel=' + String(parcelId),
    }).catch(() => {});
  }
  return b;
}

/** Asks Razorpay for this QR's payments and records the first captured one. Returns the fresh booking. */
async function settleIfPaid(b) {
  const qr = b.upiQr;
  if (!qr?.qrId || qr.status === 'paid') return b;
  let rows;
  try { rows = (await getRazorpayClient(await razorpayEnvForRef(qr.qrId)).qrCode.fetchAllPayments(qr.qrId, { count: 100 }))?.items || []; }
  catch (error) { console.error('[PARCEL QR] payment check failed:', error?.error?.description || error.message); return b; }
  const paid = rows.find((p) => p?.status === 'captured' && p.amount === qr.amountPaise && p.currency === 'INR');
  if (!paid) return b;
  return (await recordParcelQrPayment({ parcelId: b._id, qrId: qr.qrId, gatewayPaymentId: paid.id, amountPaise: paid.amount, vpa: paid.vpa })) || b;
}

/** POST /api/delivery/parcels/bookings/:id/upi-qr — show (or reuse) the one-time QR for the parcel fare. */
export async function createParcelUpiQr({ id, partnerId }) {
  requireParcel('pay_driver');
  let b = await riderParcel(id, partnerId);
  if (b.upiQr?.status === 'active') b = await settleIfPaid(b);
  const view = parcelQrView(b);
  if (view.status === 'paid') return view;
  if (b.cash?.collectedAt) failParcel('The fare is already collected for this parcel', 409);
  if (!atCollectionPoint(b)) failParcel(`Show the QR at the ${(b.cash?.collectionPoint || 'delivery') === 'pickup' ? 'pickup' : 'drop'} point, after you arrive.`, 409);
  if (view.status === 'active' && new Date(b.upiQr.closeBy).getTime() - Date.now() > REUSE_MARGIN_MS) return view;

  // The waiting clock stops here, and any waiting charge joins the amount on the QR.
  const { stopParcelWaitingForCollection } = await import('./parcelCharges.service.js');
  b = (await stopParcelWaitingForCollection(b._id, partnerId)) || b;
  const amountPaise = b.pricing.totalPaise;
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) failParcel('Nothing to collect for this parcel', 409);
  let qr;
  try {
    const env = await razorpayEnvForUser(b.customerId);
    qr = await getRazorpayClient(env).qrCode.create({
      type: 'upi_qr', name: 'Bulkimart', usage: 'single_use', fixed_amount: true, payment_amount: amountPaise,
      description: `Parcel ${b.reference}`, close_by: Math.floor(Date.now() / 1000) + QR_MINUTES * 60,
      notes: { purpose: PARCEL_QR_PURPOSE, parcelDeliveryId: String(b._id), reference: String(b.reference || '') },
    });
    await rememberRazorpayRef(env, qr?.id);
  } catch (error) {
    console.error('[PARCEL QR] create failed:', error?.error?.description || error.message);
    unavailable();
  }
  if (!qr?.id || !qr.image_url) unavailable();
  const previous = b.upiQr?.qrId;
  const record = { qrId: qr.id, amountPaise, imageUrl: qr.image_url, closeBy: new Date((qr.close_by || 0) * 1000 || Date.now() + QR_MINUTES * 60000),
    status: 'active', createdAt: new Date(), partnerId: String(partnerId), ...(previous ? { replaced: [...(b.upiQr.replaced || []), previous].slice(-10) } : {}) };
  // Only while no collection is recorded, so a race with a cash record cannot attach a fresh QR.
  const saved = await Parcel.findOneAndUpdate(
    { _id: b._id, partnerId, 'cash.collectedAt': { $exists: false } },
    { $set: { upiQr: record } }, { returnDocument: 'after' },
  ).lean();
  if (!saved) { await closeQr(qr.id); failParcel('The fare is already collected for this parcel', 409); }
  if (previous) await closeQr(previous);
  return parcelQrView(saved);
}

/** GET /api/delivery/parcels/bookings/:id/upi-qr — the rider app polls this while the QR is on screen. */
export async function refreshParcelUpiQr({ id, partnerId }) {
  const b = await riderParcel(id, partnerId);
  return parcelQrView(b.upiQr?.status === 'active' ? await settleIfPaid(b) : b);
}

/**
 * Before the rider records CASH for a parcel that had a QR on screen: settle the QR if it was paid after all,
 * otherwise close it so it cannot be paid later. Returns true when the parcel turned out to be paid by UPI.
 */
export async function settleOrCloseParcelQrBeforeCash({ id, partnerId }) {
  const b = await Parcel.findOne({ _id: id, partnerId });
  if (b?.upiQr?.status !== 'active') return false;
  const fresh = await settleIfPaid(b);
  if (parcelPaidByQr(fresh)) return true;
  await closeQr(b.upiQr.qrId);
  await Parcel.updateOne({ _id: b._id, 'upiQr.qrId': b.upiQr.qrId, 'upiQr.status': 'active' }, { $set: { 'upiQr.status': 'closed' } });
  return false;
}

/** Razorpay `qr_code.*` webhook for a parcel QR: re-check with Razorpay and record the payment. True when handled. */
export async function handleParcelQrWebhook(body) {
  if (!String(body?.event || '').startsWith('qr_code.')) return false;
  const entity = body.payload?.qr_code?.entity;
  if (entity?.notes?.purpose !== PARCEL_QR_PURPOSE || !entity.id) return false;
  const b = await Parcel.findOne({ 'upiQr.qrId': entity.id });
  if (!b) {
    // Ours, but replaced by a newer QR. A payment here (a race at replacement) must be refunded by hand.
    if (body.event === 'qr_code.credited') {
      const payment = body.payload?.payment?.entity;
      console.error('[PARCEL QR] payment on a replaced QR', entity.id, payment?.id);
      notifyAllAdmins({ event: NOTIFICATION_EVENT.SYSTEM, dedupeKey: `parcel-qr-orphan:${entity.id}`, title: 'Parcel UPI payment needs a manual refund',
        message: `A customer paid ₹${((payment?.amount || 0) / 100).toFixed(2)} on an old parcel QR (${entity.notes?.reference || 'unknown parcel'}, payment ${payment?.id || 'unknown'}). Refund it from the Razorpay dashboard.`,
        metadata: { qrId: entity.id, gatewayPaymentId: payment?.id, parcelDeliveryId: entity.notes?.parcelDeliveryId }, route: '/admin/parcel-delivery' }).catch(() => {});
    }
    return true;
  }
  if (body.event === 'qr_code.credited') await settleIfPaid(b);
  return true;
}
