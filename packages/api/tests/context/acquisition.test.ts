jest.mock('@langchain/mistralai', () => ({}));
import { RunnableLambda } from '@langchain/core/runnables';
import { AIMessageChunk, HumanMessage, AIMessage } from '@librechat/agents/langchain/messages';
import type { BaseMessage } from '@librechat/agents/langchain/messages';
import { createMCPToolKey } from '@lorehelm/data-provider';
import { recordTurnBinding, turnAcquisition } from '../../src/agents/acquisition';
import { ModelResponseGuard } from '../../src/agents/modelResponse';
import { seriesRequest, planHourlyCall, selectHourlyResult } from '../../src/agents/timeseries';
import { invokeGuardedTool } from '../../src/agents/results';
import { installInvocationGuard } from '../../src/agents/invocation';
import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import { z } from 'zod';

const name = createMCPToolKey('monitor', 'synthetic-source');
function fixture(query = '合成城市当前噪声情况') {
  const scope = { ephemeralAgent: { mcp: ['synthetic-source'] } };
  seriesRequest(scope).query = query;
  recordTurnBinding(scope, [{ function: { name, description: '等效声级自动监测数据查询' } }]);
  return scope;
}

test.each([
  '当前时间是多少',
  '根据之前已有结果解释趋势',
  '现在声环境怎么样',
  '截止昨日全省同比',
  '帮我看看刚才的情况',
  '当前原料库存怎么样',
])(
  'natural language does not trigger backend query enforcement, retries or response rejection: %s',
  async (query) => {
    const scope = fixture(query);
    const history = [
      new HumanMessage('旧问题'),
      new AIMessage('先前没有查询通道，旧观测为25。'),
      new HumanMessage(query),
    ];
    const before = JSON.stringify(history);
    const invoke = jest.fn(
      async (_messages: BaseMessage[]) =>
        new AIMessageChunk({
          content: '模型自行决定回答或澄清。',
          response_metadata: { finish_reason: 'stop' },
        }),
    );
    const guard = new ModelResponseGuard(RunnableLambda.from(invoke), {}, undefined, scope);
    expect((await guard.invoke(history)).content).toBe('模型自行决定回答或澄清。');
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(history)).toBe(before);
    expect(turnAcquisition(scope)).toMatchObject({ boundMCPToolCount: 1, actualCallCount: 0 });
  },
);

test('even a no-channel model answer is never retried or turned into CURRENT_QUERY_NOT_EXECUTED by a question classifier', async () => {
  const scope = fixture();
  let count = 0;
  const guard = new ModelResponseGuard(
    RunnableLambda.from(async () => {
      count++;
      return new AIMessageChunk({
        content: '本轮没有查询通道。',
        response_metadata: { finish_reason: 'stop' },
      });
    }),
    {},
    undefined,
    scope,
  );
  const chunks: AIMessageChunk[] = [];
  for await (const chunk of await guard.stream([new HumanMessage(seriesRequest(scope).query)]))
    chunks.push(chunk);
  expect(chunks.map((chunk) => chunk.content).join('')).toContain('本轮没有查询通道');
  expect(count).toBe(1);
  expect(turnAcquisition(scope).actualCallCount).toBe(0);
});

test.each(['data', 'empty', 'failed'] as const)(
  'actual %s tool responses are observed without keyword matching, replay or task-success inference',
  async (outcome) => {
    const scope = fixture();
    const payloads = {
      data: { code: 200, data: [{ site: 'SYNTHETIC', Leq: 42 }] },
      empty: { records: [] },
      failed: { code: 503, msg: 'Synthetic failure', data: null },
    };
    const execute = jest.fn(async () => ({
      content: [{ type: 'text' as const, text: JSON.stringify(payloads[outcome]) }],
    }));
    await invokeGuardedTool({
      scope,
      key: JSON.stringify(['synthetic-source', 'monitor']),
      toolCallId: 'query',
      args: {},
      invoke: execute,
    });
    const invoke = jest.fn(
      async () =>
        new AIMessageChunk({
          content: '按实际返回说明结果。',
          response_metadata: { finish_reason: 'stop' },
        }),
    );
    await new ModelResponseGuard(RunnableLambda.from(invoke), {}, undefined, scope).invoke([
      new HumanMessage(seriesRequest(scope).query),
    ]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(turnAcquisition(scope)).toMatchObject({
      actualCallCount: 1,
      dataReturnedCallCount: outcome === 'data' ? 1 : 0,
      emptyCallCount: outcome === 'empty' ? 1 : 0,
      failedCallCount: outcome === 'failed' ? 1 : 0,
    });
  },
);

test('binding snapshots update after deselection/revocation and remain request-local; the observer grants no tools', () => {
  const scope = fixture();
  const other = fixture();
  scope.ephemeralAgent.mcp = [];
  recordTurnBinding(scope, []);
  expect(turnAcquisition(scope)).toMatchObject({
    selectedSourceCount: 0,
    boundMCPToolCount: 0,
    actualCallCount: 0,
  });
  expect(turnAcquisition(other)).toMatchObject({
    selectedSourceCount: 1,
    boundMCPToolCount: 1,
    actualCallCount: 0,
  });
});

test('a historical refusal stays in history while the next invocation uses the current native tools', () => {
  const scope = fixture();
  const tool = new DynamicStructuredTool({
    name,
    description: '等效声级自动监测数据查询',
    schema: z.object({}),
    func: async () => '',
  });
  let bound: (typeof tool)[] = [];
  const context: Parameters<typeof installInvocationGuard>[0] = {
    getToolsForBinding: () => bound,
  };
  installInvocationGuard(context, Infinity, scope);
  const messages = [
    new HumanMessage('旧问题'),
    new AIMessage('未勾选 MCP，本轮没有查询通道。'),
    new HumanMessage('查一下现在的声环境。'),
  ];
  const history = messages.map((message) => message.toDict());
  for (const tools of [[], [tool], []]) {
    bound = tools;
    context.getToolsForBinding();
    const { context: wire } = context.pruneMessages!({ messages });
    const policy = wire.find((message) => message.getType() === 'system');
    expect(policy?.content).toContain(
      `Callable names: ${JSON.stringify(tools.map((t) => t.name))}`,
    );
    expect(wire.find((message) => message.getType() === 'ai')?.content).toBe(
      '未勾选 MCP，本轮没有查询通道。',
    );
    expect(turnAcquisition(scope).boundMCPToolCount).toBe(tools.length);
  }
  expect(messages.map((message) => message.toDict())).toEqual(history);
});

test('hourly filtering respects declared request timezone and explicit source offsets without losing valid points', () => {
  const result = {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({
          metadata: { granularity: 'hour', timeField: 'timestamp', metricFields: ['value'] },
          records: [
            { timestamp: '2026-11-04T02:00:00Z', value: 10 },
            { timestamp: '2026-11-04T03:00:00Z', value: 11 },
          ],
        }),
      },
    ],
  };
  const args = { start: '2026-11-04T10:00:00', end: '2026-11-04T11:00:00' };
  const plan = planHourlyCall({ args, query: '最近24小时', timeZone: 'Asia/Shanghai' }).plan;
  expect(
    selectHourlyResult({ result, query: '小时趋势', args, plan }).selection?.selectedRecordCount,
  ).toBe(2);
  const unknown = selectHourlyResult({ result, query: '小时趋势', args });
  expect(unknown.selection).toMatchObject({ selectedRecordCount: 2, coverage: 'PARTIAL' });
  const explicit = selectHourlyResult({
    result,
    query: '小时趋势',
    args: { start: '2026-11-04T10:00:00+08:00', end: '2026-11-04T11:00:00+08:00' },
  });
  expect(explicit.selection?.selectedRecordCount).toBe(2);
});
