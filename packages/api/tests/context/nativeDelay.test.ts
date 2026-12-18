jest.mock('@langchain/mistralai', () => ({}));
import { StandardGraph, Providers } from '@librechat/agents';
import { HumanMessage } from '@librechat/agents/langchain/messages';
import type { Agent } from '@lorehelm/data-provider';
import type { ModelServiceRuntimeConfig, AppConfig } from '@lorehelm/data-schemas';
import type { ServerRequest } from '../../src/types';
import { initializeAgent } from '../../src/agents/initialize';
import { modelServiceToCustomEndpoint } from '../../src/modelServices/service';
import { finalizeDelivery } from '../../src/agents/finalization';
import { startExecutionTrace, executionTrace, flushExecutionTrace } from '../../src/agents/audit';
import * as context from '../../src/modelServices/context';
import { observeNativeSearch } from '../../src/modelServices/nativeProgress';

beforeEach(() =>
  jest
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected outbound request in regression test')),
);
afterEach(() => jest.restoreAllMocks());

test.each([
  [false, false],
  [true, false],
  [true, true],
])(
  'the real DeepSeek provider uses the selected native search protocol (enabled=%s, streaming=%s)',
  async (enabled, streaming) => {
    jest.spyOn(context, 'readModelServiceContextLimit').mockResolvedValue({ context: 1048576 });
    const service = {
      providerId: 'deepseek',
      displayName: 'DeepSeek',
      baseURL: 'https://api.deepseek.com/',
      apiKey: 'fixture-only',
      enabledModels: ['deepseek-v4-pro'],
      discoveredModels: ['deepseek-v4-pro'],
      manualModels: [],
      modelSettings: { 'deepseek-v4-pro': { nativeWebSearch: enabled } },
    } as ModelServiceRuntimeConfig;
    const endpoint = modelServiceToCustomEndpoint(service);
    const appConfig = { endpoints: { custom: [endpoint] } } as AppConfig;
    const request = {
      body: {},
      user: { id: 'owner', tenantId: 'tenant' },
      config: appConfig,
    } as ServerRequest;
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    startExecutionTrace(request.body);
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      const body = String(input).endsWith('/responses')
        ? {
            id: 'resp_fixture',
            object: 'response',
            status: 'completed',
            output: [
              {
                id: 'msg_fixture',
                type: 'message',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: 'fixture answer', annotations: [] }],
              },
            ],
            usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 },
          }
        : {
            id: 'fixture',
            object: 'chat.completion',
            model: 'deepseek-v4-pro',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'fixture answer' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
          };
      if (streaming) {
        const events = [
          { type: 'response.created', response: { id: 'resp_fixture', model: 'deepseek-v4-pro' } },
          { type: 'response.reasoning_text.delta', delta: 'private reasoning fixture' },
          { type: 'response.web_search_call.searching', item_id: 'web_fixture', output_index: 0 },
          {
            type: 'response.output_item.added',
            output_index: 1,
            item: { id: 'msg_fixture', type: 'message', role: 'assistant', content: [] },
          },
          {
            type: 'response.output_text.delta',
            item_id: 'msg_fixture',
            output_index: 1,
            content_index: 0,
            delta: 'fixture answer',
          },
          { type: 'response.completed', response: body },
        ];
        return new Response(
          events
            .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
            .join(''),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      return new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json' },
      });
    });
    const agent = await initializeAgent(
      {
        req: request,
        agent: {
          id: 'fixture',
          provider: 'DeepSeek',
          model: 'deepseek-v4-pro',
          tools: [],
          model_parameters: {},
        } as Agent,
        allowedProviders: new Set(),
        modelExecutionPrincipal: {
          appConfig,
          modelService: service,
          credentialSource: 'MODEL_SERVICE',
        },
      },
      {
        getModelServiceRuntimeConfigById: async () => service,
      } as import('../../src/agents/initialize').InitializeAgentDbMethods,
    );
    const graph = new StandardGraph({
      agents: [
        {
          agentId: agent.id,
          provider: agent.provider as Providers,
          instructions: 'fixture',
          tools: [],
          clientOptions: { ...agent.model_parameters, streaming },
        },
      ],
    });
    const result = await graph.createCallModel(agent.id)(
      { messages: [new HumanMessage('fixture')] } as Parameters<
        ReturnType<typeof graph.createCallModel>
      >[0],
      {
        configurable: { run_id: 'fixture', thread_id: 'fixture' },
        metadata: { langgraph_node: 'agent=fixture', langgraph_step: 0 },
      },
    );
    expect(JSON.stringify(result)).toContain('fixture answer');
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe(
      `https://api.deepseek.com/${enabled ? 'responses' : 'chat/completions'}`,
    );
    if (enabled) expect(requests[0].body.tools).toContainEqual({ type: 'web_search' });
    else expect(JSON.stringify(requests[0].body)).not.toContain('web_search');
    if (streaming) {
      const trace = executionTrace(request.body);
      expect(
        trace?.events.some((e) =>
          e.facts.some((f) => f.key === 'nativeSearchPhase' && f.value === 'RETURNED'),
        ),
      ).toBe(true);
      expect(JSON.stringify(trace)).not.toContain('private reasoning fixture');
      expect(trace?.events.filter((e) => e.type === 'TOOL')).toHaveLength(0);
    }
  },
);

test('fragmented native SSE preserves every byte and reports real phases without recording answer/reasoning content', async () => {
  const scope = {};
  const phases: string[] = [];
  startExecutionTrace(scope, {
    emit: async ({ data }) => {
      const trace = data as { events: Array<{ facts: Array<{ key: string; value: unknown }> }> };
      const phase = trace.events.at(-1)?.facts.find((f) => f.key === 'nativeSearchPhase')?.value;
      if (typeof phase === 'string') phases.push(phase);
    },
  });
  const bytes = new TextEncoder().encode(
    [
      { type: 'response.reasoning_text.delta', delta: 'private 思考' },
      { type: 'response.web_search_call.searching' },
      { type: 'response.output_text.delta', delta: 'answer 正文' },
    ]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join(''),
  );
  let offset = 0;
  const response = await observeNativeSearch(
    scope,
    'responses',
    undefined,
    async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            if (offset === bytes.length) {
              controller.close();
              return;
            }
            controller.enqueue(bytes.slice(offset, offset + 7));
            offset = Math.min(bytes.length, offset + 7);
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
  );
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  await flushExecutionTrace(scope);
  expect(phases).toEqual(
    expect.arrayContaining(['CONNECTING', 'ACCEPTED', 'THINKING', 'SEARCHING', 'TEXT', 'RETURNED']),
  );
  expect(JSON.stringify(executionTrace(scope))).not.toMatch(/private|answer|思考内容|正文内容/);
});

test('native stream cancellation reaches the original reader once and cannot publish success afterwards', async () => {
  const scope = {};
  startExecutionTrace(scope);
  const abort = new AbortController();
  const cancel = jest.fn();
  const send = jest.fn(
    async () =>
      new Response(new ReadableStream({ cancel }), {
        headers: { 'content-type': 'text/event-stream' },
      }),
  );
  const response = await observeNativeSearch(scope, 'responses', abort.signal, send);
  abort.abort();
  await response.body!.cancel();
  expect(send).toHaveBeenCalledTimes(1);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(executionTrace(scope)?.events.at(-1)?.facts).toContainEqual({
    key: 'nativeSearchPhase',
    value: 'CANCELLED',
  });
});

test('native progress is request scoped and HTTP failures do not fabricate search or success', async () => {
  const first = {},
    second = {};
  startExecutionTrace(first);
  startExecutionTrace(second);
  const response = await observeNativeSearch(
    first,
    'responses',
    undefined,
    async () => new Response('failure', { status: 503 }),
  );
  expect(response.status).toBe(503);
  expect(executionTrace(first)?.events.at(-1)?.status).toBe('FAILED');
  expect(executionTrace(second)?.events).toHaveLength(0);
  expect(executionTrace(first)?.events.filter((e) => e.type === 'TOOL')).toHaveLength(0);
});

test.each([{ parts: [] }, { parts: [{ type: 'text' as const, text: '已生成部分内容' }] }])(
  'cancelled delivery retains content and cannot become COMPLETE',
  ({ parts }) => {
    const scope = {};
    startExecutionTrace(scope);
    const result = finalizeDelivery({ scope, parts, aborted: true });
    expect(result.completion).toEqual(parts);
    expect(result.delivery.status).toBe('PARTIAL');
    expect(result.delivery.cancelled).toBe(true);
    expect(result.failure).toBeUndefined();
    expect(
      executionTrace(scope)?.events.some((e) =>
        e.facts.some((f) => f.key === 'hasAnswer' && f.value === Boolean(parts.length)),
      ),
    ).toBe(true);
  },
);
