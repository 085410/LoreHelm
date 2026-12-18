import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createMethods, tenantStorage, logger } from '@lorehelm/data-schemas';
import type { IBusinessSkillRevision } from '@lorehelm/data-schemas';
import type { BusinessSkillRoutingAgent, BusinessSkillRoutingInput } from '../runtime/types';
import type { SkillPending } from '../runtime/continuation';
import { createAgentProductDistributionService } from '../../agents/product';
import { createBusinessSkillService } from '../service';
import { fixtureProvider, stopFixtureMongo } from '../../../tests/fixtures/providers';
import {
  createMongooseBusinessSkillRoutingRepository,
  loadBusinessSkillCandidates,
} from '../runtime/candidates';
import { routeBusinessSkillRequest } from '../runtime/service';
import {
  resumeBusinessSkill,
  createSkillCompletedTask,
  readSkillCompletedTask,
} from '../runtime/continuation';
import type { ContinuationMessage } from '../runtime/continuation';
import { appendDiagnosticContext } from '../../../../data-schemas/src/config/diagnosticContext';

jest.mock('~/mcp/registry/MCPServersRegistry', () => ({ MCPServersRegistry: {} }), {
  virtual: true,
});
jest.mock('../runtime/model', () => ({ invokeBusinessSkillRouterModel: jest.fn() }));

const actor = {
  userId: new mongoose.Types.ObjectId().toString(),
  ownershipScope: 'PLATFORM' as const,
};
const service = createBusinessSkillService(mongoose, {
  resolveTransactionSupport: async () => false,
});
const repository = createMongooseBusinessSkillRoutingRepository(mongoose);
let mongo: MongoMemoryServer;
let sequence = 0;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
}, 30000);

afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  await mongoose.disconnect();
  await stopFixtureMongo(mongo);
});

test('tenant plans are private to their creator, with a tenant-scoped deletion path', async () => {
  const owner = {
    userId: new mongoose.Types.ObjectId().toString(),
    ownershipScope: 'TENANT' as const,
    tenantId: 'rateweave-owner-fixture',
    ownPlansOnly: true,
  };
  const peer = { ...owner, userId: new mongoose.Types.ObjectId().toString() };
  const administrator = { ...peer, ownPlansOnly: false };
  await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.userId }, async () => {
    const { skill } = await service.create(
      {
        key: 'private-plan',
        name: 'Private plan',
        routingDescriptor: 'Match question',
        instructions: 'Answer',
      },
      owner,
    );
    const id = String(skill._id);
    await service.publish(id, owner);
    expect(
      (await service.list(owner, { bindableOnly: true })).map(({ _id }) => String(_id)),
    ).toEqual([id]);
    expect(await service.list(peer)).toEqual([]);
    await expect(service.get(id, peer)).rejects.toMatchObject({ code: 'SKILL_NOT_FOUND' });
    await expect(service.update(id, { name: 'Changed' }, peer)).rejects.toMatchObject({
      code: 'SKILL_NOT_FOUND',
    });
    await expect(service.validateBindings([id], peer)).rejects.toMatchObject({
      code: 'SKILL_BINDING_NOT_ALLOWED',
    });
    await expect(
      service.validateBindings([id], peer, { persistedIds: [id] }),
    ).resolves.toHaveLength(1);
    await expect(service.deleteSkill(id, peer)).rejects.toMatchObject({ code: 'SKILL_NOT_FOUND' });
    await expect(
      service.deleteSkill(id, { ...administrator, tenantId: 'different' }),
    ).rejects.toMatchObject({ code: 'SKILL_NOT_FOUND' });
    await expect(service.deleteSkill(id, administrator)).resolves.toEqual({ id, deleted: true });
  });
});

async function fixture() {
  const capabilityKey = `version-source-${++sequence}`;
  await mongoose.models.CapabilityCatalog.create({
    key: capabilityKey,
    name: '取数能力',
    description: '版本链路测试',
    ownershipScope: 'PLATFORM',
    kind: 'TOOL_BUNDLE',
    status: 'ACTIVE',
    createdBy: actor.userId,
    updatedBy: actor.userId,
  });
  await mongoose.models.CapabilityToolMapping.create({
    capabilityKey,
    ownershipScope: 'PLATFORM',
    ...(await fixtureProvider(
      mongoose,
      actor.userId,
      `versions-provider-${sequence}`,
      'query_data',
    )),
    status: 'ACTIVE',
    createdBy: actor.userId,
    updatedBy: actor.userId,
  });
  const detail = await service.create(
    {
      key: `version-skill-${sequence}`,
      name: 'V1 展示名称',
      role: 'DATA_ACCESS',
      instructions: 'V1_EXECUTION',
      routingDescriptor: '获取原始数据',
      requiredCapabilities: [{ key: capabilityKey }],
    },
    actor,
  );
  const skillId = String(detail.skill._id);
  const published = await service.publish(skillId, actor);
  const revisionId = String(published.published!._id);
  const agent: BusinessSkillRoutingAgent = {
    id: `version-agent-${sequence}`,
    tenantId: 'fixture-rate',
    provider: 'fixture',
    model: 'fixture',
    sourceType: 'PLATFORM_MANAGED',
    toolExecutionMode: 'SKILL_DERIVED',
    skillBindings: [{ skillId, revisionId }],
  };
  return { skillId, revisionId, agent };
}

function input(agent: BusinessSkillRoutingAgent): BusinessSkillRoutingInput {
  return {
    agent,
    currentUserMessage: '获取本次数据',
    principal: {
      appConfig: undefined,
      credentialSource: 'MODEL_SERVICE',
      modelService: {
        tenantId: 'fixture-rate',
        userId: new mongoose.Types.ObjectId(actor.userId),
        providerId: 'fixture',
        displayName: 'Fixture',
        enabled: true,
        baseURL: 'https://fixture.invalid',
        connectionStatus: 'connected',
        discoveredModels: ['fixture'],
        enabledModels: ['fixture'],
      },
    },
    req: { body: { messageId: 'fixture-message' } } as BusinessSkillRoutingInput['req'],
  };
}

async function route(
  agent: BusinessSkillRoutingAgent,
  followUpTask?: BusinessSkillRoutingInput['followUpTask'],
  followUp = false,
) {
  const decision = await routeBusinessSkillRequest(
    { ...input(agent), followUpTask },
    {
      repository,
      invokeModel: async () => JSON.stringify({ selections: ['S1'], followUp }),
    },
  );
  expect(decision.status).toBe('SELECTED');
  if (decision.status !== 'SELECTED') throw new Error('Fixture selection failed');
  return decision;
}

async function publishNext(skillId: string) {
  await service.update(skillId, { instructions: 'V2_EXECUTION' }, actor);
  return service.publish(skillId, actor);
}

test('Draft and rename change management metadata but never new-task execution or historical task metadata', async () => {
  const data = await fixture();
  const first = await route(data.agent);
  await service.update(
    data.skillId,
    { name: '当前技能名称', instructions: 'UNPUBLISHED_EXECUTION' },
    actor,
  );
  const next = await route(data.agent);
  expect(next.revisionId).toBe(data.revisionId);
  expect(next.pinnedSkill.name).toBe('当前技能名称');
  expect(first.pinnedSkill.name).toBe('V1 展示名称');
  expect(await service.resolveBindingSummaries([data.skillId], actor)).toEqual([
    { skillId: data.skillId, name: '当前技能名称', status: 'ACTIVE' },
  ]);
  const revision = await mongoose.models.BusinessSkillRevision.findById(
    next.revisionId,
  ).lean<IBusinessSkillRevision>();
  expect(revision?.instructions).toBe('V1_EXECUTION');
});

test('Publish V2 automatically resolves latest despite an unchanged legacy V1 Assistant binding', async () => {
  const data = await fixture();
  const log = jest.spyOn(logger, 'info');
  const v2 = await publishNext(data.skillId);
  const next = await route(data.agent);
  expect(data.agent.skillBindings![0].revisionId).toBe(data.revisionId);
  expect(next.revisionId).toBe(String(v2.published!._id));
  expect(next.pinnedSkill.resolutionSource).toBe('LATEST_PUBLISHED');
  expect(log).toHaveBeenCalledWith(
    '[BusinessSkillPublish]',
    expect.objectContaining({
      skillId: data.skillId,
      previousPublishedRevisionId: data.revisionId,
      newPublishedRevisionId: next.revisionId,
      distributionSyncResult: 'NOT_REQUIRED_SHARED_SKILL_POINTER',
    }),
  );
  expect(log).toHaveBeenCalledWith(
    '[BusinessSkillRevision]',
    expect.objectContaining({
      assistantId: data.agent.id,
      skillId: data.skillId,
      resolvedRevisionId: next.revisionId,
      bindingPolicy: 'LATEST_PUBLISHED',
      resolutionSource: 'LATEST_PUBLISHED',
    }),
  );
});

test('completed FOLLOW_UP stays on V1; a new task in the same conversation and a new conversation use V2', async () => {
  const data = await fixture();
  const first = await route(data.agent);
  const previous = { task: '分析旧数据', skill: first.pinnedSkill, skills: first.selectedSkills };
  const v2 = await publishNext(data.skillId);
  const continued = await route(data.agent, previous, true);
  expect(continued.revisionId).toBe(data.revisionId);
  expect(continued.pinnedSkill.resolutionSource).toBe('COMPLETED_TASK_PIN');
  expect(continued.selectedSkills?.[0].revisionId).toBe(data.revisionId);
  expect((await route(data.agent, previous, false)).revisionId).toBe(String(v2.published!._id));
  expect((await route(data.agent)).revisionId).toBe(String(v2.published!._id));
  expect(previous.skill.revisionId).toBe(data.revisionId);
});

test('pending clarification keeps its V1 pin after V2 is published', async () => {
  const data = await fixture();
  const first = await route(data.agent);
  await publishNext(data.skillId);
  const pending: SkillPending = {
    version: 1,
    userId: actor.userId,
    tenantId: 'fixture-rate',
    assistantId: data.agent.id,
    conversationId: 'fixture-conversation',
    messageId: 'fixture-message',
    parentMessageId: 'fixture-parent',
    startedAt: new Date().toISOString(),
    expiresAt: Date.now() + 60000,
    task: '分析旧数据',
    question: '选择日期',
    anchors: [],
    skill: first.pinnedSkill,
    skills: first.selectedSkills,
  };
  const resumed = await resumeBusinessSkill(input(data.agent), pending, {
    invoke: async () => JSON.stringify({ status: 'CONTINUE', reason: 'ANSWERED' }),
  });
  expect(resumed.decision).toMatchObject({
    status: 'SELECTED',
    revisionId: data.revisionId,
    pinnedSkill: { resolutionSource: 'PENDING_TASK_PIN' },
  });
});

test('Assistant binding validation stores stable identity and does not preserve old revision pins', async () => {
  const data = await fixture();
  await publishNext(data.skillId);
  const bindings = await service.validateBindings([data.skillId], actor, {
    persistedIds: [data.skillId],
    persistedBindings: [
      {
        skillId: new mongoose.Types.ObjectId(data.skillId),
        revisionId: new mongoose.Types.ObjectId(data.revisionId),
      },
    ],
  });
  expect(bindings).toEqual([{ skillId: new mongoose.Types.ObjectId(data.skillId) }]);
});

async function distributedFixture() {
  const data = await fixture();
  const models = createMethods(mongoose);
  const distribution = createAgentProductDistributionService({
    models: {
      ...models,
      updateAgentCatalog: (id, update) =>
        models.updateAgentCatalog(id, {
          ...update,
          modelServiceId: update.modelServiceId
            ? new mongoose.Types.ObjectId(update.modelServiceId)
            : undefined,
          modelCredentialOwnerUserId: update.modelCredentialOwnerUserId
            ? new mongoose.Types.ObjectId(update.modelCredentialOwnerUserId)
            : undefined,
        }),
    },
    repository: {
      findActiveByCanonicalId: async (id) => {
        const tenant = await models.findTenantById(id);
        return tenant?.status === 'ACTIVE' ? tenant : null;
      },
      findByCanonicalId: models.findTenantById,
      listTenantsForPlatformAdmin: models.listTenants,
    },
    runInTenant: (tenantId, userId, fn) => tenantStorage.run({ tenantId, userId }, fn),
    generateAgentId: () => `distributed-${new mongoose.Types.ObjectId()}`,
    mcpDelimiter: '_mcp_',
    webSearchTool: 'web_search',
  });
  const catalog = await distribution.createCatalog(
    {
      key: `version-catalog-${sequence}`,
      name: '官方助手',
      instructions: 'ASSISTANT_BASE',
      modelRequirement: { provider: 'fixture', model: 'fixture' },
      toolExecutionMode: 'SKILL_DERIVED',
      skillBindings: [
        {
          skillId: new mongoose.Types.ObjectId(data.skillId),
          revisionId: new mongoose.Types.ObjectId(data.revisionId),
        },
      ],
    },
    actor.userId,
  );
  const agents: BusinessSkillRoutingAgent[] = [];
  for (const name of ['rate', 'bytedance']) {
    const tenant = await models.createTenant({
      _id: `fixture-${name}-${sequence}`,
      slug: `${name}-${sequence}`,
      name,
      status: 'ACTIVE',
    });
    const result = await distribution.enableEntitlement(
      String(catalog._id),
      tenant._id,
      actor.userId,
    );
    expect(result.agent.skillBindings).toEqual([
      { skillId: new mongoose.Types.ObjectId(data.skillId) },
    ]);
    agents.push({ ...data.agent, ...result.agent, provider: 'fixture', model: 'fixture' });
  }
  return { ...data, distribution, catalog, agents };
}

test('platform distribution follows one published pointer even when per-tenant resync is unavailable', async () => {
  const data = await distributedFixture();
  const sync = jest
    .spyOn(data.distribution, 'updateCatalogAndSyncDistributions')
    .mockRejectedValue(new Error('distribution unavailable'));
  const republish = jest
    .spyOn(data.distribution, 'republishEntitlement')
    .mockRejectedValue(new Error('distribution unavailable'));
  const log = jest.spyOn(logger, 'info');
  for (const agent of data.agents) expect((await route(agent)).revisionId).toBe(data.revisionId);
  const before = await mongoose.models.Agent.find({ 'skillBindings.skillId': data.skillId }).lean();
  const v2 = await publishNext(data.skillId);
  for (const agent of data.agents)
    expect((await route(agent)).revisionId).toBe(String(v2.published!._id));
  expect(sync).not.toHaveBeenCalled();
  expect(republish).not.toHaveBeenCalled();
  expect(
    await mongoose.models.Agent.find({ 'skillBindings.skillId': data.skillId }).lean(),
  ).toEqual(before);
  expect(log).toHaveBeenCalledWith(
    '[BusinessSkillPublish]',
    expect.objectContaining({ affectedAssistantCount: 2, affectedCatalogCount: 1 }),
  );
});

test('failed publish pointer switch reports conflict and every distributed Assistant remains on V1', async () => {
  const data = await distributedFixture();
  await service.update(data.skillId, { instructions: 'V2_EXECUTION' }, actor);
  const update = jest.spyOn(mongoose.models.BusinessSkill, 'updateOne').mockResolvedValueOnce({
    acknowledged: true,
    matchedCount: 0,
    modifiedCount: 0,
    upsertedCount: 0,
    upsertedId: null,
  });
  await expect(service.publish(data.skillId, actor)).rejects.toMatchObject({
    code: 'PUBLISH_CONFLICT',
  });
  update.mockRestore();
  for (const agent of data.agents) expect((await route(agent)).revisionId).toBe(data.revisionId);
});

test('disabled and deleted Skills cannot be revived by latest resolution or an old task pin', async () => {
  const data = await fixture();
  const first = await route(data.agent);
  await publishNext(data.skillId);
  await service.disable(data.skillId, actor);
  expect((await loadBusinessSkillCandidates({ agent: data.agent, repository })).candidates).toEqual(
    [],
  );
  const denied = await routeBusinessSkillRequest(
    { ...input(data.agent), followUpTask: { task: '旧任务', skill: first.pinnedSkill } },
    { repository, invokeModel: async () => '{"selections":["S1"],"followUp":true}' },
  );
  expect(denied.status).not.toBe('SELECTED');
  await service.deleteSkill(data.skillId, actor);
  expect((await loadBusinessSkillCandidates({ agent: data.agent, repository })).candidates).toEqual(
    [],
  );
  expect(
    await mongoose.models.BusinessSkillRevision.findById(data.revisionId).lean(),
  ).toMatchObject({ instructions: 'V1_EXECUTION' });
});

test('latest resolution preserves ownership and no-Skill direct MCP behavior', async () => {
  const data = await fixture();
  const privateAgent = {
    ...data.agent,
    sourceType: 'TENANT_MANAGED' as const,
    tenantId: 'another-tenant',
  };
  expect(
    (await loadBusinessSkillCandidates({ agent: privateAgent, repository })).candidates,
  ).toEqual([]);
  const invokeModel = jest.fn();
  expect(
    await routeBusinessSkillRequest(
      input({ ...data.agent, toolExecutionMode: 'DIRECT_MCP', skillBindings: [] }),
      { repository, invokeModel },
    ),
  ).toMatchObject({ status: 'NONE' });
  expect(invokeModel).not.toHaveBeenCalled();
});

test('version diagnostics expose revision sources and publication counts without prompt or credentials', () => {
  const metadata = {
    assistantId: 'fixture-agent',
    skillId: 'fixture-skill',
    bindingPolicy: 'LATEST_PUBLISHED',
    resolvedRevisionId: 'v2',
    resolutionSource: 'LATEST_PUBLISHED',
    previousPublishedRevisionId: 'v1',
    newPublishedRevisionId: 'v2',
    affectedAssistantCount: 2,
    affectedCatalogCount: 1,
    distributionSyncResult: 'NOT_REQUIRED_SHARED_SKILL_POINTER',
  };
  const line = appendDiagnosticContext('[BusinessSkillRevision]', {
    ...metadata,
    instructions: 'PRIVATE_PROMPT',
    apiKey: 'PRIVATE_CREDENTIAL',
  });
  expect(JSON.parse(line.slice(line.indexOf('{')))).toEqual(metadata);
  expect(line).not.toContain('PRIVATE_');
});

test('composition routing selects source only or source plus matching analysis and pins both published revisions', async () => {
  jest.replaceProperty(process, 'env', {
    ...process.env,
    JWT_SECRET: 'isolated-composition-signing-key',
  });
  const data = await fixture();
  const analyses = [];
  for (const name of ['趋势分析', '月报分析']) {
    const detail = await service.create(
      {
        key: `analysis-${++sequence}`,
        name,
        role: 'ANALYSIS',
        instructions: `${name}_INSTRUCTIONS`,
        routingDescriptor: name,
      },
      actor,
    );
    analyses.push(await service.publish(String(detail.skill._id), actor));
  }
  data.agent.skillBindings!.push(
    ...analyses.map((item) => ({
      skillId: String(item.skill._id),
      revisionId: String(item.published!._id),
    })),
  );
  const decisions = [];
  for (const selections of [['S1'], ['S1', 'S2']]) {
    const decision = await routeBusinessSkillRequest(input(data.agent), {
      repository,
      invokeModel: async (request) => {
        expect(request.userPrompt).toContain('趋势分析');
        expect(request.userPrompt).toContain('月报分析');
        return JSON.stringify({ selections, followUp: false });
      },
    });
    expect(decision.status).toBe('SELECTED');
    if (decision.status !== 'SELECTED') throw new Error('Fixture selection failed');
    expect(decision.selectedSkills?.map(({ routeToken }) => routeToken)).toEqual(selections);
    expect(decision.selectedSkills?.some(({ name }) => name === '月报分析')).toBe(false);
    decisions.push(decision);
  }
  const first = decisions[1];
  const parent: ContinuationMessage = {
    user: actor.userId,
    messageId: 'user-message',
    parentMessageId: 'root',
    conversationId: 'fixture-conversation',
    isCreatedByUser: true,
    text: '趋势和折线图',
  };
  const metadata = createSkillCompletedTask({
    userId: actor.userId,
    tenantId: 'fixture-rate',
    assistantId: data.agent.id,
    conversationId: parent.conversationId,
    messageId: 'response',
    parentMessage: parent,
    responseText: 'fixture-result',
    task: { rootTask: parent.text!, startedAt: new Date().toISOString(), refinements: [] },
    skill: first.pinnedSkill,
    skills: first.selectedSkills,
  });
  const response: ContinuationMessage = {
    ...parent,
    messageId: 'response',
    parentMessageId: parent.messageId,
    isCreatedByUser: false,
    text: 'fixture-result',
    metadata: { businessSkillTask: metadata },
  };
  const restored = await readSkillCompletedTask(
    {
      userId: actor.userId,
      tenantId: 'fixture-rate',
      assistantId: data.agent.id,
      conversationId: parent.conversationId,
      parentMessageId: response.messageId,
    },
    async (id) => (id === response.messageId ? response : parent),
  );
  expect(restored.status).toBe('ACTIVE');
  if (restored.status !== 'ACTIVE') throw new Error('Fixture task restore failed');
  expect(restored.task.skills).toHaveLength(2);
  const v2Data = await publishNext(data.skillId);
  const v2Analysis = await publishNext(String(analyses[0].skill._id));
  const next = await routeBusinessSkillRequest(input(data.agent), {
    repository,
    invokeModel: async () => '{"selections":["S1","S2"],"followUp":false}',
  });
  expect(next).toMatchObject({
    selectedSkills: [
      { revisionId: String(v2Data.published!._id), resolutionSource: 'LATEST_PUBLISHED' },
      { revisionId: String(v2Analysis.published!._id), resolutionSource: 'LATEST_PUBLISHED' },
    ],
  });
  const continued = await routeBusinessSkillRequest(
    {
      ...input(data.agent),
      followUpTask: {
        task: restored.task.task.rootTask,
        skill: restored.task.skill,
        skills: restored.task.skills,
      },
    },
    { repository, invokeModel: async () => '{"selections":["S1","S2"],"followUp":true}' },
  );
  expect(continued).toMatchObject({
    selectedSkills: first.selectedSkills!.map((skill) => ({
      revisionId: skill.revisionId,
      resolutionSource: 'COMPLETED_TASK_PIN',
    })),
  });
});
