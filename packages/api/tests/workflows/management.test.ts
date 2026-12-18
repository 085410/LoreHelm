jest.mock('@langchain/mistralai', () => ({}));
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  createModels,
  createWorkflowModels,
  createAgentWorkbenchModel,
  tenantStorage,
} from '@lorehelm/data-schemas';
import type { Agent, WorkflowDefinition, WorkflowIdentity } from '@lorehelm/data-provider';
import type { ServerRequest } from '../../src/types';
import { createWorkflowIntegration } from '../../src/workflows/integration';
import { createWorkflowService } from '../../src/workflows/service';
import { createWorkflowManagement, copyWorkflowDefinition } from '../../src/workflows/management';
import { stopFixtureMongo } from '../fixtures/providers';

jest.setTimeout(30000);
const tenant = 'resource-management-fixture';
const owner = { tenantId: tenant, userId: String(new mongoose.Types.ObjectId()) };
const peer = { tenantId: tenant, userId: String(new mongoose.Types.ObjectId()) };
const outsider = {
  tenantId: 'other-tenant-fixture',
  userId: String(new mongoose.Types.ObjectId()),
};
const sharedAgent = {
  id: 'agent_workflow_acl_fixture',
  tenantId: tenant,
  author: peer.userId,
  name: 'Controlled shared consumer',
  workflowRequired: true,
} as Agent;
const graph = (text = 'fixture'): WorkflowDefinition => ({
  schemaVersion: 1,
  nodes: [
    {
      id: 'input',
      name: '输入',
      type: 'start',
      inputs: {},
      config: { fields: [{ name: 'text', type: 'string', required: true }] },
    },
    {
      id: 'output',
      name: '输出',
      type: 'output',
      inputs: { text: { kind: 'node', nodeId: 'input', path: 'text' } },
      config: { format: 'combined' },
    },
  ],
  edges: [{ source: 'input', target: 'output' }],
});
let mongo: MongoMemoryServer;
let integration: ReturnType<typeof createWorkflowIntegration>;
let toolAllowed = true;
const scoped = <T>(who: WorkflowIdentity, fn: () => T) => tenantStorage.run(who, fn);
const service = () =>
  createWorkflowService(mongoose, { preparePublication: async (_actor, definition) => definition });
const management = () => createWorkflowManagement(mongoose);
function app(who = owner) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, {
      user: { id: who.userId, tenantId: who.tenantId, role: 'USER' },
      config: {},
    });
    tenantStorage.run(who, next);
  });
  app.use('/api/workflows', integration.router);
  return app;
}
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  createWorkflowModels(mongoose);
  createAgentWorkbenchModel(mongoose);
  await mongoose.connection.collection('users').insertMany(
    [owner, peer, outsider].map((u, i) => ({
      _id: new mongoose.Types.ObjectId(u.userId),
      tenantId: u.tenantId,
      name: `Fixture ${i}`,
    })),
  );
  integration = createWorkflowIntegration({
    auth: (_q, _s, n) => n(),
    config: (_q, _s, n) => n(),
    canManage: async () => false,
    canAuthor: async () => true,
    canAuthorDomain: async () => false,
    canRunCode: async () => true,
    refreshUser: async (req: ServerRequest) => req.user!,
    loadAssistant: async (id: string) => (id === sharedAgent.id ? sharedAgent : null),
    canAccessAssistant: async (req: ServerRequest) => req.user?.id === peer.userId,
    freshModel: jest.fn(),
    resolveModelBinding: async () => undefined,
    preflightModel: jest.fn(),
    recordUsage: jest.fn(),
    permissions: () => ({ canCallTool: async () => false }),
    mcpContext: jest.fn(),
    registry: () => ({ getServerConfig: async () => null }) as never,
    manager: jest.fn(),
    flow: jest.fn(),
    db: {},
    pluginTools: {
      list: async () => [],
      resolve: async () => {
        if (!toolAllowed) throw new Error('Controlled unavailable tool');
        throw new Error('Tool not admitted');
      },
      prepare: jest.fn(),
      execute: jest.fn(),
    },
  });
});
afterAll(async () => {
  await mongoose.disconnect();
  await stopFixtureMongo(mongo);
});
async function draft(name = 'Workflow') {
  return (
    await request(app())
      .post('/api/workflows')
      .send({ name, description: 'Controlled fixture', definition: graph() })
      .expect(201)
  ).body.workflow;
}

test('draft can save without output binding, but validate/publish fail and immutable V1 remains after draft edit', async () => {
  const empty = graph();
  empty.nodes[1].inputs = {};
  const saved = (
    await request(app())
      .post('/api/workflows')
      .send({ name: 'Empty output', definition: empty })
      .expect(201)
  ).body.workflow;
  const result = (
    await request(app()).post(`/api/workflows/${saved.workflowId}/validate`).expect(200)
  ).body;
  expect(result.valid).toBe(false);
  expect(result.issues[0]).toMatchObject({
    path: 'nodes.1.inputs',
    message: 'WORKFLOW_OUTPUT_BINDING_REQUIRED',
  });
  await request(app())
    .post(`/api/workflows/${saved.workflowId}/publish`)
    .send({ expectedRevision: saved.revision })
    .expect(400);
  const initial = await draft('Version test');
  const version = (
    await request(app())
      .post(`/api/workflows/${initial.workflowId}/publish`)
      .send({ expectedRevision: initial.revision })
      .expect(200)
  ).body.version;
  const latest = (await request(app()).get(`/api/workflows/${initial.workflowId}`).expect(200)).body
    .workflow;
  await request(app())
    .patch(`/api/workflows/${initial.workflowId}`)
    .send({
      name: initial.name,
      expectedRevision: latest.revision,
      definition: {
        ...graph(),
        nodes: graph().nodes.map((n) => ({ ...n, name: n.name + ' new' })),
      },
    })
    .expect(200);
  const reread = await scoped(owner, () => service().getVersion(owner, version.versionId));
  expect(reread.definition.nodes[0].name).toBe('输入');
  const rows = (await request(app()).get('/api/workflows').expect(200)).body.workflows;
  expect(rows.find((r) => r.workflowId === initial.workflowId)).toMatchObject({
    publishedVersion: 1,
    hasUnpublishedChanges: true,
  });
});

test('direct user ACL enforces view/use/edit, isolates tenant and owner operations, and revocation invalidates use', async () => {
  const initial = await draft('Shared fixture');
  const version = (
    await request(app())
      .post(`/api/workflows/${initial.workflowId}/publish`)
      .send({ expectedRevision: initial.revision })
      .expect(200)
  ).body.version;
  const route = `/api/workflows/${initial.workflowId}`;
  await request(app(peer)).get(route).expect(404);
  await request(app())
    .put(`${route}/shares/${peer.userId}`)
    .send({ permission: 'view' })
    .expect(200);
  const shared = (await request(app(peer)).get('/api/workflows/shared').expect(200)).body.workflows;
  expect(shared).toHaveLength(1);
  expect(shared[0].permissions).toEqual({ view: true, use: false, edit: false, manage: false });
  await request(app(peer))
    .patch(route)
    .send({ name: initial.name, definition: graph(), expectedRevision: 2 })
    .expect(403);
  await expect(
    scoped(peer, () => service().getVersion(peer, version.versionId)),
  ).rejects.toMatchObject({ status: 403 });
  await request(app(peer))
    .put(`${route}/shares/${owner.userId}`)
    .send({ permission: 'edit' })
    .expect(403);
  await request(app())
    .put(`${route}/shares/${outsider.userId}`)
    .send({ permission: 'view' })
    .expect(400);
  await request(app(outsider)).get(route).expect(404);
  await request(app())
    .put(`${route}/shares/${peer.userId}`)
    .send({ permission: 'use' })
    .expect(200);
  expect(
    (await request(app(peer)).get('/api/workflows/reusable').expect(200)).body.workflows.some(
      (r) => r.versionId === version.versionId,
    ),
  ).toBe(true);
  expect((await scoped(peer, () => service().getVersion(peer, version.versionId))).versionId).toBe(
    version.versionId,
  );
  await request(app())
    .put(`${route}/shares/${peer.userId}`)
    .send({ permission: 'edit' })
    .expect(200);
  await request(app(peer))
    .patch(route)
    .send({ name: initial.name, definition: graph(), expectedRevision: 2 })
    .expect(200);
  await request(app(peer))
    .delete(route)
    .send({ expectedRevision: 3, confirmName: initial.name })
    .expect(403);
  await request(app()).put(`${route}/shares/${peer.userId}`).send({ permission: null }).expect(200);
  expect(
    (await request(app(peer)).get('/api/workflows/shared').expect(200)).body.workflows,
  ).toHaveLength(0);
  await expect(
    scoped(peer, () => service().getVersion(peer, version.versionId)),
  ).rejects.toMatchObject({ status: 404 });
});

test('copy creates independent IDs and bindings without ACL or credentials; validation failure leaves no partial record', async () => {
  const initial = await draft('Copy source');
  await request(app())
    .put(`/api/workflows/${initial.workflowId}/shares/${peer.userId}`)
    .send({ permission: 'view' })
    .expect(200);
  const copied = (
    await request(app())
      .post(`/api/workflows/${initial.workflowId}/copy`)
      .send({
        name: 'Copy source（副本）',
        description: 'New description',
        source: 'draft',
        expectedRevision: initial.revision,
      })
      .expect(201)
  ).body.workflow;
  expect(copied.workflowId).not.toBe(initial.workflowId);
  expect(copied.description).toBe('New description');
  expect(copied.publishedVersionId).toBeUndefined();
  const [start, end] = copied.definition.nodes;
  expect(start.id).not.toBe('input');
  expect(end.id).not.toBe('output');
  expect(end.inputs.text.nodeId).toBe(start.id);
  expect(copied.definition.edges[0]).toEqual({ source: start.id, target: end.id });
  expect(
    (await request(app()).get(`/api/workflows/${copied.workflowId}/shares`).expect(200)).body
      .shares,
  ).toHaveLength(0);
  await request(app())
    .post(`/api/workflows/${initial.workflowId}/copy`)
    .send({ name: copied.name, source: 'draft', expectedRevision: 1 })
    .expect(409);
  const secretGraph = graph();
  secretGraph.nodes.splice(1, 0, {
    id: 'llm',
    name: 'LLM',
    type: 'llm',
    inputs: {},
    config: {
      prompt: 'Fixture',
      modelCredential: {
        modelServiceId: 'not-a-key',
        modelCredentialOwnerTenantId: owner.tenantId,
        modelCredentialOwnerUserId: owner.userId,
      },
    },
  });
  const clean = copyWorkflowDefinition(secretGraph);
  expect(clean.nodes.find((n) => n.type === 'llm')?.config).not.toHaveProperty('modelCredential');
  const denied = await draft('Unavailable source');
  const def = graph();
  def.nodes.splice(1, 0, {
    id: 'plugin',
    name: 'Plugin',
    type: 'tool',
    inputs: {},
    config: { tool: { source: 'builtin', resourceId: 'controlled', operation: 'unavailable' } },
  });
  await request(app())
    .patch(`/api/workflows/${denied.workflowId}`)
    .send({ name: denied.name, definition: def, expectedRevision: 1 })
    .expect(200);
  toolAllowed = false;
  await request(app())
    .post(`/api/workflows/${denied.workflowId}/copy`)
    .send({ name: 'Must not exist', source: 'draft', expectedRevision: 2 })
    .expect(500);
  expect(
    await scoped(owner, () =>
      createWorkflowModels(mongoose).Draft.exists({ name: 'Must not exist' }),
    ),
  ).toBeNull();
});

test('delete blocks assistant/subworkflow/running references and preserves release audit after permitted deletion', async () => {
  const target = await draft('Delete protected');
  const route = `/api/workflows/${target.workflowId}`;
  await mongoose.connection.collection('agents').insertOne({
    tenantId: tenant,
    id: 'agent_fixture',
    name: 'Controlled assistant',
    defaultWorkflowId: target.workflowId,
  });
  expect((await request(app()).get(`${route}/deletion`).expect(200)).body.reasons[0].code).toBe(
    'WORKFLOW_REFERENCED_BY_ASSISTANT',
  );
  await request(app())
    .delete(route)
    .send({ expectedRevision: 1, confirmName: target.name })
    .expect(409);
  await mongoose.connection.collection('agents').deleteOne({ id: 'agent_fixture' });
  const version = (
    await request(app()).post(`${route}/publish`).send({ expectedRevision: 1 }).expect(200)
  ).body.version;
  const child = graph();
  child.nodes.splice(1, 0, {
    id: 'child',
    name: 'Child',
    type: 'subworkflow',
    inputs: {},
    config: { workflowId: target.workflowId, versionId: version.versionId, digest: version.digest },
  });
  const parent = await scoped(owner, () =>
    service().saveDraft(owner, { name: 'Parent', definition: child }),
  );
  expect((await request(app()).get(`${route}/deletion`).expect(200)).body.reasons[0].code).toBe(
    'WORKFLOW_REFERENCED_BY_WORKFLOW',
  );
  await scoped(owner, () =>
    management().remove(owner, parent.workflowId, parent.revision, parent.name),
  );
  const run = await scoped(owner, () =>
    service().repository.create(
      { ...owner, assistantId: 'agent_fixture', conversationId: 'fixture', messageId: 'fixture' },
      version,
    ),
  );
  await request(app())
    .delete(route)
    .send({ expectedRevision: 2, confirmName: target.name })
    .expect(409);
  await scoped(owner, () => service().repository.finish(owner, run.runId, 'SUCCEEDED'));
  const result = (
    await request(app())
      .delete(route)
      .send({ expectedRevision: 2, confirmName: target.name })
      .expect(200)
  ).body;
  expect(result).toMatchObject({ deleted: true, retainedVersions: 1, retainedRuns: 1 });
  expect(
    await scoped(owner, () =>
      createWorkflowModels(mongoose).Version.exists({ versionId: version.versionId }),
    ),
  ).toBeTruthy();
  expect((await scoped(owner, () => service().getRun(owner, run.runId))).status).toBe('SUCCEEDED');
  await request(app()).get(route).expect(404);
});

test('required input/output nodes cannot be removed from a saved graph and own releases are reusable without an assistant binding', async () => {
  const initial = await draft('Required nodes');
  for (const type of ['start', 'output']) {
    const definition = graph();
    definition.nodes = definition.nodes.filter((n) => n.type !== type);
    definition.edges = [];
    const result = await request(app())
      .patch(`/api/workflows/${initial.workflowId}`)
      .send({ name: initial.name, expectedRevision: 1, definition })
      .expect(400);
    expect(result.body.error).toBe('WORKFLOW_REQUIRED_NODE');
  }
  const version = (
    await request(app())
      .post(`/api/workflows/${initial.workflowId}/publish`)
      .send({ expectedRevision: 1 })
      .expect(200)
  ).body.version;
  expect(
    (await request(app()).get('/api/workflows/reusable').expect(200)).body.workflows.some(
      (r) => r.versionId === version.versionId,
    ),
  ).toBe(true);
});

test('revoking workflow use permission also rejects a consumer assistant already published from that shared workflow', async () => {
  const source = await draft('Revocable shared entry');
  const version = (
    await request(app())
      .post(`/api/workflows/${source.workflowId}/publish`)
      .send({ expectedRevision: 1 })
      .expect(200)
  ).body.version;
  await request(app())
    .put(`/api/workflows/${source.workflowId}/shares/${peer.userId}`)
    .send({ permission: 'use' })
    .expect(200);
  const path = `/api/workflows/agents/${sharedAgent.id}/workbench`;
  const initial = (await request(app(peer)).get(path).expect(200)).body.workbench;
  const saved = (
    await request(app(peer))
      .put(path)
      .send({
        expectedRevision: initial.revision,
        config: {
          ...initial.config,
          promptContextVersion: 2,
          workflow: {
            kind: 'published',
            workflowId: source.workflowId,
            versionId: version.versionId,
          },
        },
      })
      .expect(200)
  ).body.workbench;
  const publication = (
    await request(app(peer))
      .post(path + '/publish')
      .send({ expectedRevision: saved.revision })
      .expect(200)
  ).body.workbench.published;
  const sealed = await scoped(peer, () => service().getVersion(peer, publication.versionId));
  expect(sealed.sourceWorkflowRefs).toContainEqual({
    workflowId: source.workflowId,
    versionId: version.versionId,
  });
  await request(app())
    .put(`/api/workflows/${source.workflowId}/shares/${peer.userId}`)
    .send({ permission: null })
    .expect(200);
  const req = {
    user: { id: peer.userId, tenantId: tenant, role: 'USER' },
    config: {},
    body: { text: 'Must not be delivered' },
  } as ServerRequest;
  const oldSend = jest.fn();
  const client = {
    conversationId: 'acl-revoked-fixture',
    responseMessageId: 'acl-revoked-message',
    contentParts: [] as Array<{ type: 'text'; text: string }>,
    buildMessages: jest.fn(),
    sendCompletion: oldSend,
  };
  const result = await scoped(peer, async () => {
    const attached = await integration.attach({
      req,
      agent: sharedAgent,
      principal: {} as never,
      signal: new AbortController().signal,
      createClient: () => client,
    });
    expect(attached).toBe(client);
    return attached!.sendCompletion();
  });
  expect(oldSend).not.toHaveBeenCalled();
  expect(result.metadata.workflowRun.status).not.toBe('SUCCEEDED');
  expect(result.metadata.workflowRun.errorCode).toBe('WORKFLOW_NOT_FOUND');
  expect(result.completion[0].text).not.toContain('Must not be delivered');
});
