const assert = require('node:assert/strict');
const path = require('node:path');
const net = require('node:net');
const mongoose = require('mongoose');
const express = require('express');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels, tenantStorage } = require('@lorehelm/data-schemas');
const {
  createAdminUsersHandlers,
  drainAccountDeletions,
  wasAccountExpired,
} = require('@lorehelm/api');
const { accountSchema } = require('@lorehelm/data-provider');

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
  process.env.USE_REDIS = 'false';
  const models = createModels(mongoose);
  await mongoose.connect(mongo.getUri(), { autoIndex: false });
  require('module-alias')({ base: path.resolve(__dirname, '../../../../../api') });
  const configPath = require.resolve('~/server/services/Config');
  require.cache[configPath] = {
    exports: { getAppConfig: async () => ({ registration: {}, balance: { enabled: false } }) },
  };
  const db = require('~/models');
  const { registerUser } = require('~/server/services/AuthService');
  const { registerSchema, loginSchema } = require('~/strategies/validators');
  const strategy = require('~/strategies/localStrategy')();
  const { createTenantProvisioningService } = require('~/server/services/TenantProvisioning');
  const { tenantRepository } = require('~/server/services/TenantBootstrap');
  let failVerification = false;
  const handlers = createAdminUsersHandlers({
    ...db,
    findUsers: async (criteria, fields, options) => {
      if (failVerification && criteria._id && criteria.email)
        throw new Error('Fixture read failure');
      return db.findUsers(criteria, fields, options);
    },
    registerUser: (user, additionalData) =>
      registerUser(user, additionalData, { requireNewUser: true }),
  });
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.user = {
      id: '000000000000000000000001',
      tenantId: req.headers['x-fixture-tenant'] || 'tenant-a',
    };
    tenantStorage.run({ tenantId: req.user.tenantId }, async () => next());
  });
  app.post(
    '/users',
    (req, res, next) => {
      const result = registerSchema.safeParse(req.body);
      if (!result.success) return res.status(400).json({ error: 'Invalid account' });
      req.body = { ...result.data, validityHours: req.body.validityHours };
      next();
    },
    handlers.createUser,
  );
  app.patch('/users/:id/lifecycle', handlers.updateLifecycle);
  app.get('/users', handlers.listUsers);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const port = server.address().port;
  const mongoPort = mongo.instanceInfo.port;
  const input = (email) => ({
    name: 'Fixture User',
    email,
    password: 'fixture-password',
    confirm_password: 'fixture-password',
  });
  const request = async (pathname, body, tenant = 'tenant-a', method = 'POST') => {
    const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-fixture-tenant': tenant },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    await models.User.collection.createIndex({ email: 1, tenantId: 1 }, { unique: true });
    await models.Tenant.create([
      { _id: 'tenant-a', slug: 'fixture-a', name: 'Fixture A', status: 'ACTIVE' },
      { _id: 'tenant-b', slug: 'fixture-b', name: 'Fixture B', status: 'ACTIVE' },
    ]);
    for (const value of ['chenhao', 'Chen_Hao-01', 'chen.hao', 'platform-admin@rate.test.local']) {
      assert.equal(accountSchema.safeParse(value).success, true);
    }
    for (const value of ['ab', 'a b', 'a/b', '<script>', 'user@', 'x'.repeat(121)]) {
      assert.equal(accountSchema.safeParse(value).success, false);
    }
    assert.equal(accountSchema.parse('  Chen_Hao-01  '), 'chen_hao-01');
    assert.equal(
      loginSchema.safeParse({ email: 'chenhao', password: 'fixture-password' }).success,
      true,
    );
    const created = await request('/users', { ...input('  Chen_Hao-01  '), role: 'ADMIN' });
    assert.equal(created.status, 201, JSON.stringify(created));
    assert.equal(created.body.user.role, 'USER');
    assert.equal(created.body.user.email, 'chen_hao-01');
    assert.equal(created.body.user.expiresAt, null);
    const userId = created.body.user.id;
    const login = await tenantStorage.run(
      { tenantId: 'tenant-a' },
      async () =>
        new Promise((resolve, reject) => {
          strategy._verify(
            {
              body: { email: 'Chen_Hao-01', password: 'fixture-password' },
              tenantId: 'tenant-a',
              ip: '127.0.0.1',
            },
            'Chen_Hao-01',
            'fixture-password',
            (error, user) => (error ? reject(error) : resolve(user)),
          );
        }),
    );
    assert.equal(login.role, 'USER');
    const duplicate = await request('/users', input('CHEN_HAO-01'));
    assert.equal(duplicate.status, 409);
    const timed = await request('/users', { ...input('time-boxed'), validityHours: 3 });
    assert.equal(timed.status, 201);
    const timeBoxedId = timed.body.user.id;
    const expiry = Date.parse(timed.body.user.expiresAt);
    assert.ok(expiry - Date.now() <= 3 * 3_600_000 && expiry - Date.now() > 2 * 3_600_000);
    const expiredDate = new Date(Date.now() - 1_000);
    await models.User.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(timeBoxedId) },
      { $set: { accountExpiresAt: expiredDate, accountDeletionDueAt: expiredDate } },
    );
    const folder = new mongoose.Types.ObjectId();
    const foreignFolder = new mongoose.Types.ObjectId();
    await models.ChatProject.collection.insertMany([
      { _id: folder, user: timeBoxedId, tenantId: 'tenant-a', name: 'Expired folder' },
      { _id: foreignFolder, user: timeBoxedId, tenantId: 'tenant-b', name: 'Foreign folder' },
    ]);
    const expiredConversation = 'expired-lifecycle-fixture';
    await models.Conversation.collection.insertOne({
      user: timeBoxedId,
      tenantId: 'tenant-a',
      conversationId: expiredConversation,
    });
    const cleanup = {
      db,
      getPlatformAdminUserIds: db.getPlatformAdminUserIds,
      deleteKnowledge: async () => {},
      deleteFiles: async () => {},
      deleteMCP: async () => {},
      deleteLocalPortraits: async () => {},
    };
    await drainAccountDeletions({
      ...cleanup,
      deleteFiles: async () => {
        throw new Error('Retry fixture');
      },
    });
    const pending = await models.User.collection.findOne({
      _id: new mongoose.Types.ObjectId(timeBoxedId),
    });
    assert.equal(pending.accountDeletionAttempts, 1);
    assert.ok(pending.accountDeletionDueAt > new Date());
    await models.User.collection.updateOne(
      { _id: pending._id },
      { $set: { accountDeletionDueAt: expiredDate } },
    );
    await drainAccountDeletions(cleanup);
    assert.equal(await models.User.collection.findOne({ _id: pending._id }), null);
    assert.equal(await models.ChatProject.collection.findOne({ _id: folder }), null);
    assert.ok(await models.ChatProject.collection.findOne({ _id: foreignFolder }));
    assert.ok(
      (await models.Conversation.collection.findOne({ conversationId: expiredConversation }))
        .deletedAt,
    );
    assert.equal(await wasAccountExpired(timeBoxedId, 'tenant-a'), true);
    assert.equal(await wasAccountExpired(timeBoxedId, 'tenant-b'), false);
    assert.equal(
      await models.SystemGrant.collection.countDocuments({
        principalId: new mongoose.Types.ObjectId(userId),
      }),
      0,
    );
    const crossTenant = await request(
      `/users/${userId}/lifecycle`,
      { suspended: true },
      'tenant-b',
      'PATCH',
    );
    assert.equal(crossTenant.status, 404);
    const sameName = await request('/users', input('chen_hao-01'), 'tenant-b');
    assert.equal(sameName.status, 201);
    const concurrent = await Promise.all([
      request('/users', input('parallel')),
      request('/users', input('parallel')),
    ]);
    assert.deepEqual(concurrent.map((result) => result.status).sort(), [201, 409]);
    assert.equal(
      await models.User.collection.countDocuments({ tenantId: 'tenant-a', email: 'parallel' }),
      1,
    );
    failVerification = true;
    const failed = await request('/users', input('rollback'));
    assert.equal(failed.status, 500);
    assert.equal(await models.User.collection.countDocuments({ email: 'rollback' }), 0);
    failVerification = false;
    assert.equal((await request('/users', input('rollback'))).status, 201);
    assert.equal((await request('/users', input('invalid account'))).status, 400);
    const legacy = await request('/users', input('existing@example.test'));
    assert.equal(legacy.status, 201);
    const provisioning = createTenantProvisioningService({
      repository: tenantRepository,
      models: db,
      registerUser,
    });
    const provisioned = await provisioning.provision({
      slug: 'fixture-c',
      name: 'Fixture C',
      admin: input('tenantadmin'),
    });
    assert.equal(provisioned.initialAdmin.role, 'ADMIN');
    assert.equal(provisioned.initialAdmin.email, 'tenantadmin');
    const list = await request('/users', null, 'tenant-b', 'GET');
    assert.equal(list.body.total, 1);
    assert.equal(list.body.users[0].role, 'USER');
    const platform = await request('/users', input('platform-admin@rate.test.local'));
    assert.equal(platform.status, 201);
    const platformId = new mongoose.Types.ObjectId(platform.body.user.id);
    await models.SystemGrant.collection.insertMany([
      { principalType: 'user', principalId: platformId, capability: 'manage:tenants' },
      {
        principalType: 'user',
        principalId: new mongoose.Types.ObjectId(userId),
        capability: 'manage:tenants',
        tenantId: 'tenant-a',
      },
    ]);
    const directory = await request('/users', null, 'tenant-a', 'GET');
    assert.equal(directory.status, 200);
    assert.equal(
      directory.body.users.find((user) => user.id === platform.body.user.id).isPlatformAdmin,
      true,
    );
    assert.equal(directory.body.users.find((user) => user.id === userId).isPlatformAdmin, false);
    await models.SystemGrant.collection.deleteOne({ principalId: platformId });
    const revokedDirectory = await request('/users', null, 'tenant-a', 'GET');
    assert.equal(
      revokedDirectory.body.users.find((user) => user.id === platform.body.user.id).isPlatformAdmin,
      false,
    );
    console.log(
      'VERIFIED: account validation, creation, login, promotion, duplicate handling, tenant isolation, rollback and provisioning',
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
    await assertPortReleased(port);
    await assertPortReleased(mongoPort);
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
