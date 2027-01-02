import { readDashboardOverview, readDashboardFinance } from '../utils/dashboardRead';
import { useFeedback } from '../../../components/feedback/FeedbackProvider';
import { productView } from '../utils/productView';
import { isRetiredAdminTab } from '../utils/retiredFeatures';
import React, { createContext, useState, useContext, useEffect, useCallback, useRef } from 'react';
import { adminGet, adminPatch, adminPost, adminDelete, qs, ADMIN_AUDIT_WARNING_EVENT } from '../../../utils/adminApi';
import useAdminNotifications from '../hooks/useAdminNotifications';
import { formatDate, formatTime12h } from '../../../utils/dateFormat';
import DeleteRequestModal from '../components/DeleteRequestModal';

const AdminContext = createContext();

/**
 * Which tab a nav id actually opens.
 *
 * Several nav entries are section landing pages rather than tabs of their own
 * — tapping "Sellers" opens the vendor dashboard. Resolving here means the id
 * that goes in state identifies the panel being shown. Friendly path names
 * below keep section links stable across clicks, refresh and browser history.
 */
const TAB_ALIASES = {
  sellers: 'vendor-dashboard',
  'delivery-partners': 'delivery-dashboard',
  users: 'user-dashboard',
};

/**
 * Friendly URLs that name a tab differently from its internal id, so
 * /admin/reviews works as well as /admin/user-reviews.
 */
const PATH_ALIASES = {
  reviews: 'user-reviews',
  orders: 'ecom-orders',
  deliverypartner: 'delivery-dashboard',
};
const TAB_PATHS = { 'delivery-dashboard': 'deliverypartner' };

const DEFAULT_TAB = 'overview';
const SIGN_IN_PATHS = ['login', 'signin', 'sign-in'];

/** '/admin/reviews' → 'user-reviews'; '/admin' → 'overview'. */
const tabFromPath = () => {
  const segment = window.location.pathname.replace(/^\/admin\/?/, '').split('/')[0];
  if (!segment) return DEFAULT_TAB;
  const decoded = decodeURIComponent(segment);
  // After signing in on /admin/login the address still says "login": open the dashboard, not a "login" tab.
  if (SIGN_IN_PATHS.includes(decoded)) return DEFAULT_TAB;
  if (isRetiredAdminTab(decoded)) return DEFAULT_TAB;
  if (decoded === 'subscriptions' || decoded.startsWith('sub-') || decoded === 'donation-settings') return DEFAULT_TAB;
  return PATH_ALIASES[decoded] || TAB_ALIASES[decoded] || decoded;
};

export const AdminProvider = ({ children }) => {
  const ui = useFeedback();
  // Read from the URL on first paint, so opening /admin/reviews directly (or
  // refreshing on it) lands on that tab rather than the dashboard.
  const [activeTabInternal, setActiveTabInternal] = useState(tabFromPath);

  const setActiveTab = (tabId) => {
    if (isRetiredAdminTab(tabId)) tabId = DEFAULT_TAB;
    if (tabId === 'subscriptions' || tabId.startsWith('sub-') || tabId === 'donation-settings') tabId = DEFAULT_TAB;
    const resolved = TAB_ALIASES[tabId] || PATH_ALIASES[tabId] || tabId;
    setActiveTabInternal(resolved);

    const path = resolved === DEFAULT_TAB ? '/admin' : `/admin/${TAB_PATHS[resolved] || resolved}`;
    if (window.location.pathname !== path) {
      window.history.pushState(null, '', path);
      window.dispatchEvent(new Event('admin-nav')); // pages with their own sub-pages (e.g. a report order) follow the address
    }
  };

  // Back/forward move between tabs like any other navigation.
  useEffect(() => {
    const redirectRetiredPath = () => {
      const segment = decodeURIComponent(window.location.pathname.replace(/^\/admin\/?/, '').split('/')[0]);
      if (isRetiredAdminTab(segment) || SIGN_IN_PATHS.includes(segment)) window.history.replaceState(null, '', '/admin');
      else if (['delivery-dashboard', 'delivery-partners'].includes(segment)) {
        const path = window.location.pathname.replace(/^\/admin\/[^/]+/, '/admin/deliverypartner');
        window.history.replaceState(null, '', path + window.location.search + (window.location.hash || ''));
      }
    };
    redirectRetiredPath();
    const onPopState = () => { redirectRetiredPath(); setActiveTabInternal(tabFromPath()); setProductRoute(window.location.pathname.split('/')[3] || ''); };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  const [toastMessage, setToastMessage] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [adminSearchRequest, setAdminSearchRequest] = useState(null);
  const [filterStatus, setFilterStatus] = useState('All');

  // Modals & sub-state
  const [selectedSeller, setSelectedSeller] = useState(null);
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [productRevision, setProductRevision] = useState(0);
  const [productRoute, setProductRoute] = useState(() => window.location.pathname.split('/')[3] || '');
  const openAdminProduct = id => { setSelectedProduct(null); window.history.pushState(null, '', '/admin/products/' + encodeURIComponent(id)); setProductRoute(String(id)); setActiveTabInternal('products'); };
  const closeAdminProduct = () => { setSelectedProduct(null); window.history.pushState(null, '', '/admin/products'); setProductRoute(''); setActiveTabInternal('products'); };
  const [selectedPayout, setSelectedPayout] = useState(null);
  const [selectedTicket, setSelectedTicket] = useState(null);
  const [ticketReply, setTicketReply] = useState('');

  const { adminNotifications, adminUnreadCount, adminNotifLoading, adminNotifError,
    fetchAdminNotifications, fetchAdminUnreadCount, markAdminNotificationRead, markAllAdminNotificationsRead } = useAdminNotifications();

  // Toast Trigger Helper
  const triggerToast = (message, options) => ui.notify(message, options);

  // The server could not save an action's audit entry: tell the admin (the action's own result is shown as usual).
  useEffect(() => {
    const onAuditWarning = (event) => { if (event.detail?.message) ui.notify(event.detail.message, { type: 'warning' }); };
    window.addEventListener(ADMIN_AUDIT_WARNING_EVENT, onAuditWarning);
    return () => window.removeEventListener(ADMIN_AUDIT_WARNING_EVENT, onAuditWarning);
  }, [ui]);

  // Recent Activity System Logs
  /**
   * Activity log for this admin session only.
   *
   * It used to be seeded with four entries describing things that never
   * happened — a seller registering, a product submitted, a payout pending — so
   * every admin opened the panel to a history of invented events. It now starts
   * empty and fills as the admin acts.
   *
   * This is not persisted: refreshing clears it. A durable audit trail belongs
   * on the server, not in a browser tab.
   */
  const [logs, setLogs] = useState([]);

  const addLog = (text) => {
    setLogs(prev => [
      { id: Date.now(), time: 'Just Now', text },
      ...prev.slice(0, 7) // keep last 8 logs
    ]);
  };

  // 1. SELLERS LIST STATE
  // ==========================================================================
  // 1. GENERAL VENDORS (SELLERS) — live data from GET /api/admin/sellers
  //    Mock data removed; this section is fully wired to the backend.
  // ==========================================================================
  // remembers which vendor tab is open so refreshes land on the same list
  const [sellerStatusFilter, setSellerStatusFilter] = useState('all');

  const [sellers, setSellers] = useState([]);
  const [sellersLoading, setSellersLoading] = useState(false);
  const [sellersError, setSellersError] = useState('');
  const [sellerCounts, setSellerCounts] = useState({ pending: 0, approved: 0 });
  const [sellerPagination, setSellerPagination] = useState({ page: 1, limit: 100, total: 0, pages: 0 });
  const sellerListPage = useRef(1);

  const [sellerDetail, setSellerDetail] = useState(null);
  const [sellerDetailLoading, setSellerDetailLoading] = useState(false);

  const fetchSellers = useCallback(async (status = 'all', search = '', page = sellerListPage.current) => {
    sellerListPage.current = page;
    setSellersLoading(true);
    setSellersError('');
    try {
      const { data, meta } = await adminGet(`/sellers${qs({ status, search, page, limit: 100 })}`);
      setSellers(data || []);
      setSellerPagination(meta || { page, limit: 100, total: (data || []).length, pages: 1 });
    } catch (err) {
      setSellersError(err.message);
      setSellers([]);
      setSellerPagination({ page, limit: 100, total: 0, pages: 0 });
    } finally {
      setSellersLoading(false);
    }
  }, []);

  const fetchSellerCounts = useCallback(async () => {
    try {
      const { data } = await adminGet('/dashboard/pending-counts');
      setSellerCounts(data.sellers || { pending: 0, approved: 0 });
    } catch {
      /* badge counts are non-critical */
    }
  }, []);

  // Platform Overview dashboard — KPI cards + Recent Orders / Low Stock /
  // Sellers Registered / category-sales widgets, all from one endpoint.
  const [dashboardOverview, setDashboardOverview] = useState(null);
  const [dashboardOverviewLoading, setDashboardOverviewLoading] = useState(false);
  const [dashboardOverviewError, setDashboardOverviewError] = useState('');
  const [dashboardFinance, setDashboardFinance] = useState(null);
  const [dashboardFinanceError, setDashboardFinanceError] = useState('');
  const dashboardEpoch = useRef(0);
  useEffect(() => () => { dashboardEpoch.current++; }, []);
  const fetchDashboardOverview = useCallback(async () => {
    const generation = ++dashboardEpoch.current;
    setDashboardOverviewLoading(true); setDashboardOverview(null); setDashboardFinance(null);
    setDashboardOverviewError(''); setDashboardFinanceError('');
    const responses = await Promise.allSettled([
      adminGet('/dashboard/overview').then(result=>readDashboardOverview(result.data)),
      adminGet('/dashboard/financial-metrics').then(result=>readDashboardFinance(result.data)),
    ]);
    if (generation !== dashboardEpoch.current) return;
    if (responses[0].status === 'fulfilled') setDashboardOverview(responses[0].value);
    else setDashboardOverviewError('Dashboard data could not be verified. Please retry.');
    if (responses[1].status === 'fulfilled') setDashboardFinance(responses[1].value);
    else setDashboardFinanceError('Financial metrics are unavailable. Finance permission and a successful verified response are required.');
    setDashboardOverviewLoading(false);
  }, []);

  /** Load the full registration dossier (all steps + uploaded documents). */
  const fetchSellerDetail = useCallback(async (id) => {
    setSellerDetailLoading(true);
    setSellerDetail(null);
    try {
      const { data } = await adminGet(`/sellers/${id}`);
      setSellerDetail(data);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    } finally {
      setSellerDetailLoading(false);
    }
  }, []);

  const approveSeller = async (id) => {
    return ui.perform({title:'Approve this seller?',message:`Confirm approve this seller (reference ${id})? Existing server validation still applies.`,confirmLabel:'Approve this seller'}, async () => {
    try {
      const { message } = await adminPatch(`/sellers/${id}/approve`);
      triggerToast(message || 'Seller approved.');
      addLog(`Seller ${id} approved.`);
      setSelectedSeller(null);
      setSellerDetail(null);
      await Promise.all([fetchSellers(sellerStatusFilter), fetchSellerCounts()]);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }

    });
  };

  const rejectSeller = async (id, reason) => {
    const operation = async (finalReason) => {
    try {
      const { message } = await adminPatch(`/sellers/${id}/reject`, { reason: finalReason });
      triggerToast(message || 'Seller rejected.');
      addLog(`Seller ${id} rejected: ${finalReason}`);
      setSelectedSeller(null);
      setSellerDetail(null);
      await Promise.all([fetchSellers(sellerStatusFilter), fetchSellerCounts()]);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }

};
    if (reason) return ui.perform({title:"Reject seller?",message:"Reason for rejection (the seller will see this):" + ' Reference: ' + id,destructive:true,confirmLabel:"Reject seller"}, () => operation(reason));
    return ui.collect("Reason for rejection (the seller will see this):" + ' Reference: ' + id, {title:"Reject seller?",confirmLabel:"Reject seller",destructive:true,required:true,action:operation});};

  const suspendSeller = async (id, reason) => {
    const operation = async (finalReason) => {
    try {
      const { message } = await adminPatch(`/sellers/${id}/suspend`, { reason: finalReason });
      triggerToast(message || 'Seller suspended.');
      addLog(`Seller ${id} suspended: ${finalReason}`);
      setSelectedSeller(null);
      setSellerDetail(null);
      await Promise.all([fetchSellers(sellerStatusFilter), fetchSellerCounts()]);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }

};
    if (reason) return ui.perform({title:"Suspend account?",message:"Reason for suspension:" + ' Reference: ' + id,destructive:true,confirmLabel:"Suspend account"}, () => operation(reason));
    return ui.collect("Reason for suspension:" + ' Reference: ' + id, {title:"Suspend account?",confirmLabel:"Suspend account",destructive:true,required:true,action:operation});};

  /**
   * A seller's product-visibility radius — unlike approve/reject/suspend,
   * this doesn't change the seller's status, so the detail view stays
   * open afterward and just re-fetches to show the saved value.
   */
  const setSellerRadius = async (id, radiusKm) => {
    try {
      const { message } = await adminPatch(`/sellers/${id}/radius`, { radiusKm });
      triggerToast(message || 'Seller radius updated.');
      await fetchSellerDetail(id);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }
  };

  const setSellerQuickRadius = async (id, quickRadiusKm) => {
    try {
      const { message } = await adminPatch(`/sellers/${id}/radius`, { quickRadiusKm });
      triggerToast(message || 'Quick Commerce delivery distance saved.');
      await fetchSellerDetail(id);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }
  };

  const setSellerThirdPartyFulfillment = async (id, payload) => {
    try {
      const { message } = await adminPatch(`/sellers/${id}/third-party-fulfillment`, payload);
      triggerToast(message || 'Third-party fulfillment updated.');
      return { ok: true };
    } catch (error) { triggerToast(error.message, {type:'error'}); return { ok: false }; }
  };

  const setSellerWholesaleStatus = async (id, status, reason) => {
    try {
      const payload = { status, version: sellerDetail?.__v ?? 0, ...(status === 'suspended' ? { suspensionReason: reason } : { rejectionReason: reason }) };
      const { message } = await adminPatch(`/sellers/${id}/wholesale`, payload);
      triggerToast(message || `Wholesale channel ${status}.`);
      await Promise.all([fetchSellerDetail(id), fetchSellers(sellerStatusFilter)]);
      return { ok: true };
    } catch (err) {
      triggerToast(err.message, {type:'error'});
      return { ok: false, message: err.message };
    }
  };

  const setDeliveryPartnerRadius = async (id, radiusKm) => {
    try {
      const { message } = await adminPatch(`/delivery-partners/${id}/radius`, { radiusKm });
      triggerToast(message || 'Delivery partner radius updated.');
      await fetchRiderDetail(id);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }
  };

  /**
   * The three platform-wide radius ceilings (Same-Day / seller service /
   * delivery partner) — separate from the per-seller and per-rider radius
   * above, which those two functions already manage. Same GET/POST shape
   * as the delivery-charge setting.
   */
  const fetchRadiusSettings = async () => {
    try {
      const { data } = await adminGet('/radius-settings');
      return data;
    } catch (err) {
      triggerToast(err.message, {type:'error'});
      return null;
    }
  };

  const setRadiusSettings = async (payload) => {
    try {
      const { message } = await adminPost('/radius-settings', payload);
      triggerToast(message || 'Radius settings updated.');
      return true;
    } catch (err) {
      triggerToast(err.message, {type:'error'});
      return false;
    }
  };

  // ==========================================================================
  // 2. PRODUCTS — live from GET /api/admin/products
  // ==========================================================================
  const [products, setProducts] = useState([]);
  const [productsPagination, setProductsPagination] = useState({ page: 1, limit: 100, total: 0, pages: 0 });
  const productListPage = useRef(1);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productsError, setProductsError] = useState('');
  const [productFilters, setProductFilters] = useState({ status: 'all', type: '', search: '' });
  const productListRequest = useRef(null);
  useEffect(() => () => productListRequest.current?.abort(), []);

  /**
   * One product belongs to one storefront.
   *
   * The removed mock hung a `quick` and an `ecom` block off a single product,
   * as if one listing lived on both. It does not: a product carries a `type`
   * of ecommerce or grocery, and a seller who wants both creates two.
   */
  const fetchAdminProducts = useCallback(async (filters = {}, page = productListPage.current) => {
    productListPage.current = page;
    productListRequest.current?.abort();
    const controller = new AbortController(); productListRequest.current = controller;
    setProductsLoading(true);
    setProductsError('');
    try {
      const { data, meta } = await adminGet(`/products${qs({ page, limit: 100, ...filters })}`, { signal: controller.signal });
      if (productListRequest.current !== controller || controller.signal.aborted) return;
      setProducts((data || []).map(productView));
      setProductsPagination(meta || { page, limit: 100, total: (data || []).length, pages: 1 });
    } catch (err) {
      if (productListRequest.current !== controller || controller.signal.aborted) return;
      setProductsError(err.message);
      setProducts([]);
      setProductsPagination({ page, limit: 100, total: 0, pages: 0 });
    } finally {
      if (productListRequest.current === controller && !controller.signal.aborted) setProductsLoading(false);
    }
  }, []);

  /**
   * Restore a listing that was taken down.
   *
   * Not an approval queue: products go live the moment a seller publishes them,
   * by deliberate decision. This exists to undo a takedown.
   */
  const restoreProduct = async (id, { pending = false } = {}) => {
    // The same endpoint approves a new listing waiting for review and restores a taken-down one; say which.
    const prompt = pending
      ? { title: 'Approve this listing?', message: `Approve this listing (reference ${id})? It goes live for customers straight away.`, confirmLabel: 'Approve listing' }
      : { title: 'Restore this product?', message: `Confirm restore this product (reference ${id})? Existing server validation still applies.`, confirmLabel: 'Restore this product' };
    return ui.perform(prompt, async () => {
    try {
      const { message } = await adminPatch(`/products/${id}/approve`);
      triggerToast(message || (pending ? 'Listing approved and live.' : 'Product is live again.'));
      addLog(pending ? `Product ${id} approved.` : `Product ${id} restored to live.`);
      setSelectedProduct(null);
      setProductRevision(value => value + 1); await fetchAdminProducts(productFilters);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }

    });
  };

  /** Take a listing off the storefront. The seller is shown the reason. */
  const takeDownProduct = async (id, reason, { pending = false } = {}) => {
    const operation = async (finalReason) => {
    try {
      const { message } = await adminPatch(`/products/${id}/reject`, { reason: finalReason });
      triggerToast(message || (pending ? 'Listing rejected. The seller can see why.' : 'Product taken down.'));
      addLog(pending ? `Product ${id} rejected: ${finalReason}` : `Product ${id} taken down: ${finalReason}`);
      setSelectedProduct(null);
      setProductRevision(value => value + 1); await fetchAdminProducts(productFilters);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }

};
    const words = pending
      ? { title: 'Reject this listing?', ask: 'Why is this listing being rejected? (the seller will see this)', confirm: 'Reject listing' }
      : { title: 'Take down this listing?', ask: 'Why is this listing being taken down? (the seller will see this)', confirm: 'Take down listing' };
    if (reason) return ui.perform({title:words.title,message:words.ask + ' Reference: ' + id,destructive:true,confirmLabel:words.confirm}, () => operation(reason));
    return ui.collect(words.ask + ' Reference: ' + id, {title:words.title,confirmLabel:words.confirm,destructive:true,required:true,action:operation});};

  const toggleProductFeatured = async (id, isFeatured) => {
    try {
      const { message } = await adminPatch(`/products/${id}/feature`, { isFeatured });
      triggerToast(message || 'Updated.');
      setProductRevision(value => value + 1); await fetchAdminProducts(productFilters);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }
  };

  const [deleteDialog, setDeleteDialog] = useState(null);
  const openDeleteDialog = useCallback((config) => setDeleteDialog(config), []);

  const removeProduct = (id, label) => new Promise((resolve) => {
    openDeleteDialog({
      recordType: 'product',
      recordId: id,
      recordLabel: label || `Product ${id}`,
      moduleKey: 'products',
      onDirectDelete: async (payload) => {
        const { message } = await adminDelete(`/products/${id}`, payload);
        triggerToast(message || 'Product deleted from the catalogue.');
        addLog(`Product ${id} deleted from the catalogue.`);
        setSelectedProduct(null);
        setProductRevision(value => value + 1); await fetchAdminProducts(productFilters);
        resolve(true);
      },
      onRequested: () => { setProductRevision(value => value + 1); resolve(false); },
      onCancel: () => resolve(false),
    });
  });
  // 3. PAYOUTS STATE
  // Seller payouts: no backend endpoint yet (Day 3). Empty, not fabricated.
  const [payouts, setPayouts] = useState([]);

  const processPayout = (id) => {
    return ui.perform({title:'Approve this payout?',message:`Confirm approve this payout (reference ${id})? Existing server validation still applies.`,confirmLabel:'Approve this payout'}, async () => {
    setPayouts(prev => prev.map(p => p.id === id ? { ...p, status: 'Approved' } : p));
    const pay = payouts.find(p => p.id === id);
    triggerToast(`Payout of ₹${pay?.amount.toLocaleString('en-IN')} approved for ${pay?.sellerName}.`);
    addLog(`Bank transfer of ₹${pay?.amount} processed to ${pay?.sellerName}.`);
    setSelectedPayout(null);

    });
  };

  // Rider payouts — live from GET /api/admin/rider-payouts. `earnings.pending`/
  // `earnings.paid` on DeliveryPartner are the platform's real running ledger
  // (incremented on every delivered trip), not a number computed just for
  // this screen.
  const [riderPayouts, setRiderPayouts] = useState([]);
  const [riderPayoutsLoading, setRiderPayoutsLoading] = useState(false);
  const [riderPayoutsError, setRiderPayoutsError] = useState('');

  const fetchRiderPayouts = useCallback(async (search = '') => {
    setRiderPayoutsLoading(true);
    setRiderPayoutsError('');
    try {
      const { data } = await adminGet(`/rider-payouts${qs({ search, limit: 100 })}`);
      setRiderPayouts(data || []);
    } catch (err) {
      setRiderPayoutsError(err.message);
      setRiderPayouts([]);
    } finally {
      setRiderPayoutsLoading(false);
    }
  }, []);

  const settleRiderPayout = async (id, name, amount) => {
    return ui.perform({title:'Settle this rider payout?',message:`Confirm settle this rider payout (reference ${id})? Existing server validation still applies.`,confirmLabel:'Settle this rider payout'}, async () => {
    try {
      const { message } = await adminPatch(`/rider-payouts/${id}/settle`);
      triggerToast(message || `Payout of ₹${amount} settled for ${name}.`);
      addLog(`Rider payout of ₹${amount} settled for ${name}.`);
      await fetchRiderPayouts();
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }

    });
  };

  // 4. SUPPORT TICKETS STATE — live from GET /api/admin/tickets
  const [tickets, setTickets] = useState([]);
  const [ticketsPagination, setTicketsPagination] = useState({ page: 1, limit: 100, total: 0, pages: 0 });
  const ticketListPage = useRef(1);
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [ticketsError, setTicketsError] = useState('');
  const [ticketCategoryFilter, setTicketCategoryFilter] = useState('All');
  const [ticketRoleFilter, setTicketRoleFilter] = useState('All');

  // Full detail (ticket + conversation incl. internal notes) for whichever
  // ticket is open — separate from the lightweight list-row shape above.
  const [ticketDetail, setTicketDetail] = useState(null);
  const [ticketMessages, setTicketMessages] = useState([]);
  const [ticketDetailLoading, setTicketDetailLoading] = useState(false);

  const mapTicketRow = (t) => ({
    id: t._id,
    ticketNumber: t.ticketNumber || t._id,
    userName: t.userName || t.userId?.name || 'Anonymous',
    userEmail: t.userEmail || t.userId?.email || '',
    requesterRole: t.requesterRole || t.userId?.role || 'customer',
    category: t.category || 'General',
    subject: t.subject || t.description?.slice(0, 50) || 'Support Request',
    desc: t.description || t.desc || '',
    status: t.status,
    reply: t.reply || '',
    assignedAdmin: t.assignedAdmin || null,
    date: t.createdAt ? formatDate(t.createdAt) : '—',
    raw: t,
  });

  const fetchTickets = useCallback(async (status = 'all', search = '', category = 'all', requesterRole = 'all', page = ticketListPage.current) => {
    ticketListPage.current = page;
    setTicketsLoading(true);
    setTicketsError('');
    try {
      const { data, meta } = await adminGet(`/tickets${qs({ status, search, category, requesterRole, page, limit: 100 })}`);
      setTickets((data || []).map(mapTicketRow));
      setTicketsPagination(meta || { page, limit: 100, total: (data || []).length, pages: 1 });
    } catch (err) {
      setTicketsError(err.message);
      setTickets([]);
      setTicketsPagination({ page, limit: 100, total: 0, pages: 0 });
    } finally {
      setTicketsLoading(false);
    }
  }, []);

  const openTicketDetail = async (ticketRow) => {
    setSelectedTicket(ticketRow);
    setTicketDetail(null);
    setTicketMessages([]);
    setTicketDetailLoading(true);
    try {
      const { data } = await adminGet(`/tickets/${ticketRow.id}`);
      // relatedChats: live chats linked to this ticket (shown as pills in TicketsTab).
      setTicketDetail(data.ticket ? { ...data.ticket, relatedChats: data.relatedChats || [] } : data.ticket);
      setTicketMessages(data.messages || []);
      if (data?.ticket) {
        setSelectedTicket(mapTicketRow(data.ticket));
      }
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    } finally {
      setTicketDetailLoading(false);
    }
  };

  const refreshTicketDetail = async (id) => {
    const { data } = await adminGet(`/tickets/${id}`);
    setTicketDetail(data.ticket);
    setTicketMessages(data.messages || []);
    if (data?.ticket) {
      setSelectedTicket(mapTicketRow(data.ticket));
    }
    await fetchTickets(filterStatus === 'All' ? 'all' : filterStatus, searchQuery, ticketCategoryFilter === 'All' ? 'all' : ticketCategoryFilter, ticketRoleFilter === 'All' ? 'all' : ticketRoleFilter);
  };

  const replyToTicket = async (id, message) => {
    try {
      await adminPost(`/tickets/${id}/messages`, { message });
      setTicketReply('');
      // Auto-close modal after reply sent (Bug #203)
      setSelectedTicket(null);
      triggerToast('Reply sent successfully.');
      await fetchTickets(filterStatus === 'All' ? 'all' : filterStatus, searchQuery, ticketCategoryFilter === 'All' ? 'all' : ticketCategoryFilter, ticketRoleFilter === 'All' ? 'all' : ticketRoleFilter);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }
  };

  const addInternalNote = async (id, message) => {
    try {
      await adminPost(`/tickets/${id}/notes`, { message });
      await refreshTicketDetail(id);
      triggerToast('Internal note added.');
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }
  };

  const assignTicketToSelf = async (id) => {
    try {
      await adminPatch(`/tickets/${id}/assign`, {});
      addLog(`Support ticket ${id} assigned.`);
      await refreshTicketDetail(id);
      triggerToast('Ticket assigned to you.');
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }
  };

  const changeTicketStatus = async (id, status) => {
    try {
      await adminPatch(`/tickets/${id}/status`, { status });
      addLog(`Support ticket ${id} status changed to ${status}.`);
      await refreshTicketDetail(id);
      triggerToast(`Status updated to ${status.replace(/_/g, ' ')}.`);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }
  };

  const resolveTicket = async (id, reply) => {
    try {
      await adminPatch(`/tickets/${id}/resolve`, { reply });
      triggerToast(`Ticket has been marked RESOLVED.`);
      addLog(`Support ticket ${id} resolved: "${(reply || '').slice(0, 20)}..."`);
      setSelectedTicket(null);
      setTicketReply('');
      // Same filters as the list on screen (page comes from ticketListPage), not an unfiltered page 1.
      await fetchTickets(filterStatus === 'All' ? 'all' : filterStatus, searchQuery, ticketCategoryFilter === 'All' ? 'all' : ticketCategoryFilter, ticketRoleFilter === 'All' ? 'all' : ticketRoleFilter);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }
  };

  // 5. USERS STATE — live from GET /api/admin/users
  const [users, setUsers] = useState([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersError, setUsersError] = useState('');

  const [usersPagination, setUsersPagination] = useState({ page: 1, limit: 20, total: 0, totalPages: 1 });

  // The query the Consumer Users list last loaded, so a refresh after an action keeps its filters and page.
  const lastUsersQuery = useRef([]);
  const fetchUsers = useCallback(async (search = '', status = 'all', state = '', district = '', page = 1) => {
    lastUsersQuery.current = [search, status, state, district, page];
    setUsersLoading(true);
    setUsersError('');
    try {
      // Bug #198/199: add role=customer to exclude delivery partners & sellers from user list
      // Bug #200: support server-side pagination
      const { data, meta } = await adminGet(`/users${qs({ search, status, state, district, role: 'customer', page, limit: 20 })}`);
      setUsers((data || []).map((u) => ({
        id: u._id,
        accountId: u._id,          // Bug #197: expose accountId = _id
        name: u.name || 'Anonymous User',
        phone: u.phone || '',
        email: u.email || '',
        kycStatus: u.isActive ? 'Verified' : 'Pending',
        date: u.createdAt ? formatDate(u.createdAt) : '—',
        isActive: u.isActive,
        raw: u
      })));
      const m = meta || {};
      setUsersPagination({
        page: m.page || page,
        limit: m.limit || 20,
        total: m.total || (data || []).length,
        totalPages: m.pages || m.totalPages || 1,
      });
    } catch (err) {
      setUsersError(err.message);
      setUsers([]);
    } finally {
      setUsersLoading(false);
    }
  }, []);

  // State/District filter options for the Consumer Users directory — only
  // the (state, district) combinations that actually have a registered
  // user, computed server-side from everyone's DEFAULT address.
  const [consumerLocations, setConsumerLocations] = useState({ states: [], districtsByState: {}, stateCounts: {} });

  const fetchConsumerLocations = useCallback(async () => {
    try {
      const { data } = await adminGet('/consumers/locations');
      setConsumerLocations(data || { states: [], districtsByState: {}, stateCounts: {} });
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }
  }, []);

  const approveUserKyc = async (id) => {
    return ui.perform({title:'Approve this customer KYC?',message:`Confirm approve this customer kyc (reference ${id})? Existing server validation still applies.`,confirmLabel:'Approve this customer KYC'}, async () => {
    try {
      await adminPatch(`/users/${id}/status`, { isActive: true });
      triggerToast('User KYC status approved.');
      addLog(`User ${id} KYC approved.`);
      await fetchUsers(...lastUsersQuery.current);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }

    });
  };

  const removeCustomerAccount = (id, label) => new Promise((resolve) => {
    openDeleteDialog({
      recordType: 'user',
      recordId: id,
      recordLabel: label || `Customer ${id}`,
      moduleKey: 'customers',
      onDirectDelete: async (payload) => {
        const { data, message } = await adminDelete(`/users/${id}`, payload);
        triggerToast(message || (data?.action === 'deleted' ? 'Customer permanently deleted.' : 'Customer deactivated; history was preserved.'));
        await fetchUsers(...lastUsersQuery.current);
        resolve({ ok: true, action: data?.action });
      },
      onRequested: () => resolve({ ok: false, requested: true }),
      onCancel: () => resolve({ ok: false }),
    });
  });

  const removeSellerAccount = (id, label) => new Promise((resolve) => {
    openDeleteDialog({
      recordType: 'seller',
      recordId: id,
      recordLabel: label || `Seller ${id}`,
      moduleKey: 'sellers',
      onDirectDelete: async (payload) => {
        const { data, message } = await adminDelete(`/sellers/${id}`, payload);
        triggerToast(message || (data?.action === 'deleted' ? 'Seller permanently deleted.' : 'Seller deactivated; history was preserved.'));
        setSellerDetail(null);
        await Promise.all([fetchSellers(sellerStatusFilter), fetchSellerCounts()]);
        resolve({ ok: true, action: data?.action });
      },
      onRequested: () => resolve({ ok: false, requested: true }),
      onCancel: () => resolve({ ok: false }),
    });
  });

  const removeDeliveryAccount = (id, label) => new Promise((resolve) => {
    openDeleteDialog({
      recordType: 'delivery_partner',
      recordId: id,
      recordLabel: label || `Delivery partner ${id}`,
      moduleKey: 'delivery',
      onDirectDelete: async (payload) => {
        const { data, message } = await adminDelete(`/delivery-partners/${id}`, payload);
        triggerToast(message || (data?.action === 'deleted' ? 'Delivery partner permanently deleted.' : 'Delivery partner deactivated; history was preserved.'));
        setRiderDetail(null);
        await Promise.all([refreshRiders(), fetchRiderCounts()]);
        resolve({ ok: true, action: data?.action });
      },
      onRequested: () => resolve({ ok: false, requested: true }),
      onCancel: () => resolve({ ok: false }),
    });
  });

  // Consumer directory summary counts — total/active/inactive/blocked buyers,
  // plus new-signup counts. Powers both the Consumer Users header chips and
  // the Consumer Users -> Dashboard tab's stat cards.
  const [consumerStats, setConsumerStats] = useState({
    total: 0, active: 0, inactive: 0, blocked: 0, newLast7Days: 0, newLast30Days: 0,
  });

  const fetchConsumerStats = useCallback(async () => {
    try {
      const { data } = await adminGet('/consumers/stats');
      setConsumerStats(data || { total: 0, active: 0, inactive: 0, blocked: 0, newLast7Days: 0, newLast30Days: 0 });
    } catch {
      /* summary counts are non-critical */
    }
  }, []);

  // This calendar month's order activity across both channels — the
  // Dashboard tab's "Orders This Month" card.
  const [consumerOrdersSummary, setConsumerOrdersSummary] = useState({ totalOrders: 0, totalRevenue: 0, byChannel: {} });

  const fetchConsumerOrdersSummary = useCallback(async () => {
    try {
      const { data } = await adminGet('/consumers/orders-summary');
      setConsumerOrdersSummary(data || { totalOrders: 0, totalRevenue: 0, byChannel: {} });
    } catch {
      /* non-critical */
    }
  }, []);

  // Buyer-account activity feed (wallet events + profile/address updates).
  const [activityLogs, setActivityLogs] = useState([]);
  const [activityLogsLoading, setActivityLogsLoading] = useState(false);

  const fetchCustomerActivityLog = useCallback(async ({ state, district, search, action, limit = 100 } = {}) => {
    setActivityLogsLoading(true);
    try {
      const { data } = await adminGet(`/consumers/activity-log${qs({ state, district, search, action, limit })}`);
      setActivityLogs(data || []);
    } catch {
      setActivityLogs([]);
    } finally {
      setActivityLogsLoading(false);
    }
  }, []);

  // Order history — one buyer's (pass userId) or a whole channel's (pass type).
  const [customerOrders, setCustomerOrders] = useState([]);
  const [customerOrdersLoading, setCustomerOrdersLoading] = useState(false);
  const [customerOrdersError, setCustomerOrdersError] = useState('');
  const customerOrdersRequest = useRef(0);
  const [customerOrdersMeta, setCustomerOrdersMeta] = useState({ page: 1, limit: 20, total: 0, pages: 0 });

  /**
   * `type` is now OPTIONAL — omitting it (and `userId`) returns every order
   * ever placed, across BOTH channels, paginated. Previously the backend
   * refused that combination outright, which is why the old "Orders" tab
   * under Consumer Users silently hardcoded `type: 'ecommerce'` and never
   * showed a single Quick Commerce order.
   */
  const fetchCustomerOrders = useCallback(async ({ userId, type, salesChannel, status, search, page = 1, limit = 20 } = {}) => {
    const request = ++customerOrdersRequest.current;
    setCustomerOrdersLoading(true);
    setCustomerOrdersError('');
    try {
      const { data, meta } = await adminGet(`/consumers/orders${qs({ userId, type, salesChannel, status, search, page, limit })}`);
      if (request !== customerOrdersRequest.current) return;
      setCustomerOrders(data || []);
      setCustomerOrdersMeta(meta || { page: 1, limit, total: 0, pages: 0 });
    } catch (error) {
      if (request !== customerOrdersRequest.current) return;
      setCustomerOrdersError(error.message || 'Could not load orders. Please retry.');
      setCustomerOrders([]);
      setCustomerOrdersMeta({ page: 1, limit, total: 0, pages: 0 });
    } finally {
      if (request === customerOrdersRequest.current) setCustomerOrdersLoading(false);
    }
  }, []);

  // Flattened product reviews, for moderation.
  const [reviewsList, setReviewsList] = useState([]);
  const [reviewsLoading, setReviewsLoading] = useState(false);
  const [reviewsError, setReviewsError] = useState('');
  const [reviewsMeta, setReviewsMeta] = useState({ page: 1, limit: 20, total: 0, pages: 1 });

  // Which moderation queue is on screen — remembered so an approve/reject
  // refreshes the same filter the admin was looking at, not the whole list.
  const [reviewStatusFilter, setReviewStatusFilter] = useState('pending');

  const fetchCustomerReviews = useCallback(async (search = '', status = 'pending', page = 1, rating = 'All') => {
    setReviewsLoading(true);
    setReviewsError('');
    try {
      const { data, meta } = await adminGet(`/consumers/reviews${qs({ search, status, page, limit: 20, rating: rating && rating !== 'All' ? rating : undefined })}`);
      setReviewsList((data || []).map((r) => ({
        id: r.reviewId,
        userName: r.userName || 'Anonymous',
        itemRated: r.productName,
        comment: r.comment || '',
        rating: r.rating,
        status: r.status || 'pending',
        rejectionReason: r.rejectionReason || '',
        date: r.createdAt ? formatDate(r.createdAt) : '—',
        raw: r,
      })));
      const total = Number(meta?.total ?? (data || []).length);
      const limit = Number(meta?.limit ?? 20);
      setReviewsMeta({ page: Number(meta?.page ?? page), limit, total, pages: Math.max(1, Number(meta?.pages ?? meta?.totalPages ?? Math.ceil(total / limit))) });
    } catch (err) {
      setReviewsError(err.message);
      setReviewsList([]);
      setReviewsMeta({ page: 1, limit: 20, total: 0, pages: 1 });
    } finally {
      setReviewsLoading(false);
    }
  }, []);

  /**
   * Approve or reject a review. The server re-derives the product's star
   * rating from its approved reviews, so nothing about the score is decided
   * here.
   */
  const updateCustomerReviewStatus = async (id, status, rejectionReason) => {
    try {
      await adminPatch(`/consumers/reviews/${id}/status`, { status, rejectionReason });
      triggerToast(status === 'approved' ? 'Review approved and published.' : `Review ${status}.`);
      addLog(`Review ${id} ${status} by admin.`);
      await fetchCustomerReviews(searchQuery, reviewStatusFilter);
      return { ok: true };
    } catch (err) {
      triggerToast(err.message, {type:'error'});
      return { ok: false };
    }
  };

  const deleteCustomerReview = (id, label) => openDeleteDialog({
    recordType: 'review',
    recordId: id,
    recordLabel: label || `Review ${id}`,
    moduleKey: 'customers',
    onDirectDelete: async (payload) => {
      await adminDelete(`/consumers/reviews/${id}`, payload);
      triggerToast('Review removed.');
      addLog(`Review ${id} removed by admin.`);
      await fetchCustomerReviews(searchQuery, reviewStatusFilter);
    },
  });

  // Vendor ecosystem health — General Vendors › Dashboard.
  const [vendorDashboard, setVendorDashboard] = useState(null);
  const [vendorDashboardLoading, setVendorDashboardLoading] = useState(false);
  const [vendorDashboardError, setVendorDashboardError] = useState('');

  const fetchVendorDashboard = useCallback(async (days = 30) => {
    setVendorDashboardLoading(true);
    setVendorDashboardError('');
    try {
      const { data } = await adminGet(`/vendor-dashboard${qs({ days })}`);
      setVendorDashboard(data || null);
    } catch (err) {
      setVendorDashboardError(err.message);
      setVendorDashboard(null);
    } finally {
      setVendorDashboardLoading(false);
    }
  }, []);

  // ==========================================================================
  // 7. DELIVERY PARTNERS — live data from GET /api/admin/delivery-partners
  //    Mock data removed; this section is fully wired to the backend.
  // ==========================================================================
  // Remembers which fleet tab is open so a refresh lands on the same list.
  const [riderStatusFilter, setRiderStatusFilter] = useState('all');

  const [riders, setRiders] = useState([]);
  const [ridersPagination, setRidersPagination] = useState({ page: 1, limit: 100, total: 0, pages: 0 });
  const [ridersLoading, setRidersLoading] = useState(false);
  const [ridersError, setRidersError] = useState('');
  const [riderCounts, setRiderCounts] = useState({ pending: 0, approved: 0 });

  const [riderDetail, setRiderDetail] = useState(null);
  const [riderDetailLoading, setRiderDetailLoading] = useState(false);

  // State/city options for the fleet filters, served alongside the list.
  const [riderFilterOptions, setRiderFilterOptions] = useState({ states: [], cities: [] });

  /**
   * The arguments the list was last loaded with, so the Refresh button and
   * any approve/suspend can reload the exact view the admin is looking at
   * rather than resetting them to an unfiltered list.
   */
  const riderQuery = useRef({ status: 'all', search: '', state: '', city: '', page: 1 });

  const fetchRiders = useCallback(async (status = 'all', search = '', { state = '', city = '', page = riderQuery.current.page } = {}) => {
    riderQuery.current = { status, search, state, city, page };
    setRidersLoading(true);
    setRidersError('');
    try {
      const { data, meta } = await adminGet(`/delivery-partners${qs({ status, search, state, city, page, limit: 100 })}`);
      setRiders(data || []);
      setRidersPagination(meta || { page, limit: 100, total: (data || []).length, pages: 1 });
      if (meta?.filters) setRiderFilterOptions(meta.filters);
    } catch (err) {
      setRidersError(err.message);
      setRiders([]);
      setRidersPagination({ page, limit: 100, total: 0, pages: 0 });
    } finally {
      setRidersLoading(false);
    }
  }, []);

  /** Reload the current view — what the Refresh button calls. */
  const refreshRiders = useCallback(() => {
    const { status, search, state, city, page } = riderQuery.current;
    return fetchRiders(status, search, { state, city, page });
  }, [fetchRiders]);

  /**
   * Fleet totals for the dashboard.
   *
   * Note `fleet` counts approved riders only — people who could actually be sent
   * out. Half-finished registrations are reported separately as `incomplete`
   * rather than being folded in to make the number look bigger.
   */
  const [fleetStats, setFleetStats] = useState(null);

  const fetchFleetStats = useCallback(async () => {
    try {
      const { data } = await adminGet('/delivery-partners/stats');
      setFleetStats(data);
    } catch {
      setFleetStats(null);
    }
  }, []);

  const fetchRiderCounts = useCallback(async () => {
    try {
      const { data } = await adminGet('/dashboard/pending-counts');
      setRiderCounts(data.delivery || { pending: 0, approved: 0 });
    } catch {
      /* badge counts are non-critical */
    }
  }, []);

  /** The full application: licence, Aadhaar, base location, zones, bank, documents. */
  const fetchRiderDetail = useCallback(async (id) => {
    setRiderDetailLoading(true);
    setRiderDetail(null);
    try {
      const { data } = await adminGet(`/delivery-partners/${id}`);
      setRiderDetail(data);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    } finally {
      setRiderDetailLoading(false);
    }
  }, []);

  const approveRider = async (id) => {
    return ui.perform({title:'Approve this delivery partner?',message:`Confirm approve this delivery partner (reference ${id})? Existing server validation still applies.`,confirmLabel:'Approve this delivery partner'}, async () => {
    try {
      const { message } = await adminPatch(`/delivery-partners/${id}/approve`);
      triggerToast(message || 'Delivery partner approved.');
      addLog(`Delivery partner ${id} approved.`);
      setRiderDetail(null);
      await Promise.all([refreshRiders(), fetchRiderCounts()]);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }

    });
  };

  const rejectRider = async (id, reason) => {
    // The rider is shown this text, so it cannot be blank.
    const operation = async (finalReason) => {
    try {
      const { message } = await adminPatch(`/delivery-partners/${id}/reject`, { reason: finalReason });
      triggerToast(message || 'Delivery partner rejected.');
      addLog(`Delivery partner ${id} rejected: ${finalReason}`);
      setRiderDetail(null);
      await Promise.all([refreshRiders(), fetchRiderCounts()]);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }

};
    if (reason) return ui.perform({title:"Reject delivery partner?",message:"Reason for rejection (the rider will see this):" + ' Reference: ' + id,destructive:true,confirmLabel:"Reject partner"}, () => operation(reason));
    return ui.collect("Reason for rejection (the rider will see this):" + ' Reference: ' + id, {title:"Reject delivery partner?",confirmLabel:"Reject partner",destructive:true,required:true,action:operation});};

  // Completed/failed trips — Delivery Fleet › Completed Deliveries.
  const [deliveryHistory, setDeliveryHistory] = useState([]);
  const [deliveryHistoryLoading, setDeliveryHistoryLoading] = useState(false);
  const [deliveryHistoryError, setDeliveryHistoryError] = useState('');

  const fetchDeliveryHistory = useCallback(async (search = '') => {
    setDeliveryHistoryLoading(true);
    setDeliveryHistoryError('');
    try {
      const { data } = await adminGet(`/delivery-history${qs({ search, limit: 100 })}`);
      setDeliveryHistory(data || []);
    } catch (err) {
      setDeliveryHistoryError(err.message);
      setDeliveryHistory([]);
    } finally {
      setDeliveryHistoryLoading(false);
    }
  }, []);

  // Fleet SLA scorecard — Delivery Fleet › Delivery Performance.
  const [deliveryPerformance, setDeliveryPerformance] = useState(null);
  const [deliveryPerformanceLoading, setDeliveryPerformanceLoading] = useState(false);
  const [deliveryPerformanceError, setDeliveryPerformanceError] = useState('');

  const fetchDeliveryPerformance = useCallback(async (days = 30) => {
    setDeliveryPerformanceLoading(true);
    setDeliveryPerformanceError('');
    try {
      const { data } = await adminGet(`/delivery-performance${qs({ days })}`);
      setDeliveryPerformance(data || null);
    } catch (err) {
      setDeliveryPerformanceError(err.message);
      setDeliveryPerformance(null);
    } finally {
      setDeliveryPerformanceLoading(false);
    }
  }, []);

  // Serviceable pincode coverage — Delivery Fleet › Delivery Hub Zones.
  const [deliveryZones, setDeliveryZones] = useState(null);
  const [deliveryZonesLoading, setDeliveryZonesLoading] = useState(false);
  const [deliveryZonesError, setDeliveryZonesError] = useState('');

  const fetchDeliveryZones = useCallback(async ({ state, city, search, status } = {}) => {
    setDeliveryZonesLoading(true);
    setDeliveryZonesError('');
    try {
      const { data } = await adminGet(`/delivery-zones${qs({ state, city, search, status })}`);
      setDeliveryZones(data || null);
    } catch (err) {
      setDeliveryZonesError(err.message);
      setDeliveryZones(null);
    } finally {
      setDeliveryZonesLoading(false);
    }
  }, []);

  const suspendRider = async (id, reason) => {
    const operation = async (finalReason) => {
    try {
      const { message } = await adminPatch(`/delivery-partners/${id}/suspend`, { reason: finalReason });
      triggerToast(message || 'Delivery partner suspended.');
      addLog(`Delivery partner ${id} suspended: ${finalReason}`);
      setRiderDetail(null);
      await Promise.all([refreshRiders(), fetchRiderCounts()]);
    } catch (err) {
      triggerToast(err.message, {type:'error'});
    }

};
    if (reason) return ui.perform('Reason for suspension:', () => operation(reason));
    return ui.collect("Reason for suspension:" + ' Reference: ' + id, {title:"Suspend account?",confirmLabel:"Suspend account",destructive:true,required:true,action:operation});};

 
  // 10. MORNING DISPATCH ROSTERS STATE — Mock rosters removed
  const [morningRosters, setMorningRosters] = useState([]);
 
  const dispatchRoster = (id) => {
    setMorningRosters(prev => prev.map(r => {
      if (r.id === id) {
        const time = formatTime12h(new Date());
        triggerToast(`Roster #${r.id} successfully DISPATCHED.`);
        addLog(`Morning delivery roster #${r.id} dispatched at ${time}.`);
        return { ...r, status: 'Dispatched', dispatchTime: time, slaStatus: 'On Time' };
      }
      return r;
    }));
  };

  return (
    <AdminContext.Provider value={{
      activeTab: activeTabInternal,
      setActiveTab,
      toastMessage,
      triggerToast,
      searchQuery,
      setSearchQuery,
      adminSearchRequest,
      setAdminSearchRequest,
      filterStatus,
      setFilterStatus,
      logs,
      sellers,
      sellersLoading,
      sellersError,
      sellerPagination,
      sellerCounts,
      sellerDetail,
      sellerDetailLoading,
      sellerStatusFilter,
      setSellerStatusFilter,
      fetchSellers,
      fetchSellerCounts,
      fetchSellerDetail,
      setSellerDetail,
      approveSeller,
      rejectSeller,
      suspendSeller,
      setSellerRadius,
      setSellerQuickRadius,
      setSellerWholesaleStatus,
        setSellerThirdPartyFulfillment,
      fetchRadiusSettings,
      setRadiusSettings,
      products,
      productsLoading,
      productsError,
      productsPagination,
      productFilters,
      setProductFilters,
      fetchAdminProducts,
      restoreProduct,
      takeDownProduct,
      toggleProductFeatured,
      removeProduct,
      payouts,
      processPayout,
      riderPayouts,
      riderPayoutsLoading,
      riderPayoutsError,
      fetchRiderPayouts,
      settleRiderPayout,
      tickets,
      ticketsLoading,
      ticketsError,
      ticketsPagination,
      ticketCategoryFilter, setTicketCategoryFilter,
      ticketRoleFilter, setTicketRoleFilter,
      ticketDetail, ticketMessages, ticketDetailLoading,
      fetchTickets,
      openTicketDetail,
      replyToTicket,
      addInternalNote,
      assignTicketToSelf,
      changeTicketStatus,
      resolveTicket,

      // Platform Overview dashboard
      dashboardOverview,
      dashboardOverviewLoading,
      dashboardOverviewError, dashboardFinance, dashboardFinanceError,
      fetchDashboardOverview,

      // Users
      users,
      usersLoading,
      usersError,
      usersPagination,
      fetchUsers,
      approveUserKyc,
      removeCustomerAccount,
      removeSellerAccount,
      removeDeliveryAccount,
      consumerLocations,
      fetchConsumerLocations,
      consumerStats,
      fetchConsumerStats,
      consumerOrdersSummary,
      fetchConsumerOrdersSummary,
      activityLogs,
      activityLogsLoading,
      fetchCustomerActivityLog,
      customerOrders,
      customerOrdersLoading,
      customerOrdersError,
      customerOrdersMeta,
      fetchCustomerOrders,
      reviewsList,
      reviewsLoading,
      reviewsError,
      reviewsMeta,
      reviewStatusFilter,
      setReviewStatusFilter,
      fetchCustomerReviews,
      updateCustomerReviewStatus,
      deleteCustomerReview,
      // Delivery
      riders,
      ridersLoading,
      ridersError,
      ridersPagination,
      riderCounts,
      fleetStats,
      fetchFleetStats,
      riderStatusFilter,
      setRiderStatusFilter,
      fetchRiders,
      refreshRiders,
      riderFilterOptions,
      fetchRiderCounts,
      riderDetail,
      riderDetailLoading,
      fetchRiderDetail,
      setDeliveryPartnerRadius,
      setRiderDetail,
      approveRider,
      rejectRider,
      suspendRider,
      morningRosters,
      dispatchRoster,
      deliveryHistory,
      deliveryHistoryLoading,
      deliveryHistoryError,
      fetchDeliveryHistory,
      deliveryPerformance,
      deliveryPerformanceLoading,
      deliveryPerformanceError,
      vendorDashboard,
      vendorDashboardLoading,
      vendorDashboardError,
      fetchVendorDashboard,

      fetchDeliveryPerformance,
      deliveryZones,
      deliveryZonesLoading,
      deliveryZonesError,
      fetchDeliveryZones,

      // Modal selection wrappers
      selectedSeller,
      setSelectedSeller,
      selectedProduct, productRoute, productRevision, openAdminProduct, closeAdminProduct,
      setSelectedProduct,
      selectedPayout,
      setSelectedPayout,
      adminNotifications, adminUnreadCount, adminNotifLoading, adminNotifError,
      fetchAdminNotifications, fetchAdminUnreadCount, markAdminNotificationRead, markAllAdminNotificationsRead,
      selectedTicket,
      setSelectedTicket,
      ticketReply,
      setTicketReply,
      openDeleteDialog,
    }}>
      {children}
      <DeleteRequestModal
        open={Boolean(deleteDialog)}
        recordType={deleteDialog?.recordType}
        recordId={deleteDialog?.recordId}
        recordLabel={deleteDialog?.recordLabel}
        moduleKey={deleteDialog?.moduleKey}
        onDirectDelete={deleteDialog?.onDirectDelete}
        onRequested={deleteDialog?.onRequested}
        onClose={() => { deleteDialog?.onCancel?.(); setDeleteDialog(null); }}
      />
    </AdminContext.Provider>
  );
};

export const useAdmin = () => useContext(AdminContext);

export default AdminContext;
