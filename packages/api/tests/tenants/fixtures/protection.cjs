const assert = require('node:assert/strict');
const path = require('node:path');
const net = require('node:net');
const express = require('express');
const jwt = require('jsonwebtoken');
const passport = require('passport');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.JWT_SECRET = 'fixture-account-protection-secret';
process.env.JWT_REFRESH_SECRET = 'fixture-account-protection-refresh';
process.env.USE_REDIS = 'false';
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
const {
  createModels,
  runAsSystem,
  tenantStorage,
  SystemCapabilities,
} = require('@lorehelm/data-schemas');
const { PrincipalType } = require('@lorehelm/data-provider');

async function assertPortReleased(port) {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise((resolve) => probe.close(resolve));
}

async function main() {
  const mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  process.env.MONGO_URI = mongo.getUri();
  const models = createModels(mongoose);
  const ports = [mongo.instanceInfo.port];
  let server;
  const users = {
    platform: { tenantId: 'tenant-rate', role: 'ADMIN', email: 'platform-admin@rate.test.local' },
    admin: { tenantId: 'tenant-rate', role: 'ADMIN', email: 'gaoaoxiang' },
    peer: { tenantId: 'tenant-rate', role: 'ADMIN', email: 'peer' },
    member: { tenantId: 'tenant-rate', role: 'USER', email: 'member' },
    alternate: { tenantId: 'tenant-rate', role: 'USER', email: 'alternate-platform' },
    scoped: { tenantId: 'tenant-rate', role: 'USER', email: 'tenant-scoped-grant' },
    byteAdmin: { tenantId: 'tenant-byte', role: 'ADMIN', email: 'byte-admin' },
    bytePlatform: { tenantId: 'tenant-byte', role: 'ADMIN', email: 'byte-platform' },
    named: { tenantId: 'tenant-byte', role: 'USER', email: 'platform-admin@rate.test.local' },
  };
  const ids = Object.fromEntries(
    Object.keys(users).map((name) => [name, new mongoose.Types.ObjectId()]),
  );
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    require('module-alias')({ base: path.resolve(__dirname, '../../../../../api') });
    const db = require('~/models');
    await runAsSystem(async () => {
      await db.initializeRoles();
      await db.seedDefaultRoles();
    });
    await models.Tenant.collection.insertMany([
      { _id: 'tenant-rate', name: 'Rate', slug: 'rate-fixture', status: 'ACTIVE' },
      { _id: 'tenant-byte', name: '字节', slug: 'byte-fixture', status: 'ACTIVE' },
    ]);
    await models.User.collection.insertMany(
      Object.entries(users).map(([name, user]) => ({ _id: ids[name], name, ...user })),
    );
    await models.SystemGrant.collection.insertMany([
      ...[
        SystemCapabilities.ACCESS_ADMIN,
        SystemCapabilities.READ_USERS,
        SystemCapabilities.MANAGE_USERS,
        SystemCapabilities.READ_ROLES,
        SystemCapabilities.MANAGE_ROLES,
      ].map((capability) => ({
        principalType: PrincipalType.ROLE,
        principalId: 'ADMIN',
        capability,
      })),
      ...['platform', 'alternate', 'bytePlatform'].map((name) => ({
        principalType: PrincipalType.USER,
        principalId: ids[name],
        capability: SystemCapabilities.MANAGE_TENANTS,
      })),
      {
        principalType: PrincipalType.USER,
        principalId: ids.scoped,
        capability: SystemCapabilities.MANAGE_TENANTS,
        tenantId: 'tenant-rate',
      },
    ]);
    await tenantStorage.run({ tenantId: 'tenant-rate' }, () =>
      db.createRoleByName({ name: 'REVIEWER', description: 'Fixture role' }),
    );
    const originalGrants = await models.SystemGrant.collection.find({}).toArray();
    passport.use(require('~/strategies/jwtStrategy')());
    const app = express();
    app.use(express.json(), passport.initialize());
    app.use('/api/admin/users', require('~/server/routes/admin/users'));
    app.use('/api/admin/roles', require('~/server/routes/admin/roles'));
    app.get('/whoami', require('~/server/middleware').requireJwtAuth, (req, res) =>
      res.json({ id: req.user.id }),
    );
    app.post('/refresh', require('~/server/controllers/AuthController').refreshController);
    server = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const port = server.address().port;
    ports.push(port);
    let checks = 0;
    const request = async (actor, route, expected = 200, options = {}) => {
      const response = await fetch(`http://127.0.0.1:${port}${route}`, {
        method: options.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${jwt.sign(
            { id: String(ids[actor]), tenantId: options.tenantId ?? users[actor].tenantId },
            process.env.JWT_SECRET,
            { expiresIn: '3m' },
          )}`,
          'Content-Type': 'application/json',
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      });
      const result = await response.json();
      assert.equal(response.status, expected, `${actor} ${route}: ${JSON.stringify(result)}`);
      checks++;
      return result;
    };
    const lifecycle = (actor, target, body, status = 200) =>
      request(actor, `/api/admin/users/${ids[target]}/lifecycle`, status, {
        method: 'PATCH',
        body,
      });
    const directory = await request('admin', '/api/admin/users');
    assert.equal(
      directory.users.find((user) => user.id === String(ids.platform)).isPlatformAdmin,
      true,
    );
    assert.equal(
      directory.users.find((user) => user.id === String(ids.alternate)).isPlatformAdmin,
      true,
    );
    assert.equal(
      directory.users.find((user) => user.id === String(ids.scoped)).isPlatformAdmin,
      false,
    );
    assert.equal(
      directory.users.some((user) => user.id === String(ids.bytePlatform)),
      false,
    );
    for (const actor of ['admin', 'peer', 'platform']) {
      await lifecycle(actor, 'platform', { suspended: true, isPlatformAdmin: false }, 403);
    }
    await lifecycle('admin', 'alternate', { validityHours: 3 }, 403);
    await lifecycle('byteAdmin', 'bytePlatform', { suspended: true }, 403);
    await lifecycle('admin', 'bytePlatform', { suspended: true }, 404);
    await lifecycle('byteAdmin', 'platform', { suspended: true }, 404);
    await lifecycle('member', 'platform', { suspended: true }, 403);
    await request('admin', `/api/admin/users/${ids.bytePlatform}/lifecycle`, 401, {
      method: 'PATCH',
      tenantId: 'tenant-byte',
      body: { suspended: true },
    });
    for (const actor of ['admin', 'peer']) {
      await request(actor, `/api/admin/roles/ADMIN/members/${ids.platform}`, 403, {
        method: 'DELETE',
      });
      await request(actor, '/api/admin/roles/REVIEWER/members', 403, {
        method: 'POST',
        body: { userId: String(ids.platform) },
      });
    }
    await request('admin', '/api/admin/roles/ADMIN/members', 403, {
      method: 'POST',
      body: { userId: String(ids.alternate) },
    });
    await request('admin', '/api/admin/roles/ADMIN/members', 404, {
      method: 'POST',
      body: { userId: String(ids.bytePlatform) },
    });
    await request('admin', '/api/admin/roles/ADMIN/members', 403, {
      method: 'POST',
      body: { userId: String(ids.member) },
    });
    await request('admin', '/api/admin/roles/REVIEWER/members', 200, {
      method: 'POST',
      body: { userId: String(ids.member) },
    });
    await request('admin', `/api/admin/roles/REVIEWER/members/${ids.member}`, 200, {
      method: 'DELETE',
    });
    await lifecycle('admin', 'member', { validityHours: 0 }, 400);
    const { user: finite } = await lifecycle('admin', 'member', { validityHours: 3 });
    assert.ok(Date.parse(finite.expiresAt) > Date.now());
    assert.equal(
      (await lifecycle('admin', 'member', { validityHours: null })).user.expiresAt,
      null,
    );
    const memberUrl = `/api/admin/users/${ids.member}`;
    await request('admin', memberUrl, 409, { method: 'DELETE' });
    const refresh = async (token) => {
      const response = await fetch(`http://127.0.0.1:${port}/refresh`, {
        method: 'POST',
        headers: { Cookie: `refreshToken=${token}; token_provider=lorehelm` },
      });
      assert.equal(response.status, 401);
      return await response.json();
    };
    const session = await tenantStorage.run({ tenantId: 'tenant-rate' }, async () =>
      db.createSession(String(ids.member), { tenantId: 'tenant-rate' }),
    );
    assert.ok((await lifecycle('admin', 'member', { suspended: true })).user.suspendedAt);
    assert.equal((await request('member', '/whoami', 401)).code, 'ACCOUNT_SUSPENDED');
    assert.equal((await refresh(session.refreshToken)).code, 'ACCOUNT_SUSPENDED');
    assert.equal((await lifecycle('admin', 'member', { suspended: false })).user.suspendedAt, null);
    await request('member', '/whoami', 401);
    assert.equal((await refresh(session.refreshToken)).code, 'ACCOUNT_SUSPENDED');
    await lifecycle('admin', 'member', { suspended: true });
    await request('admin', memberUrl, 202, { method: 'DELETE' });
    await lifecycle('admin', 'member', { suspended: false }, 409);
    await models.User.collection.updateOne(
      { _id: ids.scoped },
      { $set: { accountExpiresAt: new Date(Date.now() - 1_000) } },
    );
    assert.equal((await request('scoped', '/whoami', 401)).code, 'ACCOUNT_EXPIRED');
    await models.User.collection.deleteOne({ _id: ids.scoped });
    await mongoose.connection.collection('accountexpiryreceipts').insertOne({
      tenantId: 'tenant-rate',
      userId: String(ids.scoped),
      expiresAt: new Date(Date.now() + 60_000),
    });
    assert.equal((await request('scoped', '/whoami', 401)).code, 'ACCOUNT_EXPIRED');
    for (const name of ['platform', 'alternate', 'bytePlatform']) {
      const stored = await models.User.collection.findOne({ _id: ids[name] });
      assert.equal(stored.role, users[name].role, `${name} role was changed`);
    }
    assert.deepEqual(await models.SystemGrant.collection.find({}).toArray(), originalGrants);
    console.log(
      `VERIFIED: ${checks} real HTTP protection checks; platform roles and grants unchanged`,
    );
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    await mongoose.disconnect();
    await mongo.stop();
    for (const port of ports) await assertPortReleased(port);
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
