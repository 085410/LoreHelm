import mongoose from 'mongoose';
import { startExecutionTrace, executionTrace, auditEvent } from '../../agents/audit';
import { aggregateRoutes } from '../../../../../client/src/components/Chat/Messages/Content/routes';
jest.mock('@langchain/mistralai', () => ({}));
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels } from '@lorehelm/data-schemas';
import type { IBusinessSkillRevision } from '@lorehelm/data-schemas';
import type { PinnedBusinessSkill } from '../runtime/types';
import { createBusinessSkillService, BusinessSkillError } from '../service';
import { fixtureProvider, stopFixtureMongo } from '../../../tests/fixtures/providers';
import { createContextDimensionService } from '../dimensions';
import {
  capabilityToolAccessRejection,
  resolveCapabilityRuntimePlan,
} from '../runtime/capabilities';
import type { CapabilityToolCandidate } from '../runtime/capabilities';
import { resolveSourceSkillConfigs } from '../runtime/sources';
import { planSkillPublicationRepair } from '../publication';
import { applySkillDependencyDrift, hasSkillDependencyDrift } from '../runtime/dependencies';
import {
  createMongooseBusinessSkillRoutingRepository,
  loadBusinessSkillCandidates,
} from '../runtime/candidates';
import { createMCPToolKey, readExecutionTrace } from '@lorehelm/data-provider';
import {
  activeResourceCapabilities,
  appendBusinessSkillContext,
  mergeFixedSkillToolMembers,
  prepareBusinessSkillRuntime,
} from '../runtime/resources';

jest.mock(
  '~/mcp/registry/MCPServersRegistry',
  () => ({
    MCPServersRegistry: {
      getInstance: () => ({
        getServerConfig: async () => ({ type: 'streamable-http', url: 'https://fixture.invalid' }),
      }),
    },
  }),
  { virtual: true },
);

jest.mock('../runtime/model', () => ({ invokeBusinessSkillRouterModel: jest.fn() }));

const actor = {
  userId: new mongoose.Types.ObjectId().toString(),
  ownershipScope: 'PLATFORM' as const,
};
const service = createBusinessSkillService(mongoose, {
  resolveTransactionSupport: async () => false,
});
const dimensionService = createContextDimensionService(mongoose);
let mongo: MongoMemoryServer;
let sequence = 0;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await mongoose.connect(mongo.getUri());
  createModels(mongoose);
}, 30000);

afterAll(async () => {
  await mongoose.disconnect();
  await stopFixtureMongo(mongo);
});

async function fixture(
  options: {
    resources?: boolean;
    missingOption?: boolean;
    role?: 'DATA_ACCESS' | 'ANALYSIS';
  } = {},
) {
  const suffix = ++sequence;
  const dimension = await dimensionService.create(
    {
      name: '业务地区',
      values: ['湖南', '湖北', '新疆'].map((name) => ({ name, status: 'ACTIVE' })),
    },
    actor,
  );
  const valueKey = (name: string) => dimension.values.find((value) => value.name === name)!.key;
  const capabilityKey = `air-source-${suffix}`;
  await mongoose.models.CapabilityCatalog.create({
    key: capabilityKey,
    name: `空气来源 ${suffix}`,
    description: '合法来源工具池',
    ownershipScope: 'PLATFORM',
    kind: 'TOOL_BUNDLE',
    status: 'ACTIVE',
    createdBy: actor.userId,
    updatedBy: actor.userId,
  });
  const mapping = await mongoose.models.CapabilityToolMapping.create({
    capabilityKey,
    ownershipScope: 'PLATFORM',
    ...(await fixtureProvider(
      mongoose,
      actor.userId,
      `resources-provider-${suffix}`,
      'query_air_quality',
    )),
    status: 'ACTIVE',
    createdBy: actor.userId,
    updatedBy: actor.userId,
  });
  const resourceSuffix: Record<string, string> = { 湖南: 'hn', 湖北: 'hb', 新疆: 'xj' };
  const resources = ['湖南', '湖北', '新疆'].map((name) => ({
    resourceKey: `rule-${resourceSuffix[name]}`,
    name: `${name}空气质量业务规则`,
    conditions: [
      {
        dimensionKey: dimension.key,
        values: [options.missingOption && name === '湖南' ? 'removed-option' : valueKey(name)],
      },
    ],
    content: `RESOURCE_${name}`,
    status: 'ACTIVE' as const,
  }));
  const detail = await service.create(
    {
      key: `air-source-skill-${suffix}`,
      name: '大气数据获取技能',
      routingDescriptor: '获取空气质量数据',
      instructions: 'BASE_INSTRUCTION',
      requiredCapabilities: [{ key: capabilityKey }],
      resources: options.resources === false ? [] : resources,
    },
    actor,
  );
  await mongoose.models.BusinessSkillRevision.updateOne(
    { _id: detail.draft!._id },
    { $set: { role: options.role ?? 'DATA_ACCESS' } },
  );
  return { detail, dimension, resources, mapping, valueKey };
}

async function runtime(
  skillId: string,
  revisionId: string,
  contexts: string[],
  effectiveTaskContext?: {
    rootTask: string;
    startedAt: string;
    refinements: Array<{ text: string; receivedAt: string }>;
  },
  combined = false,
  supplementalSkills: PinnedBusinessSkill[] = [],
  auditScope?: object,
  emptyReason?: 'NOT_APPLICABLE' | 'UNRESOLVED',
) {
  const input = {
    agent: {
      id: 'fixture-agent',
      provider: 'fixture',
      model: 'fixture',
      sourceType: 'PLATFORM_MANAGED' as const,
      toolExecutionMode: 'SKILL_DERIVED' as const,
      skillBindings: [
        { skillId },
        ...supplementalSkills.map((skill) => ({ skillId: skill.skillId })),
      ],
    },
    currentUserMessage: effectiveTaskContext?.refinements.at(-1)?.text ?? '长沙当前 AQI',
    principal: {},
    req: { body: auditScope ?? { messageId: 'fixture-message' } },
    decision: {
      status: 'SELECTED' as const,
      skillId,
      revisionId,
      routeToken: 'S1',
      pinnedSkill: {
        skillId,
        revisionId,
        routeToken: 'S1',
        name: '大气数据获取技能',
        role: 'DATA_ACCESS' as const,
        routingDescriptor: '获取空气质量数据',
      },
      candidateCount: 1,
      warnings: [],
    },
    effectiveTaskContext,
    revalidateBinding: async () => true,
  } as unknown as Parameters<typeof prepareBusinessSkillRuntime>[0];
  if ((combined || supplementalSkills.length) && input.decision?.status === 'SELECTED')
    input.decision.selectedSkills = [input.decision.pinnedSkill, ...supplementalSkills];
  return prepareBusinessSkillRuntime(input, {
    invoke: async (request) => {
      const prompt = JSON.parse(request.userPrompt);
      if (effectiveTaskContext) {
        expect(prompt.userRequest.refinements.map((item: { text: string }) => item.text)).toEqual(
          effectiveTaskContext.refinements.map((item) => item.text),
        );
      }
      const options = prompt.dimensions[0]?.values ?? [];
      return JSON.stringify({
        contexts: contexts.length
          ? [
              {
                dimension: prompt.dimensions[0].token,
                values: options
                  .filter((option: { name: string }) => contexts.includes(option.name))
                  .map((option: { token: string }) => option.token),
              },
            ]
          : [],
        ...(!contexts.length && emptyReason ? { emptyReason } : {}),
      });
    },
  });
}

test('publishes a data access skill with three conditional resources and no dimension description', async () => {
  const { detail, dimension, resources, mapping } = await fixture({ resources: false });
  expect(dimension.description).toBeUndefined();
  const saved = await service.update(String(detail.skill._id), { resources }, actor);
  expect(saved.draft?.resources).toHaveLength(3);
  const published = await service.publish(String(detail.skill._id), actor);
  expect(published.published?.state).toBe('PUBLISHED');
  expect(published.published?.resources.map((resource) => resource.resourceKey)).toEqual(
    resources.map((resource) => resource.resourceKey),
  );
  expect(published.published?.resources[0].conditions?.[0].values).toEqual(
    resources[0].conditions[0].values,
  );
  expect(published.published?.toolMembers).toEqual([
    { mappingId: String(mapping._id), contractFingerprint: mapping.contractFingerprint },
  ]);
});

test('new zero-capability Skills publish without a historical category and role input stays read-only', async () => {
  const detail = await service.create(
    {
      key: `zero-tool-${++sequence}`,
      name: '材料分析',
      routingDescriptor: '使用给定材料',
      instructions: '从用户材料计算，不编造事实',
      role: 'DATA_ACCESS',
    },
    actor,
  );
  expect(detail.draft?.role).toBeUndefined();
  const published = await service.publish(String(detail.skill._id), actor);
  expect(published.published?.role).toBeUndefined();
  expect(published.published?.requiredCapabilities).toEqual([]);
  expect(published.published?.toolMembers).toEqual([]);
  expect(published.published?.dimensionSnapshot).toEqual([]);
});

test('publishes the same fixture without resources', async () => {
  const { detail } = await fixture({ resources: false });
  const published = await service.publish(String(detail.skill._id), actor);
  expect(published.published?.resources).toEqual([]);
});

test('publishes an analysis skill with conditional resources', async () => {
  const { detail } = await fixture({ role: 'ANALYSIS' });
  const published = await service.publish(String(detail.skill._id), actor);
  expect(published.published?.resources).toHaveLength(3);
});

test('rejects an unknown option with a precise field and resource name', async () => {
  const { detail } = await fixture({ missingOption: true });
  await expect(service.publish(String(detail.skill._id), actor)).rejects.toMatchObject({
    code: 'INVALID_CONDITION',
    statusCode: 400,
    details: {
      field: 'resources.conditions.values',
      resourceName: '湖南空气质量业务规则',
    },
  } satisfies Partial<BusinessSkillError>);
});

test('only injects the Hunan resource for a single Hunan context', async () => {
  const { detail } = await fixture();
  const published = await service.publish(String(detail.skill._id), actor);
  const result = await runtime(String(detail.skill._id), String(published.published?._id), [
    '湖南',
  ]);
  expect(result?.status).toBe('SCENARIOS');
  expect(result?.matchedCount).toBe(1);
  expect(result?.fragment).toContain('BASE_INSTRUCTION');
  expect(result?.fragment).toContain('RESOURCE_湖南');
  expect(result?.fragment).not.toContain('RESOURCE_湖北');
  expect(result?.fragment).not.toContain('RESOURCE_新疆');
  const assembled = await appendBusinessSkillContext({
    runtime: result,
    additionalInstructions: 'ASSISTANT_SYSTEM',
    availableTokens: 8000,
    countTokens: (text) => Math.ceil(text.length / 4),
  });
  expect(assembled.applied).toBe(true);
  expect(assembled.text).toContain('ASSISTANT_SYSTEM');
  expect(assembled.text).toContain('RESOURCE_湖南');
  expect(assembled.text).not.toContain('RESOURCE_湖北');
});

test('only injects the Hubei resource for a single Hubei context', async () => {
  const { detail } = await fixture();
  const published = await service.publish(String(detail.skill._id), actor);
  const result = await runtime(String(detail.skill._id), String(published.published?._id), [
    '湖北',
  ]);
  expect(result?.matchedCount).toBe(1);
  expect(result?.fragment).toContain('RESOURCE_湖北');
  expect(result?.fragment).not.toContain('RESOURCE_湖南');
});

test('injects both resources for a multi-region context', async () => {
  const { detail } = await fixture();
  const published = await service.publish(String(detail.skill._id), actor);
  const result = await runtime(String(detail.skill._id), String(published.published?._id), [
    '湖南',
    '湖北',
  ]);
  expect(result?.matchedCount).toBe(2);
  expect(result?.fragment).toContain('RESOURCE_湖南');
  expect(result?.fragment).toContain('RESOURCE_湖北');
  expect(result?.fragment).not.toContain('RESOURCE_新疆');
});

test('an elliptical follow-up replaces the region while an explicit addition retains both', async () => {
  const { detail } = await fixture();
  const published = await service.publish(String(detail.skill._id), actor);
  const revisionId = String(published.published?._id);
  const task = {
    rootTask: '长沙当前 AQI',
    startedAt: new Date().toISOString(),
    refinements: [{ text: '换成武汉', receivedAt: new Date().toISOString() }],
  };
  const replacement = await runtime(String(detail.skill._id), revisionId, ['湖北'], task);
  expect(replacement?.fragment).toContain('RESOURCE_湖北');
  expect(replacement?.fragment).not.toContain('RESOURCE_湖南');
  task.refinements[0].text = '再加武汉一起比较';
  const addition = await runtime(String(detail.skill._id), revisionId, ['湖南', '湖北'], task);
  expect(addition?.matchedCount).toBe(2);
});

test('context guard three regions retain union, replacement and addition semantics', async () => {
  const { detail } = await fixture();
  const published = await service.publish(String(detail.skill._id), actor);
  const id = String(detail.skill._id);
  const revision = String(published.published?._id);
  const task = {
    rootTask: '长沙和武汉和乌鲁木齐2026-08 PM2.5趋势',
    startedAt: new Date().toISOString(),
    refinements: [] as Array<{ text: string; receivedAt: string }>,
  };
  expect((await runtime(id, revision, ['湖南', '湖北', '新疆'], task))?.matchedCount).toBe(3);
  task.refinements.push({ text: '只看乌鲁木齐', receivedAt: new Date().toISOString() });
  const replaced = await runtime(id, revision, ['新疆'], task);
  expect(replaced?.matchedCount).toBe(1);
  expect(replaced?.fragment).toContain('RESOURCE_新疆');
  expect(replaced?.fragment).not.toContain('RESOURCE_湖南');
  expect(replaced?.fragment).not.toContain('RESOURCE_湖北');
  task.rootTask = '长沙2026-08 PM2.5趋势';
  task.refinements = [{ text: '再加武汉和乌鲁木齐', receivedAt: new Date().toISOString() }];
  expect((await runtime(id, revision, ['湖南', '湖北', '新疆'], task))?.matchedCount).toBe(3);
  expect((await runtime(id, revision, ['新疆']))?.matchedCount).toBe(1);
});

test('keeps the base instruction when no scenario is matched', async () => {
  const { detail } = await fixture();
  const published = await service.publish(String(detail.skill._id), actor);
  const result = await runtime(
    String(detail.skill._id),
    String(published.published?._id),
    [],
    undefined,
    false,
    [],
    undefined,
    'NOT_APPLICABLE',
  );
  expect(result?.status).toBe('BASE');
  expect(result?.fragment).toContain('BASE_INSTRUCTION');
  expect(result?.matchedCount).toBe(0);
});

test('published dimension semantics survive catalog display label edits', async () => {
  const { detail, dimension, valueKey } = await fixture();
  const published = await service.publish(String(detail.skill._id), actor);
  await dimensionService.update(
    String(dimension._id),
    {
      name: '业务地区',
      values: dimension.values.map((value) => ({
        key: value.key,
        name: value.name === '湖南' ? '湖南省' : value.name,
        status: value.status,
      })),
    },
    actor,
  );
  const result = await runtime(String(detail.skill._id), String(published.published?._id), [
    '湖南',
  ]);
  expect(result?.fragment).toContain('RESOURCE_湖南');
  expect(
    published.published?.dimensionSnapshot?.[0].values.find(({ key }) => key === valueKey('湖南'))
      ?.name,
  ).toBe('湖南');
  expect(published.published?.resources[0].conditions?.[0].values).toEqual([valueKey('湖南')]);
});

test('editing a new draft cannot mutate the previous published revision or its tool ceiling', async () => {
  const { detail, mapping } = await fixture();
  const published = await service.publish(String(detail.skill._id), actor);
  const previousId = String(published.published?._id);
  await service.update(
    String(detail.skill._id),
    {
      resources: [
        {
          resourceKey: 'new-rule',
          name: '新规则',
          conditions: published.published!.resources[0].conditions,
          content: 'UNAUTHORIZED_TOOL_NAME',
          status: 'ACTIVE',
        },
      ],
    },
    actor,
  );
  const previous = await mongoose
    .model<IBusinessSkillRevision>('BusinessSkillRevision')
    .findById(previousId)
    .lean();
  expect(previous).not.toBeNull();
  expect(previous!.resources.map((resource) => resource.resourceKey)).toEqual([
    'rule-hn',
    'rule-hb',
    'rule-xj',
  ]);
  const result = await runtime(String(detail.skill._id), previousId, ['湖南']);
  expect(result?.toolMembers).toEqual([
    { mappingId: String(mapping._id), contractFingerprint: mapping.contractFingerprint },
  ]);
  expect(result?.fragment).not.toContain('UNAUTHORIZED_TOOL_NAME');
});

test('matching a resource does not override a current-user tool denial', async () => {
  const { detail, mapping } = await fixture();
  const published = await service.publish(String(detail.skill._id), actor);
  const result = await runtime(String(detail.skill._id), String(published.published?._id), [
    '湖南',
  ]);
  expect(result?.matchedCount).toBe(1);
  expect(result?.toolMembers?.map((member) => member.mappingId)).toEqual([String(mapping._id)]);
  expect(
    capabilityToolAccessRejection({
      toolName: 'query_air_quality',
      mappingMatched: true,
      assistantAllowed: true,
      serverAuthorized: true,
      toolAuthorized: false,
      userEnabled: true,
      lifecycleAllowed: true,
    }),
  ).toEqual({ effective: false, rejectionReason: 'TOOL_NOT_AUTHORIZED' });
});

async function scopedFixture(publishLegacy = false) {
  const base = await fixture();
  const hn = base.mapping.capabilityKey;
  const hb = `${hn}-hb`;
  const capability = await mongoose.models.CapabilityCatalog.findOne({ key: hn }).lean();
  await mongoose.models.CapabilityCatalog.create({
    ...capability,
    _id: new mongoose.Types.ObjectId(),
    key: hb,
    name: `湖北数据访问 ${hb}`,
  });
  const hbMapping = await mongoose.models.CapabilityToolMapping.create({
    ...base.mapping.toObject(),
    _id: new mongoose.Types.ObjectId(),
    capabilityKey: hb,
    ...(await fixtureProvider(mongoose, actor.userId, `${hb}-provider`, 'query_air_quality')),
  });
  let previousRevisionId: string | undefined;
  if (publishLegacy) {
    const previous = await service.publish(String(base.detail.skill._id), actor);
    previousRevisionId = String(previous.published!._id);
    await mongoose.models.BusinessSkillRevision.collection.updateOne(
      { _id: previous.published!._id },
      {
        $set: {
          requiredCapabilities: [{ key: hn }, { key: hb }],
          toolMembers: [
            ...(previous.published!.toolMembers ?? []),
            {
              mappingId: String(hbMapping._id),
              contractFingerprint: hbMapping.contractFingerprint,
            },
          ],
        },
      },
    );
  }
  await service.update(
    String(base.detail.skill._id),
    {
      requiredCapabilities: [],
      resources: base.resources.slice(0, 2).map((resource, index) => ({
        ...resource,
        requiredCapabilities: [{ key: index === 0 ? hn : hb }],
      })),
    },
    actor,
  );
  const published = await service.publish(String(base.detail.skill._id), actor);
  return {
    ...base,
    hn,
    hb,
    hbMapping,
    published,
    skillId: String(base.detail.skill._id),
    revisionId: String(published.published!._id),
    previousRevisionId,
  };
}

describe('scenario capability dependencies', () => {
  test.each([[['湖北']], [['湖南', '湖北']]])(
    'composes %j with unified methods contributing their explicit dependencies',
    async (regions) => {
      const data = await scopedFixture();
      const detail = await service.create(
        {
          key: `trend-${data.hn}`,
          name: '趋势分析',
          role: 'ANALYSIS',
          routingDescriptor: '趋势和折线图',
          instructions: 'TREND_TEMPLATE',
          requiredCapabilities: [{ key: data.hn }],
        },
        actor,
      );
      const published = await service.publish(String(detail.skill._id), actor);
      const selected: PinnedBusinessSkill = {
        skillId: String(detail.skill._id),
        revisionId: String(published.published!._id),
        role: 'ANALYSIS',
        routeToken: 'S2',
        name: '趋势分析',
        routingDescriptor: '趋势和折线图',
      };
      const sourceOnly = await runtime(data.skillId, data.revisionId, regions, undefined, true);
      const combined = await runtime(data.skillId, data.revisionId, regions, undefined, true, [
        selected,
      ]);
      expect(new Set(combined?.requiredCapabilities.map(({ key }) => key))).toEqual(
        new Set([...sourceOnly!.requiredCapabilities.map(({ key }) => key), data.hn]),
      );
      expect(combined?.toolMembers).toEqual(
        mergeFixedSkillToolMembers([sourceOnly!, { toolMembers: published.published!.toolMembers }])
          .members,
      );
      expect(combined?.components?.map(({ category }) => category)).toEqual([
        'DATA_ACCESS',
        'LEGACY',
      ]);
      const injection = await appendBusinessSkillContext({
        runtime: combined,
        availableTokens: 71091,
        countTokens: (text) => Buffer.byteLength(text, 'utf8'),
      });
      expect(combined?.composition?.result).toBe('APPLIED');
      expect(injection.text).toContain('TREND_TEMPLATE');
      expect(combined?.matchedCount).toBe(regions.length);
    },
  );

  test.each([['湖北'], ['湖南'], ['湖南', '湖北']].map((regions) => [regions]))(
    'new published revision replaces legacy base pool before loading tools for %j',
    async (regions) => {
      const data = await scopedFixture(true);
      const candidateSet = await loadBusinessSkillCandidates({
        agent: {
          id: 'legacy-bound-agent',
          provider: 'fixture',
          model: 'fixture',
          sourceType: 'PLATFORM_MANAGED',
          toolExecutionMode: 'SKILL_DERIVED',
          skillBindings: [{ skillId: data.skillId, revisionId: data.previousRevisionId }],
        },
        repository: createMongooseBusinessSkillRoutingRepository(),
      });
      expect(candidateSet.candidates[0].revisionId).toBe(data.revisionId);
      const current = await runtime(
        data.skillId,
        candidateSet.candidates[0].revisionId,
        regions,
        undefined,
        true,
      );
      expect(new Set(current?.requiredCapabilities.map(({ key }) => key))).toEqual(
        new Set(regions.map((region) => (region === '湖北' ? data.hb : data.hn))),
      );
      const previous = await runtime(data.skillId, data.previousRevisionId!, regions);
      expect(previous?.requiredCapabilities).toEqual([{ key: data.hn }, { key: data.hb }]);
      await mongoose.models.MCPServer.create(
        [data.mapping, data.hbMapping].map((mapping) => ({
          tenantId: 'fixture-tenant',
          serverName: mapping.capabilityKey,
          sourceType: 'PLATFORM_MANAGED',
          catalogId: mapping.providerId,
          config: {},
        })),
      );
      const sources = await resolveSourceSkillConfigs({
        runtime: current!,
        tenantId: 'fixture-tenant',
        userId: actor.userId,
      });
      expect(new Set(Object.keys(sources.configs))).toEqual(
        new Set(current!.requiredCapabilities.map(({ key }) => key)),
      );
      expect(new Set(sources.tools)).toEqual(
        new Set(
          current!.requiredCapabilities.map(({ key }) =>
            createMCPToolKey('query_air_quality', key),
          ),
        ),
      );
      if (regions.length === 1 && regions[0] === '湖北') expect(sources.tools).toHaveLength(1);
    },
  );

  test.each([
    [['湖北'], ['hb']],
    [['湖南'], ['hn']],
    [
      ['湖南', '湖北'],
      ['hn', 'hb'],
    ],
  ])('activates only matched resources for %j', async (contexts, expected) => {
    const data = await scopedFixture();
    const result = await runtime(data.skillId, data.revisionId, contexts);
    expect(result?.requiredCapabilities.map(({ key }) => key).sort()).toEqual(
      expected.map((region) => (region === 'hb' ? data.hb : data.hn)).sort(),
    );
    expect(result?.matchedCount).toBe(contexts.length);
    expect(result?.status).toBe('SCENARIOS');
    expect(result?.matchedResourceIds).toHaveLength(contexts.length);
  });

  test('replacement drops previous capability while an addition keeps the union', async () => {
    const data = await scopedFixture();
    const first = await runtime(data.skillId, data.revisionId, ['湖南']);
    const task = {
      rootTask: '长沙当前AQI',
      startedAt: new Date().toISOString(),
      refinements: [{ text: '换成武汉', receivedAt: new Date().toISOString() }],
    };
    const replaced = await runtime(data.skillId, data.revisionId, ['湖北'], task);
    expect(first?.requiredCapabilities).toEqual([{ key: data.hn }]);
    expect(replaced?.requiredCapabilities).toEqual([{ key: data.hb }]);
    task.refinements[0].text = '再加武汉一起查';
    const appended = await runtime(data.skillId, data.revisionId, ['湖南', '湖北'], task);
    expect(new Set(appended?.requiredCapabilities.map(({ key }) => key))).toEqual(
      new Set([data.hn, data.hb]),
    );
  });

  test('publishes resource-only capabilities with immutable references and mapping fingerprints', async () => {
    const data = await scopedFixture();
    expect(data.published.published?.requiredCapabilities).toEqual([]);
    expect(data.published.published?.toolMembers).toHaveLength(2);
    expect(data.published.published?.toolMembers).toContainEqual({
      mappingId: String(data.hbMapping._id),
      contractFingerprint: data.hbMapping.contractFingerprint,
    });
    const snapshot = JSON.stringify(data.published.published?.resources);
    await service.update(
      data.skillId,
      { resources: [{ ...data.resources[0], requiredCapabilities: [{ key: data.hb }] }] },
      actor,
    );
    const old = await mongoose.models.BusinessSkillRevision.findById(
      data.revisionId,
    ).lean<IBusinessSkillRevision>();
    expect(JSON.stringify(old?.resources)).toBe(snapshot);
  });

  test('rejects a resource dependency outside ownership with an explicit capability failure', async () => {
    const data = await scopedFixture();
    const foreignKey = `${data.hb}-tenant`;
    await mongoose.models.CapabilityCatalog.create({
      key: foreignKey,
      name: `Tenant-only ${foreignKey}`,
      description: 'Foreign ownership fixture',
      ownershipScope: 'TENANT',
      tenantId: 'another-tenant',
      kind: 'TOOL_BUNDLE',
      status: 'ACTIVE',
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
    await service.update(
      data.skillId,
      { resources: [{ ...data.resources[0], requiredCapabilities: [{ key: foreignKey }] }] },
      actor,
    );
    await expect(service.publish(data.skillId, actor)).rejects.toMatchObject({
      code: 'INVALID_CAPABILITY',
      details: { field: 'resources.requiredCapabilities', resourceName: data.resources[0].name },
    });
  });

  test('SCENARIOS survives source-runtime aggregation and uses only the scoped source server', async () => {
    const data = await scopedFixture();
    await mongoose.models.MCPServer.create([
      {
        tenantId: 'fixture-tenant',
        serverName: `hunan-${data.hn}`,
        sourceType: 'PLATFORM_MANAGED',
        catalogId: data.mapping.providerId,
        config: {},
      },
      {
        tenantId: 'fixture-tenant',
        serverName: `hubei-${data.hb}`,
        sourceType: 'PLATFORM_MANAGED',
        catalogId: data.hbMapping.providerId,
        config: {},
      },
    ]);
    const result = await runtime(data.skillId, data.revisionId, ['湖北'], undefined, true);
    expect(result?.status).toBe('SCENARIOS');
    expect(result?.matchedResourceIds).toEqual(['rule-hb']);
    expect(result?.matchedCount).toBe(1);
    const source = await resolveSourceSkillConfigs({
      runtime: result!,
      tenantId: 'fixture-tenant',
      userId: actor.userId,
    });
    expect(Object.keys(source.configs)).toEqual([`hubei-${data.hb}`]);
    expect(source.tools).toEqual([createMCPToolKey('query_air_quality', `hubei-${data.hb}`)]);
  });

  test('matched resources do not bypass ACL and a partially authorized bundle remains usable', async () => {
    const data = await scopedFixture();
    const pool: CapabilityToolCandidate[] = [
      {
        key: createMCPToolKey('query_air_quality', 'hubei'),
        identity: {
          sourceType: 'PLATFORM_MANAGED',
          serverId: 'hb',
          serverName: 'hubei',
          toolName: 'query_air_quality',
        },
        capabilities: [{ key: data.hb }],
        scopeMode: 'GLOBAL',
        scopes: [],
        mappingStatus: 'ACTIVE',
        schemaFingerprintValid: true,
      },
      ...['live', 'history'].map(
        (tool): CapabilityToolCandidate => ({
          key: createMCPToolKey(tool, 'hunan'),
          identity: {
            sourceType: 'PLATFORM_MANAGED',
            serverId: 'hn',
            serverName: 'hunan',
            toolName: tool,
          },
          capabilities: [{ key: data.hn }],
          scopeMode: 'GLOBAL',
          scopes: [],
          mappingStatus: 'ACTIVE',
          schemaFingerprintValid: true,
        }),
      ),
    ];
    const planFor = (
      requirements: NonNullable<Awaited<ReturnType<typeof runtime>>>['requiredCapabilities'],
      denied: string[],
    ) =>
      resolveCapabilityRuntimePlan({
        requirements,
        userText: '',
        candidates: pool.filter(
          (candidate) =>
            capabilityToolAccessRejection({
              toolName: candidate.key,
              mappingMatched: true,
              assistantAllowed: true,
              serverAuthorized: true,
              toolAuthorized: !denied.includes(candidate.key),
              userEnabled: true,
              lifecycleAllowed: true,
            }).effective,
        ),
      });
    const hb = await runtime(data.skillId, data.revisionId, ['湖北']);
    expect(planFor(hb!.requiredCapabilities, []).effectiveToolKeys).toEqual([pool[0].key]);
    expect(planFor(hb!.requiredCapabilities, [pool[0].key]).effectiveToolKeys).toEqual([]);
    const hn = await runtime(data.skillId, data.revisionId, ['湖南']);
    const partial = planFor(hn!.requiredCapabilities, [pool[2].key]);
    expect(partial.status).toBe('RESOLVED');
    expect(partial.effectiveToolKeys).toEqual([pool[1].key]);
    expect(partial.coverage).toHaveLength(1);
    expect(partial.missingRequirements).toEqual([]);
  });

  test('base capabilities remain available with no match and duplicates are counted once', () => {
    const base = { requiredCapabilities: [{ key: 'shared' }] };
    const matched = [
      {
        resourceKey: 'hb',
        name: 'HB',
        status: 'ACTIVE' as const,
        content: 'HB',
        requiredCapabilities: [{ key: 'shared' }, { key: 'hb' }],
      },
    ];
    expect(activeResourceCapabilities(base, [])).toEqual([{ key: 'shared' }]);
    expect(activeResourceCapabilities(base, matched)).toEqual([{ key: 'shared' }, { key: 'hb' }]);
  });

  test('legacy resources keep Skill-level capabilities', async () => {
    const data = await fixture();
    const published = await service.publish(String(data.detail.skill._id), actor);
    const result = await runtime(String(data.detail.skill._id), String(published.published!._id), [
      '湖北',
    ]);
    expect(result?.requiredCapabilities).toEqual([{ key: data.mapping.capabilityKey }]);
    expect(
      published.published?.resources.every(
        (resource) => resource.requiredCapabilities === undefined,
      ),
    ).toBe(true);
  });
});

test('migration snapshot conflicts and unsupported atomic writes leave drafts and pointers unchanged', async () => {
  const { detail } = await fixture({ resources: false });
  const id = String(detail.skill._id);
  const expected = {
    updatedAt: detail.skill.updatedAt.toISOString(),
    publishedRevisionId: detail.skill.publishedRevisionId?.toString(),
    draftRevisionId: detail.skill.draftRevisionId?.toString(),
  };
  const before = await service.get(id, actor);
  await expect(
    service.update(id, { instructions: 'MIGRATED' }, actor, {
      expected: { ...expected, updatedAt: '2000-01-01T00:00:00.000Z' },
    }),
  ).rejects.toMatchObject({ code: 'MIGRATION_SNAPSHOT_CONFLICT' });
  await expect(
    service.update(id, { instructions: 'MIGRATED' }, actor, {
      expected,
    }),
  ).rejects.toMatchObject({ code: 'MIGRATION_TRANSACTION_REQUIRED' });
  await expect(
    service.publish(id, actor, {
      expected,
    }),
  ).rejects.toMatchObject({ code: 'MIGRATION_TRANSACTION_REQUIRED' });
  const after = await service.get(id, actor);
  expect(after.skill.updatedAt).toEqual(before.skill.updatedAt);
  expect(String(after.skill.draftRevisionId)).toBe(String(before.skill.draftRevisionId));
  expect(after.skill.publishedRevisionId).toEqual(before.skill.publishedRevisionId);
  expect(after.draft?.instructions).toBe(before.draft?.instructions);
});

test('delete/rebind exposes publication drift; explicit republish restores frozen tools and retains fingerprint checks', async () => {
  const data = await fixture({ resources: false, role: 'ANALYSIS' });
  const skillId = String(data.detail.skill._id);
  const first = await service.publish(skillId, actor);
  const revisionId = String(first.published!._id);
  await mongoose.models.MCPServer.create({
    tenantId: 'fixture-tenant',
    serverName: `rebound-${skillId}`,
    sourceType: 'PLATFORM_MANAGED',
    catalogId: data.mapping.providerId,
    config: {},
  });
  await mongoose.models.CapabilityToolMapping.deleteOne({ _id: data.mapping._id });
  const replacement = await mongoose.models.CapabilityToolMapping.create({
    ...data.mapping.toObject(),
    _id: new mongoose.Types.ObjectId(),
  });
  const read = await service.get(skillId, actor);
  expect(read.publicationDrift?.missingMappingIds).toEqual([String(data.mapping._id)]);
  expect(read.publicationDrift?.unpublishedTools.map((tool) => tool.toolName)).toEqual([
    'query_air_quality',
  ]);
  const dryRun = await planSkillPublicationRepair(mongoose.connection.db!, skillId);
  expect(dryRun.writes).toBe(0);
  expect(dryRun.replacements[0].exactContractCandidates[0].mappingId).toBe(String(replacement._id));
  expect(String((await service.get(skillId, actor)).skill.publishedRevisionId)).toBe(revisionId);
  expect((await service.get(skillId, actor)).skill.draftRevisionId).toBeUndefined();
  const before = await resolveSourceSkillConfigs({
    runtime: (await runtime(skillId, revisionId, []))!,
    tenantId: 'fixture-tenant',
    userId: actor.userId,
  });
  expect(before.tools).toEqual([]);
  const plan = applySkillDependencyDrift(
    {
      status: 'RESOLVED',
      effectiveToolKeys: [],
      coverage: [],
      missingRequirements: [],
      resolvedScopes: [],
    },
    before.publicationDrift,
  );
  expect(plan).toMatchObject({ status: 'UNAVAILABLE', reason: 'SKILL_DEPENDENCIES_CHANGED' });
  await service.update(skillId, { instructions: first.published!.instructions }, actor);
  const republished = await service.publish(skillId, actor);
  const after = await resolveSourceSkillConfigs({
    runtime: (await runtime(skillId, String(republished.published!._id), []))!,
    tenantId: 'fixture-tenant',
    userId: actor.userId,
  });
  expect(after.tools).toEqual([createMCPToolKey('query_air_quality', `rebound-${skillId}`)]);
  expect(hasSkillDependencyDrift(after.publicationDrift)).toBe(false);
  expect(republished.published?.toolMembers?.map((member) => member.mappingId)).toEqual([
    String(replacement._id),
  ]);
  expect((await service.get(skillId, actor)).publicationDrift?.missingMappingIds).toEqual([]);
  await mongoose.models.CapabilityToolMapping.updateOne(
    { _id: replacement._id },
    { $set: { contractFingerprint: 'b'.repeat(64) } },
  );
  const changed = await resolveSourceSkillConfigs({
    runtime: (await runtime(skillId, String(republished.published!._id), []))!,
    tenantId: 'fixture-tenant',
    userId: actor.userId,
  });
  expect(changed.tools).toEqual([]);
  expect(changed.publicationDrift.changedMappingIds).toEqual([String(replacement._id)]);
});

test('audit links each matched scene and base capability to its originating skill without changing runtime selection', async () => {
  const { detail, resources, mapping } = await fixture();
  await service.update(
    String(detail.skill._id),
    {
      resources: resources.map((resource) => ({
        ...resource,
        requiredCapabilities: [{ key: mapping.capabilityKey }],
      })),
    },
    actor,
  );
  const published = await service.publish(String(detail.skill._id), actor);
  const scope = {};
  startExecutionTrace(scope);
  const id = String(detail.skill._id);
  const result = await runtime(
    id,
    String(published.published?._id),
    ['湖南'],
    undefined,
    false,
    [],
    scope,
  );
  expect(result?.status).toBe('SCENARIOS');
  expect(result?.matchedResourceIds).toEqual(['rule-hn']);
  const scene = executionTrace(scope)?.events.find((event) => event.type === 'SCENE');
  expect(scene?.entities).toEqual(
    expect.arrayContaining([
      { kind: 'SCENE', id: 'rule-hn', name: '湖南空气质量业务规则', parentId: id },
      {
        kind: 'CAPABILITY',
        id: mapping.capabilityKey,
        name: mapping.capabilityKey,
        parentId: 'rule-hn',
      },
      { kind: 'CAPABILITY', id: mapping.capabilityKey, name: mapping.capabilityKey, parentId: id },
    ]),
  );
});

test.each([false, true])(
  'base execution retains capability/server audit routes without a scene (configured resources=%s)',
  async (resources) => {
    const data = await fixture({ resources });
    const skillId = String(data.detail.skill._id);
    const published = await service.publish(skillId, actor);
    const scope = {};
    startExecutionTrace(scope);
    auditEvent(scope, {
      type: 'SKILL',
      title: 'Skill 路由',
      status: 'DISCOVERED',
      shortSummary: '',
      entities: [{ kind: 'SKILL', id: skillId, name: '基础取数技能', role: 'PRIMARY' }],
    });
    const result = await runtime(
      skillId,
      String(published.published!._id),
      [],
      undefined,
      false,
      [],
      scope,
      'NOT_APPLICABLE',
    );
    expect(result?.status).toBe('BASE');
    expect(result?.matchedResourceIds).toEqual([]);
    expect(result?.requiredCapabilities).toEqual([{ key: data.mapping.capabilityKey }]);
    const scene = executionTrace(scope)!.events.find((event) => event.type === 'SCENE')!;
    expect(scene.status).toBe('SKIPPED');
    expect(scene.entities.filter((entity) => entity.kind === 'SCENE')).toEqual([]);
    expect(scene.entities).toContainEqual({
      kind: 'CAPABILITY',
      id: data.mapping.capabilityKey,
      name: data.mapping.capabilityKey,
      parentId: skillId,
    });
    auditEvent(scope, {
      type: 'CANDIDATES',
      title: '业务能力',
      status: 'DISCOVERED',
      shortSummary: '',
      entities: [{ kind: 'CAPABILITY', id: data.mapping.capabilityKey, name: '基础数据能力' }],
    });
    auditEvent(scope, {
      type: 'SERVER',
      title: '数据源',
      status: 'DISCOVERED',
      shortSummary: '',
      entities: ['first', 'second'].map((id) => ({
        kind: 'SERVER',
        id,
        name: `数据源 ${id}`,
        parentId: data.mapping.capabilityKey,
      })),
    });
    const stored = readExecutionTrace(JSON.parse(JSON.stringify(executionTrace(scope))))!;
    const view = aggregateRoutes(stored.events);
    expect(view.unlinkedCapabilities).toEqual([]);
    expect(view.routes).toHaveLength(1);
    expect(view.routes[0].scenes).toHaveLength(1);
    expect(view.routes[0].scenes[0].scene).toBeUndefined();
    expect(
      view.routes[0].scenes[0].capabilities.map((capability) => ({
        name: capability.name,
        servers: capability.servers.map((server) => server.id),
      })),
    ).toEqual([{ name: '基础数据能力', servers: ['first', 'second'] }]);
  },
);

test('published scene-only dependencies survive trace serialization and aggregate into separate skill routes', async () => {
  const scope = {};
  startExecutionTrace(scope);
  const fixtures = [await fixture(), await fixture()];
  const ids: string[] = [];
  for (const [index, data] of fixtures.entries()) {
    const skillId = String(data.detail.skill._id);
    ids.push(skillId);
    await service.update(
      skillId,
      {
        requiredCapabilities: [],
        resources: data.resources.map((resource) => ({
          ...resource,
          name: resource.resourceKey === 'rule-hn' ? '湖南' : resource.name,
          requiredCapabilities: [{ key: data.mapping.capabilityKey }],
        })),
      },
      actor,
    );
    const published = await service.publish(skillId, actor);
    const revisionId = String(published.published?._id);
    auditEvent(scope, {
      type: 'SKILL',
      title: 'Skill 路由',
      status: 'DISCOVERED',
      shortSummary: '',
      entities: [
        { kind: 'SKILL', id: skillId, name: `技能 ${index}`, role: index ? 'SUPPORT' : 'PRIMARY' },
      ],
    });
    const result = await runtime(skillId, revisionId, ['湖南'], undefined, false, [], scope);
    expect(result?.matchedResourceIds).toEqual(['rule-hn']);
    expect(result?.requiredCapabilities).toEqual([{ key: data.mapping.capabilityKey }]);
    const scene = executionTrace(scope)
      ?.events.filter((event) => event.type === 'SCENE')
      .at(-1);
    expect(scene?.facts).toEqual(
      expect.arrayContaining([
        { key: 'skillId', value: skillId },
        { key: 'revisionId', value: revisionId },
      ]),
    );
    auditEvent(scope, {
      type: 'CANDIDATES',
      title: '业务能力',
      status: 'DISCOVERED',
      shortSummary: '',
      entities: [{ kind: 'CAPABILITY', id: data.mapping.capabilityKey, name: `能力 ${index}` }],
    });
    auditEvent(scope, {
      type: 'SERVER',
      title: '数据源',
      status: 'DISCOVERED',
      shortSummary: '',
      entities: [
        {
          kind: 'SERVER',
          id: `server-${index}`,
          name: `数据源 ${index}`,
          parentId: data.mapping.capabilityKey,
        },
      ],
    });
  }
  const stored = readExecutionTrace(JSON.parse(JSON.stringify(executionTrace(scope))));
  expect(stored).toBeDefined();
  const view = aggregateRoutes(stored!.events);
  expect(view.unlinkedCapabilities).toEqual([]);
  expect(
    view.routes.map((route) => ({
      skillId: route.skill.id,
      scenes: route.scenes.map((branch) => ({
        name: branch.scene?.name,
        capabilities: branch.capabilities.map((capability) => ({
          key: capability.id,
          servers: capability.servers.map((server) => server.id),
        })),
      })),
    })),
  ).toEqual(
    ids.map((skillId, index) => ({
      skillId,
      scenes: [
        {
          name: '湖南',
          capabilities: [
            { key: fixtures[index].mapping.capabilityKey, servers: [`server-${index}`] },
          ],
        },
      ],
    })),
  );
});
