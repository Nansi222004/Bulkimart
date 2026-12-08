import { ORDER_STATUS } from '../constants/enums.js';
import { httpError } from '../utils/response.js';
import { generateLabel } from './shiprocket.service.js';

/**
 * Bulk shipping labels: one printable PDF for many Shiprocket shipments.
 *
 * Callers (seller Orders, admin FBB Orders) decide which orders a person may print; this file only checks that
 * an order has a booked Shiprocket shipment and asks Shiprocket for the labels. Nothing about the order changes:
 * printing is read-only and can be repeated. Shiprocket merges the labels of up to LABELS_PER_FILE shipments
 * into one PDF; a larger selection comes back as several files.
 */

export const LABEL_ORDER_LIMIT = 100;
export const LABELS_PER_FILE = 50;
const NO_LABEL_STATUSES = [ORDER_STATUS.CANCELLED, ORDER_STATUS.DELIVERED, ORDER_STATUS.RETURNED];

/** Clean the requested ids (same rules as the other bulk actions). */
export const readLabelOrderIds = (raw) => {
  if (!Array.isArray(raw) || raw.length === 0) throw httpError(400, 'Select at least one order');
  const ids = [...new Set(raw.map((value) => String(value ?? '').trim()).filter(Boolean))];
  if (!ids.length) throw httpError(400, 'Select at least one order');
  if (ids.length > LABEL_ORDER_LIMIT) throw httpError(400, `Select at most ${LABEL_ORDER_LIMIT} orders at a time`);
  return ids;
};

/** Why an order (already known to be the caller's) cannot get a label, or null when it can. */
export const labelBlocker = (order) => {
  if (NO_LABEL_STATUSES.includes(order.status)) return `The order is ${order.status}`;
  if (!order.shiprocket?.shipmentId || !order.shiprocket?.awb) return 'No Shiprocket shipment booked yet';
  return null;
};

/**
 * `orders`: the caller's orders, in request order, already filtered to the ones this person may print;
 * `skipped`: entries the caller already refused ({ orderId, orderNo, reason }).
 * Returns { files: [{ url, orderNos }], included: [{ orderId, orderNo, awb }], skipped }.
 */
export const buildShippingLabels = async ({ orders, skipped = [] }) => {
  const included = [];
  const refused = [...skipped];
  for (const order of orders) {
    const reason = labelBlocker(order);
    if (reason) refused.push({ orderId: String(order._id), orderNo: order.orderNo, reason });
    else included.push({ orderId: String(order._id), orderNo: order.orderNo, awb: order.shiprocket.awb, shipmentId: String(order.shiprocket.shipmentId) });
  }
  if (!included.length) return { files: [], included: [], skipped: refused };

  const files = [];
  for (let i = 0; i < included.length; i += LABELS_PER_FILE) {
    const batch = included.slice(i, i + LABELS_PER_FILE);
    let result;
    try {
      result = await generateLabel(batch.map((o) => o.shipmentId));
    } catch (error) {
      console.error('[SHIPPING LABELS] Shiprocket label request failed:', error?.response?.data?.message || error?.message);
      throw httpError(502, 'Shiprocket could not create the labels right now. Nothing was changed; try again in a minute.', { code: 'SHIPPING_LABELS_FAILED' });
    }
    if (!result?.label_url) throw httpError(502, 'Shiprocket did not return a label file. Try again in a minute.', { code: 'SHIPPING_LABELS_EMPTY' });
    files.push({ url: result.label_url, orderNos: batch.map((o) => o.orderNo) });
  }
  return { files, included: included.map(({ shipmentId, ...rest }) => rest), skipped: refused };
};

export const labelsMessage = ({ files, included, skipped }) => {
  if (!included.length) return 'None of the selected orders has a Shiprocket shipment to print yet.';
  const n = included.length;
  return `${n} label${n === 1 ? '' : 's'} ready in ${files.length} file${files.length === 1 ? '' : 's'}${skipped.length ? `; ${skipped.length} skipped` : ''}.`;
};
