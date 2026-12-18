// Optional external provider is unrelated to this SDK streaming test.
jest.mock('@langchain/mistralai', () => ({}));
import {
  AIMessage,
  HumanMessage,
  ToolMessage,
  SystemMessage,
} from '@librechat/agents/langchain/messages';
import {
  createContentAggregator,
  getChatModelClass,
  Providers,
  StandardGraph,
} from '@librechat/agents';
import { ContentTypes, parseRateChartSpec } from '@lorehelm/data-provider';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { EventHandler, MessageDeltaEvent } from '@librechat/agents';
import { invokeGuardedTool, resultBudget, TOOL_RESULT_POLICY } from '../../src/agents/results';
import {
  seriesRequest,
  selectHourlyResult,
  planHourlyCall,
  HOURLY_NARROWING_NOTICE,
  EMPTY_FINAL_NOTICE,
} from '../../src/agents/timeseries';
import { mainOutputAllowance, takeDeliveryPrefix, resultDelivery } from '../../src/agents/delivery';
import { installInvocationGuard } from '../../src/agents/invocation';
import { ChartOutputBuffer, guardOutputHandlers, finalizeOutput } from '../../src/agents/output';
import { recordMainCompletion, localToolCompletion } from '../../src/agents/completion';
import { presentationState } from '../../src/agents/presentation';
import { finalizeDelivery } from '../../src/agents/finalization';
import { startExecutionTrace, executionTrace } from '../../src/agents/audit';
import { deliveryError, reportDeliveryError } from '../../src/agents/recovery';
import { InvalidModelToolResponseError } from '../../src/agents/modelResponse';
import {
  renderBusinessSkillTask,
  parseBusinessSkillTask,
} from '../../src/businessSkills/runtime/continuation';

const wrap = (value: object | string): CallToolResult => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
});
const records = (days: number) =>
  Array.from({ length: days * 24 }, (_, i) => ({
    timestamp: new Date(Date.UTC(2026, 8, 21, i)).toISOString(),
    site: 'Fixture',
    PM25: i % 11 ? i + 0.5 : null,
    O3: i + 7,
    CO: 2,
    units: { PM25: 'μg/m³', O3: 'μg/m³', CO: 'mg/m³' },
    warning: '原始质量警告',
  }));
const hourly = (days: number, grain = 'hour') =>
  wrap({
    metadata: {
      granularity: grain,
      timeField: 'timestamp',
      metricFields: ['PM25', 'O3', 'CO'],
      entityFields: ['site'],
    },
    records: records(days),
  });
const query = '最近7天PM2.5和O3小时趋势';
async function runResult(scope: object, result = hourly(7), callId = 'call-real') {
  return invokeGuardedTool({
    scope,
    key: 'private-mcp',
    toolCallId: callId,
    args: {},
    invoke: async () => result,
  });
}
const spec = {
  type: 'line',
  title: '小时趋势',
  xAxis: { name: '时间', data: ['00:00', '01:00'] },
  yAxis: { name: 'PM2.5', unit: 'μg/m³' },
  series: [{ name: 'PM2.5', data: [12, null] }],
};
const block = `\`\`\`ratechart\n${JSON.stringify(spec)}\n\`\`\`\n`;

describe('result policy handoff and output integrity', () => {
  test('owned charts keep the continuous 24-point midnight event and its range heading', async () => {
    const scope = {};
    seriesRequest(scope).query = 'PM2.5连续事件小时趋势';
    const source = wrap({
      metadata: {
        granularity: 'hour',
        timeField: 'time',
        entityFields: ['site'],
        metricFields: ['PM25'],
      },
      records: Array.from({ length: 24 }, (_, hour) => ({
        time: new Date(Date.UTC(2026, 8, 16, hour + 1)).toISOString(),
        site: 'SS9900001',
        PM25: hour,
        units: { PM25: 'μg/m³' },
      })),
    });
    const sourceBefore = JSON.stringify(source);
    await runResult(scope, source);
    const prefix = takeDeliveryPrefix(scope);
    expect(prefix.match(/```ratechart/g)).toHaveLength(1);
    expect(prefix).toContain('#### 2026-09-16 — 2026-09-17');
    const charts = seriesRequest(scope).charts.get('call-real')!;
    expect(charts).toHaveLength(1);
    if (charts[0].type !== 'line') throw new Error('Expected line chart');
    expect(charts[0].xAxis.data).toHaveLength(24);
    expect(charts[0].xAxis.data.at(-1)).toBe('2026-09-17T00:00:00.000Z');
    expect(charts[0].series[0].data).toEqual(Array.from({ length: 24 }, (_, hour) => hour));
    expect(JSON.stringify(source)).toBe(sourceBefore);
  });
  test('repeated routine openings are suppressed before SSE and persistence without changing tool identities', async () => {
    const scope = {};
    const { aggregateContent, contentParts } = createContentAggregator();
    const wire: string[] = [];
    const original: EventHandler = {
      handle(event, data) {
        for (const part of (data as MessageDeltaEvent).delta?.content ?? [])
          if ('text' in part && typeof part.text === 'string') wire.push(part.text);
        aggregateContent({ event, data } as Parameters<typeof aggregateContent>[0]);
      },
    };
    const handlers = guardOutputHandlers({ on_message_delta: original }, scope)!;
    const first = '好的，我来帮你查询 7 月所有站点的达标率情况 🔍 先找到站点目录工具。';
    const duplicate = '好的，这就帮您查询 7 月所有站点的达标率情况 🔍 先获取站点编码目录。';
    const evidence = '### 高值演变\n\n峰值为 54，实际窗口为 9 月 27 日至 28 日。\n' + block;
    for (const [index, raw] of [first, duplicate, evidence].entries()) {
      const id = `step-${index}`;
      aggregateContent({
        event: 'on_run_step',
        data: {
          id,
          index,
          type: 'message_creation',
          stepDetails: {
            type: 'message_creation',
            message_creation: { message_id: 'same-answer' },
          },
        },
      });
      for (let offset = 0; offset < raw.length; offset += 7)
        await handlers.on_message_delta.handle('on_message_delta', {
          id,
          delta: { content: [{ type: 'text', text: raw.slice(offset, offset + 7) }] },
        });
      await handlers.on_chat_model_end.handle('on_chat_model_end', {
        output: new AIMessage({
          content: raw,
          tool_calls: index < 2 ? [{ id: `call-${index}`, name: 'authorized_tool', args: {} }] : [],
          response_metadata: { finish_reason: index < 2 ? 'tool_calls' : 'stop' },
        }),
      });
    }
    expect(wire.join('')).toBe(first + evidence);
    expect(JSON.stringify(contentParts)).not.toContain(duplicate);
    const final = finalizeOutput(contentParts, scope, 'stop');
    expect(final.flatMap((p) => (typeof p.text === 'string' ? [p.text] : [])).join('')).toBe(
      wire.join(''),
    );
    expect(finalizeOutput(final, scope, 'stop')).toEqual(final);
  });

  test('a new numeric scope in an opening remains visible instead of being treated as a repeated promise', async () => {
    const visible: string[] = [];
    const handlers = guardOutputHandlers(
      {
        on_message_delta: {
          handle: (_event, data) => {
            for (const part of (data as MessageDeltaEvent).delta?.content ?? [])
              if ('text' in part && typeof part.text === 'string') visible.push(part.text);
          },
        },
      },
      {},
    )!;
    const first = '好的，我来帮你查询 7 月的监测情况。\n\n';
    const changed = '这就帮你查询 6 月的监测情况。\n\n';
    for (const [index, text] of [first, changed, changed].entries()) {
      await handlers.on_message_delta.handle('on_message_delta', {
        id: `scope-${index}`,
        delta: { content: [{ type: 'text', text }] },
      });
      await handlers.on_chat_model_end.handle('on_chat_model_end', {
        output: new AIMessage({
          content: text,
          tool_calls: [{ id: `call-${index}`, name: 'authorized_tool', args: {} }],
        }),
      });
    }
    expect(visible.join('')).toBe(first + changed);
  });
  test('next Main messages contain trusted call-linked platform reason, distinct observed range and compact presentation', async () => {
    const scope = {};
    seriesRequest(scope).query = query;
    const result = await runResult(scope);
    const context: Parameters<typeof installInvocationGuard>[0] = {
      getToolsForBinding: () => [],
      clientOptions: { maxTokens: 8192 },
    };
    installInvocationGuard(context, 1048576, scope);
    const output = context.pruneMessages!({
      messages: [
        new HumanMessage(query),
        new AIMessage({
          content: '',
          tool_calls: [{ id: 'call-real', name: 'legalTool', args: {} }],
        }),
        new ToolMessage({ content: JSON.stringify(result), tool_call_id: 'call-real' }),
      ],
    });
    const policy = output.context.find((m) => m instanceof SystemMessage);
    expect(policy?.content).toContain('LOREHELM_RESULT_POLICY_V1');
    expect(policy?.content).toContain('no platform day/record quota');
    expect(policy?.content).toContain('call-real');
    expect(policy?.content).toContain('ratechart code');
    expect(policy?.content).toContain('presentation override takes precedence');
    expect(seriesRequest(scope).policies[0]).toMatchObject({
      coverage: 'FULL',
      policyAppliedBy: 'LOREHELM',
      upstreamObservedRange: { start: '2026-09-21T00:00:00.000Z' },
      effectiveRange: { start: '2026-09-21T00:00:00.000Z' },
    });
    expect(policy?.content).not.toContain('private-mcp');
    const prefix = takeDeliveryPrefix(scope);
    expect(prefix.startsWith('###')).toBe(true);
    expect(prefix).not.toContain('温馨提示');
    expect(prefix.match(/```ratechart/g)).toHaveLength(1);
    expect(takeDeliveryPrefix(scope)).toBe('');
  });
  test.each(['最近7天完整小时明细', '最近7天全周期最大值', '最近7天总量', '2025年全年小时明细'])(
    'full-scope task %s never uses a partial window',
    (q) => {
      expect(selectHourlyResult({ result: hourly(7), query: q }).selection?.action).toBe('PASS');
      const planned = planHourlyCall({
        args: {
          granularity: 'hour',
          startTime: '2026-09-21T00:00:00Z',
          endTime: '2026-09-27T23:00:00Z',
        },
        query: q,
      });
      expect(planned.plan.action).toBe('PASS');
    },
  );
  test('annual request reaches transport unchanged and out-of-scope source rows are not used', async () => {
    const scope = {};
    seriesRequest(scope).query = '全年小时';
    let calls = 0;
    await invokeGuardedTool({
      scope,
      key: 'internal-server',
      toolCallId: 'annual',
      args: {
        granularity: 'hour',
        startTime: '2025-01-01T00:00:00Z',
        endTime: '2025-12-31T23:00:00Z',
      },
      invoke: async () => {
        calls++;
        return hourly(7);
      },
    });
    expect(calls).toBe(1);
    const parts = finalizeOutput([{ type: 'text', text: seriesRequest(scope).localReply }], scope);
    expect(JSON.stringify(parts)).not.toContain('温馨提示');
    expect(JSON.stringify(parts)).not.toMatch(/internal-server|token|MCP/i);
    expect(resultDelivery(scope).status).toBe('BLOCKED');
  });
  test('upstream gaps remain absent; three-day scope does not promise complete data', () => {
    const r = records(3).filter((_, i) => i !== 10);
    const result = selectHourlyResult({
      query: '最近3天PM2.5小时趋势',
      result: wrap({
        metadata: { granularity: 'hour', metricFields: ['PM25', 'O3', 'CO'] },
        records: r,
      }),
    });
    expect(result.selection?.coverage).toBe('FULL');
    expect(result.selection?.grouping[0].pointCount).toBe(23);
    expect(result.charts?.[0].type).toBe('line');
    const chart = result.charts?.[0];
    if (chart?.type !== 'line') throw new Error('line required');
    expect(chart.xAxis.data).toHaveLength(71);
    expect(chart.xAxis.data).not.toContain('2026-09-21T10:00:00.000Z');
    expect(chart.series[0].data).toEqual(r.map((r) => r.PM25));
  });
  test('all admitted multi-metric values occur exactly once in continuous backend charts without large tables', async () => {
    const scope = {};
    seriesRequest(scope).query = query;
    await runResult(scope);
    const charts = seriesRequest(scope).charts.get('call-real')!;
    expect(charts).toHaveLength(1);
    expect(charts.every((chart) => chart.type === 'line')).toBe(true);
    for (const metric of ['PM25', 'O3'] as const) {
      expect(
        charts.flatMap((chart) =>
          chart.type === 'line' ? chart.series.find((s) => s.name === metric)!.data : [],
        ),
      ).toEqual(records(7).map((r) => r[metric]));
    }
    expect(charts.flatMap((c) => c.series.map((s) => s.name))).not.toContain('CO');
    const prefix = takeDeliveryPrefix(scope);
    expect(prefix).not.toContain('|');
    expect(prefix.match(/```ratechart/g)).toHaveLength(1);
  });
  test('explicit table request prevents redundant generated charts', () => {
    expect(
      selectHourlyResult({ result: hourly(3), query: '最近3天PM2.5小时完整明细表，不要图' }).charts,
    ).toEqual([]);
  });
  test('length during second chart preserves valid first chart and never emits broken JSON', () => {
    const buffer = new ChartOutputBuffer();
    const text = '口径\n' + block + '\n```ratechart\n{"type":"line","series":[1.';
    let streamed = '';
    for (const char of text) streamed += buffer.push(char);
    expect(streamed).toContain(block);
    expect(streamed).not.toContain('"series":[1.');
    streamed += buffer.push('', true);
    expect(buffer.counts).toMatchObject({ valid: 1, incomplete: 1, invalid: 0 });
    const scope = {};
    const final = finalizeOutput([{ type: 'text', text }], scope, 'length');
    expect(deliveryError(scope)?.reason).toBe('OUTPUT_LIMIT');
    expect(JSON.stringify(final)).not.toContain('部分内容尚未完成');
    expect(final.map((p) => p.text ?? '').join('')).not.toContain('"series":[1.');
    expect(resultDelivery(scope, 'length').status).toBe('TRUNCATED');
  });
  test('schema-invalid complete blocks are withheld independently; ordinary code stays unchanged', () => {
    const invalid = '```ratechart\n{"type":"line"}\n```\n';
    const ordinary = '```json\n{"type":"line"}\n```\n';
    const buffer = new ChartOutputBuffer();
    expect(buffer.push(block + invalid + ordinary, true)).toBe(block + ordinary);
    expect(buffer.counts).toMatchObject({ valid: 1, invalid: 1 });
    expect(parseRateChartSpec(JSON.stringify(spec))).not.toBeNull();
  });
  test('real SDK aggregator receives only validated chart deltas with original message identity', async () => {
    const { aggregateContent, contentParts } = createContentAggregator();
    aggregateContent({
      event: 'on_run_step',
      data: {
        id: 'step',
        index: 0,
        type: 'message_creation',
        stepDetails: { type: 'message_creation', message_creation: { message_id: 'message' } },
      },
    });
    const wire: string[] = [];
    const original: EventHandler = {
      handle(event, data) {
        const delta = data as MessageDeltaEvent;
        for (const part of delta.delta?.content ?? [])
          if ('text' in part && typeof part.text === 'string') wire.push(part.text);
        aggregateContent({ event, data } as Parameters<typeof aggregateContent>[0]);
      },
    };
    const handlers = guardOutputHandlers({ on_message_delta: original }, {})!;
    for (const text of ['正文\n', block.slice(0, 20), block.slice(20), '```ratechart\n{"type":'])
      await handlers.on_message_delta.handle('on_message_delta', {
        id: 'step',
        delta: { content: [{ type: 'text', text }] },
      });
    await handlers.on_chat_model_end.handle(
      'on_chat_model_end',
      {} as Parameters<EventHandler['handle']>[1],
    );
    expect(wire.join('')).toBe('正文\n' + block);
    expect(JSON.stringify(contentParts)).toContain('小时趋势');
    expect(wire.join('').match(/```ratechart/g)).toHaveLength(1);
  });
  test('actual SDK prompt pipeline merges trusted policy into one leading system role', async () => {
    const scope = {};
    seriesRequest(scope).query = query;
    const result = await runResult(scope);
    const graph = new StandardGraph({
      agents: [
        {
          agentId: 'fixture',
          provider: Providers.OPENAI,
          instructions: 'Safety and authorization remain binding.',
          tools: [],
        },
      ],
    });
    const context = graph.agentContexts.get('fixture')!;
    installInvocationGuard(context, 1048576, scope);
    const input = context.pruneMessages!({
      messages: [
        new HumanMessage(query),
        new AIMessage({ content: '', tool_calls: [{ id: 'call-real', name: 'legal', args: {} }] }),
        new ToolMessage({ content: JSON.stringify(result), tool_call_id: 'call-real' }),
      ],
    });
    const wire = await context.systemRunnable!.invoke(input.context);
    expect(typeof wire[0].content).toBe('string');
    expect(wire.map((m) => m.getType())).toEqual(['system', 'human', 'ai', 'tool']);
    expect(JSON.stringify(wire[0].content)).toContain('LOREHELM_RESULT_POLICY_V1');
    expect(JSON.stringify(wire[0].content)).toContain('HOURLY_TREND_COMPACT');
    expect(JSON.stringify(wire[0].content)).toContain('You ONLY write two short sections');
    expect(JSON.stringify(wire[0].content)).toContain('Safety and authorization');
  });
  test('DeepSeek wire output limit is provider-owned while history reserves only advisory output space', () => {
    const maxTokens = mainOutputAllowance({ query, contextLimit: 1048576, providerMax: 393216 });
    const Model = getChatModelClass(Providers.DEEPSEEK);
    const model = new Model({
      model: 'deepseek-flash',
      apiKey: 'fixture-not-a-real-key',
      maxTokens,
    });
    const params = (
      model as { invocationParams: (options: object) => { max_tokens?: number; thinking?: object } }
    ).invocationParams({});
    expect(params.max_tokens).toBe(393216);
    expect(params.thinking).toBeUndefined();
    const context: Parameters<typeof installInvocationGuard>[0] = {
      getToolsForBinding: () => [],
      clientOptions: { maxTokens },
    };
    installInvocationGuard(context, 1048576, {});
    const budget = context.pruneMessages!({ messages: [new HumanMessage(query)] });
    expect(budget.contextBudget).toBe(1048576 - 4096 - 4096 - 2048);
  });
  test('auxiliary directory does not turn an annual block into speculative Main planning', async () => {
    const scope = {};
    seriesRequest(scope).query = '查询全年小时明细';
    await runResult(
      scope,
      wrap({ metadata: { resultType: 'directory' }, records: [{ code: 'A', name: 'fixture' }] }),
      'catalog',
    );
    await invokeGuardedTool({
      scope,
      key: 'hour',
      toolCallId: 'annual',
      args: {
        granularity: 'hour',
        startTime: '2025-01-01T00:00:00Z',
        endTime: '2025-12-31T23:00:00Z',
      },
      invoke: async () => {
        return hourly(7);
      },
    });
    expect(seriesRequest(scope).localReply).toBeUndefined();
  });
  test('empty Main still delivers backend charts and records incomplete interpretation', async () => {
    const scope = {};
    seriesRequest(scope).query = query;
    await runResult(scope);
    const parts = finalizeOutput([], scope, 'length', true);
    expect(JSON.stringify(parts).match(/ratechart/g)).toHaveLength(1);
    expect(deliveryError(scope)?.reason).toBe('OUTPUT_LIMIT');
    expect(JSON.stringify(parts)).not.toContain('部分内容尚未完成');
    expect(resultDelivery(scope, 'length', true).status).toBe('TRUNCATED');
  });
  test('empty Main after discovery appends one neutral notice across local and final assembly', () => {
    const scope = {};
    const search = {
      type: 'tool_call',
      tool_call: { id: 'search', output: '{"tools":["directory","history"]}' },
    };
    const diagnostics = recordMainCompletion({
      message: new AIMessage({ content: '', response_metadata: { finish_reason: 'tool_calls' } }),
    });
    const local = localToolCompletion([search], { diagnostics, emptyNotice: EMPTY_FINAL_NOTICE });
    const final = finalizeOutput(local!.parts, scope, diagnostics.finishReason, true);
    const text = final
      .flatMap((part) => (typeof part.text === 'string' ? [part.text] : []))
      .join('');
    expect(text.split(EMPTY_FINAL_NOTICE)).toHaveLength(2);
    expect(text).not.toContain('缩短时间');
    expect(final).toContainEqual(search);
    expect(resultDelivery(scope, diagnostics.finishReason, true).status).toBe('BLOCKED');
    expect(finalizeOutput(final, scope, diagnostics.finishReason, true)).toEqual(final);
  });
  test('compact empty Main does not append a notice already rendered or change a real length cause', async () => {
    const scope = {};
    seriesRequest(scope).query = query;
    await runResult(scope);
    presentationState(scope).rendered = EMPTY_FINAL_NOTICE;
    const final = finalizeOutput([{ type: 'text', text: EMPTY_FINAL_NOTICE }], scope, 'stop', true);
    const text = final
      .flatMap((part) => (typeof part.text === 'string' ? [part.text] : []))
      .join('');
    expect(text).toBe(EMPTY_FINAL_NOTICE);
    expect(resultDelivery(scope, 'length', true).status).toBe('TRUNCATED');
  });
  test('empty final delivery retains partial status only when usable content exists', () => {
    expect(resultDelivery({}, 'stop', true, true).status).toBe('PARTIAL');
    expect(resultDelivery({}, 'stop', true, false).status).toBe('BLOCKED');
    expect(resultDelivery({}, 'length', true, true).status).toBe('TRUNCATED');
    expect(
      recordMainCompletion({
        message: new AIMessage({
          content: '',
          tool_calls: [{ id: 'business-call', name: 'authorized_tool', args: {} }],
          response_metadata: { finish_reason: 'tool_calls' },
        }),
      }).emptyFinal,
    ).toBe(false);
  });
  test('empty continuation preserves prior prose and independent tool evidence without duplicating notices', () => {
    const search = { type: 'tool_call', tool_call: { id: 'search', output: '{"tools":["hour"]}' } };
    const result = {
      type: 'tool_call',
      tool_call: { id: 'hour', output: '{"stationCode":"57687","records":[{"PM25":50}]}' },
    };
    const prose = { type: 'text', text: '已取得主对象的24条监测记录。' };
    const parts = [search, result, prose];
    const before = structuredClone(parts);
    const input = {
      diagnostics: recordMainCompletion({
        message: new AIMessage({ content: '', response_metadata: { finish_reason: 'stop' } }),
      }),
      emptyNotice: EMPTY_FINAL_NOTICE,
    };
    const local = localToolCompletion(parts, input)!;
    expect(parts).toEqual(before);
    expect(local.parts).toContainEqual(search);
    expect(local.parts).toContainEqual(result);
    expect(local.parts).toContainEqual(prose);
    expect(localToolCompletion(local.parts, input)?.parts).toEqual(local.parts);
    const final = finalizeOutput(local.parts, {}, 'stop', true);
    expect(final).toContainEqual(result);
    expect(final).toContainEqual(prose);
    expect(JSON.stringify(final).split(EMPTY_FINAL_NOTICE)).toHaveLength(2);
  });
  test.each(['', '收到，工具加载中。', '已取得24条监测记录，峰值为98。'])(
    'empty final with earlier visible text=%s never claims COMPLETE or capacity truncation',
    (earlierText) => {
      const scope = {};
      startExecutionTrace(scope);
      const completion = finalizeDelivery({
        scope,
        parts: [
          ...(earlierText ? [{ type: ContentTypes.TEXT as const, text: earlierText }] : []),
          { type: ContentTypes.TEXT, text: EMPTY_FINAL_NOTICE },
        ],
        finishReason: 'stop',
        emptyFinal: true,
      });
      expect(completion.delivery.status).toBe(earlierText ? 'PARTIAL' : 'BLOCKED');
      expect(JSON.stringify(completion.completion).split(EMPTY_FINAL_NOTICE)).toHaveLength(2);
      const event = executionTrace(scope)!.events.find((entry) => entry.type === 'MODEL')!;
      expect(event.status).toBe(earlierText ? 'SUCCESS_WITH_DATA' : 'UNVERIFIED');
      expect(event.facts).toContainEqual({ key: 'hasAnswer', value: Boolean(earlierText) });
    },
  );
  test('a successful tool-only model round does not trigger empty-output completion', () => {
    const diagnostics = recordMainCompletion({
      message: new AIMessage({
        content: '',
        tool_calls: [{ id: 'hour', name: 'get_weather_hour_data', args: { stationCode: '57687' } }],
        response_metadata: { finish_reason: 'tool_calls' },
      }),
    });
    expect(
      localToolCompletion([], { diagnostics, emptyNotice: EMPTY_FINAL_NOTICE }),
    ).toBeUndefined();
  });
  test.each([false, true])(
    'a recorded invalid model Tool response preserves its failure without an empty notice, prior prose=%s',
    (withProse) => {
      const scope = {};
      const error = new InvalidModelToolResponseError();
      const failure = reportDeliveryError(scope, error, 'MAIN_GENERATION', withProse);
      const parts = withProse
        ? [{ type: ContentTypes.TEXT as const, text: '已取得主对象的24条监测记录。' }]
        : [];
      expect(
        localToolCompletion(parts, {
          preserveDeliveredContent: Boolean(deliveryError(scope)),
          emptyNotice: EMPTY_FINAL_NOTICE,
        }),
      ).toBeUndefined();
      const final = finalizeDelivery({
        scope,
        parts,
        finishReason: 'tool_calls',
        emptyFinal: true,
      });
      expect(final.failure).toEqual(failure);
      expect(final.failure?.message).toBe(error.message);
      expect(final.failure?.status).toBe(withProse ? 'PARTIAL' : 'FAILED');
      expect(final.delivery.status).toBe(withProse ? 'PARTIAL' : 'BLOCKED');
      expect(final.completion).toEqual(parts);
      expect(JSON.stringify(final)).not.toContain(EMPTY_FINAL_NOTICE);
      expect(final.failure?.message).not.toContain('缩短时间');
    },
  );
  test('output allowance is independent of task type and respects configured/provider limits; length is incomplete despite text', () => {
    expect(mainOutputAllowance({ query, contextLimit: 1048576, providerMax: 393216 })).toBe(393216);
    expect(
      mainOutputAllowance({ query: '当前PM2.5是多少', contextLimit: 1048576 }),
    ).toBeUndefined();
    expect(
      mainOutputAllowance({ query, configured: 2048, providerMax: 393216, contextLimit: 1048576 }),
    ).toBe(2048);
    expect(mainOutputAllowance({ query, providerMax: 5000, contextLimit: 1048576 })).toBe(5000);
    expect(
      recordMainCompletion({
        message: new AIMessage({
          content: '部分正文',
          response_metadata: { finish_reason: 'length' },
          usage_metadata: {
            input_tokens: 100,
            output_tokens: 4096,
            total_tokens: 4196,
            output_token_details: { reasoning: 2313 },
          },
        }),
      }),
    ).toMatchObject({ truncated: true, completionTokens: 4096, reasoningTokens: 2313 });
  });
  test('partial hourly and blocked independent sources share exactly one backend notice', async () => {
    const scope = {};
    seriesRequest(scope).query = query;
    await runResult(scope);
    await invokeGuardedTool({
      scope,
      key: 'other-source',
      toolCallId: 'blocked',
      args: {},
      invoke: async () => wrap('x'.repeat(TOOL_RESULT_POLICY.hardResponseBytes + 1)),
    });
    const prefix = takeDeliveryPrefix(scope);
    expect(prefix).not.toContain('温馨提示');
    expect(prefix).toContain('未能完成读取');
    expect(prefix.match(/```ratechart/g)).toHaveLength(1);
    expect(seriesRequest(scope).localReply).toBeUndefined();
  });
  test('generic huge result blocks locally; concurrent independent success survives whichever order', async () => {
    for (const blockedFirst of [true, false]) {
      const scope = {};
      const small = () => runResult(scope, wrap({ value: 12, unit: 'μg/m³' }), 'ok');
      const huge = () =>
        invokeGuardedTool({
          scope,
          key: 'other',
          toolCallId: 'huge',
          args: {},
          invoke: async () => wrap('x'.repeat(TOOL_RESULT_POLICY.hardResponseBytes + 1)),
        });
      await Promise.all(blockedFirst ? [huge(), small()] : [small(), huge()]);
      expect(seriesRequest(scope).localReply).toBeUndefined();
      expect(seriesRequest(scope).policies.map((p) => p.state)).toContain('FULL');
      expect(seriesRequest(scope).policies.map((p) => p.state)).toContain('REJECTED_TOO_LARGE');
      expect(resultDelivery(scope).status).toBe('PARTIAL');
    }
    const scope = {};
    await runResult(scope, wrap('x'.repeat(TOOL_RESULT_POLICY.hardResponseBytes + 1)));
    expect(seriesRequest(scope).localReply).toBe(HOURLY_NARROWING_NOTICE);
  });
  test('official daily/monthly results do not inherit hourly window; capacity estimates do not discard results', async () => {
    for (const grain of ['day', 'month']) {
      const scope = {};
      seriesRequest(scope).query = query;
      await runResult(scope, hourly(7, grain));
      expect(seriesRequest(scope).policies[0].state).not.toBe('PARTIAL_WINDOW');
      expect(seriesRequest(scope).charts.size).toBe(0);
    }
    const scope = {};
    seriesRequest(scope).query = query;
    resultBudget(scope).remaining = 8000;
    await runResult(scope);
    expect(seriesRequest(scope).charts.size).toBe(1);
    expect(seriesRequest(scope).policies[0].coverage).toBe('FULL');
  });
  test('task memory preserves original requested and delivered ranges separately; never carries old values', async () => {
    const scope = {};
    seriesRequest(scope).query = query;
    await runResult(scope);
    const task = {
      rootTask: query,
      startedAt: '2026-09-27',
      refinements: [],
      delivery: resultDelivery(scope, 'length'),
    };
    const restored = parseBusinessSkillTask(renderBusinessSkillTask(task));
    expect(restored?.rootTask).toBe(query);
    expect(restored?.delivery?.status).toBe('TRUNCATED');
    expect(restored?.delivery?.ranges[0].coverage).toBe('FULL');
    expect(JSON.stringify(restored)).not.toContain('records');
  });
});
