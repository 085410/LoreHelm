jest.mock('@langchain/mistralai', () => ({}));
import { Providers, StandardGraph, Run } from '@librechat/agents';
import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import { z } from 'zod';
import {
  AIMessageChunk,
  HumanMessage,
  ToolMessage,
  isAIMessage,
  isToolMessage,
} from '@librechat/agents/langchain/messages';
import { ToolMessageChunk, SystemMessageChunk } from '@langchain/core/messages';
import type { BaseMessage } from '@librechat/agents/langchain/messages';
import type { ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions';
import { installInvocationGuard } from '../../src/agents/invocation';
import { modelMessageDiagnostics } from '../../src/agents/completion';
import { LIMITED_TOOL_SCOPE, OMITTED_TOOL_SCOPE } from '../../src/agents/toolBudget';

function assertPairedRequest(messages: ChatCompletionCreateParamsNonStreaming['messages']): void {
  const pending = new Set<string>();
  for (const message of messages) {
    if (message.role === 'tool') {
      expect(pending.delete(message.tool_call_id)).toBe(true);
      continue;
    }
    expect(pending.size).toBe(0);
    if (message.role === 'assistant')
      for (const call of message.tool_calls ?? []) pending.add(call.id);
  }
  expect(pending.size).toBe(0);
}

function currentTurn(): BaseMessage[] {
  return [
    new HumanMessage('查询最近的报警记录'),
    new AIMessageChunk({
      id: 'assistant-search',
      content: '我先查对应接口。',
      additional_kwargs: { reasoning_content: 'fixture reasoning, not for logs' },
      response_metadata: { finish_reason: 'tool_calls' },
      usage_metadata: { input_tokens: 12, output_tokens: 15, total_tokens: 27 },
      tool_calls: [
        { id: 's1', name: 'tool_search', args: { query: '报警' } },
        { id: 's2', name: 'tool_search', args: { query: '最新记录' } },
      ],
    }),
    new ToolMessage({ id: 'result1', content: '{"found":0}', tool_call_id: 's1' }),
    new ToolMessage({
      id: 'result2',
      content: '{"found":2}',
      tool_call_id: 's2',
      artifact: { source: 'fixture artifact' },
      status: 'success',
    }),
  ];
}

describe('provider tool message protocol', () => {
  test.each([
    { window: 1_048_576, maxOutput: 393_216, inputLimit: 635_360 },
    { window: Infinity, maxOutput: undefined, inputLimit: 900_000 },
  ])(
    'DeepSeek continues oversized MCP results with input limit $inputLimit',
    async ({ window, maxOutput, inputLimit }) => {
      const recordCount = 50_000;
      const large = JSON.stringify({
        data: {
          rows: Array.from({ length: recordCount }, (_, id) => ({
            id,
            city: '长沙',
            detail: '报警观察记录'.repeat(8),
          })),
        },
      });
      expect(Buffer.byteLength(large)).toBeGreaterThan(8 * 1024 * 1024);
      expect(Buffer.byteLength(large)).toBeLessThan(16 * 1024 * 1024);
      const opaque = '无法按结构读取的工具数据'.repeat(90_000);
      const small = '{"cities":["长沙"]}';
      const rowCost = (text: string) => Math.ceil(Buffer.byteLength(text, 'utf8') * 0.4);
      const transport = jest.fn(async (_url: string, options: { body?: string }) => {
        const request: ChatCompletionCreateParamsNonStreaming = JSON.parse(options.body ?? '{}');
        assertPairedRequest(request.messages);
        expect(request.max_tokens).toBe(maxOutput);
        expect(rowCost(JSON.stringify(request.messages))).toBeLessThan(inputLimit);
        expect(rawToolCost).toBeGreaterThan(inputLimit);
        expect(request.messages[0].content).toContain(LIMITED_TOOL_SCOPE);
        expect(request.messages[0].content).toContain('已超出本次模型输入预算');
        expect(request.messages[0].content).toContain('裁剪后保留的示例记录');
        expect(request.messages[0].content).toContain(OMITTED_TOOL_SCOPE);
        const received = request.messages.filter((m) => m.role === 'tool');
        expect(received).toHaveLength(3);
        expect(received[0].content).toBe(small);
        expect(JSON.parse(String(received[1].content))).toEqual({
          partial: true,
          retainedRecords: 0,
          message: OMITTED_TOOL_SCOPE,
        });
        const clipped = JSON.parse(String(received[2].content));
        expect(clipped).toMatchObject({
          partial: true,
          recordsInResponse: recordCount,
          message: LIMITED_TOOL_SCOPE,
        });
        expect(clipped.retainedRecords).toBe(clipped.records.length);
        expect(clipped.retainedRecords).toBeGreaterThan(0);
        expect(clipped.retainedRecords).toBeLessThan(recordCount);
        expect(clipped.records[0]).toMatchObject({ id: 0, city: '长沙' });
        return new Response(
          JSON.stringify({
            id: 'fit',
            object: 'chat.completion',
            created: 1,
            model: 'deepseek-flash',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: '已根据部分报警记录完成分析。' },
                finish_reason: 'stop',
              },
            ],
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      });
      const graph = new StandardGraph({
        agents: [
          {
            agentId: 'wire',
            provider: Providers.DEEPSEEK,
            instructions: '保留用户查询口径。',
            tools: [],
            clientOptions: {
              model: 'deepseek-flash',
              apiKey: 'fixture-only',
              streaming: false,
              maxRetries: 0,
              maxTokens: maxOutput,
              configuration: { baseURL: 'http://fixture.invalid/v1', fetch: transport },
            },
          },
        ],
      });
      const context = graph.agentContexts.get('wire')!;
      context.tokenCounter = (m) => Math.ceil(Buffer.byteLength(String(m.content), 'utf8') / 3);
      installInvocationGuard(
        context,
        window,
        {},
        {
          query: '湖南全年报警',
          contextLimit: window,
          serviceDefault: maxOutput,
        },
      );
      graph.resetValues();
      const toolResults = [small, opaque, large + '\n\n{"lorehelmResultPolicy":{}}'];
      const rawToolCost = rowCost(JSON.stringify(toolResults));
      const messages = [
        new HumanMessage('筛查湖南全年报警'),
        new AIMessageChunk({
          content: '',
          additional_kwargs: { reasoning_content: 'fixture reasoning' },
          tool_calls: toolResults.map((_, i) => ({
            id: `call-${i}`,
            name: 'TOOL_AIR_ALARM_DATA_mcp_hunan-air-quality',
            args: {},
          })),
        }),
        ...toolResults.map((content, i) => new ToolMessage({ content, tool_call_id: `call-${i}` })),
      ];
      const result = await graph.createCallModel('wire')(
        { messages } as Parameters<ReturnType<typeof graph.createCallModel>>[0],
        {
          configurable: { run_id: 'oversized-fixture', thread_id: 'oversized-fixture' },
          metadata: { langgraph_node: 'agent=wire', langgraph_step: 1 },
        },
      );
      expect(result.messages?.at(-1)?.content).toBe('已根据部分报警记录完成分析。');
      expect(transport).toHaveBeenCalledTimes(1);
      expect(messages.filter(isToolMessage).map((m) => m.content)).toEqual(toolResults);
    },
    30000,
  );

  test.each([Providers.DEEPSEEK, Providers.OPENAI])(
    '%s actual HTTP payload preserves streamed parallel tool calls and reasoning after SDK reset',
    async (provider) => {
      const requests: ChatCompletionCreateParamsNonStreaming[] = [];
      const transport = jest.fn(async (_url: string, options: { body?: string }) => {
        const request: ChatCompletionCreateParamsNonStreaming = JSON.parse(options.body ?? '{}');
        requests.push(request);
        assertPairedRequest(request.messages);
        return new Response(
          JSON.stringify({
            id: 'fixture-final',
            object: 'chat.completion',
            created: 1,
            model: 'fixture-model',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'fixture结果' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      });
      const graph = new StandardGraph({
        agents: [
          {
            agentId: 'wire',
            provider,
            tools: [],
            instructions: 'Fixture business rules.',
            clientOptions: {
              model: 'fixture-model',
              apiKey: 'fixture-only',
              streaming: false,
              maxRetries: 0,
              maxTokens: 12288,
              configuration: { baseURL: 'http://fixture.invalid/v1', fetch: transport },
            },
          },
        ],
      });
      const context = graph.agentContexts.get('wire')!;
      installInvocationGuard(context, 1048576);
      graph.resetValues();
      const messages = currentTurn();
      const snapshot = messages.map((message) => message.toDict());
      const result = await graph.createCallModel('wire')(
        { messages } as Parameters<ReturnType<typeof graph.createCallModel>>[0],
        {
          configurable: { run_id: `fixture-${provider}`, thread_id: `fixture-${provider}` },
          metadata: { langgraph_node: 'agent=wire', langgraph_step: 1 },
        },
      );
      expect(requests).toHaveLength(1);
      const wire = requests[0].messages;
      expect(wire.map((message) => message.role)).toEqual([
        'system',
        'user',
        'assistant',
        'tool',
        'tool',
      ]);
      expect(wire[0].content).toContain('LOREHELM_RESPONSE_CONTINUITY_V1');
      expect(wire[0].content).toContain('Visible assistant text already exists');
      const assistant = wire.find((message) => message.role === 'assistant');
      expect(assistant?.tool_calls).toEqual([
        {
          id: 's1',
          type: 'function',
          function: { name: 'tool_search', arguments: '{"query":"报警"}' },
        },
        {
          id: 's2',
          type: 'function',
          function: { name: 'tool_search', arguments: '{"query":"最新记录"}' },
        },
      ]);
      if (provider === Providers.DEEPSEEK)
        expect(assistant).toHaveProperty('reasoning_content', 'fixture reasoning, not for logs');
      expect(result.messages?.at(-1)?.response_metadata?.finish_reason).toBe('stop');
      expect(messages.map((message) => message.toDict())).toEqual(snapshot);
    },
  );

  test.each([Providers.DEEPSEEK, Providers.OPENAI])(
    '%s real streaming provider round-trip executes parallel tools then sends a valid continuation',
    async (provider) => {
      const requests: ChatCompletionCreateParamsNonStreaming[] = [];
      const transport = jest.fn(async (_url: string, options: { body?: string }) => {
        const request: ChatCompletionCreateParamsNonStreaming = JSON.parse(options.body ?? '{}');
        requests.push(request);
        assertPairedRequest(request.messages);
        const searching = requests.length === 1;
        const chunks = [
          {
            delta: {
              role: 'assistant',
              content: searching ? '我先查对应接口。' : '查询结果如下。',
              ...(provider === Providers.DEEPSEEK
                ? { reasoning_content: 'fixture reasoning' }
                : {}),
            },
            finish_reason: null,
          },
          ...(searching
            ? [
                {
                  delta: {
                    tool_calls: ['s1', 's2'].map((id, index) => ({
                      index,
                      id,
                      type: 'function',
                      function: {
                        name: 'tool_search',
                        arguments: JSON.stringify({ query: `fixture-${index}` }),
                      },
                    })),
                  },
                  finish_reason: null,
                },
              ]
            : []),
          { delta: {}, finish_reason: searching ? 'tool_calls' : 'stop' },
        ];
        const sse =
          chunks
            .map(
              (chunk) =>
                `data: ${JSON.stringify({
                  id: `fixture-${requests.length}`,
                  object: 'chat.completion.chunk',
                  created: 1,
                  model: 'fixture-model',
                  choices: [{ index: 0, ...chunk }],
                })}\n\n`,
            )
            .join('') + 'data: [DONE]\n\n';
        return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      });
      let toolExecutions = 0;
      const search = new DynamicStructuredTool({
        name: 'tool_search',
        description: 'Fixture tool discovery.',
        schema: z.object({ query: z.string() }),
        func: async () => {
          toolExecutions++;
          return '{"found":1}';
        },
      });
      const run = await Run.create({
        runId: `stream-${provider}`,
        graphConfig: {
          type: 'standard',
          agents: [
            {
              agentId: 'wire',
              provider,
              tools: [search],
              instructions: 'Fixture rules.',
              clientOptions: {
                model: 'fixture-model',
                apiKey: 'fixture-only',
                streaming: true,
                maxRetries: 0,
                configuration: { baseURL: 'http://fixture.invalid/v1', fetch: transport },
              },
            },
          ],
        },
        returnContent: true,
        skipCleanup: true,
      });
      installInvocationGuard(run.Graph!.agentContexts.get('wire')!, 1048576);
      await run.processStream(
        { messages: [new HumanMessage('查询最近的报警记录')] },
        { configurable: { thread_id: `stream-${provider}` }, version: 'v2', recursionLimit: 4 },
      );
      expect(requests).toHaveLength(2);
      expect(toolExecutions).toBe(2);
      const continuation = requests[1].messages;
      expect(continuation.map((message) => message.role)).toEqual([
        'system',
        'user',
        'assistant',
        'tool',
        'tool',
      ]);
      expect(continuation[0].content).toContain('Visible assistant text already exists');
      expect(continuation.find((message) => message.role === 'assistant')?.tool_calls).toHaveLength(
        2,
      );
      if (provider === Providers.DEEPSEEK)
        expect(continuation.find((message) => message.role === 'assistant')).toHaveProperty(
          'reasoning_content',
          'fixture reasoning',
        );
    },
  );

  test('compaction retains current call/result pairs, IDs, artifacts and provider metadata', () => {
    const current = currentTurn();
    const old = Array.from({ length: 20 }, (_, index) => [
      new HumanMessage(`旧问题${index}`),
      new AIMessageChunk({
        content: '旧说明'.repeat(150),
        tool_calls: [{ id: `old-${index}`, name: 'query', args: {} }],
        additional_kwargs: { reasoning_content: 'old reasoning'.repeat(100) },
      }),
      new ToolMessage({ content: 'old payload'.repeat(200), tool_call_id: `old-${index}` }),
    ]).flat();
    const messages = [...old, ...current];
    const snapshot = messages.map((message) => message.toDict());
    const context: Parameters<typeof installInvocationGuard>[0] = { getToolsForBinding: () => [] };
    installInvocationGuard(context, 32768);
    const pruned = context.pruneMessages!({ messages }).context;
    const transcript = pruned.filter((message) => !message.additional_kwargs.lorehelmResultPolicy);
    expect(transcript.length).toBeLessThan(messages.length);
    const assistant = transcript.find((message) => message.id === 'assistant-search');
    expect(assistant && isAIMessage(assistant)).toBe(true);
    expect(assistant).toMatchObject({
      tool_calls: (current[1] as AIMessageChunk).tool_calls,
      additional_kwargs: { reasoning_content: 'fixture reasoning, not for logs' },
      response_metadata: { finish_reason: 'tool_calls' },
      usage_metadata: { input_tokens: 12, output_tokens: 15, total_tokens: 27 },
    });
    expect(transcript.find((message) => message.id === 'result2')).toMatchObject({
      tool_call_id: 's2',
      artifact: { source: 'fixture artifact' },
      status: 'success',
    });
    expect(modelMessageDiagnostics([transcript])).toMatchObject({
      orphanToolResultCount: 0,
      unansweredToolCallCount: 0,
    });
    expect(messages.map((message) => message.toDict())).toEqual(snapshot);
  });

  test('chunk and cross-package roles survive; diagnostics detect missing or interrupted calls without content', () => {
    const context: Parameters<typeof installInvocationGuard>[0] = { getToolsForBinding: () => [] };
    installInvocationGuard(context, 1048576);
    const result = context.pruneMessages!({
      messages: [
        new SystemMessageChunk('Fixture system'),
        new HumanMessage('fixture'),
        new AIMessageChunk({ content: '', tool_calls: [{ id: 'c', name: 'query', args: {} }] }),
        new ToolMessageChunk({ content: 'private fixture', tool_call_id: 'c' }),
      ],
    });
    expect(result.context.map((message) => message.getType())).toEqual([
      'system',
      'human',
      'ai',
      'tool',
      'system',
    ]);
    expect(result.context[3] && isToolMessage(result.context[3])).toBe(true);
    expect(modelMessageDiagnostics([result.context])).toMatchObject({
      assistantToolCallCount: 1,
      toolResultCount: 1,
      orphanToolResultCount: 0,
      unansweredToolCallCount: 0,
    });
    const broken = modelMessageDiagnostics([
      [currentTurn()[1], new HumanMessage('gap'), currentTurn()[2]],
    ]);
    expect(broken).toMatchObject({ orphanToolResultCount: 1, unansweredToolCallCount: 2 });
    expect(JSON.stringify(broken)).not.toMatch(/fixture|reasoning|tool_search|s1/);
  });
});
