jest.mock('@langchain/mistralai', () => ({}));

import { RunnableLambda } from '@langchain/core/runnables';
import { AIMessageChunk, ToolMessage } from '@librechat/agents/langchain/messages';
import type { BaseMessage } from '@librechat/agents/langchain/messages';
import type { EventHandler, MessageDeltaEvent } from '@librechat/agents';
import { buildRateChartOption, parseRateChartSpec } from '@lorehelm/data-provider';
import { installInvocationGuard } from '../../src/agents/invocation';
import { ModelResponseGuard } from '../../src/agents/modelResponse';
import { finalizeDelivery } from '../../src/agents/finalization';
import { guardOutputHandlers } from '../../src/agents/output';
import { invokeGuardedTool } from '../../src/agents/results';
import { seriesRequest } from '../../src/agents/timeseries';

beforeEach(() => {
  jest.replaceProperty(process, 'env', { ...process.env, NODE_ENV: 'development' });
});
afterEach(() => jest.restoreAllMocks());

const textOf = (parts: readonly { type: string; text?: unknown }[]) =>
  parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
const chartsOf = (answer: string) =>
  [...answer.matchAll(/```ratechart\n([\s\S]*?)\n```/g)].map((match) =>
    parseRateChartSpec(match[1]),
  );

test('a ranking question keeps the model answer and receives all original fields', async () => {
  const scope = {};
  seriesRequest(scope).query = '湖北省PM2.5浓度均值在全国31省份排名第几';
  const payload = {
    rows: [{ city: '17城市', PM25: '29.3', rank: null }],
    columns: [{ column: 'PM25' }],
  };
  const result = await invokeGuardedTool({
    scope,
    key: 'ranking',
    toolCallId: 'ranking-call',
    args: {},
    invoke: async () => ({ content: [], structuredContent: payload }),
  });
  const receipt = JSON.stringify(payload);
  expect(result.content).toEqual([{ type: 'text', text: receipt }]);
  const invocation: Parameters<typeof installInvocationGuard>[0] = { getToolsForBinding: () => [] };
  installInvocationGuard(invocation, 100_000, scope);
  const context = invocation.pruneMessages!({
    messages: [new ToolMessage({ tool_call_id: 'ranking-call', content: receipt })],
  }).context;
  expect(context.some((part) => part.content === receipt)).toBe(true);
  const instructions = context.find((part) => part.getType() === 'system')?.content;
  expect(instructions).toContain('直接用本轮已取得的明细计算均值、方差');
  expect(instructions).not.toContain('UPSTREAM_STATISTICS_ONLY');
  const answer = '湖北17城市PM2.5均值为29.3 μg/m³，这次回执没有省级名次。';
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: answer }],
    finishReason: 'stop',
  });
  expect(textOf(final.completion)).toBe(answer);
  expect(final.failure).toBeUndefined();
});

test('two pages with missing hourly values produce the same average chart in SSE and final output', async () => {
  const scope = {};
  seriesRequest(scope).query = '用折线图展示SO2平均日变化';
  const page = (day: number, value: string) =>
    invokeGuardedTool({
      scope,
      key: 'hourly',
      args: { page: day },
      invoke: async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              truncated: true,
              columns: [{ column: 'SO2OneHour', label: 'SO2', unit: 'μg/m³' }],
              rows: [
                { QueryTime: `2026-11-0${day} 14:00:00`, StationName: '测试站', SO2OneHour: value },
                { QueryTime: `2026-11-0${day} 15:00:00`, StationName: '测试站', SO2OneHour: '' },
              ],
            }),
          },
        ],
      }),
    });
  await page(1, '10');
  await page(2, '14');
  const wire: string[] = [];
  const handler: EventHandler = {
    handle(_event, data) {
      wire.push(textOf((data as MessageDeltaEvent).delta.content ?? []));
    },
  };
  const guarded = guardOutputHandlers({ on_message_delta: handler }, scope)!;
  await guarded.on_message_delta!.handle(
    'on_message_delta',
    {
      id: 'answer',
      delta: { content: [{ type: 'text', text: '可用数据如下。\n\n```ratechart\n{坏图}\n```\n' }] },
    },
    {},
  );
  await guarded.on_chat_model_end!.handle('on_chat_model_end', { output: { tool_calls: [] } }, {});
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: wire.join('') }],
    finishReason: 'stop',
  });
  const answer = textOf(final.completion);
  expect(answer).toBe(wire.join(''));
  expect(answer).toContain('可用数据如下。');
  expect(final.failure).toBeUndefined();
  expect(final.delivery.charts.valid).toBe(1);
  const [chart] = chartsOf(answer);
  expect(chart?.type).toBe('line');
  if (chart?.type !== 'line') throw new Error('Expected an hourly chart');
  expect(chart.series[0].data.slice(13, 16)).toEqual([null, 12, null]);
  expect(buildRateChartOption(chart, false).series).toBeDefined();
});

test('oversized chart series are split and numeric strings and missing points still render', () => {
  const scope = {};
  const chart = {
    type: 'bar',
    title: '明细',
    xAxis: { name: '日期', data: Array.from({ length: 2_001 }, (_, i) => String(i)) },
    yAxis: { name: '指标', unit: '' },
    series: [
      { name: '数据', data: Array.from({ length: 2_000 }, (_, i) => (i === 19 ? '' : String(i))) },
    ],
  };
  chart.series.push({ name: '末页', data: [...Array(2_000).fill(''), '99'] });
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: `\`\`\`ratechart\n${JSON.stringify(chart)}\n\`\`\`` }],
  });
  const specs = chartsOf(textOf(final.completion));
  expect(specs).toHaveLength(2);
  expect(specs[0]?.series[0].data[19]).toBeNull();
  expect(specs[1]?.series[1].data).toEqual([99]);
  expect(final.failure).toBeUndefined();
});

test.each([false, true])(
  'provider context rejection retries only the model with excerpts, stream=%s',
  async (stream) => {
    const complete = new ToolMessage({ tool_call_id: 'existing', content: 'data '.repeat(12_000) });
    const calls: BaseMessage[][] = [];
    const model = RunnableLambda.from((messages: BaseMessage[]) => {
      calls.push(messages);
      if (calls.length === 1)
        throw Object.assign(new Error('Maximum context length exceeded'), {
          code: 'context_length_exceeded',
        });
      return new AIMessageChunk({ content: '现有明细可继续分析。' });
    });
    const guarded = new ModelResponseGuard(model);
    if (stream) {
      const chunks: AIMessageChunk[] = [];
      for await (const chunk of await guarded.stream([complete])) chunks.push(chunk);
      expect(chunks.map((chunk) => chunk.content).join('')).toBe('现有明细可继续分析。');
    } else expect((await guarded.invoke([complete])).content).toBe('现有明细可继续分析。');
    expect(calls).toHaveLength(2);
    expect(calls[0][0]).toBe(complete);
    expect(calls[1][0]).toBeInstanceOf(ToolMessage);
    expect(calls[1][0].content).toContain('回执首尾摘录');
    expect(complete.content).toHaveLength(60_000);
  },
);
