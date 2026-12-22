import { ADMIN_ACTIONS, ADMIN_MODULES } from './adminPermissions.js';

/**
 * RBAC Phase 1 — default departments and the 16 role templates (plus Reporting Manager) from Bulkimart_Super_Admin_Role_Permission_Guide_EN.pdf
 * (section 3, "Department-wise roles & responsibilities"). They are written to the database once, when the Super
 * Admin first opens Roles or Departments, and are then ordinary records the Super Admin edits before assigning them.
 * Nothing here is ever re-applied over an edited record.
 *
 * Templates follow the guide's rules: delete is never pre-ticked ("keep restricted by default"), executives get no
 * approve or export, the viewer gets view only, and no template touches Access & Security (Super Admin only in this
 * phase) or the platform settings module.
 */

/** Role levels from the guide's hierarchy (Super Admin itself is not a role: it stays the owner account). */
export const ROLE_LEVELS = {
  deputy: 'Deputy Super Admin',
  department_admin: 'Department Admin',
  manager: 'Department Manager',
  team_leader: 'Team Leader',
  executive: 'Executive / Staff',
  viewer: 'Viewer / Report Viewer',
};

export const RECORD_SCOPES = {
  all: 'All records',
  department: 'Department records',
  assigned: 'Assigned records only',
  created_by: 'Created by user',
  none: 'No record access',
};

export const MASKING_FIELD_LABELS = {
  customer_phone: 'Customer phone numbers',
  customer_email: 'Customer email addresses',
  customer_address: 'Customer addresses',
  seller_contact: 'Seller contact details',
  seller_bank: 'Seller bank & UPI details',
  delivery_contact: 'Delivery partner contact details',
  delivery_bank: 'Delivery partner bank & UPI details',
};

/** Modules a role or an extra permission may hold. `self` is implicit for everyone; `access` is Super Admin only. */
export const GRANTABLE_MODULES = Object.keys(ADMIN_MODULES).filter((m) => m !== 'self' && m !== 'access');

/** Permissions the screens flag as sensitive (the guide's "extra controls": delete, export, financial approval). */
export const isSensitivePermission = (key) => {
  const [module, action] = String(key).split('.');
  return action === 'delete' || action === 'export' || (action === 'approve' && ['finance', 'customer_wallets', 'returns', 'advertising'].includes(module))
    || module === 'settings' || module === 'finance' && action === 'manage';
};

export const permissionKey = (module, action) => `${module}.${action}`;
export const isGrantablePermission = (key) => {
  const [module, action, extra] = String(key).split('.');
  return extra === undefined && GRANTABLE_MODULES.includes(module) && ADMIN_ACTIONS.includes(action);
};

const all = (module, except = ['delete']) => ADMIN_ACTIONS.filter((a) => !except.includes(a)).map((a) => permissionKey(module, a));
const some = (module, actions) => actions.map((a) => permissionKey(module, a));

export const DEFAULT_DEPARTMENTS = [
  { code: 'hr', name: 'HR', description: 'Staff accounts and HR records. Attendance, salary and payroll are not part of Bulkimart.' },
  { code: 'finance', name: 'Finance', description: 'Payments, payouts, ledgers, charges, reconciliation and financial reports.' },
  { code: 'orders', name: 'Orders', description: 'Order workflow, status, cancellations, returns and parcel bookings.' },
  { code: 'inventory', name: 'Inventory', description: 'Stock, the FBB warehouse and stock adjustments.' },
  { code: 'products', name: 'Products', description: 'Products, attributes, images and catalogue information.' },
  { code: 'marketing', name: 'Marketing', description: 'Campaigns, offers, banners, storefront, advertising and app content.' },
  { code: 'customer_support', name: 'Customer Support', description: 'Complaints, support tickets, live chat and escalations.' },
  { code: 'delivery', name: 'Delivery', description: 'Delivery operations, delivery partners, tracking and delivery issues.' },
];

/** The guide's 16 roles, plus Reporting Manager (approval chains, 2026-12-22). `department` is a DEFAULT_DEPARTMENTS code (null = not tied to one department). */
export const ROLE_TEMPLATES = [
  { code: 'hr_admin', name: 'HR Admin', department: 'hr', level: 'department_admin',
    description: 'Guide: manages employee profiles and HR team access. In this phase only the Super Admin creates staff and assigns roles, so this role has read access to the dashboard until HR tools exist.',
    permissions: [...some('dashboard', ['view'])], recordScopes: {}, unmaskedFields: [] },
  { code: 'hr_executive', name: 'HR Executive', department: 'hr', level: 'executive',
    description: 'Guide: works on assigned employee records. No salary or bank details. No admin tools exist for this yet.',
    permissions: [], recordScopes: {}, unmaskedFields: [] },
  { code: 'finance_admin', name: 'Finance Admin', department: 'finance', level: 'department_admin',
    description: 'Payments, payouts, reconciliation, charges and financial reports.',
    permissions: [...all('finance'), ...some('reports', ['view', 'export']), ...some('customer_wallets', ['view', 'edit', 'approve']), ...some('dashboard', ['view'])],
    recordScopes: { finance: 'all', reports: 'all', customer_wallets: 'all' }, unmaskedFields: ['seller_bank', 'delivery_bank'] },
  { code: 'finance_executive', name: 'Finance Executive', department: 'finance', level: 'executive',
    description: 'Assigned transactions and entries. No approvals, exports or bank credentials by default.',
    permissions: [...some('finance', ['view', 'create', 'edit']), ...some('reports', ['view'])],
    recordScopes: { finance: 'assigned', reports: 'assigned' }, unmaskedFields: [] },
  { code: 'order_manager', name: 'Order Manager', department: 'orders', level: 'manager',
    description: 'Order workflow, status, cancellations, returns and the order team.',
    permissions: [...all('orders'), ...some('returns', ['view', 'create', 'edit', 'approve', 'assign']), ...some('parcels', ['view', 'edit', 'approve', 'assign']),
      ...some('sellers', ['view']), ...some('customers', ['view']), ...some('dashboard', ['view'])],
    recordScopes: { orders: 'department', returns: 'department', parcels: 'department', sellers: 'department', customers: 'department' }, unmaskedFields: [] },
  { code: 'order_executive', name: 'Order Executive', department: 'orders', level: 'executive',
    description: 'Processes orders. No payment credentials or unrelated customer data.',
    permissions: [...some('orders', ['view', 'edit']), ...some('returns', ['view', 'edit']), ...some('parcels', ['view', 'edit'])],
    recordScopes: { orders: 'assigned', returns: 'assigned', parcels: 'assigned' }, unmaskedFields: [] },
  { code: 'inventory_manager', name: 'Inventory Manager', department: 'inventory', level: 'manager',
    description: 'Stock, warehouse operations, stock adjustments and the inventory team.',
    permissions: [...all('inventory_fbb'), ...some('products', ['view']), ...some('dashboard', ['view'])],
    recordScopes: { inventory_fbb: 'department', products: 'all' }, unmaskedFields: [] },
  { code: 'product_executive', name: 'Product Executive', department: 'products', level: 'executive',
    description: 'Uploads and edits products, attributes, images and catalogue information.',
    permissions: [...some('products', ['view', 'create', 'edit']), ...some('catalog', ['view'])],
    recordScopes: { products: 'assigned' }, unmaskedFields: [] },
  { code: 'marketing_manager', name: 'Marketing Manager', department: 'marketing', level: 'manager',
    description: 'Campaigns, offers, promotions, banners and the marketing team.',
    permissions: [...all('marketing'), ...some('advertising', ['view', 'create', 'edit', 'approve']), ...some('content', ['view']), ...some('dashboard', ['view'])],
    recordScopes: { marketing: 'department', advertising: 'department' }, unmaskedFields: [] },
  { code: 'marketing_executive', name: 'Marketing Executive', department: 'marketing', level: 'executive',
    description: 'Banners, promotions and campaign content. No customer private data by default.',
    permissions: [...some('marketing', ['view', 'create', 'edit']), ...some('advertising', ['view'])],
    recordScopes: { marketing: 'created_by', advertising: 'assigned' }, unmaskedFields: [] },
  { code: 'support_manager', name: 'Customer Support Manager', department: 'customer_support', level: 'manager',
    description: 'Complaints, support tickets, escalations and the support team.',
    permissions: [...all('support'), ...some('customers', ['view']), ...some('orders', ['view']), ...some('returns', ['view']), ...some('services', ['view', 'edit', 'approve']), ...some('dashboard', ['view'])],
    recordScopes: { support: 'department', customers: 'department', orders: 'department', returns: 'department', services: 'department' }, unmaskedFields: ['customer_phone', 'customer_email'] },
  { code: 'support_executive', name: 'Customer Support Executive', department: 'customer_support', level: 'executive',
    description: 'Customer tickets and only the information needed to resolve them.',
    permissions: [...some('support', ['view', 'create', 'edit']), ...some('orders', ['view']), ...some('customers', ['view'])],
    recordScopes: { support: 'assigned', customers: 'assigned', orders: 'assigned' }, unmaskedFields: [] },
  { code: 'delivery_manager', name: 'Delivery Manager', department: 'delivery', level: 'manager',
    description: 'Delivery operations, delivery staff, tracking and delivery issues.',
    permissions: [...all('delivery'), ...some('parcels', ['view', 'edit', 'assign']), ...some('orders', ['view']), ...some('dashboard', ['view'])],
    recordScopes: { delivery: 'department', parcels: 'department', orders: 'department' }, unmaskedFields: ['delivery_contact'] },
  { code: 'delivery_executive', name: 'Delivery Executive', department: 'delivery', level: 'executive',
    description: 'Delivery records and the customer details needed to complete a delivery.',
    permissions: [...some('delivery', ['view', 'edit'])],
    recordScopes: { delivery: 'assigned' }, unmaskedFields: ['customer_phone', 'customer_address'] },
  { code: 'content_manager', name: 'Content Manager', department: 'marketing', level: 'manager',
    description: 'Website and app content, category text, informational pages and publishing.',
    permissions: [...some('content', ['view', 'create', 'edit', 'approve', 'manage']), ...some('catalog', ['view', 'edit']), ...some('marketing', ['view'])],
    recordScopes: { marketing: 'department' }, unmaskedFields: [] },
  { code: 'report_viewer', name: 'Report Viewer', department: null, level: 'viewer',
    description: 'Views permitted reports only. No create, edit or delete.',
    permissions: [...some('reports', ['view']), ...some('dashboard', ['view'])],
    recordScopes: { reports: 'all' }, unmaskedFields: [] },
  { code: 'reporting_manager', name: 'Reporting Manager', department: null, level: 'manager',
    description: 'Manager that staff report to: approves their team\'s requests when an approval step is "Requester\'s manager", and follows approval tasks in the Task monitor with Excel export. Add view (and approve) for the modules whose tasks this manager should see; the monitor only shows tasks from modules the person can view.',
    permissions: [...some('reports', ['view', 'export']), ...some('dashboard', ['view'])],
    recordScopes: { reports: 'department' }, unmaskedFields: [] },
];
