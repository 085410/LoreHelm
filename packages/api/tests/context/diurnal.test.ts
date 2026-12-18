jest.mock('@langchain/mistralai', () => ({}));
import { AIMessageChunk } from '@librechat/agents/langchain/messages';
import type { MessageDeltaEvent, EventHandler } from '@librechat/agents';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { skillEvidence } from '../../src/sandbox/evidence';
import { invokeGuardedTool } from '../../src/agents/results';
import {
  selectHourlyResult,
  seriesRequest,
  resolveSeriesPresentationQuery,
} from '../../src/agents/timeseries';
import { requestsDiurnalAverage } from '../../src/agents/presentation';
import { resultPolicyInstruction } from '../../src/agents/delivery';
import { finalizeDelivery } from '../../src/agents/finalization';
import { guardOutputHandlers, recoverOutput } from '../../src/agents/output';
import { executionTrace, startExecutionTrace } from '../../src/agents/audit';
import {
  requestedStatistics,
  upstreamStatistics,
  missingStatistics,
} from '../../src/agents/statistics';

beforeEach(() => {
  jest.replaceProperty(process, 'env', {
    ...process.env,
    LOREHELM_REQUIRE_UPSTREAM_STATISTICS: 'true',
  });
});
afterEach(() => jest.restoreAllMocks());

const query = '绘制2026年1月NO₂平均日变化曲线，说明与交通高峰的关系';
const rows = Array.from({ length: 744 }, (_, index) => ({
  timestamp: `2026-01-${String(Math.floor(index / 24) + 1).padStart(2, '0')} ${String(index % 24).padStart(2, '0')}:00:00`,
  city: '合成城市',
  NO2: index % 53,
  'PM2.5': index,
  CO: index,
}));
const wrap = (records: object[], metadata: object = {}): CallToolResult => ({
  content: [
    {
      type: 'text',
      text: JSON.stringify({
        metadata: {
          granularity: 'hour',
          timeField: 'timestamp',
          entityFields: ['city'],
          metricFields: ['NO2', 'PM2.5', 'CO'],
          units: { NO2: 'μg/m³' },
          ...metadata,
        },
        records,
      }),
    },
  ],
});
const means = () =>
  wrap(
    Array.from({ length: 24 }, (_, hour) => ({
      hour,
      NO2: hour <= 1 ? [0, null][hour] : 30 + hour / 10,
      sampleCount: hour === 1 ? 0 : 31,
    })),
    {
      aggregation: { operation: 'mean', groupBy: 'hourOfDay', hourField: 'hour' },
      sourceRange: { start: '2026-01-01 00:00:00', end: '2026-01-31 23:00:00' },
      timeZone: 'Asia/Shanghai',
    },
  );
const textOf = (parts: readonly { type: string; text?: unknown }[]) =>
  parts.flatMap((p) => (p.type === 'text' && typeof p.text === 'string' ? [p.text] : [])).join('');
async function prepare(q = query, source = wrap(rows)) {
  const scope = {};
  startExecutionTrace(scope, { requestId: 'upstream-statistics-test', messageId: 'answer' });
  seriesRequest(scope).query = q;
  const admitted = await invokeGuardedTool({
    scope,
    key: 'fixture-source',
    toolCallId: 'source-call',
    args: {},
    invoke: async () => source,
  });
  return { scope, admitted };
}

test.each([
  ['绘制月平均日变化曲线', true],
  ['绘制逐小时NO₂平均浓度的日变化折线图', true],
  ['plot the average diurnal profile', true],
  ['按同小时跨月平均绘图', true],
  ['绘制整月连续小时趋势', false],
  ['按自然日分别绘制小时对比图', false],
  ['不要平均日变化，只画原始连续小时趋势', false],
])('diurnal intent remains distinct: %s', (q, expected) =>
  expect(requestsDiurnalAverage(q)).toBe(expected),
);

test('744 raw records are preserved without deriving means or substituting a continuous chart', async () => {
  const source = wrap(rows),
    before = JSON.stringify(source);
  const selected = selectHourlyResult({ result: source, query });
  expect(JSON.stringify(source)).toBe(before);
  expect(selected.selection).not.toHaveProperty('diurnal');
  expect(selected.charts).toEqual([]);
  const { scope, admitted } = await prepare();
  expect(JSON.stringify(admitted)).toContain('timestamp');
  expect(JSON.stringify(admitted)).toContain('upstreamRawEvidence');
  expect(JSON.stringify(admitted)).not.toContain('SOURCE_HOUR_ARITHMETIC_MEAN');
  const result = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: '均值40.0，最高在23时。```ratechart\n{}\n```' }],
    finishReason: 'stop',
  });
  expect(textOf(result.completion)).toContain('目前还缺少');
  expect(textOf(result.completion)).not.toMatch(/MCP|上游|模型或后端/);
  expect(textOf(result.completion)).not.toContain('40.0');
  expect(textOf(result.completion)).not.toContain('```ratechart');
  expect(result.failure?.diagnostics?.code).toBe('UPSTREAM_STATISTICS_MISSING');
  expect(result.delivery.status).not.toBe('COMPLETE');
  expect(seriesRequest(scope).policies[0].dataStatus).toBe('SUCCESS_WITH_DATA');
  expect(
    executionTrace(scope)?.events.find((event) => event.title === '统计结果整理')?.facts,
  ).toContainEqual({ key: 'backendComputed', value: false });
});

test.each(['均值', '方差', '标准差', '比值', '差值', '合计', '中位数'])(
  'raw data never enables local %s',
  async (statistic) => {
    const { scope } = await prepare(`计算NO2${statistic}`, wrap(rows));
    const final = finalizeDelivery({
      scope,
      parts: [{ type: 'text', text: `${statistic}为999.9。` }],
      finishReason: 'stop',
    });
    expect(textOf(final.completion)).not.toContain('999.9');
    expect(final.failure?.diagnostics?.code).toBe('UPSTREAM_STATISTICS_MISSING');
  },
);

test('declared upstream diurnal means are projected exactly, including zero and explicit missing slots, without extrema calculation', async () => {
  const source = means();
  const { scope } = await prepare(query, source);
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: '具体成因仍需气象与排放证据。' }],
    finishReason: 'stop',
  });
  const text = textOf(final.completion);
  const chart = JSON.parse(/```ratechart\n([^`]+)\n```/.exec(text)![1]);
  expect(chart.series).toEqual([
    {
      name: 'NO2',
      data: Array.from({ length: 24 }, (_, hour) => (hour <= 1 ? [0, null][hour] : 30 + hour / 10)),
    },
  ]);
  expect(text).toContain('统计结果');
  expect(text).toContain('具体成因仍需气象与排放证据。');
  expect(text).not.toContain('[object Object]');
  expect(text).toContain('Asia/Shanghai');
  expect(text).toContain('2026-01-31 23:00:00');
  expect(text).not.toContain('CO');
  expect(text).not.toContain('PM2.5');
  expect(text).not.toContain('最高同小时均值');
  expect(final.delivery.status).toBe('COMPLETE');
});

test.each([
  { aggregation: 'mean' },
  { aggregation: { operation: 'mean', groupBy: 'date' } },
  { aggregation: { operation: 'sum', groupBy: 'hourOfDay' } },
])('ambiguous or wrong aggregation metadata cannot establish a diurnal mean: %j', (metadata) => {
  expect(upstreamStatistics(wrap(rows.slice(0, 24), metadata), query).confirmed).toEqual([]);
});

test('numeric average without a scope or an unrelated metric never proves a requested result', () => {
  expect(
    upstreamStatistics(
      { content: [{ type: 'text', text: JSON.stringify({ mean: 40 }) }] },
      '返回NO2平均浓度',
    ).confirmed,
  ).toEqual([]);
  expect(
    upstreamStatistics(
      wrap([{ hour: 0, CO: 42 }], {
        metricFields: ['CO'],
        aggregation: { operation: 'mean', groupBy: 'hourOfDay' },
      }),
      query,
    ).confirmed,
  ).toEqual([]);
});

test('source-provided scalar statistics are retained exactly, without deriving other requested statistics', async () => {
  const source: CallToolResult = {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          records: [{ metric: 'NO2', mean: 39.32258064516129, variance: 0 }],
        }),
      },
    ],
  };
  const { scope } = await prepare('返回NO2均值、方差及比值', source);
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: '比值为2.16。' }],
    finishReason: 'stop',
  });
  const text = textOf(final.completion);
  expect(text).toContain('39.32258064516129');
  expect(text).toContain('| variance | metric: NO2 | 0 |');
  expect(text).not.toContain('2.16');
  expect(text).toContain('比值');
  expect(final.delivery.status).toBe('PARTIAL');
});

test('a later authorized source can supply missing statistics without sticky failure or automatic replay', async () => {
  const { scope } = await prepare();
  expect(seriesRequest(scope).policies).toHaveLength(1);
  const invoke = jest.fn(async () => means());
  await invokeGuardedTool({
    scope,
    key: 'fixture-aggregate-source',
    toolCallId: 'stats-call',
    args: {},
    invoke,
  });
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: '具体成因仍需补充证据。' }],
    finishReason: 'stop',
  });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(final.delivery.status).toBe('COMPLETE');
  expect(final.failure).toBeUndefined();
  expect(
    missingStatistics(
      seriesRequest(scope).policies.flatMap((p) => (p.statistics ? [p.statistics] : [])),
    ),
  ).toEqual([]);
});

test('stream chunks, final response and fallback recovery expose the same missing-statistics notice, with no model math', async () => {
  const { scope } = await prepare();
  const raw = '### 计算结果\n\n均值是999，峰值在23时。';
  let visible = '';
  const handler: EventHandler = {
    handle(_event, data) {
      visible += textOf((data as MessageDeltaEvent).delta?.content ?? []);
    },
  };
  const handlers = guardOutputHandlers({ on_message_delta: handler }, scope)!;
  for (const character of raw)
    await handlers.on_message_delta!.handle('on_message_delta', {
      id: 'answer',
      delta: { content: [{ type: 'text', text: character }] },
    });
  expect(visible).toBe('');
  await handlers.on_chat_model_end!.handle('on_chat_model_end', {
    output: new AIMessageChunk({ content: raw, response_metadata: { finish_reason: 'stop' } }),
  });
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: raw }],
    finishReason: 'stop',
  });
  expect(textOf(final.completion)).toBe(visible);
  expect(textOf(recoverOutput([{ type: 'text', text: raw }], scope))).toBe(visible);
  expect(visible).not.toContain('999');
  expect(seriesRequest(scope).charts.size).toBe(0);
});

test('source statistics never license additional model calculations or unsupported peak conclusions', async () => {
  const { scope } = await prepare(query + '并指出峰值时段', means());
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: '最高值在23时，峰谷差99。' }],
    finishReason: 'stop',
  });
  expect(final.delivery.status).toBe('PARTIAL');
  expect(textOf(final.completion)).toContain('统计结果');
  expect(textOf(final.completion)).not.toContain('峰谷差99');
  expect(textOf(final.completion)).toContain('峰谷结果');
});

test('source-only delivery withholds model-generated numbers without misreporting a service failure', async () => {
  const { scope } = await prepare(query, means());
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: '平均为999。' }],
    finishReason: 'stop',
  });
  expect(final.delivery.status).toBe('COMPLETE');
  expect(final.failure).toBeUndefined();
  expect(textOf(final.completion)).toContain('统计结果');
  expect(textOf(final.completion)).not.toContain('999');
});

test('statistics evidence and failure remain request-scoped across concurrent conversations', async () => {
  const missing = await prepare(),
    supplied = await prepare(query, means());
  expect(
    finalizeDelivery({
      scope: missing.scope,
      parts: [{ type: 'text', text: '均值999' }],
      finishReason: 'stop',
    }).delivery.status,
  ).not.toBe('COMPLETE');
  expect(
    finalizeDelivery({
      scope: supplied.scope,
      parts: [{ type: 'text', text: '具体原因需要更多证据。' }],
      finishReason: 'stop',
    }).delivery.status,
  ).toBe('COMPLETE');
});

test('plain knowledge explanations without MCP still complete normally', () => {
  const scope = {};
  seriesRequest(scope).query = '解释什么是方差';
  const answer = '方差衡量离散程度。这里只是在解释概念，并没有查询或计算业务数据。';
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: answer }],
    finishReason: 'stop',
  });
  expect(textOf(final.completion)).toBe(answer);
  expect(final.delivery.status).toBe('COMPLETE');
});

test('ordinary continuous hourly and daily charts retain original values', () => {
  const continuous = selectHourlyResult({
    result: wrap(rows),
    query: '绘制NO2整月连续小时趋势，与交通高峰的关系',
  });
  expect(continuous.charts).toHaveLength(1);
  expect(continuous.charts![0].type === 'line' && continuous.charts![0].series[0].data).toEqual(
    rows.map((row) => row.NO2),
  );
  expect(
    selectHourlyResult({ result: wrap(rows), query: 'NO2按自然日分别绘制小时对比图' }).charts,
  ).toHaveLength(31);
});

test('continuation retains requested statistics, explicit raw-trend correction replaces them', () => {
  const task = { rootTask: query, refinements: [], startedAt: '2026-10-19T00:00:00Z' };
  expect(requestsDiurnalAverage(resolveSeriesPresentationQuery('继续', task))).toBe(true);
  expect(requestsDiurnalAverage(resolveSeriesPresentationQuery('改成原始连续小时趋势', task))).toBe(
    false,
  );
  expect(requestedStatistics('不要均值，只画原始记录')).toEqual([]);
});

test('the current model policy has no exception permitting backend averages', async () => {
  const { scope } = await prepare();
  const policy = resultPolicyInstruction(scope, new Set(['source-call']))!;
  expect(policy).toContain('UPSTREAM_STATISTICS_ONLY');
  expect(policy).not.toContain('arithmetic means are allowed');
  expect(policy).not.toContain('backend owns the 24 source-hour means');
});

test('a generic standard definition does not become a business calculation request', () => {
  expect(requestedStatistics('说明NO2日平均与年平均限值口径')).toEqual([]);
});

test('source declared date plus hour grouping is not a cross-date average', () => {
  const source = means();
  const payload = JSON.parse(source.content[0].type === 'text' ? source.content[0].text : '{}');
  payload.metadata.aggregation.groupBy = ['date', 'hourOfDay'];
  expect(
    upstreamStatistics({ content: [{ type: 'text', text: JSON.stringify(payload) }] }, query)
      .confirmed,
  ).not.toContain('DIURNAL_MEAN');
});

test('partial metric evidence cannot complete every requested metric', () => {
  const raw = upstreamStatistics(wrap(rows), '返回NO2和PM2.5均值');
  const supplied = upstreamStatistics(
    {
      content: [{ type: 'text', text: JSON.stringify({ records: [{ metric: 'NO2', mean: 30 }] }) }],
    },
    '返回NO2和PM2.5均值',
  );
  expect(missingStatistics([raw, supplied])).toContain('MEAN');
});

test('qualitative conditional mechanisms, headings and named formulas do not create statistical failures', async () => {
  const { scope } = await prepare(query, means());
  const answer =
    '### 机制解读\n\n若出现双峰，可能与交通排放和扩散条件有关，具体成因需要额外证据。\n\nNO₂ 属于观测指标，仍需结合排放资料核对。';
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: answer }],
    finishReason: 'stop',
  });
  expect(final.delivery.status).toBe('COMPLETE');
  expect(textOf(final.completion)).toContain('若出现双峰');
  expect(textOf(final.completion)).toContain('NO₂ 属于观测指标');
});

test('a zero-call response cannot invent a requested business mean from history', () => {
  const scope = {};
  seriesRequest(scope).query = '返回NO2月平均值';
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: '均值为999。' }],
    finishReason: 'stop',
  });
  expect(textOf(final.completion)).not.toContain('999');
  expect(final.failure?.diagnostics?.code).toBe('STATISTICS_NOT_QUERIED');
});

test('metric selection does not mistake CO for the word concentration', () => {
  const evidence = upstreamStatistics(means(), 'plot average diurnal NO2 concentration');
  expect(evidence.requestedMetrics).toEqual(['no2']);
  expect(evidence.facts.every((fact) => fact.label === 'NO2')).toBe(true);
});

test('other explicitly requested derivations never fall back to model arithmetic', async () => {
  const { scope } = await prepare('计算NO2的变异系数', wrap(rows));
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: '变异系数等于99.9。' }],
    finishReason: 'stop',
  });
  expect(textOf(final.completion)).not.toContain('99.9');
  expect(final.failure?.diagnostics?.code).toBe('UPSTREAM_STATISTICS_MISSING');
});

test('numeric statistical headings cannot bypass source-only delivery', async () => {
  const { scope } = await prepare(query, means());
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: '### 最高均值 999.0\n\n具体成因仍需额外证据。' }],
    finishReason: 'stop',
  });
  expect(textOf(final.completion)).not.toContain('999.0');
  expect(final.delivery.status).toBe('COMPLETE');
  expect(final.failure).toBeUndefined();
});

test('requested raw hourly trends survive a missing upstream peak statistic with matching fallback content', async () => {
  const { scope } = await prepare('绘制NO2原始连续小时趋势，指出峰值时段', wrap(rows));
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: '峰值在23时，浓度999。' }],
    finishReason: 'stop',
  });
  const text = textOf(final.completion);
  const chart = JSON.parse(/```ratechart\n([^`]+)\n```/.exec(text)![1]);
  expect(chart.series[0].data).toEqual(rows.map((row) => row.NO2));
  expect(text).not.toContain('浓度999');
  expect(text).toContain('不是统计结果');
  expect(final.delivery.status).toBe('PARTIAL');
  expect(textOf(recoverOutput([{ type: 'text', text: '峰值999' }], scope))).toBe(text);
});

test('a peak value alone does not prove the requested peak time', () => {
  const evidence = upstreamStatistics(
    {
      content: [
        { type: 'text', text: JSON.stringify({ records: [{ metric: 'NO2', peak: 39.3 }] }) },
      ],
    },
    '返回NO2峰值时段',
  );
  expect(evidence.confirmed).not.toContain('EXTREMA');
});

test('statistical requests do not forward raw business rows to local Skill executors for recomputation', async () => {
  const { scope } = await prepare();
  const evidence = skillEvidence(scope).map((file) =>
    JSON.parse(Buffer.from(file.bytes, 'base64').toString('utf8')),
  );
  expect(evidence).toHaveLength(1);
  expect(JSON.stringify(evidence)).toContain('upstreamStatistics');
  expect(JSON.stringify(evidence)).not.toContain('timestamp');
  const normal = await prepare('展示NO2原始小时明细', wrap(rows));
  expect(
    JSON.stringify(
      skillEvidence(normal.scope).map((file) =>
        JSON.parse(Buffer.from(file.bytes, 'base64').toString('utf8')),
      ),
    ),
  ).toContain('timestamp');
});

test('source-only diurnal statistics respect a table-only request without adding a chart', async () => {
  const { scope } = await prepare('展示NO2同小时跨月平均，用表格，不画图', means());
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: '具体口径以上游为准。' }],
    finishReason: 'stop',
  });
  expect(textOf(final.completion)).not.toContain('```ratechart');
  expect(textOf(final.completion)).toContain('| NO2 |');
  expect(final.delivery.status).toBe('COMPLETE');
});
