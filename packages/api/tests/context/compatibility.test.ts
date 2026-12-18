jest.mock('@langchain/mistralai', () => ({}));

import { z } from 'zod';
import { Run, Providers, StandardGraph } from '@librechat/agents';
import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import { AIMessage, HumanMessage, ToolMessage } from '@librechat/agents/langchain/messages';
import type { ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions';
import type { LCTool } from '@librechat/agents';
import { installInvocationGuard } from '../../src/agents/invocation';
import { compactConversation } from '../../src/agents/history';
import { mainOutputPlan } from '../../src/agents/delivery';
import { allocateMainOutput } from '../../src/agents/allocation';

type WireRequest = ChatCompletionCreateParamsNonStreaming;
type FixtureCall = { id: string; name: string; args: { query: string } | { siteCode: string } };

const rawEvidence = Array.from(
  { length: 3200 },
  (_, index) => `record=${String(index).padStart(5, '0')};value=${index};source=fixture\n`,
).join('');

function assertPaired(messages: WireRequest['messages']): void {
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

function streamingReply(invocation: number, calls: FixtureCall[]): Response {
  const chunks = [
    {
      delta: { role: 'assistant', content: calls.length ? '' : 'Fixture analysis complete.' },
      finish_reason: null,
    },
    ...(calls.length
      ? [
          {
            delta: {
              tool_calls: calls.map((call, index) => ({
                index,
                id: call.id,
                type: 'function',
                function: { name: call.name, arguments: JSON.stringify(call.args) },
              })),
            },
            finish_reason: null,
          },
        ]
      : []),
    { delta: {}, finish_reason: calls.length ? 'tool_calls' : 'stop' },
  ];
  const body = chunks
    .map(
      (chunk) =>
        `data: ${JSON.stringify({
          id: `compatibility-${invocation}`,
          object: 'chat.completion.chunk',
          created: 1,
          model: 'future-compatible-model',
          choices: [{ index: 0, ...chunk }],
        })}\n\n`,
    )
    .join('');
  return new Response(`${body}data: [DONE]\n\n`, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

describe('model capacity compatibility', () => {
  test('unknown capacity preserves complete historical evidence, metadata and current input', () => {
    const rows = JSON.stringify(
      Array.from({ length: 800 }, (_, index) => ({
        source: 'fixture repeated metadata kept in its original representation',
        value: index,
      })),
    );
    const messages = [
      { role: 'user', content: 'Previous question' },
      {
        role: 'assistant',
        content: '',
        additional_kwargs: { reasoning_content: 'Previous provider reasoning' },
        tool_calls: [{ id: 'historical-call', name: 'fixture_tool', args: {} }],
      },
      { role: 'tool', tool_call_id: 'historical-call', content: rawEvidence },
      {
        role: 'assistant',
        content: [
          { type: 'knowledge_context', text: 'Previous explicit source evidence' },
          { type: 'text', text: 'Previous response' },
        ],
        tool_calls: [{ id: 'structured-call', name: 'fixture_tool', args: {} }],
      },
      { role: 'tool', tool_call_id: 'structured-call', content: rows },
      { role: 'user', content: 'Continue using every original observation.' },
    ];
    const before = structuredClone(messages);
    const result = compactConversation({ messages, contextWindow: Infinity, reserved: 24929 });
    expect(rawEvidence.length).toBeGreaterThan(50000);
    expect(result.messages).toEqual(before);
    expect(result.messages).not.toBe(messages);
    expect(result.messages[1]).not.toBe(messages[1]);
    expect(messages).toEqual(before);
    expect(result.diagnostics).toMatchObject({
      compactionMode: 'NONE',
      removedTurns: 0,
      removedToolResultBytes: 0,
      removedTextBytes: 0,
      removedExecutionMetadataBytes: 0,
      removedKnowledgeBytes: 0,
    });
  });

  test('the reported 24929 reserved plus 5770 estimated units never blocks on a 93 percent heuristic', () => {
    const messages = [{ role: 'user', content: 'Fixture current task after tool discovery' }];
    const result = compactConversation({
      messages,
      contextWindow: 32000,
      reserved: 24929,
      countTokens: () => 5770,
    });
    expect(result.messages).toEqual(messages);
    expect(result.diagnostics.removedTurns).toBe(0);
    expect(result.diagnostics.afterCompactionUnits).toBe(5770);
  });

  test('unknown output capacity stays provider-owned while declared and explicit caps remain', () => {
    const input = { query: 'Prepare the report', contextLimit: Infinity };
    expect(mainOutputPlan(input).maxTokens).toBeUndefined();
    expect(mainOutputPlan({ ...input, providerMax: 128000 }).maxTokens).toBe(128000);
    expect(mainOutputPlan({ ...input, configured: 12000 }).maxTokens).toBe(12000);
    expect(mainOutputPlan({ ...input, providerMax: 8000, configured: 12000 }).maxTokens).toBe(8000);
    expect(mainOutputPlan({ ...input, contextLimit: 32000, providerMax: 128000 }).maxTokens).toBe(
      128000,
    );
  });

  test('binding an unknown model clears stale output limits from every SDK parameter position', () => {
    const options = {
      maxTokens: 8000,
      maxOutputTokens: 8000,
      maxCompletionTokens: 8000,
      modelKwargs: {
        max_tokens: 8000,
        max_completion_tokens: 8000,
        max_output_tokens: 8000,
        thinking: { type: 'enabled' },
      },
    };
    allocateMainOutput(options, { query: 'Fixture report', contextLimit: Infinity });
    expect(options.maxTokens).toBeUndefined();
    expect(options.maxOutputTokens).toBeUndefined();
    expect(options.maxCompletionTokens).toBeUndefined();
    expect(options.modelKwargs).toEqual({ thinking: { type: 'enabled' } });
  });

  test('SDK reset restores pass-through before model binding instead of default pruning', () => {
    const graph = new StandardGraph({
      agents: [
        {
          agentId: 'reset',
          provider: Providers.OPENAI,
          maxContextTokens: Infinity,
          tools: [],
          clientOptions: { apiKey: 'fixture-only', model: 'future-compatible-model' },
        },
      ],
    });
    const context = graph.agentContexts.get('reset')!;
    installInvocationGuard(context, Infinity);
    const guard = context.pruneMessages;
    graph.resetValues();
    expect(context.pruneMessages).toBeUndefined();
    context.getToolsForBinding();
    expect(context.pruneMessages).toBe(guard);
    const messages = [
      new HumanMessage('Fixture original request'),
      new AIMessage({ content: '', tool_calls: [{ id: 'large', name: 'fixture_tool', args: {} }] }),
      new ToolMessage({ tool_call_id: 'large', content: rawEvidence }),
    ];
    const snapshot = messages.map((message) => message.toDict());
    const result = context.pruneMessages!({ messages });
    expect(
      result.context
        .filter((message) => !message.additional_kwargs.lorehelmResultPolicy)
        .map((message) => message.toDict()),
    ).toEqual(snapshot);
    expect(result.messagesToRefine).toBeUndefined();
    expect(result.contextBudget).toBeUndefined();
    expect(result.remainingContextTokens).toBeUndefined();
    expect(messages.map((message) => message.toDict())).toEqual(snapshot);
  });

  test('four discovery rounds grow schemas and retain a large third-round Tool result over actual SDK HTTP requests', async () => {
    const requests: WireRequest[] = [];
    const executed: string[] = [];
    let discover: (names: string[]) => void = () => {
      throw new Error('Fixture graph not initialized');
    };
    const definitions: LCTool[] = Array.from({ length: 8 }, (_, index) => ({
      name: `fixture_data_${index}`,
      description: `Fixture data source ${index}. ${'Schema description '.repeat(120)}`,
      parameters: {
        type: 'object',
        properties: { siteCode: { type: 'string' } },
        required: ['siteCode'],
      },
      defer_loading: true,
    }));
    const search = new DynamicStructuredTool({
      name: 'tool_search',
      description: 'Discover the next fixture tool pair.',
      schema: z.object({ query: z.string() }),
      func: async ({ query }) => {
        const round = Number(query);
        const names = definitions.slice((round - 1) * 2, round * 2).map(({ name }) => name);
        discover(names);
        executed.push(`search_${round}`);
        return JSON.stringify({ tools: names });
      },
    });
    const businessTools = definitions.map(
      (definition) =>
        new DynamicStructuredTool({
          name: definition.name,
          description: definition.description,
          schema: z.object({ siteCode: z.string() }),
          func: async ({ siteCode }) => {
            expect(siteCode).toBe('fixture-object');
            executed.push(definition.name);
            return rawEvidence;
          },
        }),
    );
    const transport = jest.fn(async (_url: string, init: { body?: string }) => {
      const request = JSON.parse(init.body ?? '{}') as WireRequest;
      requests.push(request);
      assertPaired(request.messages);
      const round = requests.length;
      if (round > 5) throw new Error('Unexpected fixture model request');
      const calls: FixtureCall[] =
        round <= 4
          ? [{ id: `search_${round}`, name: 'tool_search', args: { query: String(round) } }]
          : [];
      if (round === 3)
        calls.push({
          id: 'raw_evidence',
          name: 'fixture_data_0',
          args: { siteCode: 'fixture-object' },
        });
      return streamingReply(round, calls);
    });
    const run = await Run.create({
      runId: 'capacity-compatibility',
      graphConfig: {
        type: 'standard',
        agents: [
          {
            agentId: 'wire',
            provider: Providers.OPENAI,
            tools: [search, ...businessTools],
            toolRegistry: new Map(definitions.map((definition) => [definition.name, definition])),
            maxContextTokens: Infinity,
            instructions:
              'Fixture policy: preserve every observation and keep tool sources separate.',
            clientOptions: {
              model: 'future-compatible-model',
              apiKey: 'fixture-only',
              streaming: true,
              maxRetries: 0,
              configuration: { baseURL: 'https://fixture.invalid/v1', fetch: transport },
            },
          },
        ],
      },
      returnContent: true,
      skipCleanup: true,
    });
    const context = run.Graph!.agentContexts.get('wire')!;
    discover = (names) => {
      context.markToolsAsDiscovered(names);
    };
    installInvocationGuard(
      context,
      Infinity,
      {},
      {
        query: 'Search four source groups and report the complete observation window.',
        contextLimit: Infinity,
      },
    );
    await run.processStream(
      { messages: [new HumanMessage('Fixture user request with fixed object and time bounds.')] },
      { configurable: { thread_id: 'capacity-compatibility' }, version: 'v2', recursionLimit: 12 },
    );
    expect(requests).toHaveLength(5);
    expect(requests.map((request) => request.tools?.length)).toEqual([1, 3, 5, 7, 9]);
    expect(executed.filter((name) => name.startsWith('search_'))).toEqual([
      'search_1',
      'search_2',
      'search_3',
      'search_4',
    ]);
    expect(executed.filter((name) => name.startsWith('fixture_data_'))).toEqual(['fixture_data_0']);
    for (const request of requests) {
      expect(request.max_tokens).toBeUndefined();
      expect(request.max_completion_tokens).toBeUndefined();
      expect(request.messages[0].content).toContain('LOREHELM_RESPONSE_CONTINUITY_V1');
    }
    for (const request of requests.slice(3)) {
      const result = request.messages.find(
        (message) => message.role === 'tool' && message.tool_call_id === 'raw_evidence',
      );
      expect(result?.content).toBe(rawEvidence);
      expect(JSON.stringify(request)).not.toContain('[truncated:');
    }
    expect(requests[4].messages.filter((message) => message.role === 'tool')).toHaveLength(5);
  });
});
