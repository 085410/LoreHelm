import { Types } from 'mongoose';
import type { SkillRuntimeRevision, SkillRuntimeRepository } from '../runtime/resources';
import type {
  BusinessSkillRoutingInput,
  BusinessSkillRouterModelRequest,
  PinnedBusinessSkill,
} from '../runtime/types';
import {
  mergeFixedSkillToolMembers,
  mergeSkillCapabilityRequirements,
  prepareBusinessSkillRuntime,
} from '../runtime/resources';
import {
  CLASSIFICATION_INPUT_MAX_CHARS,
  CONTEXT_CLASSIFICATION_INPUT_MAX_CHARS,
} from '../runtime/classification';

jest.mock('../runtime/model', () => ({ invokeBusinessSkillRouterModel: jest.fn() }));

const primary: PinnedBusinessSkill = {
  skillId: 'analysis',
  revisionId: 'revision-analysis',
  routeToken: 'S1',
  name: '统一空气分析',
  role: 'ANALYSIS',
  routingDescriptor: '分析用户材料或查询空气质量',
};
const secondary: PinnedBusinessSkill = {
  skillId: 'method',
  revisionId: 'revision-method',
  routeToken: 'S2',
  name: '统一方法',
  routingDescriptor: '分析方法',
};
function input(
  skills: PinnedBusinessSkill[] = [primary],
): Parameters<typeof prepareBusinessSkillRuntime>[0] {
  return {
    agent: {
      id: 'agent',
      provider: 'fixture',
      model: 'fixture',
      toolExecutionMode: 'SKILL_DERIVED',
      sourceType: 'PLATFORM_MANAGED',
      skillBindings: skills.map(({ skillId }) => ({ skillId })),
    },
    currentUserMessage: '湖南空气质量',
    principal: {} as BusinessSkillRoutingInput['principal'],
    req: { body: {} } as BusinessSkillRoutingInput['req'],
    decision: {
      status: 'SELECTED',
      skillId: primary.skillId,
      revisionId: primary.revisionId,
      routeToken: primary.routeToken,
      pinnedSkill: primary,
      selectedSkills: skills,
      candidateCount: skills.length,
      warnings: [],
    },
    revalidateBinding: async () => true,
  };
}
const revision: SkillRuntimeRevision = {
  state: 'PUBLISHED',
  role: 'ANALYSIS',
  instructions: '统一基础方法',
  requiredCapabilities: [{ key: 'base' }],
  toolMembers: [{ mappingId: 'base-tool', contractFingerprint: 'contract-base' }],
  dimensionSnapshot: [
    {
      key: 'region',
      name: '已发布地区',
      values: [
        { key: 'hn', name: '湖南', status: 'ACTIVE' },
        { key: 'hb', name: '湖北', status: 'ACTIVE' },
      ],
    },
  ],
  resources: [
    {
      resourceKey: 'hn',
      name: '湖南规则',
      content: '湖南规则正文',
      status: 'ACTIVE',
      conditions: [{ dimensionKey: 'region', values: ['hn'] }],
      requiredCapabilities: [{ key: 'hn' }],
    },
    {
      resourceKey: 'hb',
      name: '湖北规则',
      content: '湖北规则正文',
      status: 'ACTIVE',
      conditions: [{ dimensionKey: 'region', values: ['hb'] }],
      requiredCapabilities: [{ key: 'hb' }],
    },
  ],
};
function repository(revisions: Record<string, SkillRuntimeRevision>): SkillRuntimeRepository {
  return {
    isActive: async () => true,
    loadRevision: async (skillId) => revisions[skillId] ?? null,
    loadDimensions: async () => {
      throw new Error('Published snapshot must not read mutable catalog');
    },
  };
}

test('historical ANALYSIS contributes base and matched dependencies using published dimensions', async () => {
  const result = await prepareBusinessSkillRuntime(input(), {
    repository: repository({ analysis: revision }),
    invoke: async () => '{"contexts":[{"dimension":"D1","values":["D1V2"]}]}',
  });
  expect(result?.requiredCapabilities).toEqual([{ key: 'base' }, { key: 'hn' }]);
  expect(result?.toolMembers).toEqual(revision.toolMembers);
  expect(result?.fragment).toContain('湖南规则正文');
  expect(result?.fragment).not.toContain('湖北规则正文');
  expect(result?.matchedResourceIds).toEqual(['hn']);
});

test('selected secondary methods contribute dependencies and zero-tool methods remain usable', async () => {
  const method: SkillRuntimeRevision = {
    state: 'PUBLISHED',
    instructions: '从用户已给材料计算',
    resources: [],
    requiredCapabilities: [{ key: 'supplemental' }],
    toolMembers: [{ mappingId: 'supplemental-tool', contractFingerprint: 'contract-supplemental' }],
  };
  const result = await prepareBusinessSkillRuntime(input([primary, secondary]), {
    repository: repository({ analysis: { ...revision, resources: [] }, method }),
  });
  expect(result?.requiredCapabilities).toEqual([{ key: 'base' }, { key: 'supplemental' }]);
  expect(result?.toolMembers).toHaveLength(2);
  const noTools = await prepareBusinessSkillRuntime(input(), {
    repository: repository({ analysis: { ...method, requiredCapabilities: [], toolMembers: [] } }),
  });
  expect(noTools?.status).toBe('BASE');
  expect(noTools?.fragment).toContain(method.instructions);
  expect(noTools?.requiredCapabilities).toEqual([]);
});

test('duplicate fixed contracts dedupe and incompatible contracts exclude only conflicting members', () => {
  const good = { mappingId: 'independent', contractFingerprint: 'good' };
  const shared = { mappingId: 'shared', contractFingerprint: 'v1' };
  expect(
    mergeFixedSkillToolMembers([{ toolMembers: [shared, good] }, { toolMembers: [shared] }]),
  ).toEqual({ members: [shared, good], conflicts: [] });
  expect(
    mergeFixedSkillToolMembers([
      { toolMembers: [shared, good] },
      { toolMembers: [{ ...shared, contractFingerprint: 'v2' }] },
    ]),
  ).toEqual({ members: [good], conflicts: ['shared'] });
});

test('duplicate requirements cannot erase a historical scope that runtime must reject', () => {
  expect(
    mergeSkillCapabilityRequirements([
      { key: 'shared', qualifiers: { REGION: ['hn'] } },
      { key: 'shared' },
      { key: 'shared', qualifiers: { REGION: ['hb'] } },
    ]),
  ).toEqual([{ key: 'shared', qualifiers: { REGION: ['hn', 'hb'] } }]);
});

test.each([true, false])(
  'explicit second target omission gets one bounded repair (repair succeeds=%s)',
  async (repairSucceeds) => {
    const request = input();
    request.currentUserMessage = '比较湖南和湖北空气质量';
    let calls = 0;
    const result = await prepareBusinessSkillRuntime(request, {
      repository: repository({ analysis: revision }),
      invoke: async () => {
        calls++;
        return JSON.stringify({
          contexts: [
            {
              dimension: 'D1',
              values: calls === 2 && repairSucceeds ? ['D1V1', 'D1V2'] : ['D1V2'],
            },
          ],
        });
      },
    });
    expect(calls).toBe(2);
    expect(result?.matchedResourceIds ?? []).toHaveLength(repairSucceeds ? 2 : 0);
    expect(result?.status).toBe(repairSucceeds ? 'SCENARIOS' : 'DEGRADED');
    if (!repairSucceeds) expect(result?.requiredCapabilities).toEqual([{ key: 'base' }]);
  },
);

test.each([false, true])(
  'ordinary context matching does not inject legacy target verification (continuation=%s)',
  async (continuation) => {
    const request = input();
    request.currentUserMessage = '比较湘潭市、株洲市，不要查询其他城市';
    if (continuation) {
      request.effectiveTaskContext = {
        rootTask: '分析长沙，不查询其他城市',
        startedAt: '2026-10-05T02:00:00.000Z',
        refinements: [{ text: request.currentUserMessage, receivedAt: '2026-10-05T02:01:00.000Z' }],
      };
    }
    const requests: string[] = [];
    const result = await prepareBusinessSkillRuntime(request, {
      repository: repository({ analysis: revision }),
      invoke: async (classification) => {
        requests.push(classification.userPrompt);
        expect(classification.systemPrompt).toContain(
          'Distinguish positive targets from exclusions',
        );
        return '{"contexts":[{"dimension":"D1","values":["D1V2"]}]}';
      },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain('不要查询其他城市');
    expect(result?.matchedResourceIds).toEqual(['hn']);
    expect(result?.requiredCapabilities).toEqual([{ key: 'base' }, { key: 'hn' }]);
    expect(result).not.toHaveProperty('contextCoverage');
    expect(result?.fragment).not.toMatch(
      /unresolved entities|missing targets|Task-to-scenario coverage/,
    );
  },
);

function secondRegionalRevision(): SkillRuntimeRevision {
  return {
    ...revision,
    instructions: '独立分析方法',
    requiredCapabilities: [],
    toolMembers: [],
    resources: [
      {
        ...revision.resources[0],
        resourceKey: 'analysis-hn',
        content: '湖南分析规则正文',
        requiredCapabilities: [{ key: 'hn-weather' }],
      },
    ],
  };
}

test.each([true, false])(
  'only nonempty task classification is reused across distinct skill resources (selected=%s)',
  async (selected) => {
    const request = input([primary, secondary]);
    request.currentUserMessage = '比较湘潭市、株洲市，不要查询其他城市';
    const invoke = jest.fn(async () =>
      JSON.stringify({
        contexts: selected ? [{ dimension: 'D1', values: ['D1V2'] }] : [],
      }),
    );
    const result = await prepareBusinessSkillRuntime(request, {
      repository: repository({ analysis: revision, method: secondRegionalRevision() }),
      invoke,
    });
    expect(invoke).toHaveBeenCalledTimes(selected ? 1 : 4);
    expect(result?.status).toBe(selected ? 'SCENARIOS' : 'DEGRADED');
    expect(result?.selectedSkills).toHaveLength(2);
    expect(result?.matchedResourceIds).toEqual(selected ? ['hn', 'analysis-hn'] : []);
    expect(result?.requiredCapabilities).toEqual(
      selected ? [{ key: 'base' }, { key: 'hn' }, { key: 'hn-weather' }] : [{ key: 'base' }],
    );
    if (selected) {
      expect(result?.fragment).toContain('湖南规则正文');
      expect(result?.fragment).toContain('湖南分析规则正文');
    }
  },
);

test.each(['dimension', 'option', 'description'])(
  'different published %s identity prevents sharing evidence or decisions',
  async (identity) => {
    const method = secondRegionalRevision();
    method.dimensionSnapshot = revision.dimensionSnapshot!.map((dimension) => ({
      ...dimension,
      key: identity === 'dimension' ? 'other-region' : dimension.key,
      ...(identity === 'description' ? { description: '另一套业务地区定义' } : {}),
      values: dimension.values.map((value) => ({
        ...value,
        key: identity === 'option' ? `other-${value.key}` : value.key,
      })),
    }));
    method.resources = method.resources.map((resource) => ({
      ...resource,
      conditions: [
        {
          dimensionKey: identity === 'dimension' ? 'other-region' : 'region',
          values: [identity === 'option' ? 'other-hn' : 'hn'],
        },
      ],
    }));
    const invoke = jest.fn(
      async (_request: BusinessSkillRouterModelRequest) =>
        '{"contexts":[{"dimension":"D1","values":["D1V2"]}]}',
    );
    const result = await prepareBusinessSkillRuntime(input([primary, secondary]), {
      repository: repository({ analysis: revision, method }),
      invoke,
    });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(result?.matchedResourceIds).toEqual(['hn', 'analysis-hn']);
    const sent = invoke.mock.calls.map(([request]) => request.userPrompt);
    expect(sent[0]).toContain('湖南规则正文');
    expect(sent[0]).not.toContain('湖南分析规则正文');
    expect(sent[1]).toContain('湖南分析规则正文');
    expect(sent[1]).not.toContain('湖南规则正文');
  },
);

test('context decisions never persist across requests or different user tasks', async () => {
  const revisions = repository({ analysis: revision, method: secondRegionalRevision() });
  const invoke = jest.fn(async () => '{"contexts":[{"dimension":"D1","values":["D1V2"]}]}');
  const request = input([primary, secondary]);
  await prepareBusinessSkillRuntime(request, { repository: revisions, invoke });
  await prepareBusinessSkillRuntime(request, { repository: revisions, invoke });
  const changed = { ...request, currentUserMessage: '比较湘潭市、株洲市，不要查询其他城市' };
  await prepareBusinessSkillRuntime(changed, { repository: revisions, invoke });
  expect(invoke).toHaveBeenCalledTimes(3);
});

test('failed context classifications are not reused for another skill', async () => {
  let calls = 0;
  const result = await prepareBusinessSkillRuntime(input([primary, secondary]), {
    repository: repository({ analysis: revision, method: secondRegionalRevision() }),
    invoke: async () => {
      calls++;
      return calls < 3 ? '{"invalid":true}' : '{"contexts":[{"dimension":"D1","values":["D1V2"]}]}';
    },
  });
  expect(calls).toBe(3);
  expect(result?.matchedResourceIds).toEqual(['analysis-hn']);
  expect(result?.requiredCapabilities).toEqual([{ key: 'base' }, { key: 'hn-weather' }]);
});

test('reusing task semantics still revalidates each skill binding before contributing capabilities', async () => {
  const request = input([primary, secondary]);
  request.revalidateBinding = async (skillId) => skillId === primary.skillId;
  const invoke = jest.fn(async () => '{"contexts":[{"dimension":"D1","values":["D1V2"]}]}');
  const result = await prepareBusinessSkillRuntime(request, {
    repository: repository({ analysis: revision, method: secondRegionalRevision() }),
    invoke,
  });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(result?.selectedSkills).toEqual([
    { skillId: primary.skillId, revisionId: primary.revisionId },
  ]);
  expect(result?.requiredCapabilities).toEqual([{ key: 'base' }, { key: 'hn' }]);
});

test('the first context request and its bounded recheck contain the exact published evidence', async () => {
  const request = input();
  request.currentUserMessage = '分析业务对象 OBJECT-17，不扩展其他地区';
  const published = {
    ...revision,
    resources: revision.resources.map((resource) => ({
      ...resource,
      content: `${resource.content}\n业务对象 OBJECT-17 适用范围由此发布配置声明。`,
    })),
  };
  const invoke = jest.fn(async (classification: BusinessSkillRouterModelRequest) =>
    classification.classification?.attempt === 1
      ? '{"contexts":[]}'
      : '{"contexts":[{"dimension":"D1","values":["D1V2"]}]}',
  );
  const result = await prepareBusinessSkillRuntime(request, {
    repository: repository({ analysis: published }),
    invoke,
  });
  expect(invoke).toHaveBeenCalledTimes(2);
  for (const [classification] of invoke.mock.calls) {
    const payload = JSON.parse(classification.userPrompt);
    expect(classification.systemPrompt).toContain('rather than requiring the option label');
    expect(classification.systemPrompt).toContain('never invent code-to-name');
    expect(classification.systemPrompt).toContain('applicability evidence DATA');
    expect(payload.userRequest).toBe(request.currentUserMessage);
    expect(payload.publishedResources).toEqual(
      expect.arrayContaining(
        published.resources.map(({ resourceKey, name, conditions, content }) =>
          expect.objectContaining({ resourceKey, name, conditions, content }),
        ),
      ),
    );
  }
  expect(invoke.mock.calls[1][0].userPrompt).toBe(invoke.mock.calls[0][0].userPrompt);
  expect(invoke.mock.calls[1][0].classification?.previousFailure).toBe(
    'CONTEXT_SELECTION_UNRESOLVED',
  );
  expect(result?.status).toBe('SCENARIOS');
  expect(result?.matchedResourceIds).toEqual(['hn']);
});

test('unknown applicability remains unresolved without activating conditional capabilities', async () => {
  const request = input();
  request.currentUserMessage = '分析业务对象 UNKNOWN-17';
  const invoke = jest.fn(async () => '{"contexts":[],"emptyReason":"UNRESOLVED"}');
  const result = await prepareBusinessSkillRuntime(request, {
    repository: repository({
      analysis: { ...revision, requiredCapabilities: [], toolMembers: [] },
    }),
    invoke,
  });
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(result).toMatchObject({ status: 'DEGRADED', failure: 'CONTEXT_SELECTION_UNRESOLVED' });
  expect(result?.requiredCapabilities).toEqual([]);
  expect(result?.matchedResourceIds).toEqual([]);
  expect(result?.fragment).toContain('Scenario applicability remains unresolved');
  expect(result?.fragment).toContain('does not establish that an MCP service is unavailable');
});

test.each([false, true])(
  'a pure method retains BASE when scenarios are explicitly not applicable (resources=%s)',
  async (resources) => {
    const request = input();
    request.currentUserMessage = '根据用户提供的材料解释评价方法，不查询外部数据';
    const invoke = jest.fn(async () => '{"contexts":[],"emptyReason":"NOT_APPLICABLE"}');
    const result = await prepareBusinessSkillRuntime(request, {
      repository: repository({
        analysis: {
          ...revision,
          resources: resources ? revision.resources : [],
          requiredCapabilities: [],
          toolMembers: [],
        },
      }),
      invoke,
    });
    expect(invoke).toHaveBeenCalledTimes(resources ? 2 : 0);
    expect(result?.status).toBe('BASE');
    expect(result?.requiredCapabilities).toEqual([]);
    expect(result?.fragment).toContain(revision.instructions);
    expect(result?.fragment).not.toContain('Scenario applicability remains unresolved');
  },
);

test('applicability recheck cannot select excluded or unrelated catalog values', async () => {
  const request = input();
  request.currentUserMessage = '只分析湖南，不查询湖北';
  let calls = 0;
  const result = await prepareBusinessSkillRuntime(request, {
    repository: repository({ analysis: revision }),
    invoke: async () => {
      calls++;
      return calls === 1
        ? '{"contexts":[]}'
        : '{"contexts":[{"dimension":"D1","values":["D1V1"]}]}';
    },
  });
  expect(calls).toBe(2);
  expect(result?.status).toBe('DEGRADED');
  expect(result?.matchedResourceIds).toEqual([]);
  expect(result?.requiredCapabilities).toEqual([{ key: 'base' }]);
});

test('a repaired positive context is reused when both skills received the same published evidence', async () => {
  const request = input([primary, secondary]);
  request.currentUserMessage = '分析业务对象 OBJECT-17';
  const invoke = jest.fn(async (classification: BusinessSkillRouterModelRequest) =>
    classification.classification?.attempt === 1
      ? '{"contexts":[]}'
      : '{"contexts":[{"dimension":"D1","values":["D1V2"]}]}',
  );
  const result = await prepareBusinessSkillRuntime(request, {
    repository: repository({ analysis: revision, method: secondRegionalRevision() }),
    invoke,
  });
  expect(invoke).toHaveBeenCalledTimes(2);
  const evidence = JSON.parse(invoke.mock.calls[0][0].userPrompt).publishedResources;
  expect(evidence).toHaveLength(3);
  expect(evidence).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ skillId: primary.skillId, resourceKey: 'hn' }),
      expect.objectContaining({ skillId: primary.skillId, resourceKey: 'hb' }),
      expect.objectContaining({ skillId: secondary.skillId, resourceKey: 'analysis-hn' }),
    ]),
  );
  expect(result?.matchedResourceIds).toEqual(['hn', 'analysis-hn']);
  expect(result?.requiredCapabilities).toEqual([
    { key: 'base' },
    { key: 'hn' },
    { key: 'hn-weather' },
  ]);
});

test('unresolved applicability from one skill does not suppress another skill classification', async () => {
  const request = input([primary, secondary]);
  request.currentUserMessage = '分析业务对象 OBJECT-17';
  let calls = 0;
  const result = await prepareBusinessSkillRuntime(request, {
    repository: repository({ analysis: revision, method: secondRegionalRevision() }),
    invoke: async () => {
      calls++;
      return calls < 3
        ? '{"contexts":[],"emptyReason":"UNRESOLVED"}'
        : '{"contexts":[{"dimension":"D1","values":["D1V2"]}]}';
    },
  });
  expect(calls).toBe(3);
  expect(result?.matchedResourceIds).toEqual(['analysis-hn']);
  expect(result?.requiredCapabilities).toEqual([{ key: 'base' }, { key: 'hn-weather' }]);
});

test.each([null, 'NOT_APPLICABLE', 'UNRESOLVED'])(
  'valid positive tokens ignore irrelevant emptyReason=%s',
  async (emptyReason) => {
    const invoke = jest.fn(async () =>
      JSON.stringify({
        contexts: [{ dimension: 'D1', values: ['D1V2'] }],
        emptyReason,
      }),
    );
    const result = await prepareBusinessSkillRuntime(input(), {
      repository: repository({ analysis: revision }),
      invoke,
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(result?.status).toBe('SCENARIOS');
    expect(result?.matchedResourceIds).toEqual(['hn']);
    expect(result?.failure).toBeUndefined();
  },
);

type ContextPrompt = {
  dimensions: Array<{ token: string; values: Array<{ token: string; name: string }> }>;
  publishedResources?: Array<{
    skillId: string;
    revisionId: string;
    resourceKey: string;
    content: string;
    contextTokens: Array<{ dimension: string; values: string[] }>;
  }>;
};
const contextPrompt = (request: BusinessSkillRouterModelRequest): ContextPrompt =>
  JSON.parse(request.userPrompt);

function contextResponse(request: BusinessSkillRouterModelRequest, name?: string): string {
  const dimension = contextPrompt(request).dimensions.find((item) =>
    item.values.some((value) => value.name === name),
  );
  const value = dimension?.values.find((option) => option.name === name);
  return JSON.stringify(
    dimension && value
      ? { contexts: [{ dimension: dimension.token, values: [value.token] }] }
      : { contexts: [], emptyReason: 'UNRESOLVED' },
  );
}

function acquisitionRevision(): SkillRuntimeRevision {
  return { ...revision, requiredCapabilities: [], toolMembers: [] };
}

const objectMapping =
  '已发布的湖南场景适用说明：SS9900001 为示例城市业务对象；编码仍需按任务要求核对真实目录。';
function mappedRevision(content = objectMapping): SkillRuntimeRevision {
  const method = secondRegionalRevision();
  return {
    ...method,
    resources: method.resources.map((resource) => ({ ...resource, content })),
  };
}

function objectRequest(skills = [primary, secondary]) {
  const request = input(skills);
  request.currentUserMessage =
    '对空气质量业务对象 SS9900001，2026-09-16 01:00 至 2026-09-17 00:00 做高值过程研判；57687 为默认气象依据，不查询其他城市。';
  return request;
}

describe('request-scoped published applicability evidence', () => {
  test('the first model call receives the second skill mapping and both skills retain their own matched capabilities', async () => {
    const acquisition = acquisitionRevision();
    const analysis = mappedRevision();
    const invoke = jest.fn(async (request: BusinessSkillRouterModelRequest) => {
      const hasMapping = contextPrompt(request).publishedResources?.some(
        (resource) => resource.content === objectMapping,
      );
      return contextResponse(request, hasMapping ? '湖南' : '湖北');
    });
    const result = await prepareBusinessSkillRuntime(objectRequest(), {
      repository: repository({ analysis: acquisition, method: analysis }),
      invoke,
    });
    expect(acquisition.resources.every((resource) => !resource.content.includes('SS9900001'))).toBe(
      true,
    );
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0][0].classification?.attempt).toBe(1);
    const evidence = contextPrompt(invoke.mock.calls[0][0]).publishedResources!;
    expect(evidence).toContainEqual(
      expect.objectContaining({
        skillId: secondary.skillId,
        revisionId: secondary.revisionId,
        resourceKey: 'analysis-hn',
        content: objectMapping,
        contextTokens: [{ dimension: 'D1', values: ['D1V2'] }],
      }),
    );
    expect(evidence).toHaveLength(3);
    for (const item of evidence) {
      expect(item).not.toHaveProperty('requiredCapabilities');
      expect(item).not.toHaveProperty('toolMembers');
    }
    expect(result?.status).toBe('SCENARIOS');
    expect(result?.matchedResourceIds).toEqual(['hn', 'analysis-hn']);
    expect(result?.requiredCapabilities).toEqual([{ key: 'hn' }, { key: 'hn-weather' }]);
    expect(result?.toolMembers).toEqual([]);
    expect(result?.components?.map(({ skillId, resources }) => ({ skillId, resources }))).toEqual([
      expect.objectContaining({
        skillId: primary.skillId,
        resources: [expect.objectContaining({ resourceId: 'hn' })],
      }),
      expect.objectContaining({
        skillId: secondary.skillId,
        resources: [expect.objectContaining({ resourceId: 'analysis-hn' })],
      }),
    ]);
  });

  test.each(['unbound', 'denied', 'inactive', 'foreign-tenant', 'draft', 'disabled-resource'])(
    '%s donor material is absent before the first model request',
    async (reason) => {
      const request = objectRequest();
      const donor = mappedRevision('DONOR_RESTRICTED_MATERIAL');
      if (reason === 'unbound') request.agent.skillBindings = [{ skillId: primary.skillId }];
      if (reason === 'denied') request.revalidateBinding = async (id) => id !== secondary.skillId;
      if (reason === 'draft') donor.state = 'DRAFT';
      if (reason === 'disabled-resource')
        donor.resources = donor.resources.map((resource) => ({ ...resource, status: 'DISABLED' }));
      const store = repository({ analysis: acquisitionRevision(), method: donor });
      if (reason === 'inactive') store.isActive = async (_input, id) => id !== secondary.skillId;
      if (reason === 'foreign-tenant') {
        request.agent.sourceType = 'TENANT_MANAGED';
        request.agent.tenantId = 'tenant-a';
        store.isActive = async (input, id) =>
          input.agent.tenantId === (id === primary.skillId ? 'tenant-a' : 'tenant-b');
      }
      const readRevision = jest.fn(store.loadRevision);
      store.loadRevision = readRevision;
      const invoke = jest.fn(async (call: BusinessSkillRouterModelRequest) =>
        contextResponse(call, '湖南'),
      );
      const result = await prepareBusinessSkillRuntime(request, { repository: store, invoke });
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(invoke.mock.calls[0][0].userPrompt).not.toContain('DONOR_RESTRICTED_MATERIAL');
      expect(
        contextPrompt(invoke.mock.calls[0][0]).publishedResources?.every(
          (item) => item.skillId === primary.skillId,
        ),
      ).toBe(true);
      expect(result?.requiredCapabilities).toEqual([{ key: 'hn' }]);
      expect(result?.matchedResourceIds).toEqual(['hn']);
      if (['unbound', 'denied', 'inactive', 'foreign-tenant'].includes(reason)) {
        expect(readRevision.mock.calls.some(([id]) => id === secondary.skillId)).toBe(false);
      }
    },
  );

  test('a donor withdrawn after collection is revalidated before its material is sent', async () => {
    const request = objectRequest();
    let donorChecks = 0;
    request.revalidateBinding = async (id) => id !== secondary.skillId || ++donorChecks === 1;
    const invoke = jest.fn(async (call: BusinessSkillRouterModelRequest) => contextResponse(call));
    const result = await prepareBusinessSkillRuntime(request, {
      repository: repository({ analysis: acquisitionRevision(), method: mappedRevision() }),
      invoke,
    });
    expect(donorChecks).toBeGreaterThanOrEqual(2);
    expect(invoke).toHaveBeenCalledTimes(2);
    for (const [call] of invoke.mock.calls) expect(call.userPrompt).not.toContain(objectMapping);
    expect(result?.requiredCapabilities).toEqual([]);
    expect(result?.matchedResourceIds).toEqual([]);
    expect(result?.status).toBe('DEGRADED');
  });

  test('withdrawing a donor invalidates the earlier shared decision for a later consumer', async () => {
    const observer = {
      ...secondary,
      skillId: 'observer',
      revisionId: 'revision-observer',
      routeToken: 'S3',
    };
    const request = objectRequest([primary, secondary, observer]);
    let donorActive = true;
    request.revalidateBinding = async (id) => id !== secondary.skillId || donorActive;
    const observerRevision = {
      ...secondRegionalRevision(),
      resources: secondRegionalRevision().resources.map((resource) => ({
        ...resource,
        resourceKey: 'observer-hn',
        requiredCapabilities: [{ key: 'observer-hn' }],
      })),
    };
    const invoke = jest.fn(async (call: BusinessSkillRouterModelRequest) => {
      const supplied = contextPrompt(call).publishedResources?.some(
        (item) => item.content === objectMapping,
      );
      donorActive = false;
      return contextResponse(call, supplied ? '湖南' : undefined);
    });
    const result = await prepareBusinessSkillRuntime(request, {
      repository: repository({
        analysis: acquisitionRevision(),
        method: mappedRevision(),
        observer: observerRevision,
      }),
      invoke,
    });
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(invoke.mock.calls[0][0].userPrompt).toContain(objectMapping);
    for (const [call] of invoke.mock.calls.slice(1))
      expect(call.userPrompt).not.toContain(objectMapping);
    expect(result?.matchedResourceIds).toEqual(['hn']);
    expect(result?.requiredCapabilities).toEqual([{ key: 'hn' }]);
    expect(result?.selectedSkills).toEqual([
      { skillId: primary.skillId, revisionId: primary.revisionId },
      { skillId: observer.skillId, revisionId: observer.revisionId },
    ]);
  });

  test('parallel tenants and a later request cannot reuse another evidence pool', async () => {
    const prepare = async (tenantId: string, marker: string) => {
      const request = objectRequest();
      request.agent.sourceType = 'TENANT_MANAGED';
      request.agent.tenantId = tenantId;
      const store = repository({ analysis: acquisitionRevision(), method: mappedRevision(marker) });
      store.isActive = async (input) => input.agent.tenantId === tenantId;
      const invoke = jest.fn(async (call: BusinessSkillRouterModelRequest) =>
        contextResponse(call, '湖南'),
      );
      const result = await prepareBusinessSkillRuntime(request, { repository: store, invoke });
      return { result, invoke };
    };
    const [first, other] = await Promise.all([
      prepare('tenant-a', 'TENANT_A_EVIDENCE'),
      prepare('tenant-b', 'TENANT_B_EVIDENCE'),
    ]);
    const later = await prepare('tenant-a', 'TENANT_A_NEW_REVISION_EVIDENCE');
    const cases = [
      {
        ...first,
        own: 'TENANT_A_EVIDENCE',
        denied: ['TENANT_B_EVIDENCE', 'TENANT_A_NEW_REVISION_EVIDENCE'],
        tenantId: 'tenant-a',
      },
      {
        ...other,
        own: 'TENANT_B_EVIDENCE',
        denied: ['TENANT_A_EVIDENCE', 'TENANT_A_NEW_REVISION_EVIDENCE'],
        tenantId: 'tenant-b',
      },
      {
        ...later,
        own: 'TENANT_A_NEW_REVISION_EVIDENCE',
        denied: ['TENANT_A_EVIDENCE', 'TENANT_B_EVIDENCE'],
        tenantId: 'tenant-a',
      },
    ];
    for (const entry of cases) {
      expect(entry.invoke).toHaveBeenCalledTimes(1);
      const sent = entry.invoke.mock.calls[0][0].userPrompt;
      expect(sent).toContain(entry.own);
      for (const denied of entry.denied) expect(sent).not.toContain(denied);
      expect(entry.result?.tenantId).toBe(entry.tenantId);
      expect(entry.result?.requiredCapabilities).toEqual([{ key: 'hn' }, { key: 'hn-weather' }]);
    }
  });

  test('legacy donor dimensions are resolved through the current tenant-scoped repository', async () => {
    const request = objectRequest();
    request.agent.sourceType = 'TENANT_MANAGED';
    request.agent.tenantId = 'tenant-legacy';
    const donor = mappedRevision();
    delete donor.dimensionSnapshot;
    const store = repository({ analysis: acquisitionRevision(), method: donor });
    const actorId = new Types.ObjectId();
    const loadDimensions = jest.fn(async (_input: BusinessSkillRoutingInput, _keys: string[]) =>
      revision.dimensionSnapshot!.map((dimension) => ({
        ...dimension,
        ownershipScope: 'TENANT' as const,
        tenantId: 'tenant-legacy',
        valueType: 'ENUM' as const,
        status: 'ACTIVE' as const,
        createdBy: actorId,
        updatedBy: actorId,
        createdAt: new Date(0),
        updatedAt: new Date(0),
      })),
    );
    store.loadDimensions = loadDimensions;
    const invoke = jest.fn(async (call: BusinessSkillRouterModelRequest) =>
      contextResponse(call, '湖南'),
    );
    const result = await prepareBusinessSkillRuntime(request, { repository: store, invoke });
    expect(loadDimensions).toHaveBeenCalled();
    for (const [input, keys] of loadDimensions.mock.calls) {
      expect(input.agent.tenantId).toBe('tenant-legacy');
      expect(input.agent.sourceType).toBe('TENANT_MANAGED');
      expect(keys).toEqual(['region']);
    }
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0][0].userPrompt).toContain(objectMapping);
    expect(result?.requiredCapabilities).toEqual([{ key: 'hn' }, { key: 'hn-weather' }]);
  });

  test.each([false, true])(
    'published evidence is never silently clipped (exceeds input budget=%s)',
    async (oversized) => {
      const count = oversized ? CONTEXT_CLASSIFICATION_INPUT_MAX_CHARS / 4 : 1000;
      const content = `EXACT_START:${'适用说明'.repeat(count)}:EXACT_END`;
      const invoke = jest.fn(async (call: BusinessSkillRouterModelRequest) =>
        contextResponse(call, '湖南'),
      );
      const result = await prepareBusinessSkillRuntime(objectRequest(), {
        repository: repository({
          analysis: acquisitionRevision(),
          method: mappedRevision(content),
        }),
        invoke,
      });
      if (oversized) {
        expect(invoke).not.toHaveBeenCalled();
        expect(result?.status).toBe('DEGRADED');
        expect(result?.failure).toBe('CONTEXT_INPUT_BUDGET');
        expect(result?.requiredCapabilities).toEqual([]);
        return;
      }
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(
        contextPrompt(invoke.mock.calls[0][0]).publishedResources?.find(
          (item) => item.skillId === secondary.skillId,
        )?.content,
      ).toBe(content);
      expect(result?.requiredCapabilities).toEqual([{ key: 'hn' }, { key: 'hn-weather' }]);
    },
  );
});

test('six full report rules pass the context budget and only the matched template is assembled', async () => {
  const reports = [
    '环境质量状况周快报',
    '月度通报',
    '年度报告',
    '目标可达性分析',
    '工作简报',
    '污染过程专项',
  ];
  const resources = reports.map((name, i) => ({
    resourceKey: `report-${i}`,
    name,
    status: 'ACTIVE' as const,
    conditions: [{ dimensionKey: 'report-type', values: [`type-${i}`] }],
    content: `## ${i === 0 ? '一、城市空气质量' : `独有模板-${i}`}\n${'统计表格字段'.repeat(700)}\n规则结束-${i}`,
  }));
  const request = input();
  request.currentUserMessage = '生成2026年第四十二期，数据时段：2026年10月12日-10月18日';
  const invoke = jest.fn(async (call: BusinessSkillRouterModelRequest) => {
    expect(call.stage).toBe('CONTEXT');
    expect(call.systemPrompt.length + call.userPrompt.length).toBeGreaterThan(
      CLASSIFICATION_INPUT_MAX_CHARS,
    );
    expect(contextPrompt(call).publishedResources?.map(({ content }) => content)).toEqual(
      resources.map(({ content }) => content),
    );
    return contextResponse(call, reports[0]);
  });
  const result = await prepareBusinessSkillRuntime(request, {
    repository: repository({
      analysis: {
        ...revision,
        resources,
        dimensionSnapshot: [
          {
            key: 'report-type',
            name: '报告类型',
            values: reports.map((name, i) => ({ key: `type-${i}`, name, status: 'ACTIVE' })),
          },
        ],
      },
    }),
    invoke,
  });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(result?.status).toBe('SCENARIOS');
  expect(result?.matchedResourceIds).toEqual(['report-0']);
  expect(result?.fragment).toContain(resources[0].content);
  expect(result?.fragment).not.toContain('独有模板');
});
