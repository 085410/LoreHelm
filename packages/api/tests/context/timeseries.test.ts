import { AIMessage, HumanMessage } from '@librechat/agents/langchain/messages';
import { admitToolResult, resultBudget, invokeGuardedTool } from '../../src/agents/results';
import { installInvocationGuard } from '../../src/agents/invocation';
import { recordMainCompletion, localToolCompletion } from '../../src/agents/completion';
import {
  planHourlyCall,
  selectHourlyResult,
  seriesRequest,
  resolveSeriesTimeIntent,
  HOURLY_PARTIAL_NOTICE,
  HOURLY_NARROWING_NOTICE,
  HOURLY_PRESENTATION_PROTOCOL,
} from '../../src/agents/timeseries';
import type { MCPToolContract } from '../../src/mcp/types';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

const contract: MCPToolContract = {
  name: 'arbitrary_provider_function',
  inputSchema: {
    type: 'object',
    properties: { startTime: { type: 'string' }, endTime: { type: 'string' } },
  },
  outputSchema: {
    type: 'object',
    properties: { metadata: { type: 'object', properties: { granularity: { const: 'hour' } } } },
  },
};
const rows = (days: number) =>
  Array.from({ length: days * 24 }, (_, i) => ({
    timestamp: new Date(Date.UTC(2026, 8, 21, i)).toISOString(),
    site: 'fixture site',
    level: 'city',
    PM25: i % 11 === 0 ? null : i + 0.1,
    O3: i + 3,
    PM10: i + 4,
    NO2: i + 5,
    SO2: i + 6,
    CO: i + 7,
    units: { PM25: 'μg/m³', O3: 'μg/m³', CO: 'mg/m³' },
    warning: 'source warning',
  }));
const wrap = (text: string): CallToolResult => ({ content: [{ type: 'text', text }] });
const jsonResult = (days: number, granularity = 'hour') =>
  wrap(
    JSON.stringify({
      metadata: {
        granularity,
        timeField: 'timestamp',
        entityFields: ['site', 'level'],
        metricFields: ['PM25', 'O3', 'PM10', 'NO2', 'SO2', 'CO'],
        source: 'fixture source',
      },
      records: rows(days),
    }),
  );
const markdownResult = (days: number): CallToolResult =>
  wrap(
    '**小时历史｜测试城市**\n\n' +
      rows(days)
        .reverse()
        .map(
          (row) =>
            `⏱️ ${row.timestamp.slice(0, 19)}\n- AQI：18\n- PM₂.₅：${row.PM25 ?? ''}${row.PM25 == null ? '' : 'μg/m³'}\n- PM₁₀：${row.PM10}μg/m³\n- O₃：${row.O3}μg/m³\n- SO₂：${row.SO2}μg/m³\n- NO₂：${row.NO2}μg/m³\n- CO：${row.CO}mg/m³\n- 告警：保留\n\n`,
        )
        .join(''),
  );
const text = (result: CallToolResult) => {
  if (result.content[0].type !== 'text') throw new Error('Expected text');
  return result.content[0].text;
};
const evidence = (result: CallToolResult) => JSON.parse(JSON.parse(text(result)).evidence);
const admission = (result: CallToolResult, query: string) =>
  admitToolResult({ result, budget: resultBudget(), key: 'fixture', presentation: { query } });

describe('restored task time intent', () => {
  const task = (refinements: string[], rootTask = '湖南最近3天的高值热点分析') => ({
    rootTask,
    startedAt: '2026-09-28T01:00:00Z',
    refinements: refinements.map((text) => ({ text, receivedAt: '2026-09-28T01:00:00Z' })),
  });
  const args = { startTime: '2026-09-25T00:00:00Z', endTime: '2026-09-28T09:00:00Z' };
  const source = (count = 82) => {
    const value = JSON.parse(text(jsonResult(4)));
    value.records = rows(4)
      .slice(0, count)
      .map((row, index) => ({
        ...row,
        timestamp: new Date(Date.UTC(2026, 8, 25, index)).toISOString(),
      }));
    return wrap(JSON.stringify(value));
  };
  const run = async (query: string, effectiveTask?: ReturnType<typeof task>, count = 82) => {
    const scope = {};
    const request = seriesRequest(scope);
    request.query = query;
    request.timeIntent = resolveSeriesTimeIntent(query, effectiveTask);
    await invokeGuardedTool({
      scope,
      args,
      key: 'fixture',
      toolCallId: 'fixture-call',
      invoke: async () => source(count),
    });
    return request;
  };

  test('region-only follow-up retains three days and matches direct request post-call and preflight', async () => {
    const restored = await run('长沙的吧', task(['长沙的吧']));
    const direct = await run('长沙最近3天的高值热点分析');
    expect(restored.policies[0]).toMatchObject({
      state: 'FULL',
      requestedRelativeDays: 3,
      recordCount: 82,
      reasonCode: 'ADMITTED',
    });
    expect(restored.policies).toEqual(direct.policies);
    expect(
      planHourlyCall({ args, contract, query: restored.query, timeIntent: restored.timeIntent }),
    ).toEqual(planHourlyCall({ args, contract, query: direct.query }));
    const scope = {};
    Object.assign(seriesRequest(scope), { query: restored.query, timeIntent: restored.timeIntent });
    const invoke = jest.fn(async () => source());
    await invokeGuardedTool({ scope, args, contract, key: 'fixture', invoke });
    expect(invoke).toHaveBeenCalledWith(args, expect.any(Function));
    expect(seriesRequest(scope).policies[0]).toMatchObject({
      requestedRelativeDays: 3,
      state: 'FULL',
    });
  });

  test.each([['改最近7天'], ['改最近7天', '长沙的吧']])(
    'latest relative time overrides root and survives later region refinement: %j',
    async (...refinements: string[]) => {
      const restored = await run(refinements.at(-1)!, task(refinements));
      expect(restored.policies[0]).toMatchObject({
        requestedRelativeDays: 7,
        state: 'FULL',
      });
    },
  );

  test('absolute date clears inherited relative days; over-wide results cannot use stale recent-window permission', async () => {
    const query = '只查9月25日';
    const timeIntent = resolveSeriesTimeIntent(query, task(['改最近7天', query]));
    const dailyArgs = { ...args, endTime: '2026-09-25T23:00:00Z' };
    const planned = planHourlyCall({ args: dailyArgs, contract, query, timeIntent });
    expect(planned).toMatchObject({ args: dailyArgs, plan: { coverage: 'FULL', action: 'PASS' } });
    const selected = selectHourlyResult({ result: source(24), args: dailyArgs, query, timeIntent });
    expect(selected.selection).toMatchObject({ selectedRecordCount: 24, coverage: 'FULL' });
    expect(selected.selection?.requestedRelativeDays).toBeUndefined();
    expect(planHourlyCall({ args, contract, query, timeIntent }).plan.action).toBe('PASS');
    const restored = await run(query, task([query]));
    expect(restored.policies[0]).toMatchObject({ state: 'FULL', coverage: 'FULL' });
    expect(restored.policies[0].requestedRelativeDays).toBeUndefined();
  });

  test('ordinary requests without an effective task never inherit another request task', async () => {
    await run('长沙的吧', task(['长沙的吧']));
    const ordinary = await run('长沙的吧');
    expect(ordinary.timeIntent).toBeUndefined();
    expect(ordinary.policies[0]).toMatchObject({ state: 'FULL', coverage: 'FULL' });
    expect(ordinary.policies[0].requestedRelativeDays).toBeUndefined();
  });

  test('time refinement does not relax inherited full-scope requirements', async () => {
    const restored = await run('改最近7天', task(['改最近7天'], '湖南最近3天完整小时数据'));
    expect(restored.policies[0].state).toBe('FULL');
  });
});

describe('hourly presentation policy', () => {
  test('A one day remains FULL with all 24 original hourly values and nulls', () => {
    const result = admission(jsonResult(1), '最近1天 PM2.5 小时趋势');
    expect(result.state).toBe('FULL');
    expect(result.selection).toMatchObject({ coverage: 'FULL', selectedRecordCount: 24 });
    expect(evidence(result.result).records.map((r: { PM25: number | null }) => r.PM25)).toEqual(
      rows(1).map((r) => r.PM25),
    );
  });
  test('B three days remain complete and carry three daily chart groups without aggregation', () => {
    const result = admission(jsonResult(3), '最近3天 PM2.5 小时趋势');
    expect(result.state).toBe('FULL');
    expect(result.selection?.grouping.map((g) => g.pointCount)).toEqual([24, 24, 24]);
    expect(evidence(result.result).records).toHaveLength(72);
    expect(HOURLY_PRESENTATION_PROTOCOL).toContain('Continuous hourly event windows stay');
    expect(HOURLY_PRESENTATION_PROTOCOL).toContain('not a requirement to split charts');
  });
  test('continuous midnight event keeps all 24 points on one chart without changing evidence', () => {
    const records = Array.from({ length: 24 }, (_, hour) => ({
      time: new Date(Date.UTC(2026, 8, 16, hour + 1)).toISOString().replace('T', ' ').slice(0, 19),
      site: '主对象',
      PM25: hour,
      units: { PM25: 'μg/m³' },
    }));
    const source = wrap(
      JSON.stringify({
        metadata: {
          granularity: 'hour',
          timeField: 'time',
          entityFields: ['site'],
          metricFields: ['PM25'],
        },
        records,
      }),
    );
    const before = text(source);
    const selected = selectHourlyResult({ result: source, query: '连续高值事件的PM2.5小时趋势' });
    expect(selected.selection?.grouping.map((group) => group.pointCount)).toEqual([23, 1]);
    expect(selected.charts).toHaveLength(1);
    const chart = selected.charts![0];
    if (chart.type !== 'line') throw new Error('Expected line chart');
    expect(chart.xAxis.data).toEqual(records.map((row) => row.time));
    expect(chart.series[0].data).toEqual(records.map((row) => row.PM25));
    expect(evidence(selected.result).records).toEqual(records);
    expect(text(source)).toBe(before);

    const daily = selectHourlyResult({
      result: source,
      query: 'PM2.5小时趋势，请按自然日分别展示',
    });
    expect(daily.charts?.map((chart) => chart.type === 'line' && chart.xAxis.data.length)).toEqual([
      23, 1,
    ]);
    expect(evidence(daily.result)).toEqual(evidence(selected.result));
    const explicit = selectHourlyResult({
      result: source,
      query: 'PM2.5小时趋势',
      chartGrouping: 'day',
    });
    expect(explicit.charts).toHaveLength(2);
    const requestedDaily = selectHourlyResult({ result: source, query: 'PM2.5小时趋势，逐日展示' });
    expect(requestedDaily.charts).toHaveLength(2);
    const unsplit = selectHourlyResult({
      result: source,
      query: 'PM2.5小时趋势，不要按自然日拆图',
    });
    expect(unsplit.charts).toHaveLength(1);
  });
  test('continuous charts preserve independent object identities and gaps across midnight', () => {
    const records = Array.from({ length: 24 }, (_, hour) => ({
      time: new Date(Date.UTC(2026, 8, 16, hour + 1)).toISOString(),
      site: '57687',
      PM25: hour,
      units: { PM25: 'μg/m³' },
    })).filter((_, index) => index !== 4);
    const source = wrap(
      JSON.stringify({
        metadata: {
          granularity: 'hour',
          timeField: 'time',
          entityFields: ['site'],
          metricFields: ['PM25'],
        },
        records: [
          ...records,
          ...records.map((record) => ({ ...record, site: '57679', PM25: record.PM25 + 50 })),
        ],
      }),
    );
    const selected = selectHourlyResult({ result: source, query: 'PM2.5小时趋势，两站分开' });
    expect(selected.charts).toHaveLength(2);
    for (const chart of selected.charts!) {
      if (chart.type !== 'line') throw new Error('Expected line chart');
      expect(chart.xAxis.data).toHaveLength(23);
      expect(chart.xAxis.data).not.toContain('2026-09-16T05:00:00.000Z');
      const shift = chart.title?.includes('57679') ? 50 : 0;
      expect(chart.series[0].data).toEqual(records.map((record) => record.PM25 + shift));
    }
  });
  test('C seven days become PARTIAL_WINDOW with latest three natural days, never COMPACTED', () => {
    const source = jsonResult(7);
    const before = JSON.stringify(source);
    const result = admission(source, '最近7天 PM2.5 小时趋势');
    expect(result.state).toBe('FULL');
    expect(result.selection).toMatchObject({
      coverage: 'FULL',
      requestedRelativeDays: 7,
      recordCount: 168,
      selectedRecordCount: 168,
      requestedRange: { start: '2026-09-21T00:00:00.000Z', end: '2026-09-27T23:00:00.000Z' },
      effectiveRange: { start: '2026-09-21T00:00:00.000Z', end: '2026-09-27T23:00:00.000Z' },
    });
    expect(evidence(result.result).records.map((r: { PM25: number | null }) => r.PM25)).toEqual(
      rows(7).map((r) => r.PM25),
    );
    expect(JSON.stringify(source)).toBe(before);
    expect(HOURLY_PARTIAL_NOTICE).toContain('原始时间与数值');
  });
  test('D declared hourly annual request is blocked before transport; latest request rewrites only start', async () => {
    let calls = 0;
    const args = { startTime: '2025-01-01T00:00:00Z', endTime: '2025-12-31T23:00:00Z', site: 'a' };
    const scope = {};
    seriesRequest(scope).query = '2025年全年小时明细';
    const blocked = await invokeGuardedTool({
      scope,
      args,
      contract,
      key: 'fixture',
      invoke: async () => {
        calls++;
        return jsonResult(7);
      },
    });
    expect(calls).toBe(1);
    expect(blocked.isError).not.toBe(true);
    expect(seriesRequest(scope).localReply).toBeUndefined();
    const preflight = planHourlyCall({ args, contract, query: '2025年全年小时明细' });
    expect(preflight.plan.action).toBe('PASS');
    const latest = planHourlyCall({ args, contract, query: '最近7天小时趋势' });
    expect(latest.args).toEqual(args);
    expect(latest.plan.coverage).toBe('FULL');
    expect(args.startTime).toBe('2025-01-01T00:00:00Z');
  });
  test.each(['2025年全年小时数据', '半年小时数据', '第一季度小时数据'])(
    'explicit long range %s never silently selects the final three days',
    (query) => {
      const result = admission(markdownResult(7), query);
      expect(result.state).toBe('FULL');
      expect(result.selection?.selectedRecordCount).toBe(168);
      expect(text(result.result)).toContain('μg/m³');
    },
  );
  test('an explicit absolute window admits the final bounded hours with a partial declaration', () => {
    const result = admission(markdownResult(7), '2026-09-21至2026-09-27小时数据');
    expect(result.state).toBe('FULL');
    expect(result.selection).toMatchObject({ selectedRecordCount: 168, coverage: 'FULL' });
    expect(text(result.result)).toContain('μg/m³');
  });
  test('E real-format labeled text safely projects PM2.5 without altering its values or metadata', () => {
    const result = admission(markdownResult(1), '最近1天PM2.5小时趋势');
    const rendered = JSON.parse(text(result.result)).evidence as string;
    expect(rendered.match(/PM₂.₅/g)).toHaveLength(24);
    for (const metric of ['PM₁₀', 'O₃', 'SO₂', 'NO₂', 'CO：'])
      expect(rendered).not.toContain(metric);
    expect(rendered).toContain('告警：保留');
    expect(rendered).toContain('测试城市');
    expect(rendered.match(/- PM₂.₅：[^\n]*/g)).toEqual(
      text(markdownResult(1)).match(/- PM₂.₅：[^\n]*/g),
    );
  });
  test('F PM2.5 and O3 both survive projection; overall AQI keeps all fields', () => {
    const result = admission(jsonResult(1), '最近1天PM2.5 + O3 小时变化');
    const records = evidence(result.result).records;
    expect(records[0]).toHaveProperty('PM25');
    expect(records[0]).toHaveProperty('O3');
    expect(records[0]).not.toHaveProperty('PM10');
    expect(records[0]).toMatchObject({
      site: 'fixture site',
      level: 'city',
      warning: 'source warning',
      units: rows(1)[0].units,
    });
    expect(admission(jsonResult(1), '整体AQI和PM2.5趋势').selection?.projectedFieldCount).toBe(0);
  });
  test.each(['day', 'daily', 'monthly', 'snapshot'])(
    'G %s and unknown result types never receive the hourly policy',
    (grain) => {
      const original = jsonResult(7, grain);
      expect(selectHourlyResult({ result: original, query: '最近7天' })).toEqual({
        result: original,
      });
      const unknown = wrap('普通结果 ' + 'x'.repeat(39000));
      expect(admission(unknown, '最近7天小时')).toMatchObject({
        state: 'FULL',
        selection: undefined,
      });
    },
  );
  test('H narrowing prevents another model invocation and local notice reveals no internal names or budgets', () => {
    const scope = {};
    seriesRequest(scope).localReply = HOURLY_NARROWING_NOTICE;
    const context: Parameters<typeof installInvocationGuard>[0] = { getToolsForBinding: () => [] };
    installInvocationGuard(context, 1048576, scope);
    expect(() => context.pruneMessages!({ messages: [new HumanMessage('全年小时')] })).toThrow(
      HOURLY_NARROWING_NOTICE,
    );
    expect(HOURLY_NARROWING_NOTICE).not.toMatch(/MCP|token|context|rate-xj|没有数据|方式[123]/i);
    expect(HOURLY_NARROWING_NOTICE).toContain('请稍后重试');
  });
  test('description or tool name alone does not authorize preflight rewriting', () => {
    const args = { startTime: '2025-01-01T00:00:00Z', endTime: '2025-12-31T23:00:00Z' };
    const uncertain = {
      ...contract,
      name: 'hourly',
      description: 'hourly records',
      outputSchema: undefined,
    };
    expect(planHourlyCall({ args, contract: uncertain, query: '全年小时' })).toMatchObject({
      args,
      plan: { action: 'PASS', coverage: 'FULL' },
    });
  });
  test('preflight partial metadata survives a small complete returned window', () => {
    const args = { startTime: '2026-09-21T00:00:00Z', endTime: '2026-09-27T23:00:00Z' };
    const planned = planHourlyCall({ args, contract, query: '最近7天小时' });
    const value = JSON.parse(text(jsonResult(7)));
    value.records = value.records.slice(-72);
    const selected = selectHourlyResult({
      result: wrap(JSON.stringify(value)),
      query: '最近7天PM2.5',
      args,
      contract,
      plan: planned.plan,
    });
    expect(selected.selection).toMatchObject({
      coverage: 'FULL',
      selectedRecordCount: 72,
      requestedRange: args.startTime ? { start: args.startTime, end: args.endTime } : undefined,
    });
  });
  test('natural day windows preserve gaps and multiple objects without inserting zeros', () => {
    const value = JSON.parse(text(jsonResult(3)));
    value.records.splice(10, 1);
    value.records = [
      ...value.records,
      ...value.records.map((r: { site: string }) => ({ ...r, site: 'second site' })),
    ];
    const result = admission(wrap(JSON.stringify(value)), '最近3天PM2.5');
    expect(result.state).toBe('FULL');
    expect(evidence(result.result).records).toHaveLength(142);
    expect(result.selection?.grouping.map((g) => g.pointCount)).toEqual([46, 48, 48]);
  });
  test('unknown fields, suspicious precision, extra prose and unrecognized structures are not destructively guessed', () => {
    const withFooter = wrap(text(markdownResult(7)) + '\n源数据有特殊警告。');
    expect(
      selectHourlyResult({ result: withFooter, query: '最近7天PM2.5' }).selection?.action,
    ).toBe('PASS');
    const value = jsonResult(1);
    value.content = [{ type: 'text', text: text(value).replace('0.1', '9007199254740993') }];
    const preserved = selectHourlyResult({ result: value, query: 'PM2.5' });
    expect(preserved.selection?.projectedFieldCount).toBe(0);
    expect(JSON.parse(text(preserved.result)).evidence).toBe(text(value));
  });
  test('hourly and successful daily sources retain independent results with a shared admission budget', () => {
    const budget = resultBudget();
    const daily = admitToolResult({ result: wrap('{"dailyValue":12}'), budget, key: 'daily' });
    const blocked = admitToolResult({
      result: markdownResult(7),
      budget,
      key: 'hourly',
      presentation: { query: '全年小时' },
    });
    expect(blocked.state).toBe('FULL');
    expect(daily.state).toBe('FULL');
    expect(text(daily.result)).toContain('12');
    expect(budget.restricted.has('daily')).toBe(false);
  });
  test('final channel diagnostics distinguish thinking-only exhaustion from calls and valid answers', () => {
    const message = new AIMessage({
      content: '',
      additional_kwargs: { reasoning_content: 'private reasoning' },
      response_metadata: { finish_reason: 'length' },
    });
    const diagnostic = recordMainCompletion({ message });
    expect(diagnostic).toMatchObject({
      finishReason: 'length',
      finalAnswerChars: 0,
      finalAnswerBytes: 0,
      emptyFinal: true,
      thinkingOnly: true,
    });
    expect(JSON.stringify(diagnostic)).not.toContain('private reasoning');
    expect(recordMainCompletion({ message: new AIMessage('完成') })).toMatchObject({
      finalAnswerChars: 2,
      finalAnswerBytes: 6,
      emptyFinal: false,
    });
    expect(
      recordMainCompletion({
        message: new AIMessage({ content: '', tool_calls: [{ id: 'a', name: 'a', args: {} }] }),
      }).emptyFinal,
    ).toBe(false);
  });
  test('local finalization preserves other successful tool results and replaces incomplete prose without exposing internals', () => {
    const parts = [
      { type: 'tool_call', tool_call: { id: 'success', output: '{"value":12}' } },
      { type: 'text', text: '方式1：从internal-mcp重新分页获取。' },
      { type: 'think', think: 'private reasoning' },
    ];
    const response = localToolCompletion(parts, {
      localReply: HOURLY_NARROWING_NOTICE,
      emptyNotice: '未完成',
    });
    expect(response?.parts).toEqual([parts[0], { type: 'text', text: HOURLY_NARROWING_NOTICE }]);
    expect(parts).toHaveLength(3);
    expect(
      localToolCompletion(parts, {
        localReply: HOURLY_NARROWING_NOTICE,
        emptyNotice: '未完成',
        aborted: true,
      }),
    ).toBeUndefined();
  });
  test('unmapped extra metric names prevent speculative field projection', () => {
    expect(
      admission(markdownResult(1), '最近1天PM2.5和臭氧的小时趋势').selection?.projectedFieldCount,
    ).toBe(0);
  });
  test('hourly snapshot metadata is not treated as a historical time series', () => {
    const value = JSON.parse(text(jsonResult(7)));
    value.metadata.resultType = 'snapshot';
    const original = wrap(JSON.stringify(value));
    expect(selectHourlyResult({ result: original, query: '全年' })).toEqual({ result: original });
  });
  test('an explicit last-days instruction may narrow even within an absolute year', () => {
    const planned = planHourlyCall({
      args: { startTime: '2025-01-01T00:00:00Z', endTime: '2025-12-31T23:00:00Z' },
      contract,
      query: '2025年最后3天小时明细',
    });
    expect(planned.plan.action).toBe('PASS');
    expect(planned.args.startTime).toBe('2025-01-01T00:00:00Z');
  });
});
