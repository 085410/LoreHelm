jest.mock('@langchain/mistralai', () => ({}));
import { StandardGraph, Providers, getChatModelClass } from '@librechat/agents';
import { HumanMessage, ToolMessage, AIMessage } from '@librechat/agents/langchain/messages';
import type { CapabilityRuntimePlan } from '../../src/businessSkills/runtime/capabilities';
import { createCapabilityRejectionCounts } from '../../src/businessSkills/runtime/capabilities';
import { sourceAvailability } from '../../src/agents/availability';
import { installInvocationGuard } from '../../src/agents/invocation';
import { mainOutputPlan } from '../../src/agents/delivery';
import { invokeGuardedTool } from '../../src/agents/results';
import { seriesRequest } from '../../src/agents/timeseries';
import { recordMainCompletion } from '../../src/agents/completion';

function plan(): CapabilityRuntimePlan {
  return {
    status: 'RESOLVED',
    effectiveToolKeys: ['hn', 'hb', 'xj'],
    coverage: ['hn', 'hb', 'xj'].map((key) => ({
      requirement: { key },
      toolKeys: [key],
      missingQualifiers: [],
    })),
    missingRequirements: [],
    resolvedScopes: [],
    diagnostics: {
      scopeCandidateCount: 3,
      resolvedScopeCount: 3,
      mappingRejectedCounts: createCapabilityRejectionCounts(),
      missingRequirementReasons: [],
      sourceNames: { hn: '湖南', hb: '湖北', xj: '新疆' },
      toolRejections: {
        old1: { reason: 'FINGERPRINT_MISMATCH', capabilityKey: 'xj' },
        old2: { reason: 'FINGERPRINT_MISMATCH', capabilityKey: 'xj' },
        old3: { reason: 'FINGERPRINT_MISMATCH', capabilityKey: 'xj' },
      },
    },
  };
}
const base = { query: '查询空气质量', contextLimit: 1048576, providerMax: 393216 };
const wrap = (data: object) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(data) }],
});

describe('runtime source truth and dynamic Main budget', () => {
  test('three sources remain available/partial in actual SDK system context despite unloaded schemas and search miss', async () => {
    const sources = sourceAvailability(plan());
    expect(sources.map((s) => [s.displayName, s.status])).toEqual([
      ['湖南', 'AVAILABLE'],
      ['湖北', 'AVAILABLE'],
      ['新疆', 'PARTIALLY_AVAILABLE'],
    ]);
    const graph = new StandardGraph({
      agents: [
        {
          agentId: 'fixture',
          provider: Providers.OPENAI,
          tools: [],
          instructions: 'Stale source description in assistant setup.',
        },
      ],
    });
    const context = graph.agentContexts.get('fixture')!;
    installInvocationGuard(context, base.contextLimit, {}, base, sources);
    context.getToolsForBinding();
    const result = context.pruneMessages!({
      messages: [
        new HumanMessage('三城市'),
        new AIMessage({
          content: '',
          tool_calls: [{ id: 'search1', name: 'tool_search', args: {} }],
        }),
        new ToolMessage({ tool_call_id: 'search1', content: '{"found":0,"searchMiss":true}' }),
      ],
    });
    const wire = await context.systemRunnable!.invoke(result.context);
    expect(wire[0].content).toContain('LOREHELM_SOURCE_AVAILABILITY_V1');
    expect(wire[0].content).toContain('supersedes stale');
    expect(wire[0].content).toContain('NEVER mean a source is unauthorized');
    expect(wire[0].content).toContain('新疆');
    expect(wire.filter((m) => m.getType() === 'system')).toHaveLength(1);
    expect(context.getToolsForBinding()).toHaveLength(0);
  });
  test('only verified denial yields AUTH_DENIED; blocked tools do not deny a whole working source', () => {
    const p = plan();
    const denied = sourceAvailability({
      ...p,
      effectiveToolKeys: ['hn', 'hb'],
      diagnostics: {
        ...p.diagnostics!,
        authorizationDeniedCapabilityKeys: ['xj'],
        toolRejections: { xj: { reason: 'RUNTIME_AUTHORIZATION_DENIED', capabilityKey: 'xj' } },
      },
    });
    expect(denied[2].status).toBe('AUTH_DENIED');
    expect(sourceAvailability({ ...p, effectiveToolKeys: ['hn', 'hb'] })[2].status).toBe(
      'CONTRACT_BLOCKED',
    );
    expect(sourceAvailability(plan())[2].executableToolCount).toBe(1);
  });
  test('task tiers do not reduce the requested 99999 output allowance; explicit/provider caps win', () => {
    expect(mainOutputPlan(base)).toMatchObject({ tier: 'SIMPLE', maxTokens: 393216 });
    expect(mainOutputPlan({ ...base, sourceCount: 3, analysisCount: 0 })).toMatchObject({
      tier: 'MULTI_SOURCE',
      maxTokens: 393216,
      reasonCodes: ['MULTI_SOURCE'],
    });
    expect(mainOutputPlan({ ...base, sourceCount: 3, configured: 4096 }).maxTokens).toBe(4096);
    expect(mainOutputPlan({ ...base, providerMax: 8000 }).maxTokens).toBe(8000);
    expect(
      mainOutputPlan({ ...base, query: '月报', analysisCount: 2, knowledgeRequired: true }),
    ).toMatchObject({ tier: 'COMBINED_REPORT', maxTokens: 393216 });
  });
  test('tool-loop recalculation preserves provider output allowance on the DeepSeek wire and advisory history reserve after multiple tool results', async () => {
    const scope = {};
    seriesRequest(scope).query = '武汉长沙乌鲁木齐最近2天空气质量，前两地日粒度，乌鲁木齐小时粒度';
    const context: Parameters<typeof installInvocationGuard>[0] = {
      getToolsForBinding: () => [],
      clientOptions: { maxTokens: 12288, modelKwargs: { max_tokens: 12288 } },
    };
    installInvocationGuard(context, base.contextLimit, scope, base);
    const wireLimit = () => {
      context.getToolsForBinding();
      const Model = getChatModelClass(Providers.DEEPSEEK);
      const model = new Model({
        model: 'deepseek-flash',
        apiKey: 'fixture-only',
        ...context.clientOptions,
      });
      return (
        model as { invocationParams: (o: object) => { max_tokens?: number } }
      ).invocationParams({}).max_tokens;
    };
    expect(wireLimit()).toBe(393216);
    for (const key of ['hn', 'hb'])
      await invokeGuardedTool({
        scope,
        key: JSON.stringify([key, 'observations']),
        toolCallId: key,
        args: {},
        invoke: async () =>
          wrap({
            records: [
              { day: '2026-09-25', PM25: 10 },
              { day: '2026-09-26', PM25: 12 },
            ],
          }),
      });
    const rows = Array.from({ length: 48 }, (_, i) => ({
      timestamp: new Date(Date.UTC(2026, 8, 25, i)).toISOString(),
      city: '乌鲁木齐',
      PM25: i,
      units: { PM25: 'μg/m³' },
    }));
    await invokeGuardedTool({
      scope,
      key: JSON.stringify(['xj', 'observations']),
      toolCallId: 'xj',
      args: {},
      invoke: async () =>
        wrap({
          metadata: {
            granularity: 'hour',
            timeField: 'timestamp',
            metricFields: ['PM25'],
            entityFields: ['city'],
          },
          records: rows,
        }),
    });
    expect(seriesRequest(scope).policies[2]).toMatchObject({
      state: 'FULL',
      recordCount: 48,
      coverage: 'FULL',
    });
    expect(wireLimit()).toBe(393216);
    const budget = context.pruneMessages!({ messages: [new HumanMessage('空气质量')] });
    expect(budget.contextBudget).toBe(base.contextLimit - 4096 - 4096 - 2048);
    expect(context.clientOptions?.modelKwargs?.max_tokens).toBe(393216);
    // Simulated completion, not a guarantee that a live provider can never return length.
    expect(
      recordMainCompletion({
        message: new AIMessage({
          content: '武汉、长沙日粒度结果；乌鲁木齐48小时结果；粒度不可直接混比。',
          response_metadata: { finish_reason: 'stop' },
        }),
      }),
    ).toMatchObject({ finishReason: 'stop', truncated: false });
  });
  test('real SDK graph keeps the configured output allowance when constructing subsequent models', async () => {
    const scope = {};
    const requests: { max_tokens: number; messages: { role: string; content: string }[] }[] = [];
    const transport = jest.fn(async (_url: string, options: { body?: string }) => {
      requests.push(JSON.parse(options.body ?? '{}'));
      return new Response(
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion',
          created: 1,
          model: 'deepseek-flash',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: '完整fixture回答' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    const graph = new StandardGraph({
      agents: [
        {
          agentId: 'wire',
          provider: Providers.DEEPSEEK,
          tools: [],
          clientOptions: {
            model: 'deepseek-flash',
            apiKey: 'fixture-only',
            streaming: false,
            maxTokens: 12288,
            configuration: { fetch: transport },
          },
          instructions: 'fixture',
        },
      ],
    });
    const context = graph.agentContexts.get('wire')!;
    installInvocationGuard(context, base.contextLimit, scope, base, sourceAvailability(plan()));
    const invoke = () =>
      graph.createCallModel('wire')(
        { messages: [new HumanMessage('空气质量')] } as Parameters<
          ReturnType<typeof graph.createCallModel>
        >[0],
        {
          configurable: { run_id: 'fixture-run', thread_id: 'fixture-thread' },
          metadata: { langgraph_node: 'agent=wire', langgraph_step: 0 },
        },
      );
    await invoke();
    await invokeGuardedTool({
      scope,
      key: JSON.stringify(['source', 'data']),
      toolCallId: 'data',
      args: {},
      invoke: async () => wrap({ records: Array.from({ length: 48 }, (_, i) => ({ value: i })) }),
    });
    const final = await invoke();
    expect(final.messages?.at(-1)?.response_metadata?.finish_reason).toBe('stop');
    expect(requests.map((r) => r.max_tokens)).toEqual([393216, 393216]);
    expect(
      requests.every((r) => r.messages[0].content.includes('LOREHELM_SOURCE_AVAILABILITY_V1')),
    ).toBe(true);
    expect(transport).toHaveBeenCalledTimes(2);
  });

  test('explicit low output cap remains binding after tool results', () => {
    const context: Parameters<typeof installInvocationGuard>[0] = {
      getToolsForBinding: () => [],
      clientOptions: { maxTokens: 4096 },
    };
    installInvocationGuard(
      context,
      base.contextLimit,
      {},
      { ...base, sourceCount: 3, configured: 4096 },
    );
    context.getToolsForBinding();
    expect(context.clientOptions?.maxTokens).toBe(4096);
  });
});
