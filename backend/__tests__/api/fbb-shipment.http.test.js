import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { requestContext } from '../../middlewares/requestContext.middleware.js';

/**
 * Seller "I've sent stock" notices (models/FbbShipment.js): information only, never stock. Retired permanently for new
 * shipments (410, no environment switch re-opens it): FBB stock comes in only through Bulkimart Pickup. Shipments
 * recorded before retirement are historical records; they stay visible and are still received normally: counting links
 * the draft receipt (still in transit); only posting it marks the shipment received.
 * Same harness as fbb.http.test.js.
 */
const notifyAllAdmins = jest.fn(async () => []);
jest.unstable_mockModule('../../services/notification.service.js', () => ({ stopSellerQuickRing: jest.fn(async () => {}), 
  notifyUser: jest.fn(async () => {}), notifySeller: jest.fn(async () => {}), notifyRider: jest.fn(async () => {}), notifyAllAdmins,
  NOTIFICATION_EVENT: new Proxy({}, { get: (_target, key) => String(key) }),
}));
jest.unstable_mockModule('../../socket/rooms.js', () => ({ emitToUser: jest.fn(), emitToSeller: jest.fn(), emitToRider: jest.fn() }));

const [sellerCtl, { default: adminRoutes }, { protect, requireRole }, { requireApprovedSeller }, { errorHandler }, { JWT_SECRET }, warehouseSvc, { saveChargeConfig },
  { default: User }, { default: Admin }, { default: Seller }, { default: Product }, { default: Warehouse }, { default: FbbShipment }, { default: WarehouseStock }] = await Promise.all([
  import('../../controllers/seller.controller.js'), import('../../routes/admin.routes.js'), import('../../middlewares/auth.middleware.js'), import('../../middlewares/vendor.middleware.js'),
  import('../../middlewares/error.middleware.js'), import('../../config/jwt.js'), import('../../services/warehouse.service.js'), import('../../services/fbbCharges.service.js'),
  import('../../models/User.js'), import('../../models/Admin.js'), import('../../models/Seller.js'), import('../../models/Product.js'), import('../../models/Warehouse.js'),
  import('../../models/FbbShipment.js'), import('../../models/WarehouseStock.js'),
]);

const app = express(); app.use(requestContext); app.use(express.json());
app.use('/api/admin', adminRoutes);
const seller = express.Router(); seller.use(protect, requireRole('seller'), requireApprovedSeller);
seller.get('/fbb', sellerCtl.getSellerFbb);
seller.post('/fbb/shipments', sellerCtl.createSellerFbbShipment);
seller.post('/fbb/shipments/:id/cancel', sellerCtl.cancelSellerFbbShipment);
app.use('/seller', seller);
app.use(errorHandler);

let db, sellerUser, sellerDoc, otherUser, admin, warehouse;
const id = () => new mongoose.Types.ObjectId();
const addActiveSubscription = async (sellerId) => mongoose.models.SellerFbbSubscription.collection.insertOne({
  _id: id(), subscriptionNo: `TEST-${id()}`, sellerId, planId: id(), planSnapshot: { name: 'Fixture FBB', durationDays: 30, includedPickups: 10 },
  status: 'paid', source: 'admin_grant', idempotencyKey: `TEST-${id()}`, amountPaise: 10000, pickupsIncluded: 10,
  pickupsUsed: 0, startsAt: new Date(Date.now() - 60_000), expiresAt: new Date(Date.now() + 30 * 86_400_000), activatedAt: new Date(), history: [],
});
const asUser = (req, user) => req.set('Authorization', `Bearer ${jwt.sign({ id: user._id, type: 'user', role: 'seller' }, JWT_SECRET)}`);
const asAdmin = (req) => req.set('Authorization', `Bearer ${jwt.sign({ id: String(admin._id), type: 'admin' }, JWT_SECRET)}`);
const FLAGS = ['DELIVERY_METHODS_ENABLED', 'FBB_ENABLED', 'WAREHOUSE_OPERATIONS_ENABLED', 'FBB_CHARGES_ENABLED'];

const makeProduct = async (sellerId, extra = {}) => {
  const product = { _id: id(), sellerId, type: 'ecommerce', category: id(), name: 'Juice', price: 50, stock: 0, isActive: true, status: 'approved', fulfillmentType: 'physical', gstRate: 0, images: [],
    deliveryMethod: 'fbb', variants: [{ _id: id(), name: 'Default', sku: `J-${randomUUID().slice(0, 6)}`, price: 50, mrp: 60, stock: 0, weight: 500, unit: 'piece' }], ...extra };
  await Product.collection.insertOne(product);
  return Product.findById(product._id).lean();
};
const send = (body, user = sellerUser) => asUser(request(app).post('/seller/fbb/shipments'), user).send({ idempotencyKey: randomUUID(), warehouseId: warehouse._id, ...body });
const line = (p, qty = 50) => ({ productId: p._id, variantId: p.variants[0]._id, qty });
/** A self-dispatch notice recorded before retirement (historical data still in the database). */
const legacyShipment = async (p, qty, extra = {}) => (await FbbShipment.create({
  shipmentNo: `SHP-20260101-${randomUUID().slice(0, 6).toUpperCase()}`, sellerId: sellerDoc._id, warehouseId: warehouse._id, idempotencyKey: randomUUID(),
  lines: [{ productId: p._id, variantId: p.variants[0]._id, productName: p.name, variantName: p.variants[0].name, qty }], pickupMode: 'seller_dispatch',
  history: [{ at: new Date(), status: 'in_transit', action: 'sent_by_seller', actorType: 'seller', actorId: sellerDoc._id }], ...extra,
})).toObject();

beforeAll(async () => {
  db = await MongoMemoryReplSet.create({ replSet: { count: 1 } }); await mongoose.connect(db.getUri());
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
});
afterAll(async () => { FLAGS.forEach((k) => delete process.env[k]); delete process.env.FBB_PICKUP_ENABLED; await mongoose.disconnect(); await db?.stop(); });
beforeEach(async () => {
  FLAGS.forEach((k) => { process.env[k] = 'true'; });
  for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
  jest.clearAllMocks();
  sellerUser = await User.create({ name: 'Fixture Seller', phone: '9876500001', roles: ['buyer', 'seller'], isActive: true });
  otherUser = await User.create({ name: 'Other Seller', phone: '9876500002', roles: ['buyer', 'seller'], isActive: true });
  const [s1, s2] = [id(), id()];
  await Seller.collection.insertMany([
    { _id: s1, userId: sellerUser._id, businessName: 'Fixture Store', status: 'approved', storeDetails: { name: 'Fixture Store', pincode: '452001', city: 'Indore', state: 'Madhya Pradesh' }, fbbPilot: { enabled: true } },
    { _id: s2, userId: otherUser._id, businessName: 'Other Store', status: 'approved', storeDetails: { name: 'Other Store', pincode: '452001', city: 'Indore', state: 'Madhya Pradesh' } },
  ]);
  sellerDoc = await Seller.findById(s1);
  await addActiveSubscription(s1);
  const a1 = id();
  await Admin.collection.insertOne({ _id: a1, name: 'Ops', email: 'ops@example.test', password: 'x', role: 'admin', permissions: ['manage_warehouse', 'manage_finance'], isActive: true });
  admin = await Admin.findById(a1);
  warehouse = await Warehouse.create({ code: 'IDR-1', name: 'Bulkimart Indore', address: { line1: 'Unit 1', city: 'Indore', state: 'Madhya Pradesh', pincode: '452001', lat: 22.7, lng: 75.85 }, phone: '9876500099' });
  await saveChargeConfig({ input: { storage: { amount: 1 }, packaging: { amount: 5, basis: 'per_order' }, fulfillment: { amount: 5, basis: 'per_unit' }, reason: 'Fixture FBB rates' }, adminId: admin._id });
});

test('a shipment recorded before self-dispatch was retired is still "on the way" on both sides, and stock does not change', async () => {
  const juice = await makeProduct(sellerDoc._id);
  const shipment = await legacyShipment(juice, 50, { courier: 'DTDC', trackingNo: 'D123', invoiceNo: 'INV-7' });
  const view = await asUser(request(app).get('/seller/fbb'), sellerUser);
  expect(view.body.data.products).toEqual([expect.objectContaining({ name: 'Juice', stage: 'on_the_way', onTheWay: 50, forSale: 0, variantOptions: [{ _id: String(juice.variants[0]._id), name: 'Default' }] })]);
  expect(view.body.data.shipments).toHaveLength(1);
  expect(view.body.data.shipments[0]).toMatchObject({ shipmentNo: shipment.shipmentNo, courier: 'DTDC', trackingNo: 'D123' });
  expect(view.body.data.shipments[0].idempotencyKey).toBeUndefined();

  const adminProducts = await asAdmin(request(app).get('/api/admin/fbb/products'));
  expect(adminProducts.body.data[0]).toMatchObject({ name: 'Juice', onTheWay: 50 });
  expect((await asAdmin(request(app).get('/api/admin/fbb/shipments?status=in_transit'))).body.data).toHaveLength(1);
  expect((await asAdmin(request(app).get('/api/admin/fbb/overview'))).body.data.counts.shipmentsOnTheWay).toBe(1);
  // Information only: nothing is sellable until the warehouse counts and posts it.
  expect(await WarehouseStock.countDocuments()).toBe(0);
  expect((await Product.findById(juice._id).lean()).variants[0].stock).toBe(0);
});

test('self-dispatch is retired for good: "I have sent stock" gets 410 whatever FBB_PICKUP_ENABLED says, and nothing is stored', async () => {
  const juice = await makeProduct(sellerDoc._id);
  for (const value of [undefined, 'false', 'true']) {
    if (value === undefined) delete process.env.FBB_PICKUP_ENABLED; else process.env.FBB_PICKUP_ENABLED = value;
    const res = await send({ lines: [line(juice, 5)], courier: 'DTDC', trackingNo: 'X1' });
    expect(res.status).toBe(410);
    expect(res.body.meta?.code || res.body.code).toBe('FBB_SELF_DISPATCH_RETIRED');
    expect(res.body.message).toMatch(/Bulkimart Pickup/);
  }
  delete process.env.FBB_PICKUP_ENABLED;
  expect(await FbbShipment.countDocuments()).toBe(0);
  expect(notifyAllAdmins).not.toHaveBeenCalled();
});

test('Bulkimart pickup requires an active subscription and expiry does not spend another pickup allowance', async () => {
  const previousStorageDir = process.env.SERVICE_STORAGE_DIR;
  const tempStorageDir = await mkdtemp(path.join(os.tmpdir(), 'bulkimart-fbb-test-'));
  process.env.SERVICE_STORAGE_DIR = tempStorageDir;
  try {
    await Seller.updateOne({ _id: sellerDoc._id }, { $set: { 'storeDetails.address': 'Unit 1, Test Road', 'storeDetails.phone': '9876500001' } });
    sellerDoc = await Seller.findById(sellerDoc._id);
    const juice = await makeProduct(sellerDoc._id);
    const { createPickupRequest } = await import('../../services/fbbShipment.service.js');
    const pickup = (key, qty = 2) => createPickupRequest({ seller: sellerDoc, input: {
      idempotencyKey: key, warehouseId: warehouse._id, lines: [line(juice, qty)], boxes: 1, totalWeightKg: 1,
      invoiceNo: 'INV-TEST', preferredPickupDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()), preferredSlot: '09-12',
    }, file: { buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, ...new Array(16).fill(0)]), originalname: 'invoice.png', mimetype: 'image/png' } });

    const accepted = await pickup(`pickup-${randomUUID()}`);
    expect(accepted.shipment).toMatchObject({ status: 'pickup_requested', pickupMode: 'bulkimart_pickup', allowanceConsumed: true });
    await mongoose.models.SellerFbbSubscription.updateMany({ sellerId: sellerDoc._id }, { $set: { expiresAt: new Date(Date.now() - 1_000) } });
    await expect(pickup(`pickup-${randomUUID()}`, 3)).rejects.toMatchObject({ meta: { code: 'FBB_SUBSCRIPTION_REQUIRED' } });
    expect(await FbbShipment.countDocuments({ sellerId: sellerDoc._id })).toBe(1);
    expect((await mongoose.models.SellerFbbSubscription.findOne({ sellerId: sellerDoc._id }).lean()).pickupsUsed).toBe(1);
  } finally {
    if (previousStorageDir === undefined) delete process.env.SERVICE_STORAGE_DIR;
    else process.env.SERVICE_STORAGE_DIR = previousStorageDir;
    await rm(tempStorageDir, { recursive: true, force: true });
  }
});

test('counting links the draft (shipment stays in transit); cancelling that draft unlinks it; only an uncounted shipment can be cancelled', async () => {
  const juice = await makeProduct(sellerDoc._id);
  const shipment = await legacyShipment(juice, 50);
  const receipt = await asAdmin(request(app).post('/api/admin/fbb/receipts')).send({ idempotencyKey: randomUUID(), warehouseId: warehouse._id, sellerId: sellerDoc._id, shipmentId: shipment._id,
    lines: [{ productId: juice._id, variantId: juice.variants[0]._id, expectedQty: 50, receivedQty: 50, acceptedQty: 50 }] });
  expect(receipt.status).toBe(200);
  // A draft is not received stock: the shipment stays in transit, linked to the draft.
  expect(await FbbShipment.findById(shipment._id).lean()).toMatchObject({ status: 'in_transit', receiptId: new mongoose.Types.ObjectId(receipt.body.data._id) });
  expect(await WarehouseStock.countDocuments()).toBe(0);
  expect((await asUser(request(app).post(`/seller/fbb/shipments/${shipment._id}/cancel`), sellerUser)).status).toBe(409);

  expect((await asAdmin(request(app).post(`/api/admin/fbb/receipts/${receipt.body.data._id}/cancel`))).status).toBe(200);
  const back = await FbbShipment.findById(shipment._id).lean();
  expect(back.status).toBe('in_transit');
  expect(back.receiptId).toBeUndefined();

  // Another seller cannot see or cancel it; the owner can.
  expect((await asUser(request(app).post(`/seller/fbb/shipments/${shipment._id}/cancel`), otherUser)).status).toBe(404);
  const cancelled = await asUser(request(app).post(`/seller/fbb/shipments/${shipment._id}/cancel`), sellerUser);
  expect(cancelled.status).toBe(200);
  expect(cancelled.body.data.status).toBe('cancelled');
});

test('a receipt for a different seller never claims this seller\'s shipment', async () => {
  const juice = await makeProduct(sellerDoc._id);
  const shipment = await legacyShipment(juice, 5);
  const other = await Seller.findOneAndUpdate({ businessName: 'Other Store' }, { $set: { fbbPilot: { enabled: true } } }, { returnDocument: 'after' });
  const theirs = await makeProduct(other._id, { name: 'Theirs' });
  const { receipt } = await warehouseSvc.createReceipt({ warehouseId: warehouse._id, sellerId: other._id, idempotencyKey: `K-${id()}`, adminId: admin._id,
    lines: [{ productId: theirs._id, variantId: theirs.variants[0]._id, receivedQty: 5, acceptedQty: 5 }] });
  const { linkShipmentToReceipt } = await import('../../services/fbbShipment.service.js');
  expect(await linkShipmentToReceipt({ shipmentId: shipment._id, receipt })).toBeNull();
  expect((await FbbShipment.findById(shipment._id).lean()).status).toBe('in_transit');
});

test('posting the counted receipt is what marks the shipment received, together with the stock', async () => {
  const juice = await makeProduct(sellerDoc._id);
  const shipment = await legacyShipment(juice, 20);
  const receipt = (await asAdmin(request(app).post('/api/admin/fbb/receipts')).send({ idempotencyKey: randomUUID(), warehouseId: warehouse._id, sellerId: sellerDoc._id, shipmentId: shipment._id,
    lines: [{ productId: juice._id, variantId: juice.variants[0]._id, expectedQty: 20, receivedQty: 20, acceptedQty: 18, damagedQty: 2 }] })).body.data;
  expect((await FbbShipment.findById(shipment._id).lean()).status).toBe('in_transit');
  const posted = await asAdmin(request(app).post(`/api/admin/fbb/receipts/${receipt._id}/post`));
  expect(posted.status).toBe(200);
  const after = await FbbShipment.findById(shipment._id).lean();
  expect(after).toMatchObject({ status: 'received' });
  expect(after.receivedAt).toBeTruthy();
  expect((await WarehouseStock.findOne({ productId: juice._id }).lean())).toMatchObject({ sellable: 18, damaged: 2 });
  // Cancelling a posted receipt is refused and never unlinks a received shipment.
  expect((await asAdmin(request(app).post(`/api/admin/fbb/receipts/${receipt._id}/cancel`))).status).toBe(409);
  expect((await FbbShipment.findById(shipment._id).lean()).status).toBe('received');
});
