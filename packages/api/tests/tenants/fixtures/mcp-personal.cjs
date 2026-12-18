const assert = require('node:assert/strict');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const os = require('node:os');
const express = require('express');
const jwt = require('jsonwebtoken');
const passport = require('passport');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const {
  StreamableHTTPServerTransport,
} = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.USE_REDIS = 'false';
process.env.JWT_SECRET = 'personal-mcp-fixture';
process.env.JWT_REFRESH_SECRET = 'personal-mcp-refresh-fixture';
const schemas = require('@lorehelm/data-schemas');
const api = require('@lorehelm/api');
const {
  CacheKeys,
  PrincipalType,
  AccessRoleIds,
  PermissionBits,
} = require('@lorehelm/data-provider');
async function listen(server) {
  await new Promise((resolve) => server.listen(0, '0.0.0.0', resolve));
  return server.address().port;
}
async function released(port) {
  const probe = net.createServer();
  await new Promise((resolve, reject) =>
    probe.once('error', reject).listen(port, '127.0.0.1', resolve),
  );
  await new Promise((resolve) => probe.close(resolve));
}
async function main() {
  const mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  process.env.MONGO_URI = mongo.getUri();
  const models = schemas.createModels(mongoose);
  const ids = Object.fromEntries(
    ['owner', 'peer', 'admin', 'platform', 'foreign'].map((key) => [
      key,
      new mongoose.Types.ObjectId(),
    ]),
  );
  const tenantId = 'personal-fixture';
  const user = (actor) => ({
    id: String(ids[actor]),
    tenantId: actor === 'foreign' ? 'foreign-fixture' : tenantId,
    role: ['admin', 'platform', 'foreign'].includes(actor) ? 'ADMIN' : 'USER',
  });
  const servers = [],
    ports = [mongo.instanceInfo.port],
    transports = new Set();
  let endpointRequests = 0;
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    require('module-alias')({ base: path.resolve(__dirname, '../../../../../api') });
    const db = require('~/models');
    await schemas.runAsSystem(async () => {
      await db.initializeRoles();
      await db.seedDefaultRoles();
    });
    await models.Tenant.collection.insertMany([
      { _id: tenantId, name: 'Personal fixture', slug: 'personal-fixture', status: 'ACTIVE' },
      {
        _id: 'foreign-fixture',
        name: 'Foreign fixture',
        slug: 'foreign-fixture',
        status: 'ACTIVE',
      },
    ]);
    await models.User.collection.insertMany(
      Object.entries(ids).map(([actor, _id]) => ({
        _id,
        tenantId: user(actor).tenantId,
        role: user(actor).role,
        ...(actor === 'admin' && { tenantAdminSlot: true }),
        email: actor + '@fixture.invalid',
        name: actor,
      })),
    );
    await models.SystemGrant.collection.insertMany(
      [
        schemas.SystemCapabilities.ACCESS_ADMIN,
        schemas.SystemCapabilities.MANAGE_MCP_SERVERS,
        schemas.SystemCapabilities.MANAGE_AGENTS,
      ].map((capability) => ({
        principalType: PrincipalType.ROLE,
        principalId: 'ADMIN',
        capability,
      })),
    );
    await models.SystemGrant.collection.insertMany(
      [
        schemas.SystemCapabilities.MANAGE_AGENT_CATALOG,
        schemas.SystemCapabilities.MANAGE_MCP_CATALOG,
        schemas.SystemCapabilities.MANAGE_TENANTS,
      ].map((capability) => ({
        principalType: PrincipalType.USER,
        principalId: ids.platform,
        capability,
      })),
    );
    const host = Object.values(os.networkInterfaces())
      .flat()
      .find((iface) => iface && !iface.internal && iface.family === 'IPv4')?.address;
    assert.ok(
      host,
      'A local non-loopback interface is required for the approved private-IP fixture',
    );
    const endpoint = express();
    endpoint.use(express.json());
    endpoint.all('/mcp', async (req, res) => {
      endpointRequests++;
      if (req.method !== 'POST') return res.status(405).end();
      const mcp = new McpServer({ name: 'personal-mcp-fixture', version: '1' });
      mcp.registerTool('read_data', { description: 'Fixture read only' }, () => ({
        content: [{ type: 'text', text: '42' }],
      }));
      mcp.registerTool('private_tool', { description: 'PRIVATE_SCHEMA_MARKER' }, () => ({
        content: [{ type: 'text', text: 'no' }],
      }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      transports.add(transport);
      res.on('close', () => {
        transports.delete(transport);
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, req.body);
    });
    const endpointServer = http.createServer(endpoint);
    servers.push(endpointServer);
    const endpointPort = await listen(endpointServer);
    ports.push(endpointPort);
    const approvedAddress = `${host}:${endpointPort}`;
    const { createMCPServersRegistry } = require('~/config');
    createMCPServersRegistry(mongoose, null, null, async () => ({
      allowedAddresses: await api
        .createMCPNetworkPolicyService(db)
        .resolveAllowedAddresses({ tenantId: schemas.getTenantId() }),
    }));
    await require('~/config').createMCPManager({});
    await require('~/cache/getLogStores')(CacheKeys.APP_CONFIG).set('_BASE_', {
      mcpConfig: {},
      mcpSettings: {},
    });
    passport.use(require('~/strategies/jwtStrategy')());
    const app = express();
    app.use(express.json(), passport.initialize());
    app.use('/api/mcp', require('~/server/routes/mcp'));
    app.use('/api/admin/mcp-permissions', require('~/server/routes/admin/mcpPermissions'));
    app.use('/api/permissions', require('~/server/routes/accessPermissions'));
    app.use('/api/agents', require('~/server/routes/agents/v1').v1);
    app.use('/api/business-skills', require('~/server/routes/businessSkills'));
    app.use('/api/admin/agent-inventory', require('~/server/routes/admin/agentInventory'));
    app.use('/api/admin/agent-products', require('~/server/routes/admin/agentProducts'));
    const server = http.createServer(app);
    servers.push(server);
    const port = await listen(server);
    ports.push(port);
    let checks = 0;
    const request = async (actor, method, route, body, expected = 200) => {
      const response = await fetch(`http://127.0.0.1:${port}${route}`, {
        method,
        headers: {
          Authorization: `Bearer ${jwt.sign({ id: user(actor).id, tenantId: user(actor).tenantId }, process.env.JWT_SECRET, { expiresIn: '3m' })}`,
          'Content-Type': 'application/json',
        },
        ...(body && { body: JSON.stringify(body) }),
      });
      const value = await response.json();
      assert.equal(
        response.status,
        expected,
        `${actor} ${method} ${route}: ${JSON.stringify(value)}`,
      );
      checks++;
      return value;
    };
    const input = {
      serverName: 'personal-reader',
      config: {
        title: '个人查询 MCP',
        type: 'streamable-http',
        url: `http://${approvedAddress}/mcp`,
      },
    };
    const agentInput = {
      name: 'Scope fixture',
      orchestrationMode: 'rateweave',
      provider: 'openAI',
      model: 'fixture',
    };
    const personalAgent = await request('owner', 'POST', '/api/agents', agentInput, 201);
    const sharedAgent = await request('admin', 'POST', '/api/agents', agentInput, 201);
    assert.equal(personalAgent.sourceType, 'PERSONAL');
    assert.equal(sharedAgent.sourceType, 'TENANT_MANAGED');
    await request('platform', 'POST', '/api/agents', agentInput, 403);
    const officialCatalogId = new mongoose.Types.ObjectId();
    const officialCatalogPath = `/api/admin/agent-products/catalogs/${officialCatalogId}/start`;
    await models.AgentCatalog.collection.insertOne({
      _id: officialCatalogId,
      key: 'official-agent-fixture',
      name: 'Official test agent',
      status: 'ACTIVE',
      orchestrationMode: 'rateweave',
      instructions: 'Fixture only.',
      modelRequirement: { provider: 'openAI', model: 'fixture' },
      createdBy: ids.platform,
    });
    await request('admin', 'POST', officialCatalogPath, {}, 403);
    const officialAgent = await request('platform', 'POST', officialCatalogPath, {});
    assert.match(officialAgent.id, /^agent_/);
    assert.equal((await request('platform', 'POST', officialCatalogPath, {})).id, officialAgent.id);
    await request('platform', 'GET', '/api/agents/' + officialAgent.id);
    await request('peer', 'GET', '/api/agents/' + officialAgent.id, undefined, 403);
    await schemas.tenantStorage.run({ tenantId, userId: String(ids.platform) }, async () => {
      const policy = api.createIntegrationAgentPolicy(mongoose, db, () =>
        db.getAgent({ id: officialAgent.id }),
      );
      const integrationRequest = { user: user('platform'), headers: {} };
      assert.ok(
        (await policy.list(integrationRequest)).some(
          ({ id }) => id === 'official:' + officialCatalogId,
        ),
      );
      assert.equal(
        (await policy.authorize(integrationRequest, 'official:' + officialCatalogId)).id,
        officialAgent.id,
      );
    });
    await request('owner', 'DELETE', '/api/agents/' + personalAgent.id);
    await request('admin', 'DELETE', '/api/agents/' + sharedAgent.id);
    const planPath = '/api/business-skills';
    const planScope = '?scope=TENANT';
    const plan = (
      await request(
        'owner',
        'POST',
        planPath + planScope,
        {
          key: 'personal-rateweave-plan',
          name: 'Personal Agent Orchestration plan',
          instructions: 'Answer the question.',
          routingDescriptor: 'Match the question.',
        },
        201,
      )
    ).skill;
    const planDetail = planPath + '/' + plan._id;
    await request('owner', 'PATCH', planDetail + planScope, { name: 'Updated personal plan' });
    await request('owner', 'POST', planDetail + '/publish' + planScope);
    const bindable = planPath + planScope + '&bindable=true';
    assert.deepEqual(
      (await request('owner', 'GET', bindable)).skills.map(({ _id }) => _id),
      [plan._id],
    );
    assert.deepEqual((await request('peer', 'GET', planPath + planScope)).skills, []);
    assert.deepEqual((await request('admin', 'GET', bindable)).skills, []);
    assert.deepEqual((await request('admin', 'GET', planPath + planScope)).skills, []);
    for (const actor of ['peer', 'admin', 'foreign']) {
      await request(actor, 'GET', planDetail + planScope, undefined, 404);
      await request(actor, 'PATCH', planDetail + planScope, { name: 'Forbidden' }, 404);
      assert.equal(
        (
          await request(
            actor,
            'POST',
            '/api/agents',
            { orchestrationMode: 'rateweave', skillBindings: [{ skillId: plan._id }] },
            403,
          )
        ).error,
        'SKILL_BINDING_NOT_ALLOWED',
      );
    }
    const legacyAgentId = 'agent_legacy_rateweave_fixture';
    const legacyAgentDbId = new mongoose.Types.ObjectId();
    const legacyBindings = [{ skillId: new mongoose.Types.ObjectId(plan._id) }];
    await models.Agent.collection.insertOne({
      _id: legacyAgentDbId,
      id: legacyAgentId,
      tenantId,
      author: ids.peer,
      name: 'Legacy Agent Orchestration binding',
      skillBindings: legacyBindings,
      versions: [{ skillBindings: legacyBindings }],
    });
    await models.AclEntry.collection.insertOne({
      tenantId,
      principalType: PrincipalType.USER,
      principalId: ids.peer,
      resourceType: 'agent',
      resourceId: legacyAgentDbId,
      permBits: PermissionBits.VIEW | PermissionBits.EDIT,
    });
    const legacyAgentPath = '/api/agents/' + legacyAgentId;
    await request('peer', 'POST', legacyAgentPath + '/duplicate', {}, 403);
    await models.Agent.collection.updateOne(
      { _id: legacyAgentDbId },
      { $set: { skillBindings: [] } },
    );
    await request('peer', 'POST', legacyAgentPath + '/revert', { version_index: 0 }, 403);
    await models.Agent.collection.deleteOne({ _id: legacyAgentDbId });
    await request('foreign', 'DELETE', planDetail + planScope, undefined, 404);
    await request('peer', 'DELETE', planDetail + planScope, undefined, 404);
    await request('admin', 'DELETE', planDetail + planScope, undefined, 404);
    await request('owner', 'DELETE', planDetail + planScope);
    await request('owner', 'POST', '/api/mcp/servers', { ...input, sourceType: 'PERSONAL' }, 400);
    await request('owner', 'POST', '/api/mcp/servers', input, 403);
    assert.equal(endpointRequests, 0, 'Unapproved private-IP creation must not send any traffic');
    await schemas.runAsSystem(() =>
      db.createMCPNetworkPolicy({
        scopeType: 'TENANT',
        tenantId,
        host,
        port: endpointPort,
        actorId: user('admin').id,
      }),
    );
    const addLegacyPersonal = (actor, serverName) =>
      schemas.tenantStorage.run({ tenantId, userId: user(actor).id }, async () => {
        const result = await require('~/config')
          .getMCPServersRegistry()
          .addServer(serverName, input.config, 'DB', user(actor).id, [], 'PERSONAL');
        await db.updateMCPServer(serverName, {
          health: { status: 'AVAILABLE', checkedAt: new Date() },
        });
        return result.config;
      });
    const created = await request('owner', 'POST', '/api/mcp/servers', input, 201);
    assert.equal(created.sourceType, 'PERSONAL');
    assert.equal(created.author, user('owner').id);
    const privateId = created.dbId;
    assert.ok(endpointRequests > 0, 'Creation inspects the real approved SDK server');
    assert.equal(
      await models.AclEntry.collection.countDocuments({
        resourceId: new mongoose.Types.ObjectId(privateId),
      }),
      0,
      'Personal services require no grants',
    );
    const own = await request('owner', 'GET', '/api/mcp/enablement');
    assert.deepEqual(
      own.servers.map((entry) => entry.serverId),
      [privateId],
    );
    assert.equal(own.servers[0].connectionEditable, true);
    assert.equal(own.servers[0].deletable, true);
    assert.deepEqual(own.servers[0].tools.map((tool) => tool.name).sort(), [
      'private_tool',
      'read_data',
    ]);
    for (const actor of ['peer', 'admin', 'foreign']) {
      assert.deepEqual((await request(actor, 'GET', '/api/mcp/enablement')).servers, []);
      assert.deepEqual(await request(actor, 'GET', '/api/mcp/servers'), {});
      assert.deepEqual((await request(actor, 'GET', '/api/mcp/tools')).servers, {});
      await request(actor, 'GET', '/api/mcp/servers/personal-reader', undefined, 404);
      await request(
        actor,
        'PATCH',
        '/api/mcp/servers/personal-reader',
        { config: input.config, expectedConfigVersion: 0 },
        404,
      );
      await request(actor, 'DELETE', '/api/mcp/servers/personal-reader', undefined, 404);
      await request(
        actor,
        'POST',
        `/api/mcp/servers/${privateId}/test-connection?summary=true`,
        undefined,
        404,
      );
    }
    await request(
      'owner',
      'PUT',
      `/api/permissions/mcpServer/${privateId}`,
      {
        updated: [
          { type: 'user', id: user('peer').id, accessRoleId: AccessRoleIds.MCPSERVER_VIEWER },
        ],
      },
      403,
    );
    await request('admin', 'PUT', `/api/permissions/mcpServer/${privateId}`, { updated: [] }, 404);
    const management = await request(
      'admin',
      'GET',
      '/api/admin/mcp-permissions/servers?metadataOnly=true',
    );
    assert.deepEqual(management.servers, []);
    const managementUrl =
      '/api/admin/mcp-permissions/servers?metadataOnly=true&includePersonal=true';
    const adminInventory = await request('admin', 'GET', managementUrl);
    assert.deepEqual(adminInventory.servers, []);
    assert.deepEqual((await request('platform', 'GET', managementUrl)).servers, []);
    assert.deepEqual((await request('foreign', 'GET', managementUrl)).servers, []);
    await request(
      'admin',
      'PUT',
      `/api/admin/mcp-permissions/servers/${privateId}/permissions`,
      { principalType: 'user', principalId: user('peer').id, serverAllowed: true, tools: [] },
      404,
    );
    await models.AclEntry.collection.insertMany([
      {
        tenantId,
        principalType: 'user',
        principalId: ids.peer,
        resourceType: 'mcpServer',
        resourceId: new mongoose.Types.ObjectId(privateId),
        permBits: 15,
      },
      {
        tenantId,
        principalType: 'role',
        principalId: 'ADMIN',
        resourceType: 'mcpServer',
        resourceId: new mongoose.Types.ObjectId(privateId),
        permBits: 15,
      },
      {
        tenantId,
        principalType: 'public',
        resourceType: 'mcpServer',
        resourceId: new mongoose.Types.ObjectId(privateId),
        permBits: 15,
      },
    ]);
    for (const actor of ['peer', 'admin']) {
      assert.deepEqual((await request(actor, 'GET', '/api/mcp/enablement')).servers, []);
      assert.deepEqual(await request(actor, 'GET', '/api/mcp/servers'), {});
      assert.deepEqual((await request(actor, 'GET', '/api/mcp/tools')).servers, {});
      await request(actor, 'GET', '/api/mcp/servers/personal-reader', undefined, 404);
    }
    const summary = await request(
      'owner',
      'POST',
      `/api/mcp/servers/${privateId}/test-connection?summary=true`,
    );
    assert.equal(summary.success, true);
    assert.equal(summary.toolDiscovery.count, 2);
    assert.deepEqual(Object.keys(summary).sort(), ['latencyMs', 'success', 'toolDiscovery']);
    assert.equal(JSON.stringify(summary).includes('PRIVATE_SCHEMA_MARKER'), false);
    const peerCreated = await addLegacyPersonal('peer', 'peer-reader');
    assert.equal(
      peerCreated.sourceType,
      'PERSONAL',
      'Two isolated people may use the same display name',
    );
    const shared = await request(
      'admin',
      'POST',
      '/api/mcp/servers',
      { ...input, serverName: 'tenant-reader' },
      201,
    );
    assert.equal(
      shared.sourceType,
      'TENANT_MANAGED',
      'Private display names do not block shared tenant names',
    );
    const allowedAdmin = await request('admin', 'GET', '/api/mcp/enablement');
    assert.deepEqual(
      allowedAdmin.servers.map((entry) => entry.serverName),
      ['tenant-reader'],
    );
    assert.equal(allowedAdmin.servers[0].connectionEditable, true);
    await models.AclEntry.collection.insertOne({
      tenantId,
      principalType: 'user',
      principalId: ids.peer,
      resourceType: 'mcpServer',
      resourceId: new mongoose.Types.ObjectId(shared.dbId),
      permBits: 3,
    });
    const tenantConfigPath = '/api/mcp/servers/tenant-reader';
    const tenantEdit = {
      config: { ...input.config, title: 'Edited tenant service' },
      expectedConfigVersion: shared.configVersion,
    };
    const readOnly = await request('peer', 'GET', tenantConfigPath);
    assert.equal(
      readOnly.url,
      undefined,
      'An ACL editor grant does not authorize editing tenant connections',
    );
    await request('peer', 'PATCH', tenantConfigPath, tenantEdit, 403);
    await request('foreign', 'PATCH', tenantConfigPath, tenantEdit, 404);
    await models.MCPServer.collection.insertOne({
      _id: new mongoose.Types.ObjectId(),
      tenantId: 'foreign-fixture',
      serverName: 'foreign-tenant-reader',
      sourceType: 'TENANT_MANAGED',
      status: 'ACTIVE',
      config: input.config,
    });
    await request('platform', 'GET', '/api/mcp/servers/foreign-tenant-reader', undefined, 404);
    await request('platform', 'PATCH', '/api/mcp/servers/foreign-tenant-reader', tenantEdit, 404);
    await models.AclEntry.collection.insertMany([
      {
        tenantId,
        principalType: 'user',
        principalId: ids.platform,
        resourceType: 'mcpServer',
        resourceId: new mongoose.Types.ObjectId(shared.dbId),
        permBits: 1,
      },
      {
        tenantId,
        principalType: 'user',
        principalId: ids.platform,
        resourceType: 'mcpTool',
        resourceId: new mongoose.Types.ObjectId(
          api.createMCPToolResourceId(shared.dbId, 'read_data'),
        ),
        mcpServerId: new mongoose.Types.ObjectId(shared.dbId),
        permBits: 1,
      },
    ]);
    const platformVisible = await request('platform', 'GET', '/api/mcp/enablement');
    assert.equal(platformVisible.management.catalog, true);
    assert.equal(
      platformVisible.servers.find((server) => server.serverId === shared.dbId)?.connectionEditable,
      false,
      'A tenant connection remains editable only by its creator',
    );
    assert.equal((await request('platform', 'GET', tenantConfigPath)).url, undefined);
    const memberEndpoint = `/api/admin/mcp-permissions/servers/${shared.dbId}/members`;
    const grant = {
      tenantId,
      principalType: PrincipalType.ROLE,
      principalId: 'USER',
      permBits: 1,
    };
    await models.AclEntry.collection.insertMany([
      { ...grant, resourceType: 'mcpServer', resourceId: new mongoose.Types.ObjectId(shared.dbId) },
      {
        ...grant,
        resourceType: 'mcpTool',
        resourceId: new mongoose.Types.ObjectId(
          api.createMCPToolResourceId(shared.dbId, 'read_data'),
        ),
        mcpServerId: new mongoose.Types.ObjectId(shared.dbId),
      },
    ]);
    const beforeMembers = endpointRequests;
    const members = await request('admin', 'GET', memberEndpoint);
    assert.equal(endpointRequests, beforeMembers, 'Member summary uses stored tool metadata');
    assert.equal(members.toolCount, 2);
    assert.deepEqual(
      members.members.find((member) => member.id === String(ids.owner)),
      {
        id: String(ids.owner),
        name: 'owner',
        serverAllowed: true,
        allowedTools: 1,
        sources: ['INHERITED'],
      },
    );
    assert.ok(!members.members.some((member) => member.id === String(ids.admin)));
    const capabilityKey = 'fixture-rateweave-tool-bundle';
    const provider = {
      providerKind: 'MCP_SERVER',
      providerId: shared.dbId,
    };
    const { config } = await models.MCPServer.collection.findOne({
      _id: new mongoose.Types.ObjectId(shared.dbId),
    });
    await models.CapabilityCatalog.collection.insertOne({
      tenantId,
      key: capabilityKey,
      name: 'Fixture query bundle',
      kind: 'TOOL_BUNDLE',
      ownershipScope: 'TENANT',
      status: 'ACTIVE',
    });
    await models.CapabilityToolMapping.collection.insertMany(
      config.toolContracts.map((tool) => {
        const toolName = tool.name;
        const contract = {
          providerName: input.config.title,
          toolName,
          description: tool.description ?? '',
          inputSchema: tool.inputSchema ?? { type: 'object' },
          outputSchema: tool.outputSchema,
        };
        return {
          ...provider,
          providerId: new mongoose.Types.ObjectId(shared.dbId),
          tenantId,
          ownershipScope: 'TENANT',
          capabilityKey,
          toolName,
          status: 'ACTIVE',
          contractSnapshot: contract,
          contractFingerprint: api.fingerprintMCPToolContract(contract, provider),
        };
      }),
    );
    const optionsPath = planPath + '/capabilities' + planScope + '&forPlan=true';
    const canSelectBundle = async () =>
      (await request('owner', 'GET', optionsPath)).capabilities.some(
        ({ key }) => key === capabilityKey,
      );
    assert.equal(await canSelectBundle(), false);
    const catalogPath = planPath + '/capabilities';
    const toolDirectory = planPath + '/capability-tools' + planScope;
    const availableTools = (await request('owner', 'GET', toolDirectory)).tools.filter(
      (tool) => tool.providerId === shared.dbId,
    );
    assert.deepEqual(
      availableTools.map(({ toolName }) => toolName),
      ['read_data'],
    );
    const personalCapability = {
      name: 'Personal Agent Orchestration capability',
      description: 'Queries authorized fixture data',
      kind: 'TOOL_BUNDLE',
      mappings: [{ ...provider, toolName: 'read_data' }],
    };
    await request(
      'owner',
      'POST',
      catalogPath + planScope,
      { ...personalCapability, mappings: [{ ...provider, toolName: 'private_tool' }] },
      409,
    );
    const personalBundle = await request(
      'owner',
      'POST',
      catalogPath + planScope,
      personalCapability,
      201,
    );
    const mappingsPath = catalogPath + '/' + personalBundle.key + '/mappings' + planScope;
    const [personalMapping] = (await request('owner', 'GET', mappingsPath)).mappings;
    assert.equal(personalMapping.toolName, 'read_data');
    const personalBundlePath = catalogPath + '/' + personalBundle._id;
    const updatedBundle = await request('owner', 'PATCH', personalBundlePath + planScope, {
      name: personalCapability.name,
      description: 'Updated personal capability',
      version: personalBundle.version,
    });
    assert.equal(updatedBundle.description, 'Updated personal capability');
    assert.equal(
      (await request('owner', 'GET', optionsPath)).capabilities.some(
        ({ key }) => key === personalBundle.key,
      ),
      true,
    );
    for (const other of ['peer', 'admin', 'foreign']) {
      assert.equal(
        (await request(other, 'GET', catalogPath + planScope)).capabilities.some(
          ({ key }) => key === personalBundle.key,
        ),
        false,
      );
      await request(other, 'GET', mappingsPath, undefined, 404);
      await request(
        other,
        'PATCH',
        personalBundlePath + planScope,
        {
          name: 'Forbidden',
          description: 'Forbidden',
          version: 1,
        },
        404,
      );
    }
    const personalPlan = (
      await request(
        'owner',
        'POST',
        planPath + planScope,
        {
          key: 'personal-capability-plan',
          name: 'Personal capability plan',
          routingDescriptor: 'Find data.',
          instructions: 'Answer from the authorized tool.',
          requiredCapabilities: [{ key: personalBundle.key }],
        },
        201,
      )
    ).skill;
    await request('owner', 'POST', planPath + '/' + personalPlan._id + '/publish' + planScope);
    const peerPlan = (
      await request(
        'peer',
        'POST',
        planPath + planScope,
        {
          key: 'peer-capability-plan',
          name: 'Peer capability plan',
          routingDescriptor: 'Find data.',
          requiredCapabilities: [{ key: personalBundle.key }],
        },
        201,
      )
    ).skill;
    await request(
      'peer',
      'POST',
      planPath + '/' + peerPlan._id + '/publish' + planScope,
      undefined,
      400,
    );
    await request(
      'owner',
      'DELETE',
      personalBundlePath + planScope + '&version=' + updatedBundle.version,
      undefined,
      409,
    );
    const toolPlan = (
      await request(
        'owner',
        'POST',
        planPath + planScope,
        {
          key: 'rateweave-tool-plan',
          name: 'Query plan',
          routingDescriptor: 'Find the data.',
          instructions: 'Answer from retrieved data.',
          requiredCapabilities: [{ key: capabilityKey }],
        },
        201,
      )
    ).skill;
    const publishToolPlan = planPath + '/' + toolPlan._id + '/publish' + planScope;
    assert.equal(
      (await request('owner', 'POST', publishToolPlan, undefined, 403)).error,
      'SKILL_TOOL_FORBIDDEN',
    );
    const groupId = new mongoose.Types.ObjectId();
    await models.Group.collection.insertOne({
      _id: groupId,
      tenantId,
      name: 'Fixture group',
      memberIds: [String(ids.owner)],
    });
    await models.AclEntry.collection.insertMany(
      ['read_data', 'private_tool'].map((name) => ({
        ...grant,
        principalType: PrincipalType.GROUP,
        principalId: groupId,
        resourceType: 'mcpTool',
        resourceId: new mongoose.Types.ObjectId(api.createMCPToolResourceId(shared.dbId, name)),
        mcpServerId: new mongoose.Types.ObjectId(shared.dbId),
      })),
    );
    const groupMembers = await request('admin', 'GET', memberEndpoint);
    assert.equal(await canSelectBundle(), true);
    await request('owner', 'POST', publishToolPlan);
    assert.equal(
      groupMembers.members.find((member) => member.id === String(ids.owner)).allowedTools,
      2,
    );
    assert.equal(endpointRequests, beforeMembers);
    await request('foreign', 'GET', memberEndpoint, undefined, 404);
    await request('peer', 'GET', memberEndpoint, undefined, 403);
    await models.AclEntry.collection.deleteMany({
      ...grant,
      resourceType: 'mcpServer',
      resourceId: new mongoose.Types.ObjectId(shared.dbId),
    });
    const afterRevoke = await request('admin', 'GET', memberEndpoint);
    assert.ok(!afterRevoke.members.some((member) => member.id === String(ids.owner)));
    assert.equal(await canSelectBundle(), false);
    await request('platform', 'PATCH', tenantConfigPath, tenantEdit, 403);
    await request('admin', 'PATCH', `/api/admin/mcp-permissions/servers/${shared.dbId}/lifecycle`, {
      status: 'DISABLED',
    });
    assert.deepEqual((await request('admin', 'GET', '/api/mcp/enablement')).servers, []);
    const disabled = await request('admin', 'GET', tenantConfigPath);
    assert.equal(disabled.url, input.config.url, 'The tenant editor can load disabled services');
    const updatedTenant = await request('admin', 'PATCH', tenantConfigPath, tenantEdit);
    assert.equal(updatedTenant.title, tenantEdit.config.title);
    assert.equal(
      (await models.MCPServer.collection.findOne({ _id: new mongoose.Types.ObjectId(shared.dbId) }))
        .status,
      'DISABLED',
    );
    const catalogId = new mongoose.Types.ObjectId(),
      entitlementId = new mongoose.Types.ObjectId(),
      officialId = new mongoose.Types.ObjectId();
    await models.MCPServiceCatalog.collection.insertOne({
      _id: catalogId,
      key: 'official-reader',
      name: 'Official fixture',
      status: 'ACTIVE',
      connectionTemplate: input.config,
      createdBy: ids.admin,
      updatedBy: ids.admin,
    });
    await models.MCPServer.collection.insertOne({
      _id: officialId,
      tenantId,
      serverName: 'official-reader',
      sourceType: 'PLATFORM_MANAGED',
      catalogId,
      entitlementId,
      status: 'ACTIVE',
      config: input.config,
    });
    await request('admin', 'DELETE', '/api/mcp/servers/official-reader', undefined, 403);
    await request('platform', 'DELETE', '/api/mcp/servers/official-reader', undefined, 403);
    await models.TenantMCPEntitlement.collection.insertOne({
      _id: entitlementId,
      tenantId,
      catalogId,
      provisionedServerId: officialId,
      status: 'ACTIVE',
      createdBy: ids.admin,
      updatedBy: ids.admin,
    });
    await request(
      'platform',
      'PATCH',
      '/api/mcp/servers/official-reader',
      { config: input.config, expectedConfigVersion: 0 },
      403,
    );
    await models.AclEntry.collection.insertMany([
      {
        tenantId,
        principalType: 'user',
        principalId: ids.owner,
        resourceType: 'mcpServer',
        resourceId: officialId,
        permBits: 1,
      },
      {
        tenantId,
        principalType: 'user',
        principalId: ids.owner,
        resourceType: 'mcpTool',
        resourceId: new mongoose.Types.ObjectId(
          api.createMCPToolResourceId(officialId, 'read_data'),
        ),
        mcpServerId: officialId,
        permBits: 1,
      },
    ]);
    const officialSummary = await request(
      'owner',
      'POST',
      `/api/mcp/servers/${officialId}/test-connection?summary=true`,
    );
    assert.equal(officialSummary.success, true);
    assert.equal(
      officialSummary.toolDiscovery.count,
      1,
      'Official service summary counts only caller-authorized tools',
    );
    assert.deepEqual(Object.keys(officialSummary).sort(), [
      'latencyMs',
      'success',
      'toolDiscovery',
    ]);
    await request(
      'admin',
      'POST',
      `/api/mcp/servers/${officialId}/test-connection?summary=true`,
      undefined,
      404,
    );
    await models.TenantMCPEntitlement.collection.updateOne(
      { _id: entitlementId },
      { $set: { status: 'DISABLED' } },
    );
    await request(
      'owner',
      'POST',
      `/api/mcp/servers/${officialId}/test-connection?summary=true`,
      undefined,
      403,
    );
    const updated = await request('owner', 'PATCH', '/api/mcp/servers/personal-reader', {
      config: { ...input.config, title: 'Edited personal' },
      sourceType: 'TENANT_MANAGED',
      expectedConfigVersion: created.configVersion,
    });
    assert.equal(
      updated.sourceType,
      'PERSONAL',
      'Updating config never changes private ownership scope',
    );
    const edited = await models.MCPServer.collection.findOne({
      _id: new mongoose.Types.ObjectId(privateId),
    });
    assert.equal(edited.author.toString(), user('owner').id);
    assert.ok(edited.displayNameKey.startsWith(`personal:${user('owner').id}:`));
    await schemas.runAsSystem(() =>
      models.MCPNetworkPolicy.updateMany({}, { $set: { status: 'DISABLED' } }),
    );
    const deniedSummary = await request(
      'owner',
      'POST',
      `/api/mcp/servers/${privateId}/test-connection?summary=true`,
    );
    assert.equal(deniedSummary.success, false);
    assert.equal(deniedSummary.error.code, 'NETWORK_POLICY_DENIED');
    const requestsBeforeDenied = endpointRequests;
    await request(
      'owner',
      'POST',
      '/api/mcp/servers',
      { ...input, serverName: 'denied-reader', config: { ...input.config, title: 'Denied' } },
      403,
    );
    assert.equal(
      endpointRequests,
      requestsBeforeDenied,
      'Revoked whitelist blocks creation before network access',
    );
    await schemas.tenantStorage.run({ tenantId, userId: String(ids.platform) }, async () => {
      const authors = await api.withAgentAuthors(
        [
          { author: ids.owner, publishedBy: ids.admin, sourceType: 'TENANT_MANAGED' },
          { author: ids.foreign, sourceType: 'TENANT_MANAGED' },
          { author: ids.admin, authorName: 'LoreHelm 官方', sourceType: 'PLATFORM_MANAGED' },
          { authorName: 'private@fixture.invalid', sourceType: 'PLATFORM_MANAGED' },
        ],
        tenantId,
        db.findUsers,
      );
      assert.deepEqual(
        authors.map(({ authorName }) => authorName),
        ['owner', null, 'LoreHelm 官方', null],
      );
      const serverId = new mongoose.Types.ObjectId();
      const otherId = new mongoose.Types.ObjectId();
      const tools = Array.from({ length: 11 }, (_, index) => ({
        name: `query_${index}`,
        inputSchema: { type: 'object' },
      }));
      const serviceName = 'LoreHelm 湖南空气智慧站房';
      const insert = {
        tenantId,
        author: ids.admin,
        sourceType: 'TENANT_MANAGED',
        status: 'ACTIVE',
        health: { status: 'AVAILABLE' },
      };
      await models.MCPServer.collection.insertMany([
        {
          ...insert,
          _id: serverId,
          serverName: 'demo-smart-station',
          config: { title: serviceName, toolContracts: tools },
        },
        {
          ...insert,
          _id: otherId,
          serverName: 'knowledge-graph',
          config: { title: '湖南智慧站房知识图谱查询', toolContracts: tools },
        },
      ]);
      const mappings = tools.map(({ name: toolName, inputSchema }) => {
        const identity = { providerId: String(serverId), providerKind: 'MCP_SERVER' };
        const contractFingerprint = api.fingerprintMCPToolContract(
          {
            providerName: serviceName,
            toolName,
            inputSchema,
            description: '',
          },
          identity,
        );
        return {
          ...identity,
          _id: new mongoose.Types.ObjectId(),
          tenantId,
          providerId: serverId,
          toolName,
          contractFingerprint,
          capabilityKey: 'smart-station',
          ownershipScope: 'TENANT',
          status: 'ACTIVE',
        };
      });
      await models.CapabilityToolMapping.collection.insertMany(mappings);
      const runtime = {
        tenantId,
        ownershipScope: 'TENANT',
        requiredCapabilities: [{ key: 'smart-station' }],
        toolMembers: mappings.map(({ _id, contractFingerprint }) => ({
          mappingId: String(_id),
          contractFingerprint,
        })),
      };
      const skillId = new mongoose.Types.ObjectId();
      const revisionId = new mongoose.Types.ObjectId();
      const agentDbId = new mongoose.Types.ObjectId();
      const agentId = 'agent_smart_station_fixture';
      await models.BusinessSkill.collection.insertOne({
        _id: skillId,
        tenantId,
        ownershipScope: 'TENANT',
        status: 'ACTIVE',
        name: '智慧站房查询方案',
        publishedRevisionId: revisionId,
      });
      await models.BusinessSkillRevision.collection.insertOne({
        _id: revisionId,
        tenantId,
        ownershipScope: 'TENANT',
        skillId,
        state: 'PUBLISHED',
        role: 'BASE',
        routingDescriptor: 'Fixture only',
        resources: [],
        requiredCapabilities: runtime.requiredCapabilities,
        toolMembers: runtime.toolMembers,
        publishedBy: ids.admin,
      });
      await models.Agent.collection.insertOne({
        _id: agentDbId,
        id: agentId,
        tenantId,
        name: '湖南空气智慧站房问数助手',
        sourceType: 'TENANT_MANAGED',
        author: ids.admin,
        authorName: 'publisher@fixture.invalid',
        toolExecutionMode: 'SKILL_DERIVED',
        skillBindings: [{ skillId }],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await models.AclEntry.collection.insertOne({
        tenantId,
        resourceType: 'agent',
        resourceId: agentDbId,
        principalType: PrincipalType.USER,
        principalId: ids.platform,
        permBits: 1,
      });
      const { data: visibleAgents } = await request(
        'platform',
        'GET',
        `/api/agents?limit=1&search=${encodeURIComponent('湖南空气智慧站房问数助手')}`,
      );
      assert.equal(visibleAgents.find(({ id }) => id === agentId)?.authorName, 'admin');
      const { agents: inventory } = await request('platform', 'GET', '/api/admin/agent-inventory');
      assert.equal(inventory.find(({ id }) => id === agentId)?.authorName, 'admin');
      const guide = await request('platform', 'GET', '/api/agents/' + agentId + '/overview');
      assert.deepEqual(guide.skills[0]?.mcpDependencies, [
        { serviceName, toolCount: 11, issues: [{ reason: 'SERVER_NOT_AUTHORIZED', count: 11 }] },
      ]);
      assert.doesNotMatch(JSON.stringify(guide), /query_0|知识图谱查询/);
      const authorization = api.createMCPAuthorizationService(mongoose);
      const server = await db.findMCPServerByObjectId(serverId);
      assert.equal(await authorization.canCallTool(user('platform'), server, 'query_0'), false);
      await request('foreign', 'GET', '/api/agents/' + agentId + '/overview', undefined, 404);
      const inspect = () => api.inspectSourceSkillDependencies(runtime, user('platform'), true);
      assert.deepEqual(await inspect(), [
        { serviceName, toolCount: 11, issues: [{ reason: 'SERVER_NOT_AUTHORIZED', count: 11 }] },
      ]);
      const direct = {
        tenantId,
        principalType: PrincipalType.USER,
        principalId: ids.platform,
        permBits: 1,
      };
      await models.AclEntry.collection.insertMany([
        { ...direct, resourceType: 'mcpServer', resourceId: serverId },
        ...tools.slice(0, 9).map(({ name }) => ({
          ...direct,
          resourceType: 'mcpTool',
          mcpServerId: serverId,
          resourceId: new mongoose.Types.ObjectId(api.createMCPToolResourceId(serverId, name)),
        })),
      ]);
      assert.deepEqual(await inspect(), [
        { serviceName, toolCount: 11, issues: [{ reason: 'TOOLS_NOT_AUTHORIZED', count: 2 }] },
      ]);
      assert.equal(await authorization.canCallTool(user('platform'), server, 'query_0'), true);
      assert.equal(await authorization.canCallTool(user('platform'), server, 'query_10'), false);
      await db.setUserMCPPreference({
        tenantId,
        userId: String(ids.platform),
        serverId,
        serverEnabled: false,
        disabledTools: [],
      });
      assert.ok(
        (await inspect())[0].issues.some(
          (issue) => issue.reason === 'PERSONALLY_DISABLED' && issue.count === 9,
        ),
      );
      await db.setUserMCPPreference({
        tenantId,
        userId: String(ids.platform),
        serverId,
        serverEnabled: true,
        disabledTools: [],
      });
      await models.MCPServer.collection.updateOne(
        { _id: serverId },
        { $set: { 'health.status': 'UNKNOWN' } },
      );
      assert.deepEqual((await inspect())[0].issues, [
        { reason: 'TOOLS_NOT_AUTHORIZED', count: 2 },
        { reason: 'VERIFICATION_FAILED', count: 9 },
      ]);
      await models.MCPServer.collection.updateOne(
        { _id: serverId },
        { $set: { 'health.status': 'UNAVAILABLE' } },
      );
      assert.deepEqual((await inspect())[0].issues, [
        { reason: 'TOOLS_NOT_AUTHORIZED', count: 2 },
        { reason: 'SERVICE_UNAVAILABLE', count: 9 },
      ]);
      await models.MCPServer.collection.updateOne(
        { _id: serverId },
        { $set: { 'health.status': 'AVAILABLE', 'config.toolContracts': tools.slice(1) } },
      );
      assert.deepEqual((await inspect())[0].issues, [
        { reason: 'TOOLS_NOT_AUTHORIZED', count: 2 },
        { reason: 'CONTRACT_MISMATCH', count: 1, toolNames: ['query_0'] },
      ]);
      assert.deepEqual(
        await api.inspectSourceSkillDependencies(runtime, user('foreign'), true),
        [],
      );
      assert.equal(
        endpointRequests,
        requestsBeforeDenied,
        'Overview does not use an MCP connection',
      );
    });
    const personalPath = '/api/mcp/servers/personal-reader';
    await request('owner', 'DELETE', `${personalPath}?serverId=${officialId}`, undefined, 404);
    const ownerDeleted = await request('owner', 'DELETE', `${personalPath}?serverId=${privateId}`);
    assert.equal(ownerDeleted.success, true);
    await request('owner', 'DELETE', personalPath, undefined, 404);

    const adminPersonal = new mongoose.Types.ObjectId();
    const foreignPersonal = new mongoose.Types.ObjectId();
    await models.MCPServer.collection.insertMany([
      {
        _id: adminPersonal,
        tenantId,
        author: ids.owner,
        sourceType: 'PERSONAL',
        serverName: 'personal-reader',
        status: 'DISABLED',
        config: input.config,
      },
      {
        _id: foreignPersonal,
        tenantId: user('foreign').tenantId,
        author: ids.foreign,
        sourceType: 'PERSONAL',
        serverName: 'personal-reader',
        status: 'DISABLED',
        config: input.config,
      },
    ]);
    const unavailable = await request('owner', 'GET', '/api/mcp/enablement');
    assert.ok(unavailable.ownedServers.some(({ serverId }) => serverId === String(adminPersonal)));
    assert.ok(!unavailable.servers.some(({ serverId }) => serverId === String(adminPersonal)));
    await request('owner', 'DELETE', `${personalPath}?serverId=${privateId}`, undefined, 404);
    await request('admin', 'DELETE', `${personalPath}?serverId=${adminPersonal}`, undefined, 404);
    await request('owner', 'DELETE', `${personalPath}?serverId=${adminPersonal}`);
    assert.equal(await models.MCPServer.collection.findOne({ _id: adminPersonal }), null);
    assert.ok(await models.MCPServer.collection.findOne({ _id: foreignPersonal }));

    const sharedPath = '/api/mcp/servers/' + shared.serverName;
    await models.MCPServer.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(shared.dbId) },
      { $set: { author: ids.owner } },
    );
    await request('peer', 'DELETE', sharedPath, undefined, 404);
    await request('foreign', 'DELETE', sharedPath, undefined, 404);
    await request('admin', 'DELETE', `${sharedPath}?serverId=${shared.dbId}`, undefined, 404);
    await request('owner', 'DELETE', `${sharedPath}?serverId=${shared.dbId}`);
    await request('admin', 'GET', sharedPath, undefined, 404);

    const legacyId = new mongoose.Types.ObjectId();
    await models.MCPServer.collection.insertOne({
      _id: legacyId,
      tenantId,
      author: ids.owner,
      serverName: 'legacy-reader',
      config: input.config,
    });
    await request('owner', 'DELETE', `/api/mcp/servers/legacy-reader?serverId=${legacyId}`);
    assert.equal(await models.MCPServer.collection.findOne({ _id: legacyId }), null);

    await schemas.runAsSystem(() =>
      models.MCPNetworkPolicy.updateMany({}, { $set: { status: 'ACTIVE' } }),
    );
    const newService = await request(
      'owner',
      'POST',
      '/api/mcp/servers',
      {
        ...input,
        serverName: 'tenant-owner-reader',
        config: { ...input.config, title: 'Member service' },
      },
      201,
    );
    assert.equal(newService.sourceType, 'PERSONAL');
    assert.equal(newService.author, user('owner').id);
    const currentInventory = await request('owner', 'GET', '/api/mcp/enablement');
    const ownerSummary = currentInventory.servers.find(
      ({ serverId }) => serverId === newService.dbId,
    );
    assert.equal(ownerSummary.connectionEditable, true);
    assert.equal(ownerSummary.deletable, true);
    assert.deepEqual(ownerSummary.tools.map(({ name }) => name).sort(), [
      'private_tool',
      'read_data',
    ]);
    const distributionPath = `/api/admin/mcp-permissions/servers/${newService.dbId}/permissions`;
    const grantPeer = {
      principalType: 'user',
      principalId: user('peer').id,
      serverAllowed: true,
      tools: [{ name: 'read_data', allowed: true }],
    };
    await models.SystemGrant.collection.insertOne({
      tenantId,
      principalType: PrincipalType.USER,
      principalId: ids.owner,
      capability: schemas.SystemCapabilities.MANAGE_MCP_SERVERS,
    });
    await request('owner', 'PUT', distributionPath, grantPeer, 403);
    await request('foreign', 'PUT', distributionPath, grantPeer, 404);
    await request(
      'owner',
      'PUT',
      `/api/permissions/mcpServer/${newService.dbId}`,
      {
        updated: [
          { type: 'user', id: user('peer').id, accessRoleId: AccessRoleIds.MCPSERVER_VIEWER },
        ],
      },
      403,
    );
    const peerBeforeGrant = await request('peer', 'GET', '/api/mcp/enablement');
    assert.ok(!peerBeforeGrant.servers.some(({ serverId }) => serverId === newService.dbId));
    const adminList = await request(
      'admin',
      'GET',
      '/api/admin/mcp-permissions/servers?metadataOnly=true',
    );
    assert.ok(!adminList.servers.some(({ id }) => id === newService.dbId));
    const ownerPath = `/api/mcp/servers/${newService.serverName}`;
    await request('admin', 'GET', ownerPath, undefined, 404);
    await request('admin', 'PUT', distributionPath, grantPeer, 404);
    await request('admin', 'DELETE', ownerPath, undefined, 404);
    await request('owner', 'PATCH', ownerPath, {
      expectedConfigVersion: newService.configVersion,
      config: { ...input.config, title: 'Member service updated' },
    });
    await request('owner', 'DELETE', ownerPath);
    const agentId = 'agent_creator_only_fixture';
    const agentDbId = new mongoose.Types.ObjectId();
    await models.Agent.collection.insertOne({
      _id: agentDbId,
      id: agentId,
      tenantId,
      author: ids.owner,
      sourceType: 'TENANT_MANAGED',
      name: 'Creator-only fixture',
    });
    await models.AclEntry.collection.insertMany(
      [ids.owner, ids.peer, ids.admin].map((principalId) => ({
        tenantId,
        principalType: PrincipalType.USER,
        principalId,
        resourceType: 'agent',
        resourceId: agentDbId,
        permBits: PermissionBits.VIEW | PermissionBits.EDIT,
      })),
    );
    const agentPath = '/api/agents/' + agentId;
    const permissionsPath = '/api/permissions/agent/' + agentDbId + '/effective';
    assert.ok(
      (await request('owner', 'GET', permissionsPath)).permissionBits & PermissionBits.EDIT,
    );
    for (const actor of ['peer', 'admin']) {
      assert.equal(
        (await request(actor, 'GET', permissionsPath)).permissionBits & PermissionBits.EDIT,
        0,
      );
      await request(actor, 'GET', agentPath + '/expanded', undefined, 403);
      await request(actor, 'PATCH', agentPath, { name: 'Forbidden' }, 403);
    }
    await request('owner', 'GET', agentPath + '/expanded');
    await request('foreign', 'DELETE', agentPath, undefined, 404);
    await request('admin', 'DELETE', agentPath, undefined, 403);
    for (const actor of ['peer', 'admin']) {
      await request(actor, 'GET', agentPath, undefined, 403);
      assert.ok(
        !(await request(actor, 'GET', '/api/agents')).data.some(({ id }) => id === agentId),
      );
    }
    await models.AclEntry.collection.updateOne(
      { resourceId: agentDbId, principalId: ids.owner },
      { $set: { permBits: 15 } },
    );
    await request('owner', 'PUT', '/api/permissions/agent/' + agentDbId, { updated: [] }, 403);
    await request('owner', 'DELETE', agentPath);
    console.log(
      `VERIFIED: ${checks} real HTTP checks; personal ownership, ordinary creation, admin denial, forged ACL rejection, safe connection summary, creator auto-use, tenant isolation and whitelist revocation`,
    );
  } finally {
    for (const transport of transports) await transport.close();
    for (const server of servers.reverse()) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    await mongoose.disconnect();
    await mongo.stop();
    for (const port of ports) await released(port);
    console.log('VERIFIED: all fixture ports released');
  }
}
main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
