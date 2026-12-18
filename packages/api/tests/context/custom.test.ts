jest.mock('@langchain/mistralai', () => ({}));
jest.mock('../../src/cloud/runtime', () => ({
  prepareCloudTools: async () => ({ definitions: [], names: new Set(), sources: new Map() }),
  cloudInstructions: () => '',
}));
import { z } from 'zod';
import { StandardGraph, Providers } from '@librechat/agents';
import { HumanMessage, ToolMessage } from '@librechat/agents/langchain/messages';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { BaseMessage } from '@librechat/agents/langchain/messages';
import type { ModelServiceRuntimeConfig } from '@lorehelm/data-schemas';
import { modelToolRequestsAllowed, modelCapabilitySelection } from '@lorehelm/data-provider';
import {
  assertModelToolCompatibility,
  modelServiceRuntimeCapabilities,
} from '../../src/modelServices/native';
import { modelServiceMetadata } from '../../src/modelServices/profiles';
import { modelCatalogMetadata } from '../../src/modelServices/metadata';
import { modelServiceToCustomEndpoint } from '../../src/modelServices/service';
import { initializeCustom } from '../../src/endpoints/custom/initialize';
import { initializeAgent } from '../../src/agents/initialize';
import * as limits from '../../src/modelServices/context';
import { modelRequestFailure } from '../../src/modelServices/failure';
import { agentInitializationFailure } from '../../src/agents/initialization';
import { startExecutionTrace, auditEvent } from '../../src/agents/audit';
import type { ServerRequest } from '../../src/types';

const model = 'fixture-chat';
function service(
  baseURL = 'https://fixture.example/v1',
  metadata?: ModelServiceRuntimeConfig['modelMetadata'],
): ModelServiceRuntimeConfig {
  return {
    providerId: 'custom_0123456789abcdef01234567',
    displayName: 'Fixture',
    baseURL,
    apiKey: 'fixture-owner-key',
    enabled: true,
    connectionStatus: 'connected',
    enabledModels: [model],
    discoveredModels: [model],
    manualModels: [],
    modelMetadata: metadata,
  } as ModelServiceRuntimeConfig;
}
afterEach(() => jest.restoreAllMocks());

test.each([undefined, {}, modelCatalogMetadata({ data: [{ id: model }] })])(
  'unknown catalog capability permits only a standard request, with metadata unchanged: %j',
  (metadata) => {
    const configured = service(undefined, metadata);
    const before = structuredClone(configured);
    const capability = modelServiceRuntimeCapabilities(configured)[model];
    expect(capability.tools).toBeUndefined();
    expect(capability.toolProtocol).toBe('openai-compatible');
    expect(capability.nativeSearch).toBeUndefined();
    expect(modelToolRequestsAllowed(capability)).toBe(true);
    expect(modelCapabilitySelection(capability, { mcp: ['authorized'] }).mcp).toEqual([
      'authorized',
    ]);
    expect(() => assertModelToolCompatibility(capability, true)).not.toThrow();
    expect(() => assertModelToolCompatibility(undefined, true)).not.toThrow();
    expect(configured).toEqual(before);
  },
);

test.each([true, false])('explicit tool declaration remains authoritative: %s', (supported) => {
  const configured = service(undefined, {
    [model]: { capacities: {}, capabilities: { tools: { supported, source: 'API' } } },
  });
  const capability = modelServiceRuntimeCapabilities(configured)[model];
  expect(capability.tools).toBe(supported);
  expect(modelToolRequestsAllowed(capability)).toBe(supported);
  if (!supported) expect(() => assertModelToolCompatibility(capability, true)).toThrow('明确声明');
});

test('unknown support reaches real agent initialization and tool loading instead of a metadata veto', async () => {
  jest.spyOn(limits, 'readModelServiceContextLimit').mockResolvedValue({ context: 100000 });
  const configured = service();
  const endpoint = modelServiceToCustomEndpoint(configured);
  const loadTools = jest.fn(async () => ({
    tools: [],
    toolDefinitions: [
      {
        name: 'fixture_allowed',
        description: 'Fixture',
        parameters: { type: 'object', properties: {} },
      },
    ],
  }));
  const builtin = {
    name: 'rate_builtin_documents_word_generate',
    description: 'Create a Word or PDF report',
    parameters: { type: 'object', properties: {} },
  };
  const loadBuiltinTools = jest.fn(async () => [builtin]);
  const initialized = await initializeAgent(
    {
      req: {
        body: {},
        user: { id: 'viewer', tenantId: 'viewer-tenant' },
        config: { endpoints: { custom: [endpoint] } },
      } as ServerRequest,
      agent: {
        id: 'persisted',
        provider: configured.providerId,
        model,
        tools: ['fixture_allowed'],
        model_parameters: {},
      } as import('@lorehelm/data-provider').Agent,
      allowedProviders: new Set(),
      isInitialAgent: true,
      loadBuiltinTools,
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
  );
  expect(loadTools).toHaveBeenCalledTimes(1);
  expect(loadBuiltinTools).toHaveBeenCalledTimes(1);
  expect(initialized.toolDefinitions).toContainEqual(builtin);
  expect(initialized.toolRegistry?.get(builtin.name)).toEqual(builtin);
  expect(initialized.toolDefinitions).toEqual(
    expect.arrayContaining([expect.objectContaining({ name: 'fixture_allowed' })]),
  );
  const graph = new StandardGraph({
    agents: [
      {
        agentId: initialized.id,
        provider: Providers.OPENAI,
        tools: initialized.tools,
        toolDefinitions: initialized.toolDefinitions,
        toolRegistry: initialized.toolRegistry,
        clientOptions: { model },
      },
    ],
  });
  expect(graph.agentContexts.get(initialized.id)!.getToolsForBinding()).toEqual(
    expect.arrayContaining([expect.objectContaining({ name: builtin.name })]),
  );
});

test('custom IDs inherit only exact endpoint facts while capability catalogs remain separate', () => {
  const builtin = {
    ...service('https://open.bigmodel.cn/api/paas/v4'),
    providerId: 'zhipu-ai',
    discoveredModels: ['glm-5.3-flash'],
    enabledModels: ['glm-5.3-flash'],
  };
  const custom = { ...builtin, providerId: 'custom_0123456789abcdef01234567' };
  expect(modelServiceMetadata(custom)).toEqual(modelServiceMetadata(builtin));
  for (const baseURL of [
    'https://open.bigmodel.cn/api/coding/paas/v4',
    'https://open.bigmodel.cn.evil.example/api/paas/v4',
  ]) {
    const projected = modelServiceMetadata({ ...custom, baseURL })['glm-5.3-flash'];
    expect(projected.capabilities.tools).toMatchObject({ supported: true, source: 'CATALOG' });
    expect(
      Object.values(projected.capabilities).every((entry) => entry?.source === 'CATALOG'),
    ).toBe(true);
    if (baseURL === 'https://open.bigmodel.cn/api/coding/paas/v4')
      expect(projected.capacities.contextWindow).toMatchObject({
        value: 1000000,
        source: 'PROFILE',
      });
    else expect(projected.capacities).toEqual({});
    expect(projected.protocols).toBeUndefined();
  }
  custom.modelMetadata = {
    'glm-5.3-flash': {
      capacities: {},
      capabilities: { tools: { supported: false, source: 'API' } },
    },
  };
  expect(modelServiceMetadata(custom)['glm-5.3-flash'].capabilities.tools?.supported).toBe(false);
});

type Wire = {
  model: string;
  stream?: boolean;
  tools?: { type: string; function: { name: string } }[];
  thinking?: object;
  reasoning_effort?: string;
  messages: {
    role: string;
    content?: string;
    reasoning_content?: string;
    tool_calls?: object[];
    tool_call_id?: string;
  }[];
};
test.each([
  'https://token-plan-cn.xiaomimimo.com/v1',
  'https://ark.cn-beijing.volces.com/api/plan/v3',
])(
  'real SDK parses streamed calls and replays observed thinking to an MCP fixture without rewriting %s',
  async (baseURL) => {
    const configured = service(baseURL);
    const endpoint = modelServiceToCustomEndpoint(configured);
    expect(endpoint.baseURL).toBe(baseURL);
    const requests: Wire[] = [];
    const urls: string[] = [];
    const transport = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      urls.push(String(url));
      const body = JSON.parse(String(init?.body)) as Wire;
      requests.push(body);
      expect(body.thinking).toBeUndefined();
      expect(body.reasoning_effort).toBeUndefined();
      expect(body.tools?.[0].type).toBe('function');
      const first = requests.length === 1;
      const deltas = first
        ? [
            { role: 'assistant', reasoning_content: 'fixture reasoning' },
            {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_fixture',
                  type: 'function',
                  function: { name: 'fixture_read', arguments: '{"id":' },
                },
              ],
            },
            { tool_calls: [{ index: 0, function: { arguments: '"allowed"}' } }] },
          ]
        : [{ role: 'assistant', content: 'Fixture verified result.' }];
      const chunks = [
        ...deltas.map((delta) => ({ delta, finish_reason: null })),
        { delta: {}, finish_reason: first ? 'tool_calls' : 'stop' },
      ];
      return new Response(
        chunks
          .map(
            (choice) =>
              `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model, choices: [{ index: 0, ...choice }] })}\n\n`,
          )
          .join('') + 'data: [DONE]\n\n',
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
          provider: Providers.OPENAI,
          tools: [],
          toolDefinitions: [
            {
              name: 'fixture_read',
              description: 'Read the authorized fixture',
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
            configuration: initialized.configOptions,
          },
        },
      ],
    });
    const call = graph.createCallModel('fixture');
    const invoke = (messages: BaseMessage[]) =>
      call({ messages } as Parameters<typeof call>[0], {
        configurable: { run_id: 'fixture-run', thread_id: 'fixture-thread' },
        metadata: { langgraph_node: 'agent=fixture', langgraph_step: requests.length },
      });
    let count = 0;
    const server = new McpServer({ name: 'custom-compatibility-fixture', version: '1' });
    server.tool('fixture_read', { id: z.string() }, async ({ id }) => {
      count++;
      return { content: [{ type: 'text', text: JSON.stringify({ id, value: 'verified' }) }] };
    });
    const client = new Client({ name: 'custom-fixture-client', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(a);
      await client.connect(b);
      const question = new HumanMessage('Read the fixture.');
      const first = await invoke([question]);
      const answer = first.messages!.at(
        -1,
      )! as import('@librechat/agents/langchain/messages').AIMessage;
      expect(answer.tool_calls).toEqual([
        { id: 'call_fixture', name: 'fixture_read', args: { id: 'allowed' }, type: 'tool_call' },
      ]);
      const nativeCall = answer.tool_calls![0];
      const result = await client.callTool({ name: nativeCall.name, arguments: nativeCall.args });
      const resultMessage = new ToolMessage({
        content: JSON.stringify(result),
        tool_call_id: nativeCall.id!,
      });
      const second = await invoke([question, answer, resultMessage]);
      expect(second.messages!.at(-1)!.content).toBe('Fixture verified result.');
      expect(
        requests[1].messages.find((message) => message.role === 'assistant')?.reasoning_content,
      ).toBe('fixture reasoning');
      await invoke([
        question,
        answer,
        resultMessage,
        ...second.messages!,
        new HumanMessage('Continue from the same evidence.'),
      ]);
      expect(requests[2].messages.find((message) => message.tool_calls)?.reasoning_content).toBe(
        'fixture reasoning',
      );
      expect(count).toBe(1);
      expect(transport).toHaveBeenCalledTimes(3);
      expect(urls.every((url) => url === baseURL + '/chat/completions')).toBe(true);
      expect(modelServiceRuntimeCapabilities(configured)[model].tools).toBeUndefined();
    } finally {
      await client.close();
      await server.close();
    }
  },
);

test.each([
  [401, 'invalid_api_key', '', 'MODEL_AUTHORIZATION_FAILED'],
  [403, 'permission_denied', '', 'MODEL_AUTHORIZATION_FAILED'],
  [402, 'credit_balance_exhausted', '', 'MODEL_QUOTA_EXHAUSTED'],
  [429, 'rate_limited', '', 'MODEL_RATE_LIMITED'],
  [404, 'model_not_found', '', 'MODEL_NOT_FOUND'],
  [404, '', '', 'MODEL_ENDPOINT_NOT_FOUND'],
  [400, 'unsupported_parameter', 'tools', 'MODEL_TOOL_PROTOCOL_REJECTED'],
  [422, 'invalid_parameter', 'thinking', 'MODEL_REASONING_PROTOCOL_REJECTED'],
  [400, 'invalid_parameter', 'temperature', 'MODEL_REQUEST_REJECTED'],
])(
  'public request failure is classified independently: %s %s %s',
  (status, code, param, expected) => {
    const error = Object.assign(new Error('unsupported parameter; api_key=fixture-secret'), {
      status,
      code,
      param,
    });
    expect(modelRequestFailure(error)?.code).toBe(expected);
    expect(JSON.stringify(modelRequestFailure(error))).not.toContain('fixture-secret');
  },
);

test.each([
  ['ETIMEDOUT', 'Request failed.'],
  ['ECONNRESET', 'Request failed.'],
  ['', 'Connection error.'],
  ['', 'Request timed out.'],
])('network failures retain a connection diagnosis: %s %s', (code, message) => {
  expect(modelRequestFailure(Object.assign(new Error(message), { code }))?.code).toBe(
    'MODEL_CONNECTION_FAILED',
  );
});

test('failed initialization preserves the selected orchestration and zero actual dispatch, with a failed terminal audit', async () => {
  const scope = {};
  startExecutionTrace(scope, {
    conversationId: 'conversation',
    messageId: 'placeholder_',
    parentMessageId: 'question',
  });
  auditEvent(scope, {
    id: 'route',
    type: 'SKILL',
    title: '智能体编排方案',
    status: 'SUCCESS_WITH_DATA',
    shortSummary: '已选中测试方案',
    facts: [{ key: 'selectionStatus', value: 'SELECTED' }],
  });
  const payload = await agentInitializationFailure(
    scope,
    Object.assign(new Error('unsupported tools'), { status: 400, param: 'tools' }),
    { conversationId: 'conversation', messageId: 'placeholder_', parentMessageId: 'question' },
  );
  expect(payload.metadata.streamStartFailed).toBe(true);
  expect(payload.metadata.resultDeliveryError.diagnostics?.code).toBe(
    'MODEL_TOOL_PROTOCOL_REJECTED',
  );
  expect(payload.metadata.executionTrace?.status).toBe('FAILED');
  expect(
    payload.metadata.executionTrace?.events.find((event) => event.id === 'route')?.facts,
  ).toContainEqual({ key: 'selectionStatus', value: 'SELECTED' });
  expect(
    payload.metadata.executionTrace?.events.filter((event) => event.type === 'TOOL'),
  ).toHaveLength(0);
});

test('a local unsupported request protocol produces a recoverable initialization failure without blaming or calling the provider', async () => {
  const scope = {};
  startExecutionTrace(scope, {
    conversationId: 'protocol-conversation',
    messageId: 'placeholder_',
  });
  const payload = await agentInitializationFailure(
    scope,
    Object.assign(new Error('当前自定义模型服务尚未适配原生 Gemini 请求协议。'), {
      code: 'MODEL_PROTOCOL_UNSUPPORTED',
      statusCode: 400,
    }),
    { conversationId: 'protocol-conversation', messageId: 'placeholder_' },
  );
  expect(payload.metadata.streamStartFailed).toBe(true);
  expect(payload.metadata.resultDeliveryError.diagnostics?.code).toBe('MODEL_PROTOCOL_UNSUPPORTED');
  expect(payload.metadata.executionTrace?.status).toBe('FAILED');
  expect(payload.metadata.executionTrace?.events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: 'initialization:failed',
        responsibilityHint: 'LOREHELM_RUNTIME',
        status: 'FAILED',
      }),
    ]),
  );
  expect(
    payload.metadata.executionTrace?.events.filter((event) => event.type === 'TOOL'),
  ).toHaveLength(0);
});

test.each([
  [400, 'unsupported_parameter', 'tools', 'MODEL_TOOL_PROTOCOL_REJECTED'],
  [400, 'invalid_parameter', 'thinking', 'MODEL_REASONING_PROTOCOL_REJECTED'],
  [401, 'invalid_api_key', undefined, 'MODEL_AUTHORIZATION_FAILED'],
  [402, 'credit_balance_exhausted', undefined, 'MODEL_QUOTA_EXHAUSTED'],
  [429, 'rate_limit_exceeded', undefined, 'MODEL_RATE_LIMITED'],
  [404, 'model_not_found', undefined, 'MODEL_NOT_FOUND'],
])(
  'actual SDK rejection stays distinct without a tool dispatch: %s %s',
  async (status, code, param, expected) => {
    const configured = service();
    const endpoint = modelServiceToCustomEndpoint(configured);
    const transport = jest.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              message: 'Unsupported request parameter',
              code,
              param,
              type: 'invalid_request_error',
            },
          }),
          { status: Number(status), headers: { 'content-type': 'application/json' } },
        ),
    );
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
          provider: Providers.OPENAI,
          tools: [],
          toolDefinitions: [
            {
              name: 'fixture_read',
              description: 'Read fixture',
              parameters: { type: 'object', properties: {} },
            },
          ],
          clientOptions: {
            ...initialized.llmConfig,
            streaming: false,
            maxRetries: 0,
            configuration: initialized.configOptions,
          },
        },
      ],
    });
    const call = graph.createCallModel('fixture');
    let failure: Error | undefined;
    try {
      await call({ messages: [new HumanMessage('Read fixture')] } as Parameters<typeof call>[0], {
        configurable: { run_id: 'failure-run', thread_id: 'failure-thread' },
        metadata: { langgraph_node: 'agent=fixture', langgraph_step: 0 },
      });
    } catch (error) {
      failure = error as Error;
    }
    expect(failure).toBeDefined();
    expect(modelRequestFailure(failure!)?.code).toBe(expected);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(modelServiceRuntimeCapabilities(configured)[model].tools).toBeUndefined();
  },
);

test.each([true, false, undefined])(
  'reasoning capability alone never adds thinking parameters: %s',
  async (supported) => {
    const configured = service(undefined, {
      [model]: {
        capacities: {},
        capabilities: {
          ...(supported == null ? {} : { reasoning: { supported, source: 'API' as const } }),
        },
      },
    });
    const endpoint = modelServiceToCustomEndpoint(configured);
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
    expect(initialized.llmConfig.modelKwargs?.thinking).toBeUndefined();
    expect(initialized.llmConfig.modelKwargs?.reasoning_effort).toBeUndefined();
    expect(endpoint.customParams).toBeUndefined();
    expect(modelServiceMetadata(configured)[model].capabilities.reasoning?.supported).toBe(
      supported,
    );
  },
);
