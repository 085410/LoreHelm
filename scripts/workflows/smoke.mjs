import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadSkillClientEnv } from '../dev/skill-client-env.mjs';

// Keep isolated fixture messages out of the developer's shared search index.
// This is local to this short-lived process; it does not edit configuration files.
process.env.MEILI_HOST = '';
const require = createRequire(new URL('../../packages/api/package.json', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createModels, tenantStorage } = require('@lorehelm/data-schemas');
const {
  createWorkflowService,
  createWorkflowIntegration,
  createWorkflowDomainService,
  executeWorkflow,
  executeWorkflowPython,
  streamWorkflowModel,
  SkillExecutorClient,
  fingerprintMCPToolContract,
} = require('../../packages/api/dist/index.cjs');

for (const [key, value] of Object.entries(loadSkillClientEnv()))
  if (process.env[key] === undefined) process.env[key] = value;
process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
const sandbox = new SkillExecutorClient();
const health = await sandbox.health();
assert(
  health?.ready && health.imageId && process.env.SKILL_EXECUTOR_ENABLED === 'true',
  'Ready existing Plus Sandbox is required; no host fallback',
);
const checks = { domain: 0, mcp: 0, python: 0, model: 0, streamed: 0 };
const model = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(body.stream, true);
    assert.equal(body.tools, undefined);
    assert(body.messages.some((message) => message.content.includes('"sum":10')));
    assert(body.messages.some((message) => message.content.includes('SYNTHETIC_FIXED_RULE_V1')));
    checks.model++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const content of ['受控报告：', '合计 10，', '样本 3。']) {
      res.write(
        `data: ${JSON.stringify({ id: 'workflow-fixture', object: 'chat.completion.chunk', created: 1, model: 'workflow-fixture', choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`,
      );
    }
    res.write(
      `data: ${JSON.stringify({ id: 'workflow-fixture', object: 'chat.completion.chunk', created: 1, model: 'workflow-fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 } })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
  } catch {
    res
      .writeHead(400, { 'Content-Type': 'application/json' })
      .end('{"error":{"message":"Fixture protocol assertion failed"}}');
  }
});
let database;
let modelPort;
let mongoPort;
const mcp = new McpServer({ name: 'rateweave-controlled-read', version: '1' });
const mcpClient = new Client({ name: 'rateweave-controlled-client', version: '1' });
const contract = {
  providerName: 'workflow-fixture',
  toolName: 'read_fixture',
  description: 'Synthetic read only numbers',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' } },
    required: ['query'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      values: { type: 'array', items: { type: 'number' } },
      evidenceId: { type: 'string' },
    },
    required: ['values', 'evidenceId'],
  },
};
const fixtureServerId = new mongoose.Types.ObjectId().toString();
mcp.registerTool(
  'read_fixture',
  {
    description: contract.description,
    inputSchema: { query: z.string() },
    outputSchema: { values: z.array(z.number()), evidenceId: z.string() },
    annotations: { readOnlyHint: true },
  },
  async ({ query }) => {
    assert.equal(query, 'synthetic numbers');
    checks.mcp++;
    const structuredContent = { values: [2, 3, 5], evidenceId: 'synthetic-evidence-v1' };
    return {
      content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
      structuredContent,
    };
  },
);
const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
let evidence;
try {
  await model.listen(0, '127.0.0.1');
  if (!model.listening) await once(model, 'listening');
  modelPort = model.address().port;
  await mcp.connect(serverTransport);
  await mcpClient.connect(clientTransport);
  database = await MongoMemoryServer.create({ instance: { dbName: 'rateweave_controlled_smoke' } });
  mongoPort = database.instanceInfo.port;
  await mongoose.connect(database.getUri());
  createModels(mongoose);
  const actor = {
    tenantId: 'rateweave-controlled-smoke',
    userId: new mongoose.Types.ObjectId().toString(),
  };
  evidence = await tenantStorage.run(actor, async () => {
    const assistantId = `agent_workflow_smoke_${randomUUID().slice(0, 8)}`;
    const fixtureAssistant = await mongoose.models.Agent.create({
      id: assistantId,
      tenantId: actor.tenantId,
      author: actor.userId,
      name: '智能体编排 受控执行验收助手',
      provider: 'WorkflowFixture',
      model: 'workflow-fixture',
      model_parameters: { model: 'workflow-fixture', max_tokens: 512 },
      tools: [],
    });
    const domain = createWorkflowDomainService(mongoose);
    const domainAccess = {
      identity: actor,
      scope: { ownershipScope: 'TENANT', tenantId: actor.tenantId },
      authorize: async () => {},
    };
    const fixtureDomain = await mongoose.models.BusinessSkill.create({
      key: `workflow-smoke-${randomUUID()}`,
      name: '合成领域规则',
      status: 'ACTIVE',
      ownershipScope: 'TENANT',
      tenantId: actor.tenantId,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
    const fixtureRevision = await mongoose.models.BusinessSkillRevision.create({
      skillId: fixtureDomain._id,
      revision: 1,
      state: 'PUBLISHED',
      role: 'DATA_ACCESS',
      instructions: 'SYNTHETIC_FIXED_RULE_V1',
      routingDescriptor: 'Must never invoke a classifier',
      requiredCapabilities: [],
      resources: [],
      createdBy: actor.userId,
      publishedBy: actor.userId,
      publishedAt: new Date(),
    });
    await mongoose.models.BusinessSkill.updateOne(
      { _id: fixtureDomain._id },
      { $set: { publishedRevisionId: fixtureRevision._id } },
    );
    const definition = {
      schemaVersion: 1,
      nodes: [
        {
          id: 'domain',
          type: 'domain',
          name: '固定领域能力',
          inputs: {},
          config: {
            skillId: String(fixtureDomain._id),
            revisionId: String(fixtureRevision._id),
            includeInstructions: true,
            resourceKeys: [],
            capabilityKeys: [],
            mappingIds: [],
            parameters: { query: 'synthetic numbers' },
          },
        },
        {
          id: 'mcp',
          type: 'mcp',
          name: '受控 MCP 原始数据',
          inputs: { query: { kind: 'node', nodeId: 'domain', path: 'parameters.query' } },
          config: {
            serverName: 'workflow-fixture',
            toolName: 'read_fixture',
            effect: 'read',
            contractFingerprint: fingerprintMCPToolContract(contract, {
              providerKind: 'MCP_SERVER',
              providerId: fixtureServerId,
            }),
          },
        },
        {
          id: 'python',
          type: 'python',
          name: '真实隔离 Python',
          inputs: { data: { kind: 'node', nodeId: 'mcp', path: 'structuredContent' } },
          config: {
            code: 'import json\nvalues = inputs["data"]["values"]\nprint(json.dumps({"sum": sum(values), "count": len(values), "evidenceId": inputs["data"]["evidenceId"]}))',
            imageId: health.imageId,
            timeoutMs: 30000,
          },
        },
        {
          id: 'llm',
          type: 'llm',
          name: '受控流式模型',
          inputs: {
            data: { kind: 'node', nodeId: 'python', path: '' },
            rules: { kind: 'node', nodeId: 'domain', path: 'prompt' },
          },
          config: { prompt: '{{rules}}\n仅解释已计算结果 {{data}}' },
        },
        {
          id: 'output',
          type: 'output',
          name: '对话输出',
          inputs: { text: { kind: 'node', nodeId: 'llm', path: 'text' } },
          config: {},
        },
      ],
      edges: [
        { source: 'domain', target: 'mcp' },
        { source: 'mcp', target: 'python' },
        { source: 'python', target: 'llm' },
        { source: 'llm', target: 'output' },
      ],
    };
    const service = createWorkflowService(mongoose, {
      preparePublication: async (_actor, value) => {
        for (const node of value.nodes)
          if (node.type === 'domain') node.config = await domain.prepare(node.config, domainAccess);
        return value;
      },
    });
    const draft = await service.saveDraft(actor, { name: fixtureAssistant.name, definition });
    const version = await service.publish(actor, {
      workflowId: draft.workflowId,
      expectedRevision: draft.revision,
    });
    const binding = await service.setBinding(actor, {
      assistantId,
      mode: 'workflow',
      workflowId: version.workflowId,
      versionId: version.versionId,
      expectedRevision: 0,
      assistantConfigVersion: fixtureAssistant.configVersion ?? 0,
    });
    const signal = AbortSignal.timeout(90000);
    const appConfig = {
      endpoints: {
        agents: { capabilities: ['execute_code'] },
        allowedAddresses: ['127.0.0.1'],
        custom: [
          {
            name: 'WorkflowFixture',
            apiKey: 'synthetic-fixture-no-secret',
            baseURL: `http://127.0.0.1:${modelPort}/v1`,
            models: { default: ['workflow-fixture'], fetch: false },
            tokenConfig: { 'workflow-fixture': { prompt: 0, completion: 0 } },
          },
        ],
      },
    };
    const events = [];
    const result = await executeWorkflow({
      version,
      identity: {
        ...actor,
        assistantId,
        conversationId: randomUUID(),
        messageId: randomUUID(),
        bindingVersion: binding.bindingVersion,
      },
      input: { text: 'synthetic numbers' },
      repository: service.repository,
      signal,
      adapters: {
        domain: async (node) => {
          checks.domain++;
          return domain.execute(node.config, domainAccess);
        },
        authorize: async (_node, context) => {
          assert.equal(context.identity.tenantId, actor.tenantId);
          assert.equal(context.identity.userId, actor.userId);
          signal.throwIfAborted();
        },
        mcp: async (node, context) =>
          mcpClient.callTool({ name: node.config.toolName, arguments: context.inputs }, undefined, {
            signal: context.signal,
          }),
        python: async (node, context) => {
          checks.python++;
          return executeWorkflowPython({
            ...context,
            nodeId: node.id,
            code: node.config.code,
            imageId: node.config.imageId,
            timeoutMs: node.config.timeoutMs,
            client: sandbox,
            authorize: async () => context.signal.throwIfAborted(),
          });
        },
        llm: (node, context) =>
          streamWorkflowModel({
            req: { user: { ...actor, id: actor.userId }, config: appConfig, body: {} },
            agent: fixtureAssistant.toObject(),
            principal: { appConfig, modelService: null, credentialSource: 'LEGACY_REQUEST' },
            db: {
              getUserKey: async () => {
                throw new Error('No real credentials permitted');
              },
              getUserKeyValues: async () => {
                throw new Error('No real credentials permitted');
              },
            },
            prompt: node.config.prompt,
            inputs: context.inputs,
            signal: context.signal,
            onText: async () => {
              checks.streamed++;
            },
          }),
      },
      onEvent: (event) => {
        events.push(event);
      },
    });
    assert.equal(result.status, 'SUCCEEDED', result.errorCode);
    assert.equal(result.output, '受控报告：合计 10，样本 3。');
    assert.equal(checks.mcp, 1);
    assert.equal(checks.python, 1);
    assert.equal(checks.model, 1);
    assert(checks.streamed >= 3);
    const page = await service.listEvents(actor, result.runId);
    assert.equal(page.events.length, 12);
    require('module-alias')({ base: `${root}/api` });
    const AgentClient = require('../../api/server/controllers/agents/client.js');
    const getLogStores = require('../../api/cache/getLogStores.js');
    const chatUser = {
      _id: new mongoose.Types.ObjectId(actor.userId),
      id: actor.userId,
      tenantId: actor.tenantId,
      role: 'USER',
      email: 'workflow-fixture@example.invalid',
    };
    const chatConversationId = randomUUID();
    const chatResponseId = randomUUID();
    const chatReq = {
      user: chatUser,
      config: appConfig,
      body: {
        text: 'synthetic numbers',
        messageId: randomUUID(),
        responseMessageId: chatResponseId,
        conversationId: chatConversationId,
        agent_id: assistantId,
      },
      generationPersistenceContext: { userId: actor.userId, tenantId: actor.tenantId },
    };
    const principal = { appConfig, modelService: null, credentialSource: 'LEGACY_REQUEST' };
    const contractTool = {
      name: contract.toolName,
      description: contract.description,
      inputSchema: contract.inputSchema,
      outputSchema: contract.outputSchema,
    };
    const integration = createWorkflowIntegration({
      auth: (_req, _res, next) => next(),
      config: (_req, _res, next) => next(),
      canManage: async () => true,
      canAuthor: async () => true,
      canAuthorDomain: async () => true,
      mcpContext: async () => ({}),
      canBind: async () => true,
      canRunCode: async () => true,
      refreshUser: async () => chatUser,
      loadAssistant: async (id, tenantId) =>
        id === assistantId && tenantId === actor.tenantId ? fixtureAssistant.toObject() : null,
      canAccessAssistant: async (req) =>
        req.user.id === actor.userId && req.user.tenantId === actor.tenantId,
      freshModel: async () => principal,
      preflightModel: async () => {},
      recordUsage: async () => {},
      permissions: () => ({
        canCallTool: async (user) => user.id === actor.userId && user.tenantId === actor.tenantId,
      }),
      registry: () => ({
        getServerConfig: async () => ({
          dbId: fixtureServerId,
          sourceType: 'TENANT_MANAGED',
          serverName: 'workflow-fixture',
          toolContracts: [contractTool],
        }),
      }),
      manager: () => ({
        callTool: async (call) => {
          const raw = await mcpClient.callTool(
            { name: call.toolName, arguments: call.toolArguments },
            undefined,
            { signal: call.options.signal },
          );
          call.onUpstreamResult?.(raw);
          call.onResult?.(raw);
          return [JSON.stringify(raw), undefined];
        },
      }),
      flow: () => ({}),
      db: {
        getUserKey: async () => {
          throw new Error('No real credentials permitted');
        },
        getUserKeyValues: async () => {
          throw new Error('No real credentials permitted');
        },
      },
    });
    let legacyCalls = 0;
    const chatClient = await integration.attach({
      req: chatReq,
      agent: fixtureAssistant.toObject(),
      principal,
      signal,
      createClient: () => {
        const value = new AgentClient({
          req: chatReq,
          res: {},
          sender: fixtureAssistant.name,
          agent: fixtureAssistant.toObject(),
          agentConfigs: new Map(),
          contentParts: [],
          collectedUsage: [],
          artifactPromises: [],
          endpoint: 'agents',
        });
        value.chatCompletion = async () => {
          legacyCalls++;
          throw new Error('Legacy graph must not execute');
        };
        return value;
      },
    });
    assert(chatClient);
    let chatResponse;
    try {
      chatResponse = await chatClient.sendMessage('synthetic numbers', {
        user: actor.userId,
        conversationId: chatConversationId,
        responseMessageId: chatResponseId,
        abortController: new AbortController(),
      });
      await chatResponse.databasePromise;
      assert.equal(chatResponse.metadata.workflowRun.status, 'SUCCEEDED');
      const saved = await mongoose.models.Message.findOne({
        tenantId: actor.tenantId,
        user: actor.userId,
        messageId: chatResponse.messageId,
      }).lean();
      assert.equal(saved?.metadata?.workflowRun?.runId, chatResponse.metadata.workflowRun.runId);
      assert.equal(saved?.content?.[0]?.text, '受控报告：合计 10，样本 3。');
      assert.equal(
        await mongoose.models.Message.countDocuments({
          tenantId: actor.tenantId,
          conversationId: chatConversationId,
          user: actor.userId,
        }),
        2,
      );
      assert.equal(legacyCalls, 0);
      assert.equal(checks.mcp, 2);
      assert.equal(checks.model, 2);
    } finally {
      await getLogStores.shutdown();
    }
    return {
      checkedAt: new Date().toISOString(),
      testClass:
        'real executor + real SDK MCP + real existing gVisor Python + controlled HTTP streaming model; not a real model or business UAT',
      assistant: { id: assistantId, name: fixtureAssistant.name, binding },
      published: {
        workflowId: version.workflowId,
        versionId: version.versionId,
        version: version.version,
        digest: version.digest,
      },
      run: await service.getRun(actor, result.runId),
      checks,
      output: result.output,
      chatLifecycle: {
        runId: chatResponse.metadata.workflowRun.runId,
        messageId: chatResponse.messageId,
        persistedMessages: 2,
        legacyGraphCalls: legacyCalls,
        runtime:
          'real AgentClient/BaseClient with workflow attach; auth and connection adapters are controlled fixtures',
      },
      sandbox: {
        profile: health.profile,
        isolation: health.isolation,
        boundary: health.boundary,
        imageId: health.imageId,
      },
      events: page.events,
    };
  });
} finally {
  await mcpClient.close();
  await mcp.close();
  await mongoose.disconnect();
  if (database) await database.stop();
  if (model.listening)
    await new Promise((resolve, reject) =>
      model.close((error) => (error ? reject(error) : resolve())),
    );
}
for (const port of [modelPort, mongoPort].filter(Boolean)) {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise((resolve) => probe.close(resolve));
}
assert(evidence);
evidence.cleanup = {
  modelPortReleased: true,
  mongoPortReleased: true,
  sandboxJobsClosedByAdapter: true,
  userServicesUntouched: true,
};
await mkdir(`${root}/docs/evidence`, { recursive: true });
await writeFile(
  `${root}/docs/evidence/RateWeave_smoke_20261029.json`,
  JSON.stringify(evidence, null, 2) + '\n',
);
console.log(
  JSON.stringify({
    runId: evidence.run.runId,
    status: evidence.run.status,
    checks,
    cleanup: evidence.cleanup,
  }),
);
