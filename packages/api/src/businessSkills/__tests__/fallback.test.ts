jest.mock('@langchain/mistralai', () => ({}));
jest.mock('../runtime/model', () => ({ invokeBusinessSkillRouterModel: jest.fn() }));

import mongoose from 'mongoose';
import type {
  BusinessSkillRoutingAgent,
  BusinessSkillRoutingDecision,
  BusinessSkillRoutingRepository,
  BusinessSkillRoutingRevisionRecord,
  BusinessSkillRoutingSkillRecord,
} from '../runtime/types';
import type { FallbackRevision } from '../runtime/fallback';
import type { CapabilityToolCandidate } from '../runtime/capabilities';
import { resolveCapabilityRuntimePlan } from '../runtime/capabilities';
import { prepareAssistantFallbackRuntime } from '../runtime/fallback';

function fixture(count = 2) {
  const skills: BusinessSkillRoutingSkillRecord[] = [];
  const revisions = new Map<string, FallbackRevision>();
  const allowed = new Set<string>();
  for (let index = 0; index < count; index++) {
    const skillId = new mongoose.Types.ObjectId();
    const revisionId = new mongoose.Types.ObjectId();
    skills.push({
      _id: skillId,
      name: `Published plan ${index}`,
      ownershipScope: 'TENANT',
      tenantId: 'tenant-a',
      status: 'ACTIVE',
      publishedRevisionId: revisionId,
    });
    allowed.add(String(skillId));
    revisions.set(String(revisionId), {
      skillId,
      state: 'PUBLISHED',
      requiredCapabilities: [{ key: 'air', qualifiers: { region: [`region-${index}`] } }],
      resources: [
        {
          resourceKey: `active-${index}`,
          name: 'Active supplemental method',
          status: 'ACTIVE',
          content: 'UNSELECTED_INSTRUCTIONS_MUST_NOT_APPEAR',
          requiredCapabilities: [{ key: `active-capability-${index}` }],
        },
        {
          resourceKey: `disabled-${index}`,
          name: 'Disabled supplemental method',
          status: 'DISABLED',
          content: 'DISABLED_INSTRUCTIONS_MUST_NOT_APPEAR',
          requiredCapabilities: [{ key: `disabled-capability-${index}` }],
        },
      ],
      toolMembers: [{ mappingId: `mapping-${index}`, contractFingerprint: `fingerprint-${index}` }],
    });
  }
  const agent: BusinessSkillRoutingAgent = {
    id: 'assistant-a',
    provider: 'fixture',
    model: 'fixture',
    sourceType: 'TENANT_MANAGED',
    tenantId: 'tenant-a',
    toolExecutionMode: 'SKILL_DERIVED',
    skillBindings: skills.map((skill) => ({ skillId: skill._id })),
  };
  const repository: BusinessSkillRoutingRepository = {
    findOwnedSkillsByIds: async ({ skillIds }) => {
      const ids = new Set(skillIds.map(String));
      return skills.filter((skill) => ids.has(String(skill._id)));
    },
    findPublishedRevisionsByIds: async (ids) =>
      ids.flatMap((revisionId): BusinessSkillRoutingRevisionRecord[] => {
        const revision = revisions.get(String(revisionId));
        return revision ? [{ ...revision, _id: revisionId, routingDescriptor: 'fixture' }] : [];
      }),
  };
  const input = {
    agent,
    requestId: 'request-a',
    decision: {
      status: 'NONE',
      candidateCount: count,
      warnings: [],
    } as BusinessSkillRoutingDecision,
    revalidateBinding: async (skillId: string) =>
      allowed.has(skillId) &&
      agent.skillBindings!.some((binding) => String(binding.skillId) === skillId),
  };
  const dependencies = {
    repository,
    revisions: async (_skillId: string, revisionId: string) => revisions.get(revisionId) ?? null,
  };
  return { agent, skills, revisions, allowed, repository, input, dependencies };
}

test('an unmatched request gets a published metadata-only tool pool, with qualifier alternatives preserved', async () => {
  const { input, dependencies } = fixture();
  const runtime = await prepareAssistantFallbackRuntime(input, dependencies);
  expect(runtime).toMatchObject({
    mode: 'ASSISTANT_FALLBACK',
    fragment: '',
    matchedCount: 0,
    ownershipScope: 'TENANT',
    tenantId: 'tenant-a',
  });
  expect(runtime?.requiredCapabilities).toEqual([
    { key: 'air', qualifiers: { region: ['region-0'] } },
    { key: 'active-capability-0' },
    { key: 'air', qualifiers: { region: ['region-1'] } },
    { key: 'active-capability-1' },
  ]);
  expect(runtime?.toolMembers).toHaveLength(2);
  expect(runtime?.fallbackSources).toHaveLength(2);
  expect(runtime?.selectedSkills).toBeUndefined();
  expect(runtime?.components).toBeUndefined();
  expect(JSON.stringify(runtime)).not.toContain('UNSELECTED_INSTRUCTIONS');
});

test('the existing resolver unions independent capabilities without admitting legacy scoped requirements', async () => {
  const { input, dependencies } = fixture();
  const runtime = await prepareAssistantFallbackRuntime(input, dependencies);
  const candidate = (key: string): CapabilityToolCandidate => ({
    key,
    identity: {
      sourceType: 'TENANT_MANAGED',
      serverId: key,
      serverName: key,
      toolName: key,
    },
    capabilities: [{ key }],
    scopeMode: 'GLOBAL',
    scopes: [],
    mappingStatus: 'ACTIVE',
    schemaFingerprintValid: true,
  });
  const plan = resolveCapabilityRuntimePlan({
    requirements: runtime!.requiredCapabilities,
    candidates: ['active-capability-0', 'active-capability-1', 'air'].map(candidate),
    userText: 'Use the Assistant tools if appropriate',
  });
  expect(plan.effectiveToolKeys).toEqual(['active-capability-0', 'active-capability-1']);
  expect(plan.missingRequirements).toEqual([
    { key: 'air', qualifiers: { region: ['region-0'] } },
    { key: 'air', qualifiers: { region: ['region-1'] } },
  ]);
});

test.each([
  undefined,
  { status: 'FAILED', failureCode: 'ROUTER_TIMEOUT', candidateCount: 2, warnings: [] },
  {
    status: 'NONE',
    blockedReason: 'INCOMPLETE_SKILL_COMPOSITION',
    candidateCount: 2,
    warnings: [],
  },
] as Array<BusinessSkillRoutingDecision | undefined>)(
  'does not recover absent, failed or rejected routing decisions: %s',
  async (decision) => {
    const { input, dependencies, repository } = fixture();
    const read = jest.spyOn(repository, 'findOwnedSkillsByIds');
    expect(
      await prepareAssistantFallbackRuntime({ ...input, decision }, dependencies),
    ).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  },
);

test('legacy direct MCP configuration and a missing tenant cannot enter the derived pool', async () => {
  const { input, dependencies } = fixture();
  expect(
    await prepareAssistantFallbackRuntime(
      { ...input, agent: { ...input.agent, toolExecutionMode: 'DIRECT_MCP' } },
      dependencies,
    ),
  ).toBeUndefined();
  expect(
    await prepareAssistantFallbackRuntime(
      { ...input, agent: { ...input.agent, tenantId: undefined } },
      dependencies,
    ),
  ).toBeUndefined();
});

test('a selected plan never gets replaced by the Assistant fallback pool', async () => {
  const { input, dependencies, skills } = fixture();
  const pinnedSkill = {
    skillId: String(skills[0]._id),
    revisionId: String(skills[0].publishedRevisionId),
    routeToken: 'S1',
    name: 'Selected plan',
    routingDescriptor: 'fixture',
  };
  expect(
    await prepareAssistantFallbackRuntime(
      {
        ...input,
        decision: {
          status: 'SELECTED',
          ...pinnedSkill,
          pinnedSkill,
          candidateCount: 2,
          warnings: [],
        },
      },
      dependencies,
    ),
  ).toBeUndefined();
});

test.each([
  { restateRequired: true },
  { clarificationStatus: 'INSUFFICIENT' },
  { clarificationStatus: 'CANCEL' },
  { expiredFollowUp: true },
])('untrusted or unresolved task state cannot enter the fallback pool: %s', async (taskState) => {
  const { input, dependencies, repository } = fixture();
  const read = jest.spyOn(repository, 'findOwnedSkillsByIds');
  expect(
    await prepareAssistantFallbackRuntime({ ...input, taskState }, dependencies),
  ).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});

test('an expired follow-up remains blocked while an explicitly classified new task can use the pool', async () => {
  const { input, dependencies } = fixture();
  const decision: Extract<BusinessSkillRoutingDecision, { status: 'NONE' }> = {
    status: 'NONE',
    candidateCount: 2,
    warnings: [],
    selectionSource: 'FOLLOW_UP',
  };
  expect(
    await prepareAssistantFallbackRuntime(
      { ...input, decision, taskState: { expiredFollowUp: true } },
      dependencies,
    ),
  ).toBeUndefined();
  const runtime = await prepareAssistantFallbackRuntime(
    {
      ...input,
      decision: { ...decision, selectionSource: 'CURRENT_MESSAGE' },
      taskState: { expiredFollowUp: true },
    },
    dependencies,
  );
  expect(runtime?.toolMembers).toHaveLength(2);
});

test.each(['disabled', 'unpublished', 'draft', 'unbound'] as const)(
  'initial unavailable plans do not enter the published pool: %s',
  async (change) => {
    const { input, dependencies, skills, revisions, agent } = fixture();
    if (change === 'disabled') skills[0].status = 'DISABLED';
    if (change === 'unpublished') skills[0].publishedRevisionId = undefined;
    if (change === 'draft') revisions.get(String(skills[0].publishedRevisionId))!.state = 'DRAFT';
    if (change === 'unbound') agent.skillBindings = [{ skillId: skills[1]._id }];
    const runtime = await prepareAssistantFallbackRuntime(input, dependencies);
    expect(runtime?.toolMembers?.map((member) => member.mappingId)).toEqual(['mapping-1']);
  },
);

test('withdrawing one binding preserves independent sources, and later restoration cannot expand a run', async () => {
  const { input, dependencies, allowed, skills } = fixture();
  const runtime = await prepareAssistantFallbackRuntime(input, dependencies);
  allowed.delete(String(skills[0]._id));
  expect(await runtime?.revalidate()).toBe(true);
  expect(runtime?.toolMembers).toEqual([
    { mappingId: 'mapping-1', contractFingerprint: 'fingerprint-1' },
  ]);
  expect(runtime?.fallbackSources).toEqual([
    { skillId: String(skills[1]._id), revisionId: String(skills[1].publishedRevisionId) },
  ]);
  allowed.add(String(skills[0]._id));
  expect(await runtime?.revalidate()).toBe(true);
  expect(runtime?.toolMembers).toHaveLength(1);
  skills[1].status = 'DISABLED';
  expect(await runtime?.revalidate()).toBe(false);
  expect(runtime?.requiredCapabilities).toEqual([]);
  expect(runtime?.toolMembers).toEqual([]);
});

test.each(['tenant', 'source', 'publication', 'revision'] as const)(
  'source changes shrink rather than expand the candidate pool: %s',
  async (change) => {
    const { input, dependencies, skills, revisions } = fixture();
    const runtime = await prepareAssistantFallbackRuntime(input, dependencies);
    if (change === 'tenant') skills[0].tenantId = 'tenant-b';
    if (change === 'source') skills[0].ownershipScope = 'PLATFORM';
    if (change === 'publication') skills[0].publishedRevisionId = new mongoose.Types.ObjectId();
    if (change === 'revision')
      revisions.get(String(skills[0].publishedRevisionId))!.state = 'RETIRED';
    expect(await runtime?.revalidate()).toBe(true);
    expect(runtime?.toolMembers?.map((member) => member.mappingId)).toEqual(['mapping-1']);
  },
);

test('modified published contents cannot mutate a captured pool or introduce a new tool', async () => {
  const { input, dependencies, skills, revisions } = fixture();
  const runtime = await prepareAssistantFallbackRuntime(input, dependencies);
  const revision = revisions.get(String(skills[0].publishedRevisionId))!;
  revision.toolMembers!.push({ mappingId: 'injected', contractFingerprint: 'new' });
  revision.requiredCapabilities.push({ key: 'injected-capability' });
  expect(runtime?.toolMembers).toHaveLength(2);
  expect(await runtime?.revalidate()).toBe(true);
  expect(runtime?.toolMembers?.map((member) => member.mappingId)).toEqual(['mapping-1']);
  expect(runtime?.requiredCapabilities).not.toContainEqual({ key: 'injected-capability' });
});

test('one unreadable source is excluded without dropping the other source', async () => {
  const { input, dependencies, skills } = fixture();
  const read = dependencies.revisions;
  dependencies.revisions = async (skillId, revisionId) => {
    if (skillId === String(skills[0]._id)) throw new Error('fixture metadata failure');
    return read(skillId, revisionId);
  };
  const runtime = await prepareAssistantFallbackRuntime(input, dependencies);
  expect(runtime?.toolMembers?.map((member) => member.mappingId)).toEqual(['mapping-1']);
});

test('conflicting snapshots of the same mapping stay excluded without dropping independent mappings', async () => {
  const { input, dependencies, skills, revisions, allowed } = fixture();
  revisions.get(String(skills[1].publishedRevisionId))!.toolMembers!.push({
    mappingId: 'mapping-0',
    contractFingerprint: 'conflicting',
  });
  const runtime = await prepareAssistantFallbackRuntime(input, dependencies);
  expect(runtime?.toolMembers?.map((member) => member.mappingId)).toEqual(['mapping-1']);
  allowed.delete(String(skills[0]._id));
  expect(await runtime?.revalidate()).toBe(true);
  expect(runtime?.toolMembers?.map((member) => member.mappingId)).toEqual(['mapping-1']);
});

test('aborted preparation does not continue metadata reads', async () => {
  const { input, dependencies, repository } = fixture();
  const abort = new AbortController();
  abort.abort(new Error('fixture aborted'));
  const read = jest.spyOn(repository, 'findOwnedSkillsByIds');
  await expect(
    prepareAssistantFallbackRuntime({ ...input, signal: abort.signal }, dependencies),
  ).rejects.toThrow('fixture aborted');
  expect(read).not.toHaveBeenCalled();
});
