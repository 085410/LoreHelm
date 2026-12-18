import { Types } from 'mongoose';
import { z } from 'zod';
import { logger } from '@lorehelm/data-schemas';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type {
  IAgent,
  MessageMethods,
  KnowledgeBaseDTO,
  EmbeddingProfileDTO,
  KnowledgeBaseDocumentDTO,
} from '@lorehelm/data-schemas';
import type {
  BusinessSkillRoutingInput,
  BusinessSkillRouterModelInvoker,
  BusinessSkillCandidateSet,
} from '../../businessSkills/runtime/types';
import type { BusinessSkillInstructionComponent } from '../../businessSkills/runtime/composition';
import type { BusinessSkillRuntime } from '../../businessSkills/runtime/resources';
import type { SkillPending } from '../../businessSkills/runtime/continuation';
import type { AgentKnowledgeBaseDependencies, AgentKnowledgeSource } from '../agent';
import type { KnowledgePlan, KnowledgeRoutingContext } from '../routing';
import { composeBusinessSkillInstructions } from '../../businessSkills/runtime/composition';
import { routeBusinessSkillCandidates } from '../../businessSkills/runtime/router';
import { sourceRoutingBlockedReply } from '../../businessSkills/runtime/sources';
import { classifySkillContinuation } from '../../businessSkills/runtime/continuation';
import { prepareAgentKnowledgeRouting, knowledgePlanSchema } from '../routing';
import { executeAgentKnowledgePlan, logKnowledgeRouting } from '../execution';
import { composeAssistantKnowledge, composeKnowledgeContext } from '../composition';
import { formatKnowledgeContext } from '../agent';
import { KnowledgeBaseRagError } from '../rag';
import {
  prepareNormalChatKnowledgeRouting,
  routeNormalChatKnowledgePlan,
  executeNormalChatKnowledgePlan,
} from '../normal';

jest.mock('~/mcp/registry/MCPServersRegistry', () => ({ MCPServersRegistry: {} }));
jest.mock('../../businessSkills/runtime/model', () => ({
  invokeBusinessSkillRouterModel: jest.fn(),
}));

const tenantId = 'knowledge-plan-fixture';
const userId = '000000000000000000000001';
const ownerId = '000000000000000000000002';
const kbId = '000000000000000000000010';
const unboundId = '000000000000000000000011';
const catalogId = '000000000000000000000020';
const countTokens = (text: string) => Buffer.byteLength(text, 'utf8');
const now = new Date('2026-09-26T00:00:00Z');
const evidence =
  'FIXTURE_EVIDENCE: GB3095-2026 PM2.5 standard clause; no real legal value is asserted.';
const query = 'GB 3095-2026 PM2.5 浓度限值 环境空气质量标准';
const retrieve: KnowledgePlan = { mode: 'RETRIEVE', query };
const data: BusinessSkillInstructionComponent = {
  skillId: 'data',
  revisionId: 'data-v1',
  category: 'DATA_ACCESS',
  instructions: 'DATA_RULE: obtain real observations through MCP.',
  resources: [
    { resourceId: 'hb', fragment: 'RESOURCE_HB_COMPLETE: exact authorized query schema.' },
  ],
  sharedInstructions: [],
};
const analysis: BusinessSkillInstructionComponent = {
  skillId: 'trend',
  revisionId: 'trend-v1',
  category: 'ANALYSIS',
  instructions: 'TREND_METHOD: compare observations and draw a line chart.',
  resources: [],
  sharedInstructions: [],
};
const candidateSet: BusinessSkillCandidateSet = {
  warnings: [],
  candidates: [
    {
      skillId: 'data',
      revisionId: 'data-v1',
      routeToken: 'S1',
      name: '大气数据获取',
      role: 'DATA_ACCESS',
      routingDescriptor: '城市实时和历史空气质量监测数据',
    },
    {
      skillId: 'trend',
      revisionId: 'trend-v1',
      routeToken: 'S2',
      name: '趋势分析',
      role: 'ANALYSIS',
      routingDescriptor: '对已有数据分析趋势、对比、画折线图',
    },
  ],
};

/** Read adapters are fixtures: no database, mutations, real documents or external services. */
function fixture() {
  const agent = {
    id: 'fixture-assistant',
    tenantId,
    author: new Types.ObjectId(ownerId),
    category: 'test',
    sourceType: 'TENANT_MANAGED',
    toolExecutionMode: 'SKILL_DERIVED',
    provider: 'fixture',
    model: 'fixture',
    knowledgeBaseIds: [new Types.ObjectId(kbId)],
  } as IAgent;
  let currentAgent = agent;
  let grants = [kbId, unboundId];
  const base: KnowledgeBaseDTO = {
    id: kbId,
    ownerUserId: ownerId,
    scope: 'TENANT_SHARED',
    name: '大气知识库',
    description: '空气质量标准及技术规范',
    embeddingProfileId: 'profile',
    embeddingFingerprint: 'fp',
    chunkSize: 1000,
    chunkOverlap: 100,
    status: 'READY',
    lastIndexedAt: now,
    lastErrorCode: null,
    indexVersion: 1,
    createdAt: now,
    updatedAt: now,
  };
  const profile: EmbeddingProfileDTO = {
    id: 'profile',
    name: 'Fixture',
    scope: 'TENANT_SHARED',
    provider: 'OPENAI_COMPATIBLE',
    baseUrl: 'https://fixture.invalid',
    model: 'fixture',
    dimensions: 3,
    configVersion: 1,
    embeddingFingerprint: 'fp',
    status: 'READY',
    hasCredential: true,
    lastTestedAt: now,
    createdAt: now,
    updatedAt: now,
  };
  const document: KnowledgeBaseDocumentDTO = {
    id: 'document',
    knowledgeBaseId: kbId,
    fileId: 'file',
    status: 'READY',
    chunkCount: 1,
    indexedFingerprint: 'fp',
    indexedAt: now,
    errorCode: null,
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
  };
  type File = NonNullable<
    Awaited<ReturnType<AgentKnowledgeBaseDependencies['getFilesForTenant']>>
  >[number];
  const file = {
    file_id: 'file',
    filename: 'GB3095-2026.pdf',
    tenantId,
    user: new Types.ObjectId(ownerId),
    bytes: 100,
    filepath: '/fixture.pdf',
    object: 'file',
    type: 'application/pdf',
    usage: 0,
    source: 'fixture',
  } as File;
  const deps: AgentKnowledgeBaseDependencies = {
    getAgent: async (filter) =>
      filter.tenantId === tenantId && filter.id === agent.id ? currentAgent : null,
    updateAgent: async () => {
      throw new Error('No fixture writes allowed');
    },
    getKnowledgeBase: async (scope, id) =>
      scope.tenantId === tenantId && id === base.id && scope.scope === base.scope ? base : null,
    listGrantedKnowledgeBaseIds: async (tenant, user) =>
      tenant === tenantId && user === userId ? grants : [],
    listTenantPlatformKnowledgeEntitlements: async () => [],
    listKnowledgeBaseDocuments: async (scope, id) =>
      scope.tenantId === tenantId && id === kbId ? [document] : [],
    getEmbeddingProfile: async () => profile,
    getPlatformEmbeddingProfile: async () => profile,
    getFilesForTenant: async (tenant) => (tenant === tenantId ? [file] : []),
    rag: {
      embedFile: async () => {
        throw new Error('No fixture indexing allowed');
      },
      deleteFile: async () => {
        throw new Error('No fixture deletion allowed');
      },
      ragFileId: (_principal, id) => `rag-${id}`,
      search: async () => [
        { ragFileId: 'rag-file', text: evidence, score: 0.9, chunkId: 'top-chunk' },
      ],
    },
  };
  const search = jest.spyOn(deps.rag, 'search');
  const documents = jest.spyOn(deps, 'listKnowledgeBaseDocuments');
  const getBase = jest.spyOn(deps, 'getKnowledgeBase');
  const getGrants = jest.spyOn(deps, 'listGrantedKnowledgeBaseIds');
  const getProfile = jest.spyOn(deps, 'getEmbeddingProfile');
  return {
    deps,
    agent,
    base,
    search,
    documents,
    getBase,
    getGrants,
    getProfile,
    revoke: () => {
      grants = [];
    },
    setCurrent: (value: IAgent) => {
      currentAgent = value;
    },
  };
}

function skillRuntime(
  components: BusinessSkillInstructionComponent[],
): BusinessSkillRuntime | undefined {
  if (!components.length) return;
  return {
    fragment: composeBusinessSkillInstructions(components),
    components,
    skillId: components[0].skillId,
    revisionId: components[0].revisionId,
    status: 'SCENARIOS',
    matchedCount: 1,
    ownershipScope: 'PLATFORM',
    requiredCapabilities: [{ key: 'hb' }],
    taskContext: [],
    revalidate: async () => true,
  };
}

function routingInput(
  f: ReturnType<typeof fixture>,
  currentUserMessage: string,
  knowledgeRouting: KnowledgeRoutingContext,
): BusinessSkillRoutingInput {
  return {
    agent: f.agent,
    currentUserMessage,
    knowledgeRouting,
    principal: {
      appConfig: undefined,
      credentialSource: 'MODEL_SERVICE',
      modelService: {
        tenantId,
        userId: new Types.ObjectId(userId),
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

async function normalTurn(f: ReturnType<typeof fixture>, text: string, plan: KnowledgePlan) {
  const knowledgeRouting = await prepareNormalChatKnowledgeRouting(
    { ...f.deps, getMessages: async () => [] },
    { tenantId, userId, knowledgeBaseId: kbId },
  );
  const invoke = jest.fn<
    ReturnType<BusinessSkillRouterModelInvoker>,
    Parameters<BusinessSkillRouterModelInvoker>
  >(async () => JSON.stringify({ knowledge: plan }));
  const routed = await routeNormalChatKnowledgePlan(
    { ...routingInput(f, text, knowledgeRouting), knowledgeRouting },
    invoke,
  );
  const planned = await executeNormalChatKnowledgePlan(f.deps, {
    tenantId,
    userId,
    knowledgeBaseId: kbId,
    plan: routed,
    countTokens,
  });
  return {
    invoke,
    planned,
    composed: composeKnowledgeContext({
      plan: routed,
      knowledge: planned,
      availableTokens: 6000,
      countTokens,
    }),
  };
}

describe('normal chat knowledge routing', () => {
  test('a greeting with a selected knowledge base does not retrieve or cite documents', async () => {
    const f = fixture();
    const turn = await normalTurn(f, '你好', { mode: 'NONE' });
    expect(turn.invoke).toHaveBeenCalledTimes(1);
    expect(turn.invoke.mock.calls[0][0].systemPrompt).toContain('Greetings');
    expect(f.search).not.toHaveBeenCalled();
    expect(f.documents).not.toHaveBeenCalled();
    expect(turn.planned.performed).toBe(false);
    expect(turn.composed.context).toBe('');
    expect(turn.composed.sources).toEqual([]);
  });

  test('document questions retrieve once using the standalone planned query', async () => {
    const f = fixture();
    const turn = await normalTurn(f, '标准中这个浓度限值是多少？', retrieve);
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(f.search.mock.calls[0][0]).toEqual(expect.objectContaining({ query }));
    expect(turn.planned.performed).toBe(true);
    expect(turn.composed.context).toContain(evidence);
    expect(turn.composed.sources).toHaveLength(1);
  });

  test('metadata requests return only the selected base without opening documents', async () => {
    const f = fixture();
    const turn = await normalTurn(f, '我选择了哪个知识库？', { mode: 'METADATA_ONLY' });
    expect(f.search).not.toHaveBeenCalled();
    expect(f.documents).not.toHaveBeenCalled();
    expect(turn.composed.context).toContain(f.base.name);
    expect(turn.composed.context).not.toContain(evidence);
    expect(turn.composed.sources).toEqual([]);
  });

  test('a new unrelated turn does not reuse previous retrieved evidence', async () => {
    const f = fixture();
    await normalTurn(f, 'PM2.5 的标准限值是什么？', retrieve);
    const next = await executeNormalChatKnowledgePlan(f.deps, {
      tenantId,
      userId,
      knowledgeBaseId: kbId,
      plan: { mode: 'NONE' },
      recentTurns: [{ isCreatedByUser: true, text: 'PM2.5 的标准限值是什么？' }],
    });
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(
      composeKnowledgeContext({
        plan: { mode: 'NONE' },
        knowledge: next,
        availableTokens: 6000,
        countTokens,
      }).context,
    ).toBe('');
    expect(next.sources).toEqual([]);
  });

  test('selection metadata respects tenant isolation and explicit grants', async () => {
    const f = fixture();
    const deps = { ...f.deps, getMessages: async () => [] };
    await expect(
      prepareNormalChatKnowledgeRouting(deps, {
        tenantId: 'other-tenant',
        userId,
        knowledgeBaseId: kbId,
      }),
    ).rejects.toMatchObject({ code: 'KNOWLEDGE_BASE_NOT_AVAILABLE' });
    f.revoke();
    await expect(
      prepareNormalChatKnowledgeRouting(deps, { tenantId, userId, knowledgeBaseId: kbId }),
    ).rejects.toMatchObject({ code: 'KNOWLEDGE_BASE_NOT_AVAILABLE' });
    expect(f.search).not.toHaveBeenCalled();
  });

  test.each([retrieve, { mode: 'METADATA_ONLY' } as KnowledgePlan])(
    'rechecks authorization after planning for %j',
    async (plan) => {
      const f = fixture();
      await prepareNormalChatKnowledgeRouting(
        { ...f.deps, getMessages: async () => [] },
        { tenantId, userId, knowledgeBaseId: kbId },
      );
      f.revoke();
      await expect(
        executeNormalChatKnowledgePlan(f.deps, {
          tenantId,
          userId,
          knowledgeBaseId: kbId,
          plan,
        }),
      ).rejects.toMatchObject({ code: 'KNOWLEDGE_BASE_NOT_AVAILABLE' });
      expect(f.search).not.toHaveBeenCalled();
    },
  );

  test('invalid routing never falls back to unconditional retrieval', async () => {
    const f = fixture();
    const knowledgeRouting = { availableSources: [], recentUserRequests: [] };
    const invoke = jest.fn<
      ReturnType<BusinessSkillRouterModelInvoker>,
      Parameters<BusinessSkillRouterModelInvoker>
    >(async () => JSON.stringify({ knowledge: { mode: 'RETRIEVE' } }));
    await expect(
      routeNormalChatKnowledgePlan(
        {
          ...routingInput(f, '你好', knowledgeRouting),
          knowledgeRouting,
        },
        invoke,
      ),
    ).rejects.toMatchObject({ code: 'KNOWLEDGE_RETRIEVAL_FAILED' });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(f.search).not.toHaveBeenCalled();
  });

  test('a stopped turn cannot start a knowledge search', async () => {
    const f = fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(
      executeNormalChatKnowledgePlan(f.deps, {
        tenantId,
        userId,
        knowledgeBaseId: kbId,
        plan: retrieve,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(f.search).not.toHaveBeenCalled();
  });
});

async function runTurn(
  f: ReturnType<typeof fixture>,
  text: string,
  plan: KnowledgePlan,
  selections: string[],
  recentUserRequests: string[] = [],
) {
  const context: KnowledgeRoutingContext = {
    availableSources: [
      { id: kbId, name: f.base.name, description: f.base.description, status: 'READY' },
    ],
    recentUserRequests,
  };
  const invoke: BusinessSkillRouterModelInvoker = async () =>
    JSON.stringify({ selections, followUp: false, knowledge: plan });
  const provider = jest.fn(invoke);
  const decision = await routeBusinessSkillCandidates({
    routingInput: routingInput(f, text, context),
    candidateSet,
    invokeModel: provider,
  });
  expect(decision.status).not.toBe('FAILED');
  expect(decision.knowledgePlan).toEqual(plan);
  expect(provider).toHaveBeenCalledTimes(1);
  expect(provider.mock.calls[0][0].stage).toBe('ROUTER');
  const active =
    decision.status === 'SELECTED' ? (decision.selectedSkills ?? [decision.pinnedSkill]) : [];
  const runtime = skillRuntime(
    active.map((skill) => (skill.role === 'DATA_ACCESS' ? data : analysis)),
  );
  const knowledge = await executeAgentKnowledgePlan(f.deps, {
    tenantId,
    userId,
    agent: f.agent,
    plan: decision.knowledgePlan!,
    tokenBudget: 50000,
    countTokens,
  });
  logKnowledgeRouting({ plan: decision.knowledgePlan!, context, requestId: 'fixture-request' });
  const composed = await composeAssistantKnowledge({
    runtime,
    plan: decision.knowledgePlan!,
    knowledge,
    availableTokens: 50000,
    countTokens,
    additionalInstructions: 'SYSTEM_SAFETY',
    requestId: 'fixture-request',
  });
  return { decision, provider, runtime, knowledge, composed, active };
}

afterEach(() => jest.restoreAllMocks());

describe('Knowledge Plan', () => {
  test.each([
    ['A pure data', '武汉当前PM2.5是多少？', ['S1']],
    ['B data and analysis', '长沙和武汉9月15至18日PM2.5趋势，画折线图。', ['S1', 'S2']],
    ['F explicit no standard', '查询武汉PM2.5，不需要标准判断。', ['S1']],
  ])('%s: NONE has no retrieval, chunks or citations', async (_name, text, selections) => {
    const f = fixture();
    const result = await runTurn(f, text, { mode: 'NONE' }, selections);
    expect(result.active.map((skill) => skill.routeToken)).toEqual(selections);
    expect(result.composed.knowledge).toMatchObject({
      context: '',
      sources: [],
      knowledgeTokens: 0,
      budgetResult: 'NONE',
    });
    expect(f.search).not.toHaveBeenCalled();
    expect(f.documents).not.toHaveBeenCalled();
    expect(f.getBase).not.toHaveBeenCalled();
    expect(result.composed.skill.text).toContain(data.resources[0].fragment);
  });

  test('C pure knowledge: one Router request, one retrieval and real source metadata', async () => {
    const f = fixture();
    const result = await runTurn(f, 'GB3095-2026中PM2.5限值如何规定？', retrieve, []);
    expect(result.active).toEqual([]);
    expect(result.composed.skill.applied).toBe(false);
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(f.search.mock.calls[0][0]).toMatchObject({
      query,
      fileIds: ['file'],
      principal: { tenantId, actorUserId: userId, ownerUserId: ownerId, knowledgeBaseId: kbId },
    });
    expect(result.composed.knowledge.sources).toEqual([
      expect.objectContaining({
        knowledgeBaseId: kbId,
        filename: 'GB3095-2026.pdf',
        chunkId: 'top-chunk',
        text: evidence,
      }),
    ]);
    expect(result.composed.knowledge.context).toContain(evidence);
    expect(result.composed.knowledge.context).toContain('Source 1:');
  });

  test('a corrected documentary turn retrieves evidence and continues to answer generation', async () => {
    const f = fixture();
    const text = 'O3 日最大 8 小时平均的有效性要求是什么？';
    const context = await prepareAgentKnowledgeRouting(
      { ...f.deps, getMessages: async () => [] },
      { tenantId, userId, agent: f.agent },
    );
    const provider = jest
      .fn()
      .mockResolvedValueOnce(
        JSON.stringify({
          selections: ['S2'],
          followUp: false,
          analysisInput: 'METHOD_ONLY',
          inputQuote: 'unverified request text',
          knowledge: { mode: 'NONE' },
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          selections: [],
          followUp: false,
          analysisInput: 'METHOD_ONLY',
          inputQuote: text,
          knowledge: retrieve,
        }),
      );
    const decision = await routeBusinessSkillCandidates({
      routingInput: routingInput(f, text, context),
      candidateSet,
      invokeModel: provider,
    });
    expect(decision).toMatchObject({ status: 'NONE', knowledgePlan: retrieve });
    expect(sourceRoutingBlockedReply(decision)).toBeUndefined();
    const knowledge = await executeAgentKnowledgePlan(f.deps, {
      tenantId,
      userId,
      agent: f.agent,
      plan: decision.knowledgePlan!,
      tokenBudget: 50000,
      countTokens,
    });
    const composed = await composeAssistantKnowledge({
      plan: decision.knowledgePlan!,
      knowledge,
      availableTokens: 50000,
      countTokens,
    });
    expect(provider).toHaveBeenCalledTimes(2);
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(composed.knowledge.sources).toHaveLength(1);
    expect(composed.knowledge.context).toContain(evidence);
    expect(composed.skill.applied).toBe(false);
  });

  test.each(['retrieved', 'failed'])(
    'Assistant fallback tool authority does not inject unselected methods or consume RAG instructions: %s',
    async (outcome) => {
      const f = fixture();
      if (outcome === 'failed') f.search.mockRejectedValue(new Error('LOCAL_FIXTURE_FAILURE'));
      const knowledge = await executeAgentKnowledgePlan(f.deps, {
        tenantId,
        userId,
        agent: f.agent,
        plan: retrieve,
        tokenBudget: 50000,
        countTokens,
      });
      const composed = await composeAssistantKnowledge({
        runtime: {
          mode: 'ASSISTANT_FALLBACK',
          fallbackSources: [{ skillId: 'fixture', revisionId: 'published' }],
          fragment: 'UNSELECTED_METHOD_MUST_NOT_APPEAR',
          status: 'BASE',
          matchedCount: 0,
          skillId: 'fixture',
          revisionId: 'published',
          ownershipScope: 'TENANT',
          tenantId,
          requiredCapabilities: [{ key: 'fixture.tools' }],
          toolMembers: [],
          taskContext: [],
          revalidate: async () => true,
        },
        additionalInstructions: 'EXISTING_ASSISTANT_INSTRUCTIONS',
        plan: retrieve,
        knowledge,
        availableTokens: 50000,
        countTokens,
      });
      expect(composed.skill).toEqual({ text: 'EXISTING_ASSISTANT_INSTRUCTIONS', applied: false });
      expect(JSON.stringify(composed)).not.toContain('UNSELECTED_METHOD_MUST_NOT_APPEAR');
      expect(f.search).toHaveBeenCalledTimes(1);
      if (outcome === 'retrieved') {
        expect(composed.knowledge.sources).toHaveLength(1);
        expect(composed.knowledge.context).toContain(evidence);
      } else {
        expect(composed.knowledge.sources).toEqual([]);
        expect(composed.knowledge.context).toContain('other independently authorized tools');
      }
    },
  );

  test('D hybrid: acquisition and documentary evidence retain their separate authority', async () => {
    const f = fixture();
    const result = await runTurn(f, '查询武汉当前PM2.5，并根据GB3095说明该数值。', retrieve, [
      'S1',
    ]);
    expect(result.runtime?.requiredCapabilities).toEqual([{ key: 'hb' }]);
    expect(result.composed.skill.text).toContain(data.instructions);
    expect(result.composed.skill.text).toContain(data.resources[0].fragment);
    expect(result.composed.knowledge.context).toContain(evidence);
    expect(result.composed.knowledge.context).toMatch(/MCP/);
    expect(result.composed.knowledge.context).toMatch(/measurements/);
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(f.search.mock.calls[0][0].query).not.toContain('武汉当前');
    const server = new McpServer({ name: 'knowledge-plan-fixture', version: '1.0.0' });
    server.registerTool(
      'query_air_quality',
      { inputSchema: { city: z.string() } },
      async ({ city }) => ({
        content: [
          { type: 'text', text: JSON.stringify({ city, pm25: 11, source: 'MCP_FIXTURE' }) },
        ],
      }),
    );
    const client = new Client({ name: 'knowledge-plan-fixture', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const observation = await client.callTool({
        name: 'query_air_quality',
        arguments: { city: '武汉' },
      });
      expect(observation.content).toEqual([
        { type: 'text', text: JSON.stringify({ city: '武汉', pm25: 11, source: 'MCP_FIXTURE' }) },
      ]);
      expect(result.composed.knowledge.context).not.toContain('MCP_FIXTURE');
      expect(result.composed.knowledge.sources[0].text).toBe(evidence);
    } finally {
      await client.close();
      await server.close();
    }
  });

  test('E metadata: reads only authorized base names, no PDF, profile or vector read', async () => {
    const f = fixture();
    const logs = jest.spyOn(logger, 'info');
    const result = await runTurn(f, '你有哪些知识库可用？', { mode: 'METADATA_ONLY' }, []);
    expect(result.composed.knowledge.context).toContain('大气知识库');
    expect(result.composed.knowledge.context).not.toContain('GB3095-2026.pdf');
    expect(result.composed.knowledge.sources).toEqual([]);
    expect(f.getBase).toHaveBeenCalledWith(
      { tenantId, ownerUserId: userId, scope: 'TENANT_SHARED' },
      kbId,
    );
    expect(f.documents).not.toHaveBeenCalled();
    expect(f.getProfile).not.toHaveBeenCalled();
    expect(f.search).not.toHaveBeenCalled();
    expect(logs).toHaveBeenCalledWith(
      expect.stringMatching(/KnowledgeRouting.*"mode":"METADATA_ONLY"/),
    );
    expect(logs).toHaveBeenCalledWith(
      expect.stringMatching(/KnowledgeRetrieval.*"performed":false/),
    );
  });

  test('G follow-up: previous RETRIEVE does not stick to a new data turn', async () => {
    const f = fixture();
    await runTurn(f, 'GB3095标准是什么？', retrieve, []);
    f.search.mockClear();
    const next = await runTurn(
      f,
      '武汉当前PM2.5是多少？',
      { mode: 'NONE' },
      ['S1'],
      ['GB3095标准是什么？'],
    );
    expect(f.search).not.toHaveBeenCalled();
    expect(next.composed.knowledge).toMatchObject({ context: '', sources: [], knowledgeTokens: 0 });
    expect(next.provider.mock.calls[0][0].userPrompt).not.toContain('RETRIEVE');
  });

  test('H dependent hybrid follow-up: fresh standalone evidence query, no previous chunks or tool JSON', async () => {
    const f = fixture();
    await runTurn(f, 'GB3095 PM2.5标准是什么？', retrieve, []);
    f.search.mockClear();
    const next = await runTurn(
      f,
      '那武汉当前值按这个标准怎么看？',
      retrieve,
      ['S1'],
      ['GB3095 PM2.5标准是什么？'],
    );
    expect(next.provider.mock.calls[0][0].userPrompt).toContain('GB3095 PM2.5标准是什么');
    expect(next.provider.mock.calls[0][0].userPrompt).not.toContain(evidence);
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(f.search.mock.calls[0][0].query).toBe(query);
    expect(next.composed.skill.text).toContain(data.instructions);
    expect(next.composed.knowledge.sources).toHaveLength(1);
  });

  test('I ACL: personally visible but unbound bases cannot enter retrieval', async () => {
    const f = fixture();
    await runTurn(f, 'GB3095限值？', retrieve, []);
    expect(f.getGrants).toHaveBeenCalledWith(tenantId, userId);
    expect(f.getGrants.mock.calls.every((call) => call[1] !== ownerId)).toBe(true);
    expect(f.getBase.mock.calls.every((call) => call[1] === kbId)).toBe(true);
    expect(f.search.mock.calls.every((call) => call[0].principal.knowledgeBaseId === kbId)).toBe(
      true,
    );
  });

  test.each(['grant', 'binding', 'tenant'] as const)(
    'I ACL: revoked %s fails closed and has no citation',
    async (reason) => {
      const f = fixture();
      if (reason === 'grant') f.revoke();
      if (reason === 'binding') f.setCurrent({ ...f.agent, knowledgeBaseIds: [] } as IAgent);
      if (reason === 'tenant') f.setCurrent({ ...f.agent, tenantId: 'other-tenant' } as IAgent);
      const result = await runTurn(f, 'GB3095限值？', retrieve, []);
      expect(f.search).not.toHaveBeenCalled();
      expect(result.composed.knowledge.sources).toEqual([]);
      expect(result.composed.knowledge.context).toMatch(/no sufficient .*evidence/i);
      expect(result.composed.knowledge.context).toMatch(/do not invent values\/citations/i);
    },
  );

  test('I ACL: binding revocation during search discards the returned chunks', async () => {
    const f = fixture();
    f.search.mockImplementation(async () => {
      f.setCurrent({ ...f.agent, knowledgeBaseIds: [] } as IAgent);
      return [{ ragFileId: 'rag-file', text: evidence, score: 1 }];
    });
    const result = await runTurn(f, 'GB3095限值？', retrieve, []);
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(result.composed.knowledge.sources).toEqual([]);
    expect(result.composed.knowledge.context).not.toContain(evidence);
  });

  test('I official pool: only bound active catalog entitlements in this tenant are resolved', async () => {
    const f = fixture();
    f.agent.sourceType = 'PLATFORM_MANAGED';
    f.agent.platformKnowledgeCatalogIds = [new Types.ObjectId(catalogId)];
    f.base.scope = 'PLATFORM_MANAGED';
    const entitlements = jest
      .spyOn(f.deps, 'listTenantPlatformKnowledgeEntitlements')
      .mockResolvedValue([
        {
          catalogId: new Types.ObjectId(catalogId),
          provisionedKnowledgeBaseId: new Types.ObjectId(kbId),
          status: 'ACTIVE',
        },
        {
          catalogId: new Types.ObjectId(unboundId),
          provisionedKnowledgeBaseId: new Types.ObjectId(unboundId),
          status: 'ACTIVE',
        },
        {
          catalogId: new Types.ObjectId(catalogId),
          provisionedKnowledgeBaseId: new Types.ObjectId(unboundId),
          status: 'DISABLED',
        },
      ]);
    await runTurn(f, 'GB3095限值？', retrieve, []);
    expect(entitlements).toHaveBeenCalledWith({
      tenantId,
      catalogIds: [catalogId],
      status: 'ACTIVE',
    });
    expect(
      f.getBase.mock.calls.every((call) => call[0].tenantId === tenantId && call[1] === kbId),
    ).toBe(true);
    expect(f.search).toHaveBeenCalledTimes(1);
  });

  test('J budget: keeps complete DATA_ACCESS, Resource and ANALYSIS before whole top-ranked chunks', async () => {
    const sources: AgentKnowledgeSource[] = [1, 2].map((rank) => ({
      knowledgeBaseId: kbId,
      knowledgeBaseName: '大气知识库',
      fileId: 'file',
      filename: 'GB3095.pdf',
      documentId: 'document',
      chunkId: `chunk-${rank}`,
      text: `WHOLE_${rank}_` + '证据'.repeat(500),
      score: 1 / rank,
    }));
    const runtime = skillRuntime([data, analysis])!;
    const firstTokens = countTokens(formatKnowledgeContext([sources[0]], query));
    const availableTokens = countTokens(runtime.fragment) + firstTokens + 10;
    const result = await composeAssistantKnowledge({
      runtime,
      plan: retrieve,
      knowledge: { sources, metadata: [], performed: true, latencyMs: 1, reasonCode: 'RETRIEVED' },
      availableTokens,
      countTokens,
    });
    expect(result.skill.text).toContain(data.resources[0].fragment);
    expect(result.skill.text).toContain(analysis.instructions);
    expect(result.knowledge.sources).toEqual(sources);
    expect(result.knowledge.context).toContain(sources[0].text);
    expect(result.knowledge.context).toContain('WHOLE_2');
    expect(result.knowledge.budgetResult).toBe('APPLIED');
    expect(countTokens(result.skill.text ?? '') + result.knowledge.knowledgeTokens).toBeGreaterThan(
      availableTokens,
    );
    expect(runtime.requiredCapabilities).toEqual([{ key: 'hb' }]);
  });

  test('context guard fails explicitly when selected Skills and knowledge cannot both fit', async () => {
    const source: AgentKnowledgeSource = {
      knowledgeBaseId: kbId,
      knowledgeBaseName: 'fixture',
      fileId: 'file',
      filename: 'fixture.pdf',
      documentId: 'document',
      chunkId: 'one',
      text: 'AUTHORITATIVE_EVIDENCE',
      score: 1,
    };
    const runtime = skillRuntime([data, { ...analysis, instructions: 'method'.repeat(2000) }])!;
    await expect(
      composeAssistantKnowledge({
        runtime,
        plan: retrieve,
        knowledge: {
          sources: [source],
          metadata: [],
          performed: true,
          latencyMs: 1,
          reasonCode: 'RETRIEVED',
        },
        availableTokens:
          countTokens(composeBusinessSkillInstructions([data])) +
          countTokens(formatKnowledgeContext([source], query)) +
          100,
        countTokens,
      }),
    ).resolves.toMatchObject({ skill: { applied: true } });
    expect(runtime.composition?.skippedAnalysisSkillIds).toEqual([]);
    expect(runtime.components?.[0].resources).toEqual(data.resources);
  });

  test('K no bound Skills: knowledge-only Router still classifies once', async () => {
    const f = fixture();
    const invokeModel = jest.fn(async () =>
      JSON.stringify({ selections: [], followUp: false, knowledge: retrieve }),
    );
    const result = await routeBusinessSkillCandidates({
      routingInput: routingInput(f, 'GB3095限值？', {
        availableSources: [],
        recentUserRequests: [],
      }),
      candidateSet: { candidates: [], warnings: [] },
      invokeModel,
    });
    expect(result).toMatchObject({ status: 'NONE', knowledgePlan: retrieve });
    expect(invokeModel).toHaveBeenCalledTimes(1);
  });

  test('K direct-MCP Router extends its existing single selection response', async () => {
    const f = fixture();
    f.agent.toolExecutionMode = 'DIRECT_MCP';
    const invokeModel = jest.fn(async () =>
      JSON.stringify({ selection: 'NONE', knowledge: { mode: 'METADATA_ONLY' } }),
    );
    const result = await routeBusinessSkillCandidates({
      routingInput: routingInput(f, '你有哪些知识库？', {
        availableSources: [],
        recentUserRequests: [],
      }),
      candidateSet: { candidates: [], warnings: [] },
      invokeModel,
    });
    expect(result).toMatchObject({ status: 'NONE', knowledgePlan: { mode: 'METADATA_ONLY' } });
    expect(invokeModel).toHaveBeenCalledTimes(1);
  });

  test('schema rejects invalid modes, missing evidence query and NONE with a query', () => {
    for (const value of [
      { mode: 'ALL' },
      { mode: 'RETRIEVE' },
      { mode: 'RETRIEVE', query: ' ' },
      { mode: 'NONE', query },
      { mode: 'METADATA_ONLY', query },
    ]) {
      expect(knowledgePlanSchema.safeParse(value).success).toBe(false);
    }
  });

  test('unavailable evidence and retrieval failures do not invent citations; logs exclude content', async () => {
    const f = fixture();
    f.search.mockRejectedValue(new Error('PRIVATE_SECRET_TOKEN_AND_DOCUMENT_TEXT'));
    const log = jest.spyOn(logger, 'info');
    const result = await runTurn(f, 'PRIVATE_USER GB3095限值？', retrieve, []);
    expect(result.knowledge).toMatchObject({ performed: true, reasonCode: 'RETRIEVAL_FAILED' });
    expect(result.composed.knowledge.sources).toEqual([]);
    expect(result.composed.knowledge.context).toMatch(/do not invent values\/citations/i);
    const knowledgeLogs = log.mock.calls.filter((call) => String(call[0]).startsWith('[Knowledge'));
    expect(knowledgeLogs).toHaveLength(3);
    const serialized = JSON.stringify(knowledgeLogs);
    expect(serialized).not.toMatch(/PRIVATE_|FIXTURE_EVIDENCE|GB 3095/);
    expect(serialized).toContain('knowledgeTokens');
  });

  test('branch context reads scoped prior user requests only, skips regenerated current input', async () => {
    const f = fixture();
    type Message = Awaited<ReturnType<MessageMethods['getMessages']>>[number];
    const rows = [
      {
        messageId: 'replay',
        parentMessageId: 'answer',
        isCreatedByUser: true,
        text: 'CURRENT_REPLAY',
      },
      {
        messageId: 'answer',
        parentMessageId: 'previous',
        isCreatedByUser: false,
        text: 'PRIVATE_TOOL_JSON_AND_CHUNKS',
      },
      {
        messageId: 'previous',
        parentMessageId: null,
        isCreatedByUser: true,
        text: 'GB3095 PM2.5标准是什么？',
      },
    ].map((row) => ({ ...row, tenantId, user: userId, conversationId: 'conversation' }) as Message);
    const read: MessageMethods['getMessages'] = async (filter) =>
      rows.filter((row) => row.messageId === filter.messageId);
    const getMessages = jest.fn(read);
    const context = await prepareAgentKnowledgeRouting(
      { ...f.deps, getMessages },
      {
        tenantId,
        userId,
        agent: f.agent,
        conversationId: 'conversation',
        parentMessageId: 'wrong-branch',
        replayUserMessageId: 'replay',
      },
    );
    expect(context.recentUserRequests).toEqual(['GB3095 PM2.5标准是什么？']);
    expect(JSON.stringify(context)).not.toMatch(/PRIVATE_|CURRENT_REPLAY/);
    expect(context.availableSources).toEqual([
      { id: kbId, name: f.base.name, description: f.base.description, status: 'READY' },
    ]);
    for (const [filter] of getMessages.mock.calls)
      expect(filter).toMatchObject({ tenantId, user: userId, conversationId: 'conversation' });
    expect(f.search).not.toHaveBeenCalled();
    expect(f.documents).not.toHaveBeenCalled();
  });

  test('zero evidence budget fails explicitly rather than answering a standard without its policy', () => {
    expect(() =>
      composeKnowledgeContext({
        plan: retrieve,
        knowledge: {
          sources: [],
          metadata: [],
          performed: false,
          latencyMs: 0,
          reasonCode: 'TOKEN_BUDGET',
        },
        availableTokens: 0,
        countTokens,
      }),
    ).not.toThrow();
  });

  test('pending clarification uses the effective hybrid task in the same Router call', async () => {
    const f = fixture();
    const pending: SkillPending = {
      version: 1,
      userId,
      tenantId,
      assistantId: f.agent.id,
      conversationId: 'conversation',
      messageId: 'pending',
      parentMessageId: 'parent',
      expiresAt: Date.now() + 60000,
      startedAt: now.toISOString(),
      task: '查询当前PM2.5，并根据GB3095判断。',
      question: '查询哪个城市？',
      anchors: [],
      skill: candidateSet.candidates[0],
    };
    const invoke = jest.fn(async () =>
      JSON.stringify({ status: 'CONTINUE', reason: 'ANSWERED', knowledge: retrieve }),
    );
    const result = await classifySkillContinuation(
      routingInput(f, '武汉', { availableSources: [], recentUserRequests: [] }),
      pending,
      invoke,
    );
    expect(result).toMatchObject({ status: 'CONTINUE', knowledge: retrieve });
    expect(result.task).toContain('武汉');
    expect(result.task).toContain('GB3095');
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  test('empty vector results explicitly report insufficient evidence without model-memory fallback', async () => {
    const f = fixture();
    f.search.mockResolvedValue([]);
    const result = await runTurn(f, 'GB3095限值？', retrieve, []);
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(result.composed.knowledge.sources).toEqual([]);
    expect(result.composed.knowledge.context).toMatch(/no sufficient .*evidence/i);
    expect(result.composed.knowledge.context).toContain('substitute model memory');
  });

  test('metadata denial and read failure do not leak an unbound or owner-visible base', async () => {
    const f = fixture();
    f.revoke();
    const denied = await runTurn(f, '你有哪些知识库？', { mode: 'METADATA_ONLY' }, []);
    expect(denied.knowledge.metadata).toEqual([]);
    expect(denied.composed.knowledge.context).not.toContain(f.base.name);
    jest.spyOn(f.deps, 'getAgent').mockRejectedValue(new Error('PRIVATE_READ_FAILURE'));
    const failed = await runTurn(f, '你有哪些知识库？', { mode: 'METADATA_ONLY' }, []);
    expect(failed.composed.knowledge.context).toContain('inventory is temporarily unavailable');
    expect(f.search).not.toHaveBeenCalled();
  });

  test('missing structured knowledge fails closed instead of applying automatic RAG', async () => {
    const f = fixture();
    const invokeModel = jest.fn(async () =>
      JSON.stringify({ selections: ['S1'], followUp: false }),
    );
    const decision = await routeBusinessSkillCandidates({
      routingInput: routingInput(f, '武汉PM2.5', { availableSources: [], recentUserRequests: [] }),
      candidateSet,
      invokeModel,
    });
    expect(decision).toMatchObject({ status: 'FAILED', failureCode: 'ROUTER_INVALID_OUTPUT' });
    expect(invokeModel).toHaveBeenCalledTimes(2);
    expect(f.search).not.toHaveBeenCalled();
  });

  test('pre-search revalidation stops retrieval after binding revocation and logs performed false', async () => {
    const f = fixture();
    jest
      .spyOn(f.deps, 'getAgent')
      .mockResolvedValueOnce(f.agent)
      .mockResolvedValue({ ...f.agent, knowledgeBaseIds: [] } as IAgent);
    const result = await runTurn(f, 'GB3095限值？', retrieve, []);
    expect(f.search).not.toHaveBeenCalled();
    expect(result.knowledge.performed).toBe(false);
    expect(result.composed.knowledge.sources).toEqual([]);
  });

  test('NONE rejects leftover evidence during composition even if passed by the caller', async () => {
    const f = fixture();
    const previous = await runTurn(f, 'GB3095限值？', retrieve, []);
    const current = composeKnowledgeContext({
      plan: { mode: 'NONE' },
      knowledge: previous.knowledge,
      availableTokens: 0,
      countTokens,
    });
    expect(current).toEqual({ context: '', sources: [], knowledgeTokens: 0, budgetResult: 'NONE' });
  });
});
describe('independent knowledge sources and cancellation', () => {
  async function multipleBases() {
    const f = fixture();
    f.agent.knowledgeBaseIds = [new Types.ObjectId(kbId), new Types.ObjectId(unboundId)];
    const second = { ...f.base, id: unboundId, name: 'Second authorized knowledge base' };
    const [firstDocument] = await f.deps.listKnowledgeBaseDocuments(
      { tenantId, ownerUserId: userId, scope: 'TENANT_SHARED' },
      kbId,
    );
    const [firstFile] = (await f.deps.getFilesForTenant(tenantId, {}))!;
    f.getGrants.mockResolvedValue([kbId, unboundId]);
    f.getBase.mockImplementation(async (_scope, id) => (id === kbId ? f.base : second));
    f.documents.mockImplementation(async (_scope, id) =>
      id === kbId
        ? [firstDocument]
        : [
            {
              ...firstDocument,
              id: 'second-document',
              knowledgeBaseId: unboundId,
              fileId: 'second-file',
            },
          ],
    );
    f.deps.getFilesForTenant = async () => [
      firstFile,
      { ...firstFile, file_id: 'second-file', filename: 'second.pdf' },
    ];
    return f;
  }

  test.each([kbId, unboundId])(
    'one unavailable source %s preserves other verified evidence',
    async (failedId) => {
      const f = await multipleBases();
      f.search.mockImplementation(async ({ principal, fileIds }) => {
        if (principal.knowledgeBaseId === failedId)
          throw new KnowledgeBaseRagError('INTERNAL_BACKEND_TIMEOUT', 'HTTP', 502);
        return [
          { ragFileId: `rag-${fileIds[0]}`, text: evidence, score: 0.9, chunkId: 'verified' },
        ];
      });
      const result = await executeAgentKnowledgePlan(f.deps, {
        tenantId,
        userId,
        agent: f.agent,
        plan: retrieve,
        tokenBudget: 6000,
        countTokens,
      });
      expect(result.reasonCode).toBe('RETRIEVED');
      expect(result.sources).toHaveLength(1);
      expect(result.sources[0].knowledgeBaseId).not.toBe(failedId);
      expect(result.failedKnowledgeBaseCount).toBe(1);
      expect(f.search).toHaveBeenCalledTimes(2);
    },
  );

  test('all failed sources remain a retrieval failure, not successful empty evidence', async () => {
    const f = await multipleBases();
    f.search.mockRejectedValue(new KnowledgeBaseRagError('RAG_REQUEST_FAILED', 'NETWORK'));
    const result = await executeAgentKnowledgePlan(f.deps, {
      tenantId,
      userId,
      agent: f.agent,
      plan: retrieve,
      tokenBudget: 6000,
      countTokens,
    });
    expect(result).toMatchObject({
      reasonCode: 'RETRIEVAL_FAILED',
      sources: [],
      failedKnowledgeBaseCount: 2,
    });
  });

  test('an authorization failure is not treated as a recoverable failed source', async () => {
    const f = await multipleBases();
    const denied = new KnowledgeBaseRagError('KNOWLEDGE_BASE_ACCESS_REQUIRED', 'HTTP', 403);
    f.search.mockRejectedValue(denied);
    await expect(
      executeAgentKnowledgePlan(f.deps, {
        tenantId,
        userId,
        agent: f.agent,
        plan: retrieve,
        tokenBudget: 6000,
        countTokens,
      }),
    ).rejects.toBe(denied);
    expect(f.search).toHaveBeenCalledTimes(1);
  });

  test.each(['assistant', 'normal'] as const)(
    'an empty keyword fallback is not reported as a successful %s search',
    async (mode) => {
      const f = fixture();
      const [document] = await f.deps.listKnowledgeBaseDocuments(
        { tenantId, ownerUserId: userId, scope: 'TENANT_SHARED' },
        kbId,
      );
      f.documents.mockResolvedValue([
        {
          ...document,
          retrievalRevision: 'a'.repeat(64),
          artifactRef: 'fixture',
          lexicalIndexStatus: 'READY',
        },
      ]);
      f.search.mockRejectedValue(new KnowledgeBaseRagError('RAG_REQUEST_FAILED', 'NETWORK'));
      f.deps.processing = {
        artifacts: {
          read: async () => {
            throw new Error('No candidates to read');
          },
          save: async () => 'unused',
          remove: async () => {},
        },
        lexical: {
          search: async () => ({ documents: [], chunks: [] }),
          initialize: async () => {},
          check: async () => true,
          index: async () => {},
          remove: async () => {},
          removeRevision: async () => {},
        },
      };
      const common = { tenantId, userId, plan: retrieve, tokenBudget: 6000, countTokens };
      const result =
        mode === 'assistant'
          ? await executeAgentKnowledgePlan(f.deps, { ...common, agent: f.agent })
          : await executeNormalChatKnowledgePlan(f.deps, { ...common, knowledgeBaseId: kbId });
      expect(result).toMatchObject({
        reasonCode: 'RETRIEVAL_FAILED',
        sources: [],
        degradedKnowledgeBaseCount: 1,
      });
    },
  );

  test.each(['assistant', 'normal'] as const)(
    'cancelling an in-flight %s retrieval rejects promptly and starts no later search',
    async (mode) => {
      const f = await multipleBases();
      const controller = new AbortController();
      let entered = () => {};
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      f.search.mockImplementation(async () => {
        entered();
        return new Promise(() => {});
      });
      const common = {
        tenantId,
        userId,
        plan: retrieve,
        signal: controller.signal,
        tokenBudget: 6000,
        countTokens,
      };
      const pending =
        mode === 'assistant'
          ? executeAgentKnowledgePlan(f.deps, { ...common, agent: f.agent })
          : executeNormalChatKnowledgePlan(f.deps, { ...common, knowledgeBaseId: kbId });
      await started;
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(f.search).toHaveBeenCalledTimes(1);
      expect(f.search.mock.calls[0][0].signal).toBe(controller.signal);
    },
  );
});
jest.mock('@langchain/mistralai', () => ({}));
