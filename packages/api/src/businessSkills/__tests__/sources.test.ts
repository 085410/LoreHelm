import mongoose from 'mongoose';
jest.mock('@langchain/mistralai', () => ({}));
import { routeSourceSkills, sourceRoutingBlockedReply } from '../runtime/sources';
import type {
  BusinessSkillCandidateSet,
  BusinessSkillRoutingInput,
  BusinessSkillRouterModelInvoker,
} from '../runtime/types';

jest.mock('~/mcp/registry/MCPServersRegistry', () => ({ MCPServersRegistry: {} }));

const candidateSet: BusinessSkillCandidateSet = {
  warnings: [],
  candidates: [
    {
      skillId: 'source',
      revisionId: 'r1',
      routeToken: 'S1',
      role: 'DATA_ACCESS',
      name: '业务取数',
      routingDescriptor: '获取真实监测数据',
    },
    {
      skillId: 'analysis',
      revisionId: 'r2',
      routeToken: 'S2',
      role: 'ANALYSIS',
      name: '热点分析',
      routingDescriptor: '分析高值热点',
    },
    {
      skillId: 'other',
      revisionId: 'r3',
      routeToken: 'S3',
      role: 'DATA_ACCESS',
      name: '其他来源',
      routingDescriptor: '其他业务',
    },
  ],
};
const routingInput: BusinessSkillRoutingInput = {
  agent: {
    id: 'fixture',
    provider: 'fixture',
    model: 'fixture',
    toolExecutionMode: 'SKILL_DERIVED',
  },
  currentUserMessage: '益阳市的高值热点分析？',
  req: { body: {} } as BusinessSkillRoutingInput['req'],
  principal: {
    appConfig: undefined,
    credentialSource: 'MODEL_SERVICE',
    modelService: {
      tenantId: 'fixture',
      userId: new mongoose.Types.ObjectId(),
      providerId: 'fixture',
      displayName: 'Fixture',
      enabled: true,
      baseURL: 'https://fixture.invalid',
      connectionStatus: 'connected',
      discoveredModels: ['fixture'],
      enabledModels: ['fixture'],
    },
  },
};
const analysisOnly = { selections: ['S2'], followUp: false };

test('explicit tool request repairs an unrelated selection using declared dependencies, without category bias', async () => {
  const candidates = candidateSet.candidates.map((candidate, index) => ({
    ...candidate,
    dependencies: [
      {
        key: `cap-${index}`,
        name: '业务能力',
        description: '来源说明',
        tools: [index === 1 ? 'query_hourly_observations' : 'query_air_records'],
      },
    ],
  }));
  const invokeModel = jest
    .fn()
    .mockResolvedValueOnce(
      JSON.stringify({ selections: ['S1'], followUp: false, analysisInput: 'FETCH_REQUIRED' }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({ selections: ['S2'], followUp: false, analysisInput: 'FETCH_REQUIRED' }),
    );
  const result = await routeSourceSkills({
    routingInput: {
      ...routingInput,
      currentUserMessage: '调用 query_hourly_observations 查询本站逐小时数据',
    },
    candidateSet: { ...candidateSet, candidates },
    invokeModel,
  });
  expect(invokeModel).toHaveBeenCalledTimes(2);
  expect(
    result.status === 'SELECTED' && result.selectedSkills?.map(({ skillId }) => skillId),
  ).toEqual(['analysis']);
  const prompt = JSON.parse(invokeModel.mock.calls[0][0].userPrompt);
  expect(prompt.candidates[1].dependencies[0].tools).toEqual(['query_hourly_observations']);
  expect(prompt.candidates.every((candidate: { role?: string }) => !candidate.role)).toBe(true);
});

test.each([
  '不要调用 query_hourly_observations。查询空气记录',
  '解释 query_hourly_observations 的作用',
])(
  'does not turn a negation or documentary mention into tool selection: %s',
  async (currentUserMessage) => {
    const candidates = candidateSet.candidates.map((candidate) => ({
      ...candidate,
      dependencies: [
        { key: 'cap', name: '能力', description: '', tools: ['query_hourly_observations'] },
      ],
    }));
    const invokeModel = jest.fn().mockResolvedValue(
      JSON.stringify({
        selections: [],
        followUp: false,
        analysisInput: 'METHOD_ONLY',
        inputQuote: currentUserMessage,
      }),
    );
    const result = await routeSourceSkills({
      routingInput: { ...routingInput, currentUserMessage },
      candidateSet: { ...candidateSet, candidates },
      invokeModel,
    });
    expect(result.status).toBe('NONE');
    expect(invokeModel).toHaveBeenCalledTimes(1);
  },
);

describe('unified task evidence guard', () => {
  test('a unified former analysis Skill needs no category pair', async () => {
    const invokeModel = jest
      .fn()
      .mockResolvedValueOnce(JSON.stringify(analysisOnly))
      .mockResolvedValueOnce(
        JSON.stringify({
          selections: ['S1', 'S2'],
          followUp: false,
          analysisInput: 'FETCH_REQUIRED',
        }),
      );
    const result = await routeSourceSkills({ routingInput, candidateSet, invokeModel });
    expect(invokeModel).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('SELECTED');
    if (result.status !== 'SELECTED') throw new Error('Expected selection');
    expect(result.selectedSkills?.map((s) => s.skillId)).toEqual(['analysis']);
    expect(sourceRoutingBlockedReply(result)).toBeUndefined();
  });

  test.each([
    { selections: [], followUp: false, analysisInput: 'METHOD_ONLY', inputQuote: '未提供' },
    { ...analysisOnly, analysisInput: 'USER_PROVIDED', inputQuote: '未提供' },
    { ...analysisOnly, analysisInput: 'USER_PROVIDED', inputQuote: '不存在的已有数据' },
  ])('unresolved correction stops locally after two calls: %j', async (second) => {
    const invokeModel = jest
      .fn()
      .mockResolvedValueOnce(
        JSON.stringify({ selections: [], followUp: false, analysisInput: 'USER_PROVIDED' }),
      )
      .mockResolvedValueOnce(JSON.stringify(second));
    const result = await routeSourceSkills({ routingInput, candidateSet, invokeModel });
    expect(invokeModel).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ status: 'NONE', blockedReason: 'INCOMPLETE_SKILL_COMPOSITION' });
    const reply = sourceRoutingBlockedReply(result)!;
    expect(reply).toContain('还没有执行查询或分析');
    expect(reply).not.toMatch(/DSML|tool_|Skill|MCP|token|schema|未授权|没有数据|Error|stack/i);
  });

  test.each([
    { mode: 'USER_PROVIDED', query: '请分析这些数据：PM2.5=10、20、15', quote: 'PM2.5=10、20、15' },
    {
      mode: 'METHOD_ONLY',
      query: '仅解释高值热点分析方法，不需要查询',
      quote: '仅解释高值热点分析方法，不需要查询',
    },
  ])('keeps legitimate no-fetch analysis: $mode', async ({ mode, query, quote }) => {
    const invokeModel = jest
      .fn()
      .mockResolvedValue(
        JSON.stringify({ ...analysisOnly, analysisInput: mode, inputQuote: quote }),
      );
    const result = await routeSourceSkills({
      routingInput: { ...routingInput, currentUserMessage: query },
      candidateSet,
      invokeModel,
    });
    expect(invokeModel).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('SELECTED');
    if (result.status !== 'SELECTED') throw new Error('Expected selection');
    expect(result.selectedSkills?.map((s) => s.skillId)).toEqual(['analysis']);
  });

  test.each([['S1'], ['S1', 'S2']])(
    'preserves valid existing selection without extra classification: %j',
    async (...selections) => {
      const invokeModel = jest
        .fn()
        .mockResolvedValue(JSON.stringify({ selections, followUp: false }));
      expect((await routeSourceSkills({ routingInput, candidateSet, invokeModel })).status).toBe(
        'SELECTED',
      );
      expect(invokeModel).toHaveBeenCalledTimes(1);
    },
  );

  test('correction cannot invent candidates or expand permissions', async () => {
    const invokeModel = jest
      .fn()
      .mockResolvedValueOnce(
        JSON.stringify({ selections: [], followUp: false, analysisInput: 'USER_PROVIDED' }),
      )
      .mockResolvedValueOnce(JSON.stringify({ selections: ['S999', 'S2'], followUp: false }));
    const result = await routeSourceSkills({ routingInput, candidateSet, invokeModel });
    expect(result).toMatchObject({ status: 'NONE', blockedReason: 'INCOMPLETE_SKILL_COMPOSITION' });
    expect(invokeModel).toHaveBeenCalledTimes(2);
  });

  test('knowledge-only selection remains unchanged in the same routing call', async () => {
    const invokeModel = jest
      .fn()
      .mockResolvedValue(
        JSON.stringify({ selections: [], followUp: false, knowledge: { mode: 'METADATA_ONLY' } }),
      );
    const result = await routeSourceSkills({
      routingInput: {
        ...routingInput,
        knowledgeRouting: { availableSources: [], recentUserRequests: [] },
      },
      candidateSet,
      invokeModel,
    });
    expect(result).toMatchObject({ status: 'NONE', knowledgePlan: { mode: 'METADATA_ONLY' } });
    expect(sourceRoutingBlockedReply(result)).toBeUndefined();
    expect(invokeModel).toHaveBeenCalledTimes(1);
  });

  test.each(['O3 日最大 8 小时平均的有效性要求是什么？', '日数据有效性判定规则？'])(
    'a verified documentary correction clears the earlier source rejection: %s',
    async (query) => {
      const knowledge = { mode: 'RETRIEVE', query: `环境空气质量标准 ${query}` };
      const invokeModel = jest
        .fn()
        .mockResolvedValueOnce(
          JSON.stringify({
            selections: [],
            followUp: false,
            analysisInput: 'METHOD_ONLY',
            inputQuote: '不存在的当前问题',
            knowledge: { mode: 'NONE' },
          }),
        )
        .mockResolvedValueOnce(
          JSON.stringify({
            selections: [],
            followUp: false,
            analysisInput: 'METHOD_ONLY',
            inputQuote: query,
            knowledge,
          }),
        );
      const result = await routeSourceSkills({
        routingInput: {
          ...routingInput,
          currentUserMessage: query,
          knowledgeRouting: { availableSources: [], recentUserRequests: [] },
        },
        candidateSet,
        invokeModel,
      });
      expect(result).toMatchObject({ status: 'NONE', knowledgePlan: knowledge });
      expect(result).not.toHaveProperty('blockedReason');
      expect(sourceRoutingBlockedReply(result)).toBeUndefined();
      expect(invokeModel).toHaveBeenCalledTimes(2);
      expect(invokeModel.mock.calls[1][0].systemPrompt).toContain(
        'Recheck task intent and evidence',
      );
      expect(invokeModel.mock.calls[1][0].systemPrompt).toContain(
        'RETRIEVE does not replace business measurements',
      );
    },
  );

  test.each([
    { analysisInput: 'USER_PROVIDED' },
    { analysisInput: 'METHOD_ONLY', inputQuote: '任务记忆中的旧问题' },
  ])('a knowledge plan cannot validate a fabricated no-fetch quote: %j', async (basis) => {
    const knowledge = { mode: 'RETRIEVE', query: '环境空气质量标准' };
    const invokeModel = jest
      .fn()
      .mockResolvedValueOnce(
        JSON.stringify({
          selections: [],
          followUp: false,
          analysisInput: 'USER_PROVIDED',
          knowledge,
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({ selections: [], followUp: false, knowledge, ...basis }),
      );
    const result = await routeSourceSkills({
      routingInput: {
        ...routingInput,
        knowledgeRouting: { availableSources: [], recentUserRequests: [] },
      },
      candidateSet,
      invokeModel,
    });
    expect(result).toMatchObject({ status: 'NONE', blockedReason: 'INCOMPLETE_SKILL_COMPOSITION' });
    expect(sourceRoutingBlockedReply(result)).toBeDefined();
    expect(invokeModel).toHaveBeenCalledTimes(2);
  });

  test.each([undefined, 'FETCH_REQUIRED'])(
    'an unmatched task remains NONE for independently checked tools, without invented evidence: %s',
    async (analysisInput) => {
      const knowledge = { mode: 'RETRIEVE', query: '相关规则与配置说明' };
      const invokeModel = jest
        .fn()
        .mockResolvedValue(
          JSON.stringify({ selections: [], followUp: false, analysisInput, knowledge }),
        );
      const result = await routeSourceSkills({
        routingInput: {
          ...routingInput,
          knowledgeRouting: { availableSources: [], recentUserRequests: [] },
        },
        candidateSet,
        invokeModel,
      });
      expect(result).toMatchObject({ status: 'NONE', knowledgePlan: knowledge });
      expect(result).not.toHaveProperty('blockedReason');
      expect(result).not.toHaveProperty('selectedSkills');
      expect(sourceRoutingBlockedReply(result)).toBeUndefined();
      expect(invokeModel).toHaveBeenCalledTimes(1);
    },
  );
});

test('a rules question can retain documentary retrieval and NONE without activating the previous business source', async () => {
  const query = '目前的高值热点是如何判定的，具体介绍一下规则';
  const knowledge = { mode: 'RETRIEVE', query: '高值热点 判定规则 统计口径' };
  const invokeModel = jest.fn(async (_request: Parameters<BusinessSkillRouterModelInvoker>[0]) =>
    JSON.stringify({
      selections: [],
      followUp: false,
      analysisInput: 'METHOD_ONLY',
      inputQuote: query,
      knowledge,
    }),
  );
  const result = await routeSourceSkills({
    routingInput: {
      ...routingInput,
      currentUserMessage: query,
      knowledgeRouting: {
        availableSources: [],
        recentUserRequests: ['统计分析一下某地区昨日的高值情况'],
      },
    },
    candidateSet: {
      warnings: [],
      candidates: [
        {
          ...candidateSet.candidates[1],
          routingDescriptor: '分析实际高值热点事件、污染过程及相关初步溯源。',
        },
      ],
    },
    invokeModel,
  });
  expect(result).toMatchObject({ status: 'NONE', knowledgePlan: knowledge });
  expect(sourceRoutingBlockedReply(result)).toBeUndefined();
  expect(invokeModel).toHaveBeenCalledTimes(1);
  expect(invokeModel.mock.calls[0][0].userPrompt).toContain(query);
});

test.each([true, false])(
  'NONE retains follow-up provenance for the separate expired-task tool boundary: %s',
  async (followUp) => {
    const invokeModel = jest
      .fn()
      .mockResolvedValue(
        JSON.stringify({ selections: [], followUp, analysisInput: 'FETCH_REQUIRED' }),
      );
    const result = await routeSourceSkills({
      routingInput: {
        ...routingInput,
        followUpTask: { task: 'previous trusted task', skill: candidateSet.candidates[0] },
      },
      candidateSet,
      invokeModel,
    });
    expect(result).toMatchObject({
      status: 'NONE',
      selectionSource: followUp ? 'FOLLOW_UP' : 'CURRENT_MESSAGE',
      evidenceMode: 'FETCH_REQUIRED',
    });
    expect(result).not.toHaveProperty('selectedSkills');
    expect(invokeModel).toHaveBeenCalledTimes(1);
  },
);
