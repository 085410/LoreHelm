const assert = require('node:assert/strict');
const path = require('node:path');
const net = require('node:net');
const { createHash, randomUUID } = require('node:crypto');
const { mkdtemp, mkdir, writeFile, access, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const bcrypt = require('bcryptjs');
const express = require('express');
const passport = require('passport');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.JWT_SECRET = 'fixture-platform-access-secret';
process.env.JWT_REFRESH_SECRET = 'fixture-platform-refresh-secret';
process.env.CREDS_KEY = 'ab'.repeat(32);
process.env.LOREPIER_ONTOLOGY_CREDENTIAL_KEY = 'cd'.repeat(32);
process.env.USE_REDIS = 'false';
process.env.ALLOW_REGISTRATION = 'true';
process.env.ALLOW_SOCIAL_REGISTRATION = 'false';
process.env.LOGIN_CAPTCHA_ENABLED = 'false';
process.env.LOREHELM_ONTOLOGY_MAINTENANCE = 'false';
process.env.BAN_VIOLATIONS = 'false';
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
const testTenantAdminLimit = process.argv.includes('--tenant-admin-limit');
if (testTenantAdminLimit) process.env.MONGO_AUTO_INDEX = 'false';
delete process.env.LOREPIER_PROVISION_URL;
delete process.env.LOREPIER_PROVISION_EMAIL;
delete process.env.LOREPIER_PROVISION_PASSWORD;
delete process.env.LOREPIER_PUBLIC_URL;
delete process.env.MEILI_HOST;
delete process.env.MEILI_MASTER_KEY;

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
  const ports = [mongo.instanceInfo.port];
  process.env.MONGO_URI = mongo.getUri();
  const { loadRuntime } = require(
    path.resolve(__dirname, '../../../../../config/tenant-bootstrap'),
  );
  const runtime = loadRuntime();
  const {
    runAsSystem,
    tenantStorage,
    PlatformOnlyCapabilities,
    SystemCapabilities,
  } = require('@lorehelm/data-schemas');
  const { PrincipalType } = require('@lorehelm/data-provider');
  let server;
  let LorePierServer;
  try {
    await runtime.connectDb();
    const grants = mongoose.models.SystemGrant;
    await grants.createIndexes();
    const first = new mongoose.Types.ObjectId();
    const second = new mongoose.Types.ObjectId();
    const grant = (principalId, capability = SystemCapabilities.MANAGE_TENANTS, extras = {}) =>
      runtime.db.grantCapability({
        principalType: PrincipalType.USER,
        principalId,
        capability,
        ...extras,
      });

    await assert.rejects(grant(first, SystemCapabilities.MANAGE_MCP_CATALOG), /anchor grant/);
    const contenders = await Promise.allSettled([grant(first), grant(second)]);
    assert.equal(contenders.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(await grants.countDocuments({ capability: SystemCapabilities.MANAGE_TENANTS }), 1);
    const winner = await grants.findOne({ capability: SystemCapabilities.MANAGE_TENANTS });
    assert.equal((await grant(winner.principalId)).created, false);
    await assert.rejects(
      grants.collection.insertOne({
        principalType: PrincipalType.USER,
        principalId: String(winner.principalId) === String(first) ? second : first,
        capability: SystemCapabilities.MANAGE_TENANTS,
      }),
      (error) => error.code === 11000,
    );
    await grants.collection.deleteMany({});

    const input = {
      slug: 'rate-fixture',
      name: 'Rate fixture',
      admin: {
        name: 'Rate fixture Admin',
        username: 'fixture-admin',
        email: 'fixture-admin',
        password: 'fixture-only-password',
        confirm_password: 'fixture-only-password',
      },
    };
    const result = await runtime.bootstrap.bootstrap(input);
    const adminId = result.initialAdmin._id;
    assert.equal(result.tenant.status, 'ACTIVE');
    assert.equal(result.initialAdmin.tenantId, result.tenant._id);
    assert.equal(result.initialAdmin.role, 'ADMIN');
    assert.equal(result.initialAdmin.emailVerified, true);
    const stored = await mongoose.models.User.collection.findOne({ _id: adminId });
    assert.notEqual(stored.password, input.admin.password);
    assert.equal(await bcrypt.compare(input.admin.password, stored.password), true);
    const capabilities = await runtime.db.getCapabilitiesForPrincipal({
      principalType: PrincipalType.USER,
      principalId: adminId,
    });
    assert.deepEqual(
      capabilities.map((item) => item.capability).sort(),
      [...PlatformOnlyCapabilities].sort(),
    );
    assert.equal(
      capabilities.every((item) => !Object.hasOwn(item, 'tenantId')),
      true,
    );
    await assert.rejects(runtime.bootstrap.bootstrap(input), /already completed/);
    assert.equal(await mongoose.models.Tenant.countDocuments({}), 1);
    await assert.rejects(grant(second), /only one platform administrator/);
    await assert.rejects(
      grant(second, SystemCapabilities.MANAGE_KNOWLEDGE_CATALOG),
      /only one platform administrator/,
    );
    await assert.rejects(
      grant(adminId, SystemCapabilities.MANAGE_TENANTS, { tenantId: result.tenant._id }),
      /platform-only/,
    );
    await assert.rejects(
      grant('ADMIN', SystemCapabilities.MANAGE_TENANTS, { principalType: PrincipalType.ROLE }),
      /platform-only/,
    );
    await runAsSystem(async () => runtime.db.seedSystemGrants());
    const principals = [{ principalType: PrincipalType.USER, principalId: adminId }];
    for (const capability of PlatformOnlyCapabilities) {
      assert.equal(
        await runtime.db.hasPlatformCapabilityForPrincipals({ principals, capability }),
        true,
      );
      assert.equal(
        await runtime.db.hasPlatformCapabilityForPrincipals({
          principals: [{ principalType: PrincipalType.ROLE, principalId: 'ADMIN' }],
          capability,
        }),
        false,
      );
    }

    const { createTenantProvisioningService } = require('~/server/services/TenantProvisioning');
    const { tenantRepository } = require('~/server/services/TenantBootstrap');
    const { registerUser } = require('~/server/services/AuthService');
    const provisioning = createTenantProvisioningService({
      repository: tenantRepository,
      models: runtime.db,
      registerUser,
    });
    const peer = await provisioning.provision({
      slug: 'peer-fixture',
      name: 'Peer fixture',
      admin: { ...input.admin, email: 'peer-admin', username: 'peer-admin' },
    });
    await tenantStorage.run({ tenantId: peer.tenant._id }, async () => {
      assert.equal(await runtime.db.findUser({ email: input.admin.email }), null);
    });

    passport.use(require('~/strategies/localStrategy')());
    passport.use(require('~/strategies/jwtStrategy')());
    const app = express();
    app.use(express.json(), passport.initialize());
    app.use('/api/config', require('~/server/routes/config'));
    app.use('/api/auth', require('~/server/routes/auth'));
    app.use('/api/user', require('~/server/routes/user'));
    app.use('/api/admin/tenants', require('~/server/routes/admin/tenants'));
    if (!testTenantAdminLimit) {
      app.use('/api/integrations', require('~/server/services/Integration').router);
    }
    if (testTenantAdminLimit) {
      app.use('/api/admin/users', require('~/server/routes/admin/users'));
      app.use('/api/admin/roles', require('~/server/routes/admin/roles'));
    }
    app.use('/api/remote-knowledge', require('~/server/routes/remoteKnowledge'));
    server = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    const port = server.address().port;
    ports.push(port);
    const request = async (route, options = {}) => {
      const response = await fetch(`http://127.0.0.1:${port}${route}`, options);
      return {
        status: response.status,
        body: response.headers.get('content-type')?.includes('json')
          ? await response.json()
          : await response.text(),
        headers: response.headers,
      };
    };
    assert.equal((await request('/api/config')).body.registrationEnabled, false);
    const login = (tenant, email) =>
      request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Tenant-Slug': tenant },
        body: JSON.stringify({ email, password: input.admin.password }),
      });
    const authenticated = await login('RATE-FIXTURE', input.admin.email);
    assert.equal(authenticated.status, 200);
    assert.equal(authenticated.body.user.tenantId, result.tenant._id);
    assert.equal(Object.hasOwn(authenticated.body.user, 'password'), false);
    assert.equal(
      (
        await request('/api/admin/tenants', {
          headers: { Authorization: `Bearer ${authenticated.body.token}` },
        })
      ).status,
      200,
    );
    const peerLogin = await login('peer-fixture', 'peer-admin');
    assert.equal(peerLogin.status, 200);
    assert.equal(
      (
        await request('/api/admin/tenants', {
          headers: { Authorization: `Bearer ${peerLogin.body.token}` },
        })
      ).status,
      403,
    );

    if (testTenantAdminLimit) {
      const adminRequest = (session, route, method, body) =>
        request(`/api/admin/${route}`, {
          method,
          headers: {
            Authorization: `Bearer ${session.body.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        });
      const createCandidate = async (session, email) => {
        const response = await adminRequest(session, 'users', 'POST', {
          ...input.admin,
          email,
          username: email,
          role: 'ADMIN',
        });
        assert.equal(response.status, 201);
        assert.equal(response.body.user.role, 'USER');
        return response.body.user.id;
      };
      const candidate = await createCandidate(peerLogin, 'peer-admin-candidate');
      const roleRoute = (userId) => `users/${userId}/role`;
      assert.equal(
        (
          await adminRequest(authenticated, 'users', 'POST', {
            ...input.admin,
            email: 'platform-candidate',
          })
        ).status,
        403,
      );
      const promotions = await Promise.all([
        adminRequest(peerLogin, roleRoute(candidate), 'PATCH', { role: 'ADMIN' }),
        adminRequest(peerLogin, 'roles/ADMIN/members', 'POST', { userId: candidate }),
      ]);
      assert.deepEqual(
        promotions.map(({ status }) => status),
        [404, 403],
      );
      assert.equal(promotions[1].body.code, 'TENANT_ADMIN_ROLE_FIXED');
      assert.equal(
        await mongoose.models.User.collection.countDocuments({
          tenantId: peer.tenant._id,
          role: 'ADMIN',
        }),
        1,
      );
      return 'Tenant admin limit verified';
    }

    const officialHeaders = {
      Authorization: `Bearer ${authenticated.body.token}`,
      'Content-Type': 'application/json',
    };
    const provisioned = await request('/api/admin/tenants', {
      method: 'POST',
      headers: officialHeaders,
      body: JSON.stringify({
        slug: 'auto-fixture',
        name: '自动验收',
        admin: { email: 'injected-admin' },
      }),
    });
    assert.equal(provisioned.status, 201);
    assert.match(provisioned.body.initialAdmin.email, /^auto-fixtureadmin[0-9a-f]{5}$/);
    assert.equal(provisioned.body.initialAdmin.name, '自动验收管理员');
    assert.equal(provisioned.body.initialAdmin.password, undefined);
    const newTenant = provisioned.body.tenant;
    const envelope = await mongoose.models.Tenant.collection.findOne({ _id: newTenant._id });
    const credentialsPath = `/api/admin/tenants/${newTenant._id}/initial-admin`;
    const initialCredentials = await request(credentialsPath, {
      method: 'POST',
      headers: officialHeaders,
    });
    assert.equal(initialCredentials.status, 200);
    assert.equal(initialCredentials.headers.get('cache-control'), 'private, no-store');
    assert.ok(initialCredentials.body.password.length >= 32);
    assert.ok(!envelope.initialAdminEnvelope.includes(initialCredentials.body.password));
    assert.equal(newTenant.initialAdminEnvelope, undefined);
    assert.deepEqual(
      (await request(credentialsPath, { method: 'POST', headers: officialHeaders })).body,
      initialCredentials.body,
    );
    assert.equal(
      (
        await request(credentialsPath, {
          method: 'POST',
          headers: { Authorization: `Bearer ${peerLogin.body.token}` },
        })
      ).status,
      403,
    );
    const generatedLogin = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tenant-Slug': newTenant.slug },
      body: JSON.stringify({
        email: initialCredentials.body.account,
        password: initialCredentials.body.password,
      }),
    });
    assert.equal(generatedLogin.status, 200);
    assert.equal(generatedLogin.body.user.role, 'ADMIN');
    const generatedHeaders = {
      Authorization: `Bearer ${generatedLogin.body.token}`,
      'Content-Type': 'application/json',
    };
    assert.equal(
      (await request('/api/user', { headers: generatedHeaders })).body.isTenantAdministrator,
      true,
    );
    assert.equal(
      (await request('/api/user', { headers: officialHeaders })).body.isPlatformAdmin,
      true,
    );
    const nextPassword = 'new-fixture-only-password';
    assert.equal(
      (
        await request('/api/user/settings/password', {
          method: 'POST',
          headers: generatedHeaders,
          body: JSON.stringify({
            currentPassword: initialCredentials.body.password,
            newPassword: nextPassword,
          }),
        })
      ).status,
      204,
    );
    assert.deepEqual(
      (await request(credentialsPath, { method: 'POST', headers: officialHeaders })).body,
      initialCredentials.body,
    );
    assert.equal(
      (
        await request(credentialsPath, {
          method: 'POST',
          headers: { Authorization: `Bearer ${generatedLogin.body.token}` },
        })
      ).status,
      403,
    );
    assert.equal(
      (await request('/api/admin/tenants', { headers: officialHeaders })).body.tenants.find(
        ({ _id }) => _id === newTenant._id,
      ).initialAdminEnvelope,
      undefined,
    );

    const tenantPath = `/api/admin/tenants/${newTenant._id}`;
    const renewedLogin = await request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tenant-Slug': newTenant.slug },
      body: JSON.stringify({ email: initialCredentials.body.account, password: nextPassword }),
    });
    assert.equal(renewedLogin.status, 200);
    generatedHeaders.Authorization = `Bearer ${renewedLogin.body.token}`;
    assert.equal((await request('/api/user', { headers: generatedHeaders })).status, 200);
    const remove = (route = tenantPath, headers = officialHeaders) =>
      request(route, { method: 'DELETE', headers });
    const changeStatus = (status) =>
      request(`${tenantPath}/status`, {
        method: 'PATCH',
        headers: officialHeaders,
        body: JSON.stringify({ status }),
      });
    assert.equal((await remove()).body.code, 'TENANT_DELETE_REQUIRES_DISABLED');
    assert.equal((await remove(tenantPath, generatedHeaders)).status, 403);
    assert.equal(
      (await remove(`/api/admin/tenants/${result.tenant._id}`)).body.code,
      'TENANT_DELETE_PROTECTED',
    );

    const {
      Agent,
      MCPServer,
      AgentCatalog,
      MCPServiceCatalog,
      TenantAgentEntitlement,
      TenantMCPEntitlement,
      SharedLink,
      IntegrationChannel,
    } = mongoose.models;
    const actorId = result.initialAdmin._id;
    const catalogId = new mongoose.Types.ObjectId();
    const agentId = new mongoose.Types.ObjectId();
    const mcpId = new mongoose.Types.ObjectId();
    const agentEntitlementId = new mongoose.Types.ObjectId();
    const mcpEntitlementId = new mongoose.Types.ObjectId();
    const agentView = {
      _id: agentId,
      id: 'agent_deleted_tenant',
      tenantId: newTenant._id,
      catalogId,
      entitlementId: agentEntitlementId,
      sourceType: 'PLATFORM_MANAGED',
    };
    const mcpView = {
      _id: mcpId,
      serverName: 'deleted-tenant-fixture',
      tenantId: newTenant._id,
      catalogId,
      entitlementId: mcpEntitlementId,
      sourceType: 'PLATFORM_MANAGED',
    };
    await Promise.all([
      Agent.collection.insertOne(agentView),
      MCPServer.collection.insertOne(mcpView),
      AgentCatalog.collection.insertOne({ _id: catalogId, status: 'ACTIVE' }),
      MCPServiceCatalog.collection.insertOne({ _id: catalogId, status: 'ACTIVE' }),
      TenantAgentEntitlement.collection.insertOne({
        _id: agentEntitlementId,
        tenantId: newTenant._id,
        catalogId,
        status: 'ACTIVE',
        provisionedAgentId: agentId,
        createdBy: actorId,
      }),
      TenantMCPEntitlement.collection.insertOne({
        _id: mcpEntitlementId,
        tenantId: newTenant._id,
        catalogId,
        status: 'ACTIVE',
        provisionedServerId: mcpId,
        createdBy: actorId,
      }),
    ]);
    const shareId = randomUUID();
    const legacyShareId = randomUUID();
    await SharedLink.collection.insertMany([
      {
        shareId,
        conversationId: randomUUID(),
        tenantId: newTenant._id,
        messages: [],
        user: provisioned.body.initialAdmin.id,
        fileSnapshots: [{ file_id: 'fixture-file' }],
      },
      {
        shareId: legacyShareId,
        conversationId: randomUUID(),
        messages: [],
        user: provisioned.body.initialAdmin.id,
      },
    ]);
    const apiKey = `rc_pub_${'a'.repeat(43)}`;
    const channelId = randomUUID();
    await IntegrationChannel.create({
      id: channelId,
      tenantId: newTenant._id,
      ownerUserId: provisioned.body.initialAdmin.id,
      name: 'Fixture',
      agentId: agentView.id,
      agentName: 'Fixture',
      agentVersion: 1,
      keyHash: createHash('sha256').update(apiKey).digest('hex'),
      subjectSalt: 'fixture-salt',
      requestsPerMinute: 20,
      maxConcurrent: 2,
    });
    const externalSessions = () =>
      request(`/api/integrations/v1/${channelId}/sessions?externalUserId=fixture`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
    const { tenantAuthBootstrap } = require('~/server/services/TenantBootstrap');
    const { createActiveTenantUserLookup } = require('@lorehelm/api');
    const remoteUser = createActiveTenantUserLookup(tenantAuthBootstrap, runtime.db.findUser);
    assert.ok(await runAsSystem(() => remoteUser({ _id: provisioned.body.initialAdmin.id })));
    assert.equal((await externalSessions()).status, 200);
    assert.ok(await runAsSystem(() => runtime.db.getSharedMessages(shareId)));
    assert.ok(
      (await runAsSystem(() => runtime.db.getSharedLinkFile(shareId, 'fixture-file'))).file,
    );
    assert.equal(await runtime.db.isAgentRuntimeEnabled(agentView, newTenant._id), true);
    assert.equal(await runtime.db.isMCPServerRuntimeEnabled(mcpView, newTenant._id), true);

    assert.equal((await changeStatus('DISABLED')).status, 200);
    await mongoose.models.Tenant.collection.updateOne(
      { _id: newTenant._id },
      { $set: { deletedAt: new Date() } },
    );
    assert.equal(
      (await request('/api/admin/tenants', { headers: officialHeaders })).body.tenants.find(
        ({ _id }) => _id === newTenant._id,
      ).deletionStatus,
      'PENDING',
    );
    assert.equal((await remove()).status, 202);
    assert.equal((await remove()).status, 404);
    assert.equal((await changeStatus('ACTIVE')).status, 404);
    assert.equal((await request(tenantPath, { headers: officialHeaders })).status, 404);
    assert.equal(
      (await request(credentialsPath, { method: 'POST', headers: officialHeaders })).status,
      404,
    );
    assert.equal(
      (await request('/api/admin/tenants', { headers: officialHeaders })).body.tenants.find(
        ({ _id }) => _id === newTenant._id,
      ).deletionStatus,
      'RUNNING',
    );
    const kicked = await request('/api/user', { headers: generatedHeaders });
    assert.equal(kicked.status, 401);
    assert.equal(kicked.body.code, 'TENANT_UNAVAILABLE');
    assert.equal(
      (
        await request('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Tenant-Slug': newTenant.slug },
          body: JSON.stringify({ email: initialCredentials.body.account, password: nextPassword }),
        })
      ).status,
      401,
    );
    assert.equal(
      (await request('/api/user', { headers: { Authorization: `Bearer ${peerLogin.body.token}` } }))
        .status,
      200,
    );
    assert.equal((await externalSessions()).body.code, 'INTEGRATION_EXECUTOR_UNAVAILABLE');
    assert.equal(
      await runAsSystem(() => remoteUser({ _id: provisioned.body.initialAdmin.id })),
      null,
    );
    assert.equal(await runAsSystem(() => runtime.db.getSharedMessages(shareId)), null);
    assert.equal(await runAsSystem(() => runtime.db.getSharedMessages(legacyShareId)), null);
    assert.equal(
      (await runAsSystem(() => runtime.db.getSharedLinkFile(shareId, 'fixture-file'))).file,
      null,
    );
    assert.equal(await runtime.db.isAgentRuntimeEnabled(agentView, newTenant._id), false);
    assert.equal(await runtime.db.isMCPServerRuntimeEnabled(mcpView, newTenant._id), false);
    assert.equal((await runtime.db.listTenantAgentEntitlementsByCatalog(catalogId)).length, 0);
    assert.equal((await runtime.db.listTenantMCPEntitlementsByCatalog(catalogId)).length, 0);
    assert.equal(await runAsSystem(() => runtime.db.countAgentsByCatalog(catalogId)), 0);
    assert.equal(await runAsSystem(() => runtime.db.countMCPServersByCatalog(catalogId)), 0);
    assert.ok(await Agent.collection.findOne({ _id: agentId }));
    assert.ok(await MCPServer.collection.findOne({ _id: mcpId }));
    assert.equal(
      (
        await request('/api/admin/tenants', {
          method: 'POST',
          headers: officialHeaders,
          body: JSON.stringify({ slug: newTenant.slug, name: newTenant.name }),
        })
      ).status,
      409,
    );
    const scratch = await mkdtemp(path.join(tmpdir(), 'lorehelm-tenant-fixture-'));
    try {
      const uploads = path.join(scratch, 'uploads');
      const imageOutput = path.join(scratch, 'images');
      const accountDir = path.join(uploads, provisioned.body.initialAdmin.id);
      await mkdir(accountDir, { recursive: true });
      await writeFile(path.join(accountDir, 'legacy-upload.txt'), 'test bytes');
      const files = mongoose.models.File.collection;
      const preservedId = randomUUID();
      const ownedId = randomUUID();
      const materializedId = randomUUID();
      const materializedPath = '/uploads/official-source/document.txt';
      await files.insertMany([
        { tenantId: result.tenant._id, file_id: preservedId, filepath: materializedPath },
        {
          tenantId: newTenant._id,
          file_id: materializedId,
          filepath: materializedPath,
          user: provisioned.body.initialAdmin.id,
        },
        {
          tenantId: newTenant._id,
          file_id: ownedId,
          filepath: '/uploads/owned.txt',
          user: provisioned.body.initialAdmin.id,
        },
      ]);
      const processedFiles = new Set();
      const { drainTenantDeletions } = require('@lorehelm/api');
      const callbacks = {
        paths: { uploads, imageOutput },
        getPlatformAdminUserIds: runtime.db.getPlatformAdminUserIds,
        deleteFile: async ({ tenantId }, file) => {
          assert.equal(tenantId, newTenant._id);
          processedFiles.add(file.file_id);
        },
        disconnectMCP: async ({ tenantId }) => assert.equal(tenantId, newTenant._id),
        purgeVectors: async () => {
          throw new Error('RAG is unavailable');
        },
      };
      await drainTenantDeletions(callbacks);
      assert.equal(
        (await mongoose.models.Tenant.collection.findOne({ _id: newTenant._id })).deletionFailed,
        true,
      );
      assert.equal((await remove()).status, 202);
      await drainTenantDeletions({
        ...callbacks,
        purgeVectors: async (tenantId) => assert.equal(tenantId, newTenant._id),
      });
      await assert.rejects(access(accountDir), { code: 'ENOENT' });
      assert.deepEqual([...processedFiles], [ownedId]);
      assert.equal(await files.countDocuments({ tenantId: newTenant._id }), 0);
      assert.ok(await files.findOne({ file_id: preservedId }));
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
    assert.equal(await mongoose.models.Tenant.collection.countDocuments({ _id: newTenant._id }), 0);
    assert.equal(
      await mongoose.models.User.collection.countDocuments({ tenantId: newTenant._id }),
      0,
    );
    for (const model of [
      Agent,
      MCPServer,
      TenantAgentEntitlement,
      TenantMCPEntitlement,
      SharedLink,
      IntegrationChannel,
    ]) {
      assert.equal(await model.collection.countDocuments({ tenantId: newTenant._id }), 0);
    }
    assert.equal(await SharedLink.collection.countDocuments({ shareId: legacyShareId }), 0);
    assert.equal(await AgentCatalog.collection.countDocuments({ _id: catalogId }), 1);
    assert.equal(await MCPServiceCatalog.collection.countDocuments({ _id: catalogId }), 1);
    assert.equal((await externalSessions()).status, 401);
    const replacement = await request('/api/admin/tenants', {
      method: 'POST',
      headers: officialHeaders,
      body: JSON.stringify({ slug: newTenant.slug, name: newTenant.name }),
    });
    assert.equal(replacement.status, 201);
    assert.notEqual(replacement.body.tenant._id, newTenant._id);
    assert.notEqual(replacement.body.initialAdmin.id, provisioned.body.initialAdmin.id);
    assert.equal(
      await mongoose.models.User.collection.countDocuments({
        tenantId: replacement.body.tenant._id,
      }),
      1,
    );
    for (const model of [
      Agent,
      MCPServer,
      TenantAgentEntitlement,
      TenantMCPEntitlement,
      IntegrationChannel,
    ]) {
      assert.equal(
        await model.collection.countDocuments({ tenantId: replacement.body.tenant._id }),
        0,
      );
    }
    assert.equal(
      (await request('/api/user', { headers: generatedHeaders })).body.code,
      'TENANT_UNAVAILABLE',
    );
    assert.equal((await login('peer-fixture', input.admin.email)).status, 404);
    assert.equal((await login('missing-fixture', input.admin.email)).status, 401);
    const registration = await request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tenant-Slug': input.slug },
      body: JSON.stringify({ ...input.admin, email: 'public-fixture', username: 'public-fixture' }),
    });
    assert.equal(registration.status, 403);
    assert.equal(
      await mongoose.models.User.collection.countDocuments({ email: 'public-fixture' }),
      0,
    );
    assert.equal(await grants.countDocuments({ capability: SystemCapabilities.MANAGE_TENANTS }), 1);

    const openLorePier = (tenantId, token, body) =>
      request(`/api/admin/tenants/${tenantId}/lorepier`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const platformToken = authenticated.body.token;
    const peerId = String(peer.initialAdmin._id);
    const inputLorePier = {
      mode: 'create',
      memberId: peerId,
      email: 'peer-admin@example.test',
      password: 'Fixture-Only-123!',
    };
    const unavailable = await openLorePier(peer.tenant._id, platformToken, inputLorePier);
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.body.code, 'operator_missing');
    const denied = await openLorePier(peer.tenant._id, peerLogin.body.token, inputLorePier);
    assert.equal(denied.status, 403);

    const upstream = express();
    upstream.use(express.json());
    let workspace;
    let createCount = 0;
    let accountCount = 0;
    let activeOwner;
    let hasExistingOwner = false;
    const ownedKnowledge = {
      id: '33333333-3333-4333-8333-333333333333',
      tenant_id: 41001,
      name: 'Owned Wiki',
      capabilities: { wiki: true },
    };
    const foreignKnowledge = {
      ...ownedKnowledge,
      id: '44444444-4444-4444-8444-444444444444',
      tenant_id: 41002,
    };
    const ownerCredentials = { email: 'owner@example.test', password: 'fixture-owner-password' };
    const bridgeToken = 'mcp_fixture-asset-bridge-token';
    const keys = new Map();
    const revoked = [];
    let issuedBridges = 0;
    const existingWorkspace = {
      id: 41002,
      name: 'Existing fixture',
      description: '',
      status: 'active',
    };
    upstream.post('/api/v1/auth/login', (req, res) => {
      if (req.body.email === ownerCredentials.email) {
        assert.equal(req.body.password, ownerCredentials.password);
        return res.json({
          success: true,
          token: 'fixture-ontology-owner',
          memberships: [{ tenant_id: 41001, role: 'owner' }],
        });
      }
      assert.equal(req.body.email, 'service@example.test');
      assert.equal(req.body.password, 'fixture-operator-password');
      res.json({
        token: 'fixture-upstream-token',
        user: { is_system_admin: true, can_access_all_tenants: true },
      });
    });
    upstream.use('/api/v1', (req, res, next) => {
      if (req.get('X-API-Key')) {
        assert.ok([...keys.values()].includes(req.get('X-API-Key')));
        return next();
      }
      if (req.get('Authorization') === 'Bearer fixture-ontology-owner') {
        assert.equal(req.get('X-Tenant-ID'), '41001');
        return next();
      }
      assert.equal(req.get('Authorization'), 'Bearer fixture-upstream-token');
      next();
    });
    upstream.get('/api/v1/knowledge-bases', (_req, res) =>
      res.json({ success: true, data: [ownedKnowledge, foreignKnowledge] }),
    );
    upstream.get('/api/v1/knowledge-bases/:id', (req, res) =>
      res.json({
        success: true,
        data: req.params.id === ownedKnowledge.id ? ownedKnowledge : foreignKnowledge,
      }),
    );
    upstream.post('/api/v1/tenants/41001/api-keys', (req, res) => {
      const { full_access, knowledge_base_ids, capabilities } = req.body;
      assert.deepEqual(
        { full_access, knowledge_base_ids, capabilities },
        { full_access: false, knowledge_base_ids: [ownedKnowledge.id], capabilities: ['retrieve'] },
      );
      const id = 100 + keys.size + revoked.length;
      const token = `sk-fixture-scoped-${id}`;
      keys.set(id, token);
      res.status(201).json({
        success: true,
        data: { id, token, scope_type: 'tenant', full_access, knowledge_base_ids, capabilities },
      });
    });
    upstream.delete('/api/v1/tenants/41001/api-keys/:id', (req, res) => {
      const id = Number(req.params.id);
      keys.delete(id);
      revoked.push(id);
      res.json({ success: true });
    });
    upstream.post('/api/v1/mcp-endpoints', (req, res) => {
      issuedBridges++;
      assert.deepEqual(req.body.knowledge_base_ids, [ownedKnowledge.id]);
      assert.deepEqual(req.body.tools, ['wiki_read_page']);
      res.status(201).json({
        success: true,
        data: {
          ...req.body,
          id: '55555555-5555-4555-8555-555555555555',
          tenant_id: 41001,
          token: bridgeToken,
        },
      });
    });
    upstream.get(`/api/v1/knowledgebase/${ownedKnowledge.id}/wiki/stats`, (_req, res) =>
      res.json({ total_pages: 1 }),
    );
    upstream.get(`/api/v1/knowledgebase/${ownedKnowledge.id}/wiki/graph`, (_req, res) =>
      res.json({ nodes: [], edges: [] }),
    );
    upstream.get('/api/v1/tenants/search', (req, res) => {
      const items =
        req.query.tenant_id === '41002'
          ? [existingWorkspace]
          : workspace &&
              (req.query.keyword === workspace.description || req.query.tenant_id === '41001')
            ? [workspace]
            : [];
      res.json({ success: true, data: { items, total: items.length } });
    });
    upstream.post('/api/v1/tenants', (req, res) => {
      createCount++;
      workspace = { ...req.body, id: 41001 };
      res.status(502).json({ message: 'Simulated lost creation response' });
    });
    upstream.post('/api/v1/system/admin/users/create', (req, res) => {
      accountCount++;
      assert.equal(req.body.email, inputLorePier.email);
      assert.equal(req.body.password, inputLorePier.password);
      if (req.body.username === 'peer-admin') {
        return res.status(409).json({ error: 'Username belongs to another account' });
      }
      assert.equal(req.body.username, `lorehelm-${peerId}`);
      res.status(201).json({
        user: {
          id: 'upstream-peer-id',
          email: req.body.email,
          username: req.body.username,
          is_active: true,
          is_system_admin: false,
          can_access_all_tenants: false,
        },
      });
    });
    upstream.post('/api/v1/tenants/41001/members', (req, res) => {
      assert.equal(req.get('X-Tenant-ID'), '41001');
      assert.deepEqual(req.body, { email: inputLorePier.email, role: 'owner' });
      activeOwner = {
        user_id: 'upstream-peer-id',
        email: req.body.email,
        role: req.body.role,
        status: 'active',
      };
      res.status(201).json({ success: true, data: activeOwner });
    });
    upstream.get('/api/v1/tenants/41001/members', (req, res) => {
      assert.equal(req.get('X-Tenant-ID'), '41001');
      res.json({
        success: true,
        data: {
          members: [
            activeOwner,
            {
              user_id: 'other-owner',
              email: 'fixture-admin@example.test',
              role: 'owner',
              status: 'active',
            },
          ],
          total: 2,
        },
      });
    });
    upstream.get('/api/v1/tenants/41002/members', (req, res) => {
      assert.equal(req.get('X-Tenant-ID'), '41002');
      const members = hasExistingOwner
        ? [
            {
              user_id: 'existing-owner',
              email: 'fixture-admin@example.test',
              role: 'owner',
              status: 'active',
            },
          ]
        : [];
      res.json({ success: true, data: { members, total: members.length } });
    });
    LorePierServer = await new Promise((resolve) => {
      const listening = upstream.listen(0, '127.0.0.1', () => resolve(listening));
    });
    ports.push(LorePierServer.address().port);
    process.env.LOREPIER_PROVISION_URL = `http://127.0.0.1:${LorePierServer.address().port}`;
    process.env.LOREPIER_PUBLIC_URL = 'https://lorepier.example.test';
    process.env.LOREPIER_PROVISION_EMAIL = 'service@example.test';
    process.env.LOREPIER_PROVISION_PASSWORD = 'fixture-operator-password';
    const platformHeaders = { Authorization: `Bearer ${platformToken}` };
    const memberList = await request(`/api/admin/tenants/${peer.tenant._id}/lorepier/members`, {
      headers: platformHeaders,
    });
    assert.equal(memberList.status, 200);
    assert.deepEqual(
      memberList.body.members.map(({ id, needsEmail }) => ({ id, needsEmail })),
      [{ id: peerId, needsEmail: true }],
    );
    const wrongTenant = await openLorePier(result.tenant._id, platformToken, inputLorePier);
    assert.equal(wrongTenant.status, 400);
    assert.equal(wrongTenant.body.code, 'member_invalid');
    assert.equal(createCount, 0);
    const lostResponse = await openLorePier(peer.tenant._id, platformToken, inputLorePier);
    assert.equal(lostResponse.status, 502);
    assert.equal(createCount, 1);
    const storedPending = await mongoose.models.Tenant.collection.findOne({ _id: peer.tenant._id });
    assert.equal(storedPending.LorePier.workspaceCreationStarted, true);
    const pending = await request('/api/admin/tenants', { headers: platformHeaders });
    assert.equal(pending.body.LorePierBindings[peer.tenant._id].status, 'pending');
    assert.equal(accountCount, 0);
    const attempts = await Promise.all([
      openLorePier(peer.tenant._id, platformToken, inputLorePier),
      openLorePier(peer.tenant._id, platformToken, inputLorePier),
    ]);
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 409]);
    const resumed = attempts.find(({ status }) => status === 201);
    assert.equal(resumed.body.binding.status, 'active');
    assert.equal(resumed.body.binding.workspaceId, 41001);
    assert.equal(resumed.body.binding.url, 'https://lorepier.example.test');
    assert.equal(createCount, 1);
    assert.equal(accountCount, 2);
    assert.equal((await openLorePier(peer.tenant._id, platformToken, inputLorePier)).status, 409);
    const alreadyLinked = await openLorePier(result.tenant._id, platformToken, {
      mode: 'link',
      memberId: String(adminId),
      email: 'fixture-admin@example.test',
      workspaceId: 41001,
    });
    assert.equal(alreadyLinked.status, 409);
    assert.equal(alreadyLinked.body.code, 'workspace_already_linked');
    const linkInput = {
      mode: 'link',
      memberId: String(adminId),
      email: 'fixture-admin@example.test',
      workspaceId: 41002,
    };
    const noOwner = await openLorePier(result.tenant._id, platformToken, linkInput);
    assert.equal(noOwner.status, 409);
    assert.equal(noOwner.body.code, 'owner_required');
    hasExistingOwner = true;
    const linked = await openLorePier(result.tenant._id, platformToken, linkInput);
    assert.equal(linked.status, 201);
    assert.equal(linked.body.binding.workspaceId, 41002);
    assert.equal(accountCount, 2);
    assert.equal(createCount, 1);
    const status = await request('/api/admin/tenants', { headers: platformHeaders });
    assert.equal(status.body.LorePierBindings[peer.tenant._id].status, 'active');
    assert.equal(status.body.LorePierBindings[result.tenant._id].workspaceId, 41002);
    assert.equal(
      status.body.tenants.some((tenant) => Object.hasOwn(tenant, 'LorePier')),
      false,
    );
    delete process.env.LOREPIER_PROVISION_PASSWORD;
    const operatorOff = await request('/api/admin/tenants', { headers: platformHeaders });
    assert.equal(operatorOff.body.LorePierProvisioningAvailable, false);
    assert.equal(
      operatorOff.body.LorePierBindings[peer.tenant._id].url,
      'https://lorepier.example.test',
    );

    process.env.LOREPIER_WIKI_SOURCES = JSON.stringify(
      [
        ['rate-fixture', result.tenant._id, '11111111-1111-4111-8111-111111111111'],
        ['peer-fixture', peer.tenant._id, '22222222-2222-4222-8222-222222222222'],
      ].map(([id, tenantId, knowledgeBaseId]) => ({
        id,
        name: id,
        tenantId,
        knowledgeBaseId,
        baseUrl: 'https://lorepier.example.test',
        apiKeyEnv: 'LOREPIER_FIXTURE_CONNECTION_KEY',
        access: { mode: 'roles', roles: ['ADMIN'] },
      })),
    );
    process.env.LOREPIER_FIXTURE_CONNECTION_KEY = 'fixture-connection-key';
    const pathConnection = '/api/remote-knowledge/connection';
    assert.equal((await request(pathConnection)).status, 401);
    const regularAccount = 'peer-fixture-regular';
    const regular = await tenantStorage.run({ tenantId: peer.tenant._id }, () =>
      registerUser(
        { ...input.admin, email: regularAccount, username: regularAccount },
        {},
        { requireNewUser: true },
      ),
    );
    assert.equal(regular.status, 200);
    const regularSession = await login('peer-fixture', regularAccount);
    assert.equal(regularSession.status, 200);
    assert.equal(
      (
        await request(pathConnection, {
          headers: { Authorization: `Bearer ${regularSession.body.token}` },
        })
      ).status,
      403,
    );
    const platformConnection = await request(pathConnection, { headers: platformHeaders });
    assert.equal(platformConnection.status, 200);
    assert.equal(platformConnection.body.workspace.id, 41002);
    assert.deepEqual(
      platformConnection.body.sources.map((source) => source.id),
      ['rate-fixture'],
    );
    const peerConnection = await request(pathConnection, {
      headers: { Authorization: `Bearer ${peerLogin.body.token}` },
    });
    assert.equal(peerConnection.status, 200);
    assert.equal(peerConnection.body.workspace.id, 41001);
    assert.deepEqual(
      peerConnection.body.sources.map((source) => source.id),
      ['peer-fixture'],
    );
    assert.equal(peerConnection.body.sources[0].credentialConfigured, true);
    assert.equal(JSON.stringify(peerConnection.body).includes('fixture-connection-key'), false);

    const ontology = '/api/remote-knowledge';
    const change = (route, method, body, token = peerLogin.body.token) =>
      request(ontology + route, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const discovery = await change('/connection/discover', 'POST', ownerCredentials);
    assert.equal(discovery.status, 200);
    assert.deepEqual(
      discovery.body.knowledgeBases.map(({ id }) => id),
      [ownedKnowledge.id],
    );
    const foreign = await change('/connection/sources', 'POST', {
      ...ownerCredentials,
      knowledgeBaseId: foreignKnowledge.id,
      revision: 0,
    });
    assert.equal(foreign.status, 403);
    assert.equal(keys.size, 0);
    assert.equal(
      (await change('/permissions/rate-fixture', 'PUT', { revision: 0, grants: [] })).status,
      404,
    );

    const sourceId = `lorepier-${ownedKnowledge.id}`;
    const attach = (revision) =>
      change('/connection/sources', 'POST', {
        ...ownerCredentials,
        knowledgeBaseId: ownedKnowledge.id,
        revision,
      });
    const attached = await attach(0);
    assert.equal(attached.status, 201);
    assert.equal(attached.body.revision, 1);
    assert.equal(issuedBridges, 1);
    assert.equal(keys.size, 1);
    assert.equal(JSON.stringify(attached.body).includes(bridgeToken), false);
    const store = await mongoose.models.Tenant.collection.findOne({ _id: peer.tenant._id });
    const managed = store.ontology.entries.find((entry) => entry.id === sourceId);
    const { loadOntologyConfigs } = require('@lorehelm/api');
    const configs = await loadOntologyConfigs(peer.tenant._id, {
      findTenant: runtime.db.findTenantOntology,
    });
    const credentials = configs.find((entry) => entry.id === sourceId);
    assert.equal(credentials.apiKey, keys.get(managed.connection.keyId));
    assert.equal(credentials.assetBridge.token, bridgeToken);
    assert.equal(JSON.stringify(store).includes(credentials.apiKey), false);
    assert.equal(JSON.stringify(store).includes(ownerCredentials.password), false);
    assert.equal(JSON.stringify(store).includes(bridgeToken), false);

    const group = await tenantStorage.run({ tenantId: peer.tenant._id }, async () =>
      runtime.db.createGroup({
        name: 'Wiki fixture group',
        source: 'local',
        memberIds: [regular.userId],
      }),
    );
    const authorize = (grants, revision) =>
      change(`/permissions/${sourceId}`, 'PUT', { grants, revision });
    assert.equal(
      (await authorize([{ type: 'user', id: String(adminId), level: 'browse' }], 1)).status,
      400,
    );
    const graph = (token = regularSession.body.token) =>
      request(`${ontology}/graph?source=${sourceId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    assert.equal((await graph()).status, 403);
    const userRequest = { user: { id: regular.userId, tenantId: peer.tenant._id, role: 'USER' } };
    const { authorizeOntologySources } = require('@lorehelm/api');
    const authorizeRuntime = () =>
      tenantStorage.run({ tenantId: peer.tenant._id }, async () =>
        authorizeOntologySources(userRequest, [sourceId]),
      );
    const groupGrant = { type: 'group', id: String(group._id), level: 'browse' };
    assert.equal((await authorize([groupGrant], 1)).status, 200);
    assert.equal((await graph()).status, 200);
    assert.equal((await graph(platformToken)).status, 404);
    await assert.rejects(authorizeRuntime, (error) => error.statusCode === 403);
    assert.equal((await authorize([{ ...groupGrant, level: 'enhance' }], 2)).status, 200);
    await authorizeRuntime();
    assert.equal((await attach(2)).status, 409);
    assert.equal((await attach(3)).status, 200);
    assert.deepEqual(revoked, [managed.connection.keyId]);
    assert.equal(issuedBridges, 1);
    await authorizeRuntime();
    assert.equal(
      (await change(`/connection/sources/${sourceId}`, 'PATCH', { revision: 4, enabled: false }))
        .status,
      200,
    );
    assert.equal((await graph()).status, 404);
    await assert.rejects(authorizeRuntime, (error) => error.statusCode === 404);

    for (const secret of [
      inputLorePier.password,
      'fixture-operator-password',
      'fixture-upstream-token',
    ]) {
      assert.equal(JSON.stringify(status.body).includes(secret), false);
      assert.equal(
        JSON.stringify(
          await mongoose.models.Tenant.collection.findOne({ _id: peer.tenant._id }),
        ).includes(secret),
        false,
      );
    }
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    if (LorePierServer) {
      LorePierServer.closeAllConnections();
      await new Promise((resolve) => LorePierServer.close(resolve));
    }
    await runtime.close();
    await mongo.stop();
    for (const port of ports) await assertPortReleased(port);
    console.log('temporary ports released');
  }
  console.log(
    'VERIFIED: singleton race, bootstrap, real login, tenant isolation, and LorePier provisioning recovery; temporary ports released',
  );
}

main()
  .then((result) => {
    if (result) console.log(result);
    process.exit(0);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
