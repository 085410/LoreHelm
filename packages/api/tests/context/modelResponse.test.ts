jest.mock('@langchain/mistralai', () => ({}));

import { z } from 'zod';
import { StandardGraph, Providers, initializeModel, Run } from '@librechat/agents';
import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import type { LCTool, OpenAIClientOptions } from '@librechat/agents';
import { RunnableLambda } from '@langchain/core/runnables';
import type { Runnable, RunnableConfig } from '@langchain/core/runnables';
import {
  AIMessage,
  AIMessageChunk,
  HumanMessage,
  ToolMessage,
  isAIMessage,
} from '@librechat/agents/langchain/messages';
import type { BaseMessage } from '@librechat/agents/langchain/messages';
import { createMCPToolKey } from '@lorehelm/data-provider';
import {
  applyBusinessToolNames,
  bindBusinessToolLoading,
  prepareBusinessToolLoading,
  prepareBusinessToolSchemas,
} from '../../src/businessSkills/runtime/loading';
import {
  installModelResponseGuard,
  InvalidModelToolResponseError,
  ModelResponseGuard,
} from '../../src/agents/modelResponse';
import { recordMainCompletion } from '../../src/agents/completion';
import * as budget from '../../src/agents/budget';

type ResponseKind =
  | 'empty'
  | 'valid_call'
  | 'fragmented_calls'
  | 'invalid_json'
  | 'text_without_call'
  | 'reasoning_without_call'
  | 'text_stop';
type WireRequest = {
  model: string;
  max_tokens: number;
  stream: boolean;
  reasoning_effort: string;
  thinking: { type: string };
  messages: Array<{
    role: string;
    content: unknown;
    tool_call_id?: string;
    tool_calls?: Array<{ id: string }>;
  }>;
  tools: Array<{ type: string; function: { name: string; parameters: unknown } }>;
};
const fixtureInstructions =
  'Fixture system policy: preserve the user scope, independent sources and every evidence field.';

/** Real SDK parsing, without a server, network access, real credentials or Tool execution. */
function sdkFixture(
  responses: readonly ResponseKind[],
  guarded = false,
  streaming = true,
  roleTiming: 'before' | 'after' | 'omitted' = 'before',
  continuation?: () => string | undefined,
) {
  const definitions: LCTool[] = Array.from({ length: 6 }, (_, index) => ({
    name: createMCPToolKey(`fixture_tool_${index}`, `fixture_server_${'x'.repeat(64)}`),
    description: `${index} ${'air observations '.repeat(80)}`,
    parameters: {
      type: 'object',
      properties: { siteCode: { type: 'string' } },
      required: ['siteCode'],
    },
  }));
  const loading = prepareBusinessToolLoading({
    plan: {
      status: 'RESOLVED',
      effectiveToolKeys: definitions.map(({ name }) => name),
      coverage: [],
      missingRequirements: [],
      resolvedScopes: [],
    },
    definitions,
    hasDeferredTools: true,
  });
  const state = loading.state!;
  const named = applyBusinessToolNames(state, loading.definitions, Providers.OPENAI);
  prepareBusinessToolSchemas(
    state,
    definitions.map(({ name }) => name),
  );
  const requests: WireRequest[] = [];
  const transport = jest.fn(async (_url: string, init: { body?: string }) => {
    const wire = JSON.parse(init.body ?? '{}') as WireRequest;
    requests.push(wire);
    const kind = responses[requests.length - 1];
    if (!kind) throw new Error('Unexpected extra fixture model invocation');
    const toolName = wire.tools.find(({ function: tool }) => tool.name !== 'tool_search')!.function
      .name;
    const toolCall = {
      index: 0,
      id: 'call_fixture_business',
      type: 'function',
      function: {
        name: toolName,
        arguments: kind === 'invalid_json' ? '{not-json' : '{"siteCode":"SS9900001"}',
      },
    };
    const delta = {
      ...(roleTiming === 'before' || !wire.stream ? { role: 'assistant' } : {}),
      ...(['valid_call', 'invalid_json'].includes(kind) ? { tool_calls: [toolCall] } : {}),
      ...(['text_without_call', 'text_stop'].includes(kind)
        ? { content: 'Fixture provider text preserved exactly.' }
        : {}),
      ...(kind === 'reasoning_without_call'
        ? { reasoning_content: 'Fixture provider reasoning preserved exactly.' }
        : {}),
    };
    const finishReason = kind === 'text_stop' ? 'stop' : 'tool_calls';
    if (wire.stream !== true)
      return new Response(
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion',
          created: 1,
          model: 'glm-5.3-flash',
          choices: [{ index: 0, message: delta, finish_reason: finishReason }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    const fragmented = [
      {
        tool_calls: [{ ...toolCall, function: { name: toolName, arguments: '{"siteCode":' } }],
      },
      {
        tool_calls: [
          {
            ...toolCall,
            index: 1,
            id: 'call_fixture_comparison',
            function: { name: toolName, arguments: '{"siteCode":' },
          },
        ],
      },
      { tool_calls: [{ index: 0, function: { arguments: '"SS9900001"}' } }] },
      { tool_calls: [{ index: 1, function: { arguments: '"SS4303999"}' } }] },
    ];
    const body = [
      ...(kind === 'fragmented_calls' ? fragmented : [delta]).map((chunk) => ({
        index: 0,
        delta: chunk,
        finish_reason: null,
      })),
      ...(roleTiming === 'after'
        ? [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }]
        : []),
      { index: 0, delta: {}, finish_reason: finishReason },
    ]
      .map(
        (choice) =>
          `data: ${JSON.stringify({
            id: 'fixture',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'glm-5.3-flash',
            choices: [choice],
          })}\n\n`,
      )
      .join('');
    return new Response(`${body}data: [DONE]\n\n`, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const graph = new StandardGraph({
    agents: [
      {
        agentId: 'fixture',
        provider: Providers.OPENAI,
        toolDefinitions: named.definitions,
        toolRegistry: named.registry,
        tools: [],
        instructions: fixtureInstructions,
        clientOptions: {
          apiKey: 'fixture-only',
          model: 'glm-5.3-flash',
          streaming,
          maxTokens: 99999,
          modelKwargs: { thinking: { type: 'enabled' }, reasoning_effort: 'low' },
          configuration: { baseURL: 'https://fixture.invalid/v1', fetch: transport },
        } as OpenAIClientOptions,
      },
    ],
  });
  const context = graph.agentContexts.get('fixture')!;
  bindBusinessToolLoading(state, context);
  if (guarded)
    installModelResponseGuard(
      context,
      { provider: Providers.OPENAI, model: 'glm-5.3-flash' },
      continuation,
    );
  const messages: BaseMessage[] = [
    new HumanMessage('Fixture UAT-B evidence: SS9900001 and independently identified stations.'),
    new AIMessage({
      content: 'Fixture search narration.',
      tool_calls: Array.from({ length: 3 }, (_, index) => ({
        id: `search_${index}`,
        name: 'tool_search',
        args: { query: `fixture_${index}` },
        type: 'tool_call' as const,
      })),
    }),
    ...Array.from(
      { length: 3 },
      (_, index) =>
        new ToolMessage({
          tool_call_id: `search_${index}`,
          name: 'tool_search',
          content: JSON.stringify({ found: 2, fixtureEvidence: `unchanged_${index}` }),
        }),
    ),
  ];
  const invoke = (options: Partial<RunnableConfig> = {}) =>
    graph.createCallModel('fixture')(
      { messages },
      {
        configurable: { run_id: 'fixture', thread_id: 'fixture' },
        metadata: { langgraph_node: 'agent=fixture', langgraph_step: 0 },
        ...options,
      },
    );
  return { invoke, state, requests, messages, transport, graph };
}

function assistant(result: { messages?: BaseMessage[] }) {
  const message = result.messages?.at(-1);
  if (!message || !isAIMessage(message)) throw new Error('Expected fixture assistant message');
  return message;
}

describe('real OpenAI-compatible SSE response boundary', () => {
  test('SDK drops a first tool delta without a role before the adapter is installed', async () => {
    const fixture = sdkFixture(['valid_call'], false, true, 'after');
    const result = await fixture.invoke();
    const message = result.messages?.at(-1);
    expect(message?.response_metadata.finish_reason).toBe('tool_calls');
    expect(isAIMessage(message!)).toBe(false);
    expect(message?.additional_kwargs.tool_calls).toBeUndefined();
    expect(fixture.transport).toHaveBeenCalledTimes(1);
  });

  test('six discovered business schemas and search reach the SDK unchanged and calls survive parsing', async () => {
    const fixture = sdkFixture(['valid_call']);
    const result = assistant(await fixture.invoke());
    expect(fixture.transport).toHaveBeenCalledTimes(1);
    expect(fixture.state.loaded.size).toBe(6);
    expect(fixture.requests[0]).toMatchObject({
      model: 'glm-5.3-flash',
      stream: true,
      max_tokens: 99999,
      reasoning_effort: 'low',
      thinking: { type: 'enabled' },
    });
    expect(fixture.requests[0].tools).toHaveLength(7);
    expect(
      fixture.requests[0].tools.every(({ function: tool }) =>
        /^[a-zA-Z0-9_-]{1,64}$/.test(tool.name),
      ),
    ).toBe(true);
    expect(fixture.requests[0].messages.filter(({ role }) => role === 'tool')).toHaveLength(3);
    expect(result.tool_calls).toHaveLength(1);
    expect(result.tool_calls?.[0]).toMatchObject({
      id: 'call_fixture_business',
      args: { siteCode: 'SS9900001' },
    });
    expect(result.invalid_tool_calls).toHaveLength(0);
    expect(result.response_metadata.finish_reason).toBe('tool_calls');
  });

  test('empty stream ending tool_calls reproduces the supplied UAT-B response exactly', async () => {
    const fixture = sdkFixture(['empty']);
    const result = assistant(await fixture.invoke());
    expect(result.content).toBe('');
    expect(result.tool_calls).toHaveLength(0);
    expect(result.invalid_tool_calls).toHaveLength(0);
    expect(result.response_metadata.finish_reason).toBe('tool_calls');
    expect(result.usage_metadata).toBeUndefined();
  });

  test('malformed tool JSON remains invalid and is never converted into invented arguments', async () => {
    const fixture = sdkFixture(['invalid_json']);
    const result = assistant(await fixture.invoke());
    expect(result.tool_calls).toHaveLength(0);
    expect(result.invalid_tool_calls).toHaveLength(1);
    expect(result.invalid_tool_calls?.[0].args).toBe('{not-json');
    expect(result.response_metadata.finish_reason).toBe('tool_calls');
    const log = jest.spyOn(budget, 'logContextDiagnostics').mockImplementation(() => undefined);
    try {
      const diagnostics = recordMainCompletion({ message: result });
      expect(diagnostics).toMatchObject({
        toolCallCount: 0,
        invalidToolCallCount: 1,
        rawToolCallCount: 1,
        toolCallChunkCount: 1,
      });
      expect(JSON.stringify(diagnostics)).not.toContain('{not-json');
      expect(JSON.stringify(log.mock.calls)).not.toContain('{not-json');
      expect(JSON.stringify(log.mock.calls)).not.toContain('call_fixture_business');
    } finally {
      log.mockRestore();
    }
  });

  test('text accompanying tool_calls finish does not imply a callable Tool request', async () => {
    const fixture = sdkFixture(['text_without_call']);
    const result = assistant(await fixture.invoke());
    expect(result.content).toBe('Fixture provider text preserved exactly.');
    expect(result.tool_calls).toHaveLength(0);
    expect(result.invalid_tool_calls).toHaveLength(0);
    expect(result.response_metadata.finish_reason).toBe('tool_calls');
  });

  test('ordinary final text and stop finish remain valid SDK output', async () => {
    const fixture = sdkFixture(['text_stop']);
    const result = assistant(await fixture.invoke());
    expect(result.content).toBe('Fixture provider text preserved exactly.');
    expect(result.tool_calls).toHaveLength(0);
    expect(result.response_metadata.finish_reason).toBe('stop');
  });
});

describe('bounded recovery before Tool execution', () => {
  test.each(['after', 'omitted'] as const)(
    'preserves the first real tool delta when the role is %s, without retry or parameter changes',
    async (roleTiming) => {
      const fixture = sdkFixture(['valid_call'], true, true, roleTiming);
      const before = fixture.messages.map((message) => message.toDict());
      const result = assistant(await fixture.invoke());
      expect(fixture.transport).toHaveBeenCalledTimes(1);
      expect(result.tool_calls).toEqual([
        expect.objectContaining({
          id: 'call_fixture_business',
          args: { siteCode: 'SS9900001' },
        }),
      ]);
      expect(result.additional_kwargs.tool_calls).toHaveLength(1);
      expect(result.invalid_tool_calls).toHaveLength(0);
      expect(fixture.requests[0]).toMatchObject({
        stream: true,
        max_tokens: 99999,
        reasoning_effort: 'low',
        thinking: { type: 'enabled' },
      });
      expect(fixture.requests[0].tools).toHaveLength(7);
      expect(fixture.requests[0].messages.filter(({ role }) => role === 'tool')).toHaveLength(3);
      expect(fixture.messages.map((message) => message.toDict())).toEqual(before);
    },
  );

  test('keeps independent parallel calls and interleaved argument fragments before the role', async () => {
    const fixture = sdkFixture(['fragmented_calls'], true, true, 'after');
    const result = assistant(await fixture.invoke());
    expect(fixture.transport).toHaveBeenCalledTimes(1);
    expect(result.tool_calls).toEqual([
      expect.objectContaining({ id: 'call_fixture_business', args: { siteCode: 'SS9900001' } }),
      expect.objectContaining({ id: 'call_fixture_comparison', args: { siteCode: 'SS4303999' } }),
    ]);
    expect(result.invalid_tool_calls).toHaveLength(0);
  });

  test('role-less malformed JSON remains invalid without inventing arguments or retrying', async () => {
    const fixture = sdkFixture(['invalid_json'], true, true, 'after');
    await expect(fixture.invoke()).rejects.toMatchObject({ code: 'MODEL_INVALID_TOOL_RESPONSE' });
    expect(fixture.transport).toHaveBeenCalledTimes(1);
  });

  test('real SDK streaming lifecycle executes the recovered call once and completes the next turn', async () => {
    const fixture = sdkFixture(['valid_call', 'text_stop'], false, true, 'after');
    const execute = jest.fn(async ({ siteCode }: { siteCode: string }) =>
      JSON.stringify({ siteCode, records: [{ time: '2026-09-17 00:00:00', PM25: 90 }] }),
    );
    const business = new DynamicStructuredTool({
      name: 'fixture_business',
      description: 'Read fixture evidence for the supplied object.',
      schema: z.object({ siteCode: z.string() }),
      func: execute,
    });
    const run = await Run.create({
      runId: 'role-less-tool-lifecycle',
      graphConfig: {
        type: 'standard',
        agents: [
          {
            agentId: 'fixture',
            provider: Providers.OPENAI,
            tools: [business],
            instructions: fixtureInstructions,
            clientOptions: fixture.graph.agentContexts.get('fixture')!.clientOptions,
          },
        ],
      },
      returnContent: true,
    });
    installModelResponseGuard(run.Graph!.agentContexts.get('fixture')!, {
      provider: Providers.OPENAI,
      model: 'glm-5.3-flash',
    });
    await run.processStream(
      { messages: [new HumanMessage('Read the SS9900001 fixture evidence.')] },
      {
        configurable: { thread_id: 'role-less-tool-lifecycle' },
        version: 'v2',
        recursionLimit: 4,
      },
    );
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toEqual({ siteCode: 'SS9900001' });
    expect(fixture.transport).toHaveBeenCalledTimes(2);
    const second = fixture.requests[1].messages;
    expect(second.filter(({ role }) => role === 'tool')).toEqual([
      expect.objectContaining({
        tool_call_id: 'call_fixture_business',
        content: JSON.stringify({
          siteCode: 'SS9900001',
          records: [{ time: '2026-09-17 00:00:00', PM25: 90 }],
        }),
      }),
    ]);
    expect(second.map(({ role }) => role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(second.find(({ role }) => role === 'assistant')?.tool_calls).toEqual([
      expect.objectContaining({ id: 'call_fixture_business' }),
    ]);
  });

  test('empty first response retries only the model with identical evidence, schemas and settings', async () => {
    const fixture = sdkFixture(['empty', 'valid_call'], true);
    const before = fixture.messages.map((message) => message.toDict());
    const result = assistant(await fixture.invoke());
    expect(fixture.transport).toHaveBeenCalledTimes(2);
    expect(fixture.requests).toHaveLength(2);
    expect(fixture.requests[1]).toEqual(fixture.requests[0]);
    expect(fixture.requests[1].tools).toHaveLength(7);
    expect(fixture.requests[1].max_tokens).toBe(99999);
    expect(fixture.requests[1].reasoning_effort).toBe('low');
    expect(fixture.requests[1].thinking).toEqual({ type: 'enabled' });
    expect(fixture.requests[1].messages[0]).toMatchObject({ role: 'system' });
    expect(fixture.requests[1].messages[0].content).toContain(fixtureInstructions);
    expect(fixture.requests[1].messages.filter(({ role }) => role === 'tool')).toEqual(
      Array.from({ length: 3 }, (_, index) =>
        expect.objectContaining({
          role: 'tool',
          tool_call_id: `search_${index}`,
          content: JSON.stringify({ found: 2, fixtureEvidence: `unchanged_${index}` }),
        }),
      ),
    );
    expect(fixture.messages.map((message) => message.toDict())).toEqual(before);
    expect(fixture.state.loaded.size).toBe(6);
    expect(result.tool_calls).toHaveLength(1);
    expect(result.tool_calls?.[0].args).toEqual({ siteCode: 'SS9900001' });
  });

  test('two empty tool responses stop with a protocol error after exactly two requests', async () => {
    const fixture = sdkFixture(['empty', 'empty'], true);
    await expect(fixture.invoke()).rejects.toMatchObject({ code: 'MODEL_INVALID_TOOL_RESPONSE' });
    expect(fixture.transport).toHaveBeenCalledTimes(2);
    expect(fixture.requests[1]).toEqual(fixture.requests[0]);
  });

  test('installing the guard twice remains idempotent and cannot multiply retries', async () => {
    const fixture = sdkFixture(['empty', 'empty'], true);
    installModelResponseGuard(fixture.graph.agentContexts.get('fixture')!, {
      provider: Providers.OPENAI,
      model: 'glm-5.3-flash',
    });
    await expect(fixture.invoke()).rejects.toMatchObject({ code: 'MODEL_INVALID_TOOL_RESPONSE' });
    expect(fixture.transport).toHaveBeenCalledTimes(2);
    expect(fixture.requests[1]).toEqual(fixture.requests[0]);
  });

  test('non-streaming JSON completion recovers once with an unchanged request', async () => {
    const fixture = sdkFixture(['empty', 'valid_call'], true, false);
    const result = assistant(await fixture.invoke());
    expect(fixture.transport).toHaveBeenCalledTimes(2);
    expect(fixture.requests[0].stream).toBe(false);
    expect(fixture.requests[1]).toEqual(fixture.requests[0]);
    expect(fixture.requests[1].messages[0].content).toContain(fixtureInstructions);
    expect(result.tool_calls).toHaveLength(1);
    expect(result.tool_calls?.[0].args).toEqual({ siteCode: 'SS9900001' });
  });

  test('a valid Tool request is returned once without replaying the model', async () => {
    const fixture = sdkFixture(['valid_call'], true);
    const result = assistant(await fixture.invoke());
    expect(result.tool_calls).toHaveLength(1);
    expect(fixture.transport).toHaveBeenCalledTimes(1);
  });

  test.each(['invalid_json', 'text_without_call', 'reasoning_without_call'] as const)(
    'rejects %s without replay once any response channel is observable',
    async (kind) => {
      const fixture = sdkFixture([kind], true);
      await expect(fixture.invoke()).rejects.toMatchObject({ code: 'MODEL_INVALID_TOOL_RESPONSE' });
      expect(fixture.transport).toHaveBeenCalledTimes(1);
    },
  );

  test('ordinary final text and stop finish remain unchanged with the guard installed', async () => {
    const fixture = sdkFixture(['text_stop'], true);
    const result = assistant(await fixture.invoke());
    expect(result.content).toBe('Fixture provider text preserved exactly.');
    expect(fixture.transport).toHaveBeenCalledTimes(1);
  });

  test('an aborted signal prevents any model request', async () => {
    const controller = new AbortController();
    const reason = new Error('Fixture user abort');
    controller.abort(reason);
    const fixture = sdkFixture(['empty'], true);
    await expect(fixture.invoke({ signal: controller.signal })).rejects.toBe(reason);
    expect(fixture.transport).not.toHaveBeenCalled();
  });

  test('stream mode discards the empty first attempt and yields the successful retry once', async () => {
    const fixture = sdkFixture(['empty', 'valid_call']);
    const context = fixture.graph.agentContexts.get('fixture')!;
    const model = initializeModel({
      provider: Providers.OPENAI,
      clientOptions: context.clientOptions,
      tools: context.getToolsForBinding(),
    }) as Runnable<BaseMessage[], AIMessageChunk>;
    const guard = new ModelResponseGuard(model);
    const chunks: AIMessageChunk[] = [];
    for await (const chunk of await guard.stream(fixture.messages)) chunks.push(chunk);
    const result = chunks.reduce((combined, chunk) => combined.concat(chunk));
    expect(fixture.transport).toHaveBeenCalledTimes(2);
    expect(fixture.requests[1]).toEqual(fixture.requests[0]);
    expect(result.tool_calls).toHaveLength(1);
    expect(
      chunks.filter((chunk) => chunk.response_metadata.finish_reason === 'tool_calls'),
    ).toHaveLength(1);
    expect(result.tool_calls?.[0].args).toEqual({ siteCode: 'SS9900001' });
  });
});

describe('unfinished business task continuation', () => {
  test('an empty corrective response retains the same single protocol retry allowance without replaying Tool evidence', async () => {
    const fixture = sdkFixture(
      ['text_stop', 'empty', 'valid_call'],
      true,
      true,
      'before',
      () => 'LOREHELM_UNFINISHED_TASK fixture',
    );
    const result = assistant(await fixture.invoke());
    expect(result.tool_calls).toHaveLength(1);
    expect(fixture.transport).toHaveBeenCalledTimes(3);
    expect(fixture.requests[2]).toEqual(fixture.requests[1]);
  });

  test('the real SDK graph continues after premature final text, executes the new call once and finishes normally', async () => {
    const fixture = sdkFixture(['text_stop', 'valid_call', 'text_stop']);
    const execute = jest.fn(async ({ siteCode }: { siteCode: string }) =>
      JSON.stringify({ siteCode, records: [{ AQI: 59 }] }),
    );
    const business = new DynamicStructuredTool({
      name: 'fixture_business',
      description: 'Read requested evidence.',
      schema: z.object({ siteCode: z.string() }),
      func: execute,
    });
    const run = await Run.create({
      runId: 'unfinished-business-task',
      graphConfig: {
        type: 'standard',
        agents: [
          {
            agentId: 'fixture',
            provider: Providers.OPENAI,
            tools: [business],
            instructions: fixtureInstructions,
            clientOptions: fixture.graph.agentContexts.get('fixture')!.clientOptions,
          },
        ],
      },
      returnContent: true,
    });
    let reminded = false;
    installModelResponseGuard(run.Graph!.agentContexts.get('fixture')!, {}, () => {
      if (reminded) return;
      reminded = true;
      return 'LOREHELM_UNFINISHED_TASK fixture authorized source';
    });
    await run.processStream(
      { messages: [new HumanMessage('Read requested fixture evidence.')] },
      { configurable: { thread_id: 'unfinished-business-task' }, version: 'v2', recursionLimit: 4 },
    );
    expect(execute).toHaveBeenCalledTimes(1);
    expect(fixture.transport).toHaveBeenCalledTimes(3);
    expect(fixture.requests[2].messages.filter(({ role }) => role === 'tool')).toHaveLength(1);
  });

  test.each([true, false])(
    'SDK stream=%s receives one planning correction and retains prior Tool evidence',
    async (streaming) => {
      const continuation = jest.fn(() => 'LOREHELM_UNFINISHED_TASK fixture authorized source');
      const fixture = sdkFixture(
        ['text_stop', 'valid_call'],
        true,
        streaming,
        'before',
        continuation,
      );
      const result = assistant(await fixture.invoke());
      expect(result.tool_calls).toHaveLength(1);
      expect(fixture.requests).toHaveLength(2);
      expect(fixture.requests[1].tools).toEqual(fixture.requests[0].tools);
      expect(fixture.requests[1].messages.filter(({ role }) => role === 'tool')).toEqual(
        fixture.requests[0].messages.filter(({ role }) => role === 'tool'),
      );
      expect(JSON.stringify(fixture.requests[1].messages)).toContain('LOREHELM_UNFINISHED_TASK');
      expect(continuation).toHaveBeenCalledTimes(1);
    },
  );

  test('stream continuation emits only the final finish marker and preserves valid Tool calls', async () => {
    const fixture = sdkFixture(['text_stop', 'valid_call']);
    const context = fixture.graph.agentContexts.get('fixture')!;
    const model = initializeModel({
      provider: Providers.OPENAI,
      clientOptions: context.clientOptions,
    }).bindTools(context.getToolsForBinding());
    const guard = new ModelResponseGuard(model, {}, () => 'LOREHELM_UNFINISHED_TASK fixture');
    let combined: AIMessageChunk | undefined;
    for await (const chunk of await guard.stream(fixture.messages))
      combined = combined ? combined.concat(chunk) : chunk;
    expect(combined?.response_metadata.finish_reason).toBe('tool_calls');
    expect(combined?.tool_calls).toHaveLength(1);
    expect(fixture.transport).toHaveBeenCalledTimes(2);
  });

  test('one continuation is bounded even when the model still finalizes without a Tool', async () => {
    const continuation = jest.fn(() => 'LOREHELM_UNFINISHED_TASK fixture');
    const fixture = sdkFixture(['text_stop', 'text_stop'], true, false, 'before', continuation);
    expect(assistant(await fixture.invoke()).content).toBeTruthy();
    expect(fixture.transport).toHaveBeenCalledTimes(2);
    expect(continuation).toHaveBeenCalledTimes(1);
  });

  test.each(['length', 'content_filter'])(
    'finish=%s never triggers task continuation',
    async (finishReason) => {
      const continuation = jest.fn(() => 'should not run');
      const model = RunnableLambda.from(
        async () =>
          new AIMessageChunk({
            content: 'partial answer',
            response_metadata: { finish_reason: finishReason },
          }),
      );
      const guard = new ModelResponseGuard(model, {}, continuation);
      expect(
        (await guard.invoke([new HumanMessage('fixture')])).response_metadata.finish_reason,
      ).toBe(finishReason);
      expect(continuation).not.toHaveBeenCalled();
    },
  );
});

describe('response channels forbid unsafe replay', () => {
  test.each([
    {
      label: 'raw Tool payload',
      message: new AIMessageChunk({
        content: '',
        additional_kwargs: {
          tool_calls: [
            { id: 'partial_raw', type: 'function', function: { arguments: 'not-json' } },
          ],
        },
        response_metadata: { finish_reason: 'tool_calls' },
      }),
    },
    {
      label: 'invalid Tool payload',
      message: Object.assign(
        new AIMessageChunk({
          content: '',
          response_metadata: { finish_reason: 'tool_calls' },
        }),
        {
          invalid_tool_calls: [
            {
              id: 'partial_invalid',
              name: 'fixture_tool',
              args: 'not-json',
              error: 'Fixture invalid JSON',
              type: 'invalid_tool_call' as const,
            },
          ],
        },
      ),
    },
    {
      label: 'partial Tool chunks',
      message: new AIMessageChunk({
        content: '',
        tool_call_chunks: [{ args: '', index: 0, type: 'tool_call_chunk' }],
        response_metadata: { finish_reason: 'tool_calls' },
      }),
    },
  ])('$label is rejected without a second model invocation', async ({ message }) => {
    const invoke = jest.fn(async () => message);
    const guard = new ModelResponseGuard(RunnableLambda.from(invoke));
    await expect(guard.invoke([new HumanMessage('Fixture evidence')])).rejects.toBeInstanceOf(
      InvalidModelToolResponseError,
    );
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  test('abort after an empty first response prevents the retry', async () => {
    const controller = new AbortController();
    const reason = new Error('Fixture abort before retry');
    const invoke = jest.fn(async () => {
      controller.abort(reason);
      return new AIMessageChunk({
        content: '',
        response_metadata: { finish_reason: 'tool_calls' },
      });
    });
    const guard = new ModelResponseGuard(RunnableLambda.from(invoke));
    await expect(
      guard.invoke([new HumanMessage('Fixture evidence')], { signal: controller.signal }),
    ).rejects.toBe(reason);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  test('abort at stream EOF preserves the signal reason and never retries', async () => {
    const controller = new AbortController();
    const reason = new Error('Fixture stream EOF abort');
    let calls = 0;
    const model = RunnableLambda.from(async function* () {
      calls++;
      yield new AIMessageChunk({
        content: '',
        response_metadata: { finish_reason: 'tool_calls' },
      });
      controller.abort(reason);
    });
    const guard = new ModelResponseGuard(model);
    const collect = async () => {
      const chunks: AIMessageChunk[] = [];
      for await (const chunk of await guard.stream([new HumanMessage('Fixture evidence')], {
        signal: controller.signal,
      }))
        chunks.push(chunk);
      return chunks;
    };
    await expect(collect()).rejects.toBe(reason);
    expect(calls).toBe(1);
  });
});
