jest.mock('@langchain/mistralai', () => ({}));
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { StandardGraph, Providers } from '@librechat/agents';
import { HumanMessage } from '@librechat/agents/langchain/messages';
import { modelServiceSettingsSchema } from '@lorehelm/data-provider';
import { initializeCustom } from '../../src/endpoints/custom/initialize';
import { resolveModelCapacity } from '../../src/modelServices/profiles';
import { modelServiceToCustomEndpoint } from '../../src/modelServices/service';
import { mainOutputPlan, mainOutputConfiguration } from '../../src/agents/delivery';
import { installInvocationGuard } from '../../src/agents/invocation';
import type { ModelServiceRuntimeConfig } from '@lorehelm/data-schemas';
import type { ServerRequest } from '../../src/types';

afterEach(() => jest.restoreAllMocks());

const model = 'fixture-model';
const settings = {
  contextWindow: 200000,
  maxOutputTokens: 64000,
  outputTokenLimit: 32000,
  outputTokenParameter: 'max_completion_tokens' as const,
};
const service = {
  providerId: 'custom_0123456789abcdef01234567',
  displayName: 'Fixture',
  apiKey: 'fixture-only',
  baseURL: 'https://example.com/v1',
  enabledModels: [model, 'o3-fixture'],
  modelSettings: {
    [model]: settings,
    'o3-fixture': { ...settings, outputTokenParameter: 'max_tokens' as const },
  },
} as ModelServiceRuntimeConfig;

test.each([
  { outputTokenLimit: 0 },
  { contextWindow: -1 },
  { outputTokenLimit: 1.5 },
  { outputTokenLimit: '32000' },
  { outputTokenLimit: Infinity },
  { outputTokenLimit: Number.MAX_SAFE_INTEGER + 1 },
  { maxOutputTokens: 100, outputTokenLimit: 101 },
  { contextWindow: 100, maxInputTokens: 101 },
  { contextWindow: 100, maxOutputTokens: 101 },
  { outputTokenParameter: 'arbitrary' },
  { apiKey: 'forbidden' },
])('invalid settings are rejected: %j', (value) => {
  expect(modelServiceSettingsSchema.safeParse({ [model]: value }).success).toBe(false);
});

test('manual capacities fill unknowns and cannot raise provider declarations', () => {
  expect(resolveModelCapacity(service, model)).toMatchObject({
    context: 200000,
    maxOutputTokens: 64000,
    contextSource: 'CONFIGURED',
  });
  expect(
    resolveModelCapacity(service, model, { context: 100000, maxOutputTokens: 16000 }),
  ).toMatchObject({ context: 100000, maxOutputTokens: 16000, contextSource: 'CATALOG' });
  expect(resolveModelCapacity(service, 'unconfigured')).toEqual(
    expect.objectContaining({ context: undefined, maxOutputTokens: undefined }),
  );
  expect(modelServiceSettingsSchema.safeParse(JSON.parse('{"__proto__": {}}')).success).toBe(false);
});

test.each([
  [model, undefined, 'max_completion_tokens', 32000],
  [model, 8000, 'max_completion_tokens', 8000],
  [model, 99999, 'max_completion_tokens', 64000],
  ['o3-fixture', undefined, 'max_tokens', 32000],
] as const)(
  'the real SDK sends one configured field for %s (override %s)',
  async (selectedModel, override, parameter, expected) => {
    const endpoint = modelServiceToCustomEndpoint(service);
    const payloads: Array<Record<string, unknown>> = [];
    const transport = jest.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      payloads.push(body);
      return new Response(
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion',
          created: 1,
          model: selectedModel,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'complete' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    });
    jest.spyOn(globalThis, 'fetch').mockImplementation(transport);
    const initialized = await initializeCustom({
      req: {
        body: {},
        user: { id: 'fixture-owner', tenantId: 'fixture-tenant' },
        config: { endpoints: { custom: [endpoint] } },
      } as ServerRequest,
      endpoint: endpoint.name,
      model_parameters: { model: selectedModel, ...(override ? { maxTokens: override } : {}) },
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
    const context = graph.agentContexts.get('fixture')!;
    installInvocationGuard(
      context,
      200000,
      {},
      {
        query: 'report',
        contextLimit: 200000,
        ...mainOutputConfiguration(initialized.llmConfig, [{ maxTokens: override }]),
        serviceDefault: settings.outputTokenLimit,
        providerMax: 64000,
        outputTokenParameter: parameter,
      },
    );
    await graph.createCallModel('fixture')(
      { messages: [new HumanMessage('fixture')] } as Parameters<
        ReturnType<typeof graph.createCallModel>
      >[0],
      {
        configurable: { run_id: 'fixture-run', thread_id: 'fixture-thread' },
        metadata: { langgraph_node: 'agent=fixture', langgraph_step: 0 },
      },
    );
    expect(payloads).toHaveLength(1);
    expect(payloads[0][parameter]).toBe(expected);
    expect(payloads[0]).not.toHaveProperty(
      parameter === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens',
    );
    expect(initialized.configOptions?.fetch).toBeInstanceOf(Function);
  },
);

test('model settings persist within owner scope and shared assistants inherit their bound service', () => {
  const output = execFileSync(
    process.execPath,
    [path.join(__dirname, '../fixtures/settings.cjs')],
    {
      cwd: path.resolve(__dirname, '../../../..'),
      encoding: 'utf8',
      timeout: 60000,
      env: { ...process.env, MONGOMS_RUNTIME_DOWNLOAD: 'false' },
    },
  );
  expect(output).toContain('VERIFIED: model settings and ownership');
  expect(output).toContain('test port released');
}, 65000);

test('service defaults remain binding below declared capability and explicit overrides take priority', () => {
  const input = {
    query: 'report',
    contextLimit: 200000,
    serviceDefault: 32000,
    providerMax: 64000,
  };
  expect(mainOutputPlan(input)).toMatchObject({ maxTokens: 32000, limitedBy: ['SERVICE_DEFAULT'] });
  expect(mainOutputPlan({ ...input, configured: 8000 })).toMatchObject({
    maxTokens: 8000,
    limitedBy: ['EXPLICIT_CONFIG'],
  });
  expect(mainOutputPlan({ ...input, providerMax: 16000 })).toMatchObject({
    maxTokens: 16000,
    limitedBy: ['PROVIDER'],
  });
  const context = {
    clientOptions: { maxTokens: 32000 },
    instructions: 'fixture',
    getToolsForBinding: () => [],
  } as Parameters<typeof installInvocationGuard>[0];
  installInvocationGuard(context, 200000, {}, input);
  const budget = context.pruneMessages!({ messages: [new HumanMessage('fixture')] });
  expect(budget.contextBudget).toBe(200000 - 32000 - 4096 - 2048);
});
