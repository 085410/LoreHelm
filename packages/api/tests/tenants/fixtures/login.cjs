const assert = require('node:assert/strict');
const path = require('node:path');
const net = require('node:net');
const { createHmac, randomBytes } = require('node:crypto');
const express = require('express');
const passport = require('passport');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.JWT_SECRET = 'fixture-login-access-secret';
process.env.JWT_REFRESH_SECRET = 'fixture-login-refresh-secret';
process.env.LOGIN_CAPTCHA_ENABLED = 'true';
process.env.USE_REDIS = 'false';
process.env.BAN_VIOLATIONS = 'false';
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
process.env.MONGO_AUTO_INDEX = 'false';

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
  const ports = [mongo.instanceInfo.port];
  const { loadRuntime } = require(
    path.resolve(__dirname, '../../../../../config/tenant-bootstrap'),
  );
  const runtime = loadRuntime();
  const { runAsSystem, tenantStorage } = require('@lorehelm/data-schemas');
  const { createLoginAuthenticationMiddleware, getLoginAttemptKey } = require('@lorehelm/api');
  let time = Date.now();
  let server;
  try {
    await runtime.connectDb();
    const { tenantRepository } = require('~/server/services/TenantBootstrap');
    const { createTenantProvisioningService } = require('~/server/services/TenantProvisioning');
    const { registerUser } = require('~/server/services/AuthService');
    const provisioning = createTenantProvisioningService({
      repository: tenantRepository,
      models: runtime.db,
      registerUser,
    });
    const input = {
      name: 'Fixture Tenant',
      admin: {
        name: 'Fixture Admin',
        email: 'same-account',
        password: 'fixture-password',
        confirm_password: 'fixture-password',
      },
    };
    const a = await provisioning.provision({ ...input, slug: 'baidu-fixture' });
    const b = await provisioning.provision({ ...input, slug: 'peer-fixture' });
    await assert.rejects(
      provisioning.provision({ ...input, slug: ' BAIDU-FIXTURE ' }),
      /already exists/,
    );
    await assert.rejects(
      mongoose.models.Tenant.create({
        _id: 'fixture-duplicate-tenant',
        slug: 'BAIDU-FIXTURE',
        name: 'Duplicate fixture',
        status: 'ACTIVE',
      }),
      (error) => error.code === 11000,
    );
    await runAsSystem(async () => runtime.db.seedSystemGrants());
    await tenantStorage.run({ tenantId: a.tenant._id }, async () => {
      assert.equal((await registerUser({ ...input.admin, email: 'other-account' })).status, 200);
    });
    passport.use(require('~/strategies/localStrategy')());
    passport.use(require('~/strategies/jwtStrategy')());
    const requireLocalAuth = createLoginAuthenticationMiddleware({
      getLoginAttempt: runtime.db.getLoginAttempt,
      recordLoginFailure: runtime.db.recordLoginFailure,
      clearLoginFailures: runtime.db.clearLoginFailures,
      now: () => new Date(time),
      authenticate: (req, res, next) =>
        new Promise((resolve, reject) => {
          passport.authenticate('local', (error, user, info) => {
            if (error) return reject(error);
            resolve({ user: user || undefined, info });
          })(req, res, next);
        }),
    });
    require.cache[require.resolve('~/server/middleware/requireLocalAuth')] = {
      exports: requireLocalAuth,
    };
    const app = express();
    app.use(express.json(), passport.initialize());
    app.use('/api/auth', require('~/server/routes/auth'));
    app.use('/api/admin/auth', require('~/server/routes/admin/auth'));
    app.use('/api/user/settings', require('~/server/routes/settings'));
    server = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const port = server.address().port;
    ports.push(port);
    const baseUrl = `http://127.0.0.1:${port}`;
    async function seedCaptcha(expiresAt = new Date(Date.now() + 180000)) {
      const id = randomBytes(16).toString('hex');
      const code = 'AB2CD';
      const digest = createHmac('sha256', process.env.JWT_SECRET)
        .update(`login-captcha:${id}:${code}`)
        .digest('hex');
      await runtime.db.saveLoginCaptcha({ _id: id, digest, expiresAt });
      return { captchaId: id, captchaCode: code.toLowerCase() };
    }
    const login = async ({
      tenant = 'baidu-fixture',
      account = 'same-account',
      password = 'wrong-password',
      admin = false,
      captcha,
    } = {}) => {
      const challenge = captcha ?? (await seedCaptcha());
      const response = await fetch(
        `${baseUrl}${admin ? '/api/admin/auth/login/local' : '/api/auth/login'}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Tenant-Slug': tenant },
          body: JSON.stringify({ email: account, password, ...challenge }),
        },
      );
      return {
        status: response.status,
        retryAfter: response.headers.get('Retry-After'),
        cookie: response.headers
          .getSetCookie()
          .map((value) => value.split(';')[0])
          .join('; '),
        body: await response.json(),
      };
    };
    const key = getLoginAttemptKey(a.tenant._id, 'same-account');
    const issued = await fetch(`${baseUrl}/api/auth/login/captcha`);
    assert.equal(issued.status, 200);
    assert.equal(issued.headers.get('Cache-Control'), 'no-store');
    const { id, image, ...extra } = await issued.json();
    assert.match(id, /^[a-f0-9]{32}$/);
    assert.match(image, /^data:image\/png;base64,iVBORw0KGgo/);
    assert.deepEqual(extra, {});

    for (const admin of [false, true]) {
      const missing = await login({ admin, captcha: {} });
      assert.equal(missing.status, 400);
      assert.equal(missing.body.code, 'LOGIN_CAPTCHA_INVALID');
    }
    const expired = await seedCaptcha(new Date(Date.now() - 1));
    assert.equal((await login({ captcha: expired })).body.code, 'LOGIN_CAPTCHA_INVALID');
    const wrong = await seedCaptcha();
    assert.equal(
      (await login({ captcha: { ...wrong, captchaCode: 'ZZZZZ' } })).body.code,
      'LOGIN_CAPTCHA_INVALID',
    );
    assert.equal((await login({ captcha: wrong })).body.code, 'LOGIN_CAPTCHA_INVALID');
    assert.equal(await runtime.db.getLoginAttempt(key, new Date(time)), null);

    const shared = await seedCaptcha();
    const parallel = await Promise.all(
      Array.from({ length: 5 }, () => login({ password: input.admin.password, captcha: shared })),
    );
    assert.equal(parallel.filter(({ status }) => status === 200).length, 1);
    assert.equal(parallel.filter(({ body }) => body.code === 'LOGIN_CAPTCHA_INVALID').length, 4);

    assert.equal(
      (await runtime.tenantResolver.resolveActiveBySlug(' BAIDU-fixture '))._id,
      a.tenant._id,
    );

    for (let index = 0; index < 4; index++) assert.equal((await login()).status, 404);
    assert.equal((await runtime.db.getLoginAttempt(key, new Date(time))).failures, 4);
    const fifth = await login({ admin: true });
    assert.equal(fifth.status, 429);
    assert.equal(fifth.retryAfter, '120');
    assert.equal(fifth.body.retryAfterSeconds, 120);
    assert.equal(fifth.body.code, 'LOGIN_COOLDOWN');
    const deadline = (await runtime.db.getLoginAttempt(key, new Date(time))).blockedUntil.getTime();
    assert.equal(deadline, time + 120000);
    const blocked = await login({ password: input.admin.password, tenant: 'BAIDU-FIXTURE' });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.retryAfter, '120');
    assert.equal(
      (await login({ tenant: 'peer-fixture', password: input.admin.password })).status,
      200,
    );
    assert.equal(
      (await login({ account: 'other-account', password: input.admin.password })).status,
      200,
    );
    time += 30000;
    assert.equal((await login({ admin: true })).body.retryAfterSeconds, 90);
    assert.equal(
      (await runtime.db.getLoginAttempt(key, new Date(time))).blockedUntil.getTime(),
      deadline,
    );
    const secondMiddleware = createLoginAuthenticationMiddleware({
      getLoginAttempt: runtime.db.getLoginAttempt,
      recordLoginFailure: runtime.db.recordLoginFailure,
      clearLoginFailures: runtime.db.clearLoginFailures,
      now: () => new Date(time),
      authenticate: async () => {
        throw new Error('Blocked requests must not authenticate');
      },
    });
    app.post('/replica', (req, res, next) =>
      tenantStorage.run({ tenantId: a.tenant._id }, async () => secondMiddleware(req, res, next)),
    );
    const replica = await fetch(`http://127.0.0.1:${port}/replica`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'same-account' }),
    });
    assert.equal(replica.status, 429);
    assert.equal(replica.headers.get('Retry-After'), '90');
    time += 90000;
    assert.equal((await login({ password: input.admin.password })).status, 200);
    assert.equal(await mongoose.models.LoginAttempt.countDocuments({ _id: key }), 0);
    assert.equal((await login()).status, 404);
    assert.equal((await login()).status, 404);
    assert.equal((await login({ password: input.admin.password })).status, 200);
    for (let index = 0; index < 4; index++) assert.equal((await login()).status, 404);
    assert.equal((await login()).status, 429);
    const { resetTenantUserPassword } = require(
      path.resolve(__dirname, '../../../../../config/tenant-user-reset-password'),
    );
    await resetTenantUserPassword(
      { slug: 'BAIDU-FIXTURE', email: 'same-account', password: 'fixture-new-password' },
      runtime,
    );
    assert.equal(await mongoose.models.LoginAttempt.countDocuments({ _id: key }), 0);
    assert.equal((await login({ password: 'fixture-new-password' })).status, 200);

    const currentPassword = 'fixture-new-password';
    const newPassword = 'fixture-changed-from-settings';
    const authenticated = await login({ password: currentPassword });
    const otherTenant = await login({ tenant: 'peer-fixture', password: input.admin.password });
    const change = (payload, token = authenticated.body.token) =>
      fetch(`${baseUrl}/api/user/settings/password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token && { Authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify(payload),
      });
    const refresh = (cookie) =>
      fetch(`${baseUrl}/api/auth/refresh`, { method: 'POST', headers: { Cookie: cookie } });
    assert.equal((await change({ currentPassword, newPassword }, '')).status, 401);
    const wrongCurrentPassword = await change({ currentPassword: 'wrong-password', newPassword });
    assert.equal(wrongCurrentPassword.status, 400);
    assert.equal((await wrongCurrentPassword.json()).code, 'PASSWORD_CURRENT_INVALID');
    assert.equal(
      (await change({ currentPassword, newPassword, userId: otherTenant.body.user.id })).status,
      400,
    );
    assert.equal((await change({ currentPassword, newPassword: '密'.repeat(25) })).status, 400);
    const concurrent = await Promise.all([
      change({ currentPassword, newPassword }),
      change({ currentPassword, newPassword }),
    ]);
    assert.equal(concurrent.filter(({ status }) => status === 204).length, 1);
    assert.equal((await refresh(authenticated.cookie)).status, 401);
    assert.equal((await refresh(otherTenant.cookie)).status, 200);
    assert.equal((await login({ password: currentPassword })).status, 404);
    const changedLogin = await login({ password: newPassword });
    assert.equal(changedLogin.status, 200);
    await tenantStorage.run({ tenantId: b.tenant._id }, async () => {
      await runtime.db.updateUser(otherTenant.body.user.id, { provider: 'openid' });
    });
    const external = await change(
      { currentPassword: input.admin.password, newPassword },
      otherTenant.body.token,
    );
    assert.equal(external.status, 403);
    assert.equal((await external.json()).code, 'PASSWORD_CHANGE_UNAVAILABLE');
    assert.equal((await change({ currentPassword, newPassword })).status, 400);
    const limited = await change({ currentPassword, newPassword }, changedLogin.body.token);
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).code, 'PASSWORD_CHANGE_RATE_LIMITED');

    const concurrentKey = getLoginAttemptKey(a.tenant._id, 'parallel-account');
    const failed = await Promise.all(
      Array.from({ length: 10 }, () =>
        runtime.db.recordLoginFailure({
          key: concurrentKey,
          now: new Date(time),
          maxFailures: 5,
          lockoutMs: 120000,
        }),
      ),
    );
    assert.equal(Math.max(...failed.map((attempt) => attempt.failures)), 5);
    assert.equal(
      (await runtime.db.getLoginAttempt(concurrentKey, new Date(time))).blockedUntil.getTime(),
      time + 120000,
    );
    const absent = await login({ tenant: 'missing-fixture' });
    assert.equal(absent.status, 401);
    assert.equal(
      await runtime.db.getLoginAttempt(
        getLoginAttemptKey(b.tenant._id, 'same-account'),
        new Date(time),
      ),
      null,
    );
    const index = (await mongoose.models.LoginAttempt.collection.indexes()).find(
      (item) => item.key.expiresAt === 1,
    );
    assert.equal(index.expireAfterSeconds, 0);
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    await runtime.close();
    await mongo.stop();
    for (const port of ports) await assertPortReleased(port);
  }
  console.log(
    'VERIFIED: five consecutive failures, 120-second expiry, no extension, shared admin counters, process persistence, success/reset clearing, tenant/account isolation, case-insensitive Tenant and atomic concurrent updates; temporary ports released',
  );
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
