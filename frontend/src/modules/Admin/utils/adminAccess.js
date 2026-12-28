/**
 * RBAC Phase 1 — which admin screens the signed-in account may open. Mirrors the server's module registry
 * (backend/constants/adminPermissions.js); the server checks every request regardless, so this only decides what
 * the sidebar shows and what a typed /admin/<tab> URL renders.
 *
 * access (from GET /api/auth/me): { model: 'owner' | 'legacy' | 'rbac', permissions: string[] }
 *   owner   everything, including Access & Security;
 *   legacy  everything it sees today except Access & Security (unchanged until moved to a role);
 *   rbac    only tabs whose module it can view. Unknown tabs are hidden (deny by default).
 */
const MODULE_TABS = {
  self: ['approvals', 'my-sessions', 'record-assignments', 'audit-log', 'recycle-bin'],
  dashboard: ['overview', 'dashboard', 'funnel-tracking'],
  reports: ['reports'],
  customers: ['users', 'users-all', 'users-active', 'users-inactive', 'users-blocked', 'user-dashboard', 'user-activity', 'user-orders', 'user-reviews', 'vendor-ratings-reviews'],
  customer_wallets: ['user-wallets'],
  support: ['tickets', 'live-chat'],
  advertising: ['advertising'],
  services: ['services', 'gst-assistance'],
  parcels: ['parcel-delivery'],
  sellers: ['sellers', 'vendors-all', 'vendors-pending', 'vendors-approved', 'vendors-rejected', 'vendors-suspended', 'seller-brands', 'vendor-dashboard', 'seller-kyc', 'vendor-performance'],
  products: ['products', 'vendor-products', 'wholesale'],
  catalog: ['categories', 'categories-all', 'categories-header', 'categories-main', 'categories-sub', 'categories-types', 'categories-fields', 'return-policies'],
  inventory_fbb: ['fbb', 'inventory'],
  orders: ['ecom-orders', 'qcom-orders', 'wholesale-orders', 'vendor-orders', 'vendor-order-history', 'courier-tracking'],
  returns: ['returns'],
  delivery: ['delivery-partners', 'delivery-all', 'delivery-pending', 'delivery-active', 'delivery-suspended', 'delivery-dashboard', 'delivery-active-ops',
    'delivery-assignment', 'cancellations', 'seller-cancellations', 'cancellation-rules', 'delivery-tracking', 'delivery-history', 'delivery-performance', 'delivery-zones', 'vehicle-documents'],
  finance: ['finance-center', 'finance-operations', 'app-settings', 'quick-third-party-settings', 'delivery-rates', 'vendor-sales', 'vendor-earnings', 'vendor-payouts',
    'payouts', 'delivery-earnings', 'rider-payouts', 'rider-wallets', 'referrals', 'shipment-exceptions', 'cod-charges'],
  marketing: ['coupons', 'storefront-studio', 'banners', 'campaigns', 'abandoned-carts', 'notifications'],
  content: ['privacy-policy', 'privacy', 'website-details', 'training-videos'],
  settings: ['tip-settings', 'go-to-settings', 'radius-settings', 'helpline-settings'],
};
export const TAB_MODULE = Object.fromEntries(Object.entries(MODULE_TABS).flatMap(([module, tabs]) => tabs.map((tab) => [tab, module])));
const OWNER_ONLY = ['access-security'];

export const DEFAULT_ACCESS = { model: 'legacy', permissions: ['*'] };
const model = (access) => access?.model || 'legacy';

/** Does this account hold a specific `module.action` permission? */
export const canDo = (access, key) => {
  const m = model(access);
  if (m === 'owner') return true;
  const [mod] = String(key || '').split('.');
  if (mod === 'access') return false;
  if (m !== 'rbac') return true;
  if (mod === 'self') return true;
  return Boolean(key) && (access?.permissions || []).includes(key);
};

/** Can this account open the tab? */
export const canOpenTab = (tab, access) => {
  if (model(access) === 'owner') return true;
  if (OWNER_ONLY.includes(tab)) return false;
  if (model(access) !== 'rbac') return true;
  const module = TAB_MODULE[tab] || (String(tab).startsWith('categories-') ? 'catalog' : null);
  if (module === 'self') {
    if (tab === 'record-assignments') return (access.permissions || []).some((p) => p.endsWith('.assign'));
    // Both lists are filtered per module on the server, so anyone who can view one module may open them.
    if (tab === 'audit-log' || tab === 'recycle-bin') return (access.permissions || []).some((p) => p.endsWith('.view') || p === '*');
    return true;
  }
  // Module reports (inside Reports) are filtered per module on the server, so any module viewer may open the tab.
  if (tab === 'reports') return (access.permissions || []).some((p) => p.endsWith('.view'));
  return Boolean(module) && (access.permissions || []).includes(`${module}.view`);
};

/** Where a role account lands when its default tab (the dashboard) is not allowed; null when nothing is.
 *  Reports is a landing page only for finance-report viewers (others open it just for module reports). */
export const firstAllowedTab = (access, order = Object.keys(TAB_MODULE).filter((t) => TAB_MODULE[t] !== 'self')) => order.find((tab) => canOpenTab(tab, access) && (tab !== 'reports' || canDo(access, 'reports.view'))) || null;

/** Sidebar groups with only the links this account may open; empty groups dropped. */
export const visibleNavGroups = (groups, access) => groups
  .map((group) => ({ ...group, links: group.links.filter((link) => canOpenTab(link.id, access)) }))
  .filter((group) => group.links.length);
