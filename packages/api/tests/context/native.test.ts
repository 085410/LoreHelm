jest.mock('@langchain/mistralai', () => ({}));
jest.mock('../../src/cloud/runtime', () => ({
  prepareCloudTools: async () => ({ definitions: [], names: new Set(), sources: new Map() }),
  cloudInstructions: () => '',
}));
import { StandardGraph, Providers } from '@librechat/agents';
import { HumanMessage } from '@librechat/agents/langchain/messages';
import { modelCapabilitySelection, modelServiceModelSettingsSchema } from '@lorehelm/data-provider';
import type { ModelServiceRuntimeConfig } from '@lorehelm/data-schemas';
import type { ServerRequest } from '../../src/types';
import { modelServiceRuntimeCapabilities, nativeSearchFetch } from '../../src/modelServices/native';
import {
  modelServiceToCustomEndpoint,
  assistantModelCapabilities,
} from '../../src/modelServices/service';
import { initializeAgent } from '../../src/agents/initialize';
import * as contextLimits from '../../src/modelServices/context';
import { initializeCustom } from '../../src/endpoints/custom/initialize';

const model = 'fixture';
function service(
  baseURL: string,
  extra: Partial<ModelServiceRuntimeConfig> = {},
): ModelServiceRuntimeConfig {
  return {
    providerId: 'custom_0123456789abcdef01234567',
    displayName: 'Fixture',
    apiKey: 'fixture-only',
    baseURL,
    enabledModels: [model],
    discoveredModels: [model],
    manualModels: [],
    modelMetadata: {
      [model]: {
        capacities: {},
        capabilities: {
          webSearch: { supported: true, source: 'API' },
          tools: { supported: true, source: 'API' },
        },
      },
    },
    ...extra,
  } as ModelServiceRuntimeConfig;
}
afterEach(() => jest.restoreAllMocks());

test.each([
  ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'bailian'],
  ['https://open.bigmodel.cn/api/paas/v4', 'zhipu'],
  ['https://ark.cn-beijing.volces.com/api/v3', 'ark'],
  ['https://api.deepseek.com', 'responses'],
  ['https://api.openai.com/v1', 'responses'],
  ['https://openrouter.ai/api/v1', 'openrouter'],
])('capability projection matches verified endpoint %s and defaults off', (url, protocol) => {
  expect(modelServiceRuntimeCapabilities(service(url))[model]).toEqual({
    tools: true,
    nativeSearch: protocol,
    requestProtocol: 'chat-completions',
    reasoningReplay: url.includes('ark.cn-beijing.volces.com'),
    defaultWebSearch: false,
  });
});

test.each([
  'https://proxy.example/v1',
  'https://api.deepseek.com.evil.example/v1',
  'https://open.bigmodel.cn/api/coding/paas/v4',
])('unknown endpoint does not inherit a vendor protocol: %s', (url) => {
  expect(modelServiceRuntimeCapabilities(service(url))[model].nativeSearch).toBeUndefined();
});

test('an explicitly selected compatible protocol still requires the model capability declaration', () => {
  const configured = service('https://proxy.example/v1', {
    modelSettings: { [model]: { nativeSearchProtocol: 'responses', nativeWebSearch: true } },
  });
  expect(modelServiceRuntimeCapabilities(configured)[model].defaultWebSearch).toBe(true);
  configured.modelMetadata![model].capabilities.webSearch!.supported = false;
  expect(modelServiceRuntimeCapabilities(configured)[model]).toEqual({
    tools: true,
    requestProtocol: 'chat-completions',
    reasoningReplay: false,
    defaultWebSearch: false,
  });
  configured.modelMetadata = {};
  expect(modelServiceRuntimeCapabilities(configured)[model]).toEqual({
    tools: undefined,
    toolProtocol: 'openai-compatible',
    requestProtocol: 'chat-completions',
    reasoningReplay: false,
    defaultWebSearch: false,
  });
});

test('selection gates snapshots without destroying preferences or enabling the legacy third-party search', () => {
  const choices = { mcp: ['private'], native_web_search: true, web_search: true };
  expect(modelCapabilitySelection(undefined, choices)).toMatchObject({
    mcp: [],
    native_web_search: false,
    web_search: false,
  });
  expect(choices.mcp).toEqual(['private']);
  expect(
    modelCapabilitySelection(
      { tools: true, nativeSearch: 'zhipu', defaultWebSearch: true },
      { ...choices, native_web_search: false },
    ),
  ).toMatchObject({ mcp: ['private'], native_web_search: false, web_search: false });
  expect(
    modelCapabilitySelection(
      { tools: true, nativeSearch: 'responses', defaultWebSearch: true },
      null,
    ).native_web_search,
  ).toBeUndefined();
});

test.each(['responses', 'bailian', 'zhipu', 'ark', 'openrouter'] as const)(
  'transport adds/removes native %s search while retaining authorized function schemas',
  async (protocol) => {
    const bodies: Array<Record<string, unknown>> = [];
    const transport = jest.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response('{}');
    });
    const functionTool = {
      type: 'function',
      function: { name: 'authorized', parameters: { type: 'object' } },
    };
    const request = {
      method: 'POST',
      body: JSON.stringify({ tools: [functionTool], plugins: [{ id: 'keep' }], caching: {} }),
      signal: new AbortController().signal,
    };
    await nativeSearchFetch(
      transport,
      protocol,
      true,
    )('https://fixture.example/v1/chat/completions', request);
    const enabled = bodies[0];
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][1]?.signal).toBe(request.signal);
    expect(enabled.tools).toEqual(expect.arrayContaining([functionTool]));
    if (protocol === 'bailian') expect(enabled.enable_search).toBe(true);
    if (protocol === 'zhipu')
      expect(enabled.tools).toContainEqual({
        type: 'web_search',
        web_search: { enable: true, search_engine: 'search_std', search_result: true },
      });
    if (protocol === 'ark') {
      expect(enabled.tools).toContainEqual({ type: 'web_search', sources: ['doubao'] });
      expect(enabled.caching).toBeUndefined();
    }
    if (protocol === 'responses') expect(enabled.tools).toContainEqual({ type: 'web_search' });
    if (protocol === 'openrouter')
      expect(enabled.plugins).toContainEqual({ id: 'web', engine: 'native' });
    await nativeSearchFetch(
      transport,
      protocol,
      false,
    )('https://fixture.example/v1/chat/completions', { ...request, body: JSON.stringify(enabled) });
    expect(bodies[1].tools).toEqual([functionTool]);
    expect(bodies[1].plugins).toEqual([{ id: 'keep' }]);
    if (protocol === 'bailian') expect(bodies[1].enable_search).toBe(false);
  },
);

test('model discovery and cancellation are passed through without dispatching other requests', async () => {
  const transport = jest.fn(async () => new Response('{}'));
  const wrapped = nativeSearchFetch(transport, 'zhipu', true);
  await wrapped('https://fixture.example/v1/models', { method: 'GET' });
  expect(transport).toHaveBeenCalledWith('https://fixture.example/v1/models', { method: 'GET' });
});

test.each([
  ['https://dashscope.aliyuncs.com/compatible-mode/v1', 'bailian'],
  ['https://open.bigmodel.cn/api/paas/v4', 'zhipu'],
  ['https://api.deepseek.com/v1', 'responses'],
  ['https://ark.cn-beijing.volces.com/api/v3', 'ark'],
  ['https://openrouter.ai/api/v1', 'openrouter'],
] as const)(
  'real SDK serializes native search against %s without real network calls',
  async (baseURL, protocol) => {
    const configured = service(baseURL);
    const endpoint = modelServiceToCustomEndpoint(configured);
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      requests.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      const content = url.endsWith('/responses')
        ? {
            id: 'response_fixture',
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
            model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'fixture answer' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
          };
      return new Response(JSON.stringify(content), {
        headers: { 'content-type': 'application/json' },
      });
    });
    const initialized = await initializeCustom({
      req: {
        body: {},
        user: { id: 'owner', tenantId: 'tenant' },
        config: { endpoints: { custom: [endpoint] } },
      } as ServerRequest,
      endpoint: endpoint.name,
      model_parameters: { model, web_search: true },
      db: { getUserKey: async () => '', getUserKeyValues: async () => ({}) },
    });
    const graph = new StandardGraph({
      agents: [
        {
          agentId: 'fixture',
          provider: Providers.OPENAI,
          tools: [],
          instructions: 'fixture',
          clientOptions: {
            ...initialized.llmConfig,
            streaming: false,
            configuration: initialized.configOptions,
          },
        },
      ],
    });
    await graph.createCallModel('fixture')(
      { messages: [new HumanMessage('fixture')] } as Parameters<
        ReturnType<typeof graph.createCallModel>
      >[0],
      {
        configurable: { run_id: 'fixture-run', thread_id: 'fixture-thread' },
        metadata: { langgraph_node: 'agent=fixture', langgraph_step: 0 },
      },
    );
    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request.url).toContain(
      ['responses', 'ark'].includes(protocol) ? '/responses' : '/chat/completions',
    );
    if (protocol === 'bailian') expect(request.body.enable_search).toBe(true);
    else if (protocol === 'openrouter')
      expect(request.body.plugins).toEqual([{ id: 'web', engine: 'native' }]);
    else
      expect(request.body.tools).toEqual(
        expect.arrayContaining([expect.objectContaining({ type: 'web_search' })]),
      );
  },
);

test('native settings reject malformed protocol and string booleans', () => {
  expect(modelServiceModelSettingsSchema.safeParse({ nativeWebSearch: 'true' }).success).toBe(
    false,
  );
  expect(
    modelServiceModelSettingsSchema.safeParse({ nativeSearchProtocol: 'arbitrary' }).success,
  ).toBe(false);
});

test('authorized shared official viewers receive only capabilities from the platform-bound owner', async () => {
  const configured = service('https://open.bigmodel.cn/api/paas/v4', {
    _id: 'bound',
    userId: 'platform-owner',
    tenantId: 'platform',
    enabled: true,
    connectionStatus: 'connected',
  } as Partial<ModelServiceRuntimeConfig>);
  const repository = { getModelServiceRuntimeConfigById: jest.fn(async () => configured) };
  const agent = {
    id: 'official-instance',
    provider: configured.providerId,
    model,
    modelServiceId: 'bound',
    modelCredentialOwnerUserId: 'platform-owner',
    modelCredentialOwnerTenantId: 'platform',
  } as import('@lorehelm/data-provider').Agent;
  expect(await assistantModelCapabilities(agent, repository)).toEqual({
    tools: true,
    nativeSearch: 'zhipu',
    requestProtocol: 'chat-completions',
    reasoningReplay: false,
    defaultWebSearch: false,
  });
  expect(repository.getModelServiceRuntimeConfigById).toHaveBeenCalledWith({
    modelServiceId: 'bound',
    ownerUserId: 'platform-owner',
    ownerTenantId: 'platform',
  });
  const projection = JSON.stringify(await assistantModelCapabilities(agent, repository));
  expect(projection).not.toMatch(/fixture-only|platform-owner|tenantId|apiKey|baseURL/);
  expect(
    await assistantModelCapabilities(
      { ...agent, modelCredentialOwnerUserId: undefined },
      repository,
    ),
  ).toBeUndefined();
  configured.enabled = false;
  expect(await assistantModelCapabilities(agent, repository)).toBeUndefined();
});

test.each([false])(
  'explicitly unsupported tools (%s) fail before tool loading or model requests',
  async (supported) => {
    const configured = service('https://open.bigmodel.cn/api/paas/v4');
    configured.modelMetadata![model].capabilities.tools =
      supported === undefined ? undefined : { supported, source: 'API' };
    const loadTools = jest.fn();
    const fetch = jest.spyOn(globalThis, 'fetch');
    const endpoint = modelServiceToCustomEndpoint(configured);
    await expect(
      initializeAgent(
        {
          req: {
            body: {},
            user: { id: 'caller', tenantId: 'caller-tenant' },
            config: { endpoints: { custom: [endpoint] } },
          } as ServerRequest,
          agent: {
            id: 'persisted',
            provider: configured.providerId,
            model,
            tools: ['TOOL_mcp_private'],
            model_parameters: {},
          } as import('@lorehelm/data-provider').Agent,
          allowedProviders: new Set(),
          loadTools,
          modelExecutionPrincipal: {
            appConfig: {
              endpoints: { custom: [endpoint] },
            } as import('@lorehelm/data-schemas').AppConfig,
            modelService: configured,
            credentialSource: 'MODEL_SERVICE',
          },
        },
        {
          getModelServiceRuntimeConfigById: async () => configured,
        } as import('../../src/agents/initialize').InitializeAgentDbMethods,
      ),
    ).rejects.toThrow('工具调用');
    expect(loadTools).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  },
);

test('the real streaming SDK preserves incremental text with Zhipu native search and does not fabricate MCP calls', async () => {
  const configured = service('https://open.bigmodel.cn/api/paas/v4');
  const endpoint = modelServiceToCustomEndpoint(configured);
  const requests: Array<Record<string, unknown>> = [];
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const chunks = ['one ', 'two'].map(
      (text) =>
        `data: ${JSON.stringify({
          id: 'fixture',
          object: 'chat.completion.chunk',
          model,
          choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
        })}\n\n`,
    );
    chunks.push(
      `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    );
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
          controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
  const initialized = await initializeCustom({
    req: {
      body: {},
      user: { id: 'owner', tenantId: 'tenant' },
      config: { endpoints: { custom: [endpoint] } },
    } as ServerRequest,
    endpoint: endpoint.name,
    model_parameters: { model, web_search: true },
    db: { getUserKey: async () => '', getUserKeyValues: async () => ({}) },
  });
  const graph = new StandardGraph({
    agents: [
      {
        agentId: 'fixture',
        provider: Providers.OPENAI,
        tools: [],
        instructions: 'fixture',
        clientOptions: {
          ...initialized.llmConfig,
          streaming: true,
          configuration: initialized.configOptions,
        },
      },
    ],
  });
  const result = await graph.createCallModel('fixture')(
    { messages: [new HumanMessage('fixture')] } as Parameters<
      ReturnType<typeof graph.createCallModel>
    >[0],
    {
      configurable: { run_id: 'stream-run', thread_id: 'stream-thread' },
      metadata: { langgraph_node: 'agent=fixture', langgraph_step: 0 },
    },
  );
  expect(requests).toHaveLength(1);
  expect(requests[0].stream).toBe(true);
  expect(JSON.stringify(result)).toContain('one two');
  expect(JSON.stringify(result)).not.toContain('tool_call_id');
});

test('native transport preserves a cancelled signal without retrying or opening a side channel', async () => {
  const abort = new AbortController();
  abort.abort();
  const transport = jest.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    expect(init?.signal).toBe(abort.signal);
    throw new DOMException('cancelled', 'AbortError');
  });
  await expect(
    nativeSearchFetch(
      transport,
      'bailian',
      true,
    )('https://fixture.example/v1/chat/completions', {
      method: 'POST',
      body: '{}',
      signal: abort.signal,
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(transport).toHaveBeenCalledTimes(1);
});

test('a tool-free knowledge answer remains usable when the model cannot call functions', async () => {
  jest.spyOn(contextLimits, 'readModelServiceContextLimit').mockResolvedValue({ context: 100000 });
  const configured = service('https://open.bigmodel.cn/api/paas/v4');
  configured.modelMetadata![model].capabilities.tools = { supported: false, source: 'API' };
  const endpoint = modelServiceToCustomEndpoint(configured);
  const loadBuiltinTools = jest.fn(async () => []);
  const fetch = jest
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('network must not be used'));
  const result = await initializeAgent(
    {
      req: {
        body: {},
        user: { id: 'caller', tenantId: 'caller-tenant' },
        config: { endpoints: { custom: [endpoint] } },
      } as ServerRequest,
      agent: {
        id: 'persisted',
        provider: configured.providerId,
        model,
        instructions: 'Knowledge evidence remains available.',
        tools: [],
        model_parameters: {},
      } as import('@lorehelm/data-provider').Agent,
      allowedProviders: new Set(),
      skillAuthoringAvailable: true,
      isInitialAgent: true,
      loadBuiltinTools,
      personalPlugins: {} as import('../../src/plugins').PersonalPluginService,
      modelExecutionPrincipal: {
        appConfig: {
          endpoints: { custom: [endpoint] },
        } as import('@lorehelm/data-schemas').AppConfig,
        modelService: configured,
        credentialSource: 'MODEL_SERVICE',
      },
    },
    {
      getModelServiceRuntimeConfigById: async () => configured,
    } as import('../../src/agents/initialize').InitializeAgentDbMethods,
  );
  expect(result.instructions).toContain('Knowledge evidence remains available.');
  expect(result.toolDefinitions ?? []).toHaveLength(0);
  expect(loadBuiltinTools).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test.each([
  [undefined, true, true],
  [false, true, false],
  [true, true, true],
  [false, false, true],
] as const)(
  'initialization applies owner default and only the initial agent override (%s, initial=%s)',
  async (override, initial, enabled) => {
    jest
      .spyOn(contextLimits, 'readModelServiceContextLimit')
      .mockResolvedValue({ context: 100000 });
    const configured = service('https://open.bigmodel.cn/api/paas/v4', {
      modelSettings: { [model]: { nativeWebSearch: true } },
    });
    const endpoint = modelServiceToCustomEndpoint(configured);
    const requests: Array<Record<string, unknown>> = [];
    const transport = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response('{}');
    });
    const result = await initializeAgent(
      {
        req: {
          body: { ephemeralAgent: { native_web_search: override } },
          user: { id: 'viewer', tenantId: 'viewer-tenant' },
          config: { endpoints: { custom: [endpoint] } },
        } as ServerRequest,
        agent: {
          id: 'persisted',
          provider: configured.providerId,
          model,
          tools: [],
          model_parameters: {},
        } as import('@lorehelm/data-provider').Agent,
        allowedProviders: new Set(),
        isInitialAgent: initial,
        modelExecutionPrincipal: {
          appConfig: {
            endpoints: { custom: [endpoint] },
          } as import('@lorehelm/data-schemas').AppConfig,
          modelService: configured,
          credentialSource: 'MODEL_SERVICE',
        },
      },
      {
        getModelServiceRuntimeConfigById: async () => configured,
      } as import('../../src/agents/initialize').InitializeAgentDbMethods,
    );
    expect(transport).not.toHaveBeenCalled();
    const configuration = result.model_parameters.configuration as {
      fetch: typeof globalThis.fetch;
    };
    await configuration.fetch('https://open.bigmodel.cn/api/paas/v4/chat/completions', {
      method: 'POST',
      body: '{}',
    });
    expect(requests).toHaveLength(1);
    expect((requests[0].tools as object[] | undefined)?.length ?? 0).toBe(enabled ? 1 : 0);
  },
);
