jest.mock('@langchain/mistralai', () => ({}));
jest.mock('../../src/workflows/model', () => ({ streamWorkflowModel: jest.fn() }));
jest.mock('../../src/mcp/metadata', () => ({
  ...jest.requireActual('../../src/mcp/metadata'),
  readMcpRuntimeToolMetadata: jest.fn(),
}));
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createWorkflowModels, tenantStorage } from '@lorehelm/data-schemas';
import { PermissionBits, createChatflowDefinition } from '@lorehelm/data-provider';
import type { Agent, WorkflowDefinition, WorkflowNode } from '@lorehelm/data-provider';
import type { ModelServiceCredentialBinding } from '@lorehelm/data-schemas';
import type { ServerRequest } from '../../src/types';
import { GenerationJobManager } from '../../src/stream/GenerationJobManager';
import { readMcpRuntimeToolMetadata } from '../../src/mcp/metadata';
import { fingerprintMCPToolContract } from '../../src/businessSkills/fingerprint';
import { streamWorkflowModel } from '../../src/workflows/model';
import { createWorkflowIntegration } from '../../src/workflows/integration';
import { createWorkflowService } from '../../src/workflows/service';
import { WorkflowError } from '../../src/workflows/validation';
import { agentCreateSchema } from '../../src/agents/validation';

const actor = { tenantId: 'integration-tenant', userId: 'fixture-owner' };
const assistantId = 'agent_fixture-assistant';
const fixtureAgent = {
  id: assistantId,
  name: 'Fixture',
  model: 'controlled-model',
  provider: 'openai',
  configVersion: 1,
  tenantId: actor.tenantId,
  author: actor.userId,
  sourceType: 'TENANT_MANAGED',
  workflowRequired: true,
} as Agent;
const principal = { agentId: assistantId, appConfig: {} };
const llmGraph = (): WorkflowDefinition => ({
  schemaVersion: 1,
  nodes: [
    {
      id: 'llm',
      name: 'Controlled model',
      type: 'llm',
      inputs: { text: { kind: 'input', path: 'text' } },
      config: {
        prompt: '{{text}}',
        model: { provider: 'openai', model: 'controlled-model', model_parameters: {} },
      },
    },
    {
      id: 'output',
      name: 'Output',
      type: 'output',
      inputs: { text: { kind: 'node', nodeId: 'llm', path: 'text' } },
      config: {},
    },
  ],
  edges: [{ source: 'llm', target: 'output' }],
});
const tool = {
  name: 'fixture_read',
  description: 'Controlled read only fixture',
  inputSchema: {
    type: 'object' as const,
    properties: { query: { type: 'string' } },
    required: ['query'],
    additionalProperties: false,
  },
};
const server = {
  dbId: 'fixture-server',
  serverName: 'fixture',
  sourceType: 'TENANT_MANAGED',
  type: 'streamable-http',
  url: 'http://127.0.0.1/fixture',
};
let mongo: MongoMemoryServer;
let integration: ReturnType<typeof createWorkflowIntegration>;
let manage = true;
let personalAuthoring = true;
let assistantOwner = true;
let officialAssistant = false;
let workflowRequired = true;
let modelParametersChanged = false;
let assistantAllowed = true;
let toolAllowed = true;
let userActive = true;
let modelChanged = false;
let configChanged = false;
const mcpCall = jest.fn(
  async (input: {
    onResult?: (value: object) => void;
    onUpstreamResult?: (value: object) => void;
    onDispatch?: () => void;
  }) => {
    input.onDispatch?.();
    const raw = {
      content: [{ type: 'text', text: '{"total":5}' }],
      structuredContent: { total: 5 },
    };
    input.onResult?.(raw);
    input.onUpstreamResult?.(raw);
    return {};
  },
);
const access = jest.fn(async () => assistantAllowed);
const deps = {
  auth: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  config: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  canManage: async () => manage,
  canAuthor: async () => personalAuthoring,
  canAuthorDomain: async () => manage,
  canRunCode: async () => false,
  loadAssistant: async (id: string, tenantId: string) =>
    id === assistantId && tenantId === actor.tenantId
      ? {
          ...fixtureAgent,
          tenantId: actor.tenantId,
          author: assistantOwner ? actor.userId : 'other-owner',
          workflowRequired,
          model_parameters: modelParametersChanged ? { temperature: 0.5 } : undefined,
          sourceType: officialAssistant ? 'PLATFORM_MANAGED' : 'TENANT_MANAGED',
          model: modelChanged ? 'changed-model' : fixtureAgent.model,
          configVersion: configChanged ? 2 : 1,
        }
      : null,
  canAccessAssistant: access,
  refreshUser: async (req: ServerRequest) => {
    return userActive ? req.user! : null;
  },
  freshModel: async () => principal,
  resolveModelBinding: async (): Promise<ModelServiceCredentialBinding | undefined> => undefined,
  preflightModel: jest.fn(async () => undefined),
  recordUsage: jest.fn(async () => undefined),
  permissions: () => ({ canCallTool: async () => toolAllowed }),
  mcpContext: jest.fn(async (_req: ServerRequest, _serverName: string) => ({})),
  registry: () => ({ getServerConfig: async () => server }),
  manager: () => ({ callTool: mcpCall }),
  flow: () => ({}),
  db: {},
};
function app(identity = actor, contextTenant = identity.tenantId) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, {
      user: { id: identity.userId, tenantId: identity.tenantId, role: 'USER' },
      config: {},
    });
    tenantStorage.run({ tenantId: contextTenant, userId: identity.userId }, next);
  });
  app.use('/api/workflows', integration.router);
  return app;
}
function chatRequest(text = 'Controlled question'): ServerRequest {
  return {
    user: { id: actor.userId, tenantId: actor.tenantId, role: 'USER' },
    body: { text, messageId: randomUUID(), userId: 'forged-user', tenantId: 'forged-tenant' },
    config: {},
    _resumableStreamId: 'controlled-job',
  } as ServerRequest;
}
async function bound(definition = llmGraph(), expectedBindingVersion = 0) {
  const api = request(app());
  const draft = (
    await api
      .post('/api/workflows')
      .send({ name: 'Controlled assistant workflow', definition })
      .expect(201)
  ).body.workflow;
  const version = (
    await api
      .post(`/api/workflows/${draft.workflowId}/publish`)
      .send({ expectedRevision: draft.revision })
      .expect(200)
  ).body.version;
  await api
    .post(`/api/workflows/agents/${assistantId}/binding`)
    .send({
      mode: 'workflow',
      workflowId: draft.workflowId,
      versionId: version.versionId,
      expectedBindingVersion,
    })
    .expect(200);
  const path = `/api/workflows/agents/${assistantId}/workbench`;
  const initial = (await api.get(path).expect(200)).body.workbench;
  const saved = (
    await api
      .put(path)
      .send({
        expectedRevision: initial.revision,
        config: {
          ...initial.config,
          promptBindings: {
            goalNodeIds: [],
            inputNodeIds: [],
            outputNodeIds: [],
            constraintNodeIds: [],
          },
          workflow: {
            kind: 'published',
            workflowId: version.workflowId,
            versionId: version.versionId,
          },
        },
      })
      .expect(200)
  ).body.workbench;
  await api
    .post(path + '/publish')
    .send({ expectedRevision: saved.revision })
    .expect((response) => {
      if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    });
  return { draft, version };
}
async function attach(req = chatRequest(), conversationId = 'controlled-conversation') {
  const oldBuild = jest.fn();
  const oldSend = jest.fn();
  const client = {
    conversationId,
    responseMessageId: 'controlled-response',
    contentParts: [] as Array<{ type: 'text'; text: string }>,
    buildMessages: oldBuild,
    sendCompletion: oldSend,
  };
  const createClient = jest.fn(() => client);
  const result = await tenantStorage.run(
    { tenantId: req.user!.tenantId!, userId: req.user!.id },
    () =>
      integration.attach({
        req,
        agent: {
          ...fixtureAgent,
          workflowRequired,
          configVersion: configChanged ? 2 : 1,
          model_parameters: modelParametersChanged ? { temperature: 0.5 } : undefined,
        },
        principal,
        signal: new AbortController().signal,
        createClient,
      } as Parameters<typeof integration.attach>[0]),
  );
  return { result, client, createClient, oldBuild, oldSend };
}
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    instance: { ip: '0.0.0.0' },
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  await Promise.all(Object.values(createWorkflowModels(mongoose)).map((model) => model.init()));
  integration = createWorkflowIntegration(deps as Parameters<typeof createWorkflowIntegration>[0]);
}, 30000);
beforeEach(async () => {
  manage = true;
  personalAuthoring = true;
  assistantOwner = true;
  officialAssistant = false;
  workflowRequired = true;
  modelParametersChanged = false;
  assistantAllowed = true;
  toolAllowed = true;
  userActive = true;
  modelChanged = false;
  configChanged = false;
  jest.clearAllMocks();
  deps.mcpContext.mockImplementation(async () => ({}));
  await Promise.all(
    Object.values(createWorkflowModels(mongoose)).map((model) => model.deleteMany({})),
  );
  await mongoose.models.AgentWorkbench.deleteMany({});
  await mongoose.connection.collection('workflowdebugsessions').deleteMany({});
  await mongoose.connection.collection('messages').deleteMany({});
  (readMcpRuntimeToolMetadata as jest.Mock).mockResolvedValue([tool]);
  (streamWorkflowModel as jest.Mock).mockImplementation(
    async (input: { onText: (text: string) => Promise<void> }) => {
      await input.onText('controlled ');
      await input.onText('answer');
      return { text: 'controlled answer' };
    },
  );
  jest.spyOn(GenerationJobManager, 'emitChunk').mockResolvedValue(undefined);
});
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  const port = mongo.instanceInfo!.port;
  await mongoose.disconnect();
  await mongo.stop();
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise<void>((resolve) => probe.close(() => resolve()));
});

test('HTTP accepts valid definitions and rejects forged actor fields, mismatched tenant context and management denial', async () => {
  const api = request(app());
  await api
    .post('/api/workflows')
    .send({ name: 'Spoof', definition: llmGraph(), tenantId: 'forged' })
    .expect(400);
  await request(app(actor, 'other-tenant')).get('/api/workflows').expect(403);
  personalAuthoring = false;
  await api.post('/api/workflows').send({ name: 'Denied', definition: llmGraph() }).expect(403);
  personalAuthoring = true;
  const { draft } = await bound();
  await request(app({ ...actor, userId: 'other-user' }))
    .get(`/api/workflows/${draft.workflowId}`)
    .expect(404);
  await api
    .patch(`/api/workflows/${draft.workflowId}`)
    .send({ name: 'No expected version', definition: llmGraph() })
    .expect(400);
});

test('maintenance preserves canvas drafts and blocks workflow validation, publication, tests and chat', async () => {
  integration = createWorkflowIntegration({
    ...(deps as Parameters<typeof createWorkflowIntegration>[0]),
    maintenance: true,
  });
  try {
    const api = request(app());
    const { body } = await api
      .post('/api/workflows')
      .send({ name: 'Maintenance draft', definition: llmGraph() })
      .expect(201);
    const path = `/api/workflows/${body.workflow.workflowId}`;
    const workbench = `/api/workflows/agents/${assistantId}/workbench`;
    await api.get(path).expect(200);
    await api.get(workbench).expect(200);
    for (const endpoint of [
      `${path}/validate`,
      `${path}/node-test`,
      `${path}/publish`,
      `${workbench}/node-test`,
      `${workbench}/debug`,
      `${workbench}/publish`,
    ]) {
      await api.post(endpoint).expect(503).expect(({ body }) => {
        expect(body.error).toBe('WORKFLOW_UNDER_MAINTENANCE');
      });
    }
    await api
      .post(`${workbench}/application/sync`)
      .send({ expectedRevision: 1, workflowRevision: 1, publish: true })
      .expect(503);
    await expect(attach()).rejects.toMatchObject({ code: 'WORKFLOW_UNDER_MAINTENANCE', status: 503 });
    workflowRequired = false;
    await expect(attach()).resolves.toMatchObject({ result: undefined });
    expect(streamWorkflowModel).not.toHaveBeenCalled();
    expect(mcpCall).not.toHaveBeenCalled();
  } finally {
    integration = createWorkflowIntegration(deps as Parameters<typeof createWorkflowIntegration>[0]);
  }
});

test('ordinary owners author and bind their own workflow without management, while shared and official writes remain guarded', async () => {
  manage = false;
  const { draft, version } = await bound();
  const api = request(app());
  await api.get('/api/workflows').expect(200);
  await api.get(`/api/workflows/${draft.workflowId}/versions`).expect(200);
  await api
    .post('/api/workflows')
    .send({ name: 'Personal author', definition: llmGraph() })
    .expect(201);
  assistantOwner = false;
  await api
    .post(`/api/workflows/agents/${assistantId}/binding`)
    .send({ mode: 'legacy', expectedBindingVersion: 1 })
    .expect(403);
  manage = true;
  await api
    .post(`/api/workflows/agents/${assistantId}/binding`)
    .send({
      mode: 'workflow',
      workflowId: draft.workflowId,
      versionId: version.versionId,
      expectedBindingVersion: 1,
    })
    .expect(403);
  officialAssistant = true;
  await api
    .post(`/api/workflows/agents/${assistantId}/binding`)
    .send({ mode: 'legacy', expectedBindingVersion: 2 })
    .expect(403);
  await request(app({ ...actor, userId: 'other-user' }))
    .get(`/api/workflows/${draft.workflowId}`)
    .expect(404);
});

test('ordinary authors receive only enabled tenant tool contracts and revocation removes schemas from the directory', async () => {
  manage = false;
  const author = new mongoose.Types.ObjectId();
  await mongoose.models.MCPServer.create([
    { serverName: 'fixture', tenantId: actor.tenantId, author, config: {}, status: 'ACTIVE' },
    { serverName: 'foreign', tenantId: 'other-tenant', author, config: {}, status: 'ACTIVE' },
    { serverName: 'disabled', tenantId: actor.tenantId, author, config: {}, status: 'DISABLED' },
  ]);
  const contract = {
    ...tool,
    outputSchema: {
      type: 'object',
      properties: { total: { type: 'number' } },
      required: ['total'],
      additionalProperties: false,
    },
  };
  (readMcpRuntimeToolMetadata as jest.Mock).mockResolvedValue([contract]);
  const api = request(app());
  const response = await api.get('/api/workflows/tools').expect(200);
  expect(response.body.tools).toEqual([
    {
      serverName: 'fixture',
      toolName: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      outputSchema: contract.outputSchema,
      contractFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    },
  ]);
  toolAllowed = false;
  expect((await api.get('/api/workflows/tools').expect(200)).body.tools).toEqual([]);
  expect(mcpCall).not.toHaveBeenCalled();
});

test('assistant binding requires EDIT ACL, rejects forged owner and protects reading with VIEW ACL', async () => {
  const { draft, version } = await bound();
  expect(access.mock.calls.some((call) => call[2] === PermissionBits.EDIT)).toBe(true);
  await request(app())
    .post(`/api/workflows/agents/${assistantId}/binding`)
    .send({
      mode: 'workflow',
      workflowId: draft.workflowId,
      versionId: version.versionId,
      ownerUserId: 'forged',
      expectedBindingVersion: 1,
    })
    .expect(400);
  const visible = await request(app())
    .get(`/api/workflows/agents/${assistantId}/binding`)
    .expect(200);
  expect(visible.body.binding.ownerUserId).toBeUndefined();
  assistantAllowed = false;
  await request(app()).get(`/api/workflows/agents/${assistantId}/binding`).expect(403);
  await expect(attach()).rejects.toThrow('WORKFLOW_ASSISTANT_FORBIDDEN');
  expect(streamWorkflowModel).not.toHaveBeenCalled();
});

test('unpublished dedicated agents fail closed; published workflow replaces dispatch exactly once and streams real metadata', async () => {
  await expect(attach()).rejects.toThrow('WORKBENCH_MIGRATION_OR_PUBLICATION_REQUIRED');
  await bound();
  const active = await attach();
  expect(active.result).toBe(active.client);
  const message = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
    active.client.sendCompletion(),
  );
  expect(active.oldSend).not.toHaveBeenCalled();
  expect(active.oldBuild).not.toHaveBeenCalled();
  expect(streamWorkflowModel).toHaveBeenCalledTimes(1);
  expect(message.completion).toEqual([{ type: 'text', text: 'controlled answer' }]);
  expect(message.metadata.workflowRun.status).toBe('SUCCEEDED');
  expect(message.metadata.workflowRun.versionId).toBeDefined();
  const run = await createWorkflowService(mongoose).getRun(
    actor,
    message.metadata.workflowRun.runId,
  );
  expect(run.messageId).toBe('controlled-response');
  const serialized = JSON.stringify((GenerationJobManager.emitChunk as jest.Mock).mock.calls);
  expect(serialized).toContain('workflow_run');
  expect(serialized).toContain('on_message_delta');
  expect(serialized).toContain('controlled ');
  expect(serialized).toContain('answer');
  expect(serialized).not.toContain('forged-user');
  expect(serialized).not.toContain('forged-tenant');
  const privateRun = await mongoose.models.WorkflowRun.findOne({ runId: run.runId }).lean();
  expect(privateRun.tenantId).toBe(actor.tenantId);
  expect(privateRun.userId).toBe(actor.userId);
});

test('runtime rechecks tool permission and changed contracts after immutable publication', async () => {
  const definition = llmGraph();
  const fingerprint = fingerprintMCPToolContract(
    {
      providerName: 'fixture',
      toolName: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    },
    { providerKind: 'MCP_SERVER', providerId: server.dbId },
  );
  definition.nodes.unshift({
    id: 'mcp',
    name: 'Controlled read',
    type: 'mcp',
    inputs: { query: { kind: 'input', path: 'text' } },
    config: {
      serverName: 'fixture',
      toolName: tool.name,
      contractFingerprint: fingerprint,
      effect: 'read',
    },
  });
  definition.edges.unshift({ source: 'mcp', target: 'llm' });
  await bound(definition);
  const active = await attach();
  toolAllowed = false;
  const result = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
    active.client.sendCompletion(),
  );
  expect(result.metadata.workflowRun.status).toBe('FAILED');
  expect(result.metadata.workflowRun.errorCode).toBe('WORKFLOW_MCP_FORBIDDEN');
  expect(mcpCall).not.toHaveBeenCalled();
  expect(streamWorkflowModel).not.toHaveBeenCalled();
  toolAllowed = true;
  (readMcpRuntimeToolMetadata as jest.Mock).mockResolvedValue([
    { ...tool, description: 'Changed contract' },
  ]);
  const next = await attach();
  next.client.responseMessageId = 'changed-contract-turn';
  const changed = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
    next.client.sendCompletion(),
  );
  expect(changed.metadata.workflowRun.errorCode).toBe('WORKFLOW_MCP_CONTRACT_CHANGED');
  expect(mcpCall).not.toHaveBeenCalled();
});

test('current user revocation blocks a captured workflow while obsolete top model changes cannot override frozen node models', async () => {
  await bound();
  const first = await attach();
  userActive = false;
  const revoked = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
    first.client.sendCompletion(),
  );
  expect(revoked.metadata.workflowRun.errorCode).toBe('WORKFLOW_IDENTITY_REVOKED');
  expect(streamWorkflowModel).not.toHaveBeenCalled();
  userActive = true;
  const second = await attach();
  second.client.responseMessageId = 'changed-model-turn';
  modelChanged = true;
  const changed = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
    second.client.sendCompletion(),
  );
  expect(changed.metadata.workflowRun.status).toBe('SUCCEEDED');
  expect((streamWorkflowModel as jest.Mock).mock.calls.at(-1)[0].agent.model).toBe(
    'controlled-model',
  );
});

test('assistant permission revocation after model output blocks delivery and never falls back', async () => {
  await bound();
  const active = await attach();
  (streamWorkflowModel as jest.Mock).mockImplementation(async () => {
    assistantAllowed = false;
    return { text: 'completed model output' };
  });
  const result = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
    active.client.sendCompletion(),
  );
  expect(result.metadata.workflowRun.status).toBe('FAILED');
  expect(result.metadata.workflowRun.errorCode).toBe('WORKFLOW_ASSISTANT_FORBIDDEN');
  expect(active.oldSend).not.toHaveBeenCalled();
  expect(
    (await createWorkflowService(mongoose).getRun(actor, result.metadata.workflowRun.runId))
      .versionId,
  ).toBe(result.metadata.workflowRun.versionId);
});

function mcpGraph(): WorkflowDefinition {
  const definition = llmGraph();
  const fingerprint = fingerprintMCPToolContract(
    {
      providerName: 'fixture',
      toolName: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    },
    { providerKind: 'MCP_SERVER', providerId: server.dbId },
  );
  definition.nodes.unshift({
    id: 'mcp',
    name: 'Controlled read',
    type: 'mcp',
    inputs: { query: { kind: 'input', path: 'text' } },
    config: {
      serverName: 'fixture',
      toolName: tool.name,
      contractFingerprint: fingerprint,
      effect: 'read',
    },
  });
  definition.nodes[1].inputs.data = { kind: 'node', nodeId: 'mcp', path: '' };
  definition.edges.unshift({ source: 'mcp', target: 'llm' });
  return definition;
}

test('authorized MCP contract passes its actual upstream JSON to LLM and input schema failure prevents dispatch', async () => {
  await bound(mcpGraph());
  const active = await attach();
  const result = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
    active.client.sendCompletion(),
  );
  expect(result.metadata.workflowRun.status).toBe('SUCCEEDED');
  expect(mcpCall).toHaveBeenCalledTimes(1);
  expect(mcpCall.mock.calls[0][0]).toMatchObject({
    toolArguments: { query: 'Controlled question' },
    user: { id: actor.userId, tenantId: actor.tenantId },
  });
  expect((streamWorkflowModel as jest.Mock).mock.calls[0][0].inputs.data).toEqual({
    content: [{ type: 'text', text: '{"total":5}' }],
    structuredContent: { total: 5 },
  });
  const invalid = mcpGraph();
  invalid.nodes[0].inputs.query = { kind: 'literal', value: 5 };
  await bound(invalid, 1);
  const next = await attach();
  next.client.responseMessageId = 'invalid-mcp-input';
  const rejected = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
    next.client.sendCompletion(),
  );
  expect(rejected.metadata.workflowRun.errorCode).toBe('WORKFLOW_MCP_INPUT_INVALID');
  expect(mcpCall).toHaveBeenCalledTimes(1);
});

test('MCP context is resolved for each actual caller and server, reaches only Manager and is never persisted', async () => {
  const definition = mcpGraph();
  const second = structuredClone(definition.nodes[0]) as Extract<WorkflowNode, { type: 'mcp' }>;
  second.id = 'mcp-second';
  second.config.serverName = 'fixture-second';
  definition.nodes.splice(1, 0, second);
  definition.edges = [
    { source: 'mcp', target: 'mcp-second' },
    { source: 'mcp-second', target: 'llm' },
    { source: 'llm', target: 'output' },
  ];
  const tokenMethods = { findToken: jest.fn() };
  const graphTokenResolver = jest.fn();
  const oboTokenResolver = jest.fn();
  const oboTrustChecker = jest.fn();
  deps.mcpContext.mockImplementation(async (req, serverName) => ({
    customUserVars: { fixtureOnly: `opaque-caller-${req.user!.id}-${serverName}` },
    tokenMethods,
    graphTokenResolver,
    oboTokenResolver,
    oboTrustChecker,
  }));
  await bound(definition);
  for (const userId of [actor.userId, 'permitted-viewer']) {
    const req = chatRequest();
    req.user!.id = userId;
    const active = await attach(req);
    const result = await tenantStorage.run({ tenantId: actor.tenantId, userId }, () =>
      active.client.sendCompletion(),
    );
    expect(result.metadata.workflowRun.status).toBe('SUCCEEDED');
  }
  expect(deps.mcpContext).toHaveBeenCalledTimes(4);
  expect(mcpCall).toHaveBeenCalledTimes(4);
  for (const [index, userId] of [actor.userId, 'permitted-viewer'].entries()) {
    for (const [offset, serverName] of ['fixture', 'fixture-second'].entries()) {
      const callIndex = index * 2 + offset;
      expect(deps.mcpContext.mock.calls[callIndex]).toEqual([
        expect.objectContaining({
          user: expect.objectContaining({ id: userId, tenantId: actor.tenantId }),
        }),
        serverName,
      ]);
      expect(mcpCall.mock.calls[callIndex][0]).toMatchObject({
        user: { id: userId, tenantId: actor.tenantId },
        serverName,
        customUserVars: { fixtureOnly: `opaque-caller-${userId}-${serverName}` },
        tokenMethods,
        graphTokenResolver,
        oboTokenResolver,
        oboTrustChecker,
      });
    }
  }
  const stored = await Promise.all(
    Object.values(createWorkflowModels(mongoose)).map((model) => model.find({}).lean()),
  );
  expect(JSON.stringify(stored)).not.toContain('opaque-caller-');
  expect(
    JSON.stringify((streamWorkflowModel as jest.Mock).mock.calls.map(([value]) => value.inputs)),
  ).not.toContain('opaque-caller-');
});

test('missing personal MCP context fails before dispatch and revocation during context loading is rechecked', async () => {
  await bound(mcpGraph());
  deps.mcpContext.mockRejectedValueOnce(
    new WorkflowError('WORKFLOW_MCP_USER_CONFIGURATION_REQUIRED', 409),
  );
  const missing = await attach();
  const failure = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
    missing.client.sendCompletion(),
  );
  expect(failure.metadata.workflowRun).toMatchObject({
    status: 'FAILED',
    errorCode: 'WORKFLOW_MCP_USER_CONFIGURATION_REQUIRED',
  });
  expect(failure.completion[0].text).toContain('MCP 中心');
  expect(mcpCall).not.toHaveBeenCalled();
  deps.mcpContext.mockImplementationOnce(async () => {
    toolAllowed = false;
    return {};
  });
  const revoked = await attach();
  revoked.client.responseMessageId = 'revoked-during-context';
  const blocked = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
    revoked.client.sendCompletion(),
  );
  expect(blocked.metadata.workflowRun.errorCode).toBe('WORKFLOW_MCP_FORBIDDEN');
  expect(mcpCall).not.toHaveBeenCalled();
});

test('MCP context dependency failures and new OAuth interaction return explicit errors without hanging', async () => {
  await bound(mcpGraph());
  deps.mcpContext.mockRejectedValueOnce(new Error('synthetic opaque dependency detail'));
  const unavailable = await attach();
  const failure = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
    unavailable.client.sendCompletion(),
  );
  expect(failure.metadata.workflowRun).toMatchObject({
    status: 'FAILED',
    errorCode: 'WORKFLOW_MCP_CONTEXT_UNAVAILABLE',
  });
  expect(mcpCall).not.toHaveBeenCalled();
  mcpCall.mockImplementationOnce(async (input) => {
    await (input as { oauthStart: (url: string) => Promise<void> }).oauthStart(
      'https://oauth.fixture.invalid/authorize',
    );
    throw new Error('New OAuth interaction must not proceed');
  });
  const consent = await attach();
  consent.client.responseMessageId = 'requires-mcp-center-connection';
  const blocked = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
    consent.client.sendCompletion(),
  );
  expect(blocked.metadata.workflowRun).toMatchObject({
    status: 'FAILED',
    errorCode: 'WORKFLOW_MCP_CONNECTION_REQUIRED',
  });
  expect(blocked.completion[0].text).toContain('MCP 中心');
  expect(streamWorkflowModel).not.toHaveBeenCalled();
  expect(JSON.stringify(blocked)).not.toContain('synthetic opaque dependency detail');
});

test('missing upstream MCP receipt stays UNKNOWN even when a presentation callback exists', async () => {
  await bound(mcpGraph());
  mcpCall.mockImplementationOnce(async (input) => {
    input.onResult?.({ content: [{ type: 'text', text: 'presentation only' }] });
    return {};
  });
  const active = await attach();
  const result = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
    active.client.sendCompletion(),
  );
  expect(result.metadata.workflowRun.status).toBe('UNKNOWN');
  expect(result.metadata.workflowRun.errorCode).toBe('WORKFLOW_MCP_EXECUTION_UNKNOWN');
  expect(streamWorkflowModel).not.toHaveBeenCalled();
});

test('published node models stay fixed despite obsolete top model and parameter changes', async () => {
  await bound();
  const captured = await attach();
  configChanged = true;
  modelParametersChanged = true;
  modelChanged = true;
  const displayed = await tenantStorage.run(actor, () => captured.client.sendCompletion());
  expect(displayed.metadata.workflowRun.status).toBe('SUCCEEDED');
  expect((streamWorkflowModel as jest.Mock).mock.calls.at(-1)[0].agent).toMatchObject({
    provider: 'openai',
    model: 'controlled-model',
    model_parameters: {},
  });
  expect(captured.oldSend).not.toHaveBeenCalled();
});

test('traditional agents ignore stale workflow bindings while workflow agents require publication', async () => {
  const api = request(app());
  const draft = (
    await api
      .post('/api/workflows')
      .send({ name: 'legacy-readable', definition: llmGraph() })
      .expect(201)
  ).body.workflow;
  const version = (
    await api
      .post(`/api/workflows/${draft.workflowId}/publish`)
      .send({ expectedRevision: draft.revision })
      .expect(200)
  ).body.version;
  await createWorkflowService(mongoose).setBinding(actor, {
    assistantId,
    mode: 'workflow',
    workflowId: version.workflowId,
    versionId: version.versionId,
    expectedRevision: 0,
    assistantConfigVersion: 1,
  });
  expect(
    (await api.get(`/api/workflows/agents/${assistantId}/binding`).expect(200)).body.binding
      .versionId,
  ).toBe(version.versionId);
  workflowRequired = false;
  const native = await attach();
  expect(native.client.sendCompletion).toBe(native.oldSend);
  workflowRequired = true;
  await expect(attach()).rejects.toThrow('WORKBENCH_MIGRATION_OR_PUBLICATION_REQUIRED');
  const createClient = jest.fn();
  const result = await tenantStorage.run(actor, () =>
    integration.attach({
      req: chatRequest(),
      agent: { ...fixtureAgent, id: 'openAI__main-chat' },
      principal,
      signal: new AbortController().signal,
      createClient,
    } as Parameters<typeof integration.attach>[0]),
  );
  expect(result).toBeUndefined();
  expect(createClient).not.toHaveBeenCalled();
});

test('HTTP draft save is separate from validation and publication, preserving unfinished editor state', async () => {
  const definition = llmGraph();
  definition.edges = [];
  (definition.nodes[0] as Extract<WorkflowNode, { type: 'llm' }>).config.prompt = '';
  const api = request(app());
  const draft = (
    await api.post('/api/workflows').send({ name: 'Editing draft', definition }).expect(201)
  ).body.workflow;
  expect(
    (await api.get(`/api/workflows/${draft.workflowId}`).expect(200)).body.workflow.definition,
  ).toEqual(definition);
  expect(
    (await api.post(`/api/workflows/${draft.workflowId}/validate`).send({}).expect(200)).body.valid,
  ).toBe(false);
  await api
    .post(`/api/workflows/${draft.workflowId}/publish`)
    .send({ expectedRevision: draft.revision })
    .expect(400);
  const repaired = (
    await api
      .patch(`/api/workflows/${draft.workflowId}`)
      .send({ name: draft.name, definition: llmGraph(), expectedRevision: draft.revision })
      .expect(200)
  ).body.workflow;
  expect(
    (await api.post(`/api/workflows/${draft.workflowId}/validate`).send({}).expect(200)).body.valid,
  ).toBe(true);
  await api
    .post(`/api/workflows/${draft.workflowId}/publish`)
    .send({ expectedRevision: repaired.revision })
    .expect(200);
});

async function domainFixture(tenantId = actor.tenantId, audit = new mongoose.Types.ObjectId()) {
  const skill = await mongoose.models.BusinessSkill.create({
    key: `route-${new mongoose.Types.ObjectId()}`,
    name: 'Controlled domain fixture',
    ownershipScope: 'TENANT',
    tenantId,
    status: 'ACTIVE',
    createdBy: audit,
    updatedBy: audit,
  });
  const revision = await mongoose.models.BusinessSkillRevision.create({
    skillId: skill._id,
    revision: 1,
    state: 'PUBLISHED',
    instructions: 'FIXED_ROUTE_DOMAIN_INSTRUCTIONS',
    routingDescriptor: 'NO_LLM_ROUTING',
    resources: [],
    requiredCapabilities: [],
    toolMembers: [],
    createdBy: audit,
    publishedBy: audit,
    publishedAt: new Date(),
  });
  await mongoose.models.BusinessSkill.updateOne(
    { _id: skill._id },
    { $set: { publishedRevisionId: revision._id } },
  );
  const config = {
    skillId: String(skill._id),
    revisionId: String(revision._id),
    includeInstructions: true,
    resourceKeys: [],
    capabilityKeys: [],
    mappingIds: [],
    parameters: {},
  };
  return { skill, revision, config };
}

test('ordinary workflow authors cannot read, prepare or publish domain resources without domain authoring permission', async () => {
  const fixture = await domainFixture();
  manage = false;
  const api = request(app());
  await api.get('/api/workflows/domains').expect(403);
  await api.get(`/api/workflows/domains/${fixture.skill._id}`).expect(403);
  const definition = llmGraph();
  definition.nodes.unshift({
    id: 'domain',
    name: 'Explicit domain',
    type: 'domain',
    inputs: {},
    config: fixture.config,
  });
  definition.edges.unshift({ source: 'domain', target: 'llm' });
  const saved = (
    await api
      .post('/api/workflows')
      .send({ name: 'Unauthorized domain publication', definition })
      .expect(201)
  ).body.workflow;
  const validation = await api
    .post(`/api/workflows/${saved.workflowId}/validate`)
    .send({})
    .expect(200);
  expect(validation.body.valid).toBe(false);
  expect(validation.body.issues[0].message).toBe('WORKFLOW_DOMAIN_MIGRATION_REQUIRED');
  await api
    .post(`/api/workflows/${saved.workflowId}/publish`)
    .send({ expectedRevision: saved.revision })
    .expect(409);
  expect(streamWorkflowModel).not.toHaveBeenCalled();
});

test('domain list and inspection are scoped to the creator even for an authorized tenant manager', async () => {
  const userId = new mongoose.Types.ObjectId();
  const own = await domainFixture(actor.tenantId, userId);
  const other = await domainFixture();
  const foreign = await domainFixture('foreign-domain-tenant');
  const api = request(app({ ...actor, userId: String(userId) }));
  const list = await api.get('/api/workflows/domains').expect(200);
  expect(
    list.body.domains.some((value: { skillId: string }) => value.skillId === String(own.skill._id)),
  ).toBe(true);
  expect(list.body.domains.map((value: { skillId: string }) => value.skillId)).not.toContain(
    String(other.skill._id),
  );
  await api.get(`/api/workflows/domains/${other.skill._id}`).expect(403);
  expect(
    list.body.domains.some(
      (value: { skillId: string }) => value.skillId === String(foreign.skill._id),
    ),
  ).toBe(false);
  await api.get(`/api/workflows/domains/${foreign.skill._id}`).expect(404);
  const detail = await api.get(`/api/workflows/domains/${own.skill._id}`).expect(200);
  expect(detail.body.domain.instructions).toBe('FIXED_ROUTE_DOMAIN_INSTRUCTIONS');
  await api.get(`/api/workflows/domains/${own.skill._id}?scope=PLATFORM`).expect(404);
});

test('unfinished domain nodes save as safe drafts, while domain parameters still reject credentials', async () => {
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [
      {
        id: 'domain',
        name: 'Domain under edit',
        type: 'domain',
        inputs: {},
        config: {
          skillId: '',
          revisionId: '',
          includeInstructions: true,
          resourceKeys: [],
          capabilityKeys: [],
          mappingIds: [],
          parameters: {},
        },
      },
    ],
    edges: [],
  };
  const api = request(app());
  const draft = (
    await api
      .post('/api/workflows')
      .send({ name: 'Unfinished domain draft', definition })
      .expect(201)
  ).body.workflow;
  await api
    .post(`/api/workflows/${draft.workflowId}/publish`)
    .send({ expectedRevision: draft.revision })
    .expect(400);
  (definition.nodes[0] as Extract<WorkflowNode, { type: 'domain' }>).config.parameters = {
    apiKey: 'controlled-fixture-secret',
  };
  await api.post('/api/workflows').send({ name: 'Unsafe domain draft', definition }).expect(400);
});

async function workbenchFixture() {
  const api = request(app());
  const definition = llmGraph();
  const node = definition.nodes[0] as Extract<WorkflowNode, { type: 'llm' }>;
  node.config.model = { provider: 'openai', model: 'controlled-model', model_parameters: {} };
  node.config.prompt = 'published prompt';
  const draft = (
    await api.post('/api/workflows').send({ name: 'Owned workflow', definition }).expect(201)
  ).body.workflow;
  const path = `/api/workflows/agents/${assistantId}/workbench`;
  const original = (await api.get(path).expect(200)).body.workbench;
  const config = {
    ...original.config,
    mode: 'workflow',
    promptBindings: { goalNodeIds: [], inputNodeIds: [], outputNodeIds: [], constraintNodeIds: [] },
    workflow: { kind: 'draft', workflowId: draft.workflowId, revision: 1 },
  };
  const saved = (
    await api.put(path).send({ expectedRevision: original.revision, config }).expect(200)
  ).body.workbench;
  return { api, path, config, draft, definition, revision: saved.revision };
}

test('workbench seals exact revisions, streams draft steps and formal chat dispatches only the published graph', async () => {
  const { api, path, config, draft, definition, revision } = await workbenchFixture();
  const publication = (
    await api
      .post(path + '/publish')
      .send({ expectedRevision: revision })
      .expect(200)
  ).body.workbench.published;
  (definition.nodes[0] as Extract<WorkflowNode, { type: 'llm' }>).config.prompt =
    'draft-only prompt';
  await api
    .patch('/api/workflows/' + draft.workflowId)
    .send({ expectedRevision: 1, name: 'Edited', definition })
    .expect(200);
  await api
    .put(path)
    .send({
      expectedRevision: revision,
      config: { ...config, workflow: { ...config.workflow, revision: 2 } },
    })
    .expect(200);
  const response = await api
    .post(path + '/debug')
    .set('Accept', 'application/x-ndjson')
    .send({ expectedRevision: revision + 1, text: 'question' })
    .expect(200);
  const updates = response.text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const result = updates.find((update) => update.type === 'result').result;
  expect(result.status).toBe('SUCCEEDED');
  expect(result.versionId).not.toBe(publication.versionId);
  expect(updates.some((update) => update.type === 'text')).toBe(true);
  expect((streamWorkflowModel as jest.Mock).mock.calls.at(-1)[0].prompt).toBe('draft-only prompt');
  const { result: client, oldBuild, oldSend } = await attach();
  await tenantStorage.run(actor, () => client!.sendCompletion());
  expect((streamWorkflowModel as jest.Mock).mock.calls.at(-1)[0].prompt).toBe('published prompt');
  expect(oldBuild).not.toHaveBeenCalled();
  expect(oldSend).not.toHaveBeenCalled();
  expect((await api.get(path)).body.workbench.published.versionId).toBe(publication.versionId);
  await api
    .post(path + '/debug')
    .send({ expectedRevision: revision + 1, text: 'other', conversationId: randomUUID() })
    .expect(403);
  await api
    .post(path + '/debug')
    .send({ expectedRevision: revision + 1, text: 'next', conversationId: result.conversationId })
    .expect(200);
});

test('ordinary workbench author cannot edit a peer or cross tenants; revoked permission blocks debug without losing saved draft', async () => {
  const { api, path, revision } = await workbenchFixture();
  assistantOwner = false;
  await api.get(path).expect(403);
  assistantOwner = true;
  await request(app({ ...actor, tenantId: 'another' }))
    .get(path)
    .expect(403);
  assistantAllowed = false;
  await api
    .post(path + '/debug')
    .send({ expectedRevision: revision, text: 'question' })
    .expect(403);
  assistantAllowed = true;
  expect((await api.get(path).expect(200)).body.workbench.revision).toBe(revision);
  expect(streamWorkflowModel).not.toHaveBeenCalled();
});

test('formal waiting run cannot be resumed through a debug session', async () => {
  const { api, path, revision } = await workbenchFixture();
  const published = (
    await api
      .post(path + '/publish')
      .send({ expectedRevision: revision })
      .expect(200)
  ).body.workbench.published;
  const runId = randomUUID(),
    conversationId = randomUUID();
  await mongoose.models.WorkflowRun.create({
    ...actor,
    ownerUserId: actor.userId,
    assistantId,
    conversationId,
    messageId: randomUUID(),
    runId,
    workflowId: published.workflowId,
    versionId: published.versionId,
    version: 1,
    status: 'WAITING_INPUT',
    createdAt: new Date(),
    sequence: 0,
    cancelRequested: false,
    resumeRevision: 1,
  });
  const response = await api
    .post(path + '/debug')
    .send({
      expectedRevision: revision,
      text: '武汉',
      conversationId,
      resume: { runId, expectedRevision: 1, input: { city: '武汉' } },
    })
    .expect(403);
  expect(response.body.error).toBe('WORKBENCH_DEBUG_RUN_REQUIRED');
  expect((await mongoose.models.WorkflowRun.findOne({ runId }).lean()).status).toBe(
    'WAITING_INPUT',
  );
});

test('formal follow-up resumes the original published workflow and does not dispatch a second root or repeat completed work', async () => {
  const definition = mcpGraph();
  definition.nodes[0].inputs.query = { kind: 'input', path: 'city' };
  await bound(definition);
  const first = await attach();
  const waiting = await tenantStorage.run(actor, () => first.client.sendCompletion());
  expect(waiting.metadata.workflowRun.status).toBe('WAITING_INPUT');
  expect(mcpCall).not.toHaveBeenCalled();
  const changed = llmGraph();
  (changed.nodes[0] as Extract<WorkflowNode, { type: 'llm' }>).config.prompt =
    'new publication should not resume this';
  await bound(changed, 1);
  const req = chatRequest('武汉');
  req.body.parentMessageId = 'controlled-response';
  Object.assign(req.body, {
    workflowReply: {
      runId: waiting.metadata.workflowRun.runId,
      revision: 1,
      questionMessageId: 'controlled-response',
    },
  });
  const continued = await attach(req);
  continued.client.responseMessageId = 'controlled-followup';
  const completed = await tenantStorage.run(actor, () => continued.client.sendCompletion());
  expect(completed.metadata.workflowRun).toMatchObject({
    status: 'SUCCEEDED',
    runId: waiting.metadata.workflowRun.runId,
    versionId: waiting.metadata.workflowRun.versionId,
  });
  expect(await mongoose.models.WorkflowRun.countDocuments({ assistantId })).toBe(1);
  expect(mcpCall).toHaveBeenCalledTimes(1);
  expect(mcpCall.mock.calls[0][0]).toMatchObject({ toolArguments: { query: '武汉' } });
  expect((streamWorkflowModel as jest.Mock).mock.calls.at(-1)[0].prompt).toBe('{{text}}');
  expect(continued.oldSend).not.toHaveBeenCalled();
});

test('a new personal workflow draft persists with no top-level provider or model', async () => {
  const data = agentCreateSchema.parse({ name: '个人工作流草稿' });
  const id = `agent_${randomUUID()}`;
  const owner = new mongoose.Types.ObjectId();
  try {
    const agent = await mongoose.models.Agent.create({
      ...data,
      id,
      author: owner,
      tenantId: actor.tenantId,
      workflowRequired: true,
      sourceType: 'TENANT_MANAGED',
    });
    const reloaded = await mongoose.models.Agent.findById(agent._id).lean();
    expect(reloaded).toMatchObject({ id, workflowRequired: true, name: '个人工作流草稿' });
    expect(reloaded.provider).toBeUndefined();
    expect(reloaded.model).toBeUndefined();
  } finally {
    await mongoose.models.Agent.deleteOne({ id, tenantId: actor.tenantId });
  }
});

test('publication diagnoses a missing node model by exact field and keeps the authored draft', async () => {
  const { api, path, draft, definition, config, revision } = await workbenchFixture();
  delete (definition.nodes[0] as Extract<WorkflowNode, { type: 'llm' }>).config.model;
  const updated = (
    await api
      .patch(`/api/workflows/${draft.workflowId}`)
      .send({
        name: draft.name,
        definition,
        expectedRevision: draft.revision,
      })
      .expect(200)
  ).body.workflow;
  await api
    .put(path)
    .send({
      expectedRevision: revision,
      config: {
        ...config,
        greeting: '保留作者的开场白',
        workflow: { kind: 'draft', workflowId: draft.workflowId, revision: updated.revision },
      },
    })
    .expect(200);
  const rejected = await api
    .post(path + '/publish')
    .send({ expectedRevision: revision + 1 })
    .expect(400);
  expect(rejected.body.issues).toContainEqual({
    path: 'nodes.0.config.model',
    message: '请选择此节点使用的大模型',
  });
  const saved = (await api.get(path).expect(200)).body.workbench;
  expect(saved.revision).toBe(revision + 1);
  expect(saved.config.greeting).toBe('保留作者的开场白');
  expect(saved.published).toBeUndefined();
  expect(streamWorkflowModel).not.toHaveBeenCalled();
});

test('V2 single-node test executes only the saved owned node with literal test inputs and persists scoped audit', async () => {
  const { api, path, draft, revision } = await workbenchFixture();
  const result = (
    await api
      .post(`${path}/node-test`)
      .send({
        expectedRevision: revision,
        workflowId: draft.workflowId,
        workflowRevision: 1,
        nodeId: 'llm',
        inputs: { text: 'single node' },
      })
      .expect(200)
  ).body;
  expect(result.status).toBe('SUCCEEDED');
  const details = (await api.get(`/api/workflows/runs/${result.runId}/nodes`).expect(200)).body;
  expect(details.nodes.map((node: { nodeId: string }) => node.nodeId)).toEqual(['llm', 'test_end']);
  expect(details.nodes.find((node: { nodeId: string }) => node.nodeId === 'llm').input).toEqual({
    text: 'single node',
  });
  await api
    .post(`${path}/node-test`)
    .send({
      expectedRevision: revision,
      workflowId: draft.workflowId,
      workflowRevision: 2,
      nodeId: 'llm',
      inputs: {},
    })
    .expect(409);
  await api
    .post(`${path}/node-test`)
    .send({
      expectedRevision: revision,
      workflowId: randomUUID(),
      workflowRevision: 1,
      nodeId: 'llm',
      inputs: {},
    })
    .expect(409);
  assistantAllowed = false;
  await api
    .post(`${path}/node-test`)
    .send({
      expectedRevision: revision,
      workflowId: draft.workflowId,
      workflowRevision: 1,
      nodeId: 'llm',
      inputs: {},
    })
    .expect(403);
});

test('standalone node testing requires edit permission, keeps the source workflow identity and leaves releases unchanged', async () => {
  const api = request(app());
  const draft = (
    await api
      .post('/api/workflows')
      .send({ name: 'Node test fixture', definition: llmGraph() })
      .expect(201)
  ).body.workflow;
  const release = (
    await api
      .post(`/api/workflows/${draft.workflowId}/publish`)
      .send({ expectedRevision: 1 })
      .expect(200)
  ).body.version;
  const currentRevision = (await api.get(`/api/workflows/${draft.workflowId}`).expect(200)).body
    .workflow.revision;
  assistantAllowed = false;
  const path = `/api/workflows/${draft.workflowId}/node-test`;
  const result = (
    await api
      .post(path)
      .send({ expectedRevision: currentRevision, nodeId: 'llm', inputs: { text: 'isolated' } })
      .expect((res) => {
        if (res.status !== 200) throw new Error(JSON.stringify(res.body));
      })
  ).body;
  expect(result.status).toBe('SUCCEEDED');
  expect(access).not.toHaveBeenCalled();
  const run = (await api.get(`/api/workflows/runs/${result.runId}`).expect(200)).body.run;
  expect(run.workflowId).toBe(draft.workflowId);
  const nodes = (await api.get(`/api/workflows/runs/${result.runId}/nodes`).expect(200)).body.nodes;
  expect(nodes.map((node: { nodeId: string }) => node.nodeId)).toEqual(['llm', 'test_end']);
  expect(nodes[0].input).toEqual({ text: 'isolated' });
  const saved = (await api.get(`/api/workflows/${draft.workflowId}`).expect(200)).body.workflow;
  expect(saved.revision).toBe(currentRevision);
  expect(saved.publishedVersionId).toBe(release.versionId);
  await api
    .post(path)
    .send({ expectedRevision: currentRevision + 1, nodeId: 'llm', inputs: {} })
    .expect(409);
  await api
    .post(path)
    .send({ expectedRevision: currentRevision, nodeId: 'output', inputs: {} })
    .expect(400);
  await request(app({ ...actor, userId: 'another-user' }))
    .post(path)
    .send({ expectedRevision: currentRevision, nodeId: 'llm', inputs: {} })
    .expect(404);
  await request(app({ ...actor, tenantId: 'another-tenant' }))
    .post(path)
    .send({ expectedRevision: currentRevision, nodeId: 'llm', inputs: {} })
    .expect(404);
  personalAuthoring = false;
  await api
    .post(path)
    .send({ expectedRevision: currentRevision, nodeId: 'llm', inputs: {} })
    .expect(403);
});

test('standalone MCP node testing refuses a revoked tool and invalid test arguments without dispatching upstream', async () => {
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [
      {
        id: 'read',
        type: 'mcp',
        name: 'Read fixture',
        inputs: {},
        config: {
          serverName: 'fixture',
          toolName: tool.name,
          contractFingerprint: 'fixture',
          effect: 'read',
        },
      },
      {
        id: 'output',
        type: 'output',
        name: 'Output',
        inputs: { data: { kind: 'node', nodeId: 'read', path: '' } },
        config: { format: 'structured' },
      },
    ],
    edges: [{ source: 'read', target: 'output' }],
  };
  const api = request(app());
  (definition.nodes[0] as Extract<WorkflowNode, { type: 'mcp' }>).config.contractFingerprint =
    fingerprintMCPToolContract(
      {
        providerName: 'fixture',
        toolName: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      },
      { providerKind: 'MCP_SERVER', providerId: server.dbId },
    );
  const draft = (
    await api.post('/api/workflows').send({ name: 'MCP fixture', definition }).expect(201)
  ).body.workflow;
  const path = `/api/workflows/${draft.workflowId}/node-test`;
  toolAllowed = false;
  await api
    .post(path)
    .send({ expectedRevision: 1, nodeId: 'read', inputs: { query: 'fixture' } })
    .expect(403);
  expect(mcpCall).not.toHaveBeenCalled();
  toolAllowed = true;
  const invalid = (
    await api
      .post(path)
      .send({ expectedRevision: 1, nodeId: 'read', inputs: { query: 42 } })
      .expect(200)
  ).body;
  expect(invalid.status).toBe('FAILED');
  expect(invalid.errorCode).toBe('WORKFLOW_MCP_INPUT_INVALID');
  expect(mcpCall).not.toHaveBeenCalled();
  const result = (
    await api
      .post(path)
      .send({ expectedRevision: 1, nodeId: 'read', inputs: { query: 'fixture' } })
      .expect(200)
  ).body;
  expect(result.status).toBe('SUCCEEDED');
  expect(mcpCall).toHaveBeenCalledTimes(1);
});

test('LLM tool publication pins current MCP contracts and revocation blocks node execution and republication', async () => {
  const definition = llmGraph();
  const node = definition.nodes[0] as Extract<WorkflowNode, { type: 'llm' }>;
  node.config.tools = [{ source: 'mcp', resourceId: 'fixture', operation: tool.name }];
  const api = request(app());
  const draft = (
    await api.post('/api/workflows').send({ name: 'LLM MCP scope', definition }).expect(201)
  ).body.workflow;
  const version = (
    await api
      .post(`/api/workflows/${draft.workflowId}/publish`)
      .send({ expectedRevision: draft.revision })
      .expect(200)
  ).body.version;
  expect(version.definition.nodes[0].config.tools[0].contractFingerprint).toMatch(/^[a-f0-9]{64}$/);
  const latest = (await api.get(`/api/workflows/${draft.workflowId}`).expect(200)).body.workflow;
  toolAllowed = false;
  await api
    .post(`/api/workflows/${draft.workflowId}/node-test`)
    .send({ expectedRevision: latest.revision, nodeId: 'llm', inputs: { text: 'query' } })
    .expect(403);
  await api
    .post(`/api/workflows/${draft.workflowId}/publish`)
    .send({ expectedRevision: latest.revision })
    .expect(403);
  expect(mcpCall).not.toHaveBeenCalled();
  expect(
    (await api.get(`/api/workflows/${draft.workflowId}/versions`).expect(200)).body.versions,
  ).toHaveLength(1);
});

test('model service ObjectId bindings are sealed as stable string identities without changing ownership', async () => {
  const binding: ModelServiceCredentialBinding = {
    modelServiceId: new mongoose.Types.ObjectId(),
    modelCredentialOwnerUserId: new mongoose.Types.ObjectId(),
    modelCredentialOwnerTenantId: actor.tenantId,
  };
  jest.spyOn(deps, 'resolveModelBinding').mockResolvedValue(binding);
  const api = request(app());
  const draft = (
    await api
      .post('/api/workflows')
      .send({ name: 'Native model binding', definition: llmGraph() })
      .expect(201)
  ).body.workflow;
  const version = (
    await api
      .post(`/api/workflows/${draft.workflowId}/publish`)
      .send({ expectedRevision: draft.revision })
      .expect(200)
  ).body.version;
  expect(version.definition.nodes[0].config.modelCredential).toEqual({
    modelServiceId: binding.modelServiceId.toString(),
    modelCredentialOwnerUserId: binding.modelCredentialOwnerUserId.toString(),
    modelCredentialOwnerTenantId: actor.tenantId,
  });
});

test('V2 migration is a scoped preview then an idempotent new draft; original JSON and publications remain untouched', async () => {
  const api = request(app());
  const definition = llmGraph();
  definition.nodes.unshift({
    id: 'empty_legacy',
    name: '旧空节点',
    type: 'domain',
    inputs: {},
    config: {
      skillId: 'a'.repeat(24),
      revisionId: 'b'.repeat(24),
      includeInstructions: false,
      resourceKeys: [],
      capabilityKeys: [],
      mappingIds: [],
      parameters: {},
    },
  });
  definition.edges.unshift({ source: 'empty_legacy', target: 'llm' });
  const source = (
    await api.post('/api/workflows').send({ name: '迁移来源', definition }).expect(201)
  ).body.workflow;
  const body = { workflowId: source.workflowId, revision: source.revision };
  const preview = (await api.post('/api/workflows/v2-migration').send(body).expect(200)).body;
  expect(preview.plan.status).toBe('SAFE');
  const migrate = { ...body, apply: true, sourceDigest: preview.plan.sourceDigest };
  const first = (await api.post('/api/workflows/v2-migration').send(migrate).expect(200)).body
    .workflow;
  const repeated = (await api.post('/api/workflows/v2-migration').send(migrate).expect(200)).body
    .workflow;
  expect(first.workflowId).toBe(repeated.workflowId);
  expect(first.workflowId).not.toBe(source.workflowId);
  expect(first.definition.nodes.some((node: WorkflowNode) => node.type === 'domain')).toBe(false);
  expect(
    (await api.get(`/api/workflows/${source.workflowId}`).expect(200)).body.workflow.definition,
  ).toEqual(source.definition);
  const audit = await mongoose.connection.collection('workflowv2migrations').findOne({
    tenantId: actor.tenantId,
    userId: actor.userId,
    targetWorkflowId: first.workflowId,
  });
  expect(JSON.parse(audit!.originalJson)).toEqual(source.definition);
  expect(
    await mongoose.connection
      .collection('workflowv2migrations')
      .countDocuments({ targetWorkflowId: first.workflowId }),
  ).toBe(1);
  await api
    .post('/api/workflows/v2-migration')
    .send({ ...migrate, sourceDigest: '0'.repeat(64) })
    .expect(409);
  await request(app({ ...actor, tenantId: 'other' }))
    .post('/api/workflows/v2-migration')
    .send(body)
    .expect(404);
});

test('combined end renders text directly and rejects a forged file reference inside the audited end node', async () => {
  const { api, path, definition, draft, revision, config } = await workbenchFixture();
  const end = definition.nodes.find((node) => node.type === 'output')!;
  if (end.type === 'output') {
    end.config.format = 'combined';
    end.inputs.data = { kind: 'literal', value: { evidence: 'synthetic' } };
  }
  const saved = (
    await api
      .patch(`/api/workflows/${draft.workflowId}`)
      .send({ expectedRevision: draft.revision, name: draft.name, definition })
      .expect(200)
  ).body.workflow;
  let wb = (
    await api
      .put(path)
      .send({
        expectedRevision: revision,
        config: { ...config, workflow: { ...config.workflow, revision: saved.revision } },
      })
      .expect(200)
  ).body.workbench;
  const result = (
    await api
      .post(`${path}/debug`)
      .send({ expectedRevision: wb.revision, text: 'combined result' })
      .expect(200)
  ).body;
  expect(result.status).toBe('SUCCEEDED');
  expect(result.text).toBe('controlled answer');
  expect(result.output.data).toEqual({ evidence: 'synthetic' });
  end.inputs.files = { kind: 'literal', value: [{ file_id: randomUUID() }] };
  const changed = (
    await api
      .patch(`/api/workflows/${draft.workflowId}`)
      .send({ expectedRevision: saved.revision, name: draft.name, definition })
      .expect(200)
  ).body.workflow;
  wb = (
    await api
      .put(path)
      .send({
        expectedRevision: wb.revision,
        config: { ...wb.config, workflow: { ...wb.config.workflow, revision: changed.revision } },
      })
      .expect(200)
  ).body.workbench;
  const denied = (
    await api
      .post(`${path}/debug`)
      .send({ expectedRevision: wb.revision, text: 'forged file' })
      .expect(200)
  ).body;
  expect(denied.status).toBe('FAILED');
  expect(denied.errorCode).toBe('WORKFLOW_FILE_FORBIDDEN');
  expect(denied.files).toEqual([]);
  const node = (
    await api.get(`/api/workflows/runs/${denied.runId}/nodes`).expect(200)
  ).body.nodes.find((node: { nodeId: string }) => node.nodeId === 'output');
  expect(node.status).toBe('FAILED');
});

test('workflow applications create one draft, publish exact Start settings and isolate later edits', async () => {
  const api = request(app());
  const path = `/api/workflows/agents/${assistantId}/workbench`;
  const initial = (await api.get(path).expect(200)).body.workbench;
  await api
    .put(path)
    .send({
      expectedRevision: initial.revision,
      config: { ...initial.config, workflow: undefined },
    })
    .expect(200);
  let wb = (
    await api
      .post(path + '/application')
      .send({ avatar: { kind: 'preset', key: 'analysis' } })
      .expect(200)
  ).body.workbench;
  const id = wb.config.workflow.workflowId;
  const repeated = (
    await api
      .post(path + '/application')
      .send({})
      .expect(200)
  ).body.workbench;
  expect(repeated.config.workflow.workflowId).toBe(id);
  expect(repeated.revision).toBe(wb.revision);
  let draft = (await api.get(`/api/workflows/${id}`).expect(200)).body.workflow;
  expect(draft.definition.nodes.map((node: WorkflowNode) => node.type)).toEqual([
    'entry',
    'input',
    'output',
    'end',
  ]);
  expect(draft.definition.edges).toEqual([
    { source: 'start', target: 'input' },
    { source: 'input', target: 'output' },
    { source: 'output', target: 'end' },
  ]);
  const invalid = structuredClone(draft.definition);
  invalid.edges.pop();
  await api
    .patch(`/api/workflows/${id}`)
    .send({ name: draft.name, definition: invalid, expectedRevision: draft.revision })
    .expect(200);
  draft.revision += 1;
  await api
    .post(path + '/application/sync')
    .send({ expectedRevision: wb.revision, workflowRevision: draft.revision, publish: true })
    .expect(400);
  wb = (await api.get(path).expect(200)).body.workbench;
  expect(wb.published).toBeUndefined();
  draft.definition.nodes[0].config.greeting = 'Welcome from Start';
  draft.definition.nodes[2].inputs = {
    text: { kind: 'node', nodeId: 'input', path: 'text' },
    data: { kind: 'node', nodeId: 'input', path: '' },
  };
  draft = (
    await api
      .patch(`/api/workflows/${id}`)
      .send({
        name: 'Unified application',
        description: 'Exact version',
        expectedRevision: draft.revision,
        definition: draft.definition,
      })
      .expect(200)
  ).body.workflow;
  wb = (
    await api
      .post(path + '/application/sync')
      .send({ expectedRevision: wb.revision, workflowRevision: draft.revision, publish: true })
      .expect(200)
  ).body.workbench;
  const release = wb.published;
  const publishedDraft = (await api.get(`/api/workflows/${id}`).expect(200)).body.workflow;
  expect(release.versionId).toBe(publishedDraft.publishedVersionId);
  expect(wb.config.greeting).toBe('Welcome from Start');
  expect(
    await tenantStorage.run(actor, () =>
      integration.resolvePublishedAgent(chatRequest(), fixtureAgent),
    ),
  ).toMatchObject({ greeting: 'Welcome from Start', name: 'Unified application' });
  const debug = (
    await api
      .post(path + '/debug')
      .send({
        expectedRevision: wb.revision,
        text: 'actual input',
        input: { current_time: 'forged', current_date: 'forged', time_zone: 'forged' },
      })
      .expect(200)
  ).body;
  expect(debug.status).toBe('SUCCEEDED');
  expect(debug.output.data).toMatchObject({ text: 'actual input', time_zone: 'Asia/Shanghai' });
  expect(debug.output.data.current_time).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  expect(debug.output.data.current_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  const graph = publishedDraft.definition;
  graph.nodes[0].config.greeting = 'Only the draft';
  graph.nodes[2].inputs.text = { kind: 'literal', value: 'Draft answer' };
  const changed = (
    await api
      .patch(`/api/workflows/${id}`)
      .send({
        name: publishedDraft.name,
        definition: graph,
        expectedRevision: publishedDraft.revision,
      })
      .expect(200)
  ).body.workflow;
  wb = (
    await api
      .post(path + '/application/sync')
      .send({ expectedRevision: wb.revision, workflowRevision: changed.revision })
      .expect(200)
  ).body.workbench;
  expect(wb.config.greeting).toBe('Only the draft');
  await api
    .put(path)
    .send({
      expectedRevision: wb.revision,
      config: { ...wb.config, applicationVersion: undefined },
    })
    .expect(409);
  await api
    .post(path + '/publish')
    .send({ expectedRevision: wb.revision })
    .expect(409);
  expect(wb.published.versionId).toBe(release.versionId);
  expect(
    (
      await tenantStorage.run(actor, () =>
        integration.resolvePublishedAgent(chatRequest(), fixtureAgent),
      )
    ).greeting,
  ).toBe('Welcome from Start');
  await api
    .post(path + '/application/sync')
    .send({ expectedRevision: wb.revision - 1, workflowRevision: changed.revision, publish: true })
    .expect(409);
  assistantOwner = false;
  await api
    .post(path + '/application')
    .send({})
    .expect(403);
  assistantOwner = true;
  await request(app({ ...actor, tenantId: 'another-tenant' }))
    .post(path + '/application')
    .send({})
    .expect(403);
});

test('opening a legacy agent forks its graph without changing the published reference or original workflow', async () => {
  const { api, path, draft } = await workbenchFixture();
  const before = (await api.get(path).expect(200)).body.workbench;
  const published = (
    await api
      .post(path + '/publish')
      .send({ expectedRevision: before.revision })
      .expect(200)
  ).body.workbench;
  const opened = (
    await api
      .post(path + '/application')
      .send({})
      .expect(200)
  ).body.workbench;
  expect(opened.config.workflow.workflowId).not.toBe(draft.workflowId);
  expect(opened.published.versionId).toBe(published.published.versionId);
  const graph = (await api.get(`/api/workflows/${opened.config.workflow.workflowId}`).expect(200))
    .body.workflow.definition;
  expect(graph.nodes.find((node: WorkflowNode) => node.type === 'llm').config.prompt).toBe(
    'published prompt',
  );
  expect(graph.nodes.find((node: WorkflowNode) => node.type === 'entry').config.greeting).toBe(
    before.config.greeting,
  );
  expect(
    (await api.get(`/api/workflows/${draft.workflowId}`).expect(200)).body.workflow.revision,
  ).toBe(draft.revision);
});

test.each(['read'] as const)(
  'a flow manager preparation failure is FAILED before an upstream %s call',
  async (effect) => {
    const definition = mcpGraph();
    const node = definition.nodes[0];
    if (node.type === 'mcp') node.config.effect = effect;
    await bound(definition);
    jest.spyOn(deps, 'flow').mockImplementationOnce(() => {
      throw new Error('controlled flow preparation failure');
    });
    const active = await attach();
    const result = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
      active.client.sendCompletion(),
    );
    expect(result.metadata.workflowRun).toMatchObject({
      status: 'FAILED',
      errorCode: 'WORKFLOW_MCP_PRECALL_UNAVAILABLE',
    });
    expect(mcpCall).not.toHaveBeenCalled();
    expect(streamWorkflowModel).not.toHaveBeenCalled();
  },
);

const attachmentPolicy = {
  enabled: true,
  kinds: ['document', 'image'] as Array<'document' | 'image'>,
  maxFiles: 2,
  maxBytes: 1024 * 1024,
  maxTextChars: 15000,
  allowFileOnly: true,
};
function attachmentGraph(): WorkflowDefinition {
  const graph = llmGraph();
  graph.nodes.unshift({
    id: 'input',
    name: '输入',
    type: 'start',
    inputs: {},
    config: {
      fields: [{ name: 'text', type: 'string', required: true }],
      attachments: attachmentPolicy,
    },
  });
  const node = graph.nodes[1];
  if (node.type !== 'llm') throw new Error('LLM required');
  node.config.receiveAttachments = true;
  node.inputs.files = { kind: 'node', nodeId: 'input', path: 'files' };
  graph.edges.unshift({ source: 'input', target: 'llm' });
  return graph;
}
test('formal workflow chat accepts a document-only turn and resolves persisted text by real owner and tenant', async () => {
  await bound(attachmentGraph());
  const fileId = randomUUID();
  await mongoose.connection.collection('files').insertOne({
    file_id: fileId,
    user: actor.userId,
    tenantId: actor.tenantId,
    source: 'text',
    context: 'message_attachment',
    filename: 'synthetic.txt',
    type: 'text/plain',
    bytes: 32,
    filepath: 'text',
    text: 'SYNTHETIC ATTACHMENT EVIDENCE 9381',
  });
  const req = chatRequest('') as ServerRequest & { body: { files: Array<{ file_id: string }> } };
  req.body.files = [{ file_id: fileId }];
  const active = await attach(req);
  const result = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
    active.client.sendCompletion(),
  );
  expect(result.metadata.workflowRun.status).toBe('SUCCEEDED');
  const modelInput = (streamWorkflowModel as jest.Mock).mock.calls.at(-1)[0];
  expect(modelInput.inputs.files).toEqual([
    { file_id: fileId, filename: 'synthetic.txt', type: 'text/plain', bytes: 32, kind: 'document' },
  ]);
  const content = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
    modelInput.attachments(),
  );
  expect(content.text).toContain('SYNTHETIC ATTACHMENT EVIDENCE 9381');
  expect(JSON.stringify(content)).not.toContain('filepath');
  await mongoose.connection.collection('files').deleteOne({ file_id: fileId });
  await expect(
    tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
      modelInput.attachments(),
    ),
  ).rejects.toThrow('WORKFLOW_ATTACHMENT_FORBIDDEN');
});

test.each(['other-user', 'other-tenant'])(
  'attachment IDs cannot cross %s boundaries',
  async (boundary) => {
    await bound(attachmentGraph());
    const fileId = randomUUID();
    await mongoose.connection.collection('files').insertOne({
      file_id: fileId,
      user: boundary === 'other-user' ? 'another-owner' : actor.userId,
      tenantId: boundary === 'other-tenant' ? 'another-tenant' : actor.tenantId,
      source: 'text',
      context: 'message_attachment',
      filename: 'private.txt',
      type: 'text/plain',
      bytes: 12,
      filepath: 'text',
      text: 'PRIVATE',
    });
    const req = chatRequest('') as ServerRequest & { body: { files: Array<{ file_id: string }> } };
    req.body.files = [{ file_id: fileId }];
    const active = await attach(req);
    const result = await tenantStorage.run({ tenantId: actor.tenantId, userId: actor.userId }, () =>
      active.client.sendCompletion(),
    );
    expect(result.metadata.workflowRun).toMatchObject({
      status: 'FAILED',
      errorCode: 'WORKFLOW_ATTACHMENT_FORBIDDEN',
    });
    expect(streamWorkflowModel).not.toHaveBeenCalled();
  },
);

test('owner catalog keeps editable metadata but chat greeting and starters always come from the published configuration', async () => {
  await bound();
  const api = request(app());
  const path = `/api/workflows/agents/${assistantId}/workbench`;
  const initial = (await api.get(path).expect(200)).body.workbench;
  await api
    .put(path)
    .send({
      expectedRevision: initial.revision,
      config: {
        ...initial.config,
        greeting: 'UNPUBLISHED GREETING',
        conversation_starters: ['UNPUBLISHED QUESTION'],
      },
    })
    .expect(200);
  const req = chatRequest();
  const [decorated] = await tenantStorage.run(
    { tenantId: actor.tenantId, userId: actor.userId },
    () => integration.decorateAgents(req, [fixtureAgent]),
  );
  expect(decorated.greeting).toBe(initial.config.greeting);
  expect(decorated.conversation_starters).toEqual(initial.config.conversation_starters);
  expect(decorated.greeting).not.toContain('UNPUBLISHED');
  expect(decorated.workbench!.draftRevision).toBeGreaterThan(
    decorated.workbench!.publishedRevision!,
  );
});

function interactiveGraph(): WorkflowDefinition {
  const definition = createChatflowDefinition();
  const [start, input, output, end] = definition.nodes;
  if (start.type !== 'entry' || output.type !== 'output')
    throw new Error('Unexpected Chatflow skeleton');
  start.config = { greeting: '你好，请说出城市和指标。', conversationStarters: ['查询武汉 AQI'] };
  const [query, model] = mcpGraph().nodes;
  model.inputs.reply = { kind: 'node', nodeId: 'ask', path: 'reply' };
  definition.nodes = [
    start,
    input,
    query,
    {
      id: 'ask',
      name: 'Query result',
      type: 'output',
      config: { format: 'structured', waitForReply: { question: '要继续分析吗？' } },
      inputs: { data: { kind: 'node', nodeId: 'mcp', path: '' } },
    },
    {
      id: 'choice',
      name: 'Reply condition',
      type: 'condition',
      config: { operator: 'equals' },
      inputs: {
        left: { kind: 'node', nodeId: 'ask', path: 'reply' },
        right: { kind: 'literal', value: '继续分析' },
      },
    },
    model,
    { ...output, inputs: { text: { kind: 'node', nodeId: model.id, path: 'text' } } },
    { ...end, id: 'analysis_end' },
    {
      id: 'ack',
      name: 'Data only',
      type: 'output',
      config: {},
      inputs: { text: { kind: 'literal', value: '查询完成。' } },
    },
    end,
  ];
  definition.edges = [
    { source: start.id, target: input.id },
    { source: input.id, target: query.id },
    { source: query.id, target: 'ask' },
    { source: 'ask', target: 'choice' },
    { source: 'choice', target: model.id, sourceHandle: 'true' },
    { source: 'choice', target: 'ack', sourceHandle: 'false' },
    { source: model.id, target: output.id },
    { source: output.id, target: 'analysis_end' },
    { source: 'ack', target: end.id },
  ];
  return definition;
}

test.each([
  ['继续分析', 'controlled answer', 'analysis_end', 'end', 1],
  ['只看数据', '查询完成。', 'end', 'analysis_end', 0],
])(
  'Chatflow resumes the fixed version exactly once for %s after reconnect',
  async (answer, response, reached, skipped, modelCalls) => {
    // MCP and the model are fixtures; the router, repository and state transitions use MongoDB.
    const definition = interactiveGraph();
    await bound(definition);
    const projected = await tenantStorage.run(actor, () =>
      integration.resolvePublishedAgent(chatRequest(), fixtureAgent),
    );
    expect(projected.greeting).toBe('你好，请说出城市和指标。');
    expect(projected.conversation_starters).toEqual(['查询武汉 AQI']);
    expect(await mongoose.models.WorkflowRun.countDocuments()).toBe(0);
    expect(mcpCall).not.toHaveBeenCalled();
    expect(streamWorkflowModel).not.toHaveBeenCalled();

    const conversationId = randomUUID();
    const firstRequest = chatRequest('2026-11-05 武汉 AQI');
    const first = await attach(firstRequest, conversationId);
    const initial = await tenantStorage.run(actor, () => first.client.sendCompletion());
    const run = initial.metadata.workflowRun;
    expect(run.status).toBe('WAITING_INPUT');
    expect(initial.completion).toHaveLength(1);
    const [data, question] = initial.completion[0].text.split('\n\n');
    expect(JSON.parse(data).structuredContent).toEqual({ total: 5 });
    expect(question).toBe('要继续分析吗？');
    expect(initial.metadata.workflowWelcome).toBe(projected.greeting);
    expect(mcpCall).toHaveBeenCalledTimes(1);
    expect(streamWorkflowModel).not.toHaveBeenCalled();
    expect(
      await mongoose.models.WorkflowNode.exists({ runId: run.runId, nodeId: 'choice' }),
    ).toBeNull();

    const path = `/api/workflows/agents/${assistantId}/chat/${conversationId}/waiting`;
    const repeatedTurn = await attach(firstRequest, conversationId);
    repeatedTurn.client.responseMessageId = 'same-user-turn-second-delivery';
    await expect(
      tenantStorage.run(actor, () => repeatedTurn.client.sendCompletion()),
    ).rejects.toThrow('WORKFLOW_DUPLICATE_TURN');
    const blocked = await attach(chatRequest('unrelated new request'), conversationId);
    blocked.client.responseMessageId = 'unrelated-response';
    await expect(tenantStorage.run(actor, () => blocked.client.sendCompletion())).rejects.toThrow(
      'WORKFLOW_CHAT_BUSY',
    );
    await request(app({ ...actor, userId: 'other-user' }))
      .get(path)
      .expect(200, { run: null });
    await bound(llmGraph(), 1);
    await mongoose.disconnect();
    await mongoose.connect(mongo.getUri());
    integration = createWorkflowIntegration(
      deps as Parameters<typeof createWorkflowIntegration>[0],
    );
    const status = (await request(app()).get(path).expect(200)).body.run;
    expect(status).toMatchObject({
      runId: run.runId,
      versionId: run.versionId,
      deliveryMessageId: 'controlled-response',
      waiting: { nodeId: 'ask', fields: ['reply'], revision: 1 },
    });
    expect(mcpCall).toHaveBeenCalledTimes(1);

    const reply = chatRequest(answer);
    reply.body.parentMessageId = status.deliveryMessageId;
    Object.assign(reply.body, {
      workflowReply: {
        runId: status.runId,
        revision: status.waiting.revision,
        questionMessageId: status.deliveryMessageId,
      },
    });
    const firstClaim = await attach(reply, conversationId);
    const duplicate = await attach(reply, conversationId);
    firstClaim.client.responseMessageId = 'reply-response';
    duplicate.client.responseMessageId = 'duplicate-response';
    const results = await tenantStorage.run(actor, () =>
      Promise.allSettled([firstClaim.client.sendCompletion(), duplicate.client.sendCompletion()]),
    );
    const successes = results.flatMap((result) =>
      result.status === 'fulfilled' ? [result.value] : [],
    );
    expect(successes).toHaveLength(1);
    expect(successes[0].metadata.workflowRun).toMatchObject({
      runId: run.runId,
      versionId: run.versionId,
      status: 'SUCCEEDED',
    });
    expect(successes[0].completion).toEqual([{ type: 'text', text: response }]);
    expect(successes[0].metadata.workflowWelcome).toBeUndefined();
    expect(mcpCall).toHaveBeenCalledTimes(1);
    expect(streamWorkflowModel).toHaveBeenCalledTimes(modelCalls);
    expect(
      await mongoose.models.WorkflowNode.exists({
        runId: run.runId,
        nodeId: reached,
        status: 'SUCCEEDED',
      }),
    ).not.toBeNull();
    expect(
      await mongoose.models.WorkflowNode.exists({
        runId: run.runId,
        nodeId: skipped,
        status: 'SKIPPED',
      }),
    ).not.toBeNull();
    await request(app()).get(path).expect(200, { run: null });
    await expect(tenantStorage.run(actor, () => duplicate.client.sendCompletion())).rejects.toThrow(
      'WORKFLOW_RESUME_CONFLICT',
    );
  },
);

test('a fresh Chatflow turn receives scoped history and query parameters in its actual model input', async () => {
  const definition = createChatflowDefinition();
  const [start, input, output, end] = definition.nodes;
  const [query, model] = mcpGraph().nodes;
  definition.nodes = [
    start,
    input,
    query,
    model,
    { ...output, inputs: { text: { kind: 'node', nodeId: model.id, path: 'text' } } },
    end,
  ];
  definition.edges = definition.nodes.slice(1).map((node, index) => ({
    source: definition.nodes[index].id,
    target: node.id,
  }));
  await bound(definition);
  const conversationId = randomUUID();
  const req = chatRequest('2026-11-05 武汉 AQI');
  const first = await attach(req, conversationId);
  const original = await tenantStorage.run(actor, () => first.client.sendCompletion());
  const messages = mongoose.connection.collection('messages');
  const ownFile = randomUUID();
  const foreignFile = randomUUID();
  await mongoose.connection.collection('files').insertMany([
    {
      tenantId: actor.tenantId,
      user: actor.userId,
      file_id: ownFile,
      filename: 'owned.pdf',
      type: 'application/pdf',
      text: 'private document content',
    },
    {
      tenantId: actor.tenantId,
      user: 'different-user',
      file_id: foreignFile,
      filename: 'foreign.pdf',
      type: 'application/pdf',
    },
  ]);
  await messages.insertMany([
    {
      ...actor,
      user: actor.userId,
      conversationId,
      messageId: req.body.messageId,
      isCreatedByUser: true,
      text: req.body.text,
      files: [{ file_id: ownFile }, { file_id: foreignFile }],
    },
    {
      ...actor,
      user: actor.userId,
      conversationId,
      messageId: 'controlled-response',
      parentMessageId: req.body.messageId,
      isCreatedByUser: false,
      text: '',
      content: original.completion,
      metadata: original.metadata,
    },
  ]);
  const next = chatRequest('那宜昌呢？');
  next.body.parentMessageId = 'controlled-response';
  const followup = await attach(next, conversationId);
  followup.client.responseMessageId = 'followup-response';
  const continued = await tenantStorage.run(actor, () => followup.client.sendCompletion());
  expect(continued.metadata.workflowRun.status).toBe('SUCCEEDED');
  expect(continued.metadata.workflowRun.runId).not.toBe(original.metadata.workflowRun.runId);
  const modelInput = (streamWorkflowModel as jest.Mock).mock.calls.at(-1)[0];
  expect(modelInput.inputs.text).toBe('那宜昌呢？');
  expect(modelInput.referenceContext).toContain('User: 2026-11-05 武汉 AQI');
  expect(modelInput.referenceContext).toContain('Assistant: controlled answer');
  expect(modelInput.referenceContext).toContain(`${original.metadata.workflowRun.runId}:mcp`);
  expect(modelInput.referenceContext).toContain('Asia/Shanghai');
  expect(modelInput.referenceContext).toContain('owned.pdf');
  expect(modelInput.referenceContext).not.toContain('foreign.pdf');
  expect(modelInput.referenceContext).not.toContain('private document content');
  expect(await mongoose.models.WorkflowRun.countDocuments({ conversationId })).toBe(2);
});

test('cancelled waiting Chatflow permits a distinct new task and rejects the old reply', async () => {
  await bound(interactiveGraph());
  const conversationId = randomUUID();
  const first = await attach(chatRequest(), conversationId);
  const opened = await tenantStorage.run(actor, () => first.client.sendCompletion());
  const { runId } = opened.metadata.workflowRun;
  await request(app()).post(`/api/workflows/runs/${runId}/cancel`).send({}).expect(200);
  await request(app())
    .get(`/api/workflows/runs/${runId}`)
    .expect(200)
    .expect(({ body }) => expect(body.run.status).toBe('CANCELLED'));
  const late = chatRequest('继续分析');
  Object.assign(late.body, {
    workflowReply: { runId, revision: 1, questionMessageId: 'controlled-response' },
  });
  const stale = await attach(late, conversationId);
  await expect(tenantStorage.run(actor, () => stale.client.sendCompletion())).rejects.toThrow(
    'WORKFLOW_RESUME_CONFLICT',
  );
  const fresh = await attach(chatRequest('新任务'), conversationId);
  fresh.client.responseMessageId = 'fresh-response';
  const reopened = await tenantStorage.run(actor, () => fresh.client.sendCompletion());
  expect(reopened.metadata.workflowRun).toMatchObject({ status: 'WAITING_INPUT' });
  expect(reopened.metadata.workflowRun.runId).not.toBe(runId);
  expect(mcpCall).toHaveBeenCalledTimes(2);
});

test.each([
  [{ code: 200, message: 'ok', total: 0, data: [] }, 'WORKFLOW_MCP_NO_DATA'],
  [{ code: 503, message: 'upstream error', data: null }, 'WORKFLOW_MCP_TOOL_FAILED'],
])(
  'Chatflow stops before analysis and retains the simulated MCP receipt for %s',
  async (envelope, code) => {
    await bound(interactiveGraph());
    mcpCall.mockImplementationOnce(async (request) => {
      const receipt = {
        content: [{ type: 'text', text: JSON.stringify(envelope) }],
        structuredContent: envelope,
      };
      request.onDispatch?.();
      request.onUpstreamResult?.(receipt);
      request.onResult?.(receipt);
      return {};
    });
    const conversationId = randomUUID();
    const first = await attach(chatRequest(), conversationId);
    const failure = await tenantStorage.run(actor, () => first.client.sendCompletion());
    expect(failure.metadata.workflowRun).toMatchObject({ status: 'FAILED', errorCode: code });
    const failedQuery = await mongoose.models.WorkflowNode.findOne({
      runId: failure.metadata.workflowRun.runId,
      nodeId: 'mcp',
    }).lean();
    expect(JSON.parse(failedQuery.outputJson).structuredContent).toEqual(envelope);
    expect(streamWorkflowModel).not.toHaveBeenCalled();
    const next = await attach(chatRequest('another query'), conversationId);
    next.client.responseMessageId = 'next-query';
    const waiting = await tenantStorage.run(actor, () => next.client.sendCompletion());
    expect(waiting.metadata.workflowRun.status).toBe('WAITING_INPUT');
    expect(waiting.metadata.workflowRun.runId).not.toBe(failure.metadata.workflowRun.runId);
  },
);

test('a selected path can reach End silently and still accept a new chat turn', async () => {
  const definition = createChatflowDefinition();
  definition.nodes = definition.nodes.filter((node) => node.type !== 'output');
  definition.edges = [
    { source: 'start', target: 'input' },
    { source: 'input', target: 'end' },
  ];
  await bound(definition);
  const conversationId = randomUUID();
  const first = await attach(chatRequest(), conversationId);
  const result = await tenantStorage.run(actor, () => first.client.sendCompletion());
  expect(result.metadata.workflowRun.status).toBe('SUCCEEDED');
  expect(result.completion).toEqual([{ type: 'text', text: '' }]);
  expect(streamWorkflowModel).not.toHaveBeenCalled();
  expect(mcpCall).not.toHaveBeenCalled();
  const next = await attach(chatRequest('next'), conversationId);
  next.client.responseMessageId = 'next-silent';
  const second = await tenantStorage.run(actor, () => next.client.sendCompletion());
  expect(second.metadata.workflowRun.status).toBe('SUCCEEDED');
  expect(second.metadata.workflowRun.runId).not.toBe(result.metadata.workflowRun.runId);
});

test('a model failure after a confirmed reply fails the pinned Run without closing the session', async () => {
  await bound(interactiveGraph());
  const conversationId = randomUUID();
  const first = await attach(chatRequest(), conversationId);
  const opened = await tenantStorage.run(actor, () => first.client.sendCompletion());
  const { runId } = opened.metadata.workflowRun;
  const reply = chatRequest('继续分析');
  Object.assign(reply.body, {
    workflowReply: { runId, revision: 1, questionMessageId: 'controlled-response' },
  });
  const resumed = await attach(reply, conversationId);
  resumed.client.responseMessageId = 'failed-analysis';
  jest
    .mocked(streamWorkflowModel)
    .mockRejectedValueOnce(new WorkflowError('WORKFLOW_MODEL_FAILED'));
  const failed = await tenantStorage.run(actor, () => resumed.client.sendCompletion());
  expect(failed.metadata.workflowRun).toMatchObject({
    runId,
    status: 'FAILED',
    errorCode: 'WORKFLOW_MODEL_FAILED',
  });
  expect(failed.completion[0].text).not.toContain('controlled answer');
  expect(mcpCall).toHaveBeenCalledTimes(1);
  const next = await attach(chatRequest('new task'), conversationId);
  next.client.responseMessageId = 'new-query';
  const pending = await tenantStorage.run(actor, () => next.client.sendCompletion());
  expect(pending.metadata.workflowRun.status).toBe('WAITING_INPUT');
  expect(pending.metadata.workflowRun.runId).not.toBe(runId);
});
