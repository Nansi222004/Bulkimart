// Plain wording for admin order lists and order details (QA #35, #37, #48): never the stored codes
// ("preparing", "cod", "pending") or browser-default dates ("9/12/2026").

export const ORDER_STATUSES = ['placed', 'confirmed', 'preparing', 'dispatched', 'out_for_delivery', 'delivered', 'cancelled', 'return_requested', 'returned', 'refunded'];

const STATUS_LABEL = {
  placed: 'Placed', confirmed: 'Confirmed', preparing: 'Preparing', dispatched: 'Dispatched', out_for_delivery: 'Out for delivery',
  delivered: 'Delivered', cancelled: 'Cancelled', return_requested: 'Return requested', returned: 'Returned', refunded: 'Refunded',
};

const words = value => String(value || '').replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase());

/** A packed Quick order reads "Ready for pickup", as the seller and the customer see it (QA #54). */
export const orderStatusLabel = (status, type) => {
  if (!status) return 'Unknown';
  if (status === 'dispatched' && type === 'grocery') return 'Ready for pickup';
  return STATUS_LABEL[status] || words(status);
};

/** Filter choices; Quick lists call "dispatched" Ready for pickup. */
export const orderStatusOptions = type => ORDER_STATUSES.map(value => ({ value, label: orderStatusLabel(value, type) }));

const METHOD_LABEL = { cod: 'Cash on delivery', online: 'Online payment', wallet: 'Wallet', upi: 'UPI' };
export const paymentMethodLabel = method => (method ? METHOD_LABEL[method] || words(method) : 'Not recorded');

export const paymentStatusLabel = order => {
  const status = order?.paymentId?.status || order?.paymentStatus;
  const cancelled = order?.status === 'cancelled';
  if (order?.paymentMethod === 'cod' && (!status || status === 'pending')) {
    // The same wording the seller app uses (seller.controller codPaymentStatus): once delivered the
    // rider holds the cash, so "Collect cash on delivery" was wrong on a delivered order.
    const cash = order?.codFinance?.status;
    if (cancelled && (!cash || cash === 'expected')) return 'Not collected (order cancelled)';
    if (cash === 'collected') return 'Cash collected by rider';
    if (cash === 'remittance_reported') return 'Cash handed to Bulkimart, being checked';
    if (cash === 'verified' || cash === 'allocated') return 'Cash received by Bulkimart';
    if (cash === 'discrepancy' || cash === 'disputed') return 'Cash under review by Bulkimart';
    return ['placed', 'confirmed', 'preparing', 'dispatched', 'out_for_delivery'].includes(order?.status) ? 'Collect cash on delivery' : 'Cash collected by rider';
  }
  const label = { pending: cancelled ? 'Not paid (order cancelled)' : 'Waiting for payment', paid: 'Paid', completed: 'Paid', captured: 'Paid', failed: 'Failed', refunded: 'Refunded', partial_refund: 'Partly refunded' }[status];
  return label || (status ? words(status) : 'Not recorded');
};

export const sellerDecisionLabel = order => {
  const status = order?.vendorDecision?.status;
  if (status === 'accepted') return 'Accepted';
  if (status === 'rejected') return 'Rejected';
  if (order?.status === 'cancelled') return 'No decision (order cancelled)';
  return status === 'pending' || !status ? 'Waiting for the seller' : words(status);
};

/** "9 Dec 2026, 2:47 pm" in India time. */
export const orderDate = value => {
  if (!value) return 'Not recorded';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Not recorded' : date.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};

/** ₹27,471.40, not ₹27,471.4; whole rupees stay whole (₹320). */
export const orderMoney = value => {
  const amount = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(amount)) return 'Not recorded';
  const whole = Number.isInteger(amount);
  return `₹${amount.toLocaleString('en-IN', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
};

export const statusWords = words;
