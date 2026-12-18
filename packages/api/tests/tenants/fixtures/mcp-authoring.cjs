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
process.env.JWT_SECRET = 'fixture-mcp-authoring-secret';
process.env.JWT_REFRESH_SECRET = 'fixture-mcp-authoring-refresh-secret';
process.env.USE_REDIS = 'false';
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
const {
  createModels,
  runAsSystem,
  tenantStorage,
  SystemCapabilities,
} = require('@lorehelm/data-schemas');
const { createMCPToolResourceId } = require('@lorehelm/api');
const { CacheKeys, PrincipalType, createMCPToolKey } = require('@lorehelm/data-provider');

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
    ['rateA', 'rateB', 'byteA', 'byteB', 'member'].map((key) => [
      key,
      new mongoose.Types.ObjectId(),
    ]),
  );
  const tenant = (actor) => (actor.startsWith('byte') ? 'tenant-byte' : 'tenant-rate');
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    require('module-alias')({ base: path.resolve(__dirname, '../../../../../api') });
    const db = require('~/models');
    const { createMCPServersRegistry } = require('~/config');
    createMCPServersRegistry(mongoose);
    const { createMCPProductToolInventory } = require('~/server/services/AgentProductMCPDiscovery');
    await runAsSystem(async () => {
      await db.initializeRoles();
      await db.seedDefaultRoles();
    });
    await models.Tenant.collection.insertMany([
      { _id: 'tenant-rate', name: 'Rate', slug: 'rate-fixture', status: 'ACTIVE' },
      { _id: 'tenant-byte', name: '字节', slug: 'byte-fixture', status: 'ACTIVE' },
    ]);
    await models.User.collection.insertMany(
      Object.entries(ids).map(([actor, _id]) => ({
        _id,
        email: actor,
        name: actor,
        tenantId: tenant(actor),
        role: actor === 'member' ? 'USER' : 'ADMIN',
      })),
    );
    await models.SystemGrant.collection.insertMany([
      ...[
        SystemCapabilities.ACCESS_ADMIN,
        SystemCapabilities.MANAGE_MCP_SERVERS,
        SystemCapabilities.MANAGE_BUSINESS_SKILLS,
      ].map((capability) => ({
        principalType: PrincipalType.ROLE,
        principalId: 'ADMIN',
        capability,
      })),
      {
        principalType: PrincipalType.USER,
        principalId: ids.rateA,
        capability: SystemCapabilities.MANAGE_BUSINESS_SKILL_CATALOG,
      },
    ]);
    let networkRequests = 0;
    const endpoint = http.createServer((_req, res) => {
      networkRequests++;
      res.writeHead(500).end('Authoring must not probe this endpoint');
    });
    openServers.push(endpoint);
    const endpointPort = await listen(endpoint);
    ports.push(endpointPort);
    const secret = 'fixture-only-platform-header';
    const template = {
      type: 'streamable-http',
      url: `http://127.0.0.1:${endpointPort}/mcp`,
      headers: { Authorization: `Bearer ${secret}` },
    };
    const catalogId = new mongoose.Types.ObjectId();
    const contract = (name) => ({
      name,
      description: 'Shared tool contract',
      inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
      outputSchema: { type: 'object', properties: { value: { type: 'number' } } },
    });
    await models.MCPServiceCatalog.collection.insertOne({
      _id: catalogId,
      key: 'shared-air',
      name: '共享大气 MCP',
      status: 'ACTIVE',
      connectionTemplate: template,
      toolInventory: createMCPProductToolInventory(template, [contract('query_air')]),
      createdBy: ids.rateA,
      updatedBy: ids.rateA,
    });
    const serverIds = {};
    const entitlements = {};
    for (const scope of ['rate', 'byte']) {
      serverIds[scope] = new mongoose.Types.ObjectId();
      entitlements[scope] = new mongoose.Types.ObjectId();
      await models.MCPServer.collection.insertOne({
        _id: serverIds[scope],
        tenantId: `tenant-${scope}`,
        serverName: 'shared-air',
        sourceType: 'PLATFORM_MANAGED',
        catalogId,
        entitlementId: entitlements[scope],
        config: { ...template, title: 'Legacy distributed server' },
        health: { status: 'AVAILABLE', checkedAt: new Date() },
      });
      await models.TenantMCPEntitlement.collection.insertOne({
        _id: entitlements[scope],
        tenantId: `tenant-${scope}`,
        catalogId,
        provisionedServerId: serverIds[scope],
        status: 'ACTIVE',
        createdBy: ids.rateA,
        updatedBy: ids.rateA,
      });
    }
    const localId = new mongoose.Types.ObjectId();
    await models.MCPServer.collection.insertOne({
      _id: localId,
      tenantId: 'tenant-rate',
      serverName: 'local-air',
      sourceType: 'TENANT_MANAGED',
      config: { ...template, title: '租户自有 MCP', toolContracts: [contract('local_query')] },
      health: { status: 'AVAILABLE', checkedAt: new Date() },
    });
    passport.use(require('~/strategies/jwtStrategy')());
    const app = express();
    app.use(express.json(), passport.initialize());
    app.use('/api/business-skills', require('~/server/routes/businessSkills'));
    app.use('/api/admin/mcp-permissions', require('~/server/routes/admin/mcpPermissions'));
    const server = http.createServer(app);
    openServers.push(server);
    const port = await listen(server);
    ports.push(port);
    let checks = 0;
    const request = async (actor, route, expected = 200, options = {}) => {
      const response = await fetch(`http://127.0.0.1:${port}${route}`, {
        method: options.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${jwt.sign(
            { id: String(ids[actor]), tenantId: options.tenant ?? tenant(actor) },
            process.env.JWT_SECRET,
            { expiresIn: '3m' },
          )}`,
          'Content-Type': 'application/json',
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      });
      const result = await response.json();
      assert.equal(response.status, expected, `${actor} ${route}: ${JSON.stringify(result)}`);
      assert.ok(!JSON.stringify(result).includes(secret), 'Platform credential leaked');
      checks++;
      return result;
    };
    const route = '/api/business-skills/capability-tools?scope=TENANT';
    const originalFingerprints = new Map();
    for (const scope of ['rate', 'byte']) {
      const first = await request(`${scope}A`, route);
      const peer = await request(`${scope}B`, route);
      assert.deepEqual(first, peer);
      const distributed = peer.tools.filter((tool) => tool.providerId === String(serverIds[scope]));
      assert.deepEqual(
        distributed.map((tool) => tool.toolName),
        ['query_air'],
      );
      assert.deepEqual(distributed[0].outputSchema, contract('query_air').outputSchema);
      assert.equal(distributed[0].currentFingerprint.length, 64);
      originalFingerprints.set(String(serverIds[scope]), distributed[0].currentFingerprint);
      assert.equal(
        peer.services.some(
          (service) => service.providerId === String(serverIds[scope === 'rate' ? 'byte' : 'rate']),
        ),
        false,
      );
    }
    const rateTools = await request('rateB', route);
    assert.ok(
      rateTools.tools.some(
        (tool) => tool.providerId === String(localId) && tool.toolName === 'local_query',
      ),
    );
    const management = await request(
      'rateB',
      '/api/admin/mcp-permissions/servers?metadataOnly=true',
    );
    assert.equal(
      management.servers.find((item) => item.id === String(serverIds.rate)).tools.length,
      1,
    );
    assert.equal(
      management.servers.find((item) => item.id === String(serverIds.rate)).healthStatus,
      undefined,
      "An unchecked official catalog must not inherit the distributed server's old green state",
    );
    await models.MCPServiceCatalog.collection.updateOne(
      { _id: catalogId },
      { $set: { health: { status: 'UNAVAILABLE', checkedAt: new Date() } } },
    );
    const failedCheck = await request(
      'rateB',
      '/api/admin/mcp-permissions/servers?metadataOnly=true',
    );
    assert.equal(
      failedCheck.servers.find((item) => item.id === String(serverIds.rate)).healthStatus,
      'UNAVAILABLE',
    );
    assert.equal(
      failedCheck.servers.find((item) => item.id === String(serverIds.rate)).discoveryStatus,
      'unavailable',
    );
    assert.equal(
      failedCheck.servers.find((item) => item.id === String(serverIds.rate)).tools.length,
      1,
    );
    const checkedAt = new Date();
    await models.MCPServiceCatalog.collection.updateOne(
      { _id: catalogId },
      { $set: { health: { status: 'AVAILABLE', checkedAt } } },
    );
    const recovered = await request(
      'rateB',
      '/api/admin/mcp-permissions/servers?metadataOnly=true',
    );
    assert.equal(
      recovered.servers.find((item) => item.id === String(serverIds.rate)).healthStatus,
      'AVAILABLE',
    );
    assert.equal(
      recovered.servers.find((item) => item.id === String(serverIds.rate)).healthCheckedAt,
      checkedAt.toISOString(),
    );
    await request('member', route, 403);
    await request('rateB', '/api/business-skills/capability-tools?scope=PLATFORM', 403);
    await request('rateB', route, 401, { tenant: 'tenant-byte' });

    const tool = rateTools.tools.find((item) => item.toolName === 'query_air');
    const capability = await request(
      'rateB',
      '/api/business-skills/capabilities?scope=TENANT',
      201,
      {
        method: 'POST',
        body: {
          kind: 'TOOL_BUNDLE',
          name: '空气质量查询',
          description: '共享工具业务能力',
          mapping: {
            providerKind: 'MCP_SERVER',
            providerId: String(serverIds.rate),
            toolName: 'query_air',
            expectedContractFingerprint: tool.currentFingerprint,
          },
        },
      },
    );
    const peerMappings = await request(
      'rateA',
      `/api/business-skills/capabilities/${capability.key}/mappings?scope=TENANT`,
    );
    assert.equal(peerMappings.mappings[0].contractSnapshot.toolName, 'query_air');
    assert.equal(peerMappings.mappings[0].providerId, String(serverIds.rate));
    await models.MCPServiceCatalog.collection.updateOne(
      { _id: catalogId },
      { $set: { name: '共享大气 MCP 新名称' } },
    );
    await models.MCPServer.collection.updateOne(
      { _id: localId },
      { $set: { 'config.title': '租户自有 MCP 新名称' } },
    );
    for (const actor of ['rateA', 'rateB', 'byteA', 'byteB']) {
      const renamed = await request(actor, route);
      const providerId = String(serverIds[tenant(actor).slice(7)]);
      const renamedTool = renamed.tools.find((item) => item.providerId === providerId);
      assert.equal(renamedTool.providerName, '共享大气 MCP 新名称');
      assert.equal(renamedTool.currentFingerprint, originalFingerprints.get(providerId));
      assert.equal(
        renamed.services.find((item) => item.providerId === providerId).providerName,
        '共享大气 MCP 新名称',
      );
      const localTool = renamed.tools.find((item) => item.providerId === String(localId));
      if (tenant(actor) === 'tenant-rate') {
        assert.equal(localTool.providerName, '租户自有 MCP 新名称');
        assert.equal(
          localTool.currentFingerprint,
          rateTools.tools.find((item) => item.providerId === String(localId)).currentFingerprint,
        );
      } else {
        assert.equal(localTool, undefined);
      }
    }
    const unchangedMappings = await request(
      'rateB',
      `/api/business-skills/capabilities/${capability.key}/mappings?scope=TENANT`,
    );
    assert.deepEqual(unchangedMappings.mappings, peerMappings.mappings);
    await models.AclEntry.collection.insertMany([
      {
        tenantId: 'tenant-rate',
        principalType: 'role',
        principalId: 'ADMIN',
        resourceType: 'mcpServer',
        resourceId: serverIds.rate,
        permBits: 1,
      },
      {
        tenantId: 'tenant-rate',
        principalType: 'role',
        principalId: 'ADMIN',
        resourceType: 'mcpTool',
        resourceId: new mongoose.Types.ObjectId(
          createMCPToolResourceId(serverIds.rate, 'query_air'),
        ),
        permBits: 1,
      },
    ]);
    await require('~/cache/getLogStores')(CacheKeys.APP_CONFIG).set('_BASE_', { mcpConfig: {} });
    const {
      resolveBusinessSkillMCPPlan,
    } = require('~/server/services/Endpoints/agents/initialize');
    await models.MCPServer.collection.updateOne(
      { _id: serverIds.rate },
      {
        $set: {
          'config.toolContracts': [
            {
              ...contract('query_air'),
              description: 'Obsolete instructions referencing a removed follow-up tool',
              inputSchema: {
                type: 'object',
                properties: { obsolete: { type: 'boolean' } },
                required: ['obsolete'],
              },
            },
          ],
        },
      },
    );
    const readRuntimePlan = () =>
      tenantStorage.run({ tenantId: 'tenant-rate', userId: String(ids.rateB) }, () =>
        resolveBusinessSkillMCPPlan({
          req: {
            user: { id: String(ids.rateB), tenantId: 'tenant-rate', role: 'ADMIN' },
            body: { text: '查询空气质量' },
          },
          agent: { id: 'fixture-assistant', tools: [createMCPToolKey('query_air', 'shared-air')] },
          runtime: {
            ownershipScope: 'TENANT',
            tenantId: 'tenant-rate',
            status: 'READY',
            fragment: '查询空气质量',
            requiredCapabilities: [{ key: capability.key, qualifiers: {} }],
          },
        }),
      );
    const renamedPlan = await readRuntimePlan();
    assert.deepEqual(
      renamedPlan.effectiveToolKeys,
      [createMCPToolKey('query_air', 'shared-air')],
      'A stale distributed instance must not override the confirmed catalog',
    );
    assert.equal(renamedPlan.diagnostics.driftedCandidateCount, 0);
    const aclFilter = {
      tenantId: 'tenant-rate',
      resourceType: 'mcpTool',
      resourceId: new mongoose.Types.ObjectId(createMCPToolResourceId(serverIds.rate, 'query_air')),
    };
    const acl = await models.AclEntry.collection.findOne(aclFilter);
    await models.AclEntry.collection.deleteMany(aclFilter);
    assert.equal(
      (await readRuntimePlan()).effectiveToolKeys.length,
      0,
      'Fresh catalog metadata must never bypass caller ACL',
    );
    await models.AclEntry.collection.insertOne(acl);

    assert.equal(
      renamedPlan.diagnostics.toolAccessDecisions[0].serverDisplayName,
      '共享大气 MCP 新名称',
    );
    assert.equal(renamedPlan.diagnostics.toolContractIssues.length, 0);
    await models.MCPServiceCatalog.collection.updateOne(
      { _id: catalogId },
      {
        $set: {
          toolInventory: createMCPProductToolInventory(template, [
            {
              ...contract('query_air'),
              inputSchema: {
                type: 'object',
                properties: { city: { type: 'string', default: '武汉' } },
                required: ['city'],
              },
            },
          ]),
        },
      },
    );
    const driftedPlan = await readRuntimePlan();
    assert.equal(driftedPlan.diagnostics.toolContractIssues[0].providerName, '共享大气 MCP 新名称');
    assert.equal(driftedPlan.diagnostics.toolContractIssues[0].reason, 'FINGERPRINT_MISMATCH');
    assert.equal(driftedPlan.effectiveToolKeys.length, 0);
    assert.deepEqual(
      (
        await request(
          'rateB',
          `/api/business-skills/capabilities/${capability.key}/mappings?scope=TENANT`,
        )
      ).mappings,
      peerMappings.mappings.map((mapping) => ({ ...mapping, status: 'STALE' })),
    );
    await models.MCPServiceCatalog.collection.updateOne(
      { _id: catalogId },
      { $set: { toolInventory: createMCPProductToolInventory(template, [contract('query_air')]) } },
    );
    await request(
      'rateB',
      `/api/business-skills/capabilities/${capability.key}/mappings?scope=TENANT`,
      409,
      {
        method: 'POST',
        body: {
          providerKind: 'MCP_SERVER',
          providerId: String(serverIds.byte),
          toolName: 'query_air',
        },
      },
    );

    await models.MCPServiceCatalog.collection.updateOne(
      { _id: catalogId },
      {
        $set: {
          toolInventory: createMCPProductToolInventory(template, [
            contract('query_air'),
            contract('query_hourly'),
          ]),
        },
      },
    );
    for (const actor of ['rateA', 'rateB', 'byteA', 'byteB']) {
      const updated = await request(actor, route);
      assert.equal(
        updated.services.find(
          (service) => service.providerId === String(serverIds[tenant(actor).slice(7)]),
        ).toolCount,
        2,
      );
    }
    await models.TenantMCPEntitlement.collection.updateOne(
      { _id: entitlements.rate },
      { $set: { status: 'DISABLED' } },
    );
    const revoked = await request('rateB', route);
    assert.equal(
      revoked.tools.some((item) => item.providerId === String(serverIds.rate)),
      false,
    );
    assert.equal((await request('byteB', route)).tools.length, 2);
    await models.TenantMCPEntitlement.collection.updateOne(
      { _id: entitlements.rate },
      { $set: { status: 'ACTIVE' } },
    );
    await models.MCPServiceCatalog.collection.updateOne(
      { _id: catalogId },
      { $set: { status: 'DISABLED' } },
    );
    assert.equal(
      (await request('rateB', route)).tools.some(
        (item) => item.providerId === String(serverIds.rate),
      ),
      false,
    );
    await models.MCPServiceCatalog.collection.updateOne(
      { _id: catalogId },
      {
        $set: { status: 'ACTIVE', 'connectionTemplate.url': `${template.url}/changed` },
      },
    );
    assert.equal(
      (await request('byteB', route)).tools.length,
      0,
      'Stale fingerprint must not expose old tools',
    );
    await models.MCPServiceCatalog.collection.updateOne(
      { _id: catalogId },
      {
        $set: { connectionTemplate: template },
      },
    );
    await models.MCPServer.collection.updateOne(
      { _id: serverIds.rate },
      { $set: { status: 'DISABLED' } },
    );
    assert.equal(
      (await request('rateB', route)).tools.some(
        (item) => item.providerId === String(serverIds.rate),
      ),
      false,
    );
    assert.equal(networkRequests, 0, 'Metadata reads must not make runtime MCP connections');
    console.log(
      `VERIFIED: ${checks} real HTTP checks; legacy distributions, Rate/Byte peer admins, capability mapping, lifecycle, fingerprints, credentials, zero MCP probes`,
    );
  } finally {
    for (const server of openServers.reverse()) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
    await mongoose.disconnect();
    await mongo.stop();
    for (const port of ports) await assertPortReleased(port);
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
