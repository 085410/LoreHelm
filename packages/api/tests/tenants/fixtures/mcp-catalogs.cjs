const assert = require('node:assert/strict');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');
const passport = require('passport');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.JWT_SECRET = 'fixture-mcp-catalogs-secret';
process.env.JWT_REFRESH_SECRET = 'fixture-mcp-catalogs-refresh-secret';
process.env.USE_REDIS = 'false';
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
const {
  createModels,
  runAsSystem,
  tenantStorage,
  SystemCapabilities,
} = require('@lorehelm/data-schemas');
const { PrincipalType } = require('@lorehelm/data-provider');

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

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
  const openServers = [];
  const ports = [mongo.instanceInfo.port];
  const ids = Object.fromEntries(
    ['platform', 'tenantAdmin', 'member'].map((actor) => [actor, new mongoose.Types.ObjectId()]),
  );
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    require('module-alias')({ base: path.resolve(__dirname, '../../../../../api') });
    const db = require('~/models');
    const { createMCPServersRegistry, getMCPServersRegistry } = require('~/config');
    createMCPServersRegistry(mongoose);
    await runAsSystem(async () => {
      await db.initializeRoles();
      await db.seedDefaultRoles();
    });
    await models.Tenant.collection.insertMany([
      { _id: 'tenant-rate', name: 'Rate', slug: 'catalog-rate-fixture', status: 'ACTIVE' },
      { _id: 'tenant-byte', name: 'Byte', slug: 'catalog-byte-fixture', status: 'ACTIVE' },
    ]);
    await models.User.collection.insertMany(
      Object.entries(ids).map(([actor, _id]) => ({
        _id,
        email: actor,
        name: actor,
        tenantId: 'tenant-rate',
        role: actor === 'member' ? 'USER' : 'ADMIN',
      })),
    );
    await models.SystemGrant.collection.insertMany([
      ...[SystemCapabilities.ACCESS_ADMIN, SystemCapabilities.MANAGE_MCP_SERVERS].map(
        (capability) => ({ principalType: PrincipalType.ROLE, principalId: 'ADMIN', capability }),
      ),
      {
        principalType: PrincipalType.USER,
        principalId: ids.platform,
        capability: SystemCapabilities.MANAGE_MCP_CATALOG,
      },
    ]);

    let endpointRequests = 0;
    const endpoint = http.createServer((_req, res) => {
      endpointRequests++;
      res.writeHead(500).end('Catalog identifier validation must not probe MCP');
    });
    openServers.push(endpoint);
    const endpointPort = await listen(endpoint);
    ports.push(endpointPort);
    const template = { type: 'streamable-http', url: `http://127.0.0.1:${endpointPort}/mcp` };
    const catalogInput = (key, name) => ({ key, name, connectionTemplate: template });
    passport.use(require('~/strategies/jwtStrategy')());
    const app = express();
    app.use(express.json(), passport.initialize());
    const { requireJwtAuth } = require('~/server/middleware');
    const {
      createMCPServerController,
      updateMCPServerController,
    } = require('~/server/controllers/mcp');
    // Exercise only early input rejection here; production route authorization is tested separately.
    app.post('/fixture/mcp', requireJwtAuth, createMCPServerController);
    app.patch('/fixture/mcp/:serverName', requireJwtAuth, updateMCPServerController);
    app.use('/api/admin/mcp-products', require('~/server/routes/admin/mcpProducts'));
    const server = http.createServer(app);
    openServers.push(server);
    const port = await listen(server);
    ports.push(port);

    const request = async (actor, method, route, body, expected) => {
      const requestPath = route.startsWith('/fixture/') ? route : `/api/admin/mcp-products${route}`;
      const response = await fetch(`http://127.0.0.1:${port}${requestPath}`, {
        method,
        headers: {
          Authorization: `Bearer ${jwt.sign(
            { id: String(ids[actor]), tenantId: 'tenant-rate' },
            process.env.JWT_SECRET,
            { expiresIn: '3m' },
          )}`,
          'Content-Type': 'application/json',
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      const result = await response.json();
      assert.equal(
        response.status,
        expected,
        `${actor} ${method} ${route}: ${JSON.stringify(result)}`,
      );
      return result;
    };

    const accessRoute = '/catalogs/network-access/check';
    const privateUrl = 'http://10.0.0.42:18002/mcp';
    for (const actor of ['tenantAdmin', 'member']) {
      await request(actor, 'POST', accessRoute, { url: privateUrl }, 403);
    }
    assert.deepEqual(await request('platform', 'POST', accessRoute, { url: privateUrl }, 200), {
      privateEndpoint: true,
      approved: false,
    });
    const tenantPolicy = await db.createMCPNetworkPolicy({
      scopeType: 'TENANT',
      tenantId: 'tenant-rate',
      host: '10.0.0.42',
      port: 18002,
      actorId: ids.platform,
    });
    assert.equal(
      (await request('platform', 'POST', accessRoute, { url: privateUrl }, 200)).approved,
      false,
      'An official catalog must not accept a tenant-only network rule',
    );
    const sharedPolicy = await db.createMCPNetworkPolicy({
      scopeType: 'PLATFORM_SHARED',
      host: '10.0.0.42',
      port: 18002,
      actorId: ids.platform,
    });
    assert.deepEqual(await request('platform', 'POST', accessRoute, { url: privateUrl }, 200), {
      privateEndpoint: true,
      approved: true,
    });
    assert.equal(
      (
        await request(
          'platform',
          'POST',
          accessRoute,
          { url: 'http://10.0.0.42:18003/mcp' },
          200,
        )
      ).approved,
      false,
      'Approval is specific to the host and port',
    );
    await db.updateMCPNetworkPolicy(sharedPolicy._id, {
      status: 'DISABLED',
      actorId: ids.platform,
    });
    assert.equal(
      (await request('platform', 'POST', accessRoute, { url: privateUrl }, 200)).approved,
      false,
    );
    assert.deepEqual(await request('platform', 'POST', accessRoute, { url: template.url }, 200), {
      privateEndpoint: true,
      approved: false,
    });
    assert.deepEqual(
      await request('platform', 'POST', accessRoute, { url: 'https://8.8.8.8/mcp' }, 200),
      {
        privateEndpoint: false,
        approved: false,
      },
    );
    await request('platform', 'POST', accessRoute, { url: 'invalid endpoint' }, 400);
    await request('platform', 'POST', accessRoute, {}, 400);
    assert.equal(await models.MCPServiceCatalog.collection.countDocuments({}), 0);
    assert.equal(await models.MCPServer.collection.countDocuments({}), 0);
    assert.equal(endpointRequests, 0, 'Network hints must not connect to an MCP server');
    await db.deleteMCPNetworkPolicy(tenantPolicy._id);
    await db.deleteMCPNetworkPolicy(sharedPolicy._id);

    // Invalid keys win over an invalid connection template, before endpoint policy or health checks.
    const invalidKeys = [
      undefined,
      null,
      '',
      'Hunan-Air-Quality',
      'hunan air quality',
      '-hunan',
      'hunan-',
      'a'.repeat(129),
      'hunan_mcp_quality',
      'constructor',
      'prototype',
      'then',
      '__proto__',
    ];
    for (const key of invalidKeys) {
      const result = await request(
        'platform',
        'POST',
        '/catalogs',
        { ...catalogInput(key, '湖南空气质量'), connectionTemplate: { url: 'invalid endpoint' } },
        400,
      );
      assert.equal(result.error, 'INVALID_CATALOG_KEY');
      const tenantResult = await request(
        'tenantAdmin',
        'POST',
        '/fixture/mcp',
        { serverName: key, config: { url: 'invalid endpoint' } },
        400,
      );
      assert.equal(tenantResult.error, 'INVALID_MCP_IDENTIFIER');
    }
    const tenantRename = await request(
      'tenantAdmin',
      'PATCH',
      '/fixture/mcp/hunan-air-quality',
      { serverName: 'replacement-air', config: { url: 'invalid endpoint' } },
      400,
    );
    assert.equal(tenantRename.error, 'MCP_IDENTIFIER_IMMUTABLE');
    for (const actor of ['tenantAdmin', 'member']) {
      await request(
        actor,
        'POST',
        '/catalogs',
        catalogInput('hunan-air-quality', '湖南空气质量'),
        403,
      );
      await request(actor, 'GET', '/catalogs', undefined, 403);
    }
    assert.equal(endpointRequests, 0);
    assert.equal(await models.MCPServiceCatalog.collection.countDocuments({}), 0);

    const {
      createMCPProductDistributionService,
    } = require('~/server/services/MCPProductDistribution');
    const service = createMCPProductDistributionService();
    for (const key of invalidKeys) {
      await assert.rejects(
        service.createCatalog(catalogInput(key, 'Invalid identifier'), ids.platform),
        (error) => error.code === 'INVALID_CATALOG_KEY' && error.statusCode === 400,
      );
    }

    // Start the race before any catalog exists, exercising real lazy index creation as well.
    const attempts = await Promise.allSettled([
      service.createCatalog(catalogInput('concurrent-air', 'Concurrent air A'), ids.platform),
      service.createCatalog(catalogInput('concurrent-air', 'Concurrent air B'), ids.platform),
    ]);
    assert.equal(attempts.filter((attempt) => attempt.status === 'fulfilled').length, 1);
    const loser = attempts.find((attempt) => attempt.status === 'rejected');
    assert.equal(loser.reason.code, 11000);
    assert.deepEqual(loser.reason.keyPattern, { key: 1 });
    assert.equal(await models.MCPServiceCatalog.collection.countDocuments({}), 1);
    assert.equal(
      await models.MCPServiceCatalog.collection.countDocuments({ key: 'concurrent-air' }),
      1,
    );

    const catalog = await service.createCatalog(
      catalogInput('hunan-air-quality', '湖南空气质量'),
      ids.platform,
    );
    assert.equal(catalog.key, 'hunan-air-quality');
    assert.equal(catalog.connectionTemplate.title, 'hunan-air-quality');
    await assert.rejects(
      service.createCatalog(
        catalogInput('hunan-air-quality', 'Different display name'),
        ids.platform,
      ),
      (error) => error.code === 11000 && error.keyPattern?.key === 1,
    );
    assert.equal(await models.MCPServiceCatalog.collection.countDocuments({}), 2);
    const catalogId = String(catalog._id);
    const renamed = await request(
      'platform',
      'PATCH',
      `/catalogs/${catalogId}`,
      { name: '湖南空气质量新版' },
      200,
    );
    assert.equal(renamed.catalog.key, 'hunan-air-quality');
    assert.equal(renamed.catalog.name, '湖南空气质量新版');
    assert.equal(renamed.catalog.connectionTemplate.title, 'hunan-air-quality');
    for (const key of ['hunan-air-quality', 'replacement-air', null]) {
      const result = await request(
        'platform',
        'PATCH',
        `/catalogs/${catalogId}`,
        { key, connectionTemplate: { url: 'invalid endpoint' } },
        400,
      );
      assert.equal(result.error, 'KEY_IMMUTABLE');
    }
    await assert.rejects(
      service.updateCatalog(catalogId, { key: 'replacement-air' }, ids.platform),
      (error) => error.code === 'KEY_IMMUTABLE',
    );
    assert.equal((await service.getCatalog(catalogId)).key, 'hunan-air-quality');

    // Logical catalog key stays global while physical names allocate within each tenant.
    await models.MCPServer.collection.createIndex({ serverName: 1, tenantId: 1 }, { unique: true });
    await models.MCPServer.collection.createIndex(
      { entitlementId: 1 },
      { unique: true, sparse: true },
    );
    await models.MCPServer.collection.insertOne({
      tenantId: 'tenant-rate',
      serverName: 'hunan-air-quality',
      sourceType: 'TENANT_MANAGED',
      author: ids.tenantAdmin,
      config: template,
    });
    const physicalConfig = await getMCPServersRegistry().decodePlatformTemplate(
      catalog.connectionTemplate,
    );
    const entitlementIds = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    await models.TenantMCPEntitlement.collection.insertMany(
      ['tenant-rate', 'tenant-byte'].map((tenantId, index) => ({
        _id: entitlementIds[index],
        tenantId,
        catalogId: catalog._id,
        status: 'ACTIVE',
        createdBy: ids.platform,
        updatedBy: ids.platform,
      })),
    );
    const materialize = (tenantId, entitlementId) =>
      tenantStorage.run({ tenantId, userId: String(ids.platform) }, () =>
        db.createPlatformMCPServer({
          config: physicalConfig,
          displayName: '湖南空气质量新版',
          catalogId: catalog._id,
          entitlementId,
        }),
      );
    const rateServer = await materialize('tenant-rate', entitlementIds[0]);
    assert.equal(rateServer.tenantId, 'tenant-rate');
    assert.equal(rateServer.serverName, 'hunan-air-quality-2');
    assert.equal(String(rateServer.catalogId), catalogId);
    assert.equal(
      String((await materialize('tenant-rate', entitlementIds[0]))._id),
      String(rateServer._id),
    );
    const byteServer = await materialize('tenant-byte', entitlementIds[1]);
    assert.equal(byteServer.tenantId, 'tenant-byte');
    assert.equal(byteServer.serverName, 'hunan-air-quality');
    assert.notEqual(String(byteServer._id), String(rateServer._id));
    assert.equal((await service.getCatalog(catalogId)).key, 'hunan-air-quality');
    assert.equal(await models.MCPServer.collection.countDocuments({}), 3);
    assert.equal(endpointRequests, 0);
  } finally {
    for (const server of openServers.reverse()) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
    await mongoose.disconnect();
    await mongo.stop();
    for (const port of ports) await assertPortReleased(port);
    console.log('all fixture ports released');
  }
  console.log(
    'VERIFIED platform MCP identifier validation, uniqueness, immutability and tenant allocation',
  );
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
