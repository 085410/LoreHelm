import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { randomUUID, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { installV2Fixtures, runV2Scenarios } from './v2-fixtures.mjs';
import { loadSkillClientEnv } from '../dev/skill-client-env.mjs';

process.env.MEILI_HOST = '';
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
const require = createRequire(new URL('../../packages/api/package.json', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const mongoose = require('mongoose');
const express = require('express');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { z } = require('zod');
const JSZip = require('jszip');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const {
  StreamableHTTPServerTransport,
} = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const {
  StreamableHTTPClientTransport,
} = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { createModels, createMethods, tenantStorage } = require('@lorehelm/data-schemas');
const {
  createWorkflowIntegration,
  createWorkflowBuiltinAdapter,
  createWorkflowDebugPersistence,
  agentCreateSchema,
  assertWorkflowModelParameters,
  SkillExecutorClient,
} = require('../../packages/api/dist/index.cjs');
for (const [key, value] of Object.entries(loadSkillClientEnv()))
  if (process.env[key] === undefined) process.env[key] = value;
// Read existing proxy state without logging its values or changing global configuration.
const proxyState = Object.fromEntries(
  ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'].map((key) => [
    key,
    Boolean(process.env[key]),
  ]),
);
const health = await new SkillExecutorClient().health();
assert(
  health.ready && health.imageId && process.env.SKILL_EXECUTOR_ENABLED === 'true',
  'Existing Plus Sandbox must be ready; no host execution fallback',
);
const outputDirectory = path.join(root, 'output', `workbench-smoke-${randomUUID()}`);
const privateDirectory = path.join(outputDirectory, 'private');
await mkdir(privateDirectory, { recursive: true, mode: 0o700 });
const counters = {
  mcpRead: 0,
  mcpVerify: 0,
  documents: 0,
  modelData: 0,
  modelReport: 0,
  modelInput: 0,
  legacy: 0,
};
const modelRequests = [];
const servers = [];
let database;
let logStores;
let evidence;
let apiPort;
const actor = {
  tenantId: 'workbench-controlled-fixture',
  userId: new mongoose.Types.ObjectId().toString(),
};
const otherUserId = new mongoose.Types.ObjectId().toString();
const city = 'fixture-city';
const period = 'fixture-period';
const evidenceId = 'synthetic-evidence-workbench-v1';
const mcp = new McpServer({ name: 'workbench-read-fixture', version: '1' });
const v2 = process.argv.includes('--v2') ? installV2Fixtures(mcp, z) : undefined;
const mcpClient = new Client({ name: 'workbench-smoke-client', version: '1' });
const readContract = {
  name: 'read_fixture',
  description: 'Read fixed synthetic region records',
  inputSchema: {
    type: 'object',
    properties: { city: { type: 'string' }, period: { type: 'string' } },
    required: ['city', 'period'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      values: { type: 'array', items: { type: 'number' } },
      evidenceId: { type: 'string' },
      city: { type: 'string' },
      period: { type: 'string' },
    },
    required: ['values', 'evidenceId', 'city', 'period'],
    additionalProperties: false,
  },
};
const verifyContract = {
  name: 'verify_fixture',
  description: 'Verify a computed synthetic sum',
  inputSchema: {
    type: 'object',
    properties: { value: { type: 'number' } },
    required: ['value'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: { verified: { type: 'boolean' } },
    required: ['verified'],
    additionalProperties: false,
  },
};
mcp.registerTool(
  readContract.name,
  {
    description: readContract.description,
    inputSchema: { city: z.string(), period: z.string() },
    outputSchema: {
      values: z.array(z.number()),
      evidenceId: z.string(),
      city: z.string(),
      period: z.string(),
    },
  },
  async (args) => {
    assert.deepEqual(args, { city, period });
    counters.mcpRead++;
    const structuredContent = { values: [2, 3, 5], evidenceId, ...args };
    return {
      content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
      structuredContent,
    };
  },
);
mcp.registerTool(
  verifyContract.name,
  {
    description: verifyContract.description,
    inputSchema: { value: z.number() },
    outputSchema: { verified: z.boolean() },
  },
  async ({ value }) => {
    assert.equal(value, 10);
    counters.mcpVerify++;
    return {
      content: [{ type: 'text', text: '{"verified":true}' }],
      structuredContent: { verified: true },
    };
  },
);
async function listen(server) {
  server.listen(0, '127.0.0.1');
  if (!server.listening) await once(server, 'listening');
  servers.push(server);
  return server.address().port;
}
function complete(res, model, message, reason = 'stop') {
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(
    JSON.stringify({
      id: randomUUID(),
      object: 'chat.completion',
      model,
      choices: [{ index: 0, message, finish_reason: reason }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
    }),
  );
}
function completeStream(res, model, text) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const frames = [
    {
      id: randomUUID(),
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
    },
    {
      id: randomUUID(),
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
    },
  ];
  res.end(
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n',
  );
}
try {
  const modelServer = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      assert.equal(req.url, '/v1/chat/completions');
      if (v2?.handleModel(body, res, complete, completeStream)) return;
      const content = JSON.stringify(body.messages);
      assert(!content.includes('GREETING_UI_ONLY'));
      assert(content.includes('FIXED_GOAL_SECTION'));
      assert(content.includes('FIXED_CONSTRAINT_SECTION'));
      modelRequests.push({
        model: body.model,
        tools: (body.tools || []).map((tool) => tool.function.name),
        roles: body.messages.map((message) => message.role),
        promptSections: {
          goal: content.includes('FIXED_GOAL_SECTION'),
          input: content.includes('INPUT_SECTION_RULES'),
          output: content.includes('REPORT_OUTPUT_STYLE'),
          constraints: content.includes('FIXED_CONSTRAINT_SECTION'),
          greeting: content.includes('GREETING_UI_ONLY'),
        },
      });
      if (body.model === 'fixture-input-extractor') {
        counters.modelInput++;
        assert.equal(body.stream, true);
        assert(content.includes('INPUT_SECTION_RULES'));
        assert(!content.includes('REPORT_OUTPUT_STYLE'));
        return completeStream(res, body.model, JSON.stringify({ city, period }));
      }
      assert.equal(body.stream, false);
      assert(!content.includes('INPUT_SECTION_RULES'));
      if (body.model === 'fixture-data-agent') {
        assert(!content.includes('REPORT_OUTPUT_STYLE'));
        counters.modelData++;
        assert.deepEqual(
          body.tools.map((tool) => tool.function.name),
          ['tool_1', 'request_input'],
        );
        assert(
          body.messages.some(
            (message) => message.role === 'user' && message.content.includes('"sum":10'),
          ),
        );
        if (body.messages.at(-1).role !== 'tool')
          return complete(
            res,
            body.model,
            {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: `verify-${counters.modelData}`,
                  type: 'function',
                  function: { name: 'tool_1', arguments: '{"value":10}' },
                },
              ],
            },
            'tool_calls',
          );
        assert(content.includes('verified'));
        return complete(res, body.model, {
          role: 'assistant',
          content: JSON.stringify({
            total: 10,
            city,
            period,
            evidenceId,
            analysis: 'Verified synthetic sum from real Sandbox computation',
          }),
        });
      }
      assert.equal(body.model, 'fixture-report-agent');
      assert(content.includes('REPORT_OUTPUT_STYLE'));
      counters.modelReport++;
      assert.deepEqual(
        body.tools.map((tool) => tool.function.name),
        ['request_input'],
      );
      assert(content.includes('total'));
      const marker = content.includes('DRAFT_REPORT_CHANGED')
        ? 'DRAFT_REPORT_CHANGED'
        : 'PUBLISHED_REPORT_ORIGINAL';
      return complete(res, body.model, {
        role: 'assistant',
        content: JSON.stringify({
          title: `受控工作台报告 ${marker}`,
          sections: [
            {
              heading: '核实结果',
              paragraphs: [
                `地区：${city}；期间：${period}；合计：10。`,
                `来源：${evidenceId}。${marker}`,
              ],
              table: {
                columns: [
                  { key: 'measure', label: '指标' },
                  { key: 'value', label: '数值' },
                ],
                rows: [{ measure: '合计', value: 10 }],
              },
            },
          ],
        }),
      });
    } catch {
      res
        .writeHead(400, { 'Content-Type': 'application/json' })
        .end('{"error":{"message":"Controlled fixture assertion failed"}}');
    }
  });
  const modelPort = await listen(modelServer);
  const mcpApp = express();
  mcpApp.use(express.json());
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
  await mcp.connect(transport);
  mcpApp.all('/mcp', (req, res) => transport.handleRequest(req, res, req.body));
  const mcpPort = await listen(createServer(mcpApp));
  await mcpClient.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${mcpPort}/mcp`)),
  );
  database = await MongoMemoryServer.create({
    instance: { dbName: 'rateweave_workbench_isolated' },
  });
  await mongoose.connect(database.getUri());
  createModels(mongoose);
  const methods = createMethods(mongoose);
  const user = {
    _id: new mongoose.Types.ObjectId(actor.userId),
    id: actor.userId,
    tenantId: actor.tenantId,
    role: 'USER',
    email: 'workbench-fixture@example.invalid',
    provider: 'local',
  };
  const appConfig = {
    endpoints: {
      agents: { capabilities: ['execute_code'] },
      allowedAddresses: ['127.0.0.1'],
      custom: [
        {
          name: 'WorkbenchFixture',
          apiKey: 'synthetic-fixture-only',
          baseURL: `http://127.0.0.1:${modelPort}/v1`,
          models: {
            default: [
              'fixture-data-agent',
              'fixture-report-agent',
              'fixture-input-extractor',
              ...(v2?.models ?? []),
            ],
            fetch: false,
          },
          tokenConfig: {
            'fixture-data-agent': { prompt: 0, completion: 0 },
            'fixture-report-agent': { prompt: 0, completion: 0 },
            'fixture-input-extractor': { prompt: 0, completion: 0 },
            ...Object.fromEntries(
              (v2?.models ?? []).map((model) => [model, { prompt: 0, completion: 0 }]),
            ),
          },
        },
      ],
    },
  };
  const serverId = new mongoose.Types.ObjectId().toString();
  const serverConfig = {
    dbId: serverId,
    sourceType: 'TENANT_MANAGED',
    serverName: 'workbench-fixture',
    title: '受控业务数据源',
    type: 'streamable-http',
    url: `http://127.0.0.1:${mcpPort}/mcp`,
    toolContracts: [readContract, verifyContract],
  };
  const serverConfigs = new Map([[serverConfig.serverName, serverConfig]]);
  for (const tool of v2?.definitions ?? []) {
    if (!serverConfigs.has(tool.server))
      serverConfigs.set(tool.server, {
        ...serverConfig,
        dbId: new mongoose.Types.ObjectId().toString(),
        serverName: tool.server,
        title: tool.title,
        toolContracts: [],
      });
    serverConfigs
      .get(tool.server)
      .toolContracts.push({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
      });
  }
  const stored = new Map();
  const storage = {
    find: async (fileId) =>
      mongoose.models.File.findOne({
        file_id: fileId,
        tenantId: actor.tenantId,
        user: actor.userId,
      }).lean(),
    save: async (bytes, filename) => {
      await writeFile(path.join(privateDirectory, filename), bytes, { mode: 0o600 });
      stored.set(filename, bytes.length);
      return `/api/fixture-files/${filename}`;
    },
    create: async (file) => (await mongoose.models.File.create(file)).toObject(),
    removeStored: async (file) => {
      const name = path.basename(file.filepath);
      await rm(path.join(privateDirectory, name), { force: true });
      stored.delete(name);
    },
    removeRecord: async (file) => {
      await mongoose.models.File.deleteOne({
        file_id: file.file_id,
        tenantId: actor.tenantId,
        user: actor.userId,
      });
    },
  };
  const builtin = createWorkflowBuiltinAdapter({
    allowed: async (req) => req.user.id === actor.userId && req.user.tenantId === actor.tenantId,
    storage: () => storage,
    open: async (_req, file) =>
      createReadStream(path.join(privateDirectory, path.basename(file.filepath))),
  });
  const integration = createWorkflowIntegration({
    auth: (_req, _res, next) => next(),
    config: (_req, _res, next) => next(),
    canManage: async () => false,
    canAuthor: async () => true,
    canAuthorDomain: async () => false,
    canBind: async () => false,
    canRunCode: async () => true,
    refreshUser: async (req) => req.user,
    freshModel: async () => ({ appConfig, credentialSource: 'LEGACY_REQUEST' }),
    resolveModelBinding: async () => undefined,
    loadAssistant: async (id, tenantId) => mongoose.models.Agent.findOne({ id, tenantId }).lean(),
    canAccessAssistant: async (req, agent) =>
      req.user.tenantId === actor.tenantId && req.user.id === String(agent.author),
    permissions: () => ({
      canCallTool: async (current, name) =>
        current.id === actor.userId &&
        current.tenantId === actor.tenantId &&
        serverConfigs.has(name) &&
        !v2?.state.revoked.has(name),
    }),
    mcpContext: async () => ({}),
    registry: () => ({
      getServerConfig: async (name) => serverConfigs.get(name),
    }),
    manager: () => ({
      callTool: async (call) => {
        const result = await mcpClient.callTool(
          { name: call.toolName, arguments: call.toolArguments },
          undefined,
          { signal: call.options.signal },
        );
        call.onUpstreamResult?.(result);
        call.onResult?.(result);
        return [JSON.stringify(result), undefined];
      },
    }),
    flow: () => ({}),
    preflightModel: async () => {},
    recordUsage: async () => {},
    pluginTools: {
      ...builtin,
      execute: async (...args) => {
        counters.documents++;
        return builtin.execute(...args);
      },
    },
    persistDebug: createWorkflowDebugPersistence(methods),
    db: {
      getUserKey: async () => {
        throw new Error('No real credentials permitted');
      },
      getUserKeyValues: async () => {
        throw new Error('No real credentials permitted');
      },
    },
  });
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use((req, _res, next) => {
    req.user = { ...user, ...(req.get('x-fixture-user') === 'other' ? { id: otherUserId } : {}) };
    req.config = appConfig;
    tenantStorage.run({ ...actor, userId: req.user.id }, next);
  });
  app.use('/api/workflows', integration.router);
  app.post('/api/agents', async (req, res) => {
    const forbidden = [
      'id',
      '_id',
      'tenantId',
      'userId',
      'author',
      'ownerUserId',
      'sourceType',
      'workflowRequired',
      'defaultWorkflowId',
      'modelServiceId',
      'modelCredentialOwnerUserId',
      'modelCredentialOwnerTenantId',
    ];
    if (forbidden.some((key) => Object.hasOwn(req.body, key)))
      return res.status(400).json({ error: 'FIXTURE_AGENT_IDENTITY_FORBIDDEN' });
    const parsed = agentCreateSchema.strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'FIXTURE_AGENT_INVALID' });
    try {
      if (parsed.data.model_parameters) assertWorkflowModelParameters(parsed.data.model_parameters);
      const created = await mongoose.models.Agent.create({
        ...parsed.data,
        id: `agent_${randomUUID().replaceAll('-', '')}`,
        tenantId: req.user.tenantId,
        author: req.user.id,
        sourceType: 'TENANT_MANAGED',
        workflowRequired: true,
      });
      return res.status(201).json((await integration.decorateAgents(req, [created.toObject()]))[0]);
    } catch {
      return res.status(400).json({ error: 'FIXTURE_AGENT_CREATE_FAILED' });
    }
  });
  // Fixture transport only: keep production attachment hooks on their real route shape.
  app.get('/api/files/download/:userId/:fileId', async (req, res) => {
    if (req.params.userId !== req.user.id)
      return res.status(403).json({ error: 'FIXTURE_FILE_FORBIDDEN' });
    const file = await mongoose.models.File.findOne({
      file_id: req.params.fileId,
      tenantId: req.user.tenantId,
      user: req.user.id,
    }).lean();
    if (!file) return res.status(403).json({ error: 'FIXTURE_FILE_FORBIDDEN' });
    res.set('x-file-metadata', encodeURIComponent(JSON.stringify(file)));
    res
      .type(file.type)
      .download(path.join(privateDirectory, path.basename(file.filepath)), file.filename);
  });
  app.get('/api/fixture-files/:filename', async (req, res) => {
    const file = await mongoose.models.File.findOne({
      filepath: `/api/fixture-files/${req.params.filename}`,
      tenantId: req.user.tenantId,
      user: req.user.id,
    }).lean();
    if (!file) return res.status(403).json({ error: 'FIXTURE_FILE_FORBIDDEN' });
    res.type(file.type).sendFile(path.join(privateDirectory, path.basename(file.filepath)));
  });
  app.get('/api/files/:fileId/preview', async (req, res) => {
    const file = await mongoose.models.File.findOne({
      file_id: req.params.fileId,
      tenantId: req.user.tenantId,
      user: req.user.id,
    }).lean();
    if (!file) return res.status(403).json({ error: 'FIXTURE_FILE_FORBIDDEN' });
    res.json({
      file_id: file.file_id,
      status: file.status ?? 'ready',
      ...(file.text != null ? { text: file.text, textFormat: file.textFormat ?? null } : {}),
    });
  });
  app.get('/api/agents', async (req, res) => {
    const data = await mongoose.models.Agent.find({
      tenantId: req.user.tenantId,
      author: req.user.id,
    }).lean();
    res.json({ data: await integration.decorateAgents(req, data) });
  });
  app.get(['/api/agents/:id', '/api/agents/:id/expanded'], async (req, res) => {
    const agent = await mongoose.models.Agent.findOne({
      id: req.params.id,
      tenantId: req.user.tenantId,
      author: req.user.id,
    }).lean();
    if (!agent) return res.status(404).json({ error: 'FIXTURE_AGENT_NOT_FOUND' });
    res.json((await integration.decorateAgents(req, [agent]))[0]);
  });
  app.get('/api/models', (_req, res) => {
    res.json({
      WorkbenchFixture: ['fixture-data-agent', 'fixture-report-agent', 'fixture-input-extractor'],
    });
  });
  app.get('/api/fixture-info', (_req, res) => {
    if (!evidence) return res.status(503).json({ status: 'PREPARING' });
    res.json({
      status: 'READY',
      userId: actor.userId,
      assistantId: evidence.assistantId,
      workflowId: evidence.workflowId,
      published: evidence.published,
      draftRevision: evidence.draftRevision,
      files: evidence.files.map(({ fileId, filename }) => ({ fileId, filename })),
      v2: evidence.v2,
    });
  });
  apiPort = await listen(createServer(app));
  const api = async (route, method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${apiPort}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const result = await response.json();
    assert(response.ok, `${method} ${route}: ${response.status} ${JSON.stringify(result)}`);
    return result;
  };
  evidence = await tenantStorage.run(actor, async () => {
    const assistantId = `agent_workbench_fixture_${randomUUID().slice(0, 8)}`;
    const assistant = await mongoose.models.Agent.create({
      id: assistantId,
      tenantId: actor.tenantId,
      author: actor.userId,
      sourceType: 'TENANT_MANAGED',
      name: '工作台完整闭环 fixture',
      provider: 'WorkbenchFixture',
      model: 'fixture-data-agent',
      model_parameters: { model: 'fixture-data-agent', max_tokens: 1024 },
      tools: [],
      workflowRequired: true,
    });
    await mongoose.models.MCPServer.create({
      _id: serverId,
      tenantId: actor.tenantId,
      author: actor.userId,
      serverName: serverConfig.serverName,
      status: 'ACTIVE',
      config: { type: 'streamable-http', url: serverConfig.url },
    });
    for (const config of [...serverConfigs.values()].filter((config) => config !== serverConfig))
      await mongoose.models.MCPServer.create({
        _id: config.dbId,
        tenantId: actor.tenantId,
        author: actor.userId,
        serverName: config.serverName,
        status: 'ACTIVE',
        config: { type: 'streamable-http', url: config.url },
      });
    const toolCatalog = await api('/api/workflows/tool-catalog');
    const word = toolCatalog.tools.find(
      (tool) => tool.ref.source === 'builtin' && tool.ref.operation === 'word.generate',
    );
    assert.equal(word?.dependency.status, 'READY', word?.dependency.reason);
    const mcpRef = (operation) => ({
      source: 'mcp',
      resourceId: serverConfig.serverName,
      operation,
    });
    const modelConfig = (model) => ({
      provider: 'WorkbenchFixture',
      model,
      model_parameters: { useResponsesApi: false, max_tokens: 1024 },
    });
    const reportSchema = {
      type: 'object',
      properties: {
        title: { type: 'string' },
        sections: { type: 'array', items: { type: 'object' } },
      },
      required: ['title', 'sections'],
      additionalProperties: false,
    };
    const childDefinition = {
      schemaVersion: 1,
      nodes: [
        {
          id: 'start',
          type: 'start',
          name: '子流程输入契约',
          inputs: {},
          config: {
            fields: [
              { name: 'city', label: '地区', type: 'string', required: true },
              { name: 'period', label: '期间', type: 'string', required: true },
            ],
          },
        },
        {
          id: 'query',
          type: 'tool',
          name: '获权业务 MCP',
          inputs: {
            city: { kind: 'input', path: 'city' },
            period: { kind: 'input', path: 'period' },
          },
          config: { tool: mcpRef('read_fixture') },
        },
        {
          id: 'rules',
          type: 'python',
          name: '固定规则计算',
          inputs: { records: { kind: 'node', nodeId: 'query', path: 'structuredContent' } },
          config: {
            code: 'import json\nr = inputs["records"]\nprint(json.dumps({"sum": sum(r["values"]), "count": len(r["values"]), "city": r["city"], "period": r["period"], "evidenceId": r["evidenceId"]}))',
            outputSchema: {
              type: 'object',
              properties: {
                sum: { type: 'number' },
                count: { type: 'number' },
                city: { type: 'string' },
                period: { type: 'string' },
                evidenceId: { type: 'string' },
              },
              required: ['sum', 'evidenceId', 'city', 'period'],
            },
            timeoutMs: 30000,
          },
        },
        {
          id: 'output',
          type: 'output',
          name: '已授权计算结果',
          inputs: { text: { kind: 'node', nodeId: 'rules', path: '' } },
          config: {},
        },
      ],
      edges: [
        { source: 'start', target: 'query' },
        { source: 'query', target: 'rules' },
        { source: 'rules', target: 'output' },
      ],
    };
    const childDraft = (
      await api('/api/workflows', 'POST', {
        name: '获权数据与计算子流程',
        definition: childDefinition,
      })
    ).workflow;
    const childVersion = (
      await api(`/api/workflows/${childDraft.workflowId}/publish`, 'POST', {
        expectedRevision: childDraft.revision,
      })
    ).version;
    const documentDefinition = {
      schemaVersion: 1,
      nodes: [
        {
          id: 'start',
          type: 'start',
          name: '文档子流程输入契约',
          inputs: {},
          config: {
            fields: [
              { name: 'title', type: 'string', required: true },
              { name: 'sections', type: 'array', required: true },
              { name: 'format', type: 'string', required: false, defaultValue: 'docx+pdf' },
              {
                name: 'filename',
                type: 'string',
                required: false,
                defaultValue: 'workbench-fixture.docx',
              },
            ],
          },
        },
        {
          id: 'generate',
          type: 'tool',
          name: '真实 Word 与 PDF',
          config: { tool: word.ref },
          inputs: {
            title: { kind: 'input', path: 'title' },
            sections: { kind: 'input', path: 'sections' },
            format: { kind: 'input', path: 'format' },
            filename: { kind: 'input', path: 'filename' },
          },
        },
        {
          id: 'output',
          type: 'output',
          name: '受控文件产物',
          config: {},
          inputs: { text: { kind: 'node', nodeId: 'generate', path: 'artifacts' } },
        },
      ],
      edges: [
        { source: 'start', target: 'generate' },
        { source: 'generate', target: 'output' },
      ],
    };
    const documentDraft = (
      await api('/api/workflows', 'POST', {
        name: '受控文档生成子流程',
        definition: documentDefinition,
      })
    ).workflow;
    const documentVersion = (
      await api(`/api/workflows/${documentDraft.workflowId}/publish`, 'POST', {
        expectedRevision: documentDraft.revision,
      })
    ).version;
    const definition = {
      schemaVersion: 1,
      nodes: [
        {
          id: 'start',
          type: 'start',
          name: '地区与期间',
          inputs: {},
          config: {
            fields: [
              { name: 'city', label: '地区', type: 'string', required: true },
              { name: 'period', label: '期间', type: 'string', required: true },
            ],
          },
        },
        {
          id: 'extract',
          type: 'llm',
          name: '结构化参数提取',
          inputs: {
            city: { kind: 'input', path: 'city' },
            period: { kind: 'input', path: 'period' },
          },
          config: {
            prompt:
              'EXTRACT_FIXTURE: Return only the provided city {{city}} and period {{period}} as the declared JSON.',
            model: modelConfig('fixture-input-extractor'),
            promptRole: 'parameter_extraction',
            outputSchema: {
              type: 'object',
              properties: { city: { type: 'string' }, period: { type: 'string' } },
              required: ['city', 'period'],
              additionalProperties: false,
            },
          },
        },
        {
          id: 'data_subworkflow',
          type: 'subworkflow',
          name: '获权数据与计算子流程',
          inputs: {
            city: { kind: 'node', nodeId: 'extract', path: 'data.city' },
            period: { kind: 'node', nodeId: 'extract', path: 'data.period' },
          },
          config: {
            workflowId: childVersion.workflowId,
            versionId: childVersion.versionId,
            digest: childVersion.digest,
          },
        },
        {
          id: 'data_agent',
          type: 'agent',
          name: '数据核对智能体',
          inputs: { data: { kind: 'node', nodeId: 'data_subworkflow', path: '' } },
          config: {
            prompt:
              'FIXED_DATA_AGENT: use the scoped verification tool for {{data}}, then return the validated JSON analysis.',
            model: modelConfig('fixture-data-agent'),
            tools: [mcpRef('verify_fixture')],
            knowledgeBaseIds: [],
            maxIterations: 4,
            maxToolCalls: 2,
            timeoutMs: 30000,
            outputSchema: {
              type: 'object',
              properties: {
                total: { type: 'number' },
                city: { type: 'string' },
                period: { type: 'string' },
                evidenceId: { type: 'string' },
                analysis: { type: 'string' },
              },
              required: ['total', 'city', 'period', 'evidenceId', 'analysis'],
              additionalProperties: false,
            },
          },
        },
        {
          id: 'report_agent',
          type: 'agent',
          name: '报告组织智能体',
          inputs: { analysis: { kind: 'node', nodeId: 'data_agent', path: 'data' } },
          config: {
            prompt:
              'PUBLISHED_REPORT_ORIGINAL: organize a report from {{analysis}}. Preserve the evidence ID. You have no business tools.',
            model: modelConfig('fixture-report-agent'),
            promptRole: 'report',
            tools: [],
            knowledgeBaseIds: [],
            maxIterations: 2,
            maxToolCalls: 0,
            timeoutMs: 30000,
            outputSchema: reportSchema,
          },
        },
        {
          id: 'documents',
          type: 'subworkflow',
          name: '受控文档生成子流程',
          inputs: {
            title: { kind: 'node', nodeId: 'report_agent', path: 'data.title' },
            sections: { kind: 'node', nodeId: 'report_agent', path: 'data.sections' },
            format: { kind: 'literal', value: 'docx+pdf' },
            filename: { kind: 'literal', value: 'workbench-fixture.docx' },
          },
          config: {
            workflowId: documentVersion.workflowId,
            versionId: documentVersion.versionId,
            digest: documentVersion.digest,
          },
        },
        {
          id: 'output',
          type: 'output',
          name: '消息与文件交付',
          inputs: {
            text: { kind: 'node', nodeId: 'report_agent', path: 'text' },
            files: { kind: 'node', nodeId: 'documents', path: '' },
          },
          config: {},
        },
      ],
      edges: [
        ['start', 'extract'],
        ['extract', 'data_subworkflow'],
        ['data_subworkflow', 'data_agent'],
        ['data_agent', 'report_agent'],
        ['report_agent', 'documents'],
        ['documents', 'output'],
      ].map(([source, target]) => ({ source, target })),
    };
    const saved = (await api('/api/workflows', 'POST', { name: assistant.name, definition }))
      .workflow;
    const workbenchRoute = `/api/workflows/agents/${assistantId}/workbench`;
    const initial = (await api(workbenchRoute)).workbench;
    let workbench = (
      await api(workbenchRoute, 'PUT', {
        expectedRevision: initial.revision,
        config: {
          ...initial.config,
          mode: 'workflow',
          greeting: 'GREETING_UI_ONLY',
          prompts: {
            goal: 'FIXED_GOAL_SECTION: Create the authorized fixture report.',
            workflowInstructions:
              'INPUT_SECTION_RULES: Use city and period exactly as supplied. Return only the declared JSON.',
            outputPreferences:
              'REPORT_OUTPUT_STYLE: Produce the report with a title, evidence, table and sections.',
            constraints:
              'FIXED_CONSTRAINT_SECTION: Use only published authorized tools and fixed data; retain evidence IDs.',
          },
          promptBindings: {
            goalNodeIds: ['extract', 'data_agent', 'report_agent'],
            inputNodeIds: ['extract'],
            outputNodeIds: ['report_agent'],
            constraintNodeIds: ['extract', 'data_agent', 'report_agent'],
          },
          workflow: { kind: 'draft', workflowId: saved.workflowId, revision: saved.revision },
        },
      })
    ).workbench;
    const paused = await api(`${workbenchRoute}/debug`, 'POST', {
      expectedRevision: workbench.revision,
      text: 'Fixture business report',
      input: { city },
    });
    const conversationId = paused.conversationId;
    assert.equal(paused.status, 'WAITING_INPUT', paused.errorCode);
    assert.deepEqual(paused.waiting.fields, ['period']);
    assert.equal(counters.documents, 0);
    const debug = await api(`${workbenchRoute}/debug`, 'POST', {
      expectedRevision: workbench.revision,
      text: period,
      conversationId,
      resume: { runId: paused.runId, expectedRevision: paused.waiting.revision, input: { period } },
    });
    assert.equal(debug.status, 'SUCCEEDED', debug.errorCode);
    assert.equal(debug.runId, paused.runId);
    assert.equal(debug.files.length, 2);
    assert.equal(counters.documents, 1);
    assert.equal(counters.modelData, 2);
    assert.equal(counters.modelReport, 1);
    assert.equal(counters.modelInput, 1);
    assert.equal(counters.mcpRead, 1);
    assert.equal(counters.mcpVerify, 1);
    for (const file of debug.files) {
      const response = await fetch(`http://127.0.0.1:${apiPort}${file.filepath}`);
      assert.equal(response.status, 200);
      assert.equal((await response.arrayBuffer()).byteLength, file.bytes);
      const denied = await fetch(`http://127.0.0.1:${apiPort}${file.filepath}`, {
        headers: { 'x-fixture-user': 'other' },
      });
      assert.equal(denied.status, 403);
      const attachmentPath = `/api/files/download/${actor.userId}/${file.file_id}`;
      const download = await fetch(`http://127.0.0.1:${apiPort}${attachmentPath}`);
      assert.equal(download.status, 200);
      assert.equal((await download.arrayBuffer()).byteLength, file.bytes);
      const deniedDownload = await fetch(`http://127.0.0.1:${apiPort}${attachmentPath}`, {
        headers: { 'x-fixture-user': 'other' },
      });
      assert.equal(deniedDownload.status, 403);
      if (file.filename.endsWith('.docx')) {
        const previewPath = `/api/files/${file.file_id}/preview`;
        const preview = await api(previewPath);
        assert.equal(preview.status, 'ready');
        assert.equal(preview.textFormat, 'text');
        assert(preview.text.includes(evidenceId));
        const deniedPreview = await fetch(`http://127.0.0.1:${apiPort}${previewPath}`, {
          headers: { 'x-fixture-user': 'other' },
        });
        assert.equal(deniedPreview.status, 403);
      }
    }
    const debugMessage = await mongoose.models.Message.findOne({
      tenantId: actor.tenantId,
      messageId: debug.files[0].message,
    }).lean();
    assert.equal(debugMessage.attachments.length, 2);
    workbench = (
      await api(`${workbenchRoute}/publish`, 'POST', { expectedRevision: workbench.revision })
    ).workbench;
    assert(workbench.published?.versionId);
    const changed = structuredClone(definition);
    changed.nodes.find((node) => node.id === 'report_agent').config.prompt =
      'DRAFT_REPORT_CHANGED: organize {{analysis}}';
    const changedDraft = (
      await api(`/api/workflows/${saved.workflowId}`, 'PATCH', {
        expectedRevision: saved.revision,
        name: assistant.name,
        definition: changed,
      })
    ).workflow;
    workbench = (
      await api(workbenchRoute, 'PUT', {
        expectedRevision: workbench.revision,
        config: {
          ...workbench.config,
          workflow: {
            kind: 'draft',
            workflowId: saved.workflowId,
            revision: changedDraft.revision,
          },
        },
      })
    ).workbench;
    assert.notEqual(workbench.revision, workbench.published.revision);
    require('module-alias')({ base: `${root}/api` });
    const AgentClient = require('../../api/server/controllers/agents/client.js');
    logStores = require('../../api/cache/getLogStores.js');
    const chatConversationId = randomUUID();
    let parentMessageId = '00000000-0000-0000-0000-000000000000';
    const chatResults = [];
    for (const text of ['Generate a fixture business report', city, period]) {
      const responseMessageId = randomUUID();
      const req = {
        user: { ...user },
        config: appConfig,
        body: {
          text,
          messageId: randomUUID(),
          responseMessageId,
          conversationId: chatConversationId,
          parentMessageId,
          agent_id: assistantId,
        },
        generationPersistenceContext: { userId: actor.userId, tenantId: actor.tenantId },
      };
      const artifacts = [];
      const client = await integration.attach({
        req,
        agent: assistant.toObject(),
        principal: { appConfig, credentialSource: 'LEGACY_REQUEST' },
        signal: AbortSignal.timeout(180000),
        artifactPromises: artifacts,
        createClient: () => {
          const value = new AgentClient({
            req,
            res: {},
            sender: assistant.name,
            agent: assistant.toObject(),
            agentConfigs: new Map(),
            contentParts: [],
            collectedUsage: [],
            artifactPromises: artifacts,
            endpoint: 'agents',
          });
          value.chatCompletion = async () => {
            counters.legacy++;
            throw new Error('Legacy graph must not dispatch');
          };
          return value;
        },
      });
      assert(client);
      const response = await client.sendMessage(text, {
        user: actor.userId,
        conversationId: chatConversationId,
        responseMessageId,
        parentMessageId,
        abortController: new AbortController(),
      });
      await response.databasePromise;
      chatResults.push(response);
      parentMessageId = response.messageId;
    }
    assert.deepEqual(
      chatResults.map((result) => result.metadata.workflowRun.status),
      ['WAITING_INPUT', 'WAITING_INPUT', 'SUCCEEDED'],
    );
    const final = chatResults.at(-1);
    assert(final.content[0].text.includes('PUBLISHED_REPORT_ORIGINAL'));
    assert(!final.content[0].text.includes('DRAFT_REPORT_CHANGED'));
    const savedChat = await mongoose.models.Message.findOne({
      tenantId: actor.tenantId,
      user: actor.userId,
      messageId: final.messageId,
    }).lean();
    assert.equal(savedChat.attachments.length, 2);
    assert.equal(counters.documents, 2);
    assert.equal(counters.legacy, 0);
    assert.equal(counters.mcpRead, 2);
    assert.equal(counters.mcpVerify, 2);
    const files = await mongoose.models.File.find({
      tenantId: actor.tenantId,
      user: actor.userId,
    }).lean();
    assert.equal(files.length, 4);
    const fileEvidence = [];
    for (const file of files) {
      const filename = path.join(privateDirectory, path.basename(file.filepath));
      const bytes = await readFile(filename);
      const delivery = await mongoose.models.Message.findOne({
        tenantId: actor.tenantId,
        user: actor.userId,
        messageId: file.messageId,
      }).lean();
      assert(
        delivery,
        'Child artifact must belong to a real root response message, never its internal deduplication hash',
      );
      assert(delivery.attachments.some((attachment) => attachment.file_id === file.file_id));
      assert.equal(bytes.length, file.bytes);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), file.metadata.sandbox.sha256);
      if (file.filename.endsWith('.docx')) {
        const xml = await (await JSZip.loadAsync(bytes)).file('word/document.xml').async('string');
        assert(xml.includes(evidenceId));
        assert(xml.includes('PUBLISHED_REPORT_ORIGINAL'));
      } else {
        assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
        const text = execFileSync('/usr/bin/pdftotext', [filename, '-'], {
          encoding: 'utf8',
          maxBuffer: 1024 * 1024,
        });
        assert(text.includes(evidenceId));
        assert(text.includes('PUBLISHED_REPORT_ORIGINAL'));
      }
      fileEvidence.push({
        fileId: file.file_id,
        filename: file.filename,
        bytes: file.bytes,
        sha256: file.metadata.sandbox.sha256,
        privatePath: filename,
        preview: file.text?.slice(0, 1000),
      });
    }
    const runs = await mongoose.models.WorkflowRun.find({
      tenantId: actor.tenantId,
      userId: actor.userId,
    }).lean();
    assert.equal(runs.length, 6);
    assert(runs.every((run) => run.status === 'SUCCEEDED'));
    assert.equal(runs.filter((run) => run.parentRunId).length, 4);
    const steps = await mongoose.models.WorkflowNode.find({
      tenantId: actor.tenantId,
      userId: actor.userId,
    }).lean();
    return {
      checkedAt: new Date().toISOString(),
      testClass:
        'isolated real HTTP routes + real MCP SDK HTTP + real existing gVisor Python and builtin Word/PDF + controlled OpenAI HTTP + real FileSchema/Message persistence; authentication and authorization are fixture boundaries, not real model or business UAT',
      actor,
      assistantId,
      workflowId: saved.workflowId,
      childWorkflowId: childVersion.workflowId,
      childVersionId: childVersion.versionId,
      documentWorkflowId: documentVersion.workflowId,
      documentVersionId: documentVersion.versionId,
      published: workbench.published,
      draftRevision: workbench.revision,
      debug: {
        runId: debug.runId,
        versionId: debug.versionId,
        waitingRevision: paused.waiting.revision,
        files: debug.files.map((file) => file.file_id),
      },
      chat: {
        runId: final.metadata.workflowRun.runId,
        versionId: final.metadata.workflowRun.versionId,
        statuses: chatResults.map((result) => result.metadata.workflowRun.status),
        attachments: savedChat.attachments.map((file) => file.file_id),
        persistedMessages: await mongoose.models.Message.countDocuments({
          tenantId: actor.tenantId,
          conversationId: chatConversationId,
        }),
      },
      counters: { ...counters },
      modelRequests: structuredClone(modelRequests),
      files: fileEvidence,
      steps: steps.map((node) => ({
        runId: node.runId,
        nodeId: node.nodeId,
        nodeType: node.nodeType,
        status: node.status,
      })),
      runs: runs.map((run) => ({
        runId: run.runId,
        rootRunId: run.rootRunId,
        parentRunId: run.parentRunId,
        parentNodeId: run.parentNodeId,
        workflowId: run.workflowId,
        versionId: run.versionId,
        status: run.status,
      })),
      sandbox: { imageId: health.imageId, isolation: health.isolation, profile: health.profile },
      proxyConfigured: proxyState,
      outputDirectory,
    };
  });
  if (v2)
    evidence.v2 = await runV2Scenarios({
      api,
      fixture: v2,
      apiPort,
      root,
      writeFile,
      mongoose,
      tenantStorage,
      actor,
    });
  if (process.argv.includes('--serve')) {
    await writeFile(
      path.join(outputDirectory, 'fixture.json'),
      JSON.stringify(
        {
          apiPort,
          pid: process.pid,
          assistantId: evidence.assistantId,
          workflowId: evidence.workflowId,
          childWorkflowId: evidence.childWorkflowId,
          childVersionId: evidence.childVersionId,
          documentWorkflowId: evidence.documentWorkflowId,
          documentVersionId: evidence.documentVersionId,
          workbench: `/api/workflows/agents/${evidence.assistantId}/workbench`,
          userId: actor.userId,
          published: evidence.published,
          draftRevision: evidence.draftRevision,
        },
        null,
        2,
      ),
    );
    console.log(
      JSON.stringify({
        status: 'fixture-ready',
        apiPort,
        pid: process.pid,
        metadata: path.join(outputDirectory, 'fixture.json'),
      }),
    );
    await new Promise((resolve) => {
      process.once('SIGTERM', resolve);
      process.once('SIGINT', resolve);
    });
    evidence.servedSession = {
      finalCounters: { ...counters },
      additionalDocumentNodes: counters.documents - evidence.counters.documents,
      finalPrivateFiles: await tenantStorage.run(actor, () =>
        mongoose.models.File.countDocuments({ tenantId: actor.tenantId, user: actor.userId }),
      ),
    };
  }
} finally {
  await mcpClient.close().catch(() => undefined);
  await mcp.close().catch(() => undefined);
  if (logStores) await logStores.shutdown();
  await mongoose.disconnect();
  const mongoPort = database?.instanceInfo?.port;
  if (database) await database.stop();
  const released = [];
  for (const server of servers.reverse()) {
    const port = server.address()?.port;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    if (port) released.push(port);
  }
  if (mongoPort) released.push(mongoPort);
  for (const port of released) {
    const probe = createServer();
    await new Promise((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', resolve);
    });
    await new Promise((resolve) => probe.close(resolve));
  }
  if (evidence)
    evidence.cleanup = {
      portsReleased: released,
      sandboxJobsClosedByAdapter: true,
      userServicesUntouched: true,
    };
}
assert(evidence);
await mkdir(path.join(root, 'docs/evidence'), { recursive: true });
await writeFile(
  path.join(
    root,
    process.argv.includes('--v2')
      ? 'docs/evidence/LoreHelm_v2_smoke_20261030.json'
      : 'docs/evidence/LoreHelm_workbench_smoke_20261030.json',
  ),
  JSON.stringify(evidence, null, 2) + '\n',
);
console.log(
  JSON.stringify({
    status: 'SUCCEEDED',
    counters,
    evidence: process.argv.includes('--v2')
      ? 'docs/evidence/LoreHelm_v2_smoke_20261030.json'
      : 'docs/evidence/LoreHelm_workbench_smoke_20261030.json',
    files: evidence.files.map((file) => ({ filename: file.filename, bytes: file.bytes })),
    cleanup: evidence.cleanup,
  }),
);
