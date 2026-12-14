// Maps a notification (inbox row or FCM data payload) to an in-app screen.
// Inputs come from the backend: `route` (e.g. /seller/orders/<id>, /seller/item-returns?return=<id>, /seller/earnings)
// and `metadata` ids (orderId, returnId, ticketId, productId). FCM data carries the same keys flattened.

const OBJECT_ID = /^[a-f\d]{24}$/i;
const id = (value) => (OBJECT_ID.test(String(value || '')) ? String(value) : null);

export const isRetiredSellerNotification = (n = {}) =>
  ['CAMPAIGN_UPDATE', 'SELLER_PROMOTION_UPDATE'].includes(n.event) || n.type === 'promotion'
  || /^\/(?:seller\/)?(?:promotions|campaigns|deals|advertisements|grow)(?:[/?#]|$)/i.test(n.route || '');

export function notificationTarget(n = {}) {
  const meta = n.metadata || n; // FCM data is flat
  const route = String(n.route || '');
  const orderId = id(meta.orderId) || route.match(/^\/seller\/orders\/([a-f\d]{24})(?:[/?#]|$)/i)?.[1] || route.match(/[?&]order=([a-f\d]{24})/i)?.[1];
  const returnId = id(meta.returnId) || route.match(/[?&]return=([a-f\d]{24})/i)?.[1];
  const ticketId = id(meta.ticketId);

  // Live chat replies / status changes (backend supportChat.service.js) open the chat.
  if (id(meta.conversationId) || /^\/seller\/support\?chat=1/i.test(route)) return { screen: 'SupportChat' };
  if (returnId) return { screen: 'ReturnDetail', params: { id: returnId, title: meta.returnNumber } };
  if (orderId) return { screen: 'OrderDetail', params: { id: orderId } };
  if (ticketId) return { screen: 'TicketDetail', params: { id: ticketId } };
  if (/^\/seller\/item-returns/i.test(route)) return { screen: 'Returns' };
  // FBB: stock arrived at / was accepted by the Bulkimart warehouse.
  if (/^\/seller\/fbb(?:[/?#]|$)/i.test(route)) return { screen: 'Fbb' };
  if (/^\/seller\/brands(?:[/?#]|$)/i.test(route)) return { screen: 'Brands' };
  if (/^\/seller\/refer(?:[/?#]|$)/i.test(route)) return { screen: 'Refer' };
  if (/^\/seller\/(earnings|moneyrequest|paymenthistory)/i.test(route)) return { screen: 'Tabs', params: { screen: 'Earnings' } };
  if (/^\/seller\/(products|stock)/i.test(route) || id(meta.productId)) return { screen: 'Tabs', params: { screen: 'Products' } };
  if (/^\/seller\/support/i.test(route)) return { screen: 'Support' };
  const campaignId = id(meta.campaignId) || route.match(/^\/seller\/advertising[^?#]*[?&]campaign=([a-f\d]{24})/i)?.[1];
  if (campaignId) return { screen: 'CampaignDetail', params: { id: campaignId } };
  if (/^\/seller\/advertising/i.test(route)) return { screen: 'Advertising' };
  if (/^\/seller\/faqs/i.test(route)) return { screen: 'ProductFaqs' };
  if (/^\/seller(\/dashboard)?\/?$/i.test(route)) return { screen: 'Tabs', params: { screen: 'Dashboard' } };
  return null;
}

/** A newly paid/placed seller order. Quick Commerce orders also ring. */
export const isSellerNewOrderPush = (data) => data?.alert === 'quick_order_ring'
  || (data?.event === 'ORDER_CREATED' && Boolean(data?.orderId));

/** Quick Commerce orders use the persistent ring and acceptance countdown. */
export const isQuickOrderPush = (data) => data?.alert === 'quick_order_ring'
  || (data?.event === 'ORDER_CREATED' && data?.orderType === 'grocery');

/** The backend's "stop ringing" message: the Quick order was accepted or cancelled (possibly on another device). */
export const isQuickOrderRingStop = (data) => data?.alert === 'quick_order_ring_stop';

/** An accepted Quick order is not packed in time (backend quickOrderDelay.service.js): ring and say it aloud. */
export const isQuickOrderDelayPush = (data) => data?.alert === 'quick_order_delayed' || data?.event === 'QUICK_ORDER_DELAYED';
