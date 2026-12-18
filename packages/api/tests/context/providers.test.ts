jest.mock('@langchain/mistralai', () => ({}));
import dns from 'node:dns';
import axios from 'axios';
import { Socket } from 'node:net';
import { HttpsProxyAgent } from 'https-proxy-agent';
import type { ClientRequest } from 'node:http';
import { StandardGraph, Providers } from '@librechat/agents';
import { HumanMessage } from '@librechat/agents/langchain/messages';
import type { AIMessage } from '@librechat/agents/langchain/messages';
import type { ModelServiceRuntimeConfig } from '@lorehelm/data-schemas';
import type { TModelAPIProtocol, TModelMetadataMap } from '@lorehelm/data-provider';
import { modelCatalogMetadata } from '../../src/modelServices/metadata';
import { modelServiceRuntimeCapabilities } from '../../src/modelServices/native';
import { modelRequestProtocol, assertModelRequestProtocol } from '../../src/modelServices/protocol';
import { modelServiceReasoningReplay } from '../../src/modelServices/reasoning';
import {
  documentedCatalogSupplement,
  enrichModelCatalog,
} from '../../src/modelServices/supplement';
import { initializeCustom } from '../../src/endpoints/custom/initialize';
import type { ServerRequest } from '../../src/types';

const model = 'fixture/custom-model';
function service(baseURL: string, modelMetadata?: TModelMetadataMap): ModelServiceRuntimeConfig {
  return {
    providerId: 'custom_0123456789abcdef01234567',
    displayName: 'Fixture',
    baseURL,
    apiKey: 'synthetic-key',
    enabled: true,
    connectionStatus: 'connected',
    enabledModels: [model],
    discoveredModels: [model],
    manualModels: [],
    modelMetadata,
  } as ModelServiceRuntimeConfig;
}
afterEach(() => jest.restoreAllMocks());

test('standard catalog adapters preserve explicit denials and separate protocol from capability', () => {
  const metadata = modelCatalogMetadata({
    data: [
      { id: 'routed', supported_endpoint_types: ['openai-response', 'anthropic'] },
      { id: 'flags', capabilities: { tools: false, thinking: true }, tags: '工具,视觉,1M' },
      {
        model_name: 'aliases',
        supports_function_calling: true,
        supports_reasoning: false,
        supported_parameters: ['reasoning'],
        api_protocols: ['openai'],
      },
      {
        id: 'ep-fixture',
        base_model: 'deepseek-v4-flash',
        supported_endpoints: ['chat/completions'],
      },
    ],
  });
  expect(metadata.routed.protocols?.supported).toEqual(['responses', 'anthropic']);
  expect(metadata.routed.capabilities.tools).toBeUndefined();
  expect(metadata.flags.capabilities.tools?.supported).toBe(false);
  expect(metadata.flags.capabilities.reasoning?.supported).toBe(true);
  expect(metadata.flags.capabilities.vision?.supported).toBe(true);
  expect(metadata.flags.capacities).toEqual({});
  expect(metadata.aliases.capabilities.reasoning?.supported).toBe(false);
  expect(metadata.aliases.capabilities.tools?.supported).toBe(true);
  expect(metadata['ep-fixture'].modelIdentity).toEqual({
    value: 'deepseek-v4-flash',
    source: 'API',
  });
});

test('unknown providers use standard chat; stale settings remain listable but fail execution validation', () => {
  const metadata = modelCatalogMetadata({
    data: [{ id: model, supported_endpoint_types: ['openai-response'] }],
  })[model];
  expect(modelRequestProtocol(undefined, undefined)).toBe('chat-completions');
  expect(modelRequestProtocol(metadata, undefined)).toBe('responses');
  expect(modelRequestProtocol(metadata, { requestProtocol: 'chat-completions' })).toBe(
    'chat-completions',
  );
  expect(() =>
    assertModelRequestProtocol('chat-completions', metadata.protocols?.supported),
  ).toThrow('接口清单');
  expect(() =>
    assertModelRequestProtocol('responses', metadata.protocols?.supported),
  ).not.toThrow();
});

test('same-host official public catalog enriches only credential-available models and cannot override /models', async () => {
  const metadata = modelCatalogMetadata({
    data: [{ id: model, capabilities: { tools: false }, supported_endpoint_types: ['openai'] }],
  });
  const fetcher = jest.fn(async () => ({
    data: [
      {
        model_name: model,
        tags: '推理,工具,视觉,1M',
        supported_endpoint_types: ['openai-response'],
      },
      { model_name: 'unavailable', tags: '工具' },
    ],
  }));
  const result = await enrichModelCatalog(
    service('https://open.cherryin.net/v1'),
    metadata,
    fetcher,
  );
  expect(fetcher.mock.calls).toEqual([['https://open.cherryin.net/api/pricing']]);
  expect(Object.keys(result)).toEqual([model]);
  expect(result[model].capabilities.tools?.supported).toBe(false);
  expect(result[model].capabilities.reasoning).toEqual(
    expect.objectContaining({
      supported: true,
      source: 'API',
      reference: 'https://open.cherryin.net/api/pricing',
    }),
  );
  expect(result[model].capacities).toEqual({});
  expect(result[model].protocols?.supported).toEqual(['chat-completions']);
});

test.each([
  'https://open.cherryin.net.evil.example/v1',
  'http://open.cherryin.net/v1',
  'https://open.cherryin.net/v1?redirect=http://127.0.0.1',
  'https://unrelated.example/v1',
])('never sends supplement requests or borrows official declarations for %s', async (baseURL) => {
  const metadata = modelCatalogMetadata({ data: [{ id: model }] });
  const fetcher = jest.fn(async () => ({ data: [] }));
  expect(await enrichModelCatalog(service(baseURL), metadata, fetcher)).toBe(metadata);
  expect(fetcher).not.toHaveBeenCalled();
  expect(documentedCatalogSupplement({ baseURL }, 'openai/gpt-5.6-luna')).toBeUndefined();
});

test('supplement failure preserves authenticated declarations, bundled official snapshot supports all declared IDs', async () => {
  const configured = service('https://open.cherryin.net/v1');
  const metadata = modelCatalogMetadata({ data: [{ id: model }] });
  expect(
    await enrichModelCatalog(configured, metadata, async () => {
      throw new Error('timeout');
    }),
  ).toBe(metadata);
  for (const id of ['openai/gpt-5.6-luna', 'qwen/qwen3.8-flash']) {
    const entry = documentedCatalogSupplement(configured, id);
    expect(entry?.capabilities.tools).toEqual(
      expect.objectContaining({ supported: true, source: 'PROFILE' }),
    );
    expect(entry?.protocols?.supported.length).toBeGreaterThan(0);
  }
});

test('reasoning history replay is independently configurable without asserting thinking capability', () => {
  expect(modelServiceReasoningReplay('https://unknown.example/v1')).toBe(false);
  expect(modelServiceReasoningReplay('https://unknown.example/v1', 'enabled')).toBe(true);
  expect(
    modelServiceReasoningReplay('https://ark.cn-beijing.volces.com/api/plan/v3', 'disabled'),
  ).toBe(false);
  expect(modelServiceReasoningReplay('https://ark.cn-beijing.volces.com/api/v3')).toBe(true);
});

const scenarios: Array<[string, TModelAPIProtocol]> = [
  ['https://unknown.example/v1', 'chat-completions'],
  ['https://ark.cn-beijing.volces.com/api/v3', 'chat-completions'],
  ['https://ark.cn-beijing.volces.com/api/plan/v3', 'chat-completions'],
  ['https://open.cherryin.net/v1', 'responses'],
  ['https://compatible.example/v1', 'anthropic'],
];
test.each(scenarios)(
  'real SDK preserves %s and serializes/parses %s native streamed tool calls',
  async (baseURL, protocol) => {
    const configured = service(baseURL, {
      [model]: {
        capacities: {},
        capabilities: { tools: { supported: true, source: 'API' } },
        protocols: { supported: [protocol], source: 'API' },
      },
    });
    const endpoint = {
      name: configured.providerId,
      apiKey: configured.apiKey,
      baseURL,
      models: { default: [model], fetch: false },
      modelCapabilities: modelServiceRuntimeCapabilities(configured),
    };
    const requests: Array<{
      url: string;
      body: { model: string; tools?: object[]; thinking?: object; reasoning_effort?: string };
    }> = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      requests.push({ url, body: JSON.parse(String(init?.body)) });
      const tool = {
        type: 'function_call',
        id: 'fc_fixture',
        call_id: 'call_fixture',
        name: 'fixture_read',
        arguments: '{"id":"allowed"}',
        status: 'completed',
      };
      const events = (() => {
        if (protocol === 'responses')
          return [
            { type: 'response.created', response: { id: 'resp_fixture', model } },
            {
              type: 'response.output_item.added',
              output_index: 0,
              item: { ...tool, arguments: '' },
            },
            {
              type: 'response.function_call_arguments.delta',
              output_index: 0,
              item_id: tool.id,
              delta: '{"id":',
            },
            {
              type: 'response.function_call_arguments.delta',
              output_index: 0,
              item_id: tool.id,
              delta: '"allowed"}',
            },
            {
              type: 'response.completed',
              response: {
                id: 'resp_fixture',
                object: 'response',
                model,
                status: 'completed',
                output: [tool],
                usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
              },
            },
          ];
        if (protocol === 'anthropic')
          return [
            {
              type: 'message_start',
              message: {
                id: 'msg_fixture',
                type: 'message',
                role: 'assistant',
                content: [],
                model,
                usage: { input_tokens: 1, output_tokens: 0 },
              },
            },
            {
              type: 'content_block_start',
              index: 0,
              content_block: {
                type: 'tool_use',
                id: 'call_fixture',
                name: 'fixture_read',
                input: {},
              },
            },
            {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'input_json_delta', partial_json: '{"id":' },
            },
            {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'input_json_delta', partial_json: '"allowed"}' },
            },
            { type: 'content_block_stop', index: 0 },
            {
              type: 'message_delta',
              delta: { stop_reason: 'tool_use', stop_sequence: null },
              usage: { output_tokens: 1 },
            },
            { type: 'message_stop' },
          ];
        return [
          {
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_fixture',
                      type: 'function',
                      function: { name: 'fixture_read', arguments: '{"id":' },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          {
            choices: [
              {
                index: 0,
                delta: { tool_calls: [{ index: 0, function: { arguments: '"allowed"}' } }] },
                finish_reason: 'tool_calls',
              },
            ],
          },
        ];
      })();
      return new Response(
        events
          .map(
            (event) =>
              `${'type' in event ? `event: ${event.type}\n` : ''}data: ${JSON.stringify(event)}\n\n`,
          )
          .join('') + (protocol === 'chat-completions' ? 'data: [DONE]\n\n' : ''),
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
      model_parameters: { model },
      db: { getUserKey: async () => '', getUserKeyValues: async () => ({}) },
    });
    const graph = new StandardGraph({
      agents: [
        {
          agentId: 'fixture',
          provider: initialized.provider ?? Providers.OPENAI,
          tools: [],
          toolDefinitions: [
            {
              name: 'fixture_read',
              description: 'Fixture only',
              parameters: {
                type: 'object',
                properties: { id: { type: 'string' } },
                required: ['id'],
              },
            },
          ],
          clientOptions: {
            ...initialized.llmConfig,
            streaming: true,
            maxRetries: 0,
            ...(protocol === 'anthropic' ? {} : { configuration: initialized.configOptions }),
          },
        },
      ],
    });
    const answer = await graph.createCallModel('fixture')(
      { messages: [new HumanMessage('Read authorized fixture')] } as Parameters<
        ReturnType<typeof graph.createCallModel>
      >[0],
      {
        configurable: { run_id: 'fixture', thread_id: 'fixture' },
        metadata: { langgraph_node: 'agent=fixture', langgraph_step: 0 },
      },
    );
    expect((answer.messages?.at(-1) as AIMessage).tool_calls).toEqual([
      { id: 'call_fixture', name: 'fixture_read', args: { id: 'allowed' }, type: 'tool_call' },
    ]);
    expect(requests).toHaveLength(1);
    const suffix = {
      'chat-completions': '/chat/completions',
      responses: '/responses',
      anthropic: '/messages',
    }[protocol];
    expect(requests[0].url).toBe(baseURL + suffix);
    expect(requests[0].body.model).toBe(model);
    expect(requests[0].body.tools).toHaveLength(1);
    if (protocol === 'anthropic') expect(requests[0].body.thinking).toEqual({ type: 'disabled' });
    else expect(requests[0].body.thinking).toBeUndefined();
    expect(requests[0].body.reasoning_effort).toBeUndefined();
  },
);

test.each(['anthropic', 'chat-completions', 'responses'] as const)(
  'request protocol %s does not mix incompatible native-search parameter dialects',
  (protocol) => {
    const configured = service('https://api.deepseek.com/v1', {
      [model]: { capacities: {}, capabilities: { webSearch: { supported: true, source: 'API' } } },
    });
    configured.modelSettings = { [model]: { requestProtocol: protocol, nativeWebSearch: true } };
    const runtime = modelServiceRuntimeCapabilities(configured)[model];
    expect(runtime.requestProtocol).toBe(protocol);
    expect(runtime.nativeSearch).toBe(protocol === 'responses' ? 'responses' : undefined);
    expect(runtime.defaultWebSearch).toBe(protocol === 'responses');
    if (protocol === 'anthropic') expect(runtime.toolProtocol).toBe('anthropic');
  },
);

test('Gemini-only entries remain discoverable but fail locally before wrong-protocol dispatch', async () => {
  const configured = service('https://compatible.example/v1', {
    [model]: {
      capacities: {},
      capabilities: {},
      protocols: { supported: ['gemini'], source: 'API' },
    },
  });
  const runtime = modelServiceRuntimeCapabilities(configured);
  expect(runtime[model].requestProtocol).toBe('gemini');
  expect(runtime[model].toolProtocol).toBeUndefined();
  const endpoint = {
    name: configured.providerId,
    apiKey: configured.apiKey,
    baseURL: configured.baseURL,
    models: { default: [model], fetch: false },
    modelCapabilities: runtime,
  };
  const fetch = jest.spyOn(globalThis, 'fetch');
  await expect(
    initializeCustom({
      req: {
        body: {},
        user: { id: 'owner', tenantId: 'tenant' },
        config: { endpoints: { custom: [endpoint] } },
      } as ServerRequest,
      endpoint: endpoint.name,
      model_parameters: { model },
      db: { getUserKey: async () => '', getUserKeyValues: async () => ({}) },
    }),
  ).rejects.toMatchObject({ code: 'MODEL_PROTOCOL_UNSUPPORTED' });
  expect(fetch).not.toHaveBeenCalled();
});

test('untrusted catalog keys and unknown protocol names cannot resolve inherited object properties', () => {
  const metadata = modelCatalogMetadata({
    data: [
      { id: 'toString', supported_endpoint_types: ['constructor', '__proto__', 'openai'] },
      { id: '__proto__', capabilities: { tools: true } },
    ],
  });
  expect(Object.keys(metadata)).toEqual(['toString']);
  expect(metadata.toString).toEqual(
    expect.objectContaining({ protocols: { supported: ['chat-completions'], source: 'API' } }),
  );
  expect(
    documentedCatalogSupplement({ baseURL: 'https://open.cherryin.net/v1' }, 'toString'),
  ).toBeUndefined();
});

test('existing CherryIN ID-only records gain native labels and a usable protocol without changing availability', () => {
  const ids = ['openai/gpt-5.6-luna', 'qwen/qwen3.8-flash'];
  const configured = {
    ...service('https://open.cherryin.net/v1'),
    discoveredModels: ids,
    enabledModels: [ids[0]],
  };
  const runtime = modelServiceRuntimeCapabilities(configured);
  expect(Object.keys(runtime)).toEqual(ids);
  expect(runtime[ids[0]]).toMatchObject({
    tools: true,
    requestProtocol: 'responses',
    supportedProtocols: ['responses', 'anthropic'],
  });
  expect(runtime[ids[1]]).toMatchObject({ tools: true, requestProtocol: 'chat-completions' });
  expect(configured.enabledModels).toEqual([ids[0]]);
  expect(configured.discoveredModels).toEqual(ids);
});

test.each(['93.184.216.34', '127.0.0.1'])(
  'public supplement inherits the configured proxy and pins validated DNS %s before CONNECT',
  async (address) => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      PROXY: 'http://127.0.0.1:7897',
      proxy: '',
      NO_PROXY: '',
      no_proxy: '',
    });
    jest.spyOn(dns.promises, 'lookup').mockResolvedValue([{ address, family: 4 }]);
    const connect = jest
      .spyOn(HttpsProxyAgent.prototype, 'connect')
      .mockResolvedValue(new Socket());
    const get = jest.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      expect(url).toBe('https://open.cherryin.net/api/pricing');
      expect(config).toMatchObject({
        timeout: 5000,
        maxRedirects: 0,
        maxContentLength: 8 * 1024 * 1024,
      });
      expect(config?.headers?.Authorization).toBeUndefined();
      expect(config?.headers?.['x-api-key']).toBeUndefined();
      expect(config?.headers?.Cookie).toBeUndefined();
      const agent = config?.httpsAgent as HttpsProxyAgent<string>;
      expect(agent.proxy.href).toBe('http://127.0.0.1:7897/');
      await agent.connect({} as ClientRequest, {
        host: 'open.cherryin.net',
        port: 443,
        secureEndpoint: true,
      });
      return { data: { data: [{ model_name: model, tags: '工具' }] } };
    });
    const metadata = modelCatalogMetadata({ data: [{ id: model }] });
    const enriched = await enrichModelCatalog(service('https://open.cherryin.net/v1'), metadata);
    expect(get).toHaveBeenCalledTimes(1);
    if (address === '127.0.0.1') {
      expect(connect).not.toHaveBeenCalled();
      expect(enriched).toBe(metadata);
      return;
    }
    expect(connect).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ host: address, servername: 'open.cherryin.net', port: 443 }),
    );
    expect(enriched[model].capabilities.tools?.supported).toBe(true);
  },
);
