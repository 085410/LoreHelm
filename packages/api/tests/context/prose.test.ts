jest.mock('@langchain/mistralai', () => ({}));
import { z } from 'zod';
import { Run, Providers } from '@librechat/agents';
import type { EventHandler, MessageDeltaEvent, OpenAIClientOptions } from '@librechat/agents';
import {
  HumanMessage,
  AIMessage,
  ToolMessage,
  SystemMessage,
} from '@librechat/agents/langchain/messages';
import type { TMessage, TMessageContentParts } from '@lorehelm/data-provider';
import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import {
  ToolProtocolOutputBuffer,
  inspectToolProtocol,
  setToolProtocolContext,
  ModelTextToolCallError,
} from '../../src/agents/protocol';
import { installModelResponseGuard } from '../../src/agents/modelResponse';
import { installInvocationGuard } from '../../src/agents/invocation';
import { finalizeDelivery, persistDeliveryFailure } from '../../src/agents/finalization';
import { guardOutputHandlers } from '../../src/agents/output';
import { startExecutionTrace, executionTrace } from '../../src/agents/audit';
import { sanitizeMessageForTransmit } from '../../src/utils/message';
import { recordMainCompletion } from '../../src/agents/completion';
import type { MainCompletionDiagnostics } from '../../src/agents/completion';
import type { BaseMessage } from '@librechat/agents/langchain/messages';

const question = '目前的高值热点是如何判定的，具体介绍一下规则';
const preface = '判定规则必须来自平台当前实际配置。\n\n';
const dsml =
  '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="TOOL_SEARCH_mcp_fixture">\n<｜｜DSML｜｜ parameter name="code" string="true">{"query":"规则"}</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>';
const toolCall = '<toolCall name="TOOL_AVG_mcp_fixture">{"startDate":"2025-01-01"}</toolCall>';
const textOf = (parts: readonly { type?: string; text?: unknown }[]) =>
  parts.flatMap((p) => (p.type === 'text' && typeof p.text === 'string' ? [p.text] : [])).join('');

test.each([1, 2, 3, 7, 31, 1000])(
  'a real DSML attempt split every %s characters never leaks protocol bytes',
  (width) => {
    const buffer = new ToolProtocolOutputBuffer();
    let visible = '';
    const raw = preface + dsml;
    for (let offset = 0; offset < raw.length; offset += width)
      visible += buffer.push(raw.slice(offset, offset + width));
    visible += buffer.push('', true);
    expect(visible).toBe(preface);
    expect(buffer.rejected).toBe('DSML');
  },
);

test.each([
  toolCall,
  dsml.replaceAll('｜｜', '｜'),
  dsml.replaceAll('｜', '|'),
  '<function_calls><invoke name="fixture"><parameter name="x">1</parameter></invoke></function_calls>',
  '{"tool_calls":[{"type":"function","function":{"arguments":"{}","name":"fixture"}}]}\nDone',
  '{"function_call":{"name":"fixture","arguments":{"x":1}}}',
])('recognizes only registered call-shaped prose, without executing it: %s', (text) => {
  expect(inspectToolProtocol(text)).toBeDefined();
  const buffer = new ToolProtocolOutputBuffer();
  expect(buffer.push(text, true)).toBe('');
});

test.each([
  'DSML 是工具调用协议，协议文本本身不代表工具执行。',
  '<div>这是普通 XML 数据。</div>',
  '{"code":200,"function":{"name":"ordinary-business-data"}}',
  `协议示例：\n\`\`\`xml\n${dsml}\n\`\`\`\n解释到此结束。`,
  `~~~dsml\n${dsml}\n~~~`,
  `引用：\n${dsml
    .split('\n')
    .map((line) => '> ' + line)
    .join('\n')}\n以上是引用。`,
  `行内示例：\`${dsml}\`。`,
  `\`\`\`xml\n${toolCall}\n\`\`\``,
  '<｜｜DSML｜｜ calls> 只是标签名称，没有调用。',
])('normal discussion, quoted examples and code remain unchanged: %s', (text) => {
  const buffer = new ToolProtocolOutputBuffer();
  let visible = '';
  for (let i = 0; i < text.length; i += 2) visible += buffer.push(text.slice(i, i + 2));
  visible += buffer.push('', true);
  expect(visible).toBe(text);
  expect(buffer.rejected).toBeUndefined();
});

test('unfenced examples require the current user topic; old protocol discussions cannot exempt a later business answer', () => {
  const examples = {},
    business = {};
  setToolProtocolContext(examples, [new HumanMessage('请解释 DSML 工具调用协议，并举个例子')]);
  setToolProtocolContext(business, [
    new HumanMessage('请解释 DSML'),
    new AIMessage('示例'),
    new HumanMessage(question),
  ]);
  expect(
    finalizeDelivery({
      scope: examples,
      parts: [{ type: 'text', text: dsml }],
      finishReason: 'stop',
    }).delivery.status,
  ).toBe('COMPLETE');
  expect(
    finalizeDelivery({
      scope: business,
      parts: [{ type: 'text', text: dsml }],
      finishReason: 'stop',
    }).delivery.status,
  ).toBe('BLOCKED');
});

test('a candidate has bounded buffering and an oversized pseudo-call cannot become a successful answer', () => {
  const buffer = new ToolProtocolOutputBuffer();
  expect(buffer.push('<｜｜DSML｜｜ calls>' + 'x'.repeat(10000))).toBe('');
  expect(buffer.rejected).toBe('DSML');
  expect(buffer.push('anything', true)).toBe('');
});

test.each([false, true])(
  'final content, failure persistence and transmitted trace agree, with useful prefix=%s',
  async (prefix) => {
    const scope = {};
    startExecutionTrace(scope, {
      conversationId: 'conversation',
      messageId: 'answer',
      requestId: 'request-a',
    });
    const raw = (prefix ? preface : '') + dsml;
    const parts: TMessageContentParts[] = [
      { type: 'text', text: raw.slice(0, 20) },
      { type: 'text', text: raw.slice(20) },
    ];
    const final = finalizeDelivery({ scope, parts, finishReason: 'stop' });
    expect(final.delivery.status).toBe(prefix ? 'PARTIAL' : 'BLOCKED');
    expect(final.failure?.diagnostics).toMatchObject({
      stage: 'MODEL_TOOL_PROTOCOL',
      code: 'MODEL_TEXT_TOOL_CALL',
    });
    expect(textOf(final.completion)).toBe(prefix ? preface : '');
    expect(
      executionTrace(scope)?.events.find((e) => e.title === '回答生成与章节摘要')?.status,
    ).toBe(prefix ? 'PARTIAL' : 'FAILED');
    const saved: TMessage[] = [];
    const user: TMessage = {
      messageId: 'user',
      conversationId: 'conversation',
      parentMessageId: 'root',
      isCreatedByUser: true,
      sender: 'User',
      text: question,
    };
    const response = await persistDeliveryFailure({
      scope,
      error: new ModelTextToolCallError(),
      stage: 'MAIN_GENERATION',
      userMessage: user,
      responseMessageId: 'answer',
      content: parts,
      save: async (m) => {
        saved.push(m);
      },
    });
    const transmitted = sanitizeMessageForTransmit(response);
    expect(transmitted.messageId).toBe('answer');
    expect(transmitted.parentMessageId).toBe('user');
    expect(textOf(transmitted.content!)).toBe(textOf(saved[1].content!));
    expect(transmitted.metadata?.resultDelivery).toEqual({
      status: prefix ? 'PARTIAL' : 'BLOCKED',
    });
    expect(transmitted.metadata?.executionTrace?.status).toBe(prefix ? 'PARTIAL' : 'FAILED');
    const rejection = transmitted.metadata?.executionTrace?.events.find(
      (e) => e.title === '正文工具协议校验',
    );
    expect(rejection?.facts).toEqual(
      expect.arrayContaining([
        { key: 'executed', value: false },
        { key: 'remoteDispatched', value: false },
      ]),
    );
    expect(
      transmitted.metadata?.executionTrace?.events.filter((e) => e.type === 'TOOL'),
    ).toHaveLength(0);
  },
);

let sequence = 0;
async function sdkFlow(text: string, input = question, native = false, streaming = true) {
  const runId = `model-protocol-fixture-${++sequence}`;
  const scope = {};
  startExecutionTrace(scope, { requestId: runId });
  const visible: string[] = [];
  const completions: MainCompletionDiagnostics[] = [];
  const execute = jest.fn(async () => '真实模拟工具证据');
  const tool = new DynamicStructuredTool({
    name: 'fixture_business',
    description: 'Authorized fixture source',
    schema: z.object({}),
    func: execute,
  });
  const requests: Array<{ tools?: object[]; messages: object[]; stream?: boolean }> = [];
  const transport = jest.fn(async (_url: string, init: { body?: string }) => {
    const request = JSON.parse(init.body ?? '{}') as (typeof requests)[number];
    requests.push(request);
    const calling = native && requests.length === 1;
    const finish = calling ? 'tool_calls' : 'stop';
    const call = {
      index: 0,
      id: 'native-1',
      type: 'function',
      function: { name: 'fixture_business', arguments: '{}' },
    };
    if (!request.stream)
      return new Response(
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion',
          created: 1,
          model: 'fixture',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: calling ? '' : text,
                ...(calling ? { tool_calls: [call] } : {}),
              },
              finish_reason: finish,
            },
          ],
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    const deltas = calling
      ? [{ role: 'assistant', tool_calls: [call] }]
      : [
          { role: 'assistant', content: '' },
          ...Array.from({ length: Math.ceil(text.length / 3) }, (_, i) => ({
            content: text.slice(i * 3, i * 3 + 3),
          })),
        ];
    const events = [
      ...deltas.map((delta) => ({ index: 0, delta, finish_reason: null })),
      { index: 0, delta: {}, finish_reason: finish },
    ]
      .map(
        (choice) =>
          `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [choice] })}\n\n`,
      )
      .join('');

    return new Response(events + 'data: [DONE]\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const handler: EventHandler = {
    handle(_event, data) {
      visible.push(
        ...((data as MessageDeltaEvent).delta?.content ?? []).flatMap((part) =>
          'text' in part && typeof part.text === 'string' ? [part.text] : [],
        ),
      );
    },
  };
  const run = await Run.create({
    runId,
    graphConfig: {
      type: 'standard',
      agents: [
        {
          agentId: 'fixture',
          provider: Providers.OPENAI,
          instructions: 'Use verified knowledge; never imitate tools.',
          tools: native ? [tool] : [],
          clientOptions: {
            apiKey: 'fixture-only',
            model: 'fixture',
            streaming,
            configuration: { baseURL: 'https://fixture.invalid/v1', fetch: transport },
          } as OpenAIClientOptions,
        },
      ],
    },
    returnContent: true,
    customHandlers: guardOutputHandlers(
      {
        on_message_delta: handler,
        on_chat_model_end: {
          handle(_event, data) {
            completions.push(
              recordMainCompletion({ message: (data as { output?: BaseMessage }).output }),
            );
          },
        },
      },
      scope,
    ),
  });
  const context = run.Graph!.agentContexts.get('fixture')!;
  installInvocationGuard(context, Infinity, scope);
  const continuation = jest.fn(() => undefined);
  installModelResponseGuard(context, { runId, agentId: 'fixture' }, continuation, scope);
  const messages = [
    new HumanMessage('昨天的业务查询'),
    new AIMessage({
      content: '旧查询',
      tool_calls: [{ id: 'old-call', name: 'TOOL_SEARCH_mcp_fixture', args: {} }],
    }),
    new ToolMessage({ tool_call_id: 'old-call', content: '旧工具结果，不授权当前轮' }),
    new AIMessage('旧问题已完成'),
    new HumanMessage(input),
    new SystemMessage(
      'Knowledge evidence: documented methodological rules; no verified live platform settings.',
    ),
  ];
  let error: unknown;
  try {
    await run.processStream(
      { messages },
      { configurable: { thread_id: runId }, version: 'v2', recursionLimit: 4 },
    );
  } catch (cause) {
    error = cause;
  }
  return {
    scope,
    visible: visible.join(''),
    execute,
    requests,
    transport,
    error,
    continuation,
    completions,
  };
}

test.each([
  [true, dsml],
  [false, dsml],
  [true, toolCall],
  [false, toolCall],
] as const)(
  'real SDK rejects stop + text protocol without native tools, streaming=%s, with no retries or dispatch',
  async (streaming, protocol) => {
    const result = await sdkFlow(preface + protocol, question, false, streaming);
    expect(result.error).toBeInstanceOf(ModelTextToolCallError);
    expect(result.transport).toHaveBeenCalledTimes(1);
    expect(result.execute).not.toHaveBeenCalled();
    expect(result.continuation).not.toHaveBeenCalled();
    expect(result.requests[0].tools ?? []).toHaveLength(0);
    expect(result.completions).toEqual([
      expect.objectContaining({ finishReason: 'stop', toolCallCount: 0, rawToolCallCount: 0 }),
    ]);
    expect(JSON.stringify(result.requests[0].messages)).toContain('0 native tool schemas bound');
    expect(result.visible).not.toContain('DSML');
    expect(result.visible).not.toContain('<toolCall');
    expect(
      finalizeDelivery({ scope: result.scope, parts: [{ type: 'text', text: result.visible }] })
        .delivery.status,
    ).not.toBe('COMPLETE');
  },
);

test('knowledge-only answers and protocol discussion complete normally without enabling business tools', async () => {
  for (const [text, query] of [
    ['依据已检索的条文，规则说明如下；平台当前配置仍需管理员提供。', question],
    [`DSML 协议示例：\n${dsml}`, '请介绍 DSML 协议及示例'],
    ['你好，有什么可以帮你？', '你好'],
  ]) {
    const result = await sdkFlow(text, query);
    expect(result.error).toBeUndefined();
    expect(result.execute).not.toHaveBeenCalled();
    expect(result.visible).toBe(text);
    expect(result.requests).toHaveLength(1);
    expect(
      finalizeDelivery({ scope: result.scope, parts: [{ type: 'text', text: result.visible }] })
        .delivery.status,
    ).toBe('COMPLETE');
  }
});

test('a rejected prose call after a successful native call never replays that tool or model turn', async () => {
  const result = await sdkFlow(preface + dsml, question, true);
  expect(result.error).toBeInstanceOf(ModelTextToolCallError);
  expect(result.execute).toHaveBeenCalledTimes(1);
  expect(result.requests).toHaveLength(2);
  expect(result.visible).not.toContain('DSML');
});

test('simultaneous conversation scopes cannot borrow a protocol-example exemption or failure', async () => {
  const [business, example] = await Promise.all([
    sdkFlow(preface + dsml),
    sdkFlow(dsml, '请解释 DSML 并引用一个示例'),
  ]);
  expect(business.error).toBeInstanceOf(ModelTextToolCallError);
  expect(example.error).toBeUndefined();
  expect(example.visible).toBe(dsml);
  expect(business.visible).not.toContain('DSML');
  expect(executionTrace(business.scope)?.requestId).not.toBe(
    executionTrace(example.scope)?.requestId,
  );
  expect(
    finalizeDelivery({ scope: example.scope, parts: [{ type: 'text', text: example.visible }] })
      .delivery.status,
  ).toBe('COMPLETE');
  expect(
    finalizeDelivery({ scope: business.scope, parts: [{ type: 'text', text: business.visible }] })
      .delivery.status,
  ).not.toBe('COMPLETE');
});

test('a legal native call is dispatched once and its final answer is delivered normally', async () => {
  const result = await sdkFlow('已取得工具证据，结果如下。', question, true);
  expect(result.error).toBeUndefined();
  expect(result.execute).toHaveBeenCalledTimes(1);
  expect(result.requests).toHaveLength(2);
  expect(result.visible).toBe('已取得工具证据，结果如下。');
  expect(
    finalizeDelivery({ scope: result.scope, parts: [{ type: 'text', text: result.visible }] })
      .delivery.status,
  ).toBe('COMPLETE');
});

test.each([1, 2, 7, 99])(
  'camel-case toolCall remains quarantined with %i-character fragments',
  (width) => {
    const buffer = new ToolProtocolOutputBuffer();
    let visible = '';
    const raw = preface + toolCall;
    for (let index = 0; index < raw.length; index += width)
      visible += buffer.push(raw.slice(index, index + width));
    visible += buffer.push('', true);
    expect(visible).toBe(preface);
    expect(buffer.rejected).toBe('TOOL_XML');
  },
);

test('an unterminated call opening also has a bounded quarantine', () => {
  const buffer = new ToolProtocolOutputBuffer();
  expect(buffer.push('<toolCall name="' + 'x'.repeat(9000))).toBe('');
  expect(buffer.rejected).toBe('TOOL_XML');
});
