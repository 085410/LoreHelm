import mongoose from 'mongoose';
import express from 'express';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createWorkflowModels, createAgentWorkbenchModel } from '@lorehelm/data-schemas';
import { agentWorkbenchConfigSchema } from '@lorehelm/data-provider';
import type { Agent, WorkflowDefinition } from '@lorehelm/data-provider';
import { createWorkflowService } from '../../src/workflows/service';
import { createWorkbenchService } from '../../src/workflows/workbench';
import { createWorkbenchRouter } from '../../src/workflows/workbenchRoutes';
import { stopFixtureMongo } from '../fixtures/providers';

jest.setTimeout(30000);

const owner = { tenantId: 'workbench-fixture', userId: 'owner' };
const other = { ...owner, userId: 'other' };
const agent = {
  id: 'fixture-agent',
  name: '个人智能体',
  author: owner.userId,
  tenantId: owner.tenantId,
  provider: 'openai',
  model: 'controlled-model',
  instructions: '仅草稿指令',
} as Agent;
let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await stopFixtureMongo(mongo);
});
afterEach(async () => {
  for (const collection of Object.values(mongoose.connection.collections))
    await collection.deleteMany({});
});
const graph = (text: string): WorkflowDefinition => ({
  schemaVersion: 1,
  nodes: [
    {
      id: 'output',
      name: '输出',
      type: 'output',
      inputs: { text: { kind: 'literal', value: text } },
      config: {},
    },
  ],
  edges: [],
});

test('workflow-only draft edits preserve the single fixed published pointer', async () => {
  const bench = createWorkbenchService(mongoose);
  const flows = createWorkflowService(mongoose, {
    preparePublication: async (_actor, value) => value,
  });
  const initial = await bench.get(owner, agent);
  expect(initial.published).toBeUndefined();
  const dependency = await flows.sealDefinition(owner, {
    name: 'snapshot',
    definition: graph('版本一'),
    sourceRevision: 1,
    purpose: 'dependency',
  });
  const configured = await bench.save(owner, agent.id, initial.revision, {
    ...initial.config,
    workflow: {
      kind: 'published',
      workflowId: dependency.workflowId,
      versionId: dependency.versionId,
    },
  });
  const published = await bench.commit(
    owner,
    agent.id,
    configured.revision,
    configured.config,
    dependency,
  );
  expect(published.published?.versionId).toBe(dependency.versionId);
  const draft = await bench.save(owner, agent.id, configured.revision, {
    ...configured.config,
    prompts: { ...configured.config.prompts, goal: '未发布修改' },
  });
  expect(draft.config.prompts.goal).toBe('未发布修改');
  expect(draft.published?.mode).toBe('workflow');
  expect((await bench.release(owner, agent.id))?.config.prompts.goal).toBe(
    configured.config.prompts.goal,
  );
  expect((await flows.getVersion(owner, dependency.versionId)).definition).toEqual(graph('版本一'));
  await expect(
    bench.commit(owner, agent.id, configured.revision, configured.config, dependency),
  ).rejects.toMatchObject({
    code: 'WORKBENCH_CONFLICT',
  });
  expect((await bench.release(owner, agent.id))?.publicationId).toBe(
    published.published?.publicationId,
  );
});

test('debug seals the requested workflow revision without publishing or mutating the draft', async () => {
  const service = createWorkflowService(mongoose, {
    preparePublication: async (_actor, value) => value,
  });
  const draft = await service.saveDraft(owner, {
    name: '测试流程',
    definition: graph('调试修订一'),
  });
  const snapshot = await service.sealSnapshot(owner, {
    workflowId: draft.workflowId,
    expectedRevision: 1,
    purpose: 'debug',
  });
  const after = await service.getDraft(owner, draft.workflowId);
  expect(after.revision).toBe(1);
  expect(after.publishedVersionId).toBeUndefined();
  expect(await service.listVersions(owner, draft.workflowId)).toHaveLength(0);
  await service.saveDraft(owner, {
    workflowId: draft.workflowId,
    name: '测试流程',
    definition: graph('修订二'),
    expectedRevision: 1,
  });
  expect((await service.getVersion(owner, snapshot.versionId)).definition).toEqual(
    graph('调试修订一'),
  );
  await expect(
    service.sealSnapshot(owner, {
      workflowId: draft.workflowId,
      expectedRevision: 1,
      purpose: 'dependency',
    }),
  ).rejects.toMatchObject({ code: 'WORKFLOW_CONFLICT_OR_NOT_FOUND' });
  await expect(service.getVersion(other, snapshot.versionId)).rejects.toMatchObject({
    code: 'WORKFLOW_VERSION_NOT_FOUND',
  });
});

test('dependency validation failure leaves the prior release and saved incomplete draft intact', async () => {
  const bench = createWorkbenchService(mongoose);
  const initial = await bench.get(owner, agent);
  const good = createWorkflowService(mongoose, {
    preparePublication: async (_actor, value) => value,
  });
  const dependency = await good.sealDefinition(owner, {
    name: '已验证',
    definition: graph('旧版本'),
    sourceRevision: 1,
    purpose: 'dependency',
  });
  const configured = await bench.save(owner, agent.id, initial.revision, {
    ...initial.config,
    workflow: {
      kind: 'published',
      workflowId: dependency.workflowId,
      versionId: dependency.versionId,
    },
  });
  await bench.commit(owner, agent.id, configured.revision, configured.config, dependency);
  const draft = await good.saveDraft(owner, {
    name: '工作中',
    definition: { schemaVersion: 1, nodes: [], edges: [] },
  });
  await bench.save(owner, agent.id, configured.revision, {
    ...configured.config,
    workflow: { kind: 'draft', workflowId: draft.workflowId, revision: 1 },
  });
  await expect(
    good.sealSnapshot(owner, {
      workflowId: draft.workflowId,
      expectedRevision: 1,
      purpose: 'dependency',
    }),
  ).rejects.toMatchObject({ code: 'WORKFLOW_INVALID_DEFINITION' });
  expect((await bench.release(owner, agent.id))?.versionId).toBe(dependency.versionId);
  expect((await good.getDraft(owner, draft.workflowId)).definition.nodes).toEqual([]);
});

test('a simple legacy model migrates once to a saved workflow draft without publishing or dynamic tool discovery', async () => {
  const bench = createWorkbenchService(mongoose);
  const first = await bench.get(owner, agent);
  expect(first.config.mode).toBe('workflow');
  expect(first.revision).toBe(2);
  expect(first.migration).toMatchObject({ status: 'READY', from: 'autonomous' });
  expect(first.config.workflow?.kind).toBe('draft');
  expect(first.published).toBeUndefined();
  const draft = await createWorkflowService(mongoose).getDraft(
    owner,
    first.config.workflow!.workflowId,
  );
  const definition = draft.definition;
  const node = definition.nodes.find((value) => value.type === 'agent');
  expect(node?.config.prompt).toBe(agent.instructions);
  expect(node?.config.model).toMatchObject({ provider: agent.provider, model: agent.model });
  expect(node?.config.tools).toEqual([]);
  expect(node?.config.promptRole).toBe('task');
  expect(definition.nodes.some((value) => value.type === 'llm')).toBe(false);
  expect(await createWorkflowService(mongoose).listVersions(owner, draft.workflowId)).toEqual([]);
  const second = await bench.get(owner, agent);
  expect(second.revision).toBe(first.revision);
  expect(second.config.workflow).toEqual(first.config.workflow);
  expect(await mongoose.models.WorkflowDraft.countDocuments({ tenantId: owner.tenantId })).toBe(1);
});

test('new schema and save reject the removed mode and autonomous configuration fields', async () => {
  const config = agentWorkbenchConfigSchema.parse({ name: '仅工作流' });
  expect(config.mode).toBe('workflow');
  expect(agentWorkbenchConfigSchema.safeParse({ ...config, mode: 'autonomous' }).success).toBe(
    false,
  );
  expect(
    agentWorkbenchConfigSchema.safeParse({
      ...config,
      autonomous: { prompt: 'cannot hide old runtime' },
    }).success,
  ).toBe(false);
  const bench = createWorkbenchService(mongoose);
  const initial = await bench.get(owner, agent);
  await expect(
    bench.save(owner, agent.id, initial.revision, { ...config, mode: 'autonomous' } as never),
  ).rejects.toThrow();
  expect((await bench.current(owner, agent.id, initial.revision)).config).toEqual(initial.config);
});

test('an unbound assistant can save an incomplete draft but HTTP publication refuses it without creating versions', async () => {
  const unbound = {
    ...agent,
    id: 'unbound-assistant',
    provider: undefined,
    model: undefined,
  } as Agent;
  const bench = createWorkbenchService(mongoose);
  const initial = await bench.get(owner, unbound);
  expect(initial.config.workflow).toBeUndefined();
  const saved = await bench.save(owner, unbound.id, initial.revision, {
    ...initial.config,
    description: '尚未绑定但可以保存',
  });
  const app = express();
  app.use(express.json());
  const prepare = jest.fn(async (_req, value: WorkflowDefinition) => value);
  const run = jest.fn();
  app.use(
    '/agents/:agentId/workbench',
    createWorkbenchRouter({
      mongoose,
      identity: () => owner,
      editable: async () => unbound,
      prepare,
      run,
    }),
  );
  const response = await request(app)
    .post(`/agents/${unbound.id}/workbench/publish`)
    .send({ expectedRevision: saved.revision })
    .expect(400);
  expect(response.body.error).toBe('WORKBENCH_WORKFLOW_REQUIRED');
  expect(prepare).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  expect(await bench.release(owner, unbound.id)).toBeUndefined();
  expect((await bench.current(owner, unbound.id, saved.revision)).config.description).toBe(
    '尚未绑定但可以保存',
  );
  expect(await mongoose.models.WorkflowVersion.countDocuments({ tenantId: owner.tenantId })).toBe(
    0,
  );
});

test('legacy raw configuration and publication JSON remain byte-for-byte preserved through idempotent safe migration', async () => {
  const bench = createWorkbenchService(mongoose);
  const service = createWorkflowService(mongoose, {
    preparePublication: async (_actor, value) => value,
  });
  const version = await service.sealDefinition(owner, {
    name: '旧发布',
    definition: graph('旧发布内容'),
    sourceRevision: 7,
    purpose: 'dependency',
  });
  const legacy = {
    name: '旧配置',
    mode: 'autonomous',
    autonomous: {
      model: {
        provider: 'openai',
        model: 'controlled-model',
        model_parameters: { temperature: 0.2 },
      },
      prompt: '旧提示词',
      tools: [],
      knowledgeBaseIds: [],
    },
  };
  const configJson = JSON.stringify(legacy, null, 2);
  const publicationJson = JSON.stringify(
    {
      publicationId: 'fixed-old-publication',
      revision: 7,
      mode: 'autonomous',
      publishedAt: new Date().toISOString(),
      workflowId: version.workflowId,
      versionId: version.versionId,
      ownerUserId: owner.userId,
      config: legacy,
    },
    null,
    2,
  );
  await createAgentWorkbenchModel(mongoose).create({
    tenantId: owner.tenantId,
    assistantId: agent.id,
    ownerUserId: owner.userId,
    revision: 7,
    configJson,
    publicationJson,
  });
  const migrated = await bench.get(owner, agent);
  expect(migrated.revision).toBe(8);
  expect(migrated.published?.versionId).toBe(version.versionId);
  expect((await bench.release(owner, agent.id))?.config.workflow).toMatchObject({
    kind: 'published',
    versionId: version.versionId,
  });
  const after = await bench.get(owner, agent);
  expect(after.revision).toBe(migrated.revision);
  expect(after.config.workflow).toEqual(migrated.config.workflow);
  const raw = await mongoose.models.AgentWorkbench.findOne({
    tenantId: owner.tenantId,
    assistantId: agent.id,
  }).lean();
  expect(raw.legacyConfigJson).toBe(configJson);
  expect(raw.legacyPublicationJson).toBe(publicationJson);
  expect(raw.publicationJson).toBe(publicationJson);
  expect(await mongoose.models.WorkflowDraft.countDocuments({ tenantId: owner.tenantId })).toBe(1);
});

test('complex legacy tools and historical Skill references are marked REQUIRED and never silently enabled or published', async () => {
  const bench = createWorkbenchService(mongoose);
  const complex = { ...agent, id: 'complex-legacy', tools: ['legacy-business-tool'] } as Agent;
  const first = await bench.get(owner, complex);
  expect(first.migration).toMatchObject({
    status: 'REQUIRED',
    reason: 'WORKBENCH_LEGACY_RESOURCES_REQUIRE_MAPPING',
  });
  expect(first.config.workflow).toBeUndefined();
  expect(first.published).toBeUndefined();
  const raw = await mongoose.models.AgentWorkbench.findOne({ assistantId: complex.id }).lean();
  expect(JSON.parse(raw.legacyConfigJson).tools).toEqual(['legacy-business-tool']);
  const legacy = {
    name: '旧技能依赖',
    mode: 'autonomous',
    autonomous: {
      model: { provider: 'openai', model: 'controlled-model', model_parameters: {} },
      prompt: 'legacy',
      tools: [{ source: 'skill', resourceId: 'historical-package', operation: 'execute' }],
      knowledgeBaseIds: [],
    },
  };
  await createAgentWorkbenchModel(mongoose).create({
    tenantId: owner.tenantId,
    assistantId: agent.id,
    ownerUserId: owner.userId,
    revision: 1,
    configJson: JSON.stringify(legacy),
  });
  const skill = await bench.get(owner, agent);
  expect(skill.migration?.status).toBe('REQUIRED');
  expect(skill.config.workflow).toBeUndefined();
  expect(await mongoose.models.WorkflowDraft.countDocuments({ tenantId: owner.tenantId })).toBe(0);
  expect(await mongoose.models.WorkflowVersion.countDocuments({ tenantId: owner.tenantId })).toBe(
    0,
  );
});

test('waiting cancellation records a terminal event and drops resumable state', async () => {
  const models = createWorkflowModels(mongoose);
  await models.Run.create({
    ...owner,
    ownerUserId: owner.userId,
    assistantId: agent.id,
    conversationId: 'conversation',
    messageId: 'message',
    runId: 'waiting-run',
    workflowId: 'workflow',
    versionId: 'version',
    version: 1,
    status: 'WAITING_INPUT',
    createdAt: new Date(),
    sequence: 0,
    cancelRequested: false,
    checkpointJson: 'private checkpoint',
    waitingJson: '{}',
  });
  const service = createWorkflowService(mongoose);
  await service.cancelRun(owner, 'waiting-run');
  expect((await service.getRun(owner, 'waiting-run')).status).toBe('CANCELLED');
  const saved = await models.Run.findOne({ runId: 'waiting-run' }).lean();
  expect(saved?.checkpointJson).toBeUndefined();
  expect((await service.listEvents(owner, 'waiting-run')).events[0].status).toBe('CANCELLED');
});

test.each(['rateweave', 'workflow', 'bot'] as const)(
  'preset %s survives draft and published storage without changing an existing release avatar',
  async (key) => {
    const bench = createWorkbenchService(mongoose);
    const flows = createWorkflowService(mongoose, {
      preparePublication: async (_actor, value) => value,
    });
    const initial = await bench.get(owner, agent);
    const version = await flows.sealDefinition(owner, {
      name: 'avatar fixture',
      definition: graph('合成内容'),
      sourceRevision: 1,
      purpose: 'dependency',
    });
    const draft = await bench.save(owner, agent.id, initial.revision, {
      ...initial.config,
      avatar: { kind: 'preset', key },
      workflow: { kind: 'published', workflowId: version.workflowId, versionId: version.versionId },
    });
    await bench.commit(owner, agent.id, draft.revision, draft.config, version);
    const expected =
      key === 'rateweave'
        ? '/assets/agent-presets/rateweave.png'
        : '/assets/agent-presets/workflow.png';
    expect((await bench.release(owner, agent.id))?.avatar?.filepath).toBe(expected);
    expect((await bench.get(owner, agent)).config.avatar).toEqual({ kind: 'preset', key });
    await bench.save(owner, agent.id, draft.revision, {
      ...draft.config,
      avatar: { kind: 'preset', key: 'document' },
    });
    expect((await bench.release(owner, agent.id))?.avatar?.filepath).toBe(expected);
  },
);
