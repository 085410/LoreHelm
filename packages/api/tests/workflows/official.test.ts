jest.mock('@langchain/mistralai', () => ({}));
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  createModels,
  createMethods,
  createAgentWorkbenchModel,
  createWorkflowModels,
  tenantStorage,
} from '@lorehelm/data-schemas';
import type { Agent, WorkflowDefinition } from '@lorehelm/data-provider';
import { createOfficialWorkflowService, createOfficialMcpMapper } from '../../src/agents/official';
import { createAgentProductDistributionService } from '../../src/agents/product';
import { createWorkbenchService } from '../../src/workflows/workbench';
import { createWorkflowService } from '../../src/workflows/service';
import { TenantRepository } from '../../src/tenants/repository';
import { stopFixtureMongo } from '../fixtures/providers';
import { createWorkflowIntegration } from '../../src/workflows/integration';
import type { ServerRequest } from '../../src/types';
import { createWorkflowManagement } from '../../src/workflows/management';

jest.setTimeout(30000);
const owner = { tenantId: 'official-author', userId: String(new mongoose.Types.ObjectId()) };
const viewer = { tenantId: 'official-recipient', userId: String(new mongoose.Types.ObjectId()) };
let mongo: MongoMemoryServer;
let db: ReturnType<typeof createMethods>;
const source = () =>
  createWorkflowService(mongoose, { preparePublication: async (_actor, definition) => definition });
const official = () => createOfficialWorkflowService(mongoose);
const scoped = <T>(tenantId: string, actorId: string, fn: () => Promise<T>) =>
  tenantStorage.run({ tenantId, userId: actorId }, fn);
const distribution = () =>
  createAgentProductDistributionService({
    models: db,
    repository: new TenantRepository(db),
    runInTenant: scoped,
    generateAgentId: () => `agent_${randomUUID()}`,
    mcpDelimiter: '_mcp_',
    webSearchTool: 'web_search',
    provisionWorkflow: official().provision,
  });
const catalog = async (mode: 'workflow' | 'rateweave' = 'workflow') =>
  distribution().createCatalog(
    {
      key: `fixture-${randomUUID()}`,
      name: '官方测试智能体',
      orchestrationMode: mode,
      greeting: '欢迎使用',
      instructions: '仅使用真实授权数据',
      modelRequirement:
        mode === 'workflow' ? { provider: '', model: '' } : { provider: 'fixture', model: 'test' },
      toolExecutionMode: 'SKILL_DERIVED',
      ...(mode === 'workflow'
        ? { workflow: await official().create(owner, '官方测试智能体') }
        : {}),
    },
    owner.userId,
  );
const publish = async (item: Awaited<ReturnType<typeof catalog>>, text = 'text') => {
  const draft = await source().getDraft(owner, item.workflow!.workflowId);
  const definition: WorkflowDefinition = {
    ...draft.definition,
    nodes: draft.definition.nodes.map((n) =>
      n.type === 'output'
        ? { ...n, inputs: { text: { kind: 'node', nodeId: 'input', path: text } } }
        : n,
    ),
  };
  const saved = await source().saveDraft(owner, {
    workflowId: draft.workflowId,
    expectedRevision: draft.revision,
    name: draft.name,
    definition,
  });
  const version = await source().publish(owner, {
    workflowId: draft.workflowId,
    expectedRevision: saved.revision,
  });
  const workflow = await official().selectVersion(item, owner, version.versionId);
  return distribution().updateCatalog(String(item._id), { workflow }, owner.userId);
};
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
  db = createMethods(mongoose);
  await db.createTenant({
    _id: viewer.tenantId,
    slug: viewer.tenantId,
    name: '受控验收租户',
    status: 'ACTIVE',
  });
});
afterAll(async () => {
  await mongoose.disconnect();
  if (mongo) await stopFixtureMongo(mongo);
});

test('新建官方工作流使用开始、输入、输出和结束，未发布时禁止分发', async () => {
  const item = await catalog();
  const draft = await source().getDraft(owner, item.workflow!.workflowId);
  expect(draft.definition.nodes.map((n) => n.type)).toEqual(['entry', 'input', 'output', 'end']);
  expect(draft.definition.edges).toHaveLength(3);
  await expect(
    distribution().enableEntitlement(String(item._id), viewer.tenantId, owner.userId),
  ).rejects.toMatchObject({ code: 'OFFICIAL_WORKFLOW_NOT_PUBLISHED' });
  expect(
    await db.findTenantAgentEntitlement({ tenantId: viewer.tenantId, catalogId: item._id }),
  ).toBeNull();
});

test('智能体编排 官方智能体保留原分发、只读和撤销机制', async () => {
  const item = await catalog('rateweave');
  const result = await distribution().enableEntitlement(
    String(item._id),
    viewer.tenantId,
    owner.userId,
  );
  expect(result.agent).toMatchObject({
    tenantId: viewer.tenantId,
    sourceType: 'PLATFORM_MANAGED',
    workflowRequired: false,
    greeting: '欢迎使用',
  });
  await expect(
    scoped(viewer.tenantId, viewer.userId, () =>
      db.updateAgent({ id: result.agent.id }, { name: '越权修改' }),
    ),
  ).rejects.toThrow();
  await distribution().revokeEntitlement(String(item._id), viewer.tenantId, owner.userId);
  expect(
    await scoped(viewer.tenantId, viewer.userId, () => db.getAgent({ id: result.agent.id })),
  ).toBeNull();
});

test('旧版 智能体编排 副本缺少工作流标志时，自动同步和手动重新发布仍保留原分发', async () => {
  const service = distribution();
  const item = await catalog('rateweave');
  const catalogId = String(item._id);
  const first = await service.enableEntitlement(catalogId, viewer.tenantId, owner.userId);
  await mongoose.models.Agent.collection.updateOne(
    { _id: first.agent._id, tenantId: viewer.tenantId },
    { $unset: { workflowRequired: 1 } },
  );

  const synced = await service.updateCatalogAndSyncDistributions(
    catalogId,
    { greeting: '新欢迎语' },
    owner.userId,
  );
  expect(synced.synchronization).toEqual({ attempted: 1, succeeded: 1, failed: 0 });
  const republished = await service.republishEntitlement(catalogId, viewer.tenantId, owner.userId);
  expect(republished.entitlement).toMatchObject({ _id: first.entitlement._id, status: 'ACTIVE' });
  expect(republished.agent).toMatchObject({
    _id: first.agent._id,
    id: first.agent.id,
    greeting: '新欢迎语',
  });
  expect(republished.agent.workflowRequired).toBeUndefined();
});

test('工作流分发创建租户快照，草稿不影响正式版本，更新保留旧发布引用', async () => {
  const item = await publish(await catalog());
  const result = await distribution().enableEntitlement(
    String(item._id),
    viewer.tenantId,
    owner.userId,
  );
  expect(result.agent.workflowRequired).toBe(true);
  const workbenches = createWorkbenchService(mongoose);
  const release = await workbenches.release(viewer, result.agent.id);
  expect(release?.versionId).not.toBe(item.workflow!.versionId);
  const version = await source().getVersion(
    { tenantId: viewer.tenantId, userId: owner.userId },
    release!.versionId,
  );
  expect(version.definition.nodes).toHaveLength(4);
  await expect(source().getVersion(viewer, release!.versionId)).rejects.toThrow();
  await expect(
    source().getVersion({ tenantId: 'other-tenant', userId: owner.userId }, release!.versionId),
  ).rejects.toThrow();
  const draft = await source().getDraft(owner, item.workflow!.workflowId);
  await source().saveDraft(owner, {
    workflowId: draft.workflowId,
    expectedRevision: draft.revision,
    name: '仅草稿修改',
    definition: draft.definition,
  });
  expect((await workbenches.release(viewer, result.agent.id))?.versionId).toBe(release!.versionId);
  const changed = await publish(item);
  const updated = await distribution().republishEntitlement(
    String(changed._id),
    viewer.tenantId,
    owner.userId,
  );
  expect(updated.agent.id).toBe(result.agent.id);
  expect((await workbenches.release(viewer, result.agent.id))?.versionId).not.toBe(
    release!.versionId,
  );
  const record = await createAgentWorkbenchModel(mongoose)
    .findOne({ tenantId: viewer.tenantId, assistantId: result.agent.id })
    .lean();
  expect(record?.publicationRefs).toHaveLength(2);
  await distribution().disableEntitlement(String(item._id), viewer.tenantId, owner.userId);
  expect(
    (await db.findTenantAgentEntitlement({ tenantId: viewer.tenantId, catalogId: item._id }))
      ?.status,
  ).toBe('DISABLED');
});

test('拒绝非作者提交其他版本及切换执行模式', async () => {
  const item = await publish(await catalog());
  await expect(
    official().selectVersion(item, viewer, item.workflow!.versionId!),
  ).rejects.toMatchObject({ code: 'OFFICIAL_WORKFLOW_AUTHOR_REQUIRED' });
  await expect(
    distribution().updateCatalog(
      String(item._id),
      { orchestrationMode: 'rateweave' },
      owner.userId,
    ),
  ).rejects.toMatchObject({ code: 'AGENT_ORCHESTRATION_MODE_IMMUTABLE' });
});

test('私有知识库依赖拒绝分发，不激活半成品', async () => {
  const item = await publish(await catalog());
  const models = createWorkflowModels(mongoose);
  const version = await models.Version.findOne({ versionId: item.workflow!.versionId }).lean();
  const privateDefinition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [
      {
        id: 'input',
        type: 'start',
        name: '输入',
        inputs: {},
        config: { fields: [{ name: 'text', type: 'string', required: true }] },
      },
      {
        id: 'llm',
        type: 'agent',
        name: 'LLM',
        inputs: {},
        config: {
          prompt: 'test',
          tools: [],
          knowledgeBaseIds: ['private-kb'],
          maxIterations: 1,
          maxToolCalls: 0,
          timeoutMs: 1000,
        },
      },
      {
        id: 'output',
        type: 'output',
        name: '输出',
        inputs: { text: { kind: 'node', nodeId: 'llm', path: 'text' } },
        config: {},
      },
    ],
    edges: [
      { source: 'input', target: 'llm' },
      { source: 'llm', target: 'output' },
    ],
  };
  const maliciousVersion = randomUUID();
  await models.Version.create({
    ...version,
    _id: undefined,
    versionId: maliciousVersion,
    version: version!.version + 1,
    definitionJson: JSON.stringify(privateDefinition),
  });
  const changed = await distribution().updateCatalog(
    String(item._id),
    { workflow: { ...item.workflow!, versionId: maliciousVersion } },
    owner.userId,
  );
  await expect(
    distribution().enableEntitlement(String(changed._id), viewer.tenantId, owner.userId),
  ).rejects.toMatchObject({ code: 'OFFICIAL_WORKFLOW_PRIVATE_DEPENDENCY' });
  expect(
    (await db.findTenantAgentEntitlement({ tenantId: viewer.tenantId, catalogId: changed._id }))
      ?.status,
  ).toBe('DISABLED');
});

async function runOfficial(agent: Agent, text: string) {
  const integration = createWorkflowIntegration({
    auth: (_q, _s, n) => n(),
    config: (_q, _s, n) => n(),
    canManage: async () => false,
    canAuthor: async () => true,
    canAuthorDomain: async () => false,
    canRunCode: async () => false,
    refreshUser: async (req) => req.user!,
    loadAssistant: (id, tenantId) => db.getAgent({ id, tenantId }) as Promise<Agent | null>,
    canAccessAssistant: async (_req, value) => db.isAgentRuntimeEnabled(value, viewer.tenantId),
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
  });
  const req = {
    user: { id: viewer.userId, tenantId: viewer.tenantId, role: 'USER' },
    config: {},
    body: { text },
  } as ServerRequest;
  const client = {
    conversationId: randomUUID(),
    responseMessageId: randomUUID(),
    contentParts: [] as Array<{ type: 'text'; text: string }>,
    buildMessages: jest.fn(),
    sendCompletion: jest.fn(),
  };
  return scoped(viewer.tenantId, viewer.userId, async () => {
    const attached = await integration.attach({
      req,
      agent,
      signal: new AbortController().signal,
      createClient: () => client,
    });
    expect(attached).toBe(client);
    return attached!.sendCompletion();
  });
}

test('官方工作流通过真实聊天适配器执行，停用后拒绝运行', async () => {
  const item = await publish(await catalog());
  const assigned = await distribution().enableEntitlement(
    String(item._id),
    viewer.tenantId,
    owner.userId,
  );
  const result = await runOfficial(assigned.agent as Agent, '真实工作流验收回执');
  expect(result.metadata.workflowRun.status).toBe('SUCCEEDED');
  expect(result.completion[0].text).toBe('真实工作流验收回执');
  await distribution().disableEntitlement(String(item._id), viewer.tenantId, owner.userId);
  await expect(runOfficial(assigned.agent as Agent, '停用后不得执行')).rejects.toMatchObject({
    code: 'WORKFLOW_ASSISTANT_FORBIDDEN',
  });
});

test('官方子工作流递归分发并运行，源目录引用阻止误删', async () => {
  const child = await publish(await catalog());
  const childVersion = await source().getVersion(owner, child.workflow!.versionId!);
  const root = await catalog();
  const draft = await source().getDraft(owner, root.workflow!.workflowId);
  const graph: WorkflowDefinition = {
    ...draft.definition,
    nodes: [
      draft.definition.nodes[0],
      draft.definition.nodes[1],
      {
        id: 'child',
        name: '子工作流',
        type: 'subworkflow',
        config: {
          workflowId: childVersion.workflowId,
          versionId: childVersion.versionId,
          digest: childVersion.digest,
        },
        inputs: { text: { kind: 'node', nodeId: 'input', path: 'text' } },
      },
      {
        id: 'output',
        name: '输出',
        type: 'output',
        config: { format: 'combined' },
        inputs: { text: { kind: 'node', nodeId: 'child', path: 'text' } },
      },
      draft.definition.nodes[3],
    ],
    edges: [
      { source: 'start', target: 'input' },
      { source: 'input', target: 'child' },
      { source: 'child', target: 'output' },
      { source: 'output', target: 'end' },
    ],
  };
  const saved = await source().saveDraft(owner, {
    workflowId: draft.workflowId,
    name: draft.name,
    expectedRevision: draft.revision,
    definition: graph,
  });
  const version = await source().publish(owner, {
    workflowId: draft.workflowId,
    expectedRevision: saved.revision,
  });
  const ref = await official().selectVersion(root, owner, version.versionId);
  const updated = await distribution().updateCatalog(
    String(root._id),
    { workflow: ref },
    owner.userId,
  );
  const assigned = await distribution().enableEntitlement(
    String(updated._id),
    viewer.tenantId,
    owner.userId,
  );
  const result = await runOfficial(assigned.agent as Agent, '官方子工作流回执');
  expect(result.metadata.workflowRun.status).toBe('SUCCEEDED');
  expect(result.completion[0].text).toBe('官方子工作流回执');
  const report = await createWorkflowManagement(mongoose).references(owner, draft.workflowId);
  expect(report.allowed).toBe(false);
  expect(report.reasons).toContainEqual({
    code: 'WORKFLOW_REFERENCED_BY_ASSISTANT',
    names: [root.name],
  });
});

test('MCP 依赖按官方目录映射到目标租户实例，缺少授权或停用时拒绝', async () => {
  const product = await db.createMCPServiceCatalog({
    key: `mcp-${randomUUID()}`,
    name: '受控 MCP',
    connectionTemplate: {},
    actorId: owner.userId,
  });
  const sourceEntitlement = await db.getOrCreateDisabledTenantMCPEntitlement({
    tenantId: owner.tenantId,
    catalogId: product._id,
    actorId: owner.userId,
  });
  const sourceServer = await scoped(owner.tenantId, owner.userId, () =>
    db.createPlatformMCPServer({
      displayName: '来源服务',
      config: { title: `source-${randomUUID()}` },
      catalogId: product._id,
      entitlementId: sourceEntitlement._id,
    }),
  );
  const mapper = createOfficialMcpMapper(db);
  await expect(
    mapper(owner.tenantId, viewer.tenantId, sourceServer.serverName),
  ).rejects.toMatchObject({ code: 'OFFICIAL_WORKFLOW_MCP_UNAVAILABLE' });
  const entitlement = await db.getOrCreateDisabledTenantMCPEntitlement({
    tenantId: viewer.tenantId,
    catalogId: product._id,
    actorId: owner.userId,
  });
  const targetServer = await scoped(viewer.tenantId, owner.userId, () =>
    db.createPlatformMCPServer({
      displayName: '目标服务',
      config: { title: `target-${randomUUID()}` },
      catalogId: product._id,
      entitlementId: entitlement._id,
    }),
  );
  await db.setTenantMCPEntitlementServer({
    entitlementId: entitlement._id,
    tenantId: viewer.tenantId,
    catalogId: product._id,
    serverId: targetServer._id,
    actorId: owner.userId,
  });
  await db.setTenantMCPEntitlementStatus({
    entitlementId: entitlement._id,
    tenantId: viewer.tenantId,
    catalogId: product._id,
    status: 'ACTIVE',
    actorId: owner.userId,
    requireProvisioned: true,
  });
  expect(await mapper(owner.tenantId, viewer.tenantId, sourceServer.serverName)).toBe(
    targetServer.serverName,
  );
  await db.setTenantMCPEntitlementStatus({
    entitlementId: entitlement._id,
    tenantId: viewer.tenantId,
    catalogId: product._id,
    status: 'DISABLED',
    actorId: owner.userId,
  });
  await expect(
    mapper(owner.tenantId, viewer.tenantId, sourceServer.serverName),
  ).rejects.toMatchObject({ code: 'OFFICIAL_WORKFLOW_MCP_UNAVAILABLE' });
  const privateServer = await scoped(owner.tenantId, owner.userId, () =>
    db.createMCPServer({
      serverName: `private-${randomUUID()}`,
      config: {},
      author: new mongoose.Types.ObjectId(owner.userId),
    }),
  );
  await expect(
    mapper(owner.tenantId, viewer.tenantId, privateServer.serverName),
  ).rejects.toMatchObject({ code: 'OFFICIAL_WORKFLOW_PRIVATE_DEPENDENCY' });
});
