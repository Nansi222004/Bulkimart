import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { hookHarness } from '../tests/service-hookHarness.mjs';

/**
 * Delivery method selection flow revision (web seller panel): the default delivery method is chosen once at
 * registration, the product form only shows the inherited default (with FBB charge acceptance when it is FBB),
 * and products change method from the product list, one or several at a time, with a confirmation and a summary
 * of skipped products.
 */
let vite, validation, Registration, Field, Dialog, dialogModule;
before(async () => {
  vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' });
  validation = await vite.ssrLoadModule('/src/modules/Seller/utils/onboardingValidation.js');
  Registration = (await vite.ssrLoadModule('/src/modules/Seller/components/RegistrationDeliveryMethod.jsx')).default;
  Field = (await vite.ssrLoadModule('/src/modules/Seller/components/DeliveryMethodField.jsx')).default;
  dialogModule = await vite.ssrLoadModule('/src/modules/Seller/components/ChangeDeliveryMethodDialog.jsx');
  Dialog = dialogModule.default;
});
after(async () => vite?.close());

const text = (node) => (node == null ? '' : typeof node !== 'object' ? String(node) : [node.props?.children].flat(Infinity).map(text).join(' '));
const all = (node, predicate, out = []) => {
  if (!node || typeof node !== 'object') return out;
  if (predicate(node)) out.push(node);
  for (const child of [node.props?.children].flat(Infinity)) all(child, predicate, out);
  return out;
};
const radios = (tree) => all(tree, (n) => n.type === 'input' && n.props.type === 'radio');
const OPTIONS = { options: [
  { value: 'easy_ship', label: 'Easy Ship', summary: 'Shiprocket delivers', cod: 'Prepaid and Cash on Delivery', charges: 'None', responsibilities: ['Pack'], available: true },
  { value: 'self_delivery', label: 'Self Delivery', summary: 'You deliver', cod: 'Prepaid (online payment) orders only', charges: 'None', responsibilities: ['Deliver'], available: true, prepaidOnly: true },
  { value: 'fbb', label: 'Fulfilled by Bulkimart', summary: 'Warehouse', cod: 'Prepaid and COD', charges: 'Paid service', responsibilities: ['Send stock'], available: true, requiresApproval: true },
], fbbCharges: { current: { version: 2, storage: { amount: 1, basis: 'per_unit' }, packaging: { amount: 5, basis: 'per_order' }, fulfillment: { amount: 5, basis: 'per_order' } } } };

test('registration step 4 requires one default delivery method for Shop All, and FBB needs the charges accepted', () => {
  const base = { bizForm: { storeName: 'Store' }, selectedTypes: ['ecommerce'] };
  assert.deepEqual(validation.sellerStepIssues(4, base), ['Choose your default delivery method for Shop All products.']);
  assert.deepEqual(validation.sellerStepIssues(4, { ...base, deliveryChoice: { method: 'fbb' } }), ['Accept the Fulfilled by Bulkimart charges to choose FBB.']);
  assert.deepEqual(validation.sellerStepIssues(4, { ...base, deliveryChoice: { method: 'fbb', fbbChargesAccepted: true } }), []);
  assert.deepEqual(validation.sellerStepIssues(4, { ...base, deliveryChoice: { method: 'self_delivery' } }), []);
  // Quick Commerce only: no delivery method at all.
  assert.deepEqual(validation.sellerStepIssues(4, { bizForm: { storeName: 'Store' }, selectedTypes: ['quick'], quickRadius: '5' }), []);
  assert.deepEqual(validation.sellerStepIssues(4, { bizForm: { storeName: 'Store' }, selectedTypes: ['quick'] }), ['Enter how far from your store you will deliver Quick Commerce orders (at least 0.5 km).']);
});

test('the registration picker lists the three methods with COD rules and asks FBB sellers to accept the charges', async () => {
  const changes = [];
  let value = { method: '', fbbChargesAccepted: false };
  const h = hookHarness(() => Registration({ value, onChange: (next) => { changes.push(next); value = next; } }), {}, '/seller');
  try {
    assert.match(h.requests[0].url, /\/api\/sellers\/registration\/delivery-methods$/);
    h.requests[0].resolve({ success: true, data: OPTIONS }); await h.settle();
    assert.deepEqual(radios(h.tree).map((r) => r.props.value), ['easy_ship', 'self_delivery', 'fbb']);
    assert.match(text(h.tree), /Prepaid \(online payment\) orders only/);
    assert.match(text(h.tree), /change this default later from Store profile/);
    radios(h.tree).find((r) => r.props.value === 'fbb').props.onChange(); h.rerender();
    assert.deepEqual(changes.at(-1), { method: 'fbb', fbbChargesAccepted: false });
    assert.match(text(h.tree), /After Bulkimart approves your store, buy an FBB Service Subscription/);
    h.find((n) => n.type === 'input' && n.props.type === 'checkbox').props.onChange({ target: { checked: true } });
    assert.deepEqual(changes.at(-1), { method: 'fbb', fbbChargesAccepted: true });
  } finally { h.close(); }
});

test('the product form offers no delivery method choice: a new product shows the registered default', async () => {
  const loaded = [];
  const h = hookHarness(() => Field({ isEditing: false, value: 'easy_ship', onDefaultLoaded: (m) => loaded.push(m) }), {}, '/seller');
  try {
    assert.match(h.requests[0].url, /\/api\/products\/seller\/delivery-methods$/);
    h.requests[0].resolve({ success: true, data: { enabled: true, sellerDefault: 'self_delivery', options: [] } }); await h.settle();
    assert.deepEqual(loaded, ['self_delivery']);
    assert.equal(radios(h.tree).length, 0);
    assert.match(text(h.tree), /Self Delivery/);
    assert.match(text(h.tree), /your registered default/);
  } finally { h.close(); }
});

test('an FBB default awaiting approval explains it; once approved the charges are accepted on the form', async () => {
  const pending = hookHarness(() => Field({ isEditing: false, value: 'fbb' }), {}, '/seller');
  try {
    pending.requests[0].resolve({ success: true, data: { enabled: true, sellerDefault: 'fbb', options: [] } }); await pending.settle();
    const charges = pending.requests.find((r) => /fbb-charges$/.test(r.url));
    charges.resolve({ success: true, data: { ...OPTIONS.fbbCharges, readiness: { ready: false, blockers: ['Fulfilled by Bulkimart is not enabled for this store yet'] } } }); await pending.settle();
    assert.match(text(pending.tree), /waiting for Bulkimart's approval/);
    assert.equal(pending.find((n) => n.type === 'input' && n.props.type === 'checkbox'), undefined);
  } finally { pending.close(); }

  const accepted = [];
  const ready = hookHarness(() => Field({ isEditing: false, value: 'fbb', onChargeAccepted: (v) => accepted.push(v) }), {}, '/seller');
  try {
    ready.requests[0].resolve({ success: true, data: { enabled: true, sellerDefault: 'fbb', options: [] } }); await ready.settle();
    ready.requests.find((r) => /fbb-charges$/.test(r.url)).resolve({ success: true, data: { ...OPTIONS.fbbCharges, readiness: { ready: true, blockers: [] } } }); await ready.settle();
    ready.find((n) => n.type === 'input' && n.props.type === 'checkbox').props.onChange({ target: { checked: true } });
    assert.deepEqual(accepted, [2]);
  } finally { ready.close(); }
});

test('editing a product shows its method read-only and points to Change Delivery Method', async () => {
  const h = hookHarness(() => Field({ isEditing: true, savedMethod: 'self_delivery' }), {}, '/seller');
  try {
    h.requests[0].resolve({ success: true, data: { enabled: true, sellerDefault: 'easy_ship', options: [] } }); await h.settle();
    assert.equal(radios(h.tree).length, 0);
    assert.match(text(h.tree), /Change Delivery Method/);
  } finally { h.close(); }
});

test('only physical Shop All retail products that are not FBB can be selected for a change', () => {
  const { deliveryMethodChangeable, currentDeliveryMethod } = dialogModule;
  assert.equal(deliveryMethodChangeable({ type: 'ecommerce', fulfillmentType: 'physical' }), true);
  assert.equal(deliveryMethodChangeable({ type: 'ecommerce', deliveryMethod: 'self_delivery' }), true);
  assert.equal(deliveryMethodChangeable({ type: 'ecommerce', deliveryMethod: 'fbb' }), false);
  assert.equal(deliveryMethodChangeable({ type: 'ecommerce', fulfillmentType: 'digital' }), false);
  assert.equal(deliveryMethodChangeable({ type: 'grocery' }), false);
  assert.equal(deliveryMethodChangeable({ type: 'ecommerce', sellingChannels: ['wholesale'] }), false);
  assert.equal(currentDeliveryMethod({}), 'easy_ship');
});

test('one product: choose, confirm, then the change is sent to the single-product endpoint', async () => {
  const done = [];
  const products = [{ id: 'p1', name: 'Lamp', raw: { type: 'ecommerce' } }];
  const h = hookHarness(() => Dialog({ products, onClose: () => {}, onDone: () => done.push(true) }), {}, '/seller');
  try {
    const current = radios(h.tree).find((r) => r.props.value === 'easy_ship');
    assert.equal(current.props.disabled, true); // already Easy Ship
    assert.equal(h.find((n) => n.type === 'button' && n.props.children === 'Continue').props.disabled, true);
    radios(h.tree).find((r) => r.props.value === 'self_delivery').props.onChange(); h.flush();
    h.click('Continue');
    assert.match(text(h.tree), /Change\s+"Lamp"\s+to\s+Self Delivery/);
    const pending = h.click('Confirm change');
    const req = h.requests.find((r) => r.url.endsWith('/api/products/p1/delivery-method'));
    assert.deepEqual(JSON.parse(req.options.body), { deliveryMethod: 'self_delivery' });
    req.resolve({ success: true, data: { changed: true, from: 'easy_ship', to: 'self_delivery' } }); await pending; await h.settle();
    assert.match(text(h.tree), /1\s+of\s+1\s+product\s+changed to\s+Self Delivery/);
    assert.equal(done.length, 1);
  } finally { h.close(); }
});

test('several products: the bulk request carries every id and the summary lists skipped products with reasons', async () => {
  const products = [{ id: 'a', name: 'Lamp A', raw: { type: 'ecommerce' } }, { id: 'b', name: 'Lamp B', raw: { type: 'ecommerce', deliveryMethod: 'self_delivery' } }];
  const h = hookHarness(() => Dialog({ products, onClose: () => {}, onDone: () => {} }), {}, '/seller');
  try {
    radios(h.tree).find((r) => r.props.value === 'easy_ship').props.onChange(); h.flush();
    h.click('Continue');
    assert.match(text(h.tree), /are skipped and listed afterwards/);
    const pending = h.click('Confirm change');
    const req = h.requests.find((r) => r.url.endsWith('/api/products/delivery-method/bulk'));
    assert.deepEqual(JSON.parse(req.options.body), { deliveryMethod: 'easy_ship', productIds: ['a', 'b'] });
    req.resolve({ success: true, data: { requested: 2, updated: [{ productId: 'b', name: 'Lamp B' }], skipped: [{ productId: 'a', name: 'Lamp A', reason: 'Already Easy Ship' }] } });
    await pending; await h.settle();
    assert.match(text(h.tree), /1\s+of\s+2\s+product\s*s\s+changed/);
    assert.match(text(h.tree), /Lamp A.*Already Easy Ship/s);
  } finally { h.close(); }
});

test('moving to FBB needs the charges accepted and sends the accepted version with confirmation', async () => {
  const products = [{ id: 'a', name: 'Lamp A', raw: { type: 'ecommerce' } }, { id: 'b', name: 'Lamp B', raw: { type: 'ecommerce' } }];
  const h = hookHarness(() => Dialog({ products, onClose: () => {}, onDone: () => {} }), {}, '/seller');
  try {
    radios(h.tree).find((r) => r.props.value === 'fbb').props.onChange(); h.flush();
    h.requests.find((r) => /fbb-charges$/.test(r.url)).resolve({ success: true, data: { ...OPTIONS.fbbCharges, readiness: { ready: true, blockers: [] } } }); await h.settle();
    assert.equal(h.find((n) => n.type === 'button' && n.props.children === 'Continue').props.disabled, true);
    h.find((n) => n.type === 'input' && n.props.type === 'checkbox').props.onChange({ target: { checked: true } }); h.flush();
    h.click('Continue');
    assert.match(text(h.tree), /cannot be undone/);
    const pending = h.click('Confirm change');
    const req = h.requests.find((r) => r.url.endsWith('/delivery-method/bulk'));
    assert.deepEqual(JSON.parse(req.options.body), { deliveryMethod: 'fbb', confirm: true, acceptedChargeVersion: 2, productIds: ['a', 'b'] });
    req.resolve({ success: true, data: { requested: 2, updated: [], skipped: [] } }); await pending; await h.settle();
  } finally { h.close(); }
});
