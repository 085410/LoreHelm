const assert = require('node:assert/strict');
const net = require('node:net');
const path = require('node:path');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
const { createModels, tenantStorage } = require('@lorehelm/data-schemas');
const {
  createMCPToolResourceId,
  createMCPAuthorizationService,
  UserMCPPreferenceService,
} = require('@lorehelm/api');
const { Constants } = require('@lorehelm/data-provider');

async function main() {
  const mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  const port = mongo.instanceInfo.port;
  process.env.MONGO_URI = mongo.getUri();
  const models = createModels(mongoose);
  const ids = Object.fromEntries(
    ['owner', 'peer', 'member', 'foreign', 'server', 'foreignServer'].map((key) => [
      key,
      new mongoose.Types.ObjectId(),
    ]),
  );
  const tenantId = 'runtime-tenant';
  const serverName = 'shared-air';
  const toolName = 'query_air_quality';
  const toolId = new mongoose.Types.ObjectId(createMCPToolResourceId(ids.server, toolName));
  try {
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    require('module-alias')({ base: path.resolve(__dirname, '../../../../../api') });
    const {
      createMCPRuntimeAuthorizationContext,
    } = require('~/server/services/MCPRuntimeAuthorization');
    const db = require('~/models');
    await models.User.collection.insertMany(
      ['owner', 'peer', 'member', 'foreign'].map((actor) => ({
        _id: ids[actor],
        email: actor,
        tenantId: actor === 'foreign' ? 'other-tenant' : tenantId,
        role: actor === 'member' ? 'USER' : 'ADMIN',
      })),
    );
    await models.MCPServer.collection.insertMany([
      {
        _id: ids.server,
        tenantId,
        serverName,
        sourceType: 'TENANT_MANAGED',
        status: 'ACTIVE',
        author: ids.owner,
      },
      {
        _id: ids.foreignServer,
        tenantId: 'other-tenant',
        serverName,
        sourceType: 'TENANT_MANAGED',
        status: 'ACTIVE',
      },
    ]);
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
        permBits: 1,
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
    const config = { dbId: String(ids.server) };
    const user = (actor) => ({
      id: String(ids[actor]),
      tenantId: actor === 'foreign' ? 'other-tenant' : tenantId,
      role: actor === 'member' ? 'USER' : 'ADMIN',
    });
    const run = (actor, work, integrationExecution = false) =>
      tenantStorage.run(
        { tenantId: user(actor).tenantId, userId: String(ids[actor]), integrationExecution },
        () =>
          work(
            createMCPRuntimeAuthorizationContext(
              { user: user(actor) },
              { canUseServers: async () => true },
            ),
          ),
      );
    const key = `${toolName}${Constants.mcp_delimiter}${serverName}`;
    const available = { [key]: { function: { name: toolName, parameters: { type: 'object' } } } };
    for (const actor of ['owner', 'peer']) {
      await run(actor, async (context) => {
        assert.equal(await context.canCallTool(user(actor), serverName, config, toolName), true);
        assert.deepEqual(
          await context.filterAvailableTools(user(actor), serverName, config, available),
          available,
        );
        assert.equal(
          await context.canCallTool(user('member'), serverName, config, toolName),
          false,
        );
      });
    }
    await run('member', async (context) => {
      assert.equal(await context.canUseServer(user('member'), serverName, config), true);
      assert.equal(await context.canCallTool(user('member'), serverName, config, toolName), false);
      assert.deepEqual(
        await context.filterAvailableTools(user('member'), serverName, config, available),
        {},
      );
    });
    await run('foreign', async (context) => {
      assert.equal(await context.canCallTool(user('foreign'), serverName, config, toolName), false);
      assert.equal(
        await context.canCallTool(
          user('foreign'),
          serverName,
          { dbId: String(ids.foreignServer) },
          toolName,
        ),
        true,
        'The administrator of the other tenant can use its own tenant server',
      );
    });
    await run(
      'foreign',
      async (context) => {
        assert.equal(
          await context.canCallTool(
            user('foreign'),
            serverName,
            { dbId: String(ids.foreignServer) },
            toolName,
          ),
          false,
          'External API sessions do not inherit administrative MCP access',
        );
      },
      true,
    );
    await run('peer', async (context) => {
      await db.setUserMCPPreference({
        tenantId,
        userId: ids.peer,
        serverId: ids.server,
        serverEnabled: true,
        disabledTools: [toolName],
      });
      assert.deepEqual(
        await context.getAuthorizedTools(user('peer'), serverName, config, [toolName]),
        [toolName],
      );
      assert.deepEqual(
        await context.getAllowedTools(user('peer'), serverName, config, [toolName]),
        [],
      );
    });
    await tenantStorage.run({ tenantId, userId: String(ids.owner) }, async () => {
      const preferences = new UserMCPPreferenceService(createMCPAuthorizationService(mongoose), {
        ...db,
        discoverTools: async () => [{ name: toolName, inputSchema: { type: 'object' } }],
      });
      for (const healthStatus of ['AVAILABLE', 'UNAVAILABLE', 'UNKNOWN']) {
        await models.MCPServer.updateOne(
          { _id: ids.server },
          { $set: { health: { status: healthStatus, checkedAt: new Date() } } },
        );
        const enabled = await preferences.listEnablement(user('owner'));
        assert.equal(
          enabled.servers.length,
          1,
          'Availability projection must keep tenant isolation',
        );
        assert.equal(enabled.servers[0].healthStatus, healthStatus);
        assert.equal(
          enabled.servers[0].discoveryStatus,
          'ready',
          'Cached metadata does not override last inspection health',
        );
        assert.equal(
          enabled.servers[0].tools.length,
          1,
          'Health display must preserve the authorized catalog',
        );
      }
    });
    await run('owner', async (context) => {
      assert.equal(await context.canCallTool(user('owner'), serverName, config, toolName), true);
      await models.AclEntry.deleteOne({ resourceType: 'mcpTool', resourceId: toolId });
      assert.equal(
        await context.canCallTool(user('owner'), serverName, config, toolName),
        true,
        'Creator usage remains implicit',
      );
    });
    await run('peer', async (context) => {
      assert.equal(
        await context.canCallTool(user('peer'), serverName, config, toolName),
        false,
        'Revocation still applies to non-owner accounts',
      );
    });
    await tenantStorage.run({ tenantId }, async () => {
      const context = createMCPRuntimeAuthorizationContext(
        { user: user('owner') },
        { canUseServers: async () => false },
      );
      assert.equal(await context.canUseServer(user('owner'), serverName, config), false);
    });
    console.log(
      'VERIFIED: real MongoDB runtime ACL, two peer accounts, tool ACL, tenant isolation, user preferences, feature permission, live revocation; no MCP network connection',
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
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
