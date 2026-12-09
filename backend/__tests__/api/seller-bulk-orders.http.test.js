import { jest } from '@jest/globals';
process.env.SHIPROCKET_MODE = 'mock';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { randomUUID } from 'node:crypto';

/**
 * Shop All bulk order processing: accept / start preparing several orders through the same checks as the single
 * buttons (eligible orders change, the rest come back with reasons), a read-only pick list with packing slips,
 * a signed printable page, and an append-only activity log.
 */
const notifyUser = jest.fn(async () => {});
jest.unstable_mockModule('../../services/notification.service.js', () => ({ stopSellerQuickRing: jest.fn(async () => {}), 
  notifyUser, notifySeller: jest.fn(async () => {}), notifyRider: jest.fn(async () => {}), notifyAllAdmins: jest.fn(async () => {}), notifyAdmins: jest.fn(async () => {}),
  NOTIFICATION_EVENT: new Proxy({}, { get: (_target, key) => String(key) }),
}));
jest.unstable_mockModule('../../socket/rooms.js', () => ({ emitToUser: jest.fn(), emitToSeller: jest.fn(), emitToRider: jest.fn() }));
jest.unstable_mockModule('../../controllers/deliveryPartner.controller.js', () => ({ broadcastNewOrderToRiders: jest.fn(async () => {}) }));

const [bulkCtl, { protect, requireSellerSession }, { requireApprovedSeller }, { errorHandler }, { JWT_SECRET },
  { default: User }, { default: Seller }, { default: Order }, { default: Payment }, { default: Product }, { default: SellerBulkAction }] = await Promise.all([
  import('../../controllers/sellerBulkOrders.controller.js'), import('../../middlewares/auth.middleware.js'), import('../../middlewares/vendor.middleware.js'),
  import('../../middlewares/error.middleware.js'), import('../../config/jwt.js'),
  import('../../models/User.js'), import('../../models/Seller.js'), import('../../models/Order.js'), import('../../models/Payment.js'), import('../../models/Product.js'),
  import('../../models/SellerBulkAction.js'),
]);

// Mounted exactly as routes/seller.routes.js and routes/index.js do.
const app = express(); app.use(express.json());
const sellers = express.Router(); sellers.use(protect, requireSellerSession);
sellers.post('/orders/bulk-status', requireApprovedSeller, bulkCtl.bulkUpdateOrderStatus);
sellers.post('/orders/picklist', requireApprovedSeller, bulkCtl.getPicklist);
sellers.post('/orders/picklist/print-link', requireApprovedSeller, bulkCtl.createPicklistPrintLink);
sellers.post('/orders/labels', requireApprovedSeller, bulkCtl.getShippingLabels);
app.use('/api/sellers', sellers);
app.get('/api/picklist-print/:token', bulkCtl.renderPicklistPrintPage);
app.use(errorHandler);

const id = () => new mongoose.Types.ObjectId();
let db, seq = 0;
const phone = () => `97${String(10000000 + (seq += 1)).padStart(8, '0')}`;
const makeSeller = async () => {
  const user = await User.create({ name: 'Bulk Seller', phone: phone(), roles: ['buyer', 'seller'], isActive: true });
  const seller = await Seller.create({ userId: user._id, businessName: `Bulk Store ${seq}`, status: 'approved', salesChannels: ['ecommerce', 'grocery'],
    storeDetails: { name: `Bulk Store ${seq}`, pincode: '400001', city: 'Mumbai', state: 'Maharashtra', address: 'Shop 1', lat: 19.1, lng: 72.9 } });
  await User.updateOne({ _id: user._id }, { $set: { sellerId: seller._id } });
  return { user, seller, headers: { Authorization: `Bearer ${jwt.sign({ id: String(user._id), type: 'user' }, JWT_SECRET)}` } };
};
let buyer;
const makeOrder = async (seller, extra = {}) => {
  const productId = id(), variantId = id();
  return Order.create({
    orderNo: `BKM-${randomUUID().slice(0, 8)}`, userId: buyer._id, type: 'ecommerce', status: 'placed', paymentMethod: 'cod', deliveryType: 'shiprocket',
    pricing: { subtotal: 240, totalAmount: 240 },
    shippingAddress: { name: 'Asha Buyer', phone: '9876500000', line1: '12 MG Road', line2: 'Flat 3', city: 'Pune', state: 'Maharashtra', pincode: '411001' },
    items: [{ productId, variantId, sellerId: seller._id, name: 'Steel Bottle', variantName: '1 L', sku: 'SB-1L', qty: 2, price: 120 }],
    ...extra,
  });
};
const bulk = (headers, body) => request(app).post('/api/sellers/orders/bulk-status').set(headers).send(body);

beforeAll(async () => {
  db = await MongoMemoryReplSet.create({ replSet: { count: 1 } }); await mongoose.connect(db.getUri());
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
});
afterAll(async () => { await mongoose.disconnect(); await db?.stop(); });
beforeEach(async () => {
  for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
  jest.clearAllMocks();
  buyer = await User.create({ name: 'Asha Buyer', phone: phone(), roles: ['buyer'], isActive: true });
});

test('accepts every eligible order and lists the others with reasons; nothing is packed or shipped', async () => {
  const { seller, headers } = await makeSeller();
  const other = await makeSeller();
  const a = await makeOrder(seller), b = await makeOrder(seller);
  const unpaidPayment = await Payment.create({ userId: buyer._id, amount: 240, method: 'razorpay', status: 'pending' }).catch(() => null);
  const unpaid = await makeOrder(seller, { paymentMethod: 'online', ...(unpaidPayment ? { paymentId: unpaidPayment._id } : {}) });
  const cancelled = await makeOrder(seller, { status: 'cancelled' });
  const fbb = await makeOrder(seller, { deliveryMethod: 'fbb', fulfillmentOwner: 'bulkimart' });
  const quick = await makeOrder(seller, { type: 'grocery', deliveryType: 'internal' });
  const foreign = await makeOrder(other.seller);
  const ids = [a, b, unpaid, cancelled, fbb, quick, foreign].map((o) => String(o._id));

  const res = await bulk(headers, { status: 'confirmed', orderIds: [...ids, String(a._id)] }).expect(200); // duplicate counted once
  const { requested, succeeded, failed } = res.body.data;
  expect(requested).toBe(7);
  expect(succeeded.map((s) => s.orderNo).sort()).toEqual([a.orderNo, b.orderNo].sort());
  const reason = Object.fromEntries(failed.map((f) => [f.orderNo || f.orderId, f.reason]));
  expect(reason[unpaid.orderNo]).toMatch(/Payment|payment/);
  expect(reason[cancelled.orderNo]).toMatch(/Invalid status transition/);
  expect(reason[fbb.orderNo]).toMatch(/Bulkimart fulfils this order/);
  expect(reason[quick.orderNo]).toMatch(/Shop All/);
  expect(reason[String(foreign._id)]).toMatch(/not found/); // another store's order is never described

  for (const order of [a, b]) {
    const saved = await Order.findById(order._id).lean();
    expect(saved).toMatchObject({ status: 'confirmed', vendorDecision: { status: 'accepted' } });
    expect(saved.fulfillment?.readyAt).toBeUndefined(); // accepting never marks packed/ready
  }
  expect((await Order.findById(foreign._id).lean()).status).toBe('placed');
  expect((await Order.findById(quick._id).lean()).status).toBe('placed');
  expect(notifyUser).toHaveBeenCalledTimes(2); // the usual per-order customer update

  const log = await SellerBulkAction.findOne({ sellerId: seller._id, action: 'accept' }).lean();
  expect(log).toMatchObject({ requested: 7 });
  expect(log.succeeded).toHaveLength(2);
  expect(log.failed).toHaveLength(5);

  // Repeating the request changes nothing more.
  const again = await bulk(headers, { status: 'confirmed', orderIds: [String(a._id)] }).expect(200);
  expect(again.body.data.succeeded).toHaveLength(0);
  expect(again.body.data.failed[0].reason).toMatch(/Already accepted/);
});

test('start preparing needs an accepted order; preparing never dispatches', async () => {
  const { seller, headers } = await makeSeller();
  const fresh = await makeOrder(seller);
  const accepted = await makeOrder(seller, { status: 'confirmed', vendorDecision: { status: 'accepted', sellerId: seller._id, decidedAt: new Date() } });
  const res = await bulk(headers, { status: 'preparing', orderIds: [String(fresh._id), String(accepted._id)] }).expect(200);
  expect(res.body.data.succeeded.map((s) => s.orderNo)).toEqual([accepted.orderNo]);
  expect(res.body.data.failed[0].reason).toMatch(/Accept this order first/);
  expect((await Order.findById(accepted._id).lean()).status).toBe('preparing');
});

test('only accept and start preparing are allowed in bulk; limits and authentication are enforced', async () => {
  const { seller, headers } = await makeSeller();
  const order = await makeOrder(seller);
  for (const status of ['cancelled', 'dispatched', 'delivered']) await bulk(headers, { status, orderIds: [String(order._id)] }).expect(400);
  await bulk(headers, { status: 'confirmed', orderIds: [] }).expect(400);
  await bulk(headers, { status: 'confirmed', orderIds: Array.from({ length: 101 }, () => String(id())) }).expect(400);
  await request(app).post('/api/sellers/orders/bulk-status').send({ status: 'confirmed', orderIds: [String(order._id)] }).expect(401);
  expect((await Order.findById(order._id).lean()).status).toBe('placed');
});

test('the pick list sums quantities across accepted orders and builds one packing slip per order (read-only)', async () => {
  const { seller, headers } = await makeSeller();
  const accepted = { status: 'confirmed', vendorDecision: { status: 'accepted', sellerId: seller._id, decidedAt: new Date() } };
  const shared = { productId: id(), variantId: id() };
  const o1 = await makeOrder(seller, { ...accepted, items: [{ ...shared, sellerId: seller._id, name: 'Steel Bottle', variantName: '1 L', sku: 'SB-1L', qty: 2, price: 120 }] });
  const o2 = await makeOrder(seller, { ...accepted, status: 'preparing', paymentMethod: 'online', items: [{ ...shared, sellerId: seller._id, name: 'Steel Bottle', variantName: '1 L', sku: 'SB-1L', qty: 3, price: 120 }] });
  const notAccepted = await makeOrder(seller);
  const fbb = await makeOrder(seller, { ...accepted, deliveryMethod: 'fbb', fulfillmentOwner: 'bulkimart' });
  const before = await Order.find().lean();

  const res = await request(app).post('/api/sellers/orders/picklist').set(headers).send({ orderIds: [o1, o2, notAccepted, fbb].map((o) => String(o._id)) }).expect(200);
  const { lines, slips, skipped, totalUnits } = res.body.data;
  expect(lines).toEqual([expect.objectContaining({ name: 'Steel Bottle', variantName: '1 L', sku: 'SB-1L', quantity: 5 })]);
  expect(totalUnits).toBe(5);
  expect(slips.map((s) => s.orderNo).sort()).toEqual([o1.orderNo, o2.orderNo].sort());
  const codSlip = slips.find((s) => s.orderNo === o1.orderNo);
  expect(codSlip).toMatchObject({ payment: { cod: true, collect: 240 }, shipTo: { name: 'Asha Buyer', city: 'Pune', pincode: '411001' } });
  expect(slips.find((s) => s.orderNo === o2.orderNo).payment).toEqual({ cod: false });
  expect(skipped.map((s) => s.orderNo).sort()).toEqual([notAccepted.orderNo, fbb.orderNo].sort());
  expect(await Order.find().lean()).toEqual(before); // nothing changed

  // Printable page through a signed link, without a login.
  const link = await request(app).post('/api/sellers/orders/picklist/print-link').set(headers).send({ orderIds: [String(o1._id), String(o2._id)] }).expect(200);
  const page = await request(app).get(link.body.data.path).expect(200);
  expect(page.headers['cache-control']).toBe('no-store');
  expect(page.text).toMatch(/Pick list — 2 orders, 5 units/);
  expect(page.text).toMatch(/Cash on Delivery — collect ₹240\.00/);
  expect(page.text).toMatch(/Prepaid — do not collect cash/);
  await request(app).get('/api/picklist-print/not-a-token').expect(404);
});

test('a pick list never shows another store\'s orders, even through a print link', async () => {
  const mine = await makeSeller();
  const other = await makeSeller();
  const foreign = await makeOrder(other.seller, { status: 'confirmed', vendorDecision: { status: 'accepted', sellerId: other.seller._id, decidedAt: new Date() } });
  const res = await request(app).post('/api/sellers/orders/picklist').set(mine.headers).send({ orderIds: [String(foreign._id)] }).expect(200);
  expect(res.body.data.slips).toHaveLength(0);
  expect(res.body.data.skipped[0]).toMatchObject({ orderNo: null, reason: 'Order not found in your store' });
  const link = await request(app).post('/api/sellers/orders/picklist/print-link').set(mine.headers).send({ orderIds: [String(foreign._id)] }).expect(200);
  const page = await request(app).get(link.body.data.path).expect(404);
  expect(page.text).not.toMatch(/Asha Buyer/);
});

test('product model stays untouched by bulk processing (stock was taken at checkout)', async () => {
  const { seller, headers } = await makeSeller();
  const order = await makeOrder(seller);
  const before = await Product.countDocuments();
  await bulk(headers, { status: 'confirmed', orderIds: [String(order._id)] }).expect(200);
  expect(await Product.countDocuments()).toBe(before);
});

test('accept-all scope accepts all pending Shop All orders for this seller while leaving Quick Commerce, FBB, unpaid, and foreign orders untouched', async () => {
  const { seller, headers } = await makeSeller();
  const other = await makeSeller();
  const o1 = await makeOrder(seller);
  const o2 = await makeOrder(seller);
  const unpaidPayment = await Payment.create({ userId: buyer._id, amount: 240, method: 'razorpay', status: 'pending' }).catch(() => null);
  const unpaid = await makeOrder(seller, { paymentMethod: 'online', ...(unpaidPayment ? { paymentId: unpaidPayment._id } : {}) });
  const quick = await makeOrder(seller, { type: 'grocery', deliveryType: 'internal' });
  const fbb = await makeOrder(seller, { deliveryMethod: 'fbb', fulfillmentOwner: 'bulkimart' });
  const foreign = await makeOrder(other.seller);

  await bulk(headers, { status: 'preparing', scope: 'all_pending' }).expect(400);

  const res = await bulk(headers, { status: 'confirmed', scope: 'all_pending' }).expect(200);
  expect(res.body.data.requested).toBe(3); // o1, o2, unpaid
  expect(res.body.data.succeeded.map((s) => s.orderNo).sort()).toEqual([o1.orderNo, o2.orderNo].sort());
  expect(res.body.data.failed).toHaveLength(1);
  expect(res.body.data.failed[0].orderNo).toBe(unpaid.orderNo);

  expect((await Order.findById(o1._id).lean()).status).toBe('confirmed');
  expect((await Order.findById(o2._id).lean()).status).toBe('confirmed');
  expect((await Order.findById(quick._id).lean()).status).toBe('placed');
  expect((await Order.findById(fbb._id).lean()).status).toBe('placed');
  expect((await Order.findById(foreign._id).lean()).status).toBe('placed');
});

test('print labels: one label file for the selected Shiprocket orders; FBB, unbooked, delivered and foreign orders are skipped; orders do not change', async () => {
  const { seller, headers } = await makeSeller();
  const other = await makeSeller();
  const booked = (n) => ({ status: 'preparing', shiprocket: { orderId: `SR-${n}`, shipmentId: `SH-${n}`, awb: `AWB${n}`, courier: 'Delhivery', status: 'awb_assigned' } });
  const a = await makeOrder(seller, booked(1)), b = await makeOrder(seller, booked(2));
  const unbooked = await makeOrder(seller, { status: 'preparing' });
  const delivered = await makeOrder(seller, { ...booked(3), status: 'delivered' });
  const fbb = await makeOrder(seller, { ...booked(4), deliveryMethod: 'fbb', fulfillmentOwner: 'bulkimart' });
  const foreign = await makeOrder(other.seller, booked(5));
  const before = await Order.findById(a._id).lean();

  const res = await request(app).post('/api/sellers/orders/labels').set(headers)
    .send({ orderIds: [a, b, unbooked, delivered, fbb, foreign].map((o) => String(o._id)) }).expect(200);
  const { files, included, skipped } = res.body.data;
  expect(files).toHaveLength(1);
  expect(files[0].url).toMatch(/^https:\/\//);
  expect(files[0].orderNos.sort()).toEqual([a.orderNo, b.orderNo].sort());
  expect(included.map((o) => o.awb).sort()).toEqual(['AWB1', 'AWB2']);
  expect(included[0].shipmentId).toBeUndefined();
  const reason = Object.fromEntries(skipped.map((x) => [x.orderNo || x.orderId, x.reason]));
  expect(reason[unbooked.orderNo]).toMatch(/No Shiprocket shipment/);
  expect(reason[delivered.orderNo]).toMatch(/delivered/);
  expect(reason[fbb.orderNo]).toMatch(/Bulkimart prints labels/);
  expect(reason[String(foreign._id)]).toMatch(/not found/);
  expect(res.body.message).toMatch(/2 labels ready in 1 file; 4 skipped/);

  const after = await Order.findById(a._id).lean();
  expect(after.status).toBe(before.status);
  expect(after.__v).toBe(before.__v);
  const log = await SellerBulkAction.findOne({ sellerId: seller._id, action: 'labels' }).lean();
  expect(log.succeeded).toHaveLength(2);
  expect(log.failed).toHaveLength(4);

  const none = await request(app).post('/api/sellers/orders/labels').set(headers).send({ orderIds: [String(unbooked._id)] }).expect(200);
  expect(none.body.data.files).toHaveLength(0);
  expect(none.body.message).toMatch(/None of the selected orders/);
  await request(app).post('/api/sellers/orders/labels').set(headers).send({ orderIds: [] }).expect(400);
  await request(app).post('/api/sellers/orders/labels').set(headers)
    .send({ orderIds: Array.from({ length: 101 }, () => String(id())) }).expect(400);
  await request(app).post('/api/sellers/orders/labels').send({ orderIds: [String(a._id)] }).expect(401);
});
