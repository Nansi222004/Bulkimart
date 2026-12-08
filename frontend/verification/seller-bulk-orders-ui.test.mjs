import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { hookHarness, registerFeedback } from '../tests/service-hookHarness.mjs';

/**
 * Shop All bulk order processing (web): what can be selected, Select all of the filtered list, the confirmation,
 * the request sent, the accepted / not-accepted summary, and the read-only pick list.
 */
let vite, mod, Toolbar;
before(async () => {
  vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  // Confirmation dialogs (useFeedback().ask) are auto-accepted by the harness.
  registerFeedback((await vite.ssrLoadModule('/src/utils/feedback.js')).feedback);
  mod = await vite.ssrLoadModule('/src/modules/Seller/components/BulkOrderToolbar.jsx');
  Toolbar = mod.default;
});
after(async () => vite?.close());

const text = (node) => (node == null ? '' : typeof node !== 'object' ? String(node) : [node.props?.children].flat(Infinity).map(text).join(' '));
const button = (h, prefix) => h.find((n) => n.type === 'button' && text(n).trim().startsWith(prefix));
const order = (id, extra = {}) => ({ _id: id, orderNo: `BKM-${id}`, channel: 'ecommerce', status: 'placed', vendorDecision: { status: 'pending' }, permittedActions: [{ to: 'confirmed', label: 'Accept order' }], ...extra });
const accepted = (id, extra = {}) => order(id, { status: 'confirmed', vendorDecision: { status: 'accepted' }, permittedActions: [{ to: 'preparing', label: 'Start preparing' }], ...extra });

test('only Shop All orders with an available action are selectable; FBB, unpaid and Quick orders are not', () => {
  const { bulkSelectable, canBulkAccept, canBulkPrepare, canPick } = mod;
  assert.equal(canBulkAccept(order('a')), true);
  assert.equal(canBulkPrepare(accepted('b')), true);
  assert.equal(canPick(accepted('b')), true);
  assert.equal(bulkSelectable(order('c', { permittedActions: [] })), false); // waiting for payment / FBB: server sends no actions
  assert.equal(canPick(accepted('d', { deliveryMethod: 'fbb' })), false);
  assert.equal(bulkSelectable(order('e', { channel: 'grocery' })), false);
});

test('Select all picks every selectable order shown; Accept sends only the acceptable ones after confirmation', async () => {
  let selected = [];
  const done = [];
  const toasts = [];
  const orders = [order('1'), order('2'), accepted('3'), order('4', { permittedActions: [] })];
  const h = hookHarness(() => Toolbar({ orders, selectedIds: selected, setSelectedIds: (ids) => { selected = ids; }, onDone: () => done.push(true), notify: (m) => toasts.push(m) }), {}, '/seller');
  try {
    assert.match(text(h.tree), /Select all\s+3\s+shown/);
    h.find((n) => n.type === 'input' && n.props.type === 'checkbox').props.onChange();
    assert.deepEqual(selected, ['1', '2', '3']);
    h.rerender();
    assert.match(text(button(h, 'Accept selected')), /\(\s*2\s*\)/);
    assert.match(text(button(h, 'Start preparing')), /\(\s*1\s*\)/);
    const pending = button(h, 'Accept selected').props.onClick();
    await new Promise((resolve) => setImmediate(resolve)); await h.settle();
    const req = h.requests.find((r) => r.url.endsWith('/api/sellers/orders/bulk-status'));
    assert.ok(req, 'bulk request sent after confirmation');
    assert.deepEqual(JSON.parse(req.options.body), { status: 'confirmed', orderIds: ['1', '2'] });
    req.resolve({ success: true, message: '1 of 2 orders accepted; 1 not changed.', data: { requested: 2, status: 'confirmed', succeeded: [{ orderId: '1', orderNo: 'BKM-1' }], failed: [{ orderId: '2', orderNo: 'BKM-2', reason: 'Payment must be verified before seller processing' }] } });
    await pending; await h.settle();
    assert.match(text(h.tree), /1\s+of\s+2 orders\s+accepted/);
    assert.match(text(h.tree), /BKM-2.*Payment must be verified/s);
    assert.deepEqual(selected, []);
    assert.equal(done.length, 1);
  } finally { h.close(); }
});

test('the pick list lists summed quantities and prints through a signed link; nothing is changed', async () => {
  const orders = [accepted('5'), accepted('6')];
  const h = hookHarness(() => Toolbar({ orders, selectedIds: ['5', '6'], setSelectedIds: () => {}, onDone: () => {}, notify: () => {} }), {}, '/seller');
  const opened = [];
  globalThis.window.open = (url) => opened.push(url);
  try {
    const pending = button(h, 'Pick list').props.onClick(); h.flush();
    const req = h.requests.find((r) => r.url.endsWith('/api/sellers/orders/picklist'));
    assert.deepEqual(JSON.parse(req.options.body), { orderIds: ['5', '6'] });
    req.resolve({ success: true, data: { lines: [{ productId: 'p', variantId: 'v', name: 'Steel Bottle', variantName: '1 L', sku: 'SB', quantity: 5, orders: [{ orderNo: 'BKM-5', qty: 2 }, { orderNo: 'BKM-6', qty: 3 }] }], slips: [{ orderId: '5' }, { orderId: '6' }], skipped: [], totalUnits: 5 } });
    await pending; await h.settle();
    assert.match(text(h.tree), /Pick list —\s+2 orders\s*,\s+5 units/);
    assert.match(text(h.tree), /BKM-5 × 2, BKM-6 × 3/);
    const printing = button(h, 'Print pick list').props.onClick(); h.flush();
    const link = h.requests.find((r) => r.url.endsWith('/picklist/print-link'));
    link.resolve({ success: true, data: { path: '/api/picklist-print/abc', expiresInSeconds: 600 } }); await printing;
    assert.match(opened[0], /\/api\/picklist-print\/abc$/);
    assert.equal(h.requests.some((r) => /bulk-status/.test(r.url)), false);
  } finally { h.close(); }
});

test('Accept all pending sends scope=all_pending and aggregates paginated cursor batches', async () => {
  let selected = ['1'];
  const done = [];
  const toasts = [];
  const orders = [order('1'), order('2')];
  const h = hookHarness(() => Toolbar({ orders, allAcceptableCount: 2, selectedIds: selected, setSelectedIds: (ids) => { selected = ids; }, onDone: () => done.push(true), notify: (m) => toasts.push(m) }), {}, '/seller');
  try {
    const acceptAllBtn = button(h, 'Accept all pending');
    assert.ok(acceptAllBtn, 'Accept all pending button renders');
    assert.match(text(acceptAllBtn), /\(\s*2\s*\)/);
    const pending = acceptAllBtn.props.onClick();
    await new Promise((resolve) => setImmediate(resolve)); await h.settle();
    const req1 = h.requests.find((r) => r.url.endsWith('/api/sellers/orders/bulk-status'));
    assert.deepEqual(JSON.parse(req1.options.body), { status: 'confirmed', scope: 'all_pending' });
    req1.resolve({ success: true, data: { requested: 1, status: 'confirmed', succeeded: [{ orderId: '1', orderNo: 'BKM-1' }], failed: [], hasMore: true, lastId: '1' } });
    await new Promise((resolve) => setImmediate(resolve)); await h.settle();
    const req2 = h.requests.filter((r) => r.url.endsWith('/api/sellers/orders/bulk-status'))[1];
    assert.ok(req2, 'second cursor batch sent when hasMore is true');
    assert.deepEqual(JSON.parse(req2.options.body), { status: 'confirmed', scope: 'all_pending', afterId: '1' });
    req2.resolve({ success: true, data: { requested: 1, status: 'confirmed', succeeded: [{ orderId: '2', orderNo: 'BKM-2' }], failed: [], hasMore: false, lastId: '2' } });
    await pending; await h.settle();
    assert.match(text(h.tree), /2\s+of\s+2 orders\s+accepted/);
    assert.deepEqual(selected, []);
    assert.equal(done.length, 1);
  } finally { h.close(); }
});

test('Print labels: only Shop All orders with a Shiprocket AWB count; one request opens the merged label file and lists skipped orders', async () => {
  const { canPrintLabel, bulkSelectable } = mod;
  const booked = (id, extra = {}) => accepted(id, { status: 'preparing', permittedActions: [], shiprocket: { awb: `AWB${id}`, shipmentId: `SH${id}` }, ...extra });
  assert.equal(canPrintLabel(booked('7')), true);
  assert.equal(bulkSelectable(booked('7', { status: 'dispatched' })), true); // label reprint after hand-off
  assert.equal(canPrintLabel(booked('8', { deliveryMethod: 'fbb' })), false);
  assert.equal(canPrintLabel(booked('9', { status: 'delivered' })), false);
  assert.equal(canPrintLabel(accepted('10')), false); // no AWB yet

  const orders = [booked('7'), booked('11'), accepted('10')];
  const toasts = [];
  const opened = [];
  const h = hookHarness(() => Toolbar({ orders, selectedIds: ['7', '11', '10'], setSelectedIds: () => {}, onDone: () => {}, notify: (m) => toasts.push(m) }), {}, '/seller');
  globalThis.window.open = (url) => opened.push(url);
  try {
    assert.match(text(button(h, '🖨 Print labels')), /\(\s*2\s*\)/);
    const pending = button(h, '🖨 Print labels').props.onClick(); h.flush();
    const req = h.requests.find((r) => r.url.endsWith('/api/sellers/orders/labels'));
    assert.deepEqual(JSON.parse(req.options.body), { orderIds: ['7', '11'] });
    req.resolve({ success: true, message: '1 label ready in 1 file; 1 skipped.', data: {
      files: [{ url: 'https://labels.example.test/merged.pdf', orderNos: ['BKM-7'] }],
      included: [{ orderId: '7', orderNo: 'BKM-7', awb: 'AWB7' }],
      skipped: [{ orderId: '11', orderNo: 'BKM-11', reason: 'No Shiprocket shipment booked yet' }] } });
    await pending; await h.settle();
    assert.deepEqual(opened, ['https://labels.example.test/merged.pdf']);
    assert.deepEqual(toasts, ['1 label ready in 1 file; 1 skipped.']);
    assert.match(text(h.tree), /1\s+of\s+2 orders\s+in the label file/);
    assert.match(text(h.tree), /Open labels/);
    assert.match(text(h.tree), /1\s+not included.*BKM-11.*No Shiprocket shipment/s);
    assert.equal(h.requests.some((r) => /bulk-status/.test(r.url)), false);
  } finally { h.close(); }
});
