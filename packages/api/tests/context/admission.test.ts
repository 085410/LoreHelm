jest.mock('@langchain/mistralai', () => ({}));
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { HumanMessage, AIMessage, ToolMessage } from '@librechat/agents/langchain/messages';
import { createTokenCounter } from '@librechat/agents';
import {
  admitToolResult,
  invokeGuardedTool,
  resultBudget,
  TOOL_RESULT_POLICY,
} from '../../src/agents/results';
import {
  normalizeToolResult,
  parseResultJson,
  MAX_RESULT_JSON_BYTES,
} from '../../src/agents/normalization';
import { seriesRequest } from '../../src/agents/timeseries';
import { installInvocationGuard } from '../../src/agents/invocation';
import { mainOutputPlan } from '../../src/agents/delivery';
import type { MCPToolContract } from '../../src/mcp/types';

const contract: MCPToolContract = {
  name: 'opaque_function',
  inputSchema: { type: 'object', properties: {} },
  outputSchema: {
    type: 'object',
    properties: { result: { type: 'string' } },
    required: ['result'],
  },
};
const args = {
  startTime: '2026-09-28 00:00:00',
  endTime: '2026-09-29 00:00:00',
  page: 1,
  rows: 5000,
  stationCode: '57687',
};
function payload(count = 25, oneStation = false) {
  const records = Array.from({ length: count }, (_, i) => ({
    Time: new Date(Date.UTC(2026, 8, 28, oneStation ? i : i % 25))
      .toISOString()
      .slice(0, 16)
      .replace('T', ' '),
    SStation: oneStation ? '57687' : String(57687 + Math.floor(i / 25)),
    Temperature: 25 + i / 100,
    Humidity: 90 - i / 100,
    Wind_Speed: i / 10,
    Wind_Direction: i % 360,
    Rainfall: i % 4,
    Pressure: 993 + i / 100,
    Sun: i / 2,
    Mixlayer: 2000 + i,
    Static_stability: i % 3,
    warning: null,
  }));
  return {
    source: 'fixture',
    beginTime: args.startTime,
    endTime: args.endTime,
    page: 1,
    rows: 5000,
    apiCount: 2425,
    recordCount: count,
    stationFilter: count === 25 ? '57687' : '',
    fields: Object.keys(records[0]),
    records,
  };
}
function wrapped(value = payload()) {
  const text = JSON.stringify(value);
  return CallToolResultSchema.parse({
    content: [{ type: 'text', text }],
    structuredContent: { result: text },
    isError: false,
  });
}
const admission = (result = wrapped()) =>
  admitToolResult({
    result,
    key: 'opaque',
    budget: resultBudget(),
    presentation: { query: '展示逐时数据表格', args, contract },
  });

describe('normalized MCP result admission', () => {
  test('A: admits all 25 actual rows, hourly coverage and both days independently of apiCount', async () => {
    const raw = wrapped();
    const snapshot = structuredClone(raw);
    const scope = {};
    seriesRequest(scope).query = '展示逐时数据表格';
    await invokeGuardedTool({ scope, key: 'opaque', contract, args, invoke: async () => raw });
    expect(seriesRequest(scope).policies[0]).toMatchObject({
      state: 'FULL',
      reasonCode: 'ADMITTED',
      recordCount: 25,
      failed: false,
      granularity: undefined,
      granularitySource: 'TIMESTAMP_OBSERVATION',
      observedMinimumIntervalMs: 3_600_000,
      coverage: 'FULL',
      effectiveRange: { start: args.startTime, end: args.endTime },
      dayGroups: [
        { day: '2026-09-28', pointCount: 24 },
        { day: '2026-09-29', pointCount: 1 },
      ],
    });
    expect(raw).toEqual(snapshot);
    const admitted = admission(raw);
    const block = admitted.result.content[0];
    if (block.type !== 'text') throw new Error('Expected text');
    expect(JSON.parse(JSON.parse(block.text).evidence)).toEqual(payload());
    // The bug fix also passes the original byte limit, independently of the capacity increase.
    expect(admitted.afterBytes + 4096).toBeLessThan(96 * 1024);
  });
  test('B: 2425 records remain complete across all objects', async () => {
    const scope = {};
    seriesRequest(scope).query = '展示全省逐时数据表格';
    await invokeGuardedTool({
      scope,
      key: 'opaque',
      contract,
      args: { ...args, stationCode: '' },
      invoke: async () => wrapped(payload(2425)),
    });
    expect(seriesRequest(scope).policies[0]).toMatchObject({
      state: 'FULL',
      recordCount: 2425,
      failed: false,
      coverage: 'FULL',
    });
    expect(admission(wrapped(payload(2425))).recordCount).toBe(2425);
  });
  test('C: ordinary large text keeps its original representation and text guard', () => {
    const text = '普通说明文字'.repeat(500000 / 6);
    const raw = CallToolResultSchema.parse({
      content: [{ type: 'text', text }],
      structuredContent: { result: text },
    });
    expect(normalizeToolResult(raw)).toBe(raw);
    expect(admission(raw)).toMatchObject({
      state: 'FULL',
      recordCount: undefined,
      selection: undefined,
    });
  });
  test('mirrored JSON costs exactly one payload and leaves raw evidence untouched', () => {
    const raw = wrapped();
    const single = { ...raw, structuredContent: undefined };
    const one = admission(single),
      mirrored = admission(raw);
    expect(mirrored.afterBytes).toBe(one.afterBytes);
    expect(mirrored.selection).toEqual(one.selection);
    expect(mirrored.beforeBytes).toBeGreaterThan(one.beforeBytes);
    expect(raw.structuredContent?.result).toBe(
      raw.content[0].type === 'text' ? raw.content[0].text : '',
    );
  });
  test('wire-format decimals and escaped strings preserve actual rows, coverage and deduplication', async () => {
    const value = payload(25, true);
    value.records.forEach((row) => {
      row.Humidity = 90;
      row.Rainfall = 0;
    });
    const text = JSON.stringify(value)
      .replace(/"Humidity":90/g, '"Humidity":90.0')
      .replace(/"Rainfall":0/g, '"Rainfall":0.0')
      .replace('"apiCount":2425', '"apiCount":2.425e3')
      .replace('"source":"fixture"', '"source":"\\u0066ixture"');
    const raw = CallToolResultSchema.parse({
      content: [{ type: 'text', text }],
      structuredContent: { result: text },
    });
    const snapshot = structuredClone(raw);
    const scope = {};
    seriesRequest(scope).query = '展示逐时数据表格';
    await invokeGuardedTool({ scope, key: 'opaque', contract, args, invoke: async () => raw });
    expect(seriesRequest(scope).policies[0]).toMatchObject({
      state: 'FULL',
      recordCount: 25,
      granularity: undefined,
      granularitySource: 'TIMESTAMP_OBSERVATION',
      observedMinimumIntervalMs: 3_600_000,
      failed: false,
      effectiveRange: { start: args.startTime, end: args.endTime },
      dayGroups: [
        { day: '2026-09-28', pointCount: 24 },
        { day: '2026-09-29', pointCount: 1 },
      ],
    });
    expect(raw).toEqual(snapshot);
    expect(normalizeToolResult(raw).structuredContent).toBeUndefined();
    expect(parseResultJson(text)).toEqual(value);
  });
  test('deduplication fixes the false rejection even with the old limits and a tight context budget', () => {
    const raw = wrapped();
    const budget = resultBudget();
    budget.maxResultBytes = 96 * 1024;
    budget.remaining = 15000;
    expect(Buffer.byteLength(JSON.stringify(raw))).toBeGreaterThan(budget.remaining - 4096);
    const result = admitToolResult({
      result: raw,
      budget,
      key: 'opaque',
      policyReserve: 4096,
      presentation: { query: '逐时数据表格', args, contract },
    });
    expect(result.state).toBe('FULL');
    expect(result.recordCount).toBe(25);
  });
  test('structured-only JSON string is decoded once; conflicting mirrors are retained and guarded', () => {
    const raw = wrapped();
    expect(admission({ ...raw, content: [] }).recordCount).toBe(25);
    const conflicting = { ...raw, structuredContent: { result: JSON.stringify(payload(50)) } };
    expect(normalizeToolResult(conflicting)).toBe(conflicting);
    expect(admission(conflicting).state).toBe('NARROWING_REQUIRED');
    const nested = {
      ...raw,
      content: [],
      structuredContent: { result: JSON.stringify({ result: JSON.stringify(payload()) }) },
    };
    expect(admission(nested).recordCount).toBeUndefined();
  });
  test('object mirrors, reordered keys, wrapper mirrors and non-text blocks remain compatible', () => {
    const raw = wrapped();
    const reordered = JSON.stringify(
      Object.fromEntries(Object.entries(payload()).reverse()),
      null,
      2,
    );
    expect(
      normalizeToolResult({ ...raw, content: [{ type: 'text', text: reordered }] })
        .structuredContent,
    ).toBeUndefined();
    expect(
      admission({
        ...raw,
        content: [{ type: 'text', text: JSON.stringify(raw.structuredContent) }],
      }).recordCount,
    ).toBe(25);
    expect(admission({ ...raw, structuredContent: payload() }).recordCount).toBe(25);
    const mixed = CallToolResultSchema.parse({
      ...raw,
      content: [...raw.content, { type: 'image', data: 'YWJj', mimeType: 'image/png' }],
    });
    const normalized = normalizeToolResult(mixed);
    expect(normalized.structuredContent).toBeUndefined();
    expect(normalized.content[1]).toEqual(mixed.content[1]);
  });
  test.each([
    'not json',
    '{broken',
    '"{\\"value\\":1}"',
    '{"value":9007199254740993}',
    '{"value":0.10000000000000001}',
    '{"value":1e-9999}',
    '{"value":-0.0}',
    '{"a":1,"a":2}',
    '{"a":1,"\\u0061":2}',
    '['.repeat(65) + '0' + ']'.repeat(65),
  ])('unsafe or non-container text is unchanged: %s', (text) => {
    expect(parseResultJson(text)).toBeUndefined();
  });
  test('decoding and transport hard limits remain bounded', () => {
    expect(parseResultJson('{"text":"' + 'x'.repeat(MAX_RESULT_JSON_BYTES) + '"}')).toBeUndefined();
    const raw = wrapped();
    raw.content = [{ type: 'text', text: 'x'.repeat(MAX_RESULT_JSON_BYTES) }];
    expect(admission(raw).state).toBe('REJECTED_TOO_LARGE');
  });
  test('fields metadata, advertised totals and declared recordCount cannot change actual row count', () => {
    const value = {
      ...payload(),
      apiCount: 999999,
      recordCount: 999999,
      fields: [{ name: 'Time' }, { name: 'Temperature' }],
    };
    const response = admitToolResult({
      result: { content: [{ type: 'text', text: JSON.stringify(value) }] },
      key: 'opaque',
      budget: resultBudget(),
    });
    expect(response.recordCount).toBe(25);
  });
  test('cadence inference rejects daily, subhourly and snapshots', () => {
    for (const interval of [24, 0.5]) {
      const value = payload();
      value.records.forEach((row, i) => {
        row.Time = new Date(Date.UTC(2026, 8, 1) + i * interval * 3600000).toISOString();
      });
      expect(admission(wrapped(value)).selection).toBeUndefined();
    }
    const raw = wrapped({ ...payload(), granularity: 'day' } as ReturnType<typeof payload>);
    expect(admission(raw).selection).toBeUndefined();
  });
  test.each([300, 400, 1000])(
    '%i actual hourly table records are retained without a 72-point truncation',
    (count) => {
      const raw = wrapped(payload(count, true));
      const response = admission(raw);
      expect(response.state).toBe('FULL');
      expect(response.selection).toMatchObject({
        selectedRecordCount: count,
        recordCount: count,
        coverage: 'FULL',
      });
    },
  );
  test('runtime token estimates never replace the complete admitted tool evidence', async () => {
    const tokenCounter = await createTokenCounter('o200k_base');
    const scope = {};
    seriesRequest(scope).query = '查看400条小时数据表格';
    const context: Parameters<typeof installInvocationGuard>[0] = {
      tokenCounter,
      getToolsForBinding: () => [],
      instructions: '按真实数据回答。',
      clientOptions: { maxTokens: 27648 },
    };
    installInvocationGuard(context, 131072, scope);
    context.getToolsForBinding();
    const result = context.pruneMessages!({
      messages: [new HumanMessage('查看400条小时数据表格')],
    });
    expect(result.prePruneContextTokens).toBeLessThan(
      Buffer.byteLength(JSON.stringify(result.context)),
    );
    const raw = wrapped(payload(400, true));
    const response = await invokeGuardedTool({
      scope,
      key: 'opaque',
      toolCallId: 'rows',
      args,
      contract,
      invoke: async () => raw,
    });
    expect(seriesRequest(scope).policies[0]).toMatchObject({ state: 'FULL', recordCount: 400 });
    const toolText = response.content
      .flatMap((part) => (part.type === 'text' ? [part.text] : []))
      .join('\n');
    const nextInvocation = context.pruneMessages!({
      messages: [
        new HumanMessage('查看400条小时数据表格'),
        new AIMessage({ content: '', tool_calls: [{ id: 'rows', name: 'opaque', args }] }),
        new ToolMessage({ tool_call_id: 'rows', content: toolText }),
      ],
    });
    expect(nextInvocation.context.find((message) => message.getType() === 'tool')?.content).toBe(
      toolText,
    );
    expect(nextInvocation.remainingContextTokens).toBeGreaterThan(0);
    resultBudget(scope).remaining = 1;
    const exhausted = admitToolResult({ result: raw, budget: resultBudget(scope), key: 'second' });
    const unconstrained = admitToolResult({
      result: raw,
      budget: resultBudget(),
      key: 'reference',
    });
    expect(exhausted.state).toBe('COMPACTED');
    expect(exhausted.result.isError).not.toBe(true);
    expect(unconstrained.state).toBe('COMPACTED');
    expect(nextInvocation.context.find((message) => message.getType() === 'tool')?.content).toBe(
      toolText,
    );
    expect(exhausted.recordCount).toBe(unconstrained.recordCount);
  });
  test('a recent window admits all 1200 returned rows without a point quota', () => {
    const result = admitToolResult({
      result: wrapped(payload(1200, true)),
      budget: resultBudget(),
      key: 'opaque',
      presentation: { query: '最近50天小时表格' },
    });
    expect(result.state).toBe('FULL');
    expect(result.selection).toMatchObject({
      recordCount: 1200,
      selectedRecordCount: 1200,
      maxDays: 50,
    });
  });
});

test('output uses explicit/provider declarations and never guesses from a context fraction', () => {
  const input = { query: '完整小时表格', recordCount: 400, contextLimit: 131072 };
  expect(mainOutputPlan(input)).toMatchObject({ desired: 99999, limitedBy: ['PROVIDER_DEFAULT'] });
  expect(mainOutputPlan(input).maxTokens).toBeUndefined();
  expect(mainOutputPlan({ ...input, providerMax: 16384 }).maxTokens).toBe(16384);
  expect(mainOutputPlan({ ...input, configured: 8192 }).maxTokens).toBe(8192);
  expect(mainOutputPlan({ ...input, contextLimit: 32768 }).maxTokens).toBeUndefined();
});
