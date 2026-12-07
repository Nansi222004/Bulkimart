// Shop All bulk order processing in the seller app. Same rules as the web
// (frontend/src/modules/Seller/components/BulkOrderToolbar.jsx); the server checks every order itself
// (backend/controllers/sellerBulkOrders.controller.js → the single-order status handler).

const actions = (order) => (Array.isArray(order?.permittedActions) ? order.permittedActions : []);

export const canBulkAccept = (order) => order?.channel === 'ecommerce' && actions(order).some((a) => a.to === 'confirmed');
export const canBulkPrepare = (order) => order?.channel === 'ecommerce' && actions(order).some((a) => a.to === 'preparing');
/** Accepted Shop All orders the seller fulfils (not FBB) can go on a pick list. */
export const canPick = (order) => order?.channel === 'ecommerce' && order.deliveryMethod !== 'fbb'
  && ['confirmed', 'preparing'].includes(order.status) && order.vendorDecision?.status === 'accepted';
export const bulkSelectable = (order) => canBulkAccept(order) || canBulkPrepare(order) || canPick(order);

/**
 * "Select all": every selectable order currently shown (tab + search over the loaded orders). Orders hidden by a
 * filter, or not loaded yet ("Load older orders"), are never included.
 */
export const selectAllOrders = (shown, selected = []) => [...new Set([...selected, ...shown.filter(bulkSelectable).map((o) => String(o._id))])];

/** "8 of 10 orders accepted" + one line per order that did not change. */
export const describeBulkResult = (data, verb) => {
  const n = data?.requested || 0;
  const head = `${data?.succeeded?.length || 0} of ${n} order${n === 1 ? '' : 's'} ${verb}.`;
  const failed = (data?.failed || []).map((f) => `• ${f.orderNo || 'Unknown order'}: ${f.reason}`);
  return failed.length ? `${head}\n\nNot changed:\n${failed.join('\n')}` : head;
};
