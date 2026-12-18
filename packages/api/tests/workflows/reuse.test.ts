jest.mock('@langchain/mistralai', () => ({}));
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createWorkflowModels, tenantStorage } from '@lorehelm/data-schemas';
import { PermissionBits } from '@lorehelm/data-provider';
import type {
  Agent,
  WorkflowDefinition,
  WorkflowToolDescriptor,
  WorkflowVersion,
  WorkflowNode,
} from '@lorehelm/data-provider';
import type { ServerRequest } from '../../src/types';
import { createWorkflowService } from '../../src/workflows/service';
import { createWorkbenchService } from '../../src/workflows/workbench';
import { createWorkflowIntegration } from '../../src/workflows/integration';
import { stopFixtureMongo } from '../fixtures/providers';

// Real Mongo index creation and several HTTP publication round trips run while
// the Plus build/tests may share this host; retain a finite integration budget.
jest.setTimeout(30000);

// Real persistence, publication, HTTP reuse and execution authorization. Only the
// external tool boundary is controlled; no model, Sandbox or business tool is called.
const owner = { tenantId: 'shared-reuse-fixture', userId: 'source-owner' };
const consumer = { ...owner, userId: 'consumer-owner' };
const sourceId = 'agent_source-assistant';
const ancestorId = 'agent_ancestor-assistant';
const targetId = 'agent_target-assistant';
const agents = new Map(
  [sourceId, ancestorId, targetId].map((id) => [
    id,
    {
      id,
      tenantId: owner.tenantId,
      author: id === targetId ? consumer.userId : owner.userId,
      sourceType: 'TENANT_MANAGED',
      name: id,
      workflowRequired: true,
    } as Agent,
  ]),
);
const descriptor: WorkflowToolDescriptor = {
  ref: {
    source: 'builtin',
    resourceId: 'controlled-fixture',
    operation: 'read',
    version: '1',
    digest: 'd'.repeat(64),
  },
  resourceName: 'Fixture',
  name: 'read',
  description: 'No external effect',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' } },
    required: ['query'],
    additionalProperties: false,
  },
  output: { kind: 'schema', schema: { type: 'object', properties: { text: { type: 'string' } } } },
  adapter: 'fixture',
  dependency: { status: 'READY' },
  network: 'local',
  effect: 'artifact',
};
const graph = (text: string): WorkflowDefinition => ({
  schemaVersion: 1,
  nodes: [
    {
      id: 'tool',
      name: 'Controlled tool',
      type: 'tool',
      config: { tool: descriptor.ref },
      inputs: { query: { kind: 'literal', value: text } },
    },
    {
      id: 'output',
      name: 'Output',
      type: 'output',
      config: {},
      inputs: { text: { kind: 'node', nodeId: 'tool', path: 'text' } },
    },
  ],
  edges: [{ source: 'tool', target: 'output' }],
});
let mongo: MongoMemoryServer;
let integration: ReturnType<typeof createWorkflowIntegration>;
let sourceAllowed = true;
let ancestorAllowed = true;
let revokeDuringTool: string | undefined;
const committed = jest.fn();
const access = jest.fn(async (req: ServerRequest, agent: Agent, permission: number) => {
  if (agent.tenantId !== req.user!.tenantId) return false;
  if (permission === PermissionBits.EDIT) return String(agent.author) === req.user!.id;
  if (agent.id === sourceId) return sourceAllowed;
  if (agent.id === ancestorId) return ancestorAllowed;
  return true;
});
const execute = jest.fn(async (_req, _ref, ctx, authorize) => {
  await authorize();
  if (revokeDuringTool === sourceId) sourceAllowed = false;
  if (revokeDuringTool === ancestorId) ancestorAllowed = false;
  await authorize(); // Represents the mandatory check immediately before a file/external commit.
  committed(ctx.idempotencyKey);
  return { output: { text: ctx.inputs.query }, files: [] };
});
const deps = {
  auth: (_req, _res, next) => next(),
  config: (_req, _res, next) => next(),
  canManage: async () => false,
  canAuthor: async () => true,
  canAuthorDomain: async () => false,
  canRunCode: async () => true,
  refreshUser: async (req: ServerRequest) => req.user!,
  loadAssistant: async (id: string, tenantId: string) =>
    tenantId === owner.tenantId ? agents.get(id) || null : null,
  canAccessAssistant: access,
  freshModel: jest.fn(),
  resolveModelBinding: async () => undefined,
  preflightModel: jest.fn(),
  recordUsage: jest.fn(),
  permissions: () => ({ canCallTool: async () => false }),
  mcpContext: jest.fn(),
  registry: jest.fn(),
  manager: jest.fn(),
  flow: jest.fn(),
  db: {},
  pluginTools: {
    list: async () => [descriptor],
    resolve: async () => descriptor,
    prepare: async () => descriptor.ref,
    execute,
  },
};
const scoped = <T>(identity: typeof owner, operation: () => T): T =>
  tenantStorage.run(identity, operation);
const workflows = () =>
  createWorkflowService(mongoose, { preparePublication: async (_actor, definition) => definition });
const benches = () => createWorkbenchService(mongoose);
function app(identity = consumer) {
  const application = express();
  application.use(express.json());
  application.use((req, _res, next) => {
    Object.assign(req, {
      user: { id: identity.userId, tenantId: identity.tenantId, role: 'USER' },
      config: {},
    });
    tenantStorage.run(identity, next);
  });
  application.use('/api/workflows', integration.router);
  return application;
}
async function sourceRelease(label: string, existingRevision?: number): Promise<WorkflowVersion> {
  return scoped(owner, async () => {
    const version = await workflows().sealDefinition(owner, {
      name: label,
      definition: graph(label),
      purpose: 'dependency',
      sourceRevision: existingRevision || 1,
      sourceAssistantIds: [ancestorId],
    });
    const initial = await benches().get(owner, agents.get(sourceId)!);
    const saved = await benches().save(owner, sourceId, existingRevision || initial.revision, {
      ...initial.config,
      mode: 'workflow',
      workflow: { kind: 'published', workflowId: version.workflowId, versionId: version.versionId },
    });
    await benches().commit(owner, sourceId, saved.revision, saved.config, version);
    return version;
  });
}
async function reuse(version: WorkflowVersion, sourceAssistantId = sourceId) {
  const api = request(app());
  const path = `/api/workflows/agents/${targetId}/workbench`;
  const initial = (await api.get(path).expect(200)).body.workbench;
  await api
    .put(path)
    .send({
      expectedRevision: initial.revision,
      config: {
        ...initial.config,
        mode: 'workflow',
        workflow: {
          kind: 'published',
          workflowId: version.workflowId,
          versionId: version.versionId,
          sourceAssistantId,
        },
      },
    })
    .expect(200);
  return {
    api,
    path,
    publish: () => api.post(path + '/publish').send({ expectedRevision: initial.revision + 1 }),
  };
}
async function sourcePromptRelease(): Promise<WorkflowVersion> {
  const api = request(app(owner));
  const definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [
      {
        id: 'report',
        name: 'Published report',
        type: 'llm',
        inputs: { text: { kind: 'literal', value: 'Controlled publication fixture' } },
        config: {
          prompt: 'Source base prompt remains fixed.',
          promptRole: 'report',
          model: { provider: 'fixture-provider', model: 'fixture-model', model_parameters: {} },
        },
      },
      {
        id: 'output',
        name: 'Output',
        type: 'output',
        inputs: { text: { kind: 'node', nodeId: 'report', path: 'text' } },
        config: {},
      },
    ],
    edges: [{ source: 'report', target: 'output' }],
  };
  const draft = (
    await api.post('/api/workflows').send({ name: 'Prompt source', definition }).expect(201)
  ).body.workflow;
  const path = `/api/workflows/agents/${sourceId}/workbench`;
  const initial = (await api.get(path).expect(200)).body.workbench;
  const saved = (
    await api
      .put(path)
      .send({
        expectedRevision: initial.revision,
        config: {
          ...initial.config,
          workflow: { kind: 'draft', workflowId: draft.workflowId, revision: draft.revision },
          prompts: {
            ...initial.config.prompts,
            goal: 'Source fixed goal',
            outputPreferences: 'Source fixed report format',
            constraints: 'Source fixed data constraint',
          },
          promptBindings: {
            goalNodeIds: ['report'],
            inputNodeIds: [],
            outputNodeIds: ['report'],
            constraintNodeIds: ['report'],
          },
        },
      })
      .expect(200)
  ).body.workbench;
  const published = (
    await api
      .post(path + '/publish')
      .send({ expectedRevision: saved.revision })
      .expect(200)
  ).body.workbench.published;
  return scoped(owner, () => workflows().getVersion(owner, published.versionId));
}
function parentGraph(
  child: WorkflowVersion,
  overrides: Partial<Extract<WorkflowNode, { type: 'subworkflow' }>['config']> = {},
): WorkflowDefinition {
  return {
    schemaVersion: 1,
    nodes: [
      {
        id: 'shared_child',
        name: 'Fixed shared child',
        type: 'subworkflow',
        inputs: { text: { kind: 'input', path: 'text' } },
        config: {
          workflowId: child.workflowId,
          versionId: child.versionId,
          digest: child.digest,
          sourceAssistantId: sourceId,
          ...overrides,
        },
      },
      {
        id: 'output',
        name: 'Parent output',
        type: 'output',
        inputs: { text: { kind: 'node', nodeId: 'shared_child', path: '' } },
        config: {},
      },
    ],
    edges: [{ source: 'shared_child', target: 'output' }],
  };
}
async function parentFixture(definition: WorkflowDefinition) {
  const api = request(app());
  const draft = (
    await api
      .post('/api/workflows')
      .send({ name: 'Parent workflow fixture', definition })
      .expect(201)
  ).body.workflow;
  const path = `/api/workflows/agents/${targetId}/workbench`;
  const initial = (await api.get(path).expect(200)).body.workbench;
  const saved = (
    await api
      .put(path)
      .send({
        expectedRevision: initial.revision,
        config: {
          ...initial.config,
          workflow: { kind: 'draft', workflowId: draft.workflowId, revision: draft.revision },
        },
      })
      .expect(200)
  ).body.workbench;
  return {
    api,
    draft,
    path,
    publish: () => api.post(path + '/publish').send({ expectedRevision: saved.revision }),
  };
}
async function turn() {
  const req = {
    user: { id: consumer.userId, tenantId: consumer.tenantId, role: 'USER' },
    config: {},
    body: { text: 'fixture question' },
  } as ServerRequest;
  const oldSend = jest.fn();
  const client = {
    conversationId: `conversation-${randomUUID()}`,
    responseMessageId: randomUUID(),
    contentParts: [] as Array<{ type: 'text'; text: string }>,
    buildMessages: jest.fn(),
    sendCompletion: oldSend,
  };
  return scoped(consumer, async () => {
    const attached = await integration.attach({
      req,
      agent: agents.get(targetId)!,
      principal: {} as never,
      signal: new AbortController().signal,
      createClient: () => client,
    });
    expect(attached).toBe(client);
    const result = await attached!.sendCompletion();
    expect(oldSend).not.toHaveBeenCalled();
    return result;
  });
}
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  integration = createWorkflowIntegration(deps as Parameters<typeof createWorkflowIntegration>[0]);
}, 30000);
beforeEach(async () => {
  sourceAllowed = true;
  ancestorAllowed = true;
  revokeDuringTool = undefined;
  jest.clearAllMocks();
  for (const model of Object.values(createWorkflowModels(mongoose))) await model.deleteMany({});
  await mongoose.models.AgentWorkbench.deleteMany({});
});
afterAll(async () => {
  await mongoose.disconnect();
  await stopFixtureMongo(mongo);
});

test('reuse seals an owned immutable snapshot and preserves the complete source assistant dependency chain', async () => {
  const source = await sourceRelease('fixed source v1');
  const fixture = await reuse(source);
  const response = await fixture.publish().expect(200);
  const imported = await scoped(consumer, () =>
    workflows().getVersion(consumer, response.body.workbench.published.versionId),
  );
  expect(imported.versionId).not.toBe(source.versionId);
  expect(imported.workflowId).not.toBe(source.workflowId);
  expect(imported.sourceAssistantIds).toEqual([sourceId, ancestorId]);
  expect(imported.definition).toEqual(source.definition);
  await expect(
    scoped(consumer, () => workflows().getVersion(consumer, source.versionId)),
  ).rejects.toMatchObject({ code: 'WORKFLOW_VERSION_NOT_FOUND' });
  const result = await turn();
  expect(result.metadata.workflowRun.status).toBe('SUCCEEDED');
  expect(result.completion[0].text).toBe('fixed source v1');
  expect(committed).toHaveBeenCalledTimes(1);
});

test('republishing the source keeps historical fixed publication refs and existing consumers on their selected version', async () => {
  const first = await sourceRelease('fixed source v1');
  const existingConsumer = await reuse(first);
  const pinned = (await existingConsumer.publish().expect(200)).body.workbench.published;
  const firstWorkbench = await scoped(owner, () => benches().get(owner, agents.get(sourceId)!));
  const second = await sourceRelease('new source v2', firstWorkbench.revision);
  const saved = await mongoose.models.AgentWorkbench.findOne({
    tenantId: owner.tenantId,
    assistantId: sourceId,
  }).lean();
  expect(saved.publicationRefs).toEqual(
    expect.arrayContaining([
      { workflowId: first.workflowId, versionId: first.versionId, ownerUserId: owner.userId },
      { workflowId: second.workflowId, versionId: second.versionId, ownerUserId: owner.userId },
    ]),
  );
  expect((await scoped(owner, () => benches().release(owner, sourceId)))?.versionId).toBe(
    second.versionId,
  );
  expect((await scoped(consumer, () => benches().release(consumer, targetId)))?.versionId).toBe(
    pinned.versionId,
  );
  expect((await turn()).completion[0].text).toBe('fixed source v1');
  const fixture = await reuse(first);
  await fixture.publish().expect(200);
  expect((await turn()).completion[0].text).toBe('fixed source v1');
  expect(
    (await scoped(owner, () => workflows().getVersion(owner, first.versionId))).definition,
  ).toEqual(first.definition);
});

test('a visible assistant does not grant arbitrary unpublished workflow version reuse', async () => {
  await sourceRelease('published');
  const ungranted = await scoped(owner, () =>
    workflows().sealDefinition(owner, {
      name: 'private ungranted',
      definition: graph('private'),
      purpose: 'dependency',
      sourceRevision: 1,
    }),
  );
  const fixture = await reuse(ungranted);
  const response = await fixture.publish().expect(403);
  expect(response.body.error).toBe('WORKFLOW_REUSE_FORBIDDEN');
  expect(await scoped(consumer, () => benches().release(consumer, targetId))).toBeUndefined();
});

test.each([sourceId, ancestorId])(
  'revoking %s during a tool call is rechecked before commit in the shared execution callback',
  async (id) => {
    const source = await sourceRelease('authorized data');
    await (await reuse(source)).publish().expect(200);
    revokeDuringTool = id;
    const result = await turn();
    expect(result.metadata.workflowRun.status).toBe('UNKNOWN');
    expect(result.metadata.workflowRun.errorCode).toBe('WORKFLOW_ASSISTANT_FORBIDDEN');
    expect(committed).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.completion[0].text).not.toContain('authorized data');
    const checks = access.mock.calls.filter(
      (call) => call[1].id === id && call[2] === PermissionBits.VIEW,
    );
    expect(checks.length).toBeGreaterThanOrEqual(3);
  },
);

test('HTTP-published fixed child executes through the real engine with root-parent-child audit links and the real caller', async () => {
  const child = await sourceRelease('fixed child v1');
  const fixture = await parentFixture(parentGraph(child));
  const parentPublication = (await fixture.publish().expect(200)).body.workbench.published;
  const sourceBench = await scoped(owner, () => benches().get(owner, agents.get(sourceId)!));
  await sourceRelease('source child v2', sourceBench.revision);
  const result = await turn();
  expect(result.metadata.workflowRun.status).toBe('SUCCEEDED');
  expect(result.completion[0].text).toBe('fixed child v1');
  expect(execute).toHaveBeenCalledTimes(1);
  const root = (
    await fixture.api.get('/api/workflows/runs/' + result.metadata.workflowRun.runId).expect(200)
  ).body.run;
  expect(root).toMatchObject({
    rootRunId: root.runId,
    versionId: parentPublication.versionId,
    status: 'SUCCEEDED',
    depth: 0,
    assistantId: targetId,
  });
  expect(root.parentRunId).toBeUndefined();
  const records = await mongoose.models.WorkflowRun.find({
    tenantId: consumer.tenantId,
    userId: consumer.userId,
    rootRunId: root.runId,
  }).lean();
  expect(records).toHaveLength(2);
  const nested = records.find((record) => record.parentRunId === root.runId)!;
  expect(nested).toMatchObject({
    parentRunId: root.runId,
    parentNodeId: 'shared_child',
    rootRunId: root.runId,
    depth: 1,
    workflowId: child.workflowId,
    versionId: child.versionId,
    assistantId: targetId,
    status: 'SUCCEEDED',
    userId: consumer.userId,
    tenantId: consumer.tenantId,
  });
  const childRun = (await fixture.api.get('/api/workflows/runs/' + nested.runId).expect(200)).body
    .run;
  expect(childRun).toMatchObject({
    rootRunId: root.runId,
    parentRunId: root.runId,
    parentNodeId: 'shared_child',
    depth: 1,
    versionId: child.versionId,
  });
  const events = (
    await fixture.api.get(`/api/workflows/runs/${root.runId}/events?limit=100`).expect(200)
  ).body.events;
  expect(events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        nodeId: 'shared_child',
        nodeType: 'subworkflow',
        childRunId: nested.runId,
        activityType: 'subworkflow',
        status: 'SUCCEEDED',
      }),
    ]),
  );
  const childEvents = (
    await fixture.api.get(`/api/workflows/runs/${nested.runId}/events?limit=100`).expect(200)
  ).body.events;
  expect(childEvents).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        runId: nested.runId,
        rootRunId: root.runId,
        parentRunId: root.runId,
        nodeId: 'tool',
        status: 'SUCCEEDED',
      }),
    ]),
  );
  const call = execute.mock.calls[0][2];
  expect(call.identity).toMatchObject({
    tenantId: consumer.tenantId,
    userId: consumer.userId,
    assistantId: targetId,
    parentRunId: root.runId,
    parentNodeId: 'shared_child',
    rootRunId: root.runId,
  });
  expect(call.versionId).toBe(child.versionId);
  expect(call.runId).toBe(nested.runId);
  expect(nested.messageId).not.toBe(root.messageId);
  expect(call.identity.messageId).toBe(root.messageId);
  await request(app(owner))
    .get('/api/workflows/runs/' + nested.runId)
    .expect(404);
});

test('an incorrect child digest is rejected at HTTP publication without changing the saved draft or creating a release', async () => {
  const child = await sourceRelease('digest-bound child');
  const fixture = await parentFixture(
    parentGraph(child, {
      digest: child.digest === 'a'.repeat(64) ? 'b'.repeat(64) : 'a'.repeat(64),
    }),
  );
  const response = await fixture.publish().expect(409);
  expect(response.body.error).toBe('WORKFLOW_SUBWORKFLOW_VERSION_CHANGED');
  expect(await scoped(consumer, () => benches().release(consumer, targetId))).toBeUndefined();
  expect(
    (await scoped(consumer, () => workflows().getDraft(consumer, fixture.draft.workflowId)))
      .revision,
  ).toBe(1);
  expect(
    await mongoose.models.WorkflowVersion.countDocuments({
      tenantId: consumer.tenantId,
      ownerUserId: consumer.userId,
    }),
  ).toBe(0);
  expect(execute).not.toHaveBeenCalled();
});

test('an owned debug snapshot cannot be published as an executable child', async () => {
  const debug = await scoped(consumer, () =>
    workflows().sealDefinition(consumer, {
      name: 'Debug only',
      definition: graph('debug private'),
      purpose: 'debug',
      sourceRevision: 1,
    }),
  );
  const definition = parentGraph(debug);
  delete (definition.nodes[0] as Extract<WorkflowNode, { type: 'subworkflow' }>).config
    .sourceAssistantId;
  const fixture = await parentFixture(definition);
  const response = await fixture.publish().expect(409);
  expect(response.body.error).toBe('WORKFLOW_SUBWORKFLOW_VERSION_CHANGED');
  expect(await scoped(consumer, () => benches().release(consumer, targetId))).toBeUndefined();
  expect(execute).not.toHaveBeenCalled();
});

test('an owned dependency snapshot still requires a real published assistant reference before child use', async () => {
  const ungranted = await scoped(consumer, () =>
    workflows().sealDefinition(consumer, {
      name: 'Unpublished dependency',
      definition: graph('not granted'),
      purpose: 'dependency',
      sourceRevision: 1,
    }),
  );
  const definition = parentGraph(ungranted);
  delete (definition.nodes[0] as Extract<WorkflowNode, { type: 'subworkflow' }>).config
    .sourceAssistantId;
  const fixture = await parentFixture(definition);
  const response = await fixture.publish().expect(403);
  expect(response.body.error).toBe('WORKFLOW_SUBWORKFLOW_NOT_PUBLISHED');
  expect(execute).not.toHaveBeenCalled();
});

test('VIEW of a source assistant does not grant unreferenced child versions through the subworkflow path', async () => {
  await sourceRelease('actual published child');
  const privateVersion = await scoped(owner, () =>
    workflows().sealDefinition(owner, {
      name: 'Private ungranted child',
      definition: graph('private child'),
      purpose: 'dependency',
      sourceRevision: 1,
    }),
  );
  const fixture = await parentFixture(parentGraph(privateVersion));
  const response = await fixture.publish().expect(403);
  expect(response.body.error).toBe('WORKFLOW_REUSE_FORBIDDEN');
  expect(execute).not.toHaveBeenCalled();
});

test.each([sourceId, ancestorId])(
  'source permission denial for %s refuses parent publication before any child dispatch',
  async (id) => {
    const child = await sourceRelease('publication gate');
    const fixture = await parentFixture(parentGraph(child));
    if (id === sourceId) sourceAllowed = false;
    else ancestorAllowed = false;
    const response = await fixture.publish().expect(403);
    expect(response.body.error).toBe('WORKFLOW_ASSISTANT_FORBIDDEN');
    expect(execute).not.toHaveBeenCalled();
    expect(await scoped(consumer, () => benches().release(consumer, targetId))).toBeUndefined();
    expect(
      await mongoose.models.WorkflowVersion.countDocuments({
        tenantId: consumer.tenantId,
        ownerUserId: consumer.userId,
      }),
    ).toBe(0);
  },
);

test.each([sourceId, ancestorId])(
  'revoking %s after parent publication prevents child tool dispatch',
  async (id) => {
    const child = await sourceRelease('never leak child data');
    const fixture = await parentFixture(parentGraph(child));
    await fixture.publish().expect(200);
    if (id === sourceId) sourceAllowed = false;
    else ancestorAllowed = false;
    const result = await turn();
    expect(result.metadata.workflowRun).toMatchObject({
      status: 'FAILED',
      errorCode: 'WORKFLOW_ASSISTANT_FORBIDDEN',
    });
    expect(execute).not.toHaveBeenCalled();
    expect(committed).not.toHaveBeenCalled();
    expect(result.completion[0].text).not.toContain('never leak child data');
    expect(
      await mongoose.models.WorkflowRun.countDocuments({
        parentRunId: result.metadata.workflowRun.runId,
      }),
    ).toBe(0);
    const root = await scoped(consumer, () =>
      workflows().getRun(consumer, result.metadata.workflowRun.runId),
    );
    expect(root.status).toBe('FAILED');
  },
);

test.each([sourceId, ancestorId])(
  'child-specific tool authorization rechecks %s during execution before commit',
  async (id) => {
    const child = await sourceRelease('child output must stay private');
    await (await parentFixture(parentGraph(child))).publish().expect(200);
    revokeDuringTool = id;
    const result = await turn();
    expect(result.metadata.workflowRun.status).toBe('UNKNOWN');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(committed).not.toHaveBeenCalled();
    expect(result.completion[0].text).not.toContain('child output must stay private');
    const nested = await mongoose.models.WorkflowRun.findOne({
      parentRunId: result.metadata.workflowRun.runId,
    }).lean();
    expect(nested).toMatchObject({
      status: 'UNKNOWN',
      errorCode: 'WORKFLOW_ASSISTANT_FORBIDDEN',
      parentNodeId: 'shared_child',
      versionId: child.versionId,
      rootRunId: result.metadata.workflowRun.runId,
    });
  },
);

test('revoking an imported root source during a child tool call rechecks inherited sources absent from the child version', async () => {
  const publishOwned = async (assistantId: string, definition: WorkflowDefinition) =>
    scoped(owner, async () => {
      const version = await workflows().sealDefinition(owner, {
        name: assistantId,
        definition,
        purpose: 'dependency',
        sourceRevision: 1,
      });
      const initial = await benches().get(owner, agents.get(assistantId)!);
      const saved = await benches().save(owner, assistantId, initial.revision, {
        ...initial.config,
        workflow: {
          kind: 'published',
          workflowId: version.workflowId,
          versionId: version.versionId,
        },
      });
      await benches().commit(owner, assistantId, saved.revision, saved.config, version);
      return version;
    });
  // A is imported by the consumer, and A calls B. B does not declare A as an
  // upstream dependency: the running authorization chain must carry A itself.
  const childB = await publishOwned(sourceId, graph('child private result'));
  expect(childB.sourceAssistantIds || []).not.toContain(ancestorId);
  const sourceA = await publishOwned(ancestorId, parentGraph(childB));
  const fixture = await reuse(sourceA, ancestorId);
  const publication = (await fixture.publish().expect(200)).body.workbench.published;
  const imported = await scoped(consumer, () =>
    workflows().getVersion(consumer, publication.versionId),
  );
  expect(imported.sourceAssistantIds).toContain(ancestorId);
  expect(await scoped(owner, () => workflows().getVersion(owner, childB.versionId))).toMatchObject({
    versionId: childB.versionId,
  });

  revokeDuringTool = ancestorId;
  const result = await turn();
  expect(result.metadata.workflowRun).toMatchObject({
    status: 'UNKNOWN',
    errorCode: 'WORKFLOW_SUBWORKFLOW_EXECUTION_UNKNOWN',
  });
  expect(execute).toHaveBeenCalledTimes(1);
  expect(committed).not.toHaveBeenCalled();
  expect(result.completion[0].text).not.toContain('child private result');
  const nested = await mongoose.models.WorkflowRun.findOne({
    parentRunId: result.metadata.workflowRun.runId,
  }).lean();
  expect(nested).toMatchObject({
    versionId: childB.versionId,
    status: 'UNKNOWN',
    errorCode: 'WORKFLOW_ASSISTANT_FORBIDDEN',
  });
  const checks = access.mock.calls.filter(
    (call) => call[1].id === ancestorId && call[2] === PermissionBits.VIEW,
  );
  expect(checks.length).toBeGreaterThanOrEqual(3);
});

test('shared published prompt sections survive HTTP import without consumer overlays', async () => {
  const source = await sourcePromptRelease();
  const sourceReport = source.definition.nodes.find((node) => node.type === 'llm')!;
  expect(sourceReport.config.promptSections).toEqual({
    goal: 'Source fixed goal',
    outputPreferences: 'Source fixed report format',
    constraints: 'Source fixed data constraint',
  });
  const fixture = await reuse(source);
  const saved = (await fixture.api.get(fixture.path).expect(200)).body.workbench;
  expect(
    Object.values(saved.config.promptBindings).every((ids) => (ids as string[]).length === 0),
  ).toBe(true);
  expect(saved.config.prompts.goal).not.toBe(sourceReport.config.promptSections!.goal);
  const published = (await fixture.publish().expect(200)).body.workbench.published;
  const imported = await scoped(consumer, () =>
    workflows().getVersion(consumer, published.versionId),
  );
  expect(imported.definition).toEqual(source.definition);
  expect(imported.digest).toBe(source.digest);
  expect(imported.sourceAssistantIds).toContain(sourceId);
  expect(await scoped(owner, () => workflows().getVersion(owner, source.versionId))).toEqual(
    source,
  );
  expect(deps.freshModel).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
});

test('shared published prompt binding overrides are refused by HTTP without replacing the current release', async () => {
  const source = await sourcePromptRelease();
  const fixture = await reuse(source);
  const published = (await fixture.publish().expect(200)).body.workbench.published;
  const before = await mongoose.models.AgentWorkbench.findOne({
    tenantId: consumer.tenantId,
    assistantId: targetId,
  }).lean();
  const versionsBefore = await mongoose.models.WorkflowVersion.countDocuments({});
  const current = (await fixture.api.get(fixture.path).expect(200)).body.workbench;
  const saved = (
    await fixture.api
      .put(fixture.path)
      .send({
        expectedRevision: current.revision,
        config: {
          ...current.config,
          prompts: { ...current.config.prompts, goal: 'Consumer attempted override' },
          promptBindings: { ...current.config.promptBindings, goalNodeIds: ['report'] },
        },
      })
      .expect(200)
  ).body.workbench;
  const response = await fixture.api
    .post(fixture.path + '/publish')
    .send({ expectedRevision: saved.revision })
    .expect(400);
  expect(response.body.issues).toEqual([
    expect.objectContaining({
      path: 'promptBindings',
      message: expect.stringContaining('自己的工作流草稿'),
    }),
  ]);
  const after = await mongoose.models.AgentWorkbench.findOne({
    tenantId: consumer.tenantId,
    assistantId: targetId,
  }).lean();
  expect(after.publicationJson).toBe(before.publicationJson);
  expect(after.publicationRefs).toEqual(before.publicationRefs);
  expect(await mongoose.models.WorkflowVersion.countDocuments({})).toBe(versionsBefore);
  expect((await scoped(consumer, () => benches().release(consumer, targetId)))?.versionId).toBe(
    published.versionId,
  );
  expect(await scoped(owner, () => workflows().getVersion(owner, source.versionId))).toEqual(
    source,
  );
  expect(deps.freshModel).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
});
