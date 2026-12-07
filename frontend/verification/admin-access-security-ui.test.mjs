import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { hookHarness } from '../tests/service-hookHarness.mjs';

// RBAC Phase 0 (web): the owner's account review lists each account, what it holds explicitly, what it reaches only
// through temporary Legacy Admin access, and its review status.
let vite, Accounts;
before(async () => {
  vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  Accounts = (await vite.ssrLoadModule('/src/modules/Admin/components/AccessSecurityTab.jsx')).Accounts;
});
after(async () => vite?.close());

const text = (node) => (node == null ? '' : typeof node !== 'object' ? String(node) : [node.props?.children].flat(Infinity).map(text).join(' '));

test('account review shows explicit vs Legacy Admin access and the pending review', async () => {
  const h = hookHarness(() => Accounts(), {}, '/admin', { triggerToast: () => {} });
  try {
    const req = h.requests.find((r) => /\/api\/admin\/access\/accounts$/.test(r.url));
    assert.ok(req, 'loads the account list');
    req.resolve({ success: true, data: { pendingMigration: 1, rows: [
      { _id: 'o', name: 'Owner', email: 'owner@example.test', role: 'superAdmin', isActive: true, explicitModules: ['all'], legacyBroadModules: [], usage30d: [], legacyBroadUses30d: 0, activeSessions: 1, migration: { status: 'owner' } },
      { _id: 's', name: 'Order Staff', email: 'staff@example.test', role: 'admin', isActive: true, explicitModules: [], legacyBroadModules: ['orders', 'customers'], usage30d: [{ module: 'orders', action: 'view', count: 12 }], legacyBroadUses30d: 12, activeSessions: 2, lostCatalogAccess: true, migration: { status: 'pending' } },
    ] } });
    await h.settle();
    // The harness renders only the top component: evaluate the table's column renderers for each row.
    const table = h.find((n) => Array.isArray(n.props?.columns) && Array.isArray(n.props?.rows));
    const cells = table.props.rows.flatMap((row) => table.props.columns.map(([, render]) => text(render(row))));
    const t = text(h.tree) + ' ' + cells.join(' ');
    assert.match(t, /1 account\(s\) still need review/);
    assert.match(t, /Everything \(Super Admin\)/);
    assert.match(t, /orders, customers/);
    assert.match(t, /Used\s+12\s*×\s*in 30 days/);
    assert.match(t, /Review pending/);
    assert.match(t, /Catalog settings now need manage_catalog/);
  } finally { h.close(); }
});
