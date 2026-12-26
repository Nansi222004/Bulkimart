import Payment from '../models/Payment.js';

// One checkout payment can fund several stores' orders. Once one of them is cancelled and refunded the payment reads
// 'partial_refund', but the others are still fully paid and must go on. An order that owns a refund is not.
export const paymentCoversOrder = (order, payment) => payment?.status === 'paid'
  || (payment?.status === 'partial_refund' && Boolean(payment.groupRef)
    && !payment.refundObligations?.some((row) => row.orderId && String(row.orderId) === String(order._id)));
export const PAYMENT_COVER_FIELDS = 'status groupRef refundObligations.orderId';
export const paymentAllowsFulfilment = (order, payment) => order.paymentMethod === 'cod' || paymentCoversOrder(order, payment);
export async function orderPaymentReady(order) {
  if (order.paymentMethod === 'cod') return true;
  const payment = order.paymentId ? await Payment.findById(order.paymentId).select(PAYMENT_COVER_FIELDS) : null;
  return paymentAllowsFulfilment(order, payment);
}
// Used before pagination/counting: unpaid online orders must not inflate the
// actionable seller queue. Admin/customer order monitoring stays unchanged.
export const eligiblePaymentStages = () => [
  { $lookup: { from: 'payments', localField: 'paymentId', foreignField: '_id', as: '_eligibilityPayment' } },
  // Same rule as paymentCoversOrder above.
  { $match: { $or: [{ paymentMethod: 'cod' }, { '_eligibilityPayment.status': 'paid' }, { $expr: { $anyElementTrue: [{ $map: { input: '$_eligibilityPayment', as: 'pay', in: { $and: [
    { $eq: ['$$pay.status', 'partial_refund'] }, { $gt: ['$$pay.groupRef', null] },
    { $not: [{ $in: ['$_id', { $ifNull: ['$$pay.refundObligations.orderId', []] }] }] },
  ] } } }] } }] } },
  { $unset: '_eligibilityPayment' },
];

// Filter before counting/pagination, using the durable payment marker rather
// than a cancellation reason that a customer could also enter on a real order.
export const orderHistoryPaymentStages = () => [
  { $lookup: { from: 'payments', localField: 'paymentId', foreignField: '_id',
    pipeline: [{ $project: { checkoutAbandonedAt: 1 } }], as: '_historyPayment' } },
  { $match: { '_historyPayment.checkoutAbandonedAt': null } },
  { $unset: '_historyPayment' },
];

// The seller's order history: an online order reaches the seller only once its
// payment was actually received, so a checkout the customer cancelled or that
// failed at the gateway never appears there as a "cancelled" order. COD orders
// and paid orders (including ones later refunded) still show.
export const sellerHistoryPaymentStages = () => [
  { $lookup: { from: 'payments', localField: 'paymentId', foreignField: '_id',
    pipeline: [{ $project: { checkoutAbandonedAt: 1, status: 1, paidAt: 1 } }], as: '_sellerPayment' } },
  { $match: { $or: [
    { paymentMethod: 'cod' },
    { $and: [
      { '_sellerPayment.checkoutAbandonedAt': null },
      { $or: [
        { '_sellerPayment.status': { $in: ['paid', 'partial_refund', 'refunded'] } },
        { '_sellerPayment.paidAt': { $ne: null } },
      ] },
    ] },
  ] } },
  { $unset: '_sellerPayment' },
];
