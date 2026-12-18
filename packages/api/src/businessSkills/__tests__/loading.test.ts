jest.mock('@langchain/mistralai', () => ({}));
// Resolve API aliases without importing unrelated server/bootstrap dependencies.
jest.mock('~/businessSkills/runtime/loading', () => jest.requireActual('../runtime/loading'), {
  virtual: true,
});
jest.mock(
  '~/utils',
  () => ({
    ...jest.requireActual('../../utils/common'),
    ...jest.requireActual('../../utils/math'),
    runOutsideTracing: (fn: () => Promise<void>) => fn(),
    logAxiosError: jest.fn(),
  }),
  { virtual: true },
);
jest.mock('../../skills/import', () => ({ parseFrontmatter: jest.fn() }));
jest.mock('../../agents/skillFiles', () => ({ primeSkillFiles: jest.fn() }));

import { createToolExecuteHandler } from '../../agents/handlers';
import { createRun } from '../../agents/run';
import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import { z } from 'zod';
import type { LCTool, ToolExecuteBatchRequest, ToolExecuteResult } from '@librechat/agents';
import type { OpenAIClientOptions } from '@librechat/agents';
import { AIMessage, HumanMessage, ToolMessage } from '@librechat/agents/langchain/messages';
import { StandardGraph, Providers } from '@librechat/agents';
import { createMCPToolKey } from '@lorehelm/data-provider';
import { logger } from '@lorehelm/data-schemas';
import {
  prepareBusinessToolLoading,
  createBusinessToolSearch,
  getBusinessToolExecutionDenial,
  prepareBusinessToolSchemas,
  bindBusinessToolLoading,
  applyBusinessToolNames,
  primeBusinessToolSchemas,
  recoverBusinessToolSchema,
  formatBusinessToolExecutionDenial,
  businessToolDenialSummary,
  restoreBusinessToolSchemas,
} from '../runtime/loading';
import { executionTrace, startExecutionTrace } from '../../agents/audit';
import { cloudAlias } from '../../cloud/connection';

function fixture(server: string = 'fixture-server') {
  const definitions = ['alpha', 'beta', 'gamma', 'delta'].map((tool) => ({
    name: createMCPToolKey(tool, server),
    description: `${tool} ${'air observations '.repeat(100)}`,
    parameters: {
      type: 'object' as const,
      properties: { city: { type: 'string' as const } },
      required: ['city'],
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
  const graph = new StandardGraph({
    agents: [
      {
        agentId: 'fixture',
        provider: Providers.OPENAI,
        toolDefinitions: loading.definitions,
        toolRegistry: loading.registry,
        tools: [],
      },
    ],
  });
  const context = graph.agentContexts.get('fixture')!;
  bindBusinessToolLoading(state, context);
  return { state, context, name: definitions[0].name, definitions };
}

function history(names: string[]) {
  return names.flatMap((name, index) => [
    new HumanMessage('Earlier request'),
    new AIMessage({ content: '', tool_calls: [{ id: `prior-${index}`, name, args: {} }] }),
    new ToolMessage({ content: 'Earlier result', tool_call_id: `prior-${index}` }),
  ]);
}

describe('deferred schema execution boundary', () => {
  test('an unselected orchestration plan stays distinct from scope and account authorization denials', async () => {
    const scope = {};
    startExecutionTrace(scope);
    const name = createMCPToolKey('TOOL_AIR_ALARM_DATA', 'fixture-source');
    const loading = prepareBusinessToolLoading({
      auditScope: scope,
      plan: {
        status: 'RESOLVED',
        reason: 'NO_ACTIVE_SOURCE',
        effectiveToolKeys: [],
        coverage: [],
        missingRequirements: [],
        resolvedScopes: [],
      },
      definitions: [],
      hasDeferredTools: false,
    });
    const state = loading.state!;
    const denial = getBusinessToolExecutionDenial(state, name)!;
    expect(denial.reason).toBe('NO_ACTIVE_ORCHESTRATION');
    expect(businessToolDenialSummary(denial)).toContain('本轮未启用业务编排方案');
    const diagnostic = JSON.parse(formatBusinessToolExecutionDenial({ name, denial }));
    expect(diagnostic).toMatchObject({ retryAllowed: false, remoteDispatched: false });
    expect(diagnostic.next).toContain('cannot activate LoreHelm orchestration');
    const remote = jest.fn(async () => 'Must not dispatch');
    const handler = createToolExecuteHandler({
      loadTools: async () => ({
        loadedTools: [
          new DynamicStructuredTool({
            name,
            description: 'Fixture',
            schema: z.object({}),
            func: remote,
          }),
        ],
        configurable: { businessToolLoading: state, requestBody: scope },
      }),
    });
    for (let attempt = 0; attempt < 3; attempt++) {
      await handler.handle('on_tool_execute', {
        toolCalls: [{ id: `blocked-${attempt}`, name, args: {} }],
        configurable: { requestBody: scope },
        resolve: (results) => expect(results[0].status).toBe('error'),
        reject: (error) => {
          throw error;
        },
      } as ToolExecuteBatchRequest);
    }
    expect(remote).not.toHaveBeenCalled();
    expect(state.prepared.size).toBe(0);
    expect(state.schemaRecovery?.size ?? 0).toBe(0);
    expect(
      executionTrace(scope)!
        .events.filter((event) => event.type === 'TOOL')
        .every(
          (event) => event.executed === false && event.responsibilityHint === 'LOREHELM_RUNTIME',
        ),
    ).toBe(true);
    state.planReason = 'RESOLVED';
    expect(getBusinessToolExecutionDenial(state, name)?.reason).toBe('OUTSIDE_CURRENT_SCOPE');
    state.toolRejections!.set(name, { reason: 'RUNTIME_AUTHORIZATION_DENIED' });
    expect(getBusinessToolExecutionDenial(state, name)?.reason).toBe(
      'RUNTIME_AUTHORIZATION_DENIED',
    );
  });
  test('first-turn priming binds at most two relevant schemas and keeps unrelated tools deferred', async () => {
    const { state, context, definitions } = fixture();
    await primeBusinessToolSchemas(state, 'alpha beta air observations');
    expect(state.prepared.size).toBeGreaterThan(0);
    expect(state.prepared.size).toBeLessThanOrEqual(2);
    expect(state.loaded.size).toBe(0);
    const tools = context.getToolsForBinding();
    context.markTokensStale();
    expect(state.loaded.size).toBe(state.prepared.size);
    expect(tools?.map((tool: { name: string }) => tool.name)).toEqual(
      expect.arrayContaining([...state.prepared]),
    );
    expect(definitions.filter((tool) => !state.loaded.has(tool.name))).toHaveLength(
      4 - state.loaded.size,
    );
  });

  test('primed and restored current schemas reach the first real SDK request while other schemas remain deferred', async () => {
    const { state, definitions } = fixture();
    await primeBusinessToolSchemas(state, 'alpha');
    const latest = { ...definitions[2].parameters, description: 'Current contract revision' };
    state.registry.get(definitions[2].name)!.parameters = latest;
    restoreBusinessToolSchemas(state, history([definitions[2].name]));
    const named = applyBusinessToolNames(state, [...state.registry.values()], Providers.OPENAI);
    const requests: { tools: Array<{ function: { name: string; parameters: object } }> }[] = [];
    const transport = jest.fn(async (_url: string, input: { body?: string }) => {
      requests.push(JSON.parse(input.body ?? '{}'));
      return new Response(
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion',
          created: 1,
          model: 'fixture-model',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'Fixture answer' },
              finish_reason: 'stop',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    const graph = new StandardGraph({
      agents: [
        {
          agentId: 'fixture',
          provider: Providers.OPENAI,
          tools: [],
          toolDefinitions: named.definitions,
          toolRegistry: named.registry,
          clientOptions: {
            model: 'fixture-model',
            apiKey: 'fixture-only',
            streaming: false,
            configuration: { baseURL: 'https://fixture.invalid/v1', fetch: transport },
          } as OpenAIClientOptions,
        },
      ],
    });
    bindBusinessToolLoading(state, graph.agentContexts.get('fixture')!);
    await graph.createCallModel('fixture')(
      { messages: [new HumanMessage('Fixture request')] },
      {
        configurable: { run_id: 'fixture', thread_id: 'fixture' },
        metadata: { langgraph_node: 'agent=fixture', langgraph_step: 0 },
      },
    );
    expect(transport).toHaveBeenCalledTimes(1);
    const business = requests[0].tools.filter((tool) => tool.function.name !== 'tool_search');
    expect(business).toHaveLength(state.prepared.size);
    expect(business.length).toBeLessThanOrEqual(2);
    for (const tool of business)
      expect(tool.function.parameters).toMatchObject(definitions[0].parameters);
    expect(
      business.find((tool) => tool.function.name === definitions[2].name)?.function.parameters,
    ).toMatchObject(latest);
    expect(state.loaded.size).toBe(business.length);
  });

  test('current query plus recent conversation tools bind current schemas without waiting for a denial', async () => {
    const { state, context, definitions } = fixture();
    await primeBusinessToolSchemas(state, 'alpha');
    const previous = history(definitions.slice(1).map((tool) => tool.name));
    const before = previous.map((message) => message.toDict());
    const latest = { ...definitions[2].parameters, description: 'Current schema revision' };
    state.registry.get(definitions[2].name)!.parameters = latest;
    expect(restoreBusinessToolSchemas(state, previous)).toBe(3);
    expect(state.loaded.size).toBe(0);
    expect(getBusinessToolExecutionDenial(state, definitions[2].name)?.reason).toBe(
      'SCHEMA_NOT_LOADED',
    );
    const binding = context.getToolsForBinding();
    context.markTokensStale();
    expect(binding?.map((tool: { name: string }) => tool.name)).toEqual(
      expect.arrayContaining(definitions.map((tool) => tool.name)),
    );
    expect(getBusinessToolExecutionDenial(state, definitions[2].name)).toBeUndefined();
    expect(previous.map((message) => message.toDict())).toEqual(before);
  });

  test('the application createRun restores authorized conversation tools into its first actual model request', async () => {
    const { state, definitions } = fixture();
    const requests: { tools: Array<{ function: { name: string } }> }[] = [];
    const transport = jest.fn(async (_url: string, input: { body?: string }) => {
      requests.push(JSON.parse(input.body ?? '{}'));
      return new Response(
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion',
          created: 1,
          model: 'fixture-model',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'Fixture answer' },
              finish_reason: 'stop',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    const modelParameters = {
      model: 'fixture-model',
      apiKey: 'fixture-only',
      temperature: null,
      maxContextTokens: null,
      max_context_tokens: null,
      max_output_tokens: null,
      top_p: null,
      frequency_penalty: null,
      presence_penalty: null,
      configuration: { baseURL: 'https://fixture.invalid/v1', fetch: transport },
    };
    const messages = [
      ...history([definitions[0].name, definitions[2].name]),
      new HumanMessage('New question'),
    ];
    const run = await createRun({
      runId: 'fixture',
      agents: [
        {
          id: 'fixture',
          name: 'Fixture',
          description: null,
          avatar: null,
          created_at: 0,
          provider: Providers.OPENAI,
          model: 'fixture-model',
          model_parameters: modelParameters,
          tools: [],
          toolDefinitions: [...state.registry.values()],
          toolRegistry: state.registry,
          hasDeferredTools: true,
          businessToolLoading: state,
        },
      ],
      signal: new AbortController().signal,
      messages,
      streaming: false,
      streamUsage: false,
    });
    expect(state.loaded.size).toBe(0);
    await run.Graph!.createCallModel('fixture')(
      { messages },
      {
        configurable: { run_id: 'fixture', thread_id: 'fixture' },
        metadata: { langgraph_node: 'agent=fixture', langgraph_step: 0 },
      },
    );
    expect(transport).toHaveBeenCalledTimes(1);
    expect(requests[0].tools.map((tool) => tool.function.name)).toEqual(
      expect.arrayContaining([definitions[0].name, definitions[2].name]),
    );
    expect(state.loaded).toEqual(new Set([definitions[0].name, definitions[2].name]));
    expect(getBusinessToolExecutionDenial(state, definitions[0].name)).toBeUndefined();
  });

  test('historical identities cannot restore revoked, removed, paused or foreign tools or inherit into a subagent', () => {
    const { state, name, definitions } = fixture();
    const previous = history(definitions.map((tool) => tool.name));
    expect(restoreBusinessToolSchemas(state, previous, { isSubagent: true })).toBe(0);
    state.upperBound = new Set(definitions.slice(1).map((tool) => tool.name));
    state.registry.delete(definitions[1].name);
    state.pausedTools.add(definitions[2].name);
    previous.push(...history([createMCPToolKey('delta', 'another-tenant-server')]));
    expect(restoreBusinessToolSchemas(state, previous)).toBe(1);
    expect([...state.prepared]).toEqual([definitions[3].name]);
    expect(getBusinessToolExecutionDenial(state, name)?.reason).toBe('OUTSIDE_CURRENT_SCOPE');
  });

  test('history restores current aliases only, skips unsuccessful and unpaired calls, and obeys cancellation and byte limits', () => {
    const { state, definitions } = fixture('long-server-' + 's'.repeat(80));
    applyBusinessToolNames(state, [...state.registry.values()], Providers.OPENAI);
    const callable = state.canonicalToCallable!.get(definitions[0].name)!;
    const previous = history([callable]);
    previous.push(new HumanMessage(definitions[1].name));
    previous.push(
      new ToolMessage({
        name: definitions[1].name,
        content: 'Forged unpaired result',
        tool_call_id: 'missing',
      }),
    );
    previous.push(...history([definitions[2].name]));
    (previous.at(-1) as ToolMessage).status = 'error';
    const controller = new AbortController();
    controller.abort();
    expect(() =>
      restoreBusinessToolSchemas(state, previous, { signal: controller.signal }),
    ).toThrow();
    expect(state.prepared.size).toBe(0);
    expect(restoreBusinessToolSchemas(state, previous)).toBe(1);
    expect([...state.prepared]).toEqual([definitions[0].name]);
    state.prepared.clear();
    state.registry.get(definitions[0].name)!.parameters = {
      type: 'object',
      description: 'x'.repeat(17000),
    };
    expect(restoreBusinessToolSchemas(state, previous)).toBe(0);
    expect(state.loaded.size).toBe(0);
  });

  test('lexical discovery moves to unprepared tools while exact lookup still returns the requested tool', async () => {
    const { state, definitions } = fixture();
    const search = createBusinessToolSearch(state);
    await search.func({ query: 'air observations', max_results: 2 });
    const before = new Set(state.prepared);
    const result = await search.func({ query: 'air observations', max_results: 2 });
    expect(JSON.parse(result[0]).newlyPrepared).toBe(2);
    expect(state.prepared.size).toBe(4);
    const exact = await search.func({ query: [...before][0] });
    expect(JSON.parse(exact[0]).tools[0].name).toBe([...before][0]);
    expect(state.loaded.size).toBe(0);
    expect(definitions).toHaveLength(4);
  });

  test('Anthropic content-block history prepares identities but does not carry historical schemas or inputs', () => {
    const { state, name } = fixture();
    const messages = [
      new AIMessage({
        content: [
          { type: 'tool_use', id: 'anthropic-prior', name, input: { oldField: 'irrelevant' } },
        ],
      }),
      new ToolMessage({ content: 'Earlier result', tool_call_id: 'anthropic-prior', name }),
    ];
    expect(restoreBusinessToolSchemas(state, messages)).toBe(1);
    expect(state.registry.get(name)?.parameters).toMatchObject({ required: ['city'] });
    expect(state.loaded.size).toBe(0);
  });

  test('history preparation has a shared count and byte budget with current-query priming', async () => {
    const { state, definitions } = fixture();
    const extra = { ...definitions[0], name: createMCPToolKey('epsilon', 'fixture-server') };
    state.upperBound = new Set([...state.upperBound, extra.name]);
    state.registry.set(extra.name, extra);
    await primeBusinessToolSchemas(state, 'alpha');
    restoreBusinessToolSchemas(state, history([...definitions, extra].map((tool) => tool.name)));
    expect(state.prepared.size).toBe(4);
    expect(state.prepared.has(extra.name)).toBe(true);
    expect(state.loaded.size).toBe(0);
    expect([...state.upperBound].filter((name) => !state.prepared.has(name))).toHaveLength(1);
  });

  test('lexical search still finds an already prepared match when pending schemas do not match', async () => {
    const { state, name } = fixture();
    for (const [key, definition] of state.registry)
      if (key !== name) definition.description = 'Unrelated fixture';
    prepareBusinessToolSchemas(state, [name]);
    const result = await createBusinessToolSearch(state).func({ query: 'alpha air' });
    expect(JSON.parse(result[0]).tools.map((tool: { name: string }) => tool.name)).toEqual([name]);
  });

  test('search uses generic parameter documentation to find a prerequisite without domain-specific names', async () => {
    const { state, name } = fixture();
    state.registry.get(name)!.parameters = {
      type: 'object',
      properties: { region: { type: 'string', description: '检索观测站目录及编号' } },
    };
    const result = await createBusinessToolSearch(state).func({ query: '观测站目录' });
    expect(JSON.parse(result[0]).tools.map((tool: { name: string }) => tool.name)).toContain(name);
    expect(state.loaded.size).toBe(0);
  });

  test.each(['词云', '生产词云', 'wordcloud'])(
    'word-cloud concept search recalls both languages within the authorized pool: %s',
    async (query) => {
      const legacy = cloudAlias('legacy', 'generate_wordcloud');
      const antv = cloudAlias('antv', 'generate_word_cloud_chart');
      const map = cloudAlias('antv', 'generate_pin_map');
      const disabled = cloudAlias('disabled', 'generate_word_cloud_chart');
      const definitions: LCTool[] = [
        {
          name: legacy,
          description: '[Personal cloud MCP: 词云 MCP] generate_wordcloud: 生成词云图。',
          parameters: { type: 'object', properties: {} },
        },
        {
          name: antv,
          description:
            '[Personal cloud MCP: 可视化图表-MCP-Server] generate_word_cloud_chart: Generate a word cloud chart to show word frequency or weight through text size variation, such as, analyzing common words in social media, reviews, or feedback.',
          parameters: {
            type: 'object' as const,
            properties: {
              data: {
                type: 'array' as const,
                minItems: 1,
                description: 'Data for word cloud chart, it should be an array of objects.',
                items: {
                  type: 'object' as const,
                  properties: {
                    text: { type: 'string' as const },
                    value: { type: 'number' as const },
                  },
                  required: ['text', 'value'],
                },
              },
            },
            required: ['data'],
          } as LCTool['parameters'],
        },
        {
          name: map,
          description:
            '[Personal cloud MCP: 可视化图表-MCP-Server] generate_pin_map: Generate a point map to display the location and distribution of point data on the map, such as the location distribution of attractions, hospitals, supermarkets, etc.',
          parameters: {
            type: 'object' as const,
            properties: {
              title: {
                type: 'string' as const,
                description: 'The map title should not exceed 16 characters.',
              },
              data: {
                type: 'array' as const,
                minItems: 1,
                items: { type: 'string' as const },
                description:
                  'A list of keywords for the names of points of interest (POIs) in Chinese.',
              },
            },
            required: ['title', 'data'],
          } as LCTool['parameters'],
        },
        {
          name: disabled,
          description: 'generate_word_cloud_chart: Generate a word cloud chart. 词云',
          parameters: { type: 'object', properties: {} },
        },
      ];
      const allowed = new Set([legacy, antv, map]);
      const state = prepareBusinessToolLoading({
        definitions,
        independentTools: allowed,
        independentSources: new Map([
          ['cloud:legacy', { displayName: '词云 MCP', toolKeys: new Set([legacy]) }],
          ['cloud:antv', { displayName: 'AntV', toolKeys: new Set([antv, map]) }],
        ]),
        hasDeferredTools: true,
      }).state!;
      const result = await createBusinessToolSearch(state).func({ query });
      const references = (
        result as [string, { tool_references: { tool_name: string }[] }]
      )[1].tool_references.map((reference) => reference.tool_name);
      expect(references).toEqual(expect.arrayContaining([legacy, antv]));
      expect(references).not.toContain(disabled);
      expect(references).not.toContain(map);
      expect(state.upperBound).toEqual(allowed);
      expect(state.loaded.size).toBe(0);
    },
  );

  test('initial personal-cloud schema budget is shared fairly between connection sources', async () => {
    const first = [
      cloudAlias('first', 'generate_wordcloud'),
      cloudAlias('first', 'preview_wordcloud'),
    ];
    const second = cloudAlias('second', 'generate_word_cloud_chart');
    const definitions = [...first, second].map((name) => ({
      name,
      description: 'Generate a word cloud chart.',
      parameters: { type: 'object' as const, properties: {} },
    }));
    const state = prepareBusinessToolLoading({
      definitions,
      independentTools: new Set(definitions.map((definition) => definition.name)),
      independentSources: new Map([
        ['cloud:first', { displayName: 'First', toolKeys: new Set(first) }],
        ['cloud:second', { displayName: 'Second', toolKeys: new Set([second]) }],
      ]),
      hasDeferredTools: true,
    }).state!;
    await primeBusinessToolSchemas(state, 'word cloud');
    expect(state.prepared.size).toBe(2);
    expect(first.filter((name) => state.prepared.has(name))).toHaveLength(1);
    expect(state.prepared.has(second)).toBe(true);
    expect(
      [...state.prepared].reduce(
        (bytes, name) => bytes + Buffer.byteLength(JSON.stringify(state.registry.get(name))),
        0,
      ),
    ).toBeLessThanOrEqual(8192);
    expect(state.loaded.size).toBe(0);
  });

  test('first-turn priming respects its schema byte budget and does not preload on a miss', async () => {
    const { state } = fixture();
    for (const definition of state.registry.values())
      definition.parameters = { type: 'object', description: 'x'.repeat(9000) };
    await primeBusinessToolSchemas(state, 'alpha');
    expect(state.prepared.size).toBe(0);
    const other = fixture().state;
    await primeBusinessToolSchemas(other, 'zzzzunmatchedquery');
    expect(other.prepared.size).toBe(0);
  });

  test('schema recovery is bounded per tool and cannot restore paused schemas through search', async () => {
    const { state, context, name, definitions } = fixture();
    for (let attempt = 0; attempt < 2; attempt++)
      expect(recoverBusinessToolSchema(state, name).reason).toBe('SCHEMA_NOT_LOADED');
    const exhausted = recoverBusinessToolSchema(state, name);
    expect(exhausted.reason).toBe('SCHEMA_RECOVERY_EXHAUSTED');
    expect(
      JSON.parse(formatBusinessToolExecutionDenial({ name, denial: exhausted })),
    ).toMatchObject({ retryAllowed: false, remoteDispatched: false });
    await createBusinessToolSearch(state).func({ query: name });
    context.getToolsForBinding();
    context.markTokensStale();
    expect(getBusinessToolExecutionDenial(state, name)?.reason).toBe('SCHEMA_RECOVERY_EXHAUSTED');
    expect(state.loaded.has(name)).toBe(false);
    expect(recoverBusinessToolSchema(state, definitions[1].name).reason).toBe('SCHEMA_NOT_LOADED');
    expect(
      getBusinessToolExecutionDenial(state, createMCPToolKey('outside', 'fixture-server'))?.reason,
    ).toBe('OUTSIDE_CURRENT_SCOPE');
  });

  test('repeated successful search without new schemas has a bounded recovery budget', async () => {
    const { state, name } = fixture();
    const search = createBusinessToolSearch(state);
    await search.func({ query: name });
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await search.func({ query: name });
      expect(JSON.parse((result as [string, object])[0])).toMatchObject({
        retryAllowed: false,
        newlyPrepared: 0,
      });
    }
    const exhausted = await search.func({ query: name });
    expect(JSON.parse((exhausted as [string, object])[0])).toMatchObject({
      code: 'SEARCH_RECOVERY_EXHAUSTED',
      retryAllowed: false,
    });
    expect(state.loaded.size).toBe(0);
    expect(state.upperBound.size).toBe(4);
  });

  test('an aborted local discovery cannot prepare schemas or invoke an upstream tool', async () => {
    const { state, name } = fixture();
    const controller = new AbortController();
    controller.abort(new Error('Fixture cancelled'));
    await expect(primeBusinessToolSchemas(state, name, controller.signal)).rejects.toThrow(
      'Fixture cancelled',
    );
    await expect(
      createBusinessToolSearch(state).func({ query: name }, undefined, {
        signal: controller.signal,
      }),
    ).rejects.toThrow('Fixture cancelled');
    expect(state.prepared.size).toBe(0);
    expect(state.loaded.size).toBe(0);
  });

  test('same-round search and premature execution stay blocked, then bound independent tools run concurrently', async () => {
    const { state, context, definitions } = fixture();
    const scope = {};
    startExecutionTrace(scope);
    let release!: () => void;
    let bothStarted!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      bothStarted = resolve;
    });
    const invoked: string[] = [];
    const tools = definitions.slice(0, 2).map(
      ({ name }) =>
        new DynamicStructuredTool({
          name,
          description: 'Fixture',
          schema: z.object({ city: z.string() }),
          func: async () => {
            invoked.push(name);
            if (invoked.length === 2) bothStarted();
            await gate;
            return 'Fixture real data';
          },
        }),
    );
    const search = createBusinessToolSearch(state);
    const handler = createToolExecuteHandler({
      loadTools: async () => ({
        loadedTools: [search, ...tools],
        configurable: { businessToolLoading: state, requestBody: scope },
      }),
    });
    async function execute(toolCalls: ToolExecuteBatchRequest['toolCalls']) {
      let result: ToolExecuteResult[] = [];
      await handler.handle('on_tool_execute', {
        toolCalls,
        configurable: { requestBody: scope },
        resolve: (value) => {
          result = value;
        },
        reject: (error) => {
          throw error;
        },
      } as ToolExecuteBatchRequest);
      return result;
    }
    context.getToolsForBinding();
    context.markTokensStale();
    const early = await execute([
      { id: 'search', name: 'tool_search', args: { query: definitions[0].name } },
      ...tools.map(({ name }, index) => ({
        id: `early-${index}`,
        name,
        args: { city: 'fixture' },
      })),
    ]);
    expect(early.slice(1).map((result) => result.status)).toEqual(['error', 'error']);
    expect(invoked).toHaveLength(0);
    const blocked = executionTrace(scope)!.events.filter((event) => event.type === 'TOOL');
    expect(
      blocked.every(
        (event) => !event.executed && event.shortSummary.includes('尚未绑定工具参数定义'),
      ),
    ).toBe(true);
    expect(
      blocked.every((event) =>
        event.facts.some((fact) => fact.key === 'remoteDispatched' && fact.value === false),
      ),
    ).toBe(true);
    context.getToolsForBinding();
    context.markTokensStale();
    const running = execute(
      tools.map(({ name }, index) => ({ id: `bound-${index}`, name, args: { city: 'fixture' } })),
    );
    await started;
    release();
    expect((await running).map((result) => result.status)).toEqual(['success', 'success']);
    expect(invoked).toHaveLength(2);
  });
  test('one capability can discover Hubei even when Hunan has the two strongest matches', async () => {
    const definitions = ['hn-one', 'hn-two', 'hn-three', 'hb-query'].map((tool, index) => ({
      name: createMCPToolKey(tool, index === 3 ? 'hubei' : 'hunan'),
      description: `${index === 3 ? '空气质量 查询 武汉' : '城市 空气质量 历史 数据 查询 AQI'} ${'description '.repeat(160)}`,
      parameters: { type: 'object' as const, properties: { city: { type: 'string' as const } } },
    }));
    const plan = {
      status: 'RESOLVED' as const,
      effectiveToolKeys: definitions.map((tool) => tool.name),
      coverage: [
        {
          requirement: { key: 'cap.both' },
          toolKeys: definitions.map((tool) => tool.name),
          missingQualifiers: [],
        },
      ],
      missingRequirements: [],
      resolvedScopes: [],
    };
    const state = prepareBusinessToolLoading({ plan, definitions, hasDeferredTools: true }).state!;
    const response = await createBusinessToolSearch(state).func({
      query: '城市 空气质量 历史 数据 查询 AQI',
      max_results: 2,
    });
    const references = (response as [string, { tool_references: { tool_name: string }[] }])[1]
      .tool_references;
    expect(references.filter((reference) => reference.tool_name.includes('hunan'))).toHaveLength(2);
    expect(references.some((reference) => reference.tool_name === definitions[3].name)).toBe(true);
    expect(state.loaded.size).toBe(0);
  });
  test('search miss is explicitly not source absence or authorization denial', async () => {
    const { state } = fixture();
    const result = await createBusinessToolSearch(state).func({ query: 'zzzznomatchuniqueterm' });
    const body = JSON.parse((result as [string, object])[0]);
    expect(body).toMatchObject({ found: 0, searchMiss: true, availabilityChanged: false });
    expect(body.meaning).toContain('not evidence of source absence or authorization denial');
    expect(state.prepared.size).toBe(0);
    expect(state.loaded.size).toBe(0);
    expect(state.upperBound.size).toBe(4);
  });

  test('a single effective tool is direct and unrelated tools are excluded from the registry', () => {
    const { definitions, name } = fixture();
    const loading = prepareBusinessToolLoading({
      plan: {
        status: 'RESOLVED',
        effectiveToolKeys: [name],
        coverage: [],
        missingRequirements: [],
        resolvedScopes: [],
      },
      definitions,
      hasDeferredTools: true,
    });
    expect(loading.state?.mode).toBe('direct');
    expect([...loading.state!.upperBound]).toEqual([name]);
    expect([...loading.registry!.keys()]).toEqual([name]);
    expect(getBusinessToolExecutionDenial(loading.state, name)).toBeUndefined();
    expect(loading.hasDeferredTools).toBe(false);
  });

  test('search prepares the exact schema but execution waits for the next real SDK binding', async () => {
    const { state, context, name } = fixture();
    expect(state.mode).toBe('deferred');
    context.getToolsForBinding();
    context.markTokensStale();
    expect(state.loaded.size).toBe(0);
    expect(getBusinessToolExecutionDenial(state, name)?.reason).toBe('SCHEMA_NOT_LOADED');
    await createBusinessToolSearch(state).func({ query: name, max_results: 1 });
    expect(state.prepared.has(name)).toBe(true);
    expect(getBusinessToolExecutionDenial(state, name)?.reason).toBe('SCHEMA_NOT_LOADED');
    const bound = context.getToolsForBinding();
    context.markTokensStale();
    expect(bound?.map((tool: { name: string }) => tool.name)).toContain(name);
    expect(getBusinessToolExecutionDenial(state, name)).toBeUndefined();
    expect(state.loaded.size).toBe(1);
  });

  test('a premature call can prepare one schema for recovery without authorizing the current call', () => {
    const { state, context, name } = fixture();
    context.getToolsForBinding();
    context.markTokensStale();
    const denial = getBusinessToolExecutionDenial(state, name);
    expect(denial?.reason).toBe('SCHEMA_NOT_LOADED');
    prepareBusinessToolSchemas(state, [name]);
    expect(getBusinessToolExecutionDenial(state, name)).toEqual(denial);
    context.getToolsForBinding();
    context.markTokensStale();
    expect(getBusinessToolExecutionDenial(state, name)).toBeUndefined();
  });

  test('the real execution handler rejects the premature call and executes only after the next binding', async () => {
    const { state, context, name } = fixture();
    const remote = jest.fn(async () => 'fixture daily data');
    const tool = new DynamicStructuredTool({
      name,
      description: 'Fixture',
      schema: z.object({ city: z.string() }),
      func: remote,
    });
    const handler = createToolExecuteHandler({
      loadTools: async () => ({
        loadedTools: [tool],
        configurable: { businessToolLoading: state },
      }),
    });
    const execute = async (id: string) => {
      let results: ToolExecuteResult[] = [];
      await handler.handle('on_tool_execute', {
        toolCalls: [{ id, name, args: { city: 'fixture' } }],
        resolve: (value) => {
          results = value;
        },
        reject: (error) => {
          throw error;
        },
      } as ToolExecuteBatchRequest);
      return results;
    };
    context.getToolsForBinding();
    context.markTokensStale();
    expect((await execute('premature'))[0]).toMatchObject({ status: 'error' });
    expect(remote).not.toHaveBeenCalled();
    expect(state.prepared.has(name)).toBe(true);
    expect(state.loaded.has(name)).toBe(false);
    context.getToolsForBinding();
    context.markTokensStale();
    expect((await execute('next-loop'))[0]).toMatchObject({ status: 'success' });
    expect(remote).toHaveBeenCalledTimes(1);
  });

  test('concurrent repeated search registers once with independent completion IDs', async () => {
    const { state, context, name } = fixture();
    const log = jest.spyOn(logger, 'info');
    try {
      const search = createBusinessToolSearch(state);
      const size = state.registry.size;
      await Promise.all([search.func({ query: name }), search.func({ query: name })]);
      expect(state.registry.size).toBe(size);
      expect([...state.prepared]).toEqual([name]);
      expect(state.loaded.size).toBe(0);
      context.getToolsForBinding();
      context.markTokensStale();
      expect([...state.loaded]).toEqual([name]);
      const completions = log.mock.calls.flatMap(([message]) => {
        const text = String(message);
        return text.includes('"stage":"SEARCH_COMPLETED"')
          ? [JSON.parse(text.slice(text.indexOf('{')))]
          : [];
      });
      expect(new Set(completions.map((entry) => entry.searchRequestCount)).size).toBe(2);
      expect(completions.reduce((count, entry) => count + entry.newlyPreparedCount, 0)).toBe(1);
    } finally {
      log.mockRestore();
    }
  });

  test('token diagnostics cannot make a same-model-call discovery executable', async () => {
    const { state, context, name } = fixture();
    context.getToolsForBinding();
    context.markTokensStale();
    await createBusinessToolSearch(state).func({ query: name, max_results: 1 });
    context.getTokenBudgetBreakdown();
    expect(state.prepared.has(name)).toBe(true);
    expect(getBusinessToolExecutionDenial(state, name)?.reason).toBe('SCHEMA_NOT_LOADED');
    context.getToolsForBinding();
    context.markTokensStale();
    expect(getBusinessToolExecutionDenial(state, name)).toBeUndefined();
  });

  test('invalid discovery commits no schema and cannot escape the authorized candidate set', () => {
    const { state, name } = fixture();
    const forbidden = createMCPToolKey('secret', 'another-server');
    expect(() => prepareBusinessToolSchemas(state, [name, forbidden])).toThrow();
    expect(state.prepared.size).toBe(0);
    expect(getBusinessToolExecutionDenial(state, forbidden)?.reason).toBe('OUTSIDE_CURRENT_SCOPE');
    state.registry.get(name)!.parameters = undefined;
    expect(() => prepareBusinessToolSchemas(state, [name])).toThrow('SCHEMA_NOT_AVAILABLE');
    expect(state.loaded.size).toBe(0);
  });

  test('a discovery name without preparation cannot bypass the model binding gate', () => {
    const { state, context, name } = fixture();
    context.markToolsAsDiscovered([name]);
    const tools = context.getToolsForBinding();
    expect(tools?.map((tool: { name: string }) => tool.name)).not.toContain(name);
    expect(state.loaded.size).toBe(0);
  });
});
