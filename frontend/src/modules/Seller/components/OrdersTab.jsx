import ModalPortal from '../../../components/ModalPortal';
import OrderFinancialBreakdown from './OrderFinancialBreakdown';
import OrderInvoices from '../../../components/finance/OrderInvoices';
import { apiUrl } from '../../../utils/api';
import { getPortalToken } from '../../../utils/portalSession';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { orderDetailSections, addressText } from './orderDetailSections';
import PackAndShip from './PackAndShip';
import React, { useEffect, useRef, useState } from 'react';
import { rupees } from '../utils/sellerFinanceRead';
import { useSeller } from '../context/SellerContext';
import { EmptyState } from './EmptyState';
import { Bike, Package } from 'lucide-react';
import './SellerOrderDetails.css';
import { sellerOrderTotal } from '../utils/sellerOrderAmounts';
import ExternalCourierPanel from './ExternalCourierPanel';
import ExternalShipmentActions from './ExternalShipmentActions';
import BulkOrderToolbar, { bulkSelectable, canBulkAccept } from './BulkOrderToolbar';
import { formatDateTime, formatTime12h } from '../../../utils/dateFormat';

/**
 * Orders — live from GET /api/sellers/orders, and now actionable.
 *
 * Every button here goes to the server and the list is re-read from it; nothing
 * repaints locally. An earlier version faked exactly that, which let a seller
 * believe they had dispatched an order the customer still saw as pending.
 *
 * The two storefronts part company after the shop is done packing. A Quick order
 * stops at `dispatched`, because a rider takes over and reports the rest. A Shop
 * All parcel goes to a courier that does not talk to this system, so the shop
 * stays the reporter to the end — which is why only Shop All sees "Out for
 * delivery" and "Delivered".
 *
 * Still true, and still the reason there is no per-seller status: an order can
 * hold several sellers' goods but carries one status. For a single-seller order,
 * which is every order today, that is the same thing.
 */

/**
 * Is this parcel going to a courier, or to one of our own riders?
 *
 * The question these buttons turn on, and it is about the carrier, not the
 * storefront. This used to ask `channel === 'ecommerce'`, which was right while
 * Shop All meant courier. A Same-Day order is Shop All and a rider collects it —
 * so the shop was shown "Hand to courier" and a form demanding a waybill they
 * had no way to produce. They could not finish, the order never reached
 * `dispatched`, and no rider was ever rung about it.
 *
 * Falls back to the storefront for rows served before the API sent the carrier.
 */
const byCourier = (order) =>
  order.deliveryType ? order.deliveryType === 'shiprocket' : order.channel === 'ecommerce';

// Actions are supplied by the authorized order API; absent data fails closed.
export const actionsFor = order => Array.isArray(order.permittedActions) ? order.permittedActions : [];
const FBB_STAGE = { awaiting_acceptance: 'Waiting for Bulkimart to accept', accepted: 'Accepted by Bulkimart', picking: 'Being picked in the warehouse', packed: 'Packed in the warehouse', handed_over: 'Left the warehouse', cancelled: 'Cancelled' };
// Stages: New → Accepted → Preparing → Ready to ship → Shipped → Delivered (and Cancelled / Returns).
const STATUS_TABS = [
  { label: 'All', value: 'all' },
  { label: 'Pending', value: 'pending' },
  { label: 'New', value: 'placed' },
  { label: 'Accepted', value: 'confirmed' },
  { label: 'Preparing', value: 'preparing' },
  { label: 'Ready to ship', value: 'ready' },
  { label: 'Shipped', value: 'dispatched' },
  { label: 'Delivered', value: 'delivered' },
  { label: 'Cancelled', value: 'cancelled' },
  { label: 'Returns', value: 'returns' },
];
/** Packed and waiting for its pickup: marked ready, delivery chosen, or a courier waybill booked. */
const isReadyToShip = (o) => o.status === 'preparing' && Boolean(o.fulfillment?.readyAt || o.fulfillment?.method || o.shiprocket?.awb);
const inTab = (o, tab) => {
  if (tab === 'all') return true;
  if (tab === 'pending') return ['placed', 'confirmed', 'preparing'].includes(o.status);
  if (tab === 'returns') return ['return_requested', 'returned', 'refunded'].includes(o.status);
  if (tab === 'preparing') return o.status === 'preparing' && !isReadyToShip(o);
  if (tab === 'ready') return isReadyToShip(o);
  if (tab === 'dispatched') return ['dispatched', 'out_for_delivery'].includes(o.status);
  return o.status === tab;
};

const PILL = {
  placed: { bg: '#fef3c7', fg: '#92400e' },
  confirmed: { bg: '#dbeafe', fg: '#1e40af' },
  preparing: { bg: '#e0e7ff', fg: '#3730a3' },
  dispatched: { bg: '#ede9fe', fg: '#6d28d9' },
  out_for_delivery: { bg: '#ede9fe', fg: '#6d28d9' },
  delivered: { bg: '#dcfce7', fg: '#166534' },
  cancelled: { bg: '#fee2e2', fg: '#b91c1c' },
  return_requested: { bg: '#fef3c7', fg: '#92400e' },
  returned: { bg: '#fee2e2', fg: '#b91c1c' },
  refunded: { bg: '#f1f5f9', fg: '#475569' },
};

const LABEL = {
  placed: 'New',
  confirmed: 'Confirmed',
  preparing: 'Preparing',
  dispatched: 'Dispatched',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  return_requested: 'Return requested',
  returned: 'Returned',
  refunded: 'Refunded',
};

const money = (n) => (Number.isFinite(Number(n)) && n !== null && n !== '' ? rupees(Number(n)) : '—');
const fmt = (d) =>
  d ? formatDateTime(d) : '—';

export const OrdersTab = ({ detailPage = false }) => {
  const ui = useFeedback();
  const { orders, ordersLoading, ordersError, ordersPagination, fetchSellerOrders, updateOrderStatus, getFulfillmentOptions, selectManualFulfillment, startSelfDelivery, completeSelfDelivery, getSellerCancelStanding, createShiprocketShipment, dispatchExternalCourier, updateExternalCourier, triggerToast, selectedTypes, activeMode, setActiveMode, selectedOrder: selected, openSellerOrder, closeSellerOrder, orderDetailId, orderDetailLoading, orderDetailError, orderListState, setOrderListState } = useSeller();
  const [tab, setTab] = useState(orderListState?.tab || 'all');
  const [page, setPage] = useState(1);
  const [orderScope, setOrderScope] = useState(orderListState?.scope || 'active');
  const chooseMode = mode => { setOrderScope('active'); setActiveMode(mode); setPage(1); };
  // Which order is mid-request, so its buttons can be disabled rather than
  // letting an impatient double-tap fire the same transition twice.
  const [busyId, setBusyId] = useState(null);
  // The order waiting on courier details before it can be dispatched.
  const [dispatching, setDispatching] = useState(null);
  const [courier, setCourier] = useState('');
  const [awb, setAwb] = useState('');
  const [fulfilling, setFulfilling] = useState(null);
  const [fulfillmentOptions, setFulfillmentOptions] = useState(null);
  const [fulfillmentError, setFulfillmentError] = useState('');
  const [deliveryChoice, setDeliveryChoice] = useState(null);
  const [packageSize, setPackageSize] = useState({ length: '', breadth: '', height: '' });

  const [searchQuery, setSearchQuery] = useState(orderListState?.search || '');
  // Shop All bulk processing: the orders ticked in the list (see BulkOrderToolbar).
  const [selectedOrderIds, setSelectedOrderIds] = useState([]);
  const fulfillmentScope = useRef(0);
  const loadAvailability = async (order, preserveChoice = false) => {
    const generation = ++fulfillmentScope.current;
    if (!preserveChoice) {
      setDeliveryChoice(null);
      setPackageSize({ length: '', breadth: '', height: '' });
    }
    setFulfilling(order); setFulfillmentOptions(null); setFulfillmentError('');
    const result = await getFulfillmentOptions(order._id);
    if (generation !== fulfillmentScope.current) return;
    if (result.ok) {
      setFulfillmentOptions(result.data);
      // Start from the package size saved on the listing (single-item orders); the seller can still change it.
      const suggested = result.data.shiprocket?.suggestedPackage;
      if (suggested) setPackageSize(current => (current.length || current.breadth || current.height ? current
        : { length: String(suggested.length), breadth: String(suggested.breadth), height: String(suggested.height) }));
    }
    else setFulfillmentError(result.message);
  };

  useEffect(() => { if (!detailPage) setOrderListState?.({ tab, search: searchQuery, scope: orderScope }); }, [tab, searchQuery, orderScope, detailPage]);
  const serverStatusForTab = (tab === 'pending' || tab === 'new') ? 'pending'
    : tab === 'placed' ? 'placed'
    : tab === 'confirmed' ? 'confirmed'
    : (tab === 'preparing' || tab === 'ready') ? 'preparing'
    : tab === 'dispatched' ? 'dispatched'
    : tab === 'delivered' ? 'delivered'
    : tab === 'returns' ? 'returns'
    : tab === 'cancelled' ? 'cancelled'
    : 'all';
  useEffect(() => { setPage(1); }, [serverStatusForTab, searchQuery]);
  useEffect(() => {
    if (detailPage) return;
    const timer = setTimeout(() => {
      fetchSellerOrders?.(serverStatusForTab, page, searchQuery);
    }, searchQuery ? 250 : 0);
    return () => clearTimeout(timer);
  }, [detailPage, page, serverStatusForTab, searchQuery, fetchSellerOrders]);
  // Follow the page that actually loaded (a reload elsewhere, e.g. after an order action), so Next/Previous
  // move from what is on screen. Skipped on errors, which report page 1 without loading it.
  useEffect(() => {
    if (!ordersLoading && !ordersError && ordersPagination?.page && ordersPagination.page !== page) setPage(ordersPagination.page);
  }, [ordersPagination?.page, ordersLoading, ordersError]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!detailPage || !selected || !actionsFor(selected).some(action => action.setup)) { setFulfilling(null); setFulfillmentOptions(null); return; }
    loadAvailability(selected);
    return () => { fulfillmentScope.current++; };
  }, [detailPage, selected?._id, selected?.version, selected?.status, selected?.deliveryPartnerId, selected?.deliveryAssignment?.status]);

  const run = async (order, to, extra) => {
    setBusyId(order._id);
    const res = await updateOrderStatus(order._id, to, { version: order.version, ...extra });
    setBusyId(null);
    triggerToast?.(res.ok ? res.message || 'Order updated' : res.message);
    return res.ok;
  };

  const onAction = async (order, action) => {
    if (action.selfDeliver) {
      const cod = order.paymentMethod === 'cod';
      return ui.collect(cod ? `Cash on delivery: collect ₹${Number(order.pricing?.totalAmount || 0).toLocaleString('en-IN')} in cash first. Then enter the 4-digit delivery code the customer received. Marking it delivered confirms you collected the cash. You keep it; Bulkimart’s share comes out of your next payout (or pay it now under Earnings → Cash you collected).` : "Enter the 4-digit delivery code the customer received:", { title: 'Complete delivery', required: true, confirmLabel: cod ? 'Cash collected · Mark delivered' : 'Mark delivered', action: async (code) => {
        const result = await completeSelfDelivery(order._id, String(code || '').trim(), cod);
        triggerToast?.(result.message || (result.ok ? 'Order delivered' : 'Could not complete the delivery'));
        return result.ok;
      } });
    }
    if (action.reject) {
      // Cancelling an accepted order is counted (owner rules 2026-12-15); say where the store stands first.
      let warning = '';
      if (order.vendorDecision?.status === 'accepted' || action.label !== 'Reject') {
        const s = await getSellerCancelStanding();
        const rupees = (p) => `₹${Math.round(Number(p || 0) / 100)}`;
        warning = !s ? 'Cancelling an accepted order is counted against your store. ' : !s.nextOverLimit
          ? `This will be cancellation ${s.cancelledInWindow + 1} of ${s.freeCancels} allowed in ${s.windowDays} days (a warning, no charge). `
          : s.nextPenaltyPaise > 0 ? `You have already cancelled ${s.cancelledInWindow} accepted orders in ${s.windowDays} days. This one costs ${rupees(s.nextPenaltyPaise)} from your payable earnings. `
            : `You have already cancelled ${s.cancelledInWindow} accepted orders in ${s.windowDays} days. Penalties may apply. `;
      }
      return ui.collect(warning + (action.label === 'Reject' ? 'Reason for rejection (required):' : 'Reason for cancellation (required):'), {title: "Provide a reason", required:true, action: async (reason) => {
      return run(order, 'cancelled', { reason, version: order.version });

}});}
    if (action.setup) {
      if (!detailPage) return openSellerOrder(order._id);
      return loadAvailability(order);
    }
    // Only a genuine courier hand-off needs a waybill. A rider pickup is a
    // straight status change — asking for a tracking number there is asking for
    // something that does not exist.
    if (byCourier(order) && action.to === 'dispatched') {
      if (order.shiprocket?.awb && order.shiprocket?.courier) {
        run(order, action.to);
        return;
      }
      setCourier('');
      setAwb('');
      setDispatching(order);
      return;
    }
    run(order, action.to);
  };

  const confirmDispatch = async () => {
    if (!courier.trim() || !awb.trim()) {
      triggerToast?.('Enter the courier name and the tracking number');
      return;
    }
    const ok = await run(dispatching, 'dispatched', { courier: courier.trim(), awb: awb.trim() });
    if (ok) setDispatching(null);
  };

  const activeChannelName = activeMode === 'quick' ? 'grocery' : 'ecommerce';

  const channelOrders = (orders || []).filter((o) => {
    if (orderScope === 'all') return true;
    if (o.channel) return o.channel === activeChannelName;
    if (activeMode === 'quick') return !byCourier(o);
    return byCourier(o);
  });

  const totalOrdersCount = channelOrders.length;
  const pendingOrdersCount = channelOrders.filter(o => ['placed', 'confirmed', 'preparing'].includes(o.status)).length;
  const confirmedOrdersCount = channelOrders.filter(o => o.status === 'confirmed' || o.status === 'preparing').length;
  const deliveredOrdersCount = channelOrders.filter(o => o.status === 'delivered').length;

  const shown = channelOrders.filter((o) => {
    const matchesTab = inTab(o, tab);
    const orderNo = (o.orderNo || '').toLowerCase();
    const custName = (o.customer?.name || '').toLowerCase();
    const query = searchQuery.toLowerCase().trim();
    const matchesSearch = !query || orderNo.includes(query) || custName.includes(query);
    return matchesTab && matchesSearch;
  });

  // Bulk actions are for Shop All orders, in the Shop All view (Quick Commerce keeps its one-by-one ringing flow).
  const bulkEnabled = !detailPage && activeMode !== 'quick' && orderScope !== 'all';
  const shownKey = shown.map((o) => `${o._id}:${o.status}:${o.version ?? ''}`).join('|');
  // Keep only ticked orders that are still shown and still selectable (after a refresh, tab or search change).
  useEffect(() => { setSelectedOrderIds((ids) => ids.filter((id) => shown.some((o) => o._id === id && bulkSelectable(o)))); }, [shownKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setSelectedOrderIds([]); }, [activeMode, orderScope]);
  const toggleOrder = (id) => setSelectedOrderIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  return (
    <div className={detailPage ? 'seller-order-page' : undefined} style={{ padding: '0 4px 40px 4px' }}>
      {!detailPage && <>
      <style dangerouslySetInnerHTML={{__html: `
        .order-kpi-grid {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: 10px;
          margin-bottom: 20px;
        }
        @media (min-width: 768px) {
          .order-kpi-grid {
            grid-template-columns: repeat(4, 1fr);
            gap: 16px;
          }
        }
        .order-kpi-card {
          background-color: #fff;
          border: 1.5px solid #f1f5f9;
          border-radius: 16px;
          padding: 14px 16px;
          display: flex;
          align-items: center;
          gap: 12px;
          box-shadow: 0 1px 3px rgba(0,0,0,0.01), 0 10px 15px -3px rgba(0,0,0,0.02);
          transition: transform 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease;
          min-width: 0;
          cursor: pointer;
        }
        .order-kpi-card:hover {
          transform: translateY(-2px);
          box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05), 0 10px 15px -3px rgba(0,0,0,0.04);
        }
      `}} />

      {/* Header */}
      <div style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: 16,
        gap: 12
      }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800, color: '#0f172a', fontFamily: "'Outfit', sans-serif" }}>
              Order Management
            </h1>
            <span style={{
              backgroundColor: '#f1f5f9',
              color: '#64748b',
              fontSize: 10,
              fontWeight: 800,
              padding: '3px 8px',
              borderRadius: 20,
              letterSpacing: '0.5px'
            }}>
              REAL-TIME
            </span>
          </div>
          <p style={{ margin: '4px 0 0 0', fontSize: 13, color: '#64748b', fontWeight: 500 }}>
            Process and track your customer orders with ease.
          </p>
        </div>
      </div>

      {/* Mode Switcher Toggle (Moved from Header for Orders Tab) */}
      {selectedTypes && selectedTypes.includes('ecommerce') && selectedTypes.includes('quick') && (
        <div style={{
          display: 'flex',
          justifyContent: 'center',
          margin: '0 0 16px 0'
        }}>
          <div style={{
            display: 'flex',
            alignItems: 'center',
            padding: '2px',
            backgroundColor: '#f1f5f9',
            borderRadius: '12px',
            border: '1.5px solid #e2e8f0'
          }}>
            <button 
              onClick={() => chooseMode('ecommerce')}
              style={{
                border: 'none',
                background: orderScope !== 'all' && activeMode === 'ecommerce' ? 'linear-gradient(135deg, #3b82f6, #1d4ed8)' : 'none',
                color: orderScope !== 'all' && activeMode === 'ecommerce' ? '#fff' : '#64748b',
                fontSize: '11px',
                fontWeight: '800',
                padding: '6px 12px',
                borderRadius: '10px',
                cursor: 'pointer',
                transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
                boxShadow: activeMode === 'ecommerce' ? '0 2px 4px rgba(37, 99, 235, 0.2)' : 'none',
                display: 'flex',
                alignItems: 'center',
                gap: 4
              }}
            >
              📦 E-Commerce
            </button>
            <button 
              onClick={() => chooseMode('quick')}
              style={{
                border: 'none',
                background: orderScope !== 'all' && activeMode === 'quick' ? 'linear-gradient(135deg, #10b981, #047857)' : 'none',
                color: orderScope !== 'all' && activeMode === 'quick' ? '#fff' : '#64748b',
                fontSize: '11px',
                fontWeight: '800',
                padding: '6px 12px',
                borderRadius: '10px',
                cursor: 'pointer',
                transition: 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
                boxShadow: activeMode === 'quick' ? '0 2px 4px rgba(16, 185, 129, 0.2)' : 'none',
                display: 'flex',
                alignItems: 'center',
                gap: 4
              }}
            >
              ⚡ Quick Commerce
            </button>
            <button type="button" aria-pressed={orderScope === 'all'} onClick={() => { setOrderScope('all'); setPage(1); }} style={{ border: 0, padding: '6px 12px', borderRadius: 10, background: orderScope === 'all' ? '#073b78' : 'transparent', color: orderScope === 'all' ? '#fff' : '#64748b', cursor: 'pointer', fontWeight: 700 }}>All storefronts</button>
          </div>
        </div>
      )}

      {/* KPI Cards ("Chips") */}
      <div className="order-kpi-grid">
        {/* Card 1: Total Orders */}
        <div 
          className="order-kpi-card" 
          onClick={() => setTab('all')}
          style={{ border: tab === 'all' ? '1.5px solid #2563eb' : '1.5px solid #f1f5f9' }}
        >
          <div style={{
            width: 42,
            height: 42,
            borderRadius: 12,
            backgroundColor: '#f1f5f9',
            color: '#334155',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0
          }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path>
              <polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline>
              <line x1="12" y1="22.08" x2="12" y2="12"></line>
            </svg>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ fontSize: 10, fontWeight: '800', color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>
              TOTAL ORDERS
            </span>
            <span style={{ fontSize: 22, fontWeight: '900', color: '#0f172a', fontFamily: "'Outfit', sans-serif" }}>
              {totalOrdersCount}
            </span>
          </div>
        </div>

        {/* Card 2: Pending */}
        <div 
          className="order-kpi-card" 
          onClick={() => setTab('pending')}
          style={{ border: tab === 'pending' ? '1.5px solid #f59e0b' : '1.5px solid #f1f5f9' }}
        >
          <div style={{
            width: 42,
            height: 42,
            borderRadius: 12,
            backgroundColor: '#fef3c7',
            color: '#b45309',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0
          }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10"></circle>
              <polyline points="12 6 12 12 16 14"></polyline>
            </svg>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ fontSize: 10, fontWeight: '800', color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>
              PENDING
            </span>
            <span style={{ fontSize: 22, fontWeight: '900', color: '#0f172a', fontFamily: "'Outfit', sans-serif" }}>
              {pendingOrdersCount}
            </span>
          </div>
        </div>

        {/* Card 3: Confirmed */}
        <div 
          className="order-kpi-card" 
          onClick={() => setTab('confirmed')}
          style={{ border: tab === 'confirmed' ? '1.5px solid #2563eb' : '1.5px solid #f1f5f9' }}
        >
          <div style={{
            width: 42,
            height: 42,
            borderRadius: 12,
            backgroundColor: '#dbeafe',
            color: '#1d4ed8',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0
          }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ fontSize: 10, fontWeight: '800', color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>
              CONFIRMED
            </span>
            <span style={{ fontSize: 22, fontWeight: '900', color: '#0f172a', fontFamily: "'Outfit', sans-serif" }}>
              {confirmedOrdersCount}
            </span>
          </div>
        </div>

        {/* Card 4: Delivered */}
        <div 
          className="order-kpi-card" 
          onClick={() => setTab('delivered')}
          style={{ border: tab === 'delivered' ? '1.5px solid #10b981' : '1.5px solid #f1f5f9' }}
        >
          <div style={{
            width: 42,
            height: 42,
            borderRadius: 12,
            backgroundColor: '#dcfce7',
            color: '#15803d',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0
          }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path>
              <polyline points="22 4 12 14.01 9 11.01"></polyline>
            </svg>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ fontSize: 10, fontWeight: '800', color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: 2 }}>
              DELIVERED
            </span>
            <span style={{ fontSize: 22, fontWeight: '900', color: '#0f172a', fontFamily: "'Outfit', sans-serif" }}>
              {deliveredOrdersCount}
            </span>
          </div>
        </div>
      </div>

      {/* Search Input Bar */}
      <div style={{
        marginBottom: 16,
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        backgroundColor: '#fff',
        border: '1.5px solid #e2e8f0',
        borderRadius: 12,
        padding: '10px 16px'
      }}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#64748b" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="11" cy="11" r="8"/>
          <line x1="21" y1="21" x2="16.65" y2="16.65"/>
        </svg>
        <input 
          type="text" 
          placeholder="Search by Order ID or Customer name..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          style={{
            border: 'none',
            outline: 'none',
            background: 'none',
            fontSize: 13,
            fontWeight: 600,
            color: '#0f172a',
            width: '100%'
          }}
        />
        {searchQuery && (
          <button 
            onClick={() => setSearchQuery('')}
            style={{ border: 'none', background: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}
          >
            ✕
          </button>
        )}
      </div>

      <div className="seller-scroll-tabs">
        {STATUS_TABS.map((t) => (
          <button
            key={t.value}
            className={`seller-tab-btn ${tab === t.value ? 'active' : ''}`}
            onClick={() => setTab(t.value)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {bulkEnabled && !ordersLoading && !ordersError && (shown.length > 0 || channelOrders.some(canBulkAccept)) && (
        <BulkOrderToolbar orders={shown} allAcceptableCount={channelOrders.filter(canBulkAccept).length} hasMorePages={(ordersPagination?.pages || 1) > 1}
          selectedIds={selectedOrderIds} setSelectedIds={setSelectedOrderIds}
          onDone={() => fetchSellerOrders?.('all', page)} notify={triggerToast} />
      )}

      <div className="orders-tab-list">
        {ordersLoading ? (
          <div style={{ padding: '40px 16px', textAlign: 'center', color: '#64748b', fontSize: 12 }}>
            Loading your orders…
          </div>
        ) : ordersError ? (
          <div style={{ padding: '40px 16px', textAlign: 'center' }}>
            <div style={{ fontSize: 12, color: '#b91c1c', fontWeight: 700, marginBottom: 10 }}>{ordersError}</div>
            <button className="seller-tab-btn" onClick={() => fetchSellerOrders()}>Try again</button>
          </div>
        ) : shown.length === 0 ? (
          <EmptyState
            icon="🧾"
            title={tab === 'all' ? 'No orders yet' : 'Nothing in this stage'}
            message={
              tab === 'all'
                ? 'Orders appear here as soon as customers start buying from your store.'
                : 'No orders are currently at this stage.'
            }
          />
        ) : (
          shown.map((order) => {
            const pill = PILL[order.status] || PILL.placed;
            return (
              <div key={order._id} className="order-fulfillment-card">
                <div className="order-f-header">
                  {bulkEnabled && (
                    <input type="checkbox" aria-label={`Select order ${order.orderNo}`} checked={selectedOrderIds.includes(order._id)}
                      disabled={!bulkSelectable(order)} title={bulkSelectable(order) ? undefined : 'No bulk action is available for this order'}
                      onChange={() => toggleOrder(order._id)} style={{ marginRight: 8 }} />
                  )}
                  <span className="order-f-id">{order.orderNo}{order.salesChannel === 'wholesale' ? ' · Wholesale' : ''}</span>
                  <span
                    className="order-f-status-pill"
                    style={{ backgroundColor: pill.bg, color: pill.fg }}
                  >
                    {order.displayStatus || LABEL[order.status] || order.status}
                  </span>
                </div>

                <div className="order-f-body">
                  <div className="order-f-customer">
                    <h4>{order.customer?.name || 'Customer'}</h4>
                    <p>
                      {fmt(order.placedAt)} • {order.itemCount} item{order.itemCount === 1 ? '' : 's'}
                      {order.customer?.city ? ` • ${order.customer.city}` : ''}
                    </p>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <small>{sellerOrderTotal(order).label}</small>
                    <div className="order-f-amount">{money(sellerOrderTotal(order).value)}</div>
                    {order.sellerAmounts?.totalDiscount > 0 && <small>Discount: {money(order.sellerAmounts.totalDiscount)}</small>}
                  </div>
                </div>

                {/* A Same-Day job carries a promise the shop has to pack against,
                    so it says so on the card rather than looking like any other
                    Shop All order. */}
                {order.deliveryMode === 'same_day' && (
                  <div className="order-f-customer" style={{ paddingTop: 0 }}>
                    <p style={{ fontSize: 11, color: '#166534', fontWeight: 800 }}>
                      ⚡ Same-day — a rider collects this
                      {order.promisedBy
                        ? ` · by ${formatTime12h(order.promisedBy)}`
                        : ''}
                    </p>
                  </div>
                )}

                {/* The courier and waybill, once there is one — the customer is
                    shown the same two strings on their tracking screen. */}
                {order.shiprocket?.awb && (
                  <div className="order-f-customer" style={{ paddingTop: 0 }}>
                    <p style={{ fontSize: 11 }}>
                      📦 {order.shiprocket.courier} • {order.shiprocket.awb}
                    </p>
                  </div>
                )}

                {(order.returnReason || order.returnDescription || order.returnRequest) && (
                  <div className="order-f-customer" style={{ paddingTop: 0 }}>
                    <p style={{ fontSize: 11, color: '#c2410c', background: '#fff7ed', padding: '6px 10px', borderRadius: 8, margin: '4px 0', border: '1px solid #fed7aa', lineHeight: 1.4 }}>
                      ↩️ <strong>Return requested:</strong> {String(order.returnReason || order.returnRequest?.reason || '').replace(/_/g, ' ')}
                      {(order.returnDescription || order.returnRequest?.customerDescription) ? ` — “${order.returnDescription || order.returnRequest?.customerDescription}”` : ''}
                    </p>
                  </div>
                )}

                <div className="order-f-actions">
                  <button className="order-action-btn-sm details" onClick={() => openSellerOrder(order._id)}>
                    Details
                  </button>
                  {actionsFor(order).map((action) => (
                    <button
                      key={action.to + action.label}
                      className="order-action-btn-sm"
                      disabled={busyId === order._id}
                      onClick={() => onAction(order, action)}
                    >
                      {busyId === order._id ? 'Working…' : action.label}
                    </button>
                  ))}
                </div>
              </div>
            );
          })
        )}
      </div>

      {(ordersPagination?.pages || 1) > 1 && (
        <nav aria-label="Seller order pages" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, padding: '8px 4px', fontSize: 12 }}>
          <span style={{ color: '#64748b' }}>Page {ordersPagination.page} of {ordersPagination.pages} ({ordersPagination.total} total)</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="seller-tab-btn" disabled={ordersLoading || ordersPagination.page <= 1} onClick={() => setPage(p => Math.max(1, p - 1))}>← Previous</button>
            <button type="button" className="seller-tab-btn" disabled={ordersLoading || ordersPagination.page >= ordersPagination.pages} onClick={() => setPage(p => p + 1)}>Next →</button>
          </div>
        </nav>
      )}

      </>}
      {detailPage && <><div className="seller-order-topbar"><button type="button" className="order-action-btn-sm" aria-label="Close order details" onClick={closeSellerOrder}>← Back to orders</button></div>
        {orderDetailLoading && <p role="status">Loading latest order…</p>}
        {orderDetailError && <div role="alert"><p>{orderDetailError}</p><button type="button" onClick={() => openSellerOrder(orderDetailId)}>Retry loading order</button></div>}
        {selected && <header className="seller-order-hero">
          <div><span className="seller-order-eyebrow">{selected.salesChannel === 'wholesale' ? 'Wholesale order' : selected.channel === 'grocery' ? 'Quick Commerce order' : 'E-Commerce order'}</span>
            <h1>Order {selected.orderNo}</h1><p>Placed {fmt(selected.placedAt || selected.createdAt)}</p></div>
          <div className="seller-order-hero-meta"><span className="seller-order-status" style={{ background: PILL[selected.status]?.bg || '#f1f5f9', color: PILL[selected.status]?.fg || '#475569' }}>{LABEL[selected.displayStatus || selected.status] || String(selected.displayStatus || selected.status).replaceAll('_', ' ')}</span>
            <span>{selected.paymentMethod} · {selected.paymentStatus || 'Payment status unavailable'}</span></div>
          <div className="seller-order-primary-actions">{actionsFor(selected).filter(action => !action.setup || action.label === 'Reassign delivery partner').map(action => <button type="button" key={action.label} disabled={busyId === selected._id || orderDetailLoading}
            className="order-action-btn-sm" onClick={() => onAction(selected, action)}>{action.label}</button>)}</div>
          {selected.deliveryMethod === 'fbb' && <p role="status" className="seller-fbb-note">Fulfilled by Bulkimart: Bulkimart packs and ships this order from its warehouse. You can follow it here; there is nothing for you to do.{selected.fbbStatus ? ` Stage: ${FBB_STAGE[selected.fbbStatus] || selected.fbbStatus}.` : ''}</p>}
        </header>}
      </>}
      {/* Courier hand-off. Asked for once, at the only moment it is knowable. */}
      {dispatching && (
        <ModalPortal className="seller-modal-overlay">
          <div className="seller-modal-sheet">
            <div className="modal-sheet-header">
              <h3 className="modal-sheet-title">Hand to courier</h3>
              <button className="modal-close-btn" onClick={() => setDispatching(null)}>✕</button>
            </div>

            <p style={{ fontSize: 12, color: '#64748b', padding: '0 0 14px' }}>
              {dispatching.orderNo} — once this parcel leaves your shop the tracking
              number is the only way the customer can follow it.
            </p>

            <div className="onboarding-form-group">
              <label className="onboarding-label">Courier</label>
              <input
                className="onboarding-input"
                placeholder="e.g. Delhivery, Blue Dart, India Post"
                value={courier}
                onChange={(e) => setCourier(e.target.value)}
              />
            </div>

            <div className="onboarding-form-group">
              <label className="onboarding-label">Tracking / AWB number</label>
              <input
                className="onboarding-input"
                placeholder="As printed on the courier's label"
                value={awb}
                onChange={(e) => setAwb(e.target.value)}
              />
            </div>

            <button
              className="primary-onboarding-btn"
              style={{ width: '100%', marginTop: 8 }}
              disabled={busyId === dispatching._id}
              onClick={confirmDispatch}
            >
              {busyId === dispatching._id ? 'Saving…' : 'Confirm hand-off'}
            </button>
          </div>
        </ModalPortal>
      )}

      {fulfilling && fulfillmentOptions && (
        <section className="seller-delivery-methods" aria-label="Choose delivery method">
          <div>
            <div className="seller-delivery-heading"><div><span className="seller-order-eyebrow">Arrange fulfillment</span><h2>Choose delivery method</h2></div></div>
            <div className="seller-delivery-choices" role="group" aria-label="Delivery methods">
              <button type="button" aria-pressed={deliveryChoice === 'manual'} aria-controls="seller-manual-delivery" disabled={Boolean(busyId)} onClick={() => setDeliveryChoice('manual')}><span className="seller-delivery-choice-icon" aria-hidden="true"><Bike size={24} /></span><span><strong>Manual Delivery</strong><small>Bulkimart riders, assigned automatically</small></span><span className="seller-delivery-choice-indicator" aria-hidden="true">{deliveryChoice === 'manual' ? '✓' : '→'}</span></button>
              {fulfillmentOptions.deliveryMethod === 'self_delivery'
                ? <button type="button" aria-pressed={deliveryChoice === 'external'} aria-controls="seller-external-delivery" disabled={Boolean(busyId)} onClick={() => setDeliveryChoice('external')}><span className="seller-delivery-choice-icon" aria-hidden="true"><Package size={24} /></span><span><strong>Your own courier</strong><small>You book it; enter tracking</small></span><span className="seller-delivery-choice-indicator" aria-hidden="true">{deliveryChoice === 'external' ? '✓' : '→'}</span></button>
                // Quick orders are always carried by a Bulkimart rider: no courier choice.
                : fulfillmentOptions.channel === 'grocery' ? null
                : <button type="button" aria-pressed={deliveryChoice === 'shiprocket'} aria-controls="seller-shiprocket-delivery" disabled={Boolean(busyId)} onClick={() => setDeliveryChoice('shiprocket')}><span className="seller-delivery-choice-icon" aria-hidden="true"><Package size={24} /></span><span><strong>Use Shiprocket</strong><small>Courier delivery & tracking</small></span><span className="seller-delivery-choice-indicator" aria-hidden="true">{deliveryChoice === 'shiprocket' ? '✓' : '→'}</span></button>}
            </div>
            {deliveryChoice === 'external' && fulfillmentOptions.deliveryMethod === 'self_delivery' && (
              <ExternalCourierPanel option={fulfillmentOptions.external} busy={busyId === fulfilling._id} onSubmit={async (details) => {
                setBusyId(fulfilling._id);
                const result = await dispatchExternalCourier(fulfilling._id, details);
                setBusyId(null); if (result.ok) triggerToast?.(result.message);
                if (result.ok) { setFulfilling(null); await openSellerOrder(fulfilling._id); }
                return result;
              }} />
            )}
            {deliveryChoice === 'manual' && <div id="seller-manual-delivery" className="seller-delivery-panel" aria-label="Manual delivery">
              <div className="seller-rider-heading"><div><h3>Bulkimart riders</h3><p><strong style={{ fontSize: 22 }}>{fulfillmentOptions.manual?.onlineRiderCount ?? 0}</strong> {fulfillmentOptions.manual?.onlineRiderCount === 1 ? 'rider' : 'riders'} online near you</p></div><button type="button" className="order-action-btn-sm" onClick={() => loadAvailability(fulfilling, true)} disabled={Boolean(busyId)}>Refresh</button></div>
              {fulfillmentOptions.manual?.notice && <div className="seller-rider-empty"><p>{fulfillmentOptions.manual.notice}</p></div>}
              {fulfillmentOptions.manual?.newRound && <div className="seller-rider-empty"><strong>No rider has taken this order yet</strong><p>Send it to riders again, deliver it yourself, or cancel it with a reason.</p></div>}
              <p className="seller-delivery-help">Riders are chosen automatically: the order goes to a few nearby riders at a time, riders with fewer orders today first. The first to accept picks it up.</p>
            <button className="primary-onboarding-btn" style={{ width: '100%', marginTop: 12 }}
              disabled={!fulfillmentOptions.manual?.available || busyId === fulfilling._id}
              onClick={async () => {
                setBusyId(fulfilling._id);
                const result = await selectManualFulfillment(fulfilling._id);
                setBusyId(null); triggerToast?.(result.message);
                if (result.ok) { setFulfilling(null); await openSellerOrder(fulfilling._id); }
              }}>
              {busyId === fulfilling._id ? 'Sending…' : fulfillmentOptions.manual?.newRound ? 'Send to riders again' : 'Send to riders'}
            </button>
            {!fulfillmentOptions.manual?.available && <p style={{ fontSize: 11, color: '#b45309' }}>{fulfillmentOptions.manual?.reason}</p>}
              <a className="seller-delivery-profile-link" href="/seller/profile">Check or update the store pickup location</a>
            </div>}
            {deliveryChoice === 'manual' && fulfillmentOptions.selfDelivery?.available && <div className="seller-delivery-panel" aria-label="Deliver it yourself">
              <h3>Deliver it yourself</h3>
              <p className="seller-delivery-help">No rider is available. Your store can deliver this order: the customer gets a 4-digit code, and you enter it at the door to complete the order. You keep the delivery charge.</p>
              <button type="button" className="order-action-btn-sm" style={{ width: '100%' }} disabled={busyId === fulfilling._id} onClick={async () => {
                const yes = await ui.ask({ title: 'Deliver it yourself?', message: 'Riders will stop getting this order. Ask the customer for their delivery code at the door and enter it here to complete the order.', confirmLabel: 'I will deliver it' });
                if (!yes) return;
                setBusyId(fulfilling._id);
                const result = await startSelfDelivery(fulfilling._id);
                setBusyId(null); triggerToast?.(result.message);
                if (result.ok) { setFulfilling(null); await openSellerOrder(fulfilling._id); }
              }}>I will deliver it myself</button>
            </div>}
            {deliveryChoice === 'manual' && fulfillmentOptions.manual?.newRound && actionsFor(fulfilling).some(a => a.reject) && <div className="seller-delivery-panel" aria-label="Cancel this order">
              <h3>Cancel this order</h3>
              <p className="seller-delivery-help">Can’t send it again or deliver it yourself? Cancel it with a reason. The customer is told why and refunded if they paid online, and the stock goes back to your shelf.</p>
              <button type="button" className="order-action-btn-sm reject" style={{ width: '100%' }} disabled={busyId === fulfilling._id} onClick={async () => {
                const id = fulfilling._id;
                await onAction(fulfilling, actionsFor(fulfilling).find(a => a.reject));
                await openSellerOrder(id);
              }}>Cancel order</button>
            </div>}

            {deliveryChoice === 'shiprocket' && fulfillmentOptions.deliveryMethod !== 'self_delivery' && fulfillmentOptions.channel !== 'grocery' && <div id="seller-shiprocket-delivery" className="seller-delivery-panel" aria-label="Shiprocket delivery">
              <h3>Shiprocket shipment</h3>
              <div className="seller-delivery-route"><div><span>Pickup from</span><p>{addressText(fulfillmentOptions.shiprocket?.verifiedPickup || fulfillmentOptions.pickup)}</p></div><span aria-hidden="true">→</span><div><span>Deliver to</span><p>{addressText(fulfillmentOptions.destination)}</p></div></div>
              {!fulfillmentOptions.shiprocket?.pickupLinked && <p><a href="/seller/profile">Check or retry pickup synchronization in your store profile</a></p>}
              <p style={{ fontSize: 11, color: '#64748b' }}>{fulfillmentOptions.shiprocket?.reason || 'Serviceability is checked before any shipment is created.'}</p>
              <p>Weight from order item snapshots: {fulfillmentOptions.shiprocket?.packageWeightKg || 'Unavailable'} kg</p>
              {fulfilling.channel !== 'grocery' && fulfillmentOptions.shiprocket?.quote && (
                <div style={{ fontSize: 12, marginBottom: 10, padding: 10, background: '#f8fafc', borderRadius: 8 }}>
                  <div><strong>Courier charge is paid by Bulkimart.</strong></div>
                  <div>Nothing is deducted from your earnings for it, and the customer's total stays unchanged.</div>
                </div>
              )}
              <div className="seller-parcel-fields">{['length', 'breadth', 'height'].map((field) => (
                <label key={field}><span>{field === 'breadth' ? 'Width' : field[0].toUpperCase() + field.slice(1)} (cm)</span><input className="onboarding-input" style={{ marginBottom: 8 }} type="number" min="0.51" max="500" step="any"
                  placeholder={`${field === 'breadth' ? 'Width' : field[0].toUpperCase() + field.slice(1)} (cm)`} value={packageSize[field]}
                  onChange={(e) => setPackageSize((value) => ({ ...value, [field]: e.target.value }))} /></label>
              ))}</div>
              {fulfillmentOptions.shiprocket?.suggestedPackage && <p style={{ fontSize: 11, color: '#64748b', margin: '0 0 8px' }}>Filled in from the package size saved on this product. Measure the packed parcel and correct it if needed.</p>}
              <button className="primary-onboarding-btn" style={{ width: '100%' }}
                disabled={!fulfillmentOptions.shiprocket?.available || !fulfillmentOptions.shiprocket?.quote || busyId === fulfilling._id}
                onClick={async () => {
                  if (Object.values(packageSize).some((value) => !Number.isFinite(Number(value)) || Number(value) <= 0.5 || Number(value) > 500)) return triggerToast?.('Enter dimensions greater than 0.5 cm and at most 500 cm');
                  return ui.perform('Book a courier for this parcel? Bulkimart pays the courier charge. The customer\'s total stays unchanged.', async () => {
                  setBusyId(fulfilling._id);
                  const result = await createShiprocketShipment(fulfilling._id, packageSize, fulfillmentOptions.shiprocket.quote.courierCharge);
                  setBusyId(null); triggerToast?.(result.message);
                  if (result.ok) { setFulfilling(null); await openSellerOrder(fulfilling._id); }
                  return result;

});
}}>
                Create Shiprocket shipment
              </button>
            </div>}
          </div>
        </section>
      )}
      {detailPage && fulfilling && !fulfillmentOptions && <div className="seller-delivery-loading" role={fulfillmentError ? 'alert' : 'status'}>{fulfillmentError || 'Checking delivery eligibility…'} {fulfillmentError && <button type="button" className="order-action-btn-sm" onClick={() => loadAvailability(fulfilling, true)}>Retry delivery check</button>}</div>}

      {detailPage && selected && (
        <section aria-label="Order details">
          <PackAndShip order={selected} notify={triggerToast} />
          {selected.status !== 'cancelled' && ['requested', 'cancelling', 'awaiting_provider', 'uncertain', 'confirmed'].includes(selected.shiprocket?.cancellation?.state) && (
            <div role="status" style={{ margin: '0 0 12px', padding: 12, borderRadius: 8, background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', fontSize: 13 }}>
              <strong>Cancellation in progress.</strong> The courier booking is being cancelled. Do not hand over the parcel.
            </div>
          )}
          {selected.externalShipment && ['dispatched', 'out_for_delivery'].includes(selected.status) && (
            <ExternalShipmentActions order={selected} busy={busyId === selected._id} onSubmit={async (body) => {
              setBusyId(selected._id);
              const result = await updateExternalCourier(selected._id, body);
              setBusyId(null); if (result.ok) triggerToast?.(result.message);
              return result;
            }} />
          )}
          <OrderFinancialBreakdown orderId={selected._id} paymentMethod={selected.paymentMethod} />
          {(selected.deliveredAt || selected.status === 'delivered') && <OrderInvoices label="View / print invoice" buttonClassName="order-action-btn-sm" load={async () => {
            const res = await fetch(apiUrl(`/api/sellers/orders/${selected._id}/invoice`), { headers: { Authorization: `Bearer ${getPortalToken('seller')}` } });
            const body = await res.json().catch(() => ({}));
            if (!res.ok || body.success === false || !body.data) throw new Error(body.message || 'Could not load the invoice');
            return [body.data];
          }} />}
          <div className="seller-order-page-content">
            {orderDetailSections(selected)}
            {actionsFor(selected).some(action => action.to === 'ready_for_pickup') && <p>Mark this parcel Ready for pickup to see both delivery methods and their eligibility.</p>}
          </div>
        </section>
      )}
    </div>
  );
};

export default OrdersTab;
