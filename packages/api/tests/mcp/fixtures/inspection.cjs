const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const net = require('node:net');
const path = require('node:path');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { SSEServerTransport } = require('@modelcontextprotocol/sdk/server/sse.js');
const { ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
process.env.TENANT_ISOLATION_STRICT = 'true';
const {
  createModels,
  runAsSystem,
  tenantStorage,
  claimMCPInspection,
  finishMCPInspection,
} = require('@lorehelm/data-schemas');
const {
  runMCPInspectionBatch,
  testTenantMCPConnection,
  fingerprintMCPToolContract,
  readAssistantReview,
  createCapabilityCatalogService,
  createBusinessSkillService,
} = require('@lorehelm/api');

const oid = () => new mongoose.Types.ObjectId();
const owner = oid();
let mode = 'unchanged';
let requests = 0;
const sessions = new Map();
const baseTools = Array.from({ length: 13 }, (_, i) => ({
  name: i === 0 ? 'query_air_quality' : `tool_${i}`,
  description: 'original description',
  inputSchema: { type: 'object', properties: { time_expression: { type: 'string' } } },
}));
const http = createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/sse') {
      const transport = new SSEServerTransport('/messages', res);
      const mcp = new Server(
        { name: 'inspection-fixture', version: '1' },
        { capabilities: { tools: {} } },
      );
      mcp.setRequestHandler(ListToolsRequestSchema, async ({ params }) => {
        requests++;
        if (mode === 'failed' && params?.cursor) throw new Error('Second page unavailable');
        if (mode === 'empty') return { tools: [] };
        const offset = Number(params?.cursor ?? 0);
        const tools = baseTools
          .map((t, i) =>
            mode === 'changed' && i === 0 ? { ...t, description: 'updated description' } : t,
          )
          .filter((t) => mode !== 'removed' || t.name !== 'query_air_quality');
        return {
          tools: tools.slice(offset, offset + 3),
          ...(mode === 'cursor'
            ? { nextCursor: '3' }
            : offset + 3 < tools.length
              ? { nextCursor: String(offset + 3) }
              : {}),
        };
      });
      sessions.set(transport.sessionId, { mcp, transport });
      await mcp.connect(transport);
      return;
    }
    const id = new URL(req.url, 'http://localhost').searchParams.get('sessionId');
    const session = sessions.get(id);
    if (req.method === 'POST' && session)
      return await session.transport.handlePostMessage(req, res);
    res.writeHead(404).end();
  } catch (error) {
    res.destroy(error);
  }
});

async function released(port) {
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', () =>
      probe.close((error) => (error ? reject(error) : resolve())),
    );
  });
}

async function main() {
  const mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  const mongoPort = Number(new URL(mongo.getUri()).port);
  process.env.MONGO_URI = mongo.getUri();
  await mongoose.connect(mongo.getUri());
  const models = createModels(mongoose);
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  const httpPort = http.address().port;
  const config = {
    type: 'sse',
    url: `http://127.0.0.1:${httpPort}/sse`,
    timeout: 2000,
    initTimeout: 2000,
  };
  const inventory = (tools) => ({
    connectionFingerprint: 'fixture',
    tools,
    refreshedAt: new Date(),
  });
  const deps = {
    config: async (_kind, provider) =>
      provider.serverName === 'interactive'
        ? { ...config, requiresOAuth: true }
        : { ...config, startup: false },
    network: async () => ({ allowedAddresses: ['127.0.0.1'], validate: async () => {} }),
    inventory: (_config, tools) => inventory(tools),
    invalidate: async () => {},
    changed: () => {},
  };
  try {
    const catalog = await models.MCPServiceCatalog.create({
      key: 'fixture',
      name: 'Official fixture',
      status: 'ACTIVE',
      connectionTemplate: config,
      toolInventory: inventory(baseTools.slice(0, 3)),
      createdBy: owner,
      updatedBy: owner,
    });
    const servers = await runAsSystem(async () =>
      models.MCPServer.create([
        {
          serverName: 'same-name',
          tenantId: 'a',
          sourceType: 'TENANT_MANAGED',
          author: owner,
          config: { ...config, toolContracts: baseTools.slice(0, 3) },
        },
        {
          serverName: 'same-name',
          tenantId: 'b',
          sourceType: 'TENANT_MANAGED',
          author: owner,
          config: { ...config, toolContracts: baseTools.slice(0, 3) },
        },
        {
          serverName: 'official',
          tenantId: 'a',
          sourceType: 'PLATFORM_MANAGED',
          catalogId: catalog._id,
          config,
        },
        {
          serverName: 'interactive',
          tenantId: 'b',
          sourceType: 'TENANT_MANAGED',
          author: owner,
          config: { ...config, toolContracts: baseTools.slice(0, 3) },
        },
        {
          serverName: 'disabled',
          tenantId: 'b',
          sourceType: 'TENANT_MANAGED',
          status: 'DISABLED',
          author: owner,
          config,
        },
      ]),
    );
    async function bind(providerKind, providerId, tenantId, suffix) {
      const scope = tenantId
        ? { ownershipScope: 'TENANT', tenantId }
        : { ownershipScope: 'PLATFORM' };
      const key = `cap.${suffix}`;
      const contract = {
        providerName: 'fixture',
        toolName: baseTools[0].name,
        description: baseTools[0].description,
        inputSchema: baseTools[0].inputSchema,
      };
      const mapping = await models.CapabilityToolMapping.create({
        ...scope,
        capabilityKey: key,
        providerKind,
        providerId,
        toolName: contract.toolName,
        status: 'ACTIVE',
        contractSnapshot: { ...contract, capturedAt: new Date() },
        contractFingerprint: fingerprintMCPToolContract(contract, {
          providerKind,
          providerId: String(providerId),
        }),
        createdBy: owner,
        updatedBy: owner,
      });
      await models.CapabilityCatalog.create({
        ...scope,
        key,
        name: 'Air',
        description: 'Air capability',
        kind: 'TOOL_BUNDLE',
        createdBy: owner,
        updatedBy: owner,
      });
      const skill = await models.BusinessSkill.create({
        ...scope,
        key: `skill.${suffix}`,
        name: `Skill ${suffix}`,
        createdBy: owner,
        updatedBy: owner,
      });
      const revision = await models.BusinessSkillRevision.create({
        skillId: skill._id,
        revision: 1,
        role: 'DATA_ACCESS',
        state: 'PUBLISHED',
        requiredCapabilities: [{ key }],
        toolMembers: [
          { mappingId: String(mapping._id), contractFingerprint: mapping.contractFingerprint },
        ],
        instructions: 'Use air data',
        routingDescriptor: 'Air data',
        createdBy: owner,
        publishedAt: new Date(),
      });
      await models.BusinessSkill.updateOne(
        { _id: skill._id },
        { $set: { publishedRevisionId: revision._id } },
      );
      return { mapping, skill, revision, scope };
    }
    const official = await bind('PLATFORM_CATALOG', catalog._id, undefined, 'platform');
    const a = await bind('MCP_SERVER', servers[0]._id, 'a', 'tenant-a');
    const b = await bind('MCP_SERVER', servers[1]._id, 'b', 'tenant-b');
    const distributed = await bind('MCP_SERVER', servers[2]._id, 'a', 'distributed');
    const agent = (binding, tenantId, sourceType = 'TENANT_MANAGED') => ({
      id: 'agent_' + String(binding.skill._id),
      tenantId,
      sourceType,
      skillBindings: [{ skillId: binding.skill._id }],
    });
    await runMCPInspectionBatch(deps);
    assert.equal(requests, 15, 'all three independent providers require all five pages');
    const updated = await models.MCPServiceCatalog.findById(catalog._id).lean();
    assert.equal(updated.toolInventory.tools.length, 13);
    assert.equal(updated.inspection.status, 'SUCCESS');
    await tenantStorage.run({ tenantId: 'b' }, async () => {
      const interactive = await models.MCPServer.findById(servers[3]._id);
      assert.equal(interactive.inspection.status, 'MANUAL_REQUIRED');
      assert.equal(
        interactive.config.toolContracts.length,
        3,
        'user auth inspection retains the known catalog',
      );
      assert.ok(
        !(await models.MCPServer.findById(servers[4]._id)).inspection?.checkedAt,
        'disabled servers are not probed',
      );
    });
    assert.ok(updated.inspection.nextAt - updated.inspection.checkedAt === 24 * 60 * 60 * 1000);
    assert.equal((await models.CapabilityToolMapping.findById(official.mapping._id)).version, 1);
    await runMCPInspectionBatch(deps);
    assert.equal(requests, 15, 'successful providers are not inspected again before 24 hours');

    await tenantStorage.run({ tenantId: 'a' }, async () => {
      const actor = { ...a.scope, userId: String(owner) };
      const capabilities = createCapabilityCatalogService(mongoose, { resolveToolContract: async () => a.mapping.contractSnapshot });
      const skills = createBusinessSkillService(mongoose, { resolveTransactionSupport: async () => false });
      for (const status of ['AVAILABLE', 'UNAVAILABLE', 'UNKNOWN', 'AVAILABLE']) {
        await models.MCPServer.updateOne({ _id: servers[0]._id }, { $set: { health: { status, checkedAt: new Date() } } });
        const capability = (await capabilities.list(actor)).find((item) => item.key === a.mapping.capabilityKey);
        const skill = (await skills.list(actor)).find((item) => String(item._id) === String(a.skill._id));
        assert.equal(capability.available, status === 'AVAILABLE');
        assert.equal(skill.available, status === 'AVAILABLE');
        assert.equal(capability.requiresManualUpdate, false, 'A connection outage is not a contract change');
        assert.equal(skill.requiresManualUpdate, false);
        assert.equal((await readAssistantReview(agent(a, 'a'))).blocked, false, 'Availability badges must not broaden the contract review gate');
      }
    });

    mode = 'changed';
    await tenantStorage.run({ tenantId: 'a' }, async () => {
      const result = await testTenantMCPConnection('a', String(servers[0]._id), deps);
      assert.equal(result.source, 'MCP_SERVER');
      assert.equal(result.toolDiscovery.count, 13);
      assert.equal((await models.CapabilityToolMapping.findById(a.mapping._id)).status, 'STALE');
      assert.deepEqual(
        (await models.CapabilityToolMapping.findById(a.mapping._id)).contractSnapshot.inputSchema,
        a.mapping.contractSnapshot.inputSchema,
      );
      assert.equal(
        (await models.CapabilityToolMapping.findById(a.mapping._id)).contractFingerprint,
        a.mapping.contractFingerprint,
      );
      assert.equal((await readAssistantReview(agent(a, 'a'))).blocked, true);
      require('module-alias')({ base: path.resolve(__dirname, '../../../../../api') });
      const {
        initializeClient,
      } = require('../../../../../api/server/services/Endpoints/agents/initialize');
      for (const question of ['你好', '请分析这周空气质量']) {
        const req = {
          body: { messageId: `request-${question}`, text: question },
          user: { id: String(owner), tenantId: 'a', role: 'ADMIN' },
          config: { endpoints: { agents: { capabilities: [] } } },
        };
        const res = { write: () => true, flush: () => {}, headersSent: true };
        // Missing credentials prove the review gate precedes model initialization.
        const initialized = await initializeClient({
          req,
          res,
          endpointOption: {
            agent: Promise.resolve({
              ...agent(a, 'a'),
              name: 'Air assistant',
              provider: 'missing-provider',
            }),
          },
        });
        assert.equal(req.businessSkillLocalReply.reason, 'ASSISTANT_REVIEW_REQUIRED');
        assert.deepEqual(await initialized.client.buildMessages([], undefined, {}, {}), {
          prompt: [],
          tokenCountMap: {},
          promptTokens: 0,
        });
        let modelCalls = 0;
        initialized.client.chatCompletion = async () => {
          modelCalls++;
        };
        const reply = await initialized.client.sendCompletion([]);
        assert.equal(modelCalls, 0);
        assert.equal(reply.metadata.businessSkillExecution.status, 'BLOCKED');
        assert.equal(reply.metadata.businessSkillExecution.reason, 'ASSISTANT_REVIEW_REQUIRED');
        assert.ok(reply.completion[0].text.includes('请先联系管理员'));
      }
      assert.equal(
        (await readAssistantReview(agent(b, 'a'))).blocked,
        false,
        'foreign skill IDs grant no cross-tenant dependency access',
      );
      await assert.rejects(testTenantMCPConnection('a', String(servers[1]._id), deps), {
        code: 'MCP_NOT_FOUND',
      });
      await assert.rejects(testTenantMCPConnection('a', String(servers[2]._id), deps), {
        code: 'MCP_NOT_FOUND',
      });
      const service = createCapabilityCatalogService(mongoose, {
        resolveToolContract: async () => ({
          ...a.mapping.contractSnapshot,
          description: 'updated description',
        }),
      });
      const actor = { ...a.scope, userId: String(owner) };
      assert.equal(
        (await service.list(actor)).find((c) => c.key === a.mapping.capabilityKey)
          .requiresManualUpdate,
        true,
      );
      const skills = createBusinessSkillService(mongoose, {
        resolveTransactionSupport: async () => false,
      });
      assert.equal(
        (await skills.list(actor)).find((s) => String(s._id) === String(a.skill._id))
          .requiresManualUpdate,
        true,
      );
      await assert.rejects(
        service.updateMapping(
          String(a.mapping._id),
          {
            providerKind: 'MCP_SERVER',
            providerId: String(servers[0]._id),
            toolName: a.mapping.toolName,
            version: 2,
          },
          actor,
        ),
        { code: 'TOOL_BINDING_DEPRECATED' },
      );
      await service.removeMapping(String(a.mapping._id), 2, actor);
      const replacement = await service.addMapping(
        a.mapping.capabilityKey,
        {
          providerKind: 'MCP_SERVER',
          providerId: String(servers[0]._id),
          toolName: a.mapping.toolName,
        },
        actor,
      );
      assert.equal(
        (await readAssistantReview(agent(a, 'a'))).blocked,
        true,
        'reconfiguration alone must not unblock a frozen publication',
      );
      const fresh = await models.BusinessSkillRevision.create({
        skillId: a.skill._id,
        revision: 2,
        role: 'DATA_ACCESS',
        state: 'PUBLISHED',
        requiredCapabilities: [{ key: a.mapping.capabilityKey }],
        toolMembers: [
          {
            mappingId: String(replacement._id),
            contractFingerprint: replacement.contractFingerprint,
          },
        ],
        createdBy: owner,
      });
      await models.BusinessSkill.updateOne(
        { _id: a.skill._id },
        { $set: { publishedRevisionId: fresh._id } },
      );
      assert.equal((await readAssistantReview(agent(a, 'a'))).blocked, false);
    });
    await tenantStorage.run({ tenantId: 'b' }, async () =>
      assert.equal((await readAssistantReview(agent(b, 'b'))).blocked, false),
    );

    for (const failure of ['failed', 'cursor']) {
      mode = failure;
      await tenantStorage.run({ tenantId: 'b' }, async () => {
        const result = await testTenantMCPConnection('b', String(servers[1]._id), deps);
        assert.equal(result.success, false);
        assert.equal(
          (await models.MCPServer.findById(servers[1]._id)).config.toolContracts.length,
          13,
        );
        assert.equal((await models.CapabilityToolMapping.findById(b.mapping._id)).status, 'ACTIVE');
        assert.equal((await readAssistantReview(agent(b, 'b'))).blocked, false);
      });
    }
    mode = 'removed';
    await models.MCPServiceCatalog.updateOne(
      { _id: catalog._id },
      { $set: { 'inspection.nextAt': new Date(0) } },
    );
    await runMCPInspectionBatch(deps);
    assert.equal(
      (await models.CapabilityToolMapping.findById(official.mapping._id)).status,
      'STALE',
    );
    assert.equal(
      (await models.CapabilityToolMapping.findById(distributed.mapping._id)).status,
      'STALE',
    );
    assert.equal(
      (await readAssistantReview(agent(official, 'a', 'PLATFORM_MANAGED'))).blocked,
      true,
    );
    mode = 'empty';
    await tenantStorage.run({ tenantId: 'b' }, async () => {
      const result = await testTenantMCPConnection('b', String(servers[1]._id), deps);
      assert.equal(result.success, true);
      assert.equal(result.toolDiscovery.count, 0);
      assert.equal((await models.CapabilityToolMapping.findById(b.mapping._id)).status, 'STALE');
    });

    const future = new Date(Date.now() + 25 * 60 * 60 * 1000);
    const claims = await Promise.all([
      claimMCPInspection(mongoose.connection, 'PLATFORM_CATALOG', future),
      claimMCPInspection(mongoose.connection, 'PLATFORM_CATALOG', future),
    ]);
    assert.equal(claims.filter(Boolean).length, 1, 'durable claim prevents duplicate workers');
    await finishMCPInspection(claims.find(Boolean), 'SUCCESS', {}, undefined, future);
    const checked = await models.MCPServiceCatalog.findById(catalog._id);
    assert.equal(checked.inspection.nextAt - checked.inspection.checkedAt, 24 * 60 * 60 * 1000);
    const tenantClaim = await claimMCPInspection(mongoose.connection, 'MCP_SERVER', new Date(), {
      id: servers[1]._id,
      tenantId: 'b',
    });
    assert.ok(tenantClaim);
    await assert.rejects(testTenantMCPConnection('b', String(servers[1]._id), deps), {
      code: 'INSPECTION_RUNNING',
    });
    await tenantStorage.run({ tenantId: 'b' }, async () => {
      await models.MCPServer.updateOne(
        { _id: servers[1]._id },
        { $set: { 'config.title': 'Edited during inspection' } },
      );
    });
    assert.equal(
      (await finishMCPInspection(tenantClaim, 'SUCCESS', { 'config.toolContracts': baseTools }))
        .modifiedCount,
      0,
    );
    const retryClaim = await claimMCPInspection(mongoose.connection, 'MCP_SERVER', new Date(), {
      id: servers[1]._id,
      tenantId: 'b',
    });
    assert.ok(retryClaim, 'configuration conflicts release the inspection lease');
    await finishMCPInspection(retryClaim, 'MANUAL_REQUIRED');

    console.log(
      'VERIFIED: 13 tools, documentation drift, deletion, empty catalog, failures, isolation, daily lease, reconfiguration and publication gate',
    );
  } finally {
    for (const { mcp } of sessions.values()) await mcp.close().catch(() => {});
    http.closeAllConnections();
    await new Promise((resolve) => http.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
    await released(httpPort);
    await released(mongoPort);
    console.log('CLEANED UP: MCP and MongoDB test ports released');
  }
}
main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
