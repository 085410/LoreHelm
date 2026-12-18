const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const net = require('node:net');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.USE_REDIS = 'false';
const schemas = require('@lorehelm/data-schemas');
const api = require('@lorehelm/api');
const provider = require('@lorehelm/data-provider');

async function main() {
  const mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  const port = mongo.instanceInfo.port;
  const models = schemas.createModels(mongoose);
  const ids = Object.fromEntries(
    ['owner', 'peer', 'member', 'foreign', 'server', 'other'].map((key) => [
      key,
      new mongoose.Types.ObjectId(),
    ]),
  );
  const tenantId = 'visibility-fixture',
    serverName = 'enterprise-source',
    toolName = 'read_current_data';
  const toolId = new mongoose.Types.ObjectId(api.createMCPToolResourceId(ids.server, toolName));
  const user = (actor) => ({
    id: String(ids[actor]),
    tenantId: actor === 'foreign' ? 'another-tenant' : tenantId,
    role: actor === 'member' ? 'USER' : 'ADMIN',
  });
  const run = (actor, work) =>
    schemas.tenantStorage.run({ tenantId: user(actor).tenantId, userId: user(actor).id }, () =>
      work(user(actor)),
    );
  const configs = {
    [serverName]: {
      dbId: String(ids.server),
      type: 'sse',
      title: 'Enterprise data source',
      url: 'https://fixture.invalid/sse',
      sourceType: 'TENANT_MANAGED',
    },
  };
  const tools = [
    { name: toolName, description: 'Fixture tool', inputSchema: { type: 'object' } },
    { name: 'not_granted', inputSchema: { type: 'object' } },
  ];
  let unavailable = false;
  const discoverTools = async () => {
    if (unavailable) throw new Error('Fixture discovery offline');
    return tools;
  };
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    require('module-alias')({ base: path.resolve(__dirname, '../../../../../api') });
    const db = require('~/models');
    const {
      createMCPRuntimeAuthorizationContext,
    } = require('~/server/services/MCPRuntimeAuthorization');
    await models.User.collection.insertMany(
      ['owner', 'peer', 'member', 'foreign'].map((actor) => ({
        _id: ids[actor],
        tenantId: user(actor).tenantId,
        role: user(actor).role,
        email: `${actor}@fixture.invalid`,
      })),
    );
    await models.MCPServer.collection.insertMany([
      {
        _id: ids.server,
        tenantId,
        serverName,
        author: ids.owner,
        sourceType: 'TENANT_MANAGED',
        status: 'ACTIVE',
        config: { title: 'Enterprise data source' },
      },
      {
        _id: ids.other,
        tenantId: 'another-tenant',
        serverName,
        author: ids.foreign,
        sourceType: 'TENANT_MANAGED',
        status: 'ACTIVE',
        config: { title: 'Other tenant source' },
      },
    ]);
    await models.AclEntry.collection.insertMany([
      {
        tenantId,
        principalType: 'user',
        principalId: ids.owner,
        resourceType: 'mcpServer',
        resourceId: ids.server,
        permBits: 15,
      },
      {
        tenantId,
        principalType: 'user',
        principalId: ids.member,
        resourceType: 'mcpServer',
        resourceId: ids.server,
        permBits: 1,
      },
    ]);
    const auth = api.createMCPAuthorizationService(mongoose);
    const preferences = new api.UserMCPPreferenceService(auth, { ...db, discoverTools });
    const native = (req) =>
      createMCPRuntimeAuthorizationContext(req, { canUseServers: async () => true });
    const rawTools = Object.fromEntries(
      tools.map((tool) => [
        `${tool.name}${provider.Constants.mcp_delimiter}${serverName}`,
        { function: { name: tool.name, parameters: tool.inputSchema } },
      ]),
    );
    const dependencies = {
      mongoose,
      '@lorehelm/data-schemas': schemas,
      '@lorehelm/api': api,
      '@lorehelm/data-provider': provider,
      '~/models': db,
      '~/server/services/MCP': {
        createNativeMCPPermissionContext: native,
        resolveAllMcpConfigs: async () => configs,
      },
      '~/server/services/Config': {
        getMCPServerTools: async () => rawTools,
        cacheMCPServerTools: async () => {},
      },
      '~/server/services/PermissionService': {},
      '~/server/services/MCPPermissionDiscovery': {
        discoverMCPToolsForPermissionManagement: discoverTools,
      },
      '~/server/middleware/roles/capabilities': {
        hasCapability: async (requester) => requester.id === user('owner').id,
        hasPlatformCapability: async () => false,
      },
      '~/server/services/MCPStateEvents': {
        emitMCPStateChanged() {},
        MCPStateAudiences: {},
        MCPStateScopes: {},
      },
      '~/config': { getMCPManager: () => ({ getServerToolFunctions: async () => rawTools }) },
    };
    const module = { exports: {} };
    vm.runInNewContext(
      fs.readFileSync(
        path.resolve(__dirname, '../../../../../api/server/controllers/mcp.js'),
        'utf8',
      ),
      {
        module,
        exports: module.exports,
        require(name) {
          assert(name in dependencies, `Unexpected controller dependency ${name}`);
          return dependencies[name];
        },
      },
      { filename: 'mcp-controller-visibility-fixture' },
    );
    const request = async (actor, handler, body) =>
      run(actor, async (requester) => {
        let status = 200,
          result;
        await handler(
          { user: requester, body, params: { serverId: String(ids.server) } },
          {
            status(code) {
              status = code;
              return this;
            },
            json(value) {
              result = JSON.parse(JSON.stringify(value));
              return this;
            },
          },
        );
        return { status, result };
      });
    const controller = module.exports;
    const initial = await request('owner', controller.getMCPEnablement);
    assert.equal(initial.status, 200);
    assert.equal(initial.result.servers.length, 1);
    assert.equal(
      initial.result.management.organization,
      true,
      'Lifecycle management remains available',
    );
    assert.deepEqual(Object.keys((await request('owner', controller.getMCPServersList)).result), [
      serverName,
    ]);
    assert.deepEqual(Object.keys((await request('owner', controller.getMCPTools)).result.servers), [
      serverName,
    ]);
    assert.deepEqual(await run('member', (requester) => preferences.listEnablement(requester)), {
      servers: [],
    });
    assert.equal(
      (await request('owner', controller.updateMCPEnablement, { serverEnabled: true })).status,
      200,
    );
    assert.equal(await models.UserMCPPreference.collection.countDocuments({ tenantId }), 0);
    await run('owner', async (requester) => {
      assert.equal(await auth.canUseServer(requester, { _id: ids.server, tenantId }), true);
      assert.equal(
        await native({ user: requester }).canCallTool(
          requester,
          serverName,
          configs[serverName],
          toolName,
        ),
        true,
      );
      assert.equal(await auth.hasToolGrant(requester, { _id: ids.server, tenantId }), false);
    });
    unavailable = true;
    assert.equal(
      (await request('owner', controller.getMCPEnablement)).result.servers[0].discoveryStatus,
      'unavailable',
      'Owner keeps service for connection recovery',
    );
    unavailable = false;
    await models.AclEntry.collection.insertMany([
      {
        tenantId,
        principalType: 'role',
        principalId: 'ADMIN',
        resourceType: 'mcpServer',
        resourceId: ids.server,
        permBits: 1,
      },
      {
        tenantId,
        principalType: 'role',
        principalId: 'ADMIN',
        resourceType: 'mcpTool',
        resourceId: toolId,
        mcpServerId: ids.server,
        permBits: 1,
      },
    ]);
    for (const actor of ['owner', 'peer']) {
      const response = await request(actor, controller.getMCPEnablement);
      assert.equal(response.result.servers.length, 1);
      assert.deepEqual(
        response.result.servers[0].tools.map((tool) => tool.name),
        actor === 'owner' ? [toolName, 'not_granted'] : [toolName],
      );
      assert.deepEqual(Object.keys((await request(actor, controller.getMCPServersList)).result), [
        serverName,
      ]);
      assert.deepEqual(
        (await request(actor, controller.getMCPTools)).result.servers[serverName].tools.map(
          (tool) => tool.name,
        ),
        actor === 'owner' ? [toolName, 'not_granted'] : [toolName],
      );
    }
    assert.deepEqual(
      (await request('foreign', controller.getMCPEnablement)).result.servers.map(
        (server) => server.serverId,
      ),
      [String(ids.other)],
      'Foreign creator sees only their own tenant instance',
    );
    assert.deepEqual((await request('foreign', controller.getMCPServersList)).result, {});
    assert.deepEqual(
      (await request('member', controller.getMCPEnablement)).result.servers,
      [],
      'Another account role grant does not authorize this member',
    );
    await models.AclEntry.collection.insertOne({
      tenantId,
      principalType: 'user',
      principalId: ids.member,
      resourceType: 'mcpTool',
      resourceId: toolId,
      mcpServerId: ids.server,
      permBits: 1,
    });
    assert.equal(
      (await request('member', controller.getMCPEnablement)).result.servers.length,
      1,
      'A direct user grant becomes usable without a role grant',
    );
    assert.deepEqual(Object.keys((await request('member', controller.getMCPServersList)).result), [
      serverName,
    ]);
    assert.equal(
      (
        await request('member', controller.updateMCPEnablement, {
          tools: [{ name: 'not_granted', enabled: true }],
        })
      ).status,
      403,
      'Preference updates do not grant a sibling tool',
    );
    assert.equal(
      (
        await request('member', controller.updateMCPEnablement, {
          tools: [{ name: 'unknown', enabled: true }],
        })
      ).status,
      400,
    );
    await models.AclEntry.collection.deleteOne({
      tenantId,
      principalType: 'user',
      principalId: ids.member,
      resourceType: 'mcpTool',
      resourceId: toolId,
    });
    assert.deepEqual((await request('member', controller.getMCPEnablement)).result.servers, []);
    const prefOff = await request('owner', controller.updateMCPEnablement, {
      serverEnabled: false,
    });
    assert.equal(prefOff.status, 200);
    assert.equal(
      (await request('owner', controller.getMCPEnablement)).result.servers[0].serverEnabled,
      false,
    );
    assert.deepEqual((await request('owner', controller.getMCPServersList)).result, {});
    assert.equal(
      (await request('peer', controller.getMCPEnablement)).result.servers[0].serverEnabled,
      true,
    );
    await request('owner', controller.updateMCPEnablement, {
      serverEnabled: true,
      tools: [
        { name: toolName, enabled: false },
        { name: 'not_granted', enabled: false },
      ],
    });
    const disabled = (await request('owner', controller.getMCPEnablement)).result.servers[0];
    assert.equal(disabled.tools.length, 2);
    assert.equal(disabled.tools[0].enabled, false);
    assert.deepEqual((await request('owner', controller.getMCPServersList)).result, {});
    await request('owner', controller.updateMCPEnablement, {
      tools: [{ name: toolName, enabled: true }],
    });
    unavailable = true;
    const offline = (await request('owner', controller.getMCPEnablement)).result.servers;
    assert.deepEqual(
      (await request('member', controller.getMCPEnablement)).result.servers,
      [],
      'Other principals tool grants cannot retain an unauthorized offline row',
    );
    await run('foreign', async (requester) =>
      assert.equal(await auth.hasToolGrant(requester, { _id: ids.server, tenantId }), false),
    );
    assert.equal(offline.length, 1);
    assert.equal(offline[0].discoveryStatus, 'unavailable');
    assert.deepEqual(offline[0].tools, []);
    assert.deepEqual(
      Object.keys((await request('owner', controller.getMCPServersList)).result),
      [serverName],
      'A service without a confirmed health failure can still be authenticated or reconnected',
    );
    await models.MCPServer.collection.updateOne(
      { _id: ids.server },
      { $set: { health: { status: 'UNAVAILABLE', checkedAt: new Date() } } },
    );
    assert.deepEqual((await request('owner', controller.getMCPServersList)).result, {});
    assert.equal(
      (await request('owner', controller.getMCPEnablement)).result.servers[0].healthStatus,
      'UNAVAILABLE',
    );
    await models.MCPServer.collection.updateOne(
      { _id: ids.server },
      { $unset: { health: '' } },
    );
    assert.equal(
      (
        await request('owner', controller.updateMCPEnablement, {
          tools: [{ name: toolName, enabled: true }],
        })
      ).status,
      503,
    );
    await models.AclEntry.collection.deleteOne({
      tenantId,
      resourceType: 'mcpTool',
      resourceId: toolId,
    });
    assert.equal(
      (await request('owner', controller.getMCPEnablement)).result.servers.length,
      1,
      'Owner remains implicitly authorized after ACL revocation',
    );
    assert.deepEqual(
      (await request('peer', controller.getMCPEnablement)).result.servers,
      [],
      'Non-owner ACL revocation takes effect',
    );
    unavailable = false;
    assert.deepEqual(Object.keys((await request('owner', controller.getMCPServersList)).result), [
      serverName,
    ]);
    await run('owner', async (requester) =>
      assert.equal(
        await native({ user: requester }).canCallTool(
          requester,
          serverName,
          configs[serverName],
          toolName,
        ),
        true,
      ),
    );
    const ownerEntry = await models.AclEntry.collection.findOne({
      tenantId,
      principalId: ids.owner,
      resourceType: 'mcpServer',
      resourceId: ids.server,
    });
    assert.equal(ownerEntry.permBits, 15, 'No lifecycle bits or grants were rewritten');
    console.log(
      'VERIFIED: real controller and Mongo ACL distinguish creator management, tool authorization, role inheritance, preference switches, discovery outages, revocation and tenant isolation; no business MCP or model request',
    );
  } finally {
    await mongoose.disconnect();
    await mongo.stop();
    const probe = net.createServer();
    await new Promise((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', resolve);
    });
    await new Promise((resolve) => probe.close(resolve));
    console.log('VERIFIED: temporary Mongo stopped and port released');
  }
}
main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
