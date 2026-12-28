/**
 * Admin permission catalogue and route registry (RBAC Phase 0 — security foundation).
 *
 * Every authenticated API route is declared here, through ordered rules (first match wins):
 *   - an admin permission { module, action }  → admin tokens may reach it (subject to today's checks), or
 *   - `audience: 'user'`                      → customer / seller / rider route; admin tokens are refused.
 * A route that matches no rule is refused for admin tokens (deny by default), and the coverage test
 * (__tests__/api/admin-route-registry.http.test.js) fails the build if any authenticated route is undeclared.
 *
 * PHASE 0 DOES NOT CHANGE WHO MAY DO WHAT INSIDE THE ADMIN PANEL. Admin accounts still pass exactly the checks
 * they pass today ("Legacy Admin" compatibility: superAdmin, role admin / moderator, and the existing
 * permission strings such as manage_finance). The declared permission is used for the audit log, for the
 * legacy-usage report the owner reviews before migrating each account (Phase 1), and as the contract Phase 1
 * enforces. Nothing here grants an account anything new.
 */

export const ADMIN_ACTIONS = ['view', 'create', 'edit', 'delete', 'approve', 'export', 'assign', 'manage'];

/** Modules map to the existing admin panel areas. `owner` is the department that will own it in Phase 1. */
export const ADMIN_MODULES = {
  self:              { label: 'Own account (sign-in, notifications)', owner: null },
  access:            { label: 'Access & Security (staff, sessions, audit)', owner: 'super_admin' },
  dashboard:         { label: 'Dashboard', owner: null },
  reports:           { label: 'Reports', owner: 'finance' },
  customers:         { label: 'Customers', owner: 'customer_support' },
  customer_wallets:  { label: 'Customer wallets', owner: 'finance' },
  sellers:           { label: 'Sellers / Vendors', owner: 'orders' },
  products:          { label: 'Products & Wholesale', owner: 'products' },
  catalog:           { label: 'Categories, fields & return windows', owner: 'products' },
  inventory_fbb:     { label: 'Inventory & FBB warehouse', owner: 'inventory' },
  orders:            { label: 'Orders', owner: 'orders' },
  returns:           { label: 'Returns, refunds & shipment exceptions', owner: 'orders' },
  delivery:          { label: 'Delivery partners, zones & live delivery', owner: 'delivery' },
  parcels:           { label: 'Parcel deliveries', owner: 'delivery' },
  finance:           { label: 'Finance, payouts, ledgers & charges', owner: 'finance' },
  marketing:         { label: 'Banners, campaigns, coupons, storefront & broadcasts', owner: 'marketing' },
  advertising:       { label: 'Advertising', owner: 'marketing' },
  support:           { label: 'Support tickets & live chat', owner: 'customer_support' },
  services:          { label: 'Services, legal & GST assistance', owner: 'customer_support' },
  content:           { label: 'Privacy policy, training videos & media', owner: 'marketing' },
  settings:          { label: 'App, radius, helpline, tip & Go-To settings', owner: 'super_admin' },
};

/* ------------------------------------------------------------------ route rules ------------------------------- */

const VERB = { GET: 'view', POST: 'create', PUT: 'edit', PATCH: 'edit', DELETE: 'delete' };

/** The action a request performs, from its method and path words (export / approve / assign / manage). */
export const actionFor = (method, path) => {
  const p = String(path).toLowerCase();
  if (/(^|\/)(export|download|csv|statement)(\/|$|\?)|\.csv$/.test(p)) return 'export';
  if (method !== 'GET') {
    if (/(^|\/)(assign|assignments|reassign|transfer|claim)(\/|$)/.test(p)) return 'assign';
    if (/(^|\/)(approve|reject|decision|decide|refund|refunds|payout|payouts|settle|cod-settle|verify|confirm|moderate|moderation|post|resolve|accept|suspend|reinstate|block|unblock|activate|deactivate|cancel|takedown)(\/|$)/.test(p)) return 'approve';
    if (/(^|\/)(settings?|config|policy|policies|pilot-sellers|rates|charge-config|thresholds)(\/|$)/.test(p)) return 'manage';
  }
  return VERB[method] || 'view';
};

/**
 * Ordered rules. `match` is a RegExp tested against "/api/…" (no query string). `methods` limits a rule to some
 * methods. `action` overrides the derived action. First match wins, so specific rules come first.
 */
export const ROUTE_RULES = [
  // ---- own account: every signed-in admin ---------------------------------------------------------------------
  { match: /^\/api\/auth\/me$/, module: 'self', action: 'view' },
  { match: /^\/api\/notifications(\/|$)/, module: 'self' },
  { match: /^\/api\/geo\/(reverse|forward|suggest|place)$/, module: 'self', action: 'view' },
  { match: /^\/api\/media\/[^/]+$/, methods: ['GET'], module: 'self', action: 'view' },
  { match: /^\/api\/training\/[^/]+$/, methods: ['GET'], module: 'content', action: 'view' },

  // ---- admin routes outside /api/admin ------------------------------------------------------------------------
  { match: /^\/api\/categories(\/|$)/, module: 'catalog' },
  { match: /^\/api\/banners(\/|$)/, module: 'marketing' },
  { match: /^\/api\/privacy-policy\/admin(\/|$)/, module: 'content' },
  { match: /^\/api\/wallet\/admin(\/|$)/, module: 'customer_wallets' },
  // Product routes that explicitly allow admins (requireRole('seller', 'admin')).
  { match: /^\/api\/products\/bulk\/(template|template-link|upload)$/, module: 'products' },
  { match: /^\/api\/products\/seller\/(delivery-methods|fbb-charges)$/, module: 'products', action: 'view' },
  { match: /^\/api\/products\/[^/]+(\/(channels|stock|stock-history))?$/, methods: ['PUT', 'PATCH', 'DELETE'], module: 'products' },
  { match: /^\/api\/products\/[^/]+\/stock-history$/, methods: ['GET'], module: 'products', action: 'view' },

  // ---- /api/admin ---------------------------------------------------------------------------------------------
  { match: /^\/api\/admin\/access(\/|$)/, module: 'access' },
  { match: /^\/api\/admin\/security(\/|$)/, module: 'self' },
  { match: /^\/api\/admin\/approvals\/config(\/|$)/, module: 'access' },
  { match: /^\/api\/admin\/approvals\/teams(\/|$)/, module: 'access' },
  { match: /^\/api\/admin\/approvals\/monitor(\/|$)/, module: 'reports' },
  { match: /^\/api\/admin\/approvals\/[^/]+\/(override|resolve-review|comments)$/, module: 'self', action: 'approve' },
  { match: /^\/api\/admin\/approvals(\/|$)/, module: 'self' },
  // Exports first so they are recorded as exports; each handler re-checks module permissions itself.
  { match: /^\/api\/admin\/recycle-bin\/export$/, methods: ['GET'], module: 'self', action: 'export' },
  { match: /^\/api\/admin\/audit-logs\/export$/, methods: ['GET'], module: 'self', action: 'export' },
  { match: /^\/api\/admin\/module-reports\/[^/]+\/[^/]+\/export$/, methods: ['GET'], module: 'self', action: 'export' },
  { match: /^\/api\/admin\/module-reports(\/|$)/, methods: ['GET'], module: 'self', action: 'view' },
  // Tax reports: the handlers check finance.view / finance.export (or reports.export) and Super Admin for settings.
  { match: /^\/api\/admin\/tax-reports\/(annual\/export|audit\/export|[^/]+\/export)$/, methods: ['GET'], module: 'self', action: 'export' },
  { match: /^\/api\/admin\/tax-reports\/settings$/, methods: ['PUT'], module: 'self', action: 'manage' },
  // Tax rules, accounts entries and Bulkimart invoices: the service checks finance create / edit / approve / manage
  // (and, for legacy accounts, the manage_finance permission) on every write.
  { match: /^\/api\/admin\/tax-reports\/(rules|entries\/[^/]+)\/[^/]+\/(approve|reject)$/, methods: ['POST'], module: 'self', action: 'approve' },
  { match: /^\/api\/admin\/tax-reports\/(rules|invoices)(\/|$)/, methods: ['POST', 'PATCH'], module: 'self', action: 'manage' },
  { match: /^\/api\/admin\/tax-reports\/entries\/[^/]+$/, methods: ['POST'], module: 'self', action: 'create' },
  { match: /^\/api\/admin\/tax-reports\/entries(\/|$)/, methods: ['POST', 'PATCH', 'DELETE'], module: 'self', action: 'edit' },
  { match: /^\/api\/admin\/tax-reports(\/|$)/, methods: ['GET'], module: 'finance', action: 'view' },
  { match: /^\/api\/admin\/recycle-bin(\/|$)/, module: 'self' },
  { match: /^\/api\/admin\/audit-logs(\/|$)/, module: 'self', action: 'view' },
  { match: /^\/api\/admin\/assignments\/orders(\/|$)/, module: 'orders', methods: ['GET'], action: 'view' },
  { match: /^\/api\/admin\/assignments\/orders(\/|$)/, module: 'orders', methods: ['POST', 'DELETE'], action: 'assign' },
  { match: /^\/api\/admin\/assignments\/customers(\/|$)/, module: 'customers', methods: ['GET'], action: 'view' },
  { match: /^\/api\/admin\/assignments\/customers(\/|$)/, module: 'customers', methods: ['POST', 'DELETE'], action: 'assign' },
  { match: /^\/api\/admin\/assignments\/sellers(\/|$)/, module: 'sellers', methods: ['GET'], action: 'view' },
  { match: /^\/api\/admin\/assignments\/sellers(\/|$)/, module: 'sellers', methods: ['POST', 'DELETE'], action: 'assign' },
  { match: /^\/api\/admin\/assignments\/products(\/|$)/, module: 'products', methods: ['GET'], action: 'view' },
  { match: /^\/api\/admin\/assignments\/products(\/|$)/, module: 'products', methods: ['POST', 'DELETE'], action: 'assign' },
  { match: /^\/api\/admin\/assignments\/inventory_fbb(\/|$)/, module: 'inventory_fbb', methods: ['GET'], action: 'view' },
  { match: /^\/api\/admin\/assignments\/inventory_fbb(\/|$)/, module: 'inventory_fbb', methods: ['POST', 'DELETE'], action: 'assign' },
  { match: /^\/api\/admin\/assignments\/delivery(\/|$)/, module: 'delivery', methods: ['GET'], action: 'view' },
  { match: /^\/api\/admin\/assignments\/delivery(\/|$)/, module: 'delivery', methods: ['POST', 'DELETE'], action: 'assign' },
  { match: /^\/api\/admin\/assignments\/parcels(\/|$)/, module: 'parcels', methods: ['GET'], action: 'view' },
  { match: /^\/api\/admin\/assignments\/parcels(\/|$)/, module: 'parcels', methods: ['POST', 'DELETE'], action: 'assign' },
  { match: /^\/api\/admin\/assignments\/finance(\/|$)/, module: 'finance', methods: ['GET'], action: 'view' },
  { match: /^\/api\/admin\/assignments\/finance(\/|$)/, module: 'finance', methods: ['POST', 'DELETE'], action: 'assign' },
  { match: /^\/api\/admin\/assignments\/returns(\/|$)/, module: 'returns', methods: ['GET'], action: 'view' },
  { match: /^\/api\/admin\/assignments\/returns(\/|$)/, module: 'returns', methods: ['POST', 'DELETE'], action: 'assign' },
  { match: /^\/api\/admin\/assignments\/support(\/|$)/, module: 'support', methods: ['GET'], action: 'view' },
  { match: /^\/api\/admin\/assignments\/support(\/|$)/, module: 'support', methods: ['POST', 'DELETE'], action: 'assign' },
  { match: /^\/api\/admin\/assignments\/marketing(\/|$)/, module: 'marketing', methods: ['GET'], action: 'view' },
  { match: /^\/api\/admin\/assignments\/marketing(\/|$)/, module: 'marketing', methods: ['POST', 'DELETE'], action: 'assign' },
  { match: /^\/api\/admin\/assignments\/services(\/|$)/, module: 'services', methods: ['GET'], action: 'view' },
  { match: /^\/api\/admin\/assignments\/services(\/|$)/, module: 'services', methods: ['POST', 'DELETE'], action: 'assign' },
  { match: /^\/api\/admin\/assignments\/reports(\/|$)/, module: 'reports', methods: ['GET'], action: 'view' },
  { match: /^\/api\/admin\/assignments\/reports(\/|$)/, module: 'reports', methods: ['POST', 'DELETE'], action: 'assign' },
  { match: /^\/api\/admin\/assignments\/[a-f0-9]{24}(\/|$)/i, module: 'access' },
  { match: /^\/api\/admin\/dashboard\/financial-metrics$/, module: 'finance', action: 'view' },
  { match: /^\/api\/admin\/dashboard(\/|$)/, module: 'dashboard' },
  { match: /^\/api\/admin\/funnel-tracking$/, module: 'dashboard' },
  { match: /^\/api\/admin\/reports(\/|$)/, module: 'reports' },
  // The admin order lists (E-Commerce, Quick Commerce, Wholesale) read orders through /consumers/orders; the
  // controller scopes and masks them as 'orders', so the permission must be Orders, not Customers.
  { match: /^\/api\/admin\/consumers\/(orders|orders-summary)$/, methods: ['GET'], module: 'orders', action: 'view' },
  { match: /^\/api\/admin\/(users|consumers)(\/|$)/, module: 'customers' },
  { match: /^\/api\/admin\/abandoned-carts(\/|$)/, module: 'marketing' },
  { match: /^\/api\/admin\/(sellers|vendor-dashboard)(\/|$)/, module: 'sellers' },
  { match: /^\/api\/admin\/gst-assistance(\/|$)/, module: 'services' },
  { match: /^\/api\/admin\/(products|wholesale)(\/|$)/, module: 'products' },
  { match: /^\/api\/admin\/(catalog|return-policies)(\/|$)/, module: 'catalog' },
  // FBB charges and billing are served under /api/admin/fbb/finance/ (adminFbb.routes.js finance router). Without the
  // finance/ prefix this rule never matched, so those pages fell through to inventory_fbb and Finance staff were
  // refused (QA 2026-12-09, fbb-admin-rbac-qa). Reversing a charge credits the seller, so it is approval-level, like a refund.
  { match: /^\/api\/admin\/fbb\/finance\/charges\/[^/]+\/reverse$/, methods: ['POST'], module: 'finance', action: 'approve' },
  { match: /^\/api\/admin\/fbb\/(finance\/)?(charge-config|charges|billing)(\/|$)/, module: 'finance' },
  // Pickup packages and subscriptions sit behind manage_finance (adminFbb.routes.js finance router).
  { match: /^\/api\/admin\/fbb\/finance\/subscriptions\/[^/]+\/cancel$/, methods: ['POST'], module: 'finance', action: 'approve' },
  { match: /^\/api\/admin\/fbb\/finance\/subscriptions\/grant$/, methods: ['POST'], module: 'finance', action: 'approve' },
  { match: /^\/api\/admin\/fbb\/finance\/(pickup-plans|subscriptions)(\/|$)/, module: 'finance' },
  // Pausing or resuming Bulkimart Pickup affects every seller, so it is an approval-level FBB action.
  { match: /^\/api\/admin\/fbb\/pickup-service$/, methods: ['PUT'], module: 'inventory_fbb', action: 'approve' },
  { match: /^\/api\/admin\/fbb\/pickups\/[^/]+\/(schedule|collected)$/, methods: ['POST'], module: 'inventory_fbb', action: 'assign' },
  { match: /^\/api\/admin\/fbb\/orders\/bulk-accept$/, methods: ['POST'], module: 'inventory_fbb', action: 'approve' },
  // Printing shipping labels changes nothing (it reads booked Shiprocket shipments), so viewing FBB is enough.
  { match: /^\/api\/admin\/fbb\/orders\/labels$/, methods: ['POST'], module: 'inventory_fbb', action: 'view' },
  { match: /^\/api\/admin\/fbb(\/|$)/, module: 'inventory_fbb' },
  { match: /^\/api\/admin\/orders\/[^/]+\/financial-breakdown$/, module: 'finance', action: 'view' },
  // Cancelling a booked Shiprocket shipment cancels and refunds the order, and declining a customer's or store's
  // request is a decision: both are approvals, not plain edits.
  { match: /^\/api\/admin\/shiprocket\/shipments\/[^/]+\/(cancel|cancel-request\/reject)$/, methods: ['POST'], module: 'orders', action: 'approve' },
  { match: /^\/api\/admin\/(orders|vendor-orders|shiprocket)(\/|$)/, module: 'orders' },
  { match: /^\/api\/admin\/returns\/[^/]+\/(refund|cod-settle)$/, module: 'finance', action: 'approve' },
  // Shipment exceptions are gated by manage_finance today (admin.routes.js), so they sit under finance.
  { match: /^\/api\/admin\/shipment-exceptions(\/|$)/, module: 'finance' },
  { match: /^\/api\/admin\/returns(\/|$)/, module: 'returns' },
  // A rider's new bank account (QA #45) and a checked licence expiry (QA #43) are verifications, not plain edits.
  { match: /^\/api\/admin\/delivery-partners\/[^/]+\/(bank-change|licence-expiry)$/, methods: ['PATCH'], module: 'delivery', action: 'approve' },
  // Approving, rejecting or revoking a rider's vehicle document (RC, insurance…) is a verification.
  { match: /^\/api\/admin\/delivery-partners\/vehicle-documents\/[^/]+\/review$/, methods: ['POST'], module: 'delivery', action: 'approve' },
  { match: /^\/api\/admin\/(delivery-partners|delivery-zones|delivery-live|delivery-history|delivery-performance|delivery-assignments)(\/|$)/, module: 'delivery' },
  // Rider / seller cancellation decisions move money (charges and their reversal): an approval, not a plain edit.
  // Cash a store collected itself on a self-delivered COD order: finance confirms receipt.
  { match: /^\/api\/admin\/seller-cod\/[^/]+\/record$/, methods: ['POST'], module: 'finance', action: 'approve' },
  { match: /^\/api\/admin\/seller-cod(\/|$)/, module: 'finance', action: 'view' },
  { match: /^\/api\/admin\/cancellations\/[^/]+\/decision$/, methods: ['POST'], module: 'delivery', action: 'approve' },
  { match: /^\/api\/admin\/(dispatch-policy|cancellations)(\/|$)/, module: 'delivery' },
  { match: /^\/api\/admin\/parcel-delivery(\/|$)/, module: 'parcels' },
  { match: /^\/api\/admin\/parcel-vehicle-image$/, methods: ['POST'], module: 'parcels', action: 'edit' },
  { match: /^\/api\/admin\/(finance|financial-reconciliation|payment-recovery|payment-attempt-recovery|payment-refund-obligations|vendor-payouts|vendor-earnings|vendor-sales|seller-balances|seller-ledger|rider-payouts|rider-wallets|referrals|delivery-payouts|delivery-rates|delivery-charge|cod-charge)(\/|$)/, module: 'finance' },
  // The caller's own admin inbox (filtered to req.user in the controller): every signed-in admin, like /api/notifications.
  { match: /^\/api\/admin\/notifications(\/unread-count)?$/, methods: ['GET'], module: 'self', action: 'view' },
  { match: /^\/api\/admin\/notifications\/(read-all|[a-f0-9]{24}\/read)$/i, methods: ['PATCH'], module: 'self', action: 'edit' },
  { match: /^\/api\/admin\/(campaigns|coupons|storefront|broadcasts|notifications)(\/|$)/, module: 'marketing' },
  // Retired seller promotions still answer 410 Gone (admin.routes.js); declared so admins see that answer.
  { match: /^\/api\/admin\/(promotions|promotion-packages)(\/|$)/, module: 'marketing' },
  { match: /^\/api\/admin\/advertising(\/|$)/, module: 'advertising' },
  { match: /^\/api\/admin\/(tickets|support-chat)(\/|$)/, module: 'support' },
  { match: /^\/api\/admin\/services(\/|$)/, module: 'services' },
  { match: /^\/api\/admin\/(privacy-policy|site-info|training-videos|media)(\/|$)/, module: 'content' },
  { match: /^\/api\/admin\/(helpline-setting|radius-settings|tip-setting|go-to-setting)(\/|$)/, module: 'settings' },

  // ---- everything else that needs a login is a customer / seller / rider route ---------------------------------
  { match: /^\/api\/(auth|users|sellers|catalog|media|training|parcel-delivery|delivery|customer-services|legal-provider|services|products|cart|wishlist|orders|coupons|payments|returns|wallet|referrals|digital|tickets|support-chat|geo)(\/|$)/, audience: 'user' },
];

/** The declaration for one request, or null when nothing declares it (deny by default for admin tokens). */
export const resolveRouteDeclaration = (method, path) => {
  const clean = String(path || '').split('?')[0].replace(/(.)\/+$/, '$1');
  const verb = String(method || '').toUpperCase();
  for (const rule of ROUTE_RULES) {
    if (rule.methods && !rule.methods.includes(verb)) continue;
    if (!rule.match.test(clean)) continue;
    if (rule.audience === 'user') return { audience: 'user' };
    return { audience: 'admin', module: rule.module, action: rule.action || actionFor(verb, clean), key: `${rule.module}.${rule.action || actionFor(verb, clean)}` };
  }
  return null;
};

/* ------------------------------------------------------------------ legacy compatibility ---------------------- */

/**
 * What today's code grants an account explicitly, per existing permission string. Used to tell the owner which
 * of an account's activity is covered by its explicit permissions and which only works because today almost any
 * active admin may reach almost any admin API ("legacy broad access"). Phase 1 replaces this with real roles.
 */
export const LEGACY_PERMISSION_MODULES = {
  manage_finance: ['finance', 'reports', 'customer_wallets'],
  manage_warehouse: ['inventory_fbb'],
  manage_catalog: ['catalog'],
  manage_marketing: ['marketing'],
  manage_services: ['services'],
  manage_sellers: ['sellers', 'services'],
  manage_orders: ['orders', 'returns', 'parcels'],
  advertising_review: ['advertising'], advertising_configure: ['advertising'], advertising_finance: ['advertising'],
  advertising_reconcile: ['advertising'], advertising_refund: ['advertising'],
};
/** Modules any active admin reaches today without an explicit permission string (the Legacy Admin set). */
export const LEGACY_BROAD_MODULES = ['dashboard', 'customers', 'sellers', 'products', 'orders', 'returns', 'delivery', 'support', 'content', 'settings', 'customer_wallets'];

export const isSuperAdmin = (admin) => admin?.role === 'superAdmin';

/** Modules an account holds through its explicit permission strings (superAdmin: all). */
export const explicitModulesFor = (admin) => {
  if (isSuperAdmin(admin)) return Object.keys(ADMIN_MODULES);
  const set = new Set(['self']);
  for (const p of admin?.permissions || []) for (const m of LEGACY_PERMISSION_MODULES[p] || []) set.add(m);
  return [...set];
};

/** Is this declared permission covered explicitly, or only by legacy broad access? */
export const legacyCoverage = (admin, declaration) => {
  if (!declaration || declaration.audience !== 'admin') return 'none';
  if (isSuperAdmin(admin) || declaration.module === 'self') return 'explicit';
  if (explicitModulesFor(admin).includes(declaration.module)) return 'explicit';
  return LEGACY_BROAD_MODULES.includes(declaration.module) ? 'legacy_broad' : 'existing_check';
};
