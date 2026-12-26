import Order from '../models/Order.js';
import Delivery from '../models/Delivery.js';
import { getRazorpayClient } from './razorpay.service.js';
import { razorpayEnvForRef, razorpayEnvForUser, rememberRazorpayRef } from './razorpayAccount.service.js';
import { recordCodGatewayCollection } from './orderFinance.service.js';
import { codCashDuePaise } from '../utils/financeMoney.js';
import { httpError } from '../utils/response.js';
import { notifyAllAdmins, NOTIFICATION_EVENT } from './notification.service.js';

/**
 * COD paid by UPI at the door (owner decision 2026-12-09).
 *
 * At the customer's door the rider can show a ONE-TIME Razorpay UPI QR for exactly the amount due (the rounded COD
 * amount, COD fee included). The customer scans it with any UPI app. Payment is confirmed only from Razorpay itself
 * (the QR's captured payments, by polling from the rider app or the `qr_code.credited` webhook), never from the app.
 * Once confirmed it is recorded as paid online (orderFinance.service.js::recordCodGatewayCollection): the rider holds
 * no cash and has nothing to hand over. Cash stays available: if the customer pays cash instead, the open QR is closed
 * when the rider records the cash, after a last check that it was not paid.
 *
 * Only orders delivered by Bulkimart riders reach this (rider endpoints); Shiprocket COD is the courier's.
 */

export const COD_QR_PURPOSE = 'COD_UPI_QR';
const QR_MINUTES = 15;
const REUSE_MARGIN_MS = 60 * 1000; // a QR closing within a minute is replaced rather than shown
const AT_DOOR = ['picked_up', 'arrived_at_customer'];

const unavailable = () => httpError(503, 'Online payment is not available right now. Collect cash instead.', { code: 'COD_QR_UNAVAILABLE' });

/** What the rider app shows. */
export const codQrView = (order) => {
  const qr = order?.codUpiQr;
  const paid = order?.codFinance?.method === 'upi_qr' && ['verified', 'allocated'].includes(order.codFinance.status);
  if (paid) return { status: 'paid', amountPaise: order.codFinance.upi?.amountPaise ?? order.codFinance.collectedPaise, paidAt: order.codFinance.upi?.paidAt || null };
  if (!qr) return { status: 'none' };
  const expired = qr.status === 'active' && new Date(qr.closeBy).getTime() <= Date.now();
  return {
    status: expired ? 'expired' : qr.status,
    amountPaise: qr.amountPaise,
    ...(qr.status === 'active' && !expired ? { imageUrl: qr.imageUrl, closeBy: qr.closeBy } : {}),
  };
};

const riderOrder = async (orderId, partnerId) => {
  const order = await Order.findById(orderId).select('userId orderNo paymentMethod financialSnapshot codFinance codUpiQr deliveryPartnerId deliveryId status');
  if (!order || (partnerId && String(order.deliveryPartnerId) !== String(partnerId))) throw httpError(404, 'Active delivery not found');
  if (order.paymentMethod !== 'cod' || order.financialSnapshot?.version !== 2) throw httpError(409, 'Only Cash on Delivery orders can be paid by UPI QR', { code: 'COD_QR_NOT_COD' });
  return order;
};

/**
 * Asks Razorpay for this QR's payments and records the first captured one for exactly the QR amount.
 * @returns the fresh order (lean) so the caller can build the view
 */
const settleIfPaid = async (order) => {
  const qr = order.codUpiQr;
  if (!qr?.qrId || qr.status === 'paid') return order;
  let rows;
  try { rows = (await getRazorpayClient(await razorpayEnvForRef(qr.qrId)).qrCode.fetchAllPayments(qr.qrId, { count: 100 }))?.items || []; }
  catch (error) { console.error('[COD QR] payment check failed:', error?.error?.description || error.message); return order; }
  const paid = rows.find((p) => p?.status === 'captured' && p.amount === qr.amountPaise && p.currency === 'INR');
  if (!paid) return order;
  await recordCodGatewayCollection({ orderId: order._id, qrId: qr.qrId, gatewayPaymentId: paid.id, amountPaise: paid.amount, vpa: paid.vpa });
  return Order.findById(order._id).select('codFinance codUpiQr').lean();
};

const closeQr = async (qrId) => {
  try { await getRazorpayClient(await razorpayEnvForRef(qrId)).qrCode.close(qrId); } catch { /* already closed or expired */ }
};

/** POST /api/delivery/orders/:id/cod-qr — show (or reuse) the one-time QR for the amount due. */
export const createCodUpiQr = async ({ orderId, partnerId }) => {
  let order = await riderOrder(orderId, partnerId);
  const delivery = await Delivery.findById(order.deliveryId).select('status otpVerified').lean();
  if (!delivery || delivery.otpVerified) throw httpError(409, 'This delivery is already completed');
  if (!AT_DOOR.includes(delivery.status)) throw httpError(409, 'Pick up the order first. The QR is shown at the customer\'s door.', { code: 'COD_QR_TOO_EARLY' });

  // A QR shown earlier may have been paid meanwhile: record that before anything else.
  if (order.codUpiQr?.status === 'active' && (await settleIfPaid(order)) !== order) order = await riderOrder(orderId, partnerId);
  const view = codQrView(order);
  if (view.status === 'paid') return view;
  if (order.codFinance?.status && order.codFinance.status !== 'expected') throw httpError(409, 'Cash collection is already recorded for this order', { code: 'COD_ALREADY_COLLECTED' });
  if (view.status === 'active' && new Date(order.codUpiQr.closeBy).getTime() - Date.now() > REUSE_MARGIN_MS) return view;

  const amountPaise = codCashDuePaise(order.financialSnapshot.expectedPaise);
  if (!(amountPaise > 0)) throw httpError(409, 'Nothing to collect for this order');
  let qr;
  try {
    const env = await razorpayEnvForUser(order.userId);
    qr = await getRazorpayClient(env).qrCode.create({
      type: 'upi_qr', name: 'Bulkimart', usage: 'single_use', fixed_amount: true, payment_amount: amountPaise,
      description: `Order ${order.orderNo}`, close_by: Math.floor(Date.now() / 1000) + QR_MINUTES * 60,
      notes: { purpose: COD_QR_PURPOSE, orderId: String(order._id), orderNo: String(order.orderNo || '') },
    });
    await rememberRazorpayRef(env, qr?.id);
  } catch (error) {
    console.error('[COD QR] create failed:', error?.error?.description || error.message);
    throw unavailable();
  }
  if (!qr?.id || !qr.image_url) throw unavailable();
  if (order.codUpiQr?.qrId) await closeQr(order.codUpiQr.qrId);

  const record = { qrId: qr.id, amountPaise, imageUrl: qr.image_url, closeBy: new Date((qr.close_by || 0) * 1000 || Date.now() + QR_MINUTES * 60000),
    status: 'active', createdAt: new Date(), partnerId: String(partnerId) };
  // Only while no cash/UPI collection is recorded, so a race with a cash record cannot attach a fresh QR.
  const saved = await Order.findOneAndUpdate(
    { _id: order._id, $or: [{ codFinance: { $exists: false } }, { codFinance: null }, { 'codFinance.status': 'expected' }] },
    { $set: { codUpiQr: record } }, { returnDocument: 'after' },
  ).select('codFinance codUpiQr').lean();
  if (!saved) { await closeQr(qr.id); throw httpError(409, 'Cash collection is already recorded for this order', { code: 'COD_ALREADY_COLLECTED' }); }
  return codQrView(saved);
};

/** GET /api/delivery/orders/:id/cod-qr — the rider app polls this while the QR is on screen. */
export const refreshCodUpiQr = async ({ orderId, partnerId }) => {
  const order = await riderOrder(orderId, partnerId);
  return codQrView(order.codUpiQr?.status === 'active' ? await settleIfPaid(order) : order);
};

/**
 * Before the rider records CASH for an order that had a QR on screen: settle the QR if it was paid after all,
 * otherwise close it so it cannot be paid later. Returns true when the order turned out to be paid by UPI.
 */
export const settleOrCloseQrBeforeCash = async (order) => {
  if (order?.codUpiQr?.status !== 'active') return false;
  const fresh = await settleIfPaid(order);
  if (codQrView(fresh).status === 'paid') return true;
  await closeQr(order.codUpiQr.qrId);
  await Order.updateOne({ _id: order._id, 'codUpiQr.qrId': order.codUpiQr.qrId, 'codUpiQr.status': 'active' }, { $set: { 'codUpiQr.status': 'closed' } });
  return false;
};

/** Razorpay `qr_code.*` webhook for a COD QR: re-check with Razorpay and record the payment. True when handled. */
export const handleCodQrWebhook = async (body) => {
  if (!String(body?.event || '').startsWith('qr_code.')) return false;
  const entity = body.payload?.qr_code?.entity;
  if (entity?.notes?.purpose !== COD_QR_PURPOSE || !entity.id) return false;
  const order = await Order.findOne({ 'codUpiQr.qrId': entity.id }).select('paymentMethod financialSnapshot codFinance codUpiQr deliveryPartnerId deliveryId orderNo');
  if (!order) {
    // Ours, but replaced by a newer QR. A payment here (a race at replacement) must be refunded by hand.
    if (body.event === 'qr_code.credited') {
      const payment = body.payload?.payment?.entity;
      console.error('[COD QR] payment on a replaced QR', entity.id, payment?.id);
      notifyAllAdmins({ event: NOTIFICATION_EVENT.SYSTEM, dedupeKey: `cod-qr-orphan:${entity.id}`, title: 'UPI payment needs a manual refund',
        message: `A customer paid ₹${((payment?.amount || 0) / 100).toFixed(2)} on an old delivery QR (${entity.notes?.orderNo || 'unknown order'}, payment ${payment?.id || 'unknown'}). Refund it from the Razorpay dashboard.`,
        metadata: { qrId: entity.id, gatewayPaymentId: payment?.id, orderId: entity.notes?.orderId }, route: '/admin/finance-center?area=orders&view=cod' }).catch(() => {});
    }
    return true;
  }
  if (body.event === 'qr_code.credited') await settleIfPaid(order);
  return true;
};
