jest.mock('@langchain/mistralai', () => ({}));

import { logger } from '@lorehelm/data-schemas';
import { invokeGuardedTool, resultBudget, admitToolResult } from '../../src/agents/results';
import { initializeTaskCoverage, taskCoverage } from '../../src/agents/coverage';
import { reportDeliveryError } from '../../src/agents/recovery';
import { setContextUsage } from '../../src/agents/budget';
import { recordResultPolicy, resultDelivery } from '../../src/agents/delivery';
import {
  planHourlyCall,
  resolveSeriesTimeIntent,
  selectHourlyResult,
  seriesRequest,
} from '../../src/agents/timeseries';
import type { MCPToolContract } from '../../src/mcp/types';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

const range = { start: '2026-10-01 01:00:00', end: '2026-10-06 00:00:00' };
const query =
  `对空气质量业务对象 SS9900001，${range.start} 至 ${range.end} 做高值过程研判，按业务系统原始本地时间查询。` +
  '57687作为默认气象依据，本次明确要求额外读取57679作同期对照，不要混合两站记录。另仅比较湘潭市、株洲市同层级对象的同期PM2.5变化。';
const contract: MCPToolContract = {
  name: 'query_hourly',
  inputSchema: {
    type: 'object',
    properties: { startTime: { type: 'string' }, endTime: { type: 'string' } },
  },
  outputSchema: {
    type: 'object',
    properties: { metadata: { type: 'object', properties: { granularity: { const: 'hour' } } } },
  },
};
type Observation = { Time: string; Station: string; PM25: number | null; Temperature: number };
function rows(station: string, count: number, first = range.start): Observation[] {
  const time = Date.parse(first.replace(' ', 'T') + 'Z');
  return Array.from({ length: count }, (_, index) => ({
    Time: new Date(time + index * 3_600_000).toISOString().slice(0, 19).replace('T', ' '),
    Station: station,
    PM25: index % 7 === 0 ? null : index + 1,
    Temperature: station === '57679' ? 10 + index / 10 : 20 + index / 10,
  }));
}
function source(records: Observation[]): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          metadata: { granularity: 'hour', timeField: 'Time', entityFields: ['Station'] },
          records,
        }),
      },
    ],
  };
}
function evidence(result: CallToolResult): Observation[] {
  const part = result.content[0];
  if (part.type !== 'text') throw new Error('Expected admitted text');
  return JSON.parse(JSON.parse(part.text).evidence).records;
}

test('an explicit only-query date range allows partial delivery while a single-day constraint stays strict', () => {
  const args = { startTime: range.start, endTime: range.end };
  const task = { rootTask: query, refinements: [], startedAt: '2026-10-10T01:00:00Z' };
  const timeIntent = resolveSeriesTimeIntent('只查2026-10-01至2026-10-06逐小时变化', task);
  expect(planHourlyCall({ args, contract, query, timeIntent }).plan).toMatchObject({
    action: 'PASS',
    coverage: 'FULL',
  });
  const singleDay = resolveSeriesTimeIntent('只查2026-10-01', task);
  expect(planHourlyCall({ args, contract, query, timeIntent: singleDay }).plan.action).toBe('PASS');
});

test('National Day 120-hour request keeps the complete local-time window and preserves null observations', async () => {
  const args = { startTime: range.start, endTime: range.end, stationId: 'SS9900001' };
  expect(planHourlyCall({ args, contract, query })).toMatchObject({
    args: args,
    plan: {
      action: 'PASS',
      coverage: 'FULL',
      requestedRange: range,
      effectiveRange: range,
    },
  });
  const scope = {};
  seriesRequest(scope).query = query;
  const upstream = rows('SS9900001', 120);
  const invoke = jest.fn(async () => source(upstream));
  const result = await invokeGuardedTool({
    scope,
    toolCallId: 'main',
    key: 'main',
    args,
    contract,
    invoke,
  });
  expect(invoke).toHaveBeenCalledWith(args, expect.any(Function));
  expect(evidence(result)).toEqual(upstream);
  expect(seriesRequest(scope).policies[0]).toMatchObject({
    state: 'FULL',
    coverage: 'FULL',
    timeZone: 'SOURCE_LOCAL_UNSPECIFIED',
    upstreamRecordCount: 120,
    recordCount: 120,
    target: 'SS9900001',
  });
  expect(resultDelivery(scope)).toMatchObject({
    status: 'COMPLETE',
  });
});

test('51 returned meteorology records survive independently for 57687 and 57679 without merging station values', async () => {
  const scope = {};
  seriesRequest(scope).query = query;
  for (const stationCode of ['57687', '57679']) {
    const upstream = rows(stationCode, 51, '2026-10-03 22:00:00');
    const result = await invokeGuardedTool({
      scope,
      key: JSON.stringify(['weather-service', 'weather_hour']),
      toolCallId: stationCode,
      args: { startTime: range.start, endTime: range.end, stationCode },
      invoke: async () => source(upstream),
    });
    expect(evidence(result)).toEqual(upstream);
    expect(new Set(evidence(result).map(({ Station }) => Station))).toEqual(new Set([stationCode]));
  }
  expect(
    seriesRequest(scope).policies.map(({ target, recordCount, coverage }) => ({
      target,
      recordCount,
      coverage,
    })),
  ).toEqual([
    { target: '57687', recordCount: 51, coverage: 'FULL' },
    { target: '57679', recordCount: 51, coverage: 'FULL' },
  ]);
  expect(resultDelivery(scope).windowNotice).toBeUndefined();
});

test('the latest actual observations inside the requested interval survive a trailing data gap without admitting earlier dates', () => {
  const upstream = rows('57687', 51, '2026-09-30 00:00:00');
  const selected = selectHourlyResult({
    result: source(upstream),
    query,
    args: { startTime: range.start, endTime: range.end, stationCode: '57687' },
  });
  expect(selected.selection).toMatchObject({
    action: 'PASS',
    coverage: 'FULL',
    selectedRecordCount: 26,
    effectiveRange: { start: range.start, end: '2026-10-02 02:00:00' },
  });
  expect(evidence(selected.result)).toEqual(upstream.slice(25));
});

test('complete runtime evidence retains verifiable upstream FULL coverage', () => {
  const scope = {};
  initializeTaskCoverage(
    scope,
    '查询长沙市2026-10-01到2026-10-06逐小时AQI趋势',
    'FETCH_REQUIRED',
    'WORKFLOW',
  );
  const admitted = admitToolResult({
    result: source(rows('SS9900001', 120)),
    key: 'city',
    budget: resultBudget(),
    presentation: { query, args: { startTime: range.start, endTime: range.end } },
  });
  recordResultPolicy({
    scope,
    key: 'city',
    toolCallId: 'city-call',
    ...admitted,
    contract,
    rawResult: {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            metadata: {
              entity: { name: '长沙市', level: 'city' },
              metrics: ['AQI'],
              granularity: 'hour',
              timeRange: range,
              recordCount: 120,
              validValueCount: 120,
              coverage: 'FULL',
            },
          }),
        },
      ],
    },
    normalizedResult: undefined,
  });
  const coverage = taskCoverage(scope);
  expect(coverage.status).toBe('FULL');
  expect(coverage.targets[0]).toMatchObject({ status: 'COVERED' });
  expect(coverage.observations?.[0]).toMatchObject({ recordCount: 120, validValueCount: 120 });
});

test('byte estimates do not shrink the returned interval or drop source values', () => {
  const upstream = rows('SS9900001', 120);
  const budget = resultBudget();
  budget.maxResultBytes = 6000;
  const admitted = admitToolResult({
    result: source(upstream),
    key: 'main',
    budget,
    presentation: { query, args: { startTime: range.start, endTime: range.end } },
  });
  expect(admitted.state).toBe('FULL');
  expect(admitted.selection?.selectedRecordCount).toBe(120);
  expect(evidence(admitted.result)).toEqual(upstream);
  expect(Buffer.byteLength(JSON.stringify(admitted.result))).toBeGreaterThan(6000);
});

test('large non-hourly results do not block independent weather station calls', async () => {
  const scope = {};
  seriesRequest(scope).query = query;
  const key = JSON.stringify(['weather-service', 'weather_hour']);
  const blocked = await invokeGuardedTool({
    scope,
    key,
    toolCallId: 'blocked-primary',
    args: { startTime: range.start, endTime: range.end, stationCode: '57687' },
    invoke: async () => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            records: Array.from({ length: 6001 }, (_, index) => ({ raw: index })),
          }),
        },
      ],
    }),
  });
  expect(blocked.isError).not.toBe(true);
  const comparison = rows('57679', 51, '2026-10-03 22:00:00');
  const invoke = jest.fn(async () => source(comparison));
  const admitted = await invokeGuardedTool({
    scope,
    key,
    toolCallId: 'comparison',
    args: { startTime: range.start, endTime: range.end, stationCode: '57679' },
    invoke,
  });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(evidence(admitted)).toEqual(comparison);
  expect(seriesRequest(scope).localReply).toBeUndefined();
  expect(resultDelivery(scope)).toMatchObject({
    status: 'COMPLETE',
  });
});

test('token-counted budgets charge the entire admitted response and policy in token units', async () => {
  const scope = {};
  seriesRequest(scope).query = query;
  const budget = resultBudget(scope);
  const countTokens = (text: string) => Math.ceil(Buffer.byteLength(text) / 4);
  budget.countTokens = countTokens;
  const originalRemaining = budget.remaining;
  const result = await invokeGuardedTool({
    scope,
    key: 'weather',
    args: { startTime: range.start, endTime: range.end, stationCode: '57679' },
    invoke: async () => source(rows('57679', 51, '2026-10-03 22:00:00')),
  });
  expect(budget.remaining).toBe(originalRemaining - countTokens(JSON.stringify(result)));
  expect(budget.consumed).toBe(Buffer.byteLength(JSON.stringify(result)));
});

test('real context exhaustion reports measured usage, while chart validation is a separate partial-output failure', () => {
  const log = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
  try {
    const scope = {};
    const usage = { used: 128400, limit: 128000, unit: 'ESTIMATED_TOKENS' as const };
    setContextUsage(scope, usage);
    const exhausted = reportDeliveryError(
      scope,
      Object.assign(new Error('maximum context length exceeded'), {
        code: 'context_length_exceeded',
      }),
      'MAIN_GENERATION',
      true,
    );
    expect(exhausted).toMatchObject({ status: 'PARTIAL', reason: 'CONTEXT_LIMIT', context: usage });
    expect(exhausted.message).toContain('模型服务反馈');
    const chartScope = {};
    setContextUsage(chartScope, usage);
    const chart = reportDeliveryError(
      chartScope,
      new Error('部分图表未能完成整理。'),
      'MODEL_CHART_VALIDATION',
      true,
    );
    expect(chart).toMatchObject({ status: 'PARTIAL', reason: 'CHART_VALIDATION' });
    expect(chart.context).toBeUndefined();
    expect(chart.message).not.toContain('上下文已达到');
  } finally {
    log.mockRestore();
  }
});
