import { jest } from '@jest/globals';
process.env.SHIPROCKET_MODE = 'mock';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

/**
 * RBAC Phase 0 — security foundation:
 *   - every authenticated route is declared (admin permission or customer/seller/rider route); undeclared = refused;
 *   - admin tokens cannot use customer / seller / rider routes (the old requireRole bypass is closed);
 *   - admin sign-ins are sessions: one can be ended, all can be ended (also tokens issued before tracking);
 *   - every admin change, export and Access & Security action is in the append-only audit log, never bodies;
 *   - legacy usage is counted for the owner's migration review; Access & Security is Super Admin only;
 *   - catalog configuration needs manage_catalog like finance and warehouse (no role "admin" exception);
 *   - nothing else changes: an existing admin keeps reaching the admin APIs it reached before.
 */
jest.unstable_mockModule('../../services/notification.service.js', () => ({ stopSellerQuickRing: jest.fn(async () => {}), 
  notifyUser: jest.fn(async () => {}), notifySeller: jest.fn(async () => {}), notifyRider: jest.fn(async () => {}), notifyAllAdmins: jest.fn(async () => {}), notifyAdmins: jest.fn(async () => {}),
  registerPushToken: jest.fn(async () => ({})), removePushToken: jest.fn(async () => ({})), pushStatusFor: jest.fn(async () => ({})), sendTestPush: jest.fn(async () => ({})),
  NOTIFICATION_EVENT: new Proxy({}, { get: (_target, key) => String(key) }),
}));

// Record mount paths so the full route table can be listed (Express 5 does not keep them on layers).
// express.Router() returns a function whose prototype is a Router instance; the shared methods live one level up.
const RouterProto = Object.getPrototypeOf(Object.getPrototypeOf(express.Router()));
const originalUse = RouterProto.use;
RouterProto.use = function patchedUse(...args) {
  const before = this.stack.length;
  const result = originalUse.apply(this, args);
  const path = typeof args[0] === 'string' || Array.isArray(args[0]) ? [].concat(args[0])[0] : '/';
  for (const layer of this.stack.slice(before)) layer.__mount = path;
  return result;
};

const [{ default: apiRoutes }, { errorHandler }, { JWT_SECRET }, auth, { requireCatalogPermission }, registry,
  { default: Admin }, { default: User }, { default: AdminSession }, { default: AdminAuditLog }, { default: AdminLegacyUsage }] = await Promise.all([
  import('../../routes/index.js'), import('../../middlewares/error.middleware.js'), import('../../config/jwt.js'), import('../../middlewares/auth.middleware.js'),
  import('../../middlewares/catalogPermission.middleware.js'), import('../../constants/adminPermissions.js'),
  import('../../models/Admin.js'), import('../../models/User.js'), import('../../models/AdminSession.js'), import('../../models/AdminAuditLog.js'), import('../../models/AdminLegacyUsage.js'),
]);
RouterProto.use = originalUse;

const app = express(); app.set('trust proxy', 1); app.use(express.json());
app.use('/api', apiRoutes);
app.use(errorHandler);

/* ------------------------------------------------------------------ route table ------------------------------- */
const named = new Map([[auth.protect, 'protect'], [auth.requireAdmin, 'requireAdmin']]);
const routes = [];
const walk = (router, prefix, chain) => {
  const inherited = [...chain];
  for (const layer of router.stack || []) {
    if (layer.route) {
      const methods = Object.keys(layer.route.methods).filter((m) => layer.route.methods[m] && m !== '_all').map((m) => m.toUpperCase());
      const mw = [...inherited, ...layer.route.stack.map((s) => named.get(s.handle) || 'x')];
      for (const p of [].concat(layer.route.path)) routes.push({ methods: methods.length ? methods : ['GET'], path: `${prefix}${p}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1'), mw });
    } else if (layer.handle?.stack) walk(layer.handle, `${prefix}${layer.__mount === '/' ? '' : layer.__mount || ''}`, inherited);
    else inherited.push(named.get(layer.handle) || 'x');
  }
};
walk(apiRoutes, '/api', []);
const protectedRoutes = routes.filter((r) => r.mw.includes('protect'));
const sample = (path) => path.replace(/:[A-Za-z]+/g, '66f000000000000000000001');

// Customer / seller / rider routes deliberately usable with an admin token. Adding one is a reviewed decision.
const SHARED_FOR_ADMINS = [
  'GET /api/auth/me', 'GET /api/media/:id', 'GET /api/training/:audience',
  'GET /api/geo/reverse', 'GET /api/geo/forward', 'GET /api/geo/suggest', 'GET /api/geo/place',
  'GET /api/notifications', 'GET /api/notifications/unread-count', 'PATCH /api/notifications/read-all', 'PATCH /api/notifications/:id/read', 'DELETE /api/notifications/:id',
  'POST /api/notifications/tokens', 'POST /api/notifications/tokens/status', 'POST /api/notifications/tokens/test', 'DELETE /api/notifications/tokens/:token',
  'GET /api/products/bulk/template', 'GET /api/products/bulk/template-link', 'POST /api/products/bulk/upload', 'GET /api/products/seller/delivery-methods',
  'GET /api/products/seller/fbb-charges', 'PUT /api/products/:id', 'PATCH /api/products/:id/channels', 'PATCH /api/products/:id/stock', 'GET /api/products/:id/stock-history', 'DELETE /api/products/:id',
].sort();

describe('route registry', () => {
  test('the route table was read', () => {
    expect(protectedRoutes.length).toBeGreaterThan(500);
  });

  test('every authenticated route is declared, and every admin route maps to an admin permission', () => {
    const undeclared = [], adminRoutesMisdeclared = [], sharedForAdmins = [];
    for (const route of protectedRoutes) {
      const isAdminRoute = route.path.startsWith('/api/admin') || route.mw.includes('requireAdmin');
      for (const method of route.methods) {
        const declaration = registry.resolveRouteDeclaration(method, sample(route.path));
        if (!declaration) { undeclared.push(`${method} ${route.path}`); continue; }
        if (isAdminRoute && declaration.audience !== 'admin') adminRoutesMisdeclared.push(`${method} ${route.path}`);
        if (isAdminRoute && !registry.ADMIN_MODULES[declaration.module]) adminRoutesMisdeclared.push(`${method} ${route.path} (unknown module ${declaration.module})`);
        if (!isAdminRoute && declaration.audience === 'admin') sharedForAdmins.push(`${method} ${route.path}`);
        if (declaration.audience === 'admin') expect(registry.ADMIN_ACTIONS).toContain(declaration.action);
      }
    }
    expect(undeclared).toEqual([]);
    expect(adminRoutesMisdeclared).toEqual([]);
    expect([...new Set(sharedForAdmins)].sort()).toEqual(SHARED_FOR_ADMINS);
  });

  test('an unknown path is not declared (deny by default), and actions follow the method and path', () => {
    expect(registry.resolveRouteDeclaration('GET', '/api/something-new/1')).toBeNull();
    expect(registry.resolveRouteDeclaration('GET', '/api/admin/orders')).toMatchObject({ module: 'orders', action: 'view' });
    expect(registry.resolveRouteDeclaration('POST', '/api/admin/returns/66f000000000000000000001/refund')).toMatchObject({ module: 'finance', action: 'approve' });
    expect(registry.resolveRouteDeclaration('GET', '/api/admin/reports/sales/export')).toMatchObject({ module: 'reports', action: 'export' });
    expect(registry.resolveRouteDeclaration('GET', '/api/sellers/orders')).toEqual({ audience: 'user' });
  });
});

/* ------------------------------------------------------------------ behaviour ---------------------------------- */
let db;
const PASSWORD = 'Fixture-Pass-123';
const makeAdmin = (extra = {}) => Admin.create({ name: 'Fixture Admin', email: `a${Math.random().toString(36).slice(2, 9)}@example.test`, password: PASSWORD, role: 'admin', ...extra });
const login = async (admin) => {
  const res = await request(app).post('/api/auth/admin/login').send({ email: admin.email, password: PASSWORD }).expect(200);
  return { token: res.body.token, headers: { Authorization: `Bearer ${res.body.token}` } };
};
const legacyToken = (admin) => ({ Authorization: `Bearer ${jwt.sign({ id: String(admin._id), type: 'admin' }, JWT_SECRET, { expiresIn: '1h', jwtid: 'legacy-token-id-1' })}` });
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

beforeAll(async () => {
  db = await MongoMemoryReplSet.create({ replSet: { count: 1 } }); await mongoose.connect(db.getUri());
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
});
afterAll(async () => { await mongoose.disconnect(); await db?.stop(); });
beforeEach(async () => {
  for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
});

describe('sessions and sign-in', () => {
  test('a sign-in is a session with device and IP; the token works until the session is ended', async () => {
    const owner = await makeAdmin({ role: 'superAdmin' });
    const { token, headers } = await login(owner);
    const decoded = jwt.decode(token);
    expect(decoded).toMatchObject({ type: 'admin', se: 0 });
    const session = await AdminSession.findById(decoded.jti).lean();
    expect(session).toMatchObject({ adminId: owner._id });
    expect(session.revokedAt).toBeFalsy();
    await request(app).get('/api/admin/access/sessions').set(headers).set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0) Chrome/120').expect(200);
    const second = await login(owner);
    const list = await request(app).get('/api/admin/access/sessions').set(second.headers).expect(200);
    expect(list.body.data).toHaveLength(2);
    expect(list.body.data.find((s) => s._id === jwt.decode(second.token).jti).current).toBe(true);

    await request(app).post(`/api/admin/access/sessions/${decoded.jti}/revoke`).set(second.headers).expect(200);
    const refused = await request(app).get('/api/admin/access/sessions').set(headers).expect(401);
    expect(refused.body.message).toMatch(/session was ended/);
    await request(app).get('/api/admin/access/sessions').set(second.headers).expect(200); // the other session lives on
  });

  test('ending all sessions also stops tokens issued before session tracking existed', async () => {
    const owner = await makeAdmin({ role: 'superAdmin' });
    const staff = await makeAdmin();
    const { headers } = await login(owner);
    const staffNew = await login(staff);
    const staffOld = legacyToken(staff);
    await request(app).get('/api/admin/dashboard/pending-counts').set(staffOld).expect((res) => expect(res.status).not.toBe(401)); // old tokens keep working
    const res = await request(app).post(`/api/admin/access/accounts/${staff._id}/end-sessions`).set(headers).expect(200);
    expect(res.body.data).toMatchObject({ sessionEpoch: 1, ended: 1, endedOwnSessions: false });
    for (const h of [staffNew.headers, staffOld]) await request(app).get('/api/admin/dashboard/pending-counts').set(h).expect(401);
    await login(staff); // a fresh sign-in works again
  });

  test('logout closes the session; failed sign-ins are logged without the password or typed email', async () => {
    const staff = await makeAdmin();
    const { token, headers } = await login(staff);
    await request(app).post('/api/auth/logout').set(headers).expect(200);
    expect((await AdminSession.findById(jwt.decode(token).jti).lean()).revokeReason).toBe('logout');
    await request(app).post('/api/auth/admin/login').send({ email: staff.email, password: 'wrong-password' }).expect(401);
    await request(app).post('/api/auth/admin/login').send({ email: 'nobody@example.test', password: 'whatever-1' }).expect(401);
    await settle();
    const events = await AdminAuditLog.find({ category: 'auth' }).lean();
    expect(events.map((e) => e.action).sort()).toEqual(['auth.login', 'auth.login_failed', 'auth.login_failed']);
    const text = JSON.stringify(events);
    expect(text).not.toMatch(/wrong-password|whatever-1|nobody@example/);
    expect(events.find((e) => e.detail === 'Wrong password').actorId.toString()).toBe(String(staff._id));
  });
});

describe('admin tokens and non-admin routes', () => {
  test('admin tokens cannot use seller, customer or rider routes; the refusal is logged', async () => {
    const staff = await makeAdmin();
    const { headers } = await login(staff);
    for (const path of ['/api/sellers/orders', '/api/cart', '/api/delivery/earnings', '/api/services']) {
      const res = await request(app).get(path).set(headers);
      expect(res.status).toBe(403);
    }
    await settle();
    expect(await AdminAuditLog.countDocuments({ action: 'route.refused' })).toBeGreaterThanOrEqual(4);
    // Shared routes the panel relies on still work.
    await request(app).get('/api/auth/me').set(headers).expect(200);
    await request(app).get('/api/notifications/unread-count').set(headers).expect(200);
  });

  test('requireRole lets admins through only where the route lists "admin"', () => {
    const run = (mw) => { let error = null; try { mw({ userType: 'admin', user: {}, headers: {} }, {}, () => {}); } catch (e) { error = e; } return error; };
    expect(run(auth.requireRole('seller', 'admin'))).toBeNull();
    expect(run(auth.requireRole('seller'))).toMatchObject({ status: 403 });
    expect(run(auth.requireRole('buyer', 'delivery'))).toMatchObject({ status: 403 });
  });
});

describe('existing admin access is preserved (Legacy Admin)', () => {
  test('a role "admin" account still reaches the admin APIs it reached before; finance still needs manage_finance', async () => {
    const staff = await makeAdmin();
    const { headers } = await login(staff);
    for (const path of ['/api/admin/dashboard/pending-counts', '/api/admin/users', '/api/admin/sellers', '/api/admin/products']) {
      const res = await request(app).get(path).set(headers);
      expect([401, 403]).not.toContain(res.status);
    }
    expect((await request(app).get('/api/admin/finance/commissions').set(headers)).status).toBe(403);
    const finance = await makeAdmin({ permissions: ['manage_finance'] });
    const f = await login(finance);
    expect([401, 403]).not.toContain((await request(app).get('/api/admin/finance/commissions').set(f.headers)).status);
  });

  test('catalog configuration now needs manage_catalog (no role "admin" exception)', () => {
    const run = (user) => { let error; requireCatalogPermission({ userType: 'admin', user }, {}, (e) => { error = e; }); return error; };
    expect(run({ role: 'admin', permissions: [] })).toMatchObject({ status: 403 });
    expect(run({ role: 'admin', permissions: ['manage_catalog'] })).toBeUndefined();
    expect(run({ role: 'superAdmin', permissions: [] })).toBeUndefined();
    expect(run({ role: 'moderator', permissions: [] })).toMatchObject({ status: 403 });
  });
});

describe('audit log and migration review', () => {
  test('changes are logged with the declared permission and legacy coverage; reads are counted, not logged', async () => {
    const owner = await makeAdmin({ role: 'superAdmin' });
    const staff = await makeAdmin({ name: 'Order Staff' });
    const ownerSession = await login(owner);
    const { headers } = await login(staff);
    await request(app).get('/api/admin/users').set(headers);
    await request(app).patch('/api/admin/users/66f000000000000000000001/status').set(headers).send({ isActive: false, password: 'never-stored' });
    await settle();
    const changes = await AdminAuditLog.find({ category: 'request', actorId: staff._id }).lean();
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ method: 'PATCH', module: 'customers', route: '/api/admin/users/:id/status', recordId: '66f000000000000000000001', coverage: 'legacy_broad' });
    expect(JSON.stringify(changes)).not.toMatch(/never-stored/);
    const usage = await AdminLegacyUsage.find({ adminId: staff._id }).lean();
    expect(usage.map((u) => `${u.module}.${u.action}:${u.coverage}`).sort()).toEqual(['customers.edit:legacy_broad', 'customers.view:legacy_broad']);

    // The owner sees the account, what it holds explicitly, what it uses only through legacy access, and reviews it.
    const accounts = await request(app).get('/api/admin/access/accounts').set(ownerSession.headers).expect(200);
    const row = accounts.body.data.rows.find((r) => r.name === 'Order Staff');
    expect(row).toMatchObject({ role: 'admin', explicitModules: [], migration: { status: 'pending' }, lostCatalogAccess: true });
    expect(row.legacyBroadModules).toContain('orders');
    expect(row.legacyBroadUses30d).toBe(2);
    expect(accounts.body.data.pendingMigration).toBe(1);
    await request(app).post(`/api/admin/access/accounts/${staff._id}/review`).set(ownerSession.headers).send({ note: 'x' }).expect(400);
    await request(app).post(`/api/admin/access/accounts/${staff._id}/review`).set(ownerSession.headers).send({ note: 'Order Executive in Phase 1' }).expect(200);
    expect((await Admin.findById(staff._id).lean()).accessMigration).toMatchObject({ status: 'reviewed', note: 'Order Executive in Phase 1' });
    await request(app).post(`/api/admin/access/accounts/${owner._id}/review`).set(ownerSession.headers).send({ note: 'Owner account here' }).expect(400);
    await settle();
    expect(await AdminAuditLog.countDocuments({ action: 'access.account_reviewed', targetAdminId: staff._id })).toBe(1);
  });

  test('Access & Security is for the Super Admin only', async () => {
    const staff = await makeAdmin({ permissions: ['manage_finance', 'manage_catalog'] });
    const { headers } = await login(staff);
    for (const path of ['/api/admin/access/accounts', '/api/admin/access/sessions', '/api/admin/access/activity', '/api/admin/access/login-history', '/api/admin/access/catalogue']) {
      await request(app).get(path).set(headers).expect(403);
    }
    await request(app).post(`/api/admin/access/accounts/${staff._id}/end-sessions`).set(headers).expect(403);
  });

  test('the audit log is append-only', async () => {
    const entry = await AdminAuditLog.create({ category: 'access', action: 'access.test' });
    await expect(AdminAuditLog.updateOne({ _id: entry._id }, { $set: { action: 'changed' } })).rejects.toThrow(/append-only/);
    await expect(AdminAuditLog.deleteOne({ _id: entry._id })).rejects.toThrow(/append-only/);
  });

  test('a user token is untouched by the admin checks', async () => {
    const buyer = await User.create({ name: 'Buyer', phone: '9876500777', roles: ['buyer'], isActive: true });
    const headers = { Authorization: `Bearer ${jwt.sign({ id: String(buyer._id), type: 'user', role: 'buyer' }, JWT_SECRET)}` };
    await request(app).get('/api/auth/me').set(headers).expect(200);
    expect(await AdminAuditLog.countDocuments()).toBe(0);
  });
});
