import { jest } from '@jest/globals';
process.env.SHIPROCKET_MODE = 'mock';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import ExcelJS from 'exceljs';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { randomUUID } from 'node:crypto';

/**
 * Delivery method selection flow revision: the default delivery method is chosen once at seller registration,
 * every new physical Shop All product inherits it on the server (form, app and bulk upload alike), sellers
 * cannot change the default, and products change method one at a time or in bulk from the product list with the
 * existing switching rules (FBB is one-way, needs approval, charges and no open orders).
 */
const notifyAllAdmins = jest.fn(async () => {});
jest.unstable_mockModule('../../services/notification.service.js', () => ({ stopSellerQuickRing: jest.fn(async () => {}), 
  notifyUser: jest.fn(async () => {}), notifySeller: jest.fn(async () => {}), notifyRider: jest.fn(async () => {}), notifyAllAdmins, notifyAdmins: jest.fn(async () => {}),
  NOTIFICATION_EVENT: new Proxy({}, { get: (_target, key) => String(key) }),
}));
jest.unstable_mockModule('../../socket/rooms.js', () => ({ emitToUser: jest.fn(), emitToSeller: jest.fn(), emitToRider: jest.fn() }));
jest.unstable_mockModule('../../controllers/deliveryPartner.controller.js', () => ({ broadcastNewOrderToRiders: jest.fn(async () => {}) }));
jest.unstable_mockModule('../../services/cloudinary.service.js', () => ({
  uploadFileWithMeta: jest.fn(async () => ({ url: 'https://example.test/file', publicId: 'test-file', resourceType: 'raw', size: 1, format: 'pdf' })), uploadToCloudinary: jest.fn(async () => 'https://test.invalid/image.png'),
  deleteFromCloudinary: jest.fn(async () => {}),
}));

const { requireApprovedSeller } = await import('../../middlewares/vendor.middleware.js');
const { default: SellerDeliveryDefaultChange } = await import('../../models/SellerDeliveryDefaultChange.js');
const { default: SellerFbbSubscription } = await import('../../models/SellerFbbSubscription.js');
const [{ default: productRoutes }, sellerCtl, { protect, requireSellerSession }, { errorHandler }, { JWT_SECRET }, { saveChargeConfig }, deliverySvc,
  { default: User }, { default: Admin }, { default: Seller }, { default: Product }, { default: Category }, { default: Warehouse },
  { default: DeliveryMethodChange }, { default: Order }] = await Promise.all([
  import('../../routes/product.routes.js'), import('../../controllers/seller.controller.js'), import('../../middlewares/auth.middleware.js'), import('../../middlewares/error.middleware.js'),
  import('../../config/jwt.js'), import('../../services/fbbCharges.service.js'), import('../../services/deliveryMethod.service.js'),
  import('../../models/User.js'), import('../../models/Admin.js'), import('../../models/Seller.js'), import('../../models/Product.js'),
  import('../../models/Category.js'), import('../../models/Warehouse.js'), import('../../models/DeliveryMethodChange.js'), import('../../models/Order.js'),
]);

const app = express(); app.use(express.json());
app.use('/api/products', productRoutes);
// The seller endpoints exactly as routes/seller.routes.js mounts them (auth for all, no approval needed).
const sellerRoutes = express.Router(); sellerRoutes.use(protect, requireSellerSession);
sellerRoutes.post('/start', sellerCtl.startOnboarding);
sellerRoutes.get('/registration/delivery-methods', sellerCtl.getRegistrationDeliveryMethods);
sellerRoutes.post('/submit', sellerCtl.submitApplication);
sellerRoutes.get('/me', sellerCtl.getMySellerProfile);
sellerRoutes.put('/profile', sellerCtl.updateStoreProfile);
sellerRoutes.put('/delivery-default', requireApprovedSeller, sellerCtl.changeDeliveryDefault);
app.use('/api/sellers', sellerRoutes);
app.use(errorHandler);

const FLAGS = ['DELIVERY_METHODS_ENABLED', 'FBB_ENABLED', 'WAREHOUSE_OPERATIONS_ENABLED', 'FBB_CHARGES_ENABLED', 'FBB_ALL_SELLERS_ENABLED'];
const id = () => new mongoose.Types.ObjectId();
const image = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('fixture image')]);
let db, admin, ecomLeaf, groceryLeaf, food, snacks;
let phoneSeq = 0;
const nextPhone = () => `98${String(76500000 + (phoneSeq += 1)).padStart(8, '0')}`;
const bearer = (user) => ({ Authorization: `Bearer ${jwt.sign({ id: String(user._id), type: 'user' }, JWT_SECRET)}` });

/** An approved seller (or any status) with optional default method, Self Delivery area and FBB pilot. */
const makeSeller = async (extra = {}) => {
  const user = await User.create({ name: 'Fixture Seller', phone: nextPhone(), roles: ['buyer', 'seller'], isActive: true });
  const sellerId = id();
  await Seller.collection.insertOne({ _id: sellerId, userId: user._id, businessName: `Store ${phoneSeq}`, status: 'approved', salesChannels: ['ecommerce', 'grocery'],
    storeDetails: { name: `Store ${phoneSeq}`, pincode: '400001', city: 'Mumbai', state: 'Maharashtra', lat: 19.1, lng: 72.9 }, ...extra });
  await User.updateOne({ _id: user._id }, { $set: { sellerId } });
  // FBB-enabled sellers also hold an active paid FBB subscription, which new FBB products and conversions need
  // (fbbSubscription.service.js; its own rules are tested in fbb-subscription-qa). These tests check delivery methods.
  if (extra.fbbPilot?.enabled) {
    const now = Date.now();
    await SellerFbbSubscription.collection.insertOne({ _id: id(), subscriptionNo: `DM-${randomUUID().slice(0, 8)}`, sellerId, planId: id(),
      planSnapshot: { name: 'Fixture', durationDays: 30, includedPickups: 5, pricePaise: 49900, version: 1 }, status: 'paid', source: 'admin_grant',
      idempotencyKey: `DM-${randomUUID()}`, amountPaise: 0, pickupsIncluded: 5, pickupsUsed: 0, startsAt: new Date(now - 86400000),
      expiresAt: new Date(now + 29 * 86400000), activatedAt: new Date(now - 86400000), history: [], createdAt: new Date(now - 86400000) });
  }
  return { user, seller: await Seller.findById(sellerId), headers: bearer(user) };
};
const makeProduct = async (seller, extra = {}) => {
  const product = { _id: id(), sellerId: seller._id, type: 'ecommerce', category: ecomLeaf._id, name: `Item ${randomUUID().slice(0, 4)}`, price: 100, stock: 5, isActive: true, status: 'approved',
    fulfillmentType: 'physical', gstRate: 0, images: ['https://test.invalid/p.png'], isDeleted: false,
    variants: [{ _id: id(), name: 'One', sku: `S-${randomUUID().slice(0, 6)}`, price: 100, mrp: 100, stock: 5, weight: 500, unit: 'piece' }], ...extra };
  await Product.collection.insertOne(product);
  return product;
};
const createViaForm = (headers, fields = {}) => {
  let req = request(app).post('/api/products').set(headers)
    .field('type', fields.type || 'ecommerce')
    .field('name', fields.name || 'Fixture Product')
    .field('category', String(fields.category || ecomLeaf._id))
    .field('variants', JSON.stringify(fields.variants || [{ name: 'Default', price: 100, mrp: 120, stock: 7, unit: 'piece' }]));
  for (const [key, value] of Object.entries(fields.extra || {})) req = req.field(key, value);
  return req.attach('images', image, 'p.jpg');
};
const methodOf = async (productId) => (await Product.findById(productId).lean()).deliveryMethod || 'easy_ship';

beforeAll(async () => {
  db = await MongoMemoryReplSet.create({ replSet: { count: 1 } }); await mongoose.connect(db.getUri());
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
});
afterAll(async () => { FLAGS.forEach((k) => delete process.env[k]); await mongoose.disconnect(); await db?.stop(); });
beforeEach(async () => {
  FLAGS.forEach((k) => delete process.env[k]); // permanent features: on by default
  for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
  jest.clearAllMocks();
  const adminId = id();
  await Admin.collection.insertOne({ _id: adminId, name: 'Ops', email: 'ops@example.test', password: 'x', role: 'admin', permissions: ['manage_warehouse', 'manage_finance'], isActive: true });
  admin = await Admin.findById(adminId);
  const parent = await Category.create({ defaultGstRate: 18,  name: 'Home', slug: 'home', type: 'ecommerce', isActive: true });
  ecomLeaf = await Category.create({ defaultGstRate: 18,  name: 'Lamps', slug: 'lamps', type: 'ecommerce', parent: parent._id, isActive: true });
  groceryLeaf = await Category.create({ defaultGstRate: 18,  name: 'Vegetables', slug: 'vegetables', type: 'grocery', isActive: true });
  food = await Category.create({ defaultGstRate: 18,  name: 'Food', slug: 'food', type: 'ecommerce', isActive: true });
  snacks = await Category.create({ defaultGstRate: 18,  name: 'Snacks', slug: 'snacks', type: 'ecommerce', parent: food._id, isActive: true });
  await Warehouse.create({ code: 'MUM-1', name: 'Bulkimart Mumbai', address: { line1: 'Unit 4', city: 'Mumbai', state: 'Maharashtra', pincode: '400070', lat: 19.07, lng: 72.88 }, phone: '9876500099', shiprocketPickupLocation: 'BKM-MUM' });
  await saveChargeConfig({ input: { storage: { amount: 1 }, packaging: { amount: 4, basis: 'per_order' }, fulfillment: { amount: 2, basis: 'per_unit' }, reason: 'Fixture FBB rates' }, adminId: admin._id });
});

/* --------------------------------------------------------------------------------------- registration --------- */

describe('seller registration', () => {
  const registering = async (status = 'incomplete', extra = {}) => makeSeller({ status, onboardingStep: 5, ...extra });

  test('the registration options describe all three methods with COD rules, duties and the FBB charges', async () => {
    const { headers } = await registering();
    const res = await request(app).get('/api/sellers/registration/delivery-methods').set(headers).expect(200);
    expect(res.body.data.options.map((o) => o.value)).toEqual(['easy_ship', 'self_delivery', 'fbb']);
    const [easy, self, fbb] = res.body.data.options;
    expect(easy).toMatchObject({ available: true, cod: expect.stringMatching(/Cash on Delivery/) });
    expect(self).toMatchObject({ prepaidOnly: true, cod: expect.stringMatching(/Prepaid .* only/i) });
    expect(fbb).toMatchObject({ requiresApproval: true, requiresChargeAcceptance: true, charges: expect.stringMatching(/storage, packaging and fulfilment/) });
    expect(res.body.data.fbbCharges.current).toMatchObject({ version: 1 });
    expect(res.body.data.changeableLater).toBe(true);
  });

  test('submitting a Shop All application without a default delivery method is refused', async () => {
    const { headers, seller } = await registering();
    const res = await request(app).post('/api/sellers/submit').set(headers).expect(400);
    expect(res.body.message).toMatch(/default delivery method/);
    expect((await Seller.findById(seller._id).lean()).status).toBe('incomplete');
  });

  test('a Quick Commerce-only application needs no delivery method and refuses one', async () => {
    const { headers } = await registering('incomplete', { salesChannels: ['grocery'] });
    await request(app).post('/api/sellers/start').set(headers).send({ salesChannels: ['grocery'], defaultDeliveryMethod: 'easy_ship' }).expect(400);
    await request(app).post('/api/sellers/start').set(headers).send({ salesChannels: ['grocery'], quickRadiusKm: 5 }).expect(200);
    await request(app).post('/api/sellers/submit').set(headers).expect(200);
  });

  test('a Quick Commerce application must give its Quick delivery radius before submitting', async () => {
    const { headers, seller } = await registering('incomplete', { salesChannels: ['grocery'] });
    await request(app).post('/api/sellers/start').set(headers).send({ salesChannels: ['grocery'] }).expect(200);
    const res = await request(app).post('/api/sellers/submit').set(headers).expect(400);
    expect(res.body.message).toMatch(/deliver Quick Commerce orders/);
    await request(app).post('/api/sellers/start').set(headers).send({ salesChannels: ['grocery'], quickRadiusKm: 500 }).expect(400);
    await request(app).post('/api/sellers/start').set(headers).send({ salesChannels: ['grocery'], quickRadiusKm: 4.5 }).expect(200);
    expect((await Seller.findById(seller._id).lean()).quickRadiusKm).toBe(4.5);
    await request(app).post('/api/sellers/submit').set(headers).expect(200);
  });

  test.each([
    ['easy_ship', {}],
    ['self_delivery', {}],
    ['fbb', { fbbChargesAccepted: true }],
  ])('registers with %s as the default and submits', async (method, extra) => {
    const { headers, seller } = await registering();
    const start = await request(app).post('/api/sellers/start').set(headers).send({ salesChannels: ['ecommerce'], defaultDeliveryMethod: method, ...extra }).expect(200);
    expect(start.body.seller.defaultDeliveryMethod).toBe(method);
    await request(app).post('/api/sellers/submit').set(headers).expect(200);
    const saved = await Seller.findById(seller._id).lean();
    expect(saved).toMatchObject({ status: 'pending', defaultDeliveryMethod: method });
    expect(saved.defaultDeliveryMethodSetAt).toBeInstanceOf(Date);
    if (method === 'fbb') {
      expect(saved.fbbRegistration).toMatchObject({ chargeVersionAccepted: 1 });
      expect(saved.fbbPilot?.enabled).not.toBe(true); // choosing FBB never grants FBB
    } else expect(saved.fbbRegistration).toBeUndefined();
  });

  test('FBB needs the charges accepted and an unknown method is refused', async () => {
    const { headers } = await registering();
    const refused = await request(app).post('/api/sellers/start').set(headers).send({ salesChannels: ['ecommerce'], defaultDeliveryMethod: 'fbb' }).expect(400);
    expect(refused.body.message).toMatch(/Accept the Fulfilled by Bulkimart charges/);
    await request(app).post('/api/sellers/start').set(headers).send({ salesChannels: ['ecommerce'], defaultDeliveryMethod: 'drone' }).expect(400);
  });

  test('the default is fixed once the application is submitted; resending the same value is harmless', async () => {
    const { headers, seller } = await registering('pending', { defaultDeliveryMethod: 'self_delivery', salesChannels: ['ecommerce'] });
    const res = await request(app).post('/api/sellers/start').set(headers).send({ salesChannels: ['ecommerce'], defaultDeliveryMethod: 'easy_ship' }).expect(409);
    expect(res.body.message).toMatch(/set at registration/);
    await request(app).post('/api/sellers/start').set(headers).send({ salesChannels: ['ecommerce'], defaultDeliveryMethod: 'self_delivery' }).expect(200);
    expect((await Seller.findById(seller._id).lean()).defaultDeliveryMethod).toBe('self_delivery');
  });

  test('an existing seller with no registered default reads as Easy Ship and cannot pick another one', async () => {
    const { headers, seller } = await makeSeller();
    const me = await request(app).get('/api/sellers/me').set(headers).expect(200);
    expect(me.body.deliveryDefault).toMatchObject({ method: 'easy_ship', registered: false, changeable: true, status: 'active' });
    await request(app).post('/api/sellers/start').set(headers).send({ salesChannels: ['ecommerce', 'grocery'], defaultDeliveryMethod: 'fbb', fbbChargesAccepted: true }).expect(409);
    expect((await Seller.findById(seller._id).lean()).defaultDeliveryMethod).toBeUndefined();
  });

  test('switched off: only Easy Ship can be chosen at registration', async () => {
    process.env.DELIVERY_METHODS_ENABLED = 'false';
    const { headers } = await registering();
    await request(app).post('/api/sellers/start').set(headers).send({ salesChannels: ['ecommerce'], defaultDeliveryMethod: 'self_delivery' }).expect(409);
    await request(app).post('/api/sellers/start').set(headers).send({ salesChannels: ['ecommerce'], defaultDeliveryMethod: 'easy_ship' }).expect(200);
    process.env.DELIVERY_METHODS_ENABLED = 'true'; process.env.FBB_ENABLED = 'false';
    await request(app).post('/api/sellers/start').set(headers).send({ salesChannels: ['ecommerce'], defaultDeliveryMethod: 'fbb', fbbChargesAccepted: true }).expect(409);
  });
});

/* ------------------------------------------------------------------------------------ profile is read-only ----- */

describe('seller profile', () => {
  test('the profile shows the default read-only and refuses any attempt to change it', async () => {
    const { headers, seller } = await makeSeller({ defaultDeliveryMethod: 'fbb' });
    const me = await request(app).get('/api/sellers/me').set(headers).expect(200);
    expect(me.body.deliveryDefault).toMatchObject({ method: 'fbb', label: 'Fulfilled by Bulkimart', registered: true, changeable: true, status: 'pending_approval' });
    expect(me.body.deliveryDefault.nextSteps.join(' ')).toMatch(/approves Fulfilled by Bulkimart/);
    expect(me.body.deliveryDefault.nextSteps.join(' ')).not.toMatch(/receives and verifies/); // later steps show once approved
    for (const body of [{ defaultDeliveryMethod: 'easy_ship' }, { fbbPilot: { enabled: true } }, { fbbRegistration: {} }]) {
      const res = await request(app).put('/api/sellers/profile').set(headers).send({ name: 'Renamed', ...body }).expect(400);
      expect(res.body.message).toMatch(/cannot be changed through profile editing/);
    }
    const saved = await Seller.findById(seller._id).lean();
    expect(saved.defaultDeliveryMethod).toBe('fbb');
    expect(saved.fbbPilot).toBeUndefined();
  });

  test('a Self Delivery default without a delivery area says what to do next', async () => {
    const { headers } = await makeSeller({ defaultDeliveryMethod: 'self_delivery' });
    const me = await request(app).get('/api/sellers/me').set(headers).expect(200);
    expect(me.body.deliveryDefault).toMatchObject({ method: 'self_delivery', status: 'area_required' });
  });
});

/* ------------------------------------------------------------------ changing the default after approval ------- */

describe('an approved seller changes the default delivery method', () => {
  const change = (headers, body) => request(app).put('/api/sellers/delivery-default').set(headers).send(body);

  test('FBB (awaiting approval) → Easy Ship: new products use Easy Ship, FBB products stay, the application is withdrawn', async () => {
    const { headers, seller } = await makeSeller({ defaultDeliveryMethod: 'fbb', fbbRegistration: { requestedAt: new Date(), chargeVersionAccepted: 1, applicationStatus: 'pending' } });
    const fbbProduct = await makeProduct(seller, { deliveryMethod: 'fbb' });
    const res = await change(headers, { method: 'easy_ship' }).expect(200);
    expect(res.body.data).toMatchObject({ changed: true, from: 'fbb', to: 'easy_ship', deliveryDefault: { method: 'easy_ship', status: 'active', changeable: true } });
    const saved = await Seller.findById(seller._id).lean();
    expect(saved.defaultDeliveryMethod).toBe('easy_ship');
    expect(saved.fbbRegistration).toBeUndefined();
    expect(await methodOf(fbbProduct._id)).toBe('fbb');
    expect(await SellerDeliveryDefaultChange.findOne({ sellerId: seller._id }).lean()).toMatchObject({ from: 'fbb', to: 'easy_ship', actorType: 'seller', fbbApplicationWithdrawn: true });
    expect(notifyAllAdmins).toHaveBeenCalledWith(expect.objectContaining({ title: 'Seller left FBB as default' }));
    const created = await createViaForm(headers).expect(201);
    expect(created.body.product.deliveryMethod || 'easy_ship').toBe('easy_ship');
  });

  test('an approved FBB store leaving FBB keeps its FBB approval', async () => {
    const { headers, seller } = await makeSeller({ defaultDeliveryMethod: 'fbb', fbbPilot: { enabled: true }, fbbRegistration: { applicationStatus: 'approved' } });
    await change(headers, { method: 'easy_ship' }).expect(200);
    expect((await Seller.findById(seller._id).lean()).fbbRegistration).toMatchObject({ applicationStatus: 'approved' });
  });

  test('Self Delivery needs the delivery area first', async () => {
    const { headers, seller } = await makeSeller({ defaultDeliveryMethod: 'easy_ship' });
    const refused = await change(headers, { method: 'self_delivery' }).expect(409);
    expect(refused.body.message).toMatch(/Self Delivery area/);
    await Seller.updateOne({ _id: seller._id }, { $set: { selfDelivery: { states: ['Maharashtra'] } } });
    await change(headers, { method: 'self_delivery' }).expect(200);
    expect((await Seller.findById(seller._id).lean()).defaultDeliveryMethod).toBe('self_delivery');
  });

  test('FBB needs the charges accepted and files an application; a store already approved for FBB stays approved', async () => {
    const { headers, seller } = await makeSeller();
    await change(headers, { method: 'fbb' }).expect(400);
    await change(headers, { method: 'fbb', fbbChargesAccepted: true, acceptedChargeVersion: 99 }).expect(409);
    const res = await change(headers, { method: 'fbb', fbbChargesAccepted: true, acceptedChargeVersion: 1 }).expect(200);
    expect(res.body.data.deliveryDefault).toMatchObject({ method: 'fbb', status: 'pending_approval' });
    const saved = await Seller.findById(seller._id).lean();
    expect(saved.fbbRegistration).toMatchObject({ applicationStatus: 'pending', chargeVersionAccepted: 1 });
    expect(saved.fbbPilot?.enabled).not.toBe(true);
    expect(notifyAllAdmins).toHaveBeenCalledWith(expect.objectContaining({ title: 'Seller chose FBB as default' }));

    const approved = await makeSeller({ fbbPilot: { enabled: true } });
    await change(approved.headers, { method: 'fbb', fbbChargesAccepted: true }).expect(200);
    expect((await Seller.findById(approved.seller._id).lean()).fbbRegistration).toMatchObject({ applicationStatus: 'approved' });
  });

  test('choosing the current method changes nothing; unknown methods are refused', async () => {
    const { headers, seller } = await makeSeller({ defaultDeliveryMethod: 'easy_ship' });
    const res = await change(headers, { method: 'easy_ship' }).expect(200);
    expect(res.body.data.changed).toBe(false);
    await change(headers, { method: 'drone' }).expect(400);
    expect(await SellerDeliveryDefaultChange.countDocuments({ sellerId: seller._id })).toBe(0);
  });

  test('only approved Shop All sellers, and only Easy Ship while delivery methods are switched off', async () => {
    const pending = await makeSeller({ status: 'pending', defaultDeliveryMethod: 'fbb' });
    await change(pending.headers, { method: 'easy_ship' }).expect(403);
    const quick = await makeSeller({ salesChannels: ['grocery'] });
    await change(quick.headers, { method: 'easy_ship' }).expect(400);
    process.env.DELIVERY_METHODS_ENABLED = 'false';
    const { headers } = await makeSeller({ defaultDeliveryMethod: 'self_delivery', selfDelivery: { states: ['Maharashtra'] } });
    await change(headers, { method: 'fbb', fbbChargesAccepted: true }).expect(409);
    await change(headers, { method: 'easy_ship' }).expect(200);
  });
});

/* -------------------------------------------------------------------------------- product creation ------------- */

describe('new products inherit the seller default', () => {
  test('Self Delivery default: a new Shop All product is Self Delivery whatever the client sends', async () => {
    const { headers, seller } = await makeSeller({ defaultDeliveryMethod: 'self_delivery', selfDelivery: { states: ['Maharashtra'] } });
    const res = await createViaForm(headers, { extra: { deliveryMethod: 'easy_ship' } }).expect(201);
    expect(res.body.product.deliveryMethod).toBe('self_delivery');
    expect(await DeliveryMethodChange.findOne({ productId: res.body.product._id }).lean()).toMatchObject({ from: 'easy_ship', to: 'self_delivery', source: 'product_create' });
    expect((await Seller.findById(seller._id).lean()).defaultDeliveryMethod).toBe('self_delivery');
  });

  test('Self Delivery default without a delivery area: the product is refused, not created as Easy Ship', async () => {
    const { headers } = await makeSeller({ defaultDeliveryMethod: 'self_delivery' });
    const res = await createViaForm(headers).expect(409);
    expect(res.body.message).toMatch(/Self Delivery area/);
    expect(await Product.countDocuments()).toBe(0);
  });

  test('Easy Ship default: a client-sent Self Delivery or FBB is ignored', async () => {
    const { headers } = await makeSeller({ defaultDeliveryMethod: 'easy_ship', selfDelivery: { states: ['Maharashtra'] }, fbbPilot: { enabled: true } });
    const self = await createViaForm(headers, { name: 'Lamp A', extra: { deliveryMethod: 'self_delivery' } }).expect(201);
    const fbb = await createViaForm(headers, { name: 'Lamp B', extra: { deliveryMethod: 'fbb', fbbChargeVersion: '1' } }).expect(201);
    expect(self.body.product.deliveryMethod).toBeUndefined();
    expect(fbb.body.product.deliveryMethod).toBeUndefined();
    expect(fbb.body.product.stock).toBe(7);
  });

  test('FBB default awaiting approval: no product is created, and it never falls back to Easy Ship', async () => {
    const { headers } = await makeSeller({ defaultDeliveryMethod: 'fbb' });
    const res = await createViaForm(headers, { extra: { fbbChargeVersion: '1' } }).expect(403);
    expect(res.body.message).toMatch(/awaiting approval/);
    expect(await Product.countDocuments()).toBe(0);
  });

  test('FBB default once approved: the charges must be accepted; stock starts at 0 (warehouse-verified only)', async () => {
    const { headers } = await makeSeller({ defaultDeliveryMethod: 'fbb', fbbPilot: { enabled: true } });
    await createViaForm(headers).expect(409); // no accepted charge version
    await createViaForm(headers, { extra: { fbbChargeVersion: '7' } }).expect(409); // stale version
    const res = await createViaForm(headers, { extra: { fbbChargeVersion: '1' } }).expect(201);
    expect(res.body.product).toMatchObject({ deliveryMethod: 'fbb', stock: 0, fbb: { chargeConfigVersionAccepted: 1, fromMethod: 'new_listing' } });
    expect(res.body.product.variants.every((v) => v.stock === 0)).toBe(true);
    expect(notifyAllAdmins).toHaveBeenCalledTimes(1); // the existing "New FBB product" warehouse alert
  });

  test('FBB default: Quick Commerce products are unaffected', async () => {
    const { headers } = await makeSeller({ defaultDeliveryMethod: 'fbb' });
    const res = await createViaForm(headers, { type: 'grocery', category: groceryLeaf._id }).expect(201);
    expect(res.body.product.deliveryMethod).toBeUndefined();
    expect(res.body.product.stock).toBe(7);
  });

  test('existing seller without a default: new products are Easy Ship and existing products keep their methods', async () => {
    const { headers, seller } = await makeSeller({ selfDelivery: { states: ['Maharashtra'] }, fbbPilot: { enabled: true } });
    const easy = await makeProduct(seller);
    const self = await makeProduct(seller, { deliveryMethod: 'self_delivery' });
    const fbb = await makeProduct(seller, { deliveryMethod: 'fbb', stock: 0 });
    const res = await createViaForm(headers).expect(201);
    expect(res.body.product.deliveryMethod).toBeUndefined();
    expect([await methodOf(easy._id), await methodOf(self._id), await methodOf(fbb._id)]).toEqual(['easy_ship', 'self_delivery', 'fbb']);
  });

  test('switched off: a Self Delivery default cannot add products until it is back on', async () => {
    process.env.DELIVERY_METHODS_ENABLED = 'false';
    const { headers } = await makeSeller({ defaultDeliveryMethod: 'self_delivery', selfDelivery: { states: ['Maharashtra'] } });
    const res = await createViaForm(headers).expect(409);
    expect(res.body.message).toMatch(/paused/);
  });

  test('the product form options report the seller default', async () => {
    const { headers } = await makeSeller({ defaultDeliveryMethod: 'self_delivery' });
    const res = await request(app).get('/api/products/seller/delivery-methods').set(headers).expect(200);
    expect(res.body.data.sellerDefault).toBe('self_delivery');
  });
});

/* ------------------------------------------------------------------------- individual change ------------------ */

describe('Change Delivery Method (one product)', () => {
  const change = (headers, productId, body) => request(app).post(`/api/products/${productId}/delivery-method`).set(headers).send(body);

  test('Easy Ship ⇄ Self Delivery is allowed, audited, and never changes the seller default', async () => {
    const { headers, seller } = await makeSeller({ defaultDeliveryMethod: 'easy_ship', selfDelivery: { states: ['Maharashtra'] } });
    const product = await makeProduct(seller);
    const res = await change(headers, product._id, { deliveryMethod: 'self_delivery' }).expect(200);
    expect(res.body.data).toMatchObject({ changed: true, from: 'easy_ship', to: 'self_delivery' });
    await change(headers, product._id, { deliveryMethod: 'easy_ship' }).expect(200);
    expect(await methodOf(product._id)).toBe('easy_ship');
    const history = await DeliveryMethodChange.find({ productId: product._id }).sort({ createdAt: 1 }).lean();
    expect(history.map((h) => [h.from, h.to, h.source, String(h.sellerId)])).toEqual([
      ['easy_ship', 'self_delivery', 'method_change', String(seller._id)], ['self_delivery', 'easy_ship', 'method_change', String(seller._id)]]);
    expect((await Seller.findById(seller._id).lean()).defaultDeliveryMethod).toBe('easy_ship');
    expect(notifyAllAdmins).not.toHaveBeenCalled(); // no admin notification for Easy Ship / Self Delivery changes
  });

  test('FBB cannot go back to Easy Ship or Self Delivery', async () => {
    const { headers, seller } = await makeSeller({ selfDelivery: { states: ['Maharashtra'] }, fbbPilot: { enabled: true } });
    const product = await makeProduct(seller, { deliveryMethod: 'fbb', stock: 0 });
    for (const deliveryMethod of ['easy_ship', 'self_delivery']) {
      const res = await change(headers, product._id, { deliveryMethod }).expect(409);
      expect(res.body.message).toMatch(/cannot be moved back/);
    }
    expect(await methodOf(product._id)).toBe('fbb');
  });

  test('Easy Ship → FBB uses the conversion: approval, confirmation and the current charge version', async () => {
    const pending = await makeSeller();
    const p1 = await makeProduct(pending.seller);
    await change(pending.headers, p1._id, { deliveryMethod: 'fbb', confirm: true, acceptedChargeVersion: 1 }).expect(403); // not FBB-approved

    const { headers, seller } = await makeSeller({ fbbPilot: { enabled: true } });
    const product = await makeProduct(seller);
    await change(headers, product._id, { deliveryMethod: 'fbb', acceptedChargeVersion: 1 }).expect(400); // not confirmed
    await change(headers, product._id, { deliveryMethod: 'fbb', confirm: true, acceptedChargeVersion: 7 }).expect(409);
    const res = await change(headers, product._id, { deliveryMethod: 'fbb', confirm: true, acceptedChargeVersion: 1 }).expect(200);
    expect(res.body.data).toMatchObject({ changed: true, from: 'easy_ship', to: 'fbb' });
    expect(await Product.findById(product._id).lean()).toMatchObject({ deliveryMethod: 'fbb', stock: 0 });
    expect(await DeliveryMethodChange.findOne({ productId: product._id }).lean()).toMatchObject({ from: 'easy_ship', to: 'fbb', source: 'method_change' });
  });

  test('Self Delivery needs the delivery area; another seller\'s product and requests without a login are refused', async () => {
    const { headers, seller } = await makeSeller();
    const product = await makeProduct(seller);
    const area = await change(headers, product._id, { deliveryMethod: 'self_delivery' }).expect(409);
    expect(area.body.message).toMatch(/Self Delivery area/);
    const other = await makeSeller({ selfDelivery: { states: ['Maharashtra'] } });
    await change(other.headers, product._id, { deliveryMethod: 'self_delivery' }).expect(403);
    await request(app).post(`/api/products/${product._id}/delivery-method`).send({ deliveryMethod: 'self_delivery' }).expect(401);
    expect(await methodOf(product._id)).toBe('easy_ship');
  });

  test('switched off: only moving back to Easy Ship remains possible', async () => {
    const { headers, seller } = await makeSeller({ selfDelivery: { states: ['Maharashtra'] } });
    const easy = await makeProduct(seller);
    const self = await makeProduct(seller, { deliveryMethod: 'self_delivery' });
    process.env.DELIVERY_METHODS_ENABLED = 'false';
    await change(headers, easy._id, { deliveryMethod: 'self_delivery' }).expect(400);
    await change(headers, self._id, { deliveryMethod: 'easy_ship' }).expect(200);
  });

  test('orders already placed keep the method they were bought under', async () => {
    const { headers, seller } = await makeSeller({ selfDelivery: { states: ['Maharashtra'] } });
    const product = await makeProduct(seller);
    const orderId = id();
    await Order.collection.insertOne({ _id: orderId, orderNo: 'BKM-FIXTURE-1', userId: id(), type: 'ecommerce', status: 'delivered', paymentMethod: 'online',
      deliveryMethod: 'easy_ship', fulfillmentOwner: 'seller', total: 100,
      items: [{ productId: product._id, variantId: product.variants[0]._id, sellerId: seller._id, name: product.name, qty: 1, price: 100, deliveryMethod: 'easy_ship' }] });
    const before = await Order.collection.findOne({ _id: orderId });
    await change(headers, product._id, { deliveryMethod: 'self_delivery' }).expect(200);
    expect(await Order.collection.findOne({ _id: orderId })).toEqual(before);
  });
});

/* ------------------------------------------------------------------------------- bulk change ------------------- */

describe('Change Delivery Method (bulk)', () => {
  const bulk = (headers, body) => request(app).post('/api/products/delivery-method/bulk').set(headers).send(body);

  test('mixed selection: eligible products change, the rest are skipped with reasons', async () => {
    const { headers, seller } = await makeSeller({ defaultDeliveryMethod: 'easy_ship', selfDelivery: { states: ['Maharashtra'] } });
    const other = await makeSeller();
    const a = await makeProduct(seller, { name: 'Easy A' });
    const b = await makeProduct(seller, { name: 'Easy B' });
    const fbb = await makeProduct(seller, { name: 'Warehouse lamp', deliveryMethod: 'fbb', stock: 0 });
    const already = await makeProduct(seller, { name: 'Already self', deliveryMethod: 'self_delivery' });
    const quick = await makeProduct(seller, { name: 'Tomatoes', type: 'grocery', category: groceryLeaf._id });
    const ebook = await makeProduct(seller, { name: 'Guide', fulfillmentType: 'digital' });
    const foreign = await makeProduct(other.seller, { name: 'Not mine' });
    const ids = [a, b, fbb, already, quick, ebook, foreign].map((p) => String(p._id));
    const res = await bulk(headers, { deliveryMethod: 'self_delivery', productIds: [...ids, String(a._id)] }).expect(200); // a duplicate id counts once
    const { requested, updated, skipped } = res.body.data;
    expect(requested).toBe(7);
    expect(updated.map((u) => u.name).sort()).toEqual(['Easy A', 'Easy B']);
    const reasons = Object.fromEntries(skipped.map((s) => [s.name || s.productId, s.reason]));
    expect(reasons['Warehouse lamp']).toMatch(/cannot be moved back/);
    expect(reasons['Already self']).toMatch(/Already Self Delivery/);
    expect(reasons.Tomatoes).toMatch(/physical E-Commerce/);
    expect(reasons.Guide).toMatch(/physical E-Commerce/);
    expect(reasons[String(foreign._id)]).toMatch(/not found/); // another store's product: no name leaked
    expect(await methodOf(foreign._id)).toBe('easy_ship');
    expect(await methodOf(fbb._id)).toBe('fbb');
    expect(await DeliveryMethodChange.countDocuments({ source: 'bulk_method_change' })).toBe(2);
    expect((await Seller.findById(seller._id).lean()).defaultDeliveryMethod).toBe('easy_ship');
    expect(notifyAllAdmins).not.toHaveBeenCalled();
    // Repeating the same request changes nothing more.
    const again = await bulk(headers, { deliveryMethod: 'self_delivery', productIds: ids }).expect(200);
    expect(again.body.data.updated).toHaveLength(0);
  });

  test('bulk FBB: each product is converted on its own; one with open orders is skipped, the rest convert', async () => {
    const { headers, seller } = await makeSeller({ defaultDeliveryMethod: 'self_delivery', selfDelivery: { states: ['Maharashtra'] }, fbbPilot: { enabled: true } });
    const free = await makeProduct(seller, { name: 'Free', deliveryMethod: 'self_delivery' });
    const busy = await makeProduct(seller, { name: 'Busy' });
    await Order.collection.insertOne({ _id: id(), orderNo: 'BKM-FIXTURE-2', userId: id(), type: 'ecommerce', status: 'placed', paymentMethod: 'online', total: 100,
      items: [{ productId: busy._id, variantId: busy.variants[0]._id, sellerId: seller._id, name: 'Busy', qty: 1, price: 100 }] });
    await bulk(headers, { deliveryMethod: 'fbb', acceptedChargeVersion: 1, productIds: [String(free._id)] }).expect(400); // not confirmed
    await bulk(headers, { deliveryMethod: 'fbb', confirm: true, acceptedChargeVersion: 9, productIds: [String(free._id)] }).expect(409); // stale charges: nothing touched
    expect(await methodOf(free._id)).toBe('self_delivery');
    const res = await bulk(headers, { deliveryMethod: 'fbb', confirm: true, acceptedChargeVersion: 1, productIds: [String(free._id), String(busy._id)] }).expect(200);
    expect(res.body.data.updated.map((u) => u.name)).toEqual(['Free']);
    expect(res.body.data.skipped).toEqual([expect.objectContaining({ name: 'Busy', code: 'FBB_ACTIVE_ORDERS' })]);
    expect(await Product.findById(free._id).lean()).toMatchObject({ deliveryMethod: 'fbb', stock: 0 });
    expect(await methodOf(busy._id)).toBe('easy_ship');
    expect((await Seller.findById(seller._id).lean()).defaultDeliveryMethod).toBe('self_delivery');
  });

  test('bulk FBB is refused as a whole for a seller FBB is not approved for', async () => {
    const { headers, seller } = await makeSeller({ defaultDeliveryMethod: 'fbb' });
    const p = await makeProduct(seller);
    await bulk(headers, { deliveryMethod: 'fbb', confirm: true, acceptedChargeVersion: 1, productIds: [String(p._id)] }).expect(403);
    expect(await methodOf(p._id)).toBe('easy_ship');
  });

  test('limits and authentication', async () => {
    const { headers } = await makeSeller({ selfDelivery: { states: ['Maharashtra'] } });
    await bulk(headers, { deliveryMethod: 'self_delivery', productIds: [] }).expect(400);
    await bulk(headers, { deliveryMethod: 'self_delivery', productIds: Array.from({ length: 201 }, () => String(id())) }).expect(400);
    await bulk(headers, { deliveryMethod: 'teleport', productIds: [String(id())] }).expect(400);
    await request(app).post('/api/products/delivery-method/bulk').send({ deliveryMethod: 'self_delivery', productIds: [String(id())] }).expect(401);
    const buyer = await User.create({ name: 'Buyer', phone: nextPhone(), roles: ['buyer'], isActive: true });
    await request(app).post('/api/products/delivery-method/bulk').set(bearer(buyer)).send({ deliveryMethod: 'self_delivery', productIds: [String(id())] }).expect(403);
  });
});

/* ------------------------------------------------------------------------------- bulk upload ------------------- */

describe('bulk upload inherits the seller default', () => {
  const template = async (headers) => {
    const res = await request(app).get('/api/products/bulk/template?mode=ecommerce').set(headers).buffer(true)
      .parse((r, cb) => { const chunks = []; r.on('data', (c) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks))); }).expect(200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(res.body);
    return book;
  };
  const fill = async (book, rows, { oldDeliveryColumn = false } = {}) => {
    const sheet = book.getWorksheet('Product Template');
    const headers = sheet.getRow(2).values;
    if (oldDeliveryColumn) { sheet.getRow(2).getCell(headers.length).value = 'Delivery Method'; headers[headers.length] = 'Delivery Method'; }
    rows.forEach((values, i) => {
      const row = sheet.getRow(4 + i);
      for (const [header, value] of Object.entries(values)) {
        const col = headers.indexOf(header);
        if (col < 1) throw new Error(`Template has no column ${header}`);
        row.getCell(col).value = value;
      }
    });
    return Buffer.from(await book.xlsx.writeBuffer());
  };
  const row = (name, extra = {}) => ({ 'Header Category': 'Food', 'Main Category': 'Snacks', 'Product Name': name, 'Primary Image URL': 'https://cdn.example.com/x.jpg', 'Sell Price (₹)': 50, 'Stock': 6, ...extra });

  test('the new template has no Delivery Method column', async () => {
    const { headers } = await makeSeller();
    const sheet = (await template(headers)).getWorksheet('Product Template');
    expect(sheet.getRow(2).values).not.toContain('Delivery Method');
  });

  test('uploaded products inherit Self Delivery; an older template\'s column cannot override it', async () => {
    const { headers } = await makeSeller({ defaultDeliveryMethod: 'self_delivery', selfDelivery: { states: ['Maharashtra'] } });
    const buffer = await fill(await template(headers), [row('Bhujia', { 'Delivery Method': 'Easy Ship' })], { oldDeliveryColumn: true });
    const res = await request(app).post('/api/products/bulk/upload?mode=ecommerce').set(headers).attach('excelFile', buffer, 'p.xlsx').expect(200);
    expect(res.body.successCount).toBe(1);
    const product = await Product.findOne({ name: 'Bhujia' }).lean();
    expect(product.deliveryMethod).toBe('self_delivery');
    expect(await DeliveryMethodChange.findOne({ productId: product._id }).lean()).toMatchObject({ to: 'self_delivery', source: 'bulk_upload' });
  });

  test('an Easy Ship seller\'s old template saying "Self Delivery" still creates Easy Ship products', async () => {
    const { headers } = await makeSeller({ selfDelivery: { states: ['Maharashtra'] } });
    const buffer = await fill(await template(headers), [row('Namkeen', { 'Delivery Method': 'Self Delivery' })], { oldDeliveryColumn: true });
    await request(app).post('/api/products/bulk/upload?mode=ecommerce').set(headers).attach('excelFile', buffer, 'p.xlsx').expect(200);
    expect(await methodOf((await Product.findOne({ name: 'Namkeen' }).lean())._id)).toBe('easy_ship');
  });

  test('FBB default: pending approval is refused; once approved the charges must be accepted and stock starts at 0', async () => {
    const pending = await makeSeller({ defaultDeliveryMethod: 'fbb' });
    const b1 = await fill(await template(pending.headers), [row('Chips')]);
    await request(app).post('/api/products/bulk/upload?mode=ecommerce').set(pending.headers).attach('excelFile', b1, 'p.xlsx').expect(403);

    const { headers } = await makeSeller({ defaultDeliveryMethod: 'fbb', fbbPilot: { enabled: true } });
    const b2 = await fill(await template(headers), [row('Mixture')]);
    await request(app).post('/api/products/bulk/upload?mode=ecommerce').set(headers).attach('excelFile', b2, 'p.xlsx').expect(409);
    expect(await Product.countDocuments()).toBe(0);
    await request(app).post('/api/products/bulk/upload?mode=ecommerce').set(headers).field('fbbChargeVersion', '1').attach('excelFile', b2, 'p.xlsx').expect(200);
    expect(await Product.findOne({ name: 'Mixture' }).lean()).toMatchObject({ deliveryMethod: 'fbb', stock: 0, fbb: { chargeConfigVersionAccepted: 1 } });
  });
});

/* ------------------------------------------------------------------------------- unit ------------------------- */

describe('service helpers', () => {
  test('sellerDefaultDeliveryMethod falls back to Easy Ship for missing or unknown values', () => {
    expect(deliverySvc.sellerDefaultDeliveryMethod(undefined)).toBe('easy_ship');
    expect(deliverySvc.sellerDefaultDeliveryMethod({})).toBe('easy_ship');
    expect(deliverySvc.sellerDefaultDeliveryMethod({ defaultDeliveryMethod: 'drone' })).toBe('easy_ship');
    expect(deliverySvc.sellerDefaultDeliveryMethod({ defaultDeliveryMethod: 'fbb' })).toBe('fbb');
  });
  test('a Quick Commerce-only seller has no delivery default view', () => {
    expect(deliverySvc.sellerDeliveryDefaultView({ salesChannels: ['grocery'] })).toBeNull();
  });
});
