import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
const require = createRequire(new URL('../../packages/api/package.json', import.meta.url));
const mongoose = require('mongoose');
const express = require('express');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels, createMethods, tenantStorage } = require('@lorehelm/data-schemas');
const {
  MCPDirectoryService,
  createMCPDirectoryRouter,
  UserMCPPreferenceService,
  createMCPAuthorizationService,
  createMCPToolResourceId,
  createWorkflowService,
  executeWorkflow,
} = require('@lorehelm/api');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { z } = require('zod');
process.env.TENANT_ISOLATION_STRICT = 'true';
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
const root = fileURLToPath(new URL('../../', import.meta.url));
const ids = Object.fromEntries(
  [
    'a',
    'b',
    'creator',
    'foreign',
    'foreignCreator',
    'air',
    'rag',
    'graph',
    'disabled',
    'empty',
    'foreignServer',
  ].map((key) => [key, new mongoose.Types.ObjectId()]),
);
const tenantId = 'directory-controlled-fixture';
const user = (key = 'a') => ({
  id: String(ids[key]),
  tenantId: key.startsWith('foreign') ? 'foreign-fixture' : tenantId,
  role: 'USER',
});
const scopes = (key, work) =>
  tenantStorage.run(
    { tenantId: user(key).tenantId, userId: user(key).id },
    async () => await work(),
  );
let mongo, api, port, connections;
const mcp = new McpServer({ name: 'directory-read-only-fixture', version: '1' });
let calls = 0;
mcp.registerTool(
  'query_air',
  { description: '查询受控空气质量数据', inputSchema: { city: z.string() } },
  ({ city }) => {
    calls++;
    return {
      content: [
        { type: 'text', text: JSON.stringify({ city, value: 42, evidenceId: 'synthetic-air-1' }) },
      ],
    };
  },
);
mcp.registerTool('private_admin', { description: 'SENSITIVE_FIXTURE_HIDDEN' }, () => ({
  content: [{ type: 'text', text: 'never' }],
}));
const client = new Client({ name: 'directory-regression', version: '1' });
const [a, b] = InMemoryTransport.createLinkedPair();
await Promise.all([mcp.connect(a), client.connect(b)]);
async function close() {
  if (api) {
    api.closeAllConnections();
    await new Promise((resolve) => api.close(resolve));
  }
  await client.close();
  await mcp.close();
  if (connections) await mongoose.disconnect();
  const mongoPort = mongo?.instanceInfo?.port;
  if (mongo) await mongo.stop();
  for (const p of [port, mongoPort].filter(Boolean)) {
    const probe = net.createServer();
    await new Promise((resolve, reject) =>
      probe.once('error', reject).listen(p, '127.0.0.1', resolve),
    );
    await new Promise((resolve) => probe.close(resolve));
    console.log('DIRECTORY_FIXTURE_PORT_RELEASED ' + p);
  }
}
try {
  mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  const models = createModels(mongoose);
  connections = await mongoose.connect(mongo.getUri(), { autoIndex: false });
  await models.UserMCPPreference.createIndexes();
  const db = createMethods(mongoose);
  await models.User.collection.insertMany(
    ['a', 'b', 'creator', 'foreign', 'foreignCreator'].map((key) => ({
      _id: ids[key],
      tenantId: user(key).tenantId,
      role: 'USER',
      email: key + '@fixture.invalid',
    })),
  );
  const serverKeys = ['air', 'rag', 'graph', 'disabled', 'empty', 'foreignServer'];
  const titles = {
    air: '湖北空气质量 MCP',
    rag: 'LorePier 知识检索',
    graph: 'Neo4j 图谱服务',
    disabled: '停用测试服务',
    empty: '无工具权限服务',
    foreignServer: '其他租户服务',
  };
  await models.MCPServer.collection.insertMany(
    serverKeys.map((key) => ({
      _id: ids[key],
      tenantId: key === 'foreignServer' ? 'foreign-fixture' : tenantId,
      serverName: 'fixture-' + key,
      sourceType: 'TENANT_MANAGED',
      status: key === 'disabled' ? 'DISABLED' : 'ACTIVE',
      author: key === 'foreignServer' ? ids.foreignCreator : ids.creator,
      config: {
        title: titles[key],
        description:
          key === 'air'
            ? '按地区与期间查询空气质量。受控测试数据。'
            : '已授权服务目录验收 · 合成测试资源',
      },
      health: { status: 'AVAILABLE', checkedAt: new Date() },
    })),
  );
  const grant = (key, server, tool) => ({
    tenantId,
    principalType: 'user',
    principalId: ids[key],
    resourceType: tool ? 'mcpTool' : 'mcpServer',
    resourceId: tool
      ? new mongoose.Types.ObjectId(createMCPToolResourceId(ids[server], tool))
      : ids[server],
    permBits: 1,
  });
  const grants = ['a', 'b'].flatMap((key) =>
    ['air', 'rag', 'graph', 'disabled', 'empty'].flatMap((server) => [
      grant(key, server),
      ...(server === 'empty' ? [] : [grant(key, server, 'query_air')]),
    ]),
  );
  await models.AclEntry.collection.insertMany(grants);
  const authorization = createMCPAuthorizationService(mongoose);
  const enablement = new UserMCPPreferenceService(authorization, {
    ...db,
    isMCPServerRuntimeEnabled: async (server) => server.status !== 'DISABLED',
    discoverTools: async () => (await client.listTools()).tools,
  });
  const directory = new MCPDirectoryService({ ...db, enablement });
  const list = (key) => scopes(key, () => directory.list(user(key)));
  const categorize = (key, server, category) =>
    scopes(key, () => directory.categorize(user(key), String(ids[server]), category));
  assert.equal((await list('a')).servers.length, 3);
  assert(
    (await list('a')).servers.every(
      (s) => s.category === 'OTHER' && s.tools.length === 1 && s.available,
    ),
  );
  assert(!JSON.stringify(await list('a')).includes('private_admin'));
  assert.deepEqual((await list('foreign')).servers, []);
  await categorize('a', 'air', 'BUSINESS_DATA');
  assert.equal(
    (await list('a')).servers.find((s) => s.serverId === String(ids.air)).category,
    'BUSINESS_DATA',
  );
  assert.equal(
    (await list('b')).servers.find((s) => s.serverId === String(ids.air)).category,
    'OTHER',
  );
  await assert.rejects(categorize('a', 'foreignServer', 'OTHER'));
  await assert.rejects(categorize('a', 'air', 'ALL'));
  const update = (data) =>
    scopes('a', () => enablement.updateEnablement(user(), String(ids.air), data));
  await update({ serverEnabled: false });
  assert.equal(
    (await list('a')).servers.find((s) => s.serverId === String(ids.air)).available,
    false,
  );
  await update({ serverEnabled: true });
  assert.equal(
    (await list('a')).servers.find((s) => s.serverId === String(ids.air)).category,
    'BUSINESS_DATA',
    'default cleanup must preserve category',
  );
  await update({ tools: [{ name: 'query_air', enabled: false }] });
  assert.equal(
    (await list('a')).servers.find((s) => s.serverId === String(ids.air)).tools.length,
    0,
  );
  await update({ tools: [{ name: 'query_air', enabled: true }] });
  await scopes('a', async () => {
    const before = await models.UserMCPPreference.findOne({
      tenantId,
      userId: ids.a,
      serverId: ids.air,
    }).lean();
    const preferences = await Promise.all(
      ['RAG_KNOWLEDGE', 'BUSINESS_DATA'].map((category) =>
        db.setUserMCPDirectoryCategory({ tenantId, userId: ids.a, serverId: ids.air, category }),
      ),
    );
    assert.equal(preferences.length, 2);
    const after = await models.UserMCPPreference.findOne({
      tenantId,
      userId: ids.a,
      serverId: ids.air,
    }).lean();
    assert.equal(after.serverEnabled, before.serverEnabled);
    assert.deepEqual(after.disabledTools, before.disabledTools);
    assert.equal(
      await models.UserMCPPreference.countDocuments({ tenantId, userId: ids.a, serverId: ids.air }),
      1,
    );
  });
  const actor = { tenantId, userId: user().id };
  const service = createWorkflowService(mongoose, {
    preparePublication: async (_actor, definition) => definition,
  });
  const graph = {
    schemaVersion: 1,
    nodes: [
      {
        id: 'read',
        name: 'MCP 服务',
        type: 'mcp',
        inputs: { city: { kind: 'input', path: 'city' } },
        config: {
          serverName: 'fixture-air',
          toolName: 'query_air',
          contractFingerprint: 'controlled-fixture',
          effect: 'read',
        },
      },
      {
        id: 'out',
        name: '输出',
        type: 'output',
        inputs: { data: { kind: 'node', nodeId: 'read', path: '' } },
        config: {},
      },
    ],
    edges: [{ source: 'read', target: 'out' }],
  };
  let version;
  await scopes('a', async () => {
    const saved = await service.saveDraft(actor, { name: '目录权限 MCP 回归', definition: graph });
    version = await service.publish(actor, {
      workflowId: saved.workflowId,
      expectedRevision: saved.revision,
    });
  });
  const execute = (messageId) =>
    scopes('a', () =>
      executeWorkflow({
        version,
        identity: {
          ...actor,
          assistantId: 'fixture-agent',
          conversationId: 'fixture-conversation',
          messageId,
        },
        input: { city: '武汉' },
        repository: service.repository,
        adapters: {
          authorize: async (node) => {
            if (node.type === 'mcp') {
              const server = await db.findMCPServerByObjectId(ids.air);
              assert(
                await authorization.canCallTool(user(), server, 'query_air'),
                'CURRENT_TOOL_PERMISSION_REQUIRED',
              );
              assert(await enablement.isToolEnabled(user(), server, 'query_air'));
            }
          },
          mcp: async (node, context) =>
            client.callTool({ name: node.config.toolName, arguments: context.inputs }),
          python: async () => {
            throw Error('unused');
          },
          llm: async () => {
            throw Error('unused');
          },
        },
      }),
    );
  const first = await execute('before-category-change');
  assert.equal(first.status, 'SUCCEEDED');
  assert(JSON.stringify(first.output).includes('武汉'));
  await categorize('a', 'air', 'KNOWLEDGE_GRAPH');
  assert.equal((await execute('after-category-change')).status, 'SUCCEEDED');
  const callsBefore = calls;
  await scopes('a', () => models.AclEntry.deleteOne(grant('a', 'air', 'query_air')));
  assert(!(await list('a')).servers.some((s) => s.serverId === String(ids.air)));
  assert.equal((await execute('after-revoke')).status, 'FAILED');
  assert.equal(calls, callsBefore, 'revoked operation must not dispatch');
  assert.equal((await list('b')).servers.length, 3);
  await scopes('a', () => models.AclEntry.collection.insertOne(grant('a', 'air', 'query_air')));
  assert.equal(
    (await list('a')).servers.find((s) => s.serverId === String(ids.air)).category,
    'KNOWLEDGE_GRAPH',
  );
  await assert.rejects(
    tenantStorage.run({ tenantId: 'foreign-fixture' }, () => directory.list(user())),
  );
  await categorize('a', 'air', 'OTHER');
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    if (req.headers['x-fixture-user'] === 'anonymous') return res.sendStatus(401);
    const selectedUser = req.headers['x-fixture-user'];
    const key = ['b', 'foreign'].includes(selectedUser) ? selectedUser : 'a';
    req.user = user(key);
    tenantStorage.run({ tenantId: req.user.tenantId, userId: req.user.id }, next);
  });
  app.get('/api/fixture-info', (req, res) =>
    res.json({
      userId: user().id,
      tenantId,
      workflowId: version.workflowId,
      assistantId: 'fixture-agent',
    }),
  );
  app.use('/api/mcp/directory', createMCPDirectoryRouter({ ...db, enablement }));
  app.get('/api/mcp/enablement', async (req, res) =>
    res.json({
      ...(await enablement.listEnablement(req.user)),
      management: { organization: false, catalog: false, networkPolicy: false },
    }),
  );
  app.get('/api/mcp/events', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(': fixture\n\n');
  });
  const fixtureActor = (req) => ({ tenantId: req.user.tenantId, userId: req.user.id });
  const respond = (action) => async (req, res) => {
    try {
      res.json(await action(req));
    } catch (error) {
      res.status(error.status ?? 400).json({ error: error.code ?? 'FIXTURE_REQUEST_FAILED' });
    }
  };
  app.get(
    '/api/workflows/tool-catalog',
    respond(async (req) => {
      const current = await directory.list(req.user);
      const metadata = (await client.listTools()).tools;
      return {
        tools: current.servers.flatMap((server) =>
          server.tools.flatMap((tool) => {
            const definition = metadata.find((item) => item.name === tool.name);
            return definition
              ? [
                  {
                    ref: {
                      source: 'mcp',
                      resourceId: server.serverName,
                      operation: tool.name,
                      contractFingerprint: 'controlled-fixture',
                    },
                    resourceName: server.title,
                    name: tool.name,
                    description: tool.description,
                    inputSchema: definition.inputSchema,
                    output: { kind: 'mcp' },
                    adapter: 'mcp',
                    effect: 'read',
                    dependency: { status: server.available ? 'READY' : 'UNAVAILABLE' },
                    network: 'local',
                  },
                ]
              : [];
          }),
        ),
      };
    }),
  );
  app.get(
    '/api/workflows/tools',
    respond(async () => ({ tools: [] })),
  );
  app.get(
    '/api/workflows/runs',
    respond(async (req) => ({ runs: await service.listRuns(fixtureActor(req)) })),
  );
  app.get(
    '/api/workflows',
    respond(async (req) => ({ workflows: await service.list(fixtureActor(req)) })),
  );
  app.post(
    '/api/workflows',
    respond(async (req) => ({ workflow: await service.saveDraft(fixtureActor(req), req.body) })),
  );
  app.get(
    '/api/workflows/:workflowId/versions',
    respond(async (req) => ({
      versions: await service.listVersions(fixtureActor(req), req.params.workflowId),
    })),
  );
  app.get(
    '/api/workflows/:workflowId',
    respond(async (req) => ({
      workflow: await service.getDraft(fixtureActor(req), req.params.workflowId),
    })),
  );
  app.patch(
    '/api/workflows/:workflowId',
    respond(async (req) => ({
      workflow: await service.saveDraft(fixtureActor(req), {
        ...req.body,
        workflowId: req.params.workflowId,
      }),
    })),
  );
  api = createServer(app);
  await new Promise((resolve) =>
    api.listen(
      Number(process.argv.find((arg) => arg.startsWith('--port='))?.slice(7) ?? 0),
      '127.0.0.1',
      resolve,
    ),
  );
  port = api.address().port;
  const url = 'http://127.0.0.1:' + port;
  const patch = (body, headers = {}) =>
    fetch(url + '/api/mcp/directory/' + ids.air + '/category', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  assert.equal((await patch({ category: 'RAG_KNOWLEDGE', userId: user('b').id })).status, 400);
  assert.equal((await patch({ category: 'ALL' })).status, 400);
  assert.equal((await patch({ category: 'OTHER' }, { 'x-fixture-user': 'foreign' })).status, 404);
  assert.equal((await patch({ category: 'OTHER' }, { 'x-fixture-user': 'anonymous' })).status, 401);
  const report = {
    kind: 'controlled-fixture',
    realMongo: true,
    realACL: true,
    realMCPSDK: true,
    transport: 'in-memory SDK protocol',
    realWorkflowRuntime: true,
    realBusiness: false,
    modelCalls: 0,
    mcpCalls: calls,
    checks: [
      'OTHER defaults',
      'authorized tool filtering',
      'A/B classification isolation',
      'tenant isolation',
      'invalid enum and forged identity rejected',
      'server/tool disabled state',
      'default preference cleanup',
      'classification survives revoke/regrant',
      'revocation blocks dispatch',
      'category does not change workflow execution',
      'stable server ID mapping',
      'unique preference index',
    ],
    pid: process.pid,
    port,
    mongoPort: mongo.instanceInfo.port,
    url,
  };
  await mkdir(path.join(root, 'docs/evidence'), { recursive: true });
  await writeFile(
    path.join(root, 'docs/evidence/LoreHelm_v41_directory_20261030.json'),
    JSON.stringify(report, null, 2) + '\n',
  );
  console.log('DIRECTORY_VERIFIED ' + JSON.stringify(report));
  if (process.argv.includes('--serve')) {
    await new Promise((resolve) => {
      process.once('SIGTERM', resolve);
      process.once('SIGINT', resolve);
    });
  }
} finally {
  await close();
}
