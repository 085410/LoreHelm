jest.mock('@langchain/mistralai', () => ({}));

import { createContentAggregator } from '@librechat/agents';
import { AIMessageChunk } from '@librechat/agents/langchain/messages';
import type { EventHandler, MessageDeltaEvent } from '@librechat/agents';
import type { RateChartSpec } from '@lorehelm/data-provider';
import {
  inspectRateChartSpec,
  readClientDeliveryError,
  WIND_DIRECTIONS,
} from '@lorehelm/data-provider';
import {
  ChartOutputBuffer,
  guardOutputHandlers,
  INCOMPLETE_OUTPUT_NOTICE,
} from '../../src/agents/output';
import { finalizeDelivery } from '../../src/agents/finalization';
import { appendDiagnosticContext } from '../../../data-schemas/src/config/diagnosticContext';

const valid: RateChartSpec = {
  type: 'line',
  title: '实测AQI',
  xAxis: { name: '日期', data: ['2026-10-01', '2026-10-02'] },
  yAxis: { name: 'AQI', unit: '' },
  series: [{ name: 'AQI', data: [64, null] }],
};
const marker = String.fromCharCode(96).repeat(3);
const block = (spec: object | string) =>
  marker +
  'ratechart\n' +
  (typeof spec === 'string' ? spec : JSON.stringify(spec)) +
  '\n' +
  marker +
  '\n';
const textOf = (parts: readonly { type: string; text?: unknown }[]) =>
  parts
    .flatMap((part) => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : []))
    .join('');

test('a streamed wind rose survives chunk boundaries and final chart delivery unchanged', () => {
  const wind: RateChartSpec = {
    type: 'windRose',
    title: '风向频数',
    directions: [...WIND_DIRECTIONS],
    unit: '次',
    series: [{ name: '观测', data: [2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 4] }],
  };
  const wire = block(wind);
  const buffer = new ChartOutputBuffer();
  let output = '';
  for (let i = 0; i < wire.length; i += 11) output += buffer.push(wire.slice(i, i + 11));
  output += buffer.push('', true);
  expect(output).toContain(JSON.stringify(wind));
  expect(buffer.counts).toMatchObject({ valid: 1, invalid: 0 });
  const final = finalizeDelivery({
    scope: {},
    parts: [{ type: 'text', text: output }],
    finishReason: 'stop',
  });
  expect(textOf(final.completion)).toContain(JSON.stringify(wind));
  expect(final.failure).toBeUndefined();
});

test.each([
  ['missing unit', { ...valid, yAxis: { name: 'AQI' } }, 'INVALID_FIELD', 'yAxis.unit'],
  [
    'numeric string',
    { ...valid, series: [{ name: 'AQI', data: ['64', null] }] },
    'INVALID_FIELD',
    'series.0.data.0',
  ],
  [
    'length mismatch',
    { ...valid, series: [{ name: 'AQI', data: [64] }] },
    'LENGTH_MISMATCH',
    'series.0.data',
  ],
  ['extra display option', { ...valid, legend: { show: true } }, 'UNSUPPORTED_FIELD', 'chart'],
  [
    'extra series field',
    { ...valid, series: [{ ...valid.series[0], unexpectedField: true }] },
    'UNSUPPORTED_FIELD',
    'series.0',
  ],
  [
    'malicious series field',
    JSON.parse(
      JSON.stringify(valid).replace(
        '"name":"AQI","data"',
        '"__proto__":{"polluted":true},"name":"AQI","data"',
      ),
    ),
    'UNSUPPORTED_FIELD',
    'series.0',
  ],
  ['unsupported type', { ...valid, type: 'radar3D' }, 'UNSUPPORTED_TYPE', 'type'],
] as const)(
  '%s produces a precise bounded diagnostic without changing data',
  (_name, spec, code, path) => {
    const input = JSON.stringify(spec);
    const result = inspectRateChartSpec(input);
    expect(result.spec).toBeNull();
    expect(result.issues).toContainEqual(expect.objectContaining({ code, path }));
    expect(JSON.stringify(spec)).toBe(input);
  },
);

test('JSON syntax and size failures remain distinct from schema fields', () => {
  expect(inspectRateChartSpec('{"type":"line",}').issues[0].code).toBe('INVALID_JSON');
  const buffer = new ChartOutputBuffer();
  buffer.push(block(JSON.stringify(valid) + ' '.repeat(1024 * 1024)), true);
  expect(buffer.issues).toEqual([expect.objectContaining({ code: 'SIZE_LIMIT', chartIndex: 1 })]);
  expect(buffer.counts.invalid).toBe(1);
});

test('a model chart with trailing commas emits strict JSON and preserves literal text and nulls', () => {
  const spec = { ...valid, title: 'AQI 字符 ,} 与 ,]' };
  const wireSpec = JSON.stringify(spec).replace('[64,null]', '[64.0,null]');
  const source = wireSpec.replace('[64.0,null]', '[64.0,null,]').replace(/}$/, ',}');
  const result = finalizeDelivery({
    scope: {},
    parts: [{ type: 'text', text: '先看日趋势。📈\n\n' + block(source) + '\n这是后续解读。' }],
    finishReason: 'stop',
  });
  expect(textOf(result.completion)).toBe(
    '先看日趋势。📈\n\n' + block(wireSpec) + '\n这是后续解读。',
  );
  expect(result.delivery.charts).toMatchObject({ valid: 1, invalid: 0, incomplete: 0 });
  expect(result.failure).toBeUndefined();
});

test('complete chart data without a closing Markdown fence is still delivered', () => {
  const result = finalizeDelivery({
    scope: {},
    parts: [{ type: 'text', text: marker + 'RATECHART\n' + JSON.stringify(valid) }],
    finishReason: 'stop',
  });
  expect(textOf(result.completion)).toBe(block(valid));
  expect(result.delivery.charts).toMatchObject({ valid: 1, incomplete: 0 });
  expect(result.failure).toBeUndefined();
});

test('a missing array bracket cannot be repaired by guessing chart values', () => {
  const result = finalizeDelivery({
    scope: {},
    parts: [{ type: 'text', text: block(valid) + block('{"series":[64,null}') + '正文。' }],
    finishReason: 'stop',
  });
  expect(textOf(result.completion)).toBe(block(valid) + '正文。');
  expect(result.failure?.diagnostics?.chartIssues).toMatchObject([
    { code: 'INVALID_JSON', chartIndex: 2 },
  ]);
});

test('an unclosed invalid chart does not swallow a later valid chart', () => {
  const result = finalizeDelivery({
    scope: {},
    parts: [
      { type: 'text', text: marker + 'ratechart\n{"series":[64\n' + block(valid) + '解读。' },
    ],
    finishReason: 'stop',
  });
  expect(textOf(result.completion)).toBe(block(valid) + '解读。');
  expect(result.delivery.charts).toMatchObject({ valid: 1, invalid: 0, incomplete: 1 });
  expect(result.failure?.diagnostics?.chartIssues).toMatchObject([
    { code: 'INCOMPLETE_BLOCK', chartIndex: 1 },
  ]);
});

test.each([1, 6, 13, 40, 95, 150])(
  'a real chart split at text offset %i is reconstructed losslessly',
  (cut) => {
    const chart = block(valid);
    const result = finalizeDelivery({
      scope: {},
      parts: [
        { type: 'text', text: chart.slice(0, cut) },
        { type: 'text', text: chart.slice(cut) },
      ],
      finishReason: 'stop',
    });
    expect(textOf(result.completion)).toBe(chart);
    expect(result.delivery.charts).toMatchObject({ valid: 1, invalid: 0, incomplete: 0 });
    expect(result.delivery.status).toBe('COMPLETE');
    expect(result.failure).toBeUndefined();
  },
);

test('separate complete charts without trailing newlines preserve both closing fences', () => {
  const chart = block(valid).trimEnd();
  const result = finalizeDelivery({
    scope: {},
    parts: [
      { type: 'text', text: chart },
      { type: 'text', text: chart },
    ],
    finishReason: 'stop',
  });
  expect(result.delivery.charts).toMatchObject({ valid: 2, invalid: 0, incomplete: 0 });
  expect(result.failure).toBeUndefined();
});

test('a text fence cannot consume content across a tool-call boundary', () => {
  const source = block(valid);
  const cut = source.indexOf('"series"');
  const tool = { type: 'tool_call', tool_call: { id: 'query-1', name: 'query' } };
  const result = finalizeDelivery({
    scope: {},
    parts: [
      { type: 'text', text: source.slice(0, cut) },
      tool,
      { type: 'text', text: source.slice(cut) },
    ],
    finishReason: 'stop',
  });
  expect(result.completion).toContainEqual(tool);
  expect(result.delivery.charts.valid).toBe(0);
  expect(result.failure?.reason).toBe('CHART_VALIDATION');
});

test('SDK tool rounds do not contaminate a successful final answer with intermediate chart failures', async () => {
  const scope = {};
  const { aggregateContent, contentParts } = createContentAggregator();
  const wire: string[] = [];
  const handler: EventHandler = {
    handle(eventName, event) {
      const delta = event as MessageDeltaEvent;
      aggregateContent({ event: eventName, data: event } as Parameters<typeof aggregateContent>[0]);
      for (const part of delta.delta.content ?? [])
        if (part.type === 'text' && typeof part.text === 'string') wire.push(part.text);
    },
  };
  const handlers = guardOutputHandlers({ on_message_delta: handler }, scope)!;
  const step = (id: string, index: number) =>
    aggregateContent({
      event: 'on_run_step',
      data: {
        id,
        index,
        type: 'message_creation',
        stepDetails: { type: 'message_creation', message_creation: { message_id: 'same-answer' } },
      },
    });
  step('intermediate', 0);
  await handlers.on_message_delta.handle('on_message_delta', {
    id: 'intermediate',
    delta: { content: [{ type: 'text', text: block({ type: 'line' }) }] },
  });
  await handlers.on_chat_model_end.handle('on_chat_model_end', {
    output: new AIMessageChunk({
      content: '',
      tool_calls: [{ id: 'query-1', name: 'query', args: {} }],
      response_metadata: { finish_reason: 'tool_calls' },
    }),
  });
  const answer = '最终分析已经完成。\n' + block(valid);
  step('final', 1);
  await handlers.on_message_delta.handle('on_message_delta', {
    id: 'final',
    delta: { content: [{ type: 'text', text: answer }] },
  });
  await handlers.on_chat_model_end.handle('on_chat_model_end', {
    output: new AIMessageChunk({ content: answer, response_metadata: { finish_reason: 'stop' } }),
  });
  const result = finalizeDelivery({ scope, parts: contentParts, finishReason: 'stop' });
  expect(result.failure).toBeUndefined();
  expect(result.delivery.status).toBe('COMPLETE');
  expect(result.delivery.charts).toMatchObject({ valid: 1, invalid: 0, incomplete: 0 });
  expect(textOf(result.completion)).toBe(wire.join(''));
  expect(textOf(result.completion)).toContain('最终分析已经完成');
});

test('final chart failure preserves valid siblings and supplies public diagnostics on the same response', () => {
  const result = finalizeDelivery({
    scope: {},
    messageId: 'same-response',
    conversationId: 'same-conversation',
    parts: [
      {
        type: 'text',
        text:
          block(valid) +
          '完整正文保留。\n' +
          block({ ...valid, series: [{ name: 'AQI', data: [64] }] }) +
          block(valid),
      },
    ],
    finishReason: 'stop',
  });
  expect(result.delivery.charts).toMatchObject({ valid: 2, invalid: 1 });
  expect(textOf(result.completion)).toContain('完整正文保留');
  expect(textOf(result.completion)).not.toContain(INCOMPLETE_OUTPUT_NOTICE);
  expect(result.failure).toMatchObject({
    status: 'PARTIAL',
    reason: 'CHART_VALIDATION',
    diagnostics: {
      stage: 'MODEL_CHART_VALIDATION',
      code: 'CHART_VALIDATION_FAILED',
      chartIssues: [
        expect.objectContaining({ code: 'LENGTH_MISMATCH', path: 'series.0.data', chartIndex: 2 }),
      ],
    },
  });
  expect(readClientDeliveryError(result.failure)).toEqual(result.failure);
});

test('an unfinished final fence is diagnosed even without a provider length finish', () => {
  const result = finalizeDelivery({
    scope: {},
    parts: [{ type: 'text', text: '有效正文。\n' + marker + 'ratechart\n{"type":' }],
    finishReason: 'stop',
  });
  expect(result.failure?.diagnostics?.chartIssues?.[0].code).toBe('INCOMPLETE_BLOCK');
  expect(result.failure?.reason).toBe('CHART_VALIDATION');
  expect(textOf(result.completion)).toBe('有效正文。\n');
});

test('genuine provider output limits keep their actual cause and preserve generated data', () => {
  const result = finalizeDelivery({
    scope: {},
    parts: [{ type: 'text', text: '有效正文。\n' + block(valid) + marker + 'ratechart\n{"type":' }],
    finishReason: 'length',
  });
  expect(result.failure?.reason).toBe('OUTPUT_LIMIT');
  expect(result.delivery.status).toBe('TRUNCATED');
  expect(result.delivery.charts.valid).toBe(1);
  expect(textOf(result.completion)).not.toContain(INCOMPLETE_OUTPUT_NOTICE);
});

test('console correlation is retained without arbitrary exception text or business payloads', () => {
  const line = appendDiagnosticContext('fixture', {
    stage: 'MODEL_CHART_VALIDATION',
    errorReference: 'RC-ABCDEF123456',
    errorCode: 'CHART_VALIDATION_FAILED',
    failedChartCount: 1,
    chartIssueCodes: 'LENGTH_MISMATCH',
    chartIssuePaths: 'series.0.data',
    errorMessage: 'password=PRIVATE',
    records: 'PRIVATE_BUSINESS',
  });
  expect(line).toContain('RC-ABCDEF123456');
  expect(line).toContain('series.0.data');
  expect(line).not.toContain('PRIVATE');
});

test('public diagnostics accept only fixed reasons, safe field paths and bounded counts', () => {
  const result = readClientDeliveryError({
    status: 'PARTIAL',
    message: '保留结果',
    errorReference: 'RC-ABCDEF123456',
    diagnostics: {
      stage: 'MODEL_CHART_VALIDATION',
      code: 'CHART_VALIDATION_FAILED',
      occurredAt: '2026-10-12T07:00:00.000Z',
      chartIssues: [
        { code: 'INVALID_FIELD', path: 'series.0.data', message: 'token=PRIVATE', chartIndex: 1 },
        { code: 'INVALID_FIELD', path: 'https://PRIVATE', chartIndex: 2 },
        { code: 'UNTRUSTED_CODE', path: 'series.0.data' },
      ],
      stack: '/home/PRIVATE',
      userId: 'PRIVATE',
    },
  });
  expect(result?.diagnostics?.chartIssues).toHaveLength(1);
  expect(JSON.stringify(result)).not.toContain('PRIVATE');
  expect(result?.diagnostics?.chartIssues?.[0].message).toContain('字段缺失');
});
