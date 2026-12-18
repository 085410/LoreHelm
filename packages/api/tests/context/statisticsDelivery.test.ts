jest.mock('@langchain/mistralai', () => ({}));
import { z } from 'zod';
import { Run, Providers, createContentAggregator } from '@librechat/agents';
import { AIMessage, HumanMessage } from '@librechat/agents/langchain/messages';
import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import type { EventHandler, MessageDeltaEvent } from '@librechat/agents';
import { createMCPToolKey } from '@lorehelm/data-provider';
import { recordTurnBinding } from '../../src/agents/acquisition';
import { seriesRequest } from '../../src/agents/timeseries';
import { invokeGuardedTool } from '../../src/agents/results';
import { guardOutputHandlers, recoverOutput } from '../../src/agents/output';
import { finalizeDelivery } from '../../src/agents/finalization';
import { installInvocationGuard } from '../../src/agents/invocation';
import { installModelResponseGuard } from '../../src/agents/modelResponse';
import {
  statisticsNarrative,
  upstreamStatistics,
  renderSourceStatistics,
} from '../../src/agents/statistics';
import { AIMessageChunk } from '@librechat/agents/langchain/messages';

beforeEach(() => {
  jest.replaceProperty(process, 'env', {
    ...process.env,
    LOREHELM_REQUIRE_UPSTREAM_STATISTICS: 'true',
  });
});
afterEach(() => jest.restoreAllMocks());

const query = '合成测试区域截至昨日 PM2.5 与去年同比';
const name = createMCPToolKey('provided_statistics', 'synthetic-source');
const source = {
  content: [
    { type: 'text' as const, text: '- PM₂.₅ 浓度：28.20，上年同期：31.90，同比变化：-11.6%' },
  ],
  isError: false,
};
const introduction = '相关指标已整理好了，先看下面的对比明细。';
const explanation = '您可以按城市继续查看明细。';
const modelAnswer = `${introduction}\n\n### 进一步了解\n\n${explanation}`;
const textOf = (parts: readonly { type: string; text?: unknown }[]): string =>
  parts
    .flatMap((part) => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : []))
    .join('\n');

test.each(['', '先查询测试区域的上游统计。'])(
  'real SDK multiple model steps with reasoning/preamble %j renders source statistics once through SSE and finalization',
  async (preamble) => {
    const scope = { ephemeralAgent: { mcp: ['synthetic-source'] } };
    seriesRequest(scope).query = query;
    recordTurnBinding(scope, [{ function: { name, description: '查询空气质量上游同比统计' } }]);
    const { aggregateContent, contentParts } = createContentAggregator();
    const events: string[] = [];
    const wire: string[] = [];
    const aggregate: EventHandler = {
      handle(event, data) {
        events.push(event);
        if (event === 'on_message_delta')
          wire.push(textOf((data as MessageDeltaEvent).delta.content ?? []));
        aggregateContent({ event, data } as Parameters<typeof aggregateContent>[0]);
      },
    };
    let invocations = 0;
    const execute = jest.fn(async () =>
      invokeGuardedTool({
        scope,
        key: JSON.stringify(['synthetic-source', 'provided_statistics']),
        toolCallId: 'source-call',
        args: {},
        invoke: async () => source,
      }),
    );
    const transport = async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const step = ++invocations;
      if (step === 1) {
        const request = JSON.parse(String(init?.body));
        expect(request.tools).toEqual([
          expect.objectContaining({ function: expect.objectContaining({ name }) }),
        ]);
        expect(request.messages).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ role: 'assistant', content: '上一轮没有查询通道。' }),
            expect.objectContaining({
              role: 'system',
              content: expect.stringContaining('call it before concluding the data is unavailable'),
            }),
          ]),
        );
      }
      if (step === 2 && preamble) {
        const request = JSON.parse(String(init?.body));
        const system = request.messages.find(
          (message: { role: string }) => message.role === 'system',
        );
        expect(system.content).toContain('begin with a natural response');
        expect(system.content).not.toContain('Visible assistant text already exists');
      }
      const deltas =
        step === 1
          ? [
              { role: 'assistant', reasoning_content: 'Synthetic reasoning fixture.' },
              ...(preamble ? [{ role: 'assistant', content: preamble }] : []),
              {
                role: 'assistant',
                tool_calls: [
                  {
                    index: 0,
                    id: 'source-call',
                    type: 'function',
                    function: { name, arguments: '{}' },
                  },
                ],
              },
            ]
          : [
              {
                role: 'assistant',
                content: preamble
                  ? `${introduction}\n\n### 数据对比\n\n[[source_statistics]]\n\n### 进一步了解\n\n${explanation}`
                  : modelAnswer,
              },
            ];
      const chunks = [
        ...deltas.map((delta) => ({ delta, finish_reason: null })),
        { delta: {}, finish_reason: step === 1 ? 'tool_calls' : 'stop' },
      ];
      return new Response(
        chunks
          .map(
            (choice) =>
              `data: ${JSON.stringify({ id: `model-${step}`, object: 'chat.completion.chunk', created: 1, model: 'fixture-model', choices: [{ index: 0, ...choice }] })}\n\n`,
          )
          .join('') + 'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      );
    };
    const handlers = guardOutputHandlers(
      {
        on_run_step: aggregate,
        on_run_step_delta: aggregate,
        on_message_delta: aggregate,
        on_chat_model_end: {
          handle() {
            events.push('model_end');
          },
        },
      },
      scope,
    );
    const run = await Run.create({
      runId: 'statistics-stream-fixture',
      graphConfig: {
        type: 'standard',
        agents: [
          {
            agentId: 'fixture',
            provider: Providers.DEEPSEEK,
            tools: [
              new DynamicStructuredTool({
                name,
                description: '查询空气质量上游同比统计',
                schema: z.object({}),
                func: async () => JSON.stringify(await execute()),
              }),
            ],
            instructions: 'Synthetic test only.',
            clientOptions: {
              model: 'fixture-model',
              apiKey: 'fixture-only',
              streaming: true,
              configuration: { fetch: transport },
            },
          },
        ],
      },
      customHandlers: handlers,
      returnContent: true,
    });
    const context = run.Graph!.agentContexts.get('fixture')!;
    installInvocationGuard(context, Infinity, scope);
    installModelResponseGuard(context, {}, undefined, scope);
    await run.processStream(
      {
        messages: [
          new HumanMessage('先前的查询'),
          new AIMessage('上一轮没有查询通道。'),
          new HumanMessage(query),
        ],
      },
      { configurable: { thread_id: 'statistics-stream' }, version: 'v2', recursionLimit: 6 },
    );
    expect(execute).toHaveBeenCalledTimes(1);
    expect(invocations).toBe(2);
    expect(wire.join('').match(/### 数据对比/g)).toHaveLength(1);
    expect(textOf(contentParts).match(/### 数据对比/g)).toHaveLength(1);
    const final = finalizeDelivery({ scope, parts: contentParts, finishReason: 'stop' });
    for (const text of [wire.join(''), textOf(contentParts), textOf(final.completion)]) {
      expect(text.startsWith(`### 数据对比\n\n${introduction}`)).toBe(true);
      expect(text.indexOf('### 进一步了解')).toBeGreaterThan(text.indexOf('-11.6%'));
      expect(text.endsWith(explanation)).toBe(true);
    }
    expect(textOf(final.completion).match(/### 数据对比/g)).toHaveLength(1);
    expect(final.failure).toBeUndefined();
    expect(final.delivery.status).toBe('COMPLETE');
    expect(final.completion.filter((part) => part.type !== 'text')).toEqual(
      contentParts.filter((part) => part.type !== 'text'),
    );
    expect(
      finalizeDelivery({ scope, parts: final.completion, finishReason: 'stop' }).completion,
    ).toEqual(final.completion);
  },
  30000,
);

test('calendar/scope filtering and identical source tables do not become customer delivery failures or leave orphan headings', async () => {
  const evidence = upstreamStatistics(source, query);
  const raw =
    '### 查询口径\n\n本次范围：2026年1月1日至2026年11月4日。\n\n### 无正文的章节\n\n' +
    renderSourceStatistics([evidence]) +
    '\n\n### 后续说明\n\n以上按上游口径展示。';
  const narrative = statisticsNarrative(raw, [evidence]);
  expect(narrative).toMatchObject({ rejected: true });
  expect(narrative.text).toBe('### 后续说明\n\n以上按上游口径展示。');
  const scope = {};
  seriesRequest(scope).query = query;
  await invokeGuardedTool({
    scope,
    key: JSON.stringify(['synthetic-source', 'provided_statistics']),
    toolCallId: 'source-call',
    args: {},
    invoke: async () => source,
  });
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: raw }],
    finishReason: 'stop',
  });
  expect(final.failure).toBeUndefined();
  expect(textOf(final.completion).match(/### 数据对比/g)).toHaveLength(1);
});

test.each([
  '平均为999。',
  '同比变化为999%。',
  '| 指标 | 本期 | 上年同期 | 同比变化 |\n| --- | --- | --- | --- |\n| PM25 | 999 | 31.90 | -11.6% |',
])('unsupported model statistics stay blocked: %s', (raw) => {
  expect(statisticsNarrative(raw, [upstreamStatistics(source, query)])).toMatchObject({
    rejected: true,
  });
});

test('reasoning-only stale steps cannot manufacture a source answer, and finalization canonicalizes earlier assembled fragments', async () => {
  const scope = {};
  seriesRequest(scope).query = query;
  await invokeGuardedTool({
    scope,
    key: JSON.stringify(['synthetic-source', 'provided_statistics']),
    toolCallId: 'source-call',
    args: {},
    invoke: async () => source,
  });
  const wire: string[] = [];
  const handlers = guardOutputHandlers(
    {
      on_message_delta: {
        handle(_event, data) {
          wire.push(textOf((data as MessageDeltaEvent).delta.content ?? []));
        },
      },
    },
    scope,
  )!;
  await handlers.on_message_delta.handle('on_message_delta', {
    id: 'old-reasoning-step',
    delta: { content: [{ type: 'think', think: 'Synthetic reasoning only.' }] },
  });
  await handlers.on_chat_model_end.handle('on_chat_model_end', {
    output: new AIMessageChunk({ content: '' }),
  });
  expect(wire.join('')).toBe('');
  const text = renderSourceStatistics([upstreamStatistics(source, query)]);
  const final = finalizeDelivery({
    scope,
    parts: [
      { type: 'text', text },
      { type: 'text', text },
    ],
    finishReason: 'stop',
  });
  expect(textOf(final.completion).match(/### 数据对比/g)).toHaveLength(1);
});

test('ordinary non-statistical answers retain intentional identical Markdown tables', () => {
  const scope = {};
  seriesRequest(scope).query = '分别给两组展示相同的示例表格';
  const table = '| A | B |\n| --- | --- |\n| x | y |';
  const text = table + '\n\n' + table;
  expect(
    textOf(
      finalizeDelivery({ scope, parts: [{ type: 'text', text }], finishReason: 'stop' }).completion,
    ),
  ).toBe(text);
});

test.each([
  modelAnswer,
  `${introduction}\n\n${renderSourceStatistics([upstreamStatistics(source, query)])}\n\n### 进一步了解\n\n${explanation}`,
  `均值为999。\n\n${modelAnswer}`,
])(
  'only the protected opening precedes the single source table, including canonical re-entry',
  async (raw) => {
    const scope = {};
    seriesRequest(scope).query = query;
    await invokeGuardedTool({
      scope,
      key: JSON.stringify(['synthetic-source', 'provided_statistics']),
      toolCallId: 'source-call',
      args: {},
      invoke: async () => source,
    });
    const final = finalizeDelivery({
      scope,
      parts: [{ type: 'text', text: raw }],
      finishReason: 'stop',
    });
    const text = textOf(final.completion);
    expect(text.startsWith(`### 数据对比\n\n${introduction}`)).toBe(true);
    expect(text.indexOf(explanation)).toBeGreaterThan(text.indexOf('-11.6%'));
    expect(text.match(/### 数据对比/g)).toHaveLength(1);
    expect(text).not.toContain('999');
    expect(final.failure).toBeUndefined();
    expect(
      finalizeDelivery({ scope, parts: final.completion, finishReason: 'stop' }).completion,
    ).toEqual(final.completion);
    const recovered = textOf(recoverOutput(final.completion, scope));
    expect(recovered).toBe(text);
  },
);

test.each(['### 进一步了解', '**进一步了解**', '__进一步了解__', '- 进一步了解', '> 进一步了解'])(
  'a non-paragraph opening receives a neutral transition without moving its explanation above the table: %s',
  async (heading) => {
    const scope = {};
    seriesRequest(scope).query = query;
    await invokeGuardedTool({
      scope,
      key: JSON.stringify(['synthetic-source', 'provided_statistics']),
      toolCallId: 'source-call',
      args: {},
      invoke: async () => source,
    });
    const final = finalizeDelivery({
      scope,
      parts: [{ type: 'text', text: `${heading}\n\n${explanation}` }],
      finishReason: 'stop',
    });
    const text = textOf(final.completion);
    expect(text.startsWith('### 数据对比\n\n查询结果整理好了')).toBe(true);
    expect(text.indexOf('进一步了解')).toBeGreaterThan(text.indexOf('-11.6%'));
    expect(text.match(/### 数据对比/g)).toHaveLength(1);
  },
);

test.each([false, true])(
  'missing statistics remain explicit before any partial table and preserve valid analysis; hasPartial=%s',
  async (hasPartial) => {
    const scope = {};
    seriesRequest(scope).query = query + '，以及均值';
    if (hasPartial)
      await invokeGuardedTool({
        scope,
        key: JSON.stringify(['synthetic-source', 'provided_statistics']),
        toolCallId: 'source-call',
        args: {},
        invoke: async () => source,
      });
    const final = finalizeDelivery({
      scope,
      parts: [{ type: 'text', text: modelAnswer }],
      finishReason: 'stop',
    });
    const text = textOf(final.completion);
    expect(text.startsWith(hasPartial ? '### 数据对比' : '暂未取得本次统计结果')).toBe(true);
    expect(text.includes('已为您展示可确认的统计结果')).toBe(hasPartial);
    expect(text.includes(explanation)).toBe(hasPartial);
    expect(text.includes(introduction)).toBe(hasPartial);
    expect(text).not.toContain('各项指标的对比已整理如下');
    expect(text.includes('-11.6%')).toBe(hasPartial);
    expect(final.failure).toBeDefined();
  },
);
