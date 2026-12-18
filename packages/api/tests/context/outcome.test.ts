jest.mock('@langchain/mistralai', () => ({}));

import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { initializeTaskCoverage, taskCoverage } from '../../src/agents/coverage';
import { startExecutionTrace, executionTrace } from '../../src/agents/audit';
import { businessToolOutcome } from '../../src/agents/outcome';
import { invokeGuardedTool } from '../../src/agents/results';
import { seriesRequest } from '../../src/agents/timeseries';

const textResult = (
  text: string,
  structuredContent?: CallToolResult['structuredContent'],
): CallToolResult => ({
  content: [{ type: 'text', text }],
  ...(structuredContent ? { structuredContent } : {}),
  isError: false,
});
const exception = '❌ 请求异常：';
const stationError = '\n\n查询湖南城市站点编码列表失败：请求第三方接口失败\n';
const noData = '\n\n\n未查询到国控/省控当日数据\n\n';
const businessFailure = { code: 500, msg: '数据获取失败', data: null };
const emptyBusiness = { code: 200, msg: '查询成功', total: 0, data: [] };
const businessData = { code: 200, msg: '查询成功', total: 1, data: [{ value: 23, code: 500 }] };
const wrappedBusiness = (payload: object) =>
  textResult('工具返回：\n' + JSON.stringify({ result: JSON.stringify(payload) }));

test.each([
  [businessFailure, 'FAILED'],
  [emptyBusiness, 'NO_DATA'],
  [{ code: 200, message: 'ok', data: { records: [], total: 0 } }, 'NO_DATA'],
  [{ code: 200, msg: 'ok', total: 0 }, 'NO_DATA'],
  [businessData, 'SUCCESS'],
] as const)(
  'root business envelope %j has outcome %s through bounded wrappers',
  (payload, expected) => {
    for (const result of [
      textResult(JSON.stringify(payload)),
      wrappedBusiness(payload),
      textResult('', { result: JSON.stringify(payload) }),
    ]) {
      expect(businessToolOutcome(result).status).toBe(expected);
      expect(result.isError).toBe(false);
    }
  },
);

test.each([
  { records: [{ code: 500, msg: 'ordinary observation', data: null }] },
  { code: 500, value: 23 },
  { code: 500, msg: 'record label', data: null, measurement: 23 },
  { response: businessFailure, value: 23 },
  { code: '500', msg: 'unknown convention', data: null },
  { result: JSON.stringify(businessFailure), records: [{ value: 23 }] },
])(
  'ordinary record or undeclared wrapper %j is never mistaken for a business failure',
  (payload) => {
    expect(businessToolOutcome(textResult(JSON.stringify(payload))).status).toBe('UNKNOWN');
  },
);

test.each([
  stationError,
  '查询湖南国控/省控站点编码列表失败：请求第三方接口失败',
  '查询湖南省站点编码详情列表失败：请求第三方接口失败',
  '查询高值热点数据失败：请求第三方接口失败',
  exception,
  '请求异常:',
])('known whole error is failed even when the protocol reports success: %s', (text) => {
  expect(businessToolOutcome(textResult(text)).status).toBe('FAILED');
});

test.each([stationError, exception, noData])(
  'structured string mirrors and blank content do not hide a known message: %s',
  (text) => {
    const result = textResult(text, { result: text });
    expect(businessToolOutcome(result).status).toBe(text === noData ? 'NO_DATA' : 'FAILED');
    expect(businessToolOutcome({ ...result, content: [] }).status).toBe(
      text === noData ? 'NO_DATA' : 'FAILED',
    );
    expect(
      businessToolOutcome({ ...result, content: [...result.content, { type: 'text', text: '\n' }] })
        .status,
    ).toBe(text === noData ? 'NO_DATA' : 'FAILED');
    expect(result.isError).toBe(false);
  },
);

const unknownResults: Array<[string, CallToolResult]> = [
  ['normal numeric text', textResult('长沙市 AQI 64，空气质量良')],
  ['login acknowledgement', textResult('登录成功')],
  ['unknown error format', textResult('请求异常：connection refused')],
  ['unrecognized empty format', textResult('No observations are available')],
  ['other empty wording', textResult('未查询到其他站点数据')],
  ['empty wording mixed with numeric data', textResult('未查询到国控数据，但省控已有2条数据')],
  ['empty wording mixed with another source', textResult('未查询到国控数据但已查询到省控数据')],
  ['empty text', textResult('\n')],
  ['empty content', { content: [], isError: false }],
  ['large text', textResult('未查询到' + '站点'.repeat(1000) + '数据')],
  [
    'real records mentioning failure',
    textResult(JSON.stringify({ records: [{ AQI: 64, note: stationError }] })),
  ],
  [
    'success data with policy-like fields',
    textResult(JSON.stringify({ failed: false, coverage: 'FULL', records: [{ AQI: 64 }] })),
  ],
  ['policy-like fields alone', textResult(JSON.stringify({ failed: false, coverage: 'FULL' }))],
  ['structured records beside error text', textResult(exception, { records: [{ AQI: 64 }] })],
  [
    'structured result plus business fields',
    textResult(exception, { result: exception, recordCount: 1, AQI: 64 }),
  ],
  ['unknown structured scalar', textResult(exception, { result: 64 })],
  ['empty structured object', textResult(exception, {})],
  [
    'mixed error and records',
    {
      content: [
        { type: 'text', text: stationError },
        { type: 'text', text: '{"records":[{"AQI":64}]}' },
      ],
    },
  ],
  [
    'conflicting messages',
    {
      content: [
        { type: 'text', text: exception },
        { type: 'text', text: noData },
      ],
    },
  ],
  ['unknown structured result', textResult(exception, { result: '长沙市 AQI 64' })],
  [
    'image beside error',
    {
      content: [
        ...textResult(exception).content,
        { type: 'image', data: 'AA==', mimeType: 'image/png' },
      ],
    },
  ],
  [
    'audio beside error',
    {
      content: [
        ...textResult(exception).content,
        { type: 'audio', data: 'AA==', mimeType: 'audio/wav' },
      ],
    },
  ],
  [
    'resource beside error',
    {
      content: [
        ...textResult(exception).content,
        { type: 'resource', resource: { uri: 'file:///observations', text: 'AQI 64' } },
      ],
    },
  ],
];

test.each(unknownResults)('%s retains existing handling', (_name, result) => {
  expect(businessToolOutcome(result).status).toBe('UNKNOWN');
});

test.each([
  ['success', 'SUCCESS'],
  ['failed', 'FAILED'],
  ['needs_clarification', 'NEEDS_CLARIFICATION'],
  ['partial', 'PARTIAL'],
])('structured operational %s retains its established status', (status, expected) => {
  const result = textResult(JSON.stringify({ status, data: null, reason_codes: [] }));
  expect(businessToolOutcome(result).status).toBe(expected);
});

test('explicit protocol errors still take priority over text and returned records', () => {
  expect(businessToolOutcome({ ...textResult(noData), isError: true }).status).toBe('FAILED');
  expect(
    businessToolOutcome({ ...textResult('{"records":[{"AQI":64}]}'), isError: true }).status,
  ).toBe('FAILED');
});

describe('real MCP SDK result processing', () => {
  const fixtures: { [key: string]: CallToolResult } = {
    station_error: textResult(stationError),
    directory_error: textResult('\n\n查询湖南国控/省控站点编码列表失败：请求第三方接口失败\n'),
    no_data: textResult(noData),
    exception: textResult(exception, { result: exception }),
    records: textResult(
      JSON.stringify({
        recordCount: 1,
        records: [{ City: '武汉市', QueryTime: '2026-10-10 00:00:00', AQI: 64, note: exception }],
        failed: false,
        coverage: 'FULL',
      }),
    ),
    login: textResult('登录成功'),
    business_failed: wrappedBusiness(businessFailure),
    business_empty: wrappedBusiness(emptyBusiness),
    business_data: wrappedBusiness(businessData),
    nested_code: textResult(
      JSON.stringify({ records: [{ code: 500, msg: 'normal data', data: null }] }),
    ),
  };
  let server: McpServer;
  let client: Client;
  beforeAll(async () => {
    server = new McpServer({ name: 'outcome-fixture', version: '1' });
    server.registerTool(
      'response',
      {
        inputSchema: {
          kind: z.enum([
            'station_error',
            'directory_error',
            'no_data',
            'exception',
            'records',
            'login',
            'business_failed',
            'business_empty',
            'business_data',
            'nested_code',
          ]),
        },
      },
      async ({ kind }) => fixtures[kind],
    );
    const [a, b] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'outcome-client', version: '1' });
    await server.connect(a);
    await client.connect(b);
  });
  afterAll(async () => {
    await client.close();
    await server.close();
  });

  function setup() {
    const scope = {};
    startExecutionTrace(scope);
    const query = '查询武汉市和长沙市2026-10-10的AQI';
    seriesRequest(scope).query = query;
    initializeTaskCoverage(scope, query, 'FETCH_REQUIRED', 'WORKFLOW');
    return scope;
  }
  function call(scope: object, kind: string, source = '湖南 MCP') {
    return invokeGuardedTool({
      scope,
      key: JSON.stringify([source, 'response']),
      source,
      toolCallId: kind,
      args: { kind },
      contract: { name: 'response', inputSchema: { type: 'object' } },
      invoke: (args) =>
        client.callTool({ name: 'response', arguments: args }) as ReturnType<
          Parameters<typeof invokeGuardedTool>[0]['invoke']
        >,
    });
  }

  test('screenshot sequence produces two failures and one empty result, preserving upstream responses', async () => {
    const scope = setup();
    for (const kind of ['station_error', 'directory_error', 'no_data']) {
      const returned = await call(scope, kind);
      expect(returned.isError).toBe(false);
      expect(returned.content.slice(0, fixtures[kind].content.length)).toEqual(
        fixtures[kind].content,
      );
      const tool = executionTrace(scope)!.events.find((event) => event.id === 'tool:' + kind)!;
      expect(JSON.parse(tool.toolExecution!.upstream!.text)).toEqual(fixtures[kind]);
      const policyBlock = returned.content[returned.content.length - 1];
      expect(policyBlock.type).toBe('text');
      if (policyBlock.type !== 'text') throw new Error('Expected result policy');
      expect(JSON.parse(policyBlock.text).lorehelmResultPolicy).toMatchObject({
        failed: kind !== 'no_data',
        coverage: 'NONE',
        ...(kind === 'no_data' ? { recordCount: 0, upstreamRecordCount: 0 } : {}),
      });
    }
    const events = executionTrace(scope)!.events;
    for (const type of ['TOOL', 'NORMALIZATION']) {
      expect(events.filter((event) => event.type === type).map((event) => event.status)).toEqual([
        'FAILED',
        'FAILED',
        'SUCCESS_NO_DATA',
      ]);
    }
    const empty = events.find((event) => event.id === 'tool:no_data')!;
    expect(empty.facts).toContainEqual({ key: 'upstreamRecordCount', value: 0 });
    const normalization = events.find((event) => event.id === 'normalization:no_data')!;
    expect(normalization.facts).toContainEqual({ key: 'recordCount', value: 0 });
    expect(seriesRequest(scope).usefulResults).toBe(0);
    expect(taskCoverage(scope).observations?.map((item) => item.successful)).toEqual([
      false,
      false,
      false,
    ]);
    expect(taskCoverage(scope).status).toBe('MISSING');
  });

  test('mirrored request exception is failed without rewriting upstream protocol flags', async () => {
    const scope = setup();
    const returned = await call(scope, 'exception');
    expect(returned.structuredContent).toEqual({ result: exception });
    expect(returned.isError).toBe(false);
    expect(executionTrace(scope)!.events.find((event) => event.type === 'TOOL')!.status).toBe(
      'FAILED',
    );
    expect(seriesRequest(scope).policies[0]).toMatchObject({ failed: true, coverage: 'NONE' });
    expect(seriesRequest(scope).usefulResults).toBe(0);
  });

  test('valid independent source still succeeds after pure errors and empty results', async () => {
    const scope = setup();
    await call(scope, 'exception');
    await call(scope, 'no_data');
    await call(scope, 'records', '湖北 MCP');
    const tool = executionTrace(scope)!.events.find((event) => event.id === 'tool:records')!;
    expect(tool).toMatchObject({
      status: 'SUCCESS_WITH_DATA',
      serverName: '湖北 MCP',
      executed: true,
    });
    expect(tool.facts).toContainEqual({ key: 'upstreamRecordCount', value: 1 });
    expect(seriesRequest(scope).policies[2]).toMatchObject({
      failed: false,
      coverage: 'FULL',
      recordCount: 1,
    });
    expect(seriesRequest(scope).usefulResults).toBe(1);
    expect(taskCoverage(scope).observations?.map((item) => item.successful)).toEqual([
      false,
      false,
      true,
    ]);
  });

  test('an unstructured acknowledgement is preserved but never counted as business data', async () => {
    const scope = setup();
    await call(scope, 'login');
    expect(executionTrace(scope)!.events.find((event) => event.type === 'TOOL')!.status).toBe(
      'UNVERIFIED',
    );
    expect(seriesRequest(scope).policies[0]).toMatchObject({
      failed: false,
      coverage: 'FULL',
      dataStatus: 'UNVERIFIED',
    });
    expect(seriesRequest(scope).usefulResults).toBe(1);
  });

  test('MCP success, business failure, empty and real data agree in audit, admission and model policy', async () => {
    const scope = setup();
    for (const kind of ['business_failed', 'business_empty', 'business_data', 'nested_code']) {
      const returned = await invokeGuardedTool({
        scope,
        toolCallId: kind,
        args: { kind },
        key: JSON.stringify(['generic-source', 'response']),
        invoke: (args) =>
          client.callTool({ name: 'response', arguments: args }) as Promise<CallToolResult>,
      });
      expect(returned.isError).toBe(false);
      expect(returned.content.slice(0, fixtures[kind].content.length)).toEqual(
        fixtures[kind].content,
      );
      const tool = executionTrace(scope)!.events.find((event) => event.id === `tool:${kind}`)!;
      expect(tool.facts).toContainEqual({ key: 'mcpStatus', value: 'SUCCESS' });
      expect(JSON.parse(tool.toolExecution!.upstream!.text)).toEqual(fixtures[kind]);
      const policy = returned.content.at(-1)!;
      if (policy.type !== 'text') throw new Error('Expected policy');
      expect(JSON.parse(policy.text).lorehelmResultPolicy.dataStatus).toBe(tool.status);
    }
    expect(
      executionTrace(scope)!
        .events.filter((event) => event.type === 'TOOL')
        .map((event) => event.status),
    ).toEqual(['FAILED', 'SUCCESS_NO_DATA', 'SUCCESS_WITH_DATA', 'SUCCESS_WITH_DATA']);
    const failed = executionTrace(scope)!.events.find(
      (event) => event.id === 'tool:business_failed',
    )!;
    expect(failed.facts).toContainEqual({ key: 'businessCode', value: 500 });
    expect(failed.facts).toContainEqual({ key: 'businessMessage', value: '数据获取失败' });
    expect(
      seriesRequest(scope)
        .policies.slice(0, 2)
        .map((policy) => policy.coverage),
    ).toEqual(['NONE', 'NONE']);
    expect(seriesRequest(scope).usefulResults).toBe(2);
  });
});

test('observed news NETWORK_ERROR is an upstream business failure even when MCP isError is false', async () => {
  const envelope = {
    success: false,
    code: 'NETWORK_ERROR',
    error: '网络连接失败',
    message: '网络连接失败。请稍后重试',
    retryable: true,
    trace_id: 'fixture-trace',
    technical_detail: 'fixture upstream transport failure',
  };
  const raw = textResult(JSON.stringify(envelope));
  expect(businessToolOutcome(raw)).toMatchObject({
    status: 'FAILED',
    businessMessage: 'NETWORK_ERROR',
  });
  const scope = { text: '获取最新科技新闻' };
  startExecutionTrace(scope);
  const result = await invokeGuardedTool({
    scope,
    toolCallId: 'news-error',
    args: {},
    key: 'fixture-news',
    source: 'Fixture news',
    invoke: async () => raw,
  });
  expect(result.isError).toBe(false);
  const events = executionTrace(scope)!.events;
  expect(events.find((e) => e.type === 'TOOL')).toMatchObject({ status: 'FAILED', executed: true });
  expect(events.find((e) => e.type === 'NORMALIZATION')).toMatchObject({
    phase: 'ACCEPTED',
    status: 'FAILED',
  });
  expect(JSON.stringify(events)).toContain('NETWORK_ERROR');
  for (const payload of [
    { data: envelope },
    { records: [envelope] },
    { ...envelope, success: true },
    { ...envelope, data: [{ title: 'actual record' }] },
    { ...envelope, code: 'UNRECOGNIZED_ERROR' },
  ])
    expect(businessToolOutcome(textResult(JSON.stringify(payload))).status).toBe('UNKNOWN');
});
