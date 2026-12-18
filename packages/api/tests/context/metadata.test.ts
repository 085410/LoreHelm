jest.mock('@langchain/mistralai', () => ({}));
import axios from 'axios';
import { modelMetadataMapSchema } from '@lorehelm/data-provider';
import { modelCatalogMetadata } from '../../src/modelServices/metadata';
import { modelContextDeclarations } from '../../src/modelServices/declarations';
import { modelServiceMetadata, resolveModelCapacity } from '../../src/modelServices/profiles';
import { fetchModels } from '../../src/endpoints/models';
import type { ModelServiceRuntimeConfig } from '@lorehelm/data-schemas';

jest.mock('axios', () => ({ get: jest.fn() }));
const get = jest.mocked(axios.get);
const time = '2026-10-16T00:00:00.000Z';

test('catalog capacities and capabilities are parsed together without persisting extra payload', () => {
  const input = {
    data: [
      {
        id: 'fixture',
        context_window: 100000,
        max_input_tokens: 90000,
        max_output_tokens: 32000,
        apiKey: 'must-not-survive',
        description: 'tools web reasoning',
        capabilities: { thinking: { supported: true }, function_calling: true, web_search: false },
      },
    ],
  };
  const metadata = modelCatalogMetadata(input, time).fixture;
  expect(metadata.capacities).toEqual({
    contextWindow: { value: 100000, source: 'API' },
    maxInputTokens: { value: 90000, source: 'API' },
    maxOutputTokens: { value: 32000, source: 'API' },
  });
  expect(metadata.capabilities).toEqual({
    reasoning: { supported: true, source: 'API' },
    tools: { supported: true, source: 'API' },
    webSearch: { supported: false, source: 'API' },
  });
  expect(JSON.stringify(metadata)).not.toMatch(/must-not-survive|description|apiKey/);
  expect(modelContextDeclarations(input)).toEqual({
    fixture: { context: 100000, maxInputTokens: 90000, maxOutputTokens: 32000 },
  });
  expect(modelMetadataMapSchema.safeParse({ fixture: metadata }).success).toBe(true);
});

test('missing declarations are unknown even for persuasive names, never implicit false or web search', () => {
  const result = modelCatalogMetadata(
    {
      data: [
        { id: 'deepseek-thinking-tools-web-vision', description: 'supports everything' },
        { id: 'tool-only', supported_parameters: ['tools', 'reasoning_effort'] },
      ],
    },
    time,
  );
  expect(result['deepseek-thinking-tools-web-vision']).toEqual({
    capacities: {},
    capabilities: {},
    checkedAt: time,
  });
  expect(result['tool-only'].capabilities).toEqual({
    tools: { supported: true, source: 'API' },
    reasoning: { supported: true, source: 'API' },
  });
  expect(result['tool-only'].capabilities.webSearch).toBeUndefined();
});

test('OpenRouter, native model-info, Claude model metadata and camel-case limits preserve distinct contracts', () => {
  const openrouter = {
    id: 'routed',
    context_length: 128000,
    top_provider: { context_length: 64000, max_completion_tokens: 16000 },
    supported_parameters: ['tools'],
    architecture: { input_modalities: ['text', 'image', 'audio', 'video'] },
  };
  const claude = {
    id: 'claude-fixture',
    type: 'model',
    max_input_tokens: 200000,
    max_tokens: 64000,
    capabilities: {
      thinking: { supported: true },
      server_tools: { web_search: { supported: true } },
    },
  };
  const parsed = modelCatalogMetadata({ data: [openrouter, claude] }, time);
  expect(parsed.routed.capacities.contextWindow?.value).toBe(64000);
  expect(parsed.routed.capacities.maxOutputTokens?.value).toBe(16000);
  expect(parsed.routed.capabilities.vision?.supported).toBe(true);
  expect(parsed.routed.capabilities.audio?.supported).toBe(true);
  expect(parsed.routed.capabilities.video?.supported).toBe(true);
  expect(parsed.routed.capabilities.webSearch).toBeUndefined();
  expect(parsed['claude-fixture'].capabilities.webSearch?.supported).toBe(true);
  expect(parsed['claude-fixture'].capacities.contextWindow).toBeUndefined();
  expect(parsed['claude-fixture'].capacities.maxOutputTokens?.value).toBe(64000);
  const native = modelCatalogMetadata(
    {
      output: {
        models: [
          {
            model: 'native',
            model_info: {
              context_window: 1000000,
              max_input_tokens: 900000,
              reasoning_max_input_tokens: 800000,
              max_output_tokens: 64000,
              reasoning_max_output_tokens: 32000,
            },
          },
        ],
      },
    },
    time,
  );
  expect(native.native.capacities.maxInputTokens?.value).toBe(800000);
  expect(native.native.capacities.maxOutputTokens?.value).toBe(32000);
  const camel = modelCatalogMetadata(
    {
      models: [
        { name: 'models/test', inputTokenLimit: 100000, outputTokenLimit: 8000, thinking: true },
      ],
    },
    time,
  );
  expect(camel['models/test'].capacities.maxInputTokens?.value).toBe(100000);
  expect(camel['models/test'].capacities.contextWindow).toBeUndefined();
});

test('invalid values and injected keys are ignored while independent valid declarations survive', () => {
  const result = modelCatalogMetadata(
    JSON.parse(
      '{"data":[{"id":"__proto__","context_length":999},{"id":"valid","context_length":"100K","max_input_tokens":-1,"max_output_tokens":1234,"capabilities":{"tools":"yes","web_search":false}},{"id":"valid","max_output_tokens":2000,"capabilities":{"web_search":true}}]}',
    ),
    time,
  );
  expect(Object.keys(result)).toEqual(['valid']);
  expect(result.valid.capacities).toEqual({ maxOutputTokens: { value: 1234, source: 'API' } });
  expect(result.valid.capabilities).toEqual({ webSearch: { supported: false, source: 'API' } });
  expect(modelMetadataMapSchema.safeParse(JSON.parse('{"constructor":{}}')).success).toBe(false);
  expect(
    modelMetadataMapSchema.safeParse({
      invalid: {
        capacities: { contextWindow: { value: 1000, source: 'PROFILE', reference: 'invalid' } },
        capabilities: {},
      },
    }).success,
  ).toBe(false);
});

test('verified specifications match exact service identity and fill each missing field separately', () => {
  const provider = {
    providerId: 'zhipu-ai',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    discoveredModels: ['glm-5.3', 'new-model'],
    modelMetadata: modelCatalogMetadata(
      { data: [{ id: 'glm-5.3', max_output_tokens: 8000 }] },
      time,
    ),
  };
  const details = modelServiceMetadata(provider);
  expect(details['glm-5.3'].capacities.contextWindow).toMatchObject({
    source: 'PROFILE',
    value: 1000000,
  });
  expect(details['glm-5.3'].capacities.maxOutputTokens).toEqual({ source: 'API', value: 8000 });
  expect(details['new-model'].capacities).toEqual({});
  expect(
    modelServiceMetadata({ ...provider, baseURL: 'https://other.example/v1' })['glm-5.3'].capacities
      .contextWindow,
  ).toBeUndefined();
  expect(
    modelServiceMetadata({ ...provider, providerId: 'custom_0123456789abcdef01234567' })['glm-5.3']
      .capacities.contextWindow,
  ).toEqual(details['glm-5.3'].capacities.contextWindow);
});

test('real discovery delivers metadata alongside the existing string IDs, scoped to each credential', async () => {
  get.mockImplementation(async (_url, options) => {
    const count = options?.headers?.Authorization === 'Bearer owner-a' ? 100000 : 64000;
    return {
      data: { data: [{ id: 'same-model', context_length: count, capabilities: ['tools'] }] },
    };
  });
  const first = jest.fn();
  const second = jest.fn();
  const common = {
    baseURL: 'https://8.8.8.8/v1',
    baseURLIsUserProvided: true,
    createTokenConfig: false,
  };
  expect(await fetchModels({ ...common, apiKey: 'owner-a', onMetadata: first })).toEqual([
    'same-model',
  ]);
  expect(await fetchModels({ ...common, apiKey: 'owner-b', onMetadata: second })).toEqual([
    'same-model',
  ]);
  expect(first.mock.calls[0][0]['same-model'].capacities.contextWindow.value).toBe(100000);
  expect(second.mock.calls[0][0]['same-model'].capacities.contextWindow.value).toBe(64000);
});

test('runtime uses persisted owner-scoped declarations when a live field is absent and respects fresh limits', () => {
  const service = {
    providerId: 'custom_0123456789abcdef01234567',
    baseURL: 'https://example.com/v1',
    modelMetadata: modelCatalogMetadata(
      {
        data: [
          {
            id: 'fixture',
            context_length: 100000,
            max_input_tokens: 90000,
            max_output_tokens: 32000,
          },
        ],
      },
      time,
    ),
    modelSettings: { fixture: { maxOutputTokens: 16000 } },
  } as ModelServiceRuntimeConfig;
  expect(resolveModelCapacity(service, 'fixture')).toMatchObject({
    context: 100000,
    maxInputTokens: 90000,
    maxOutputTokens: 16000,
    contextSource: 'CATALOG',
  });
  expect(
    resolveModelCapacity(service, 'fixture', { context: 64000, maxOutputTokens: 8000 }),
  ).toMatchObject({
    context: 64000,
    maxInputTokens: 90000,
    maxOutputTokens: 8000,
  });
  expect(resolveModelCapacity({ ...service, modelMetadata: {} }, 'fixture')).toMatchObject({
    context: undefined,
    maxInputTokens: undefined,
    maxOutputTokens: 16000,
  });
});

test('native effort declarations confirm thinking without inferring tool or search support', () => {
  const result = modelCatalogMetadata(
    {
      data: [
        {
          id: 'explicit-effort',
          effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' },
          input_modalities: ['text', 'image'],
        },
        {
          id: 'disabled',
          effort: { supported_levels: ['high'] },
          capabilities: { reasoning: false },
        },
        { id: 'empty', effort: { supported_levels: [] } },
        { id: 'none-only', effort: { supported_levels: ['none'] } },
        { id: 'invalid', effort: { supported_levels: 'high' } },
      ],
    },
    time,
  );
  expect(result['explicit-effort'].capabilities).toEqual({
    reasoning: { supported: true, source: 'API' },
    vision: { supported: true, source: 'API' },
  });
  expect(result.disabled.capabilities.reasoning?.supported).toBe(false);
  for (const id of ['empty', 'none-only', 'invalid']) expect(result[id].capabilities).toEqual({});
});

const zhipu = {
  providerId: 'zhipu-ai',
  baseURL: 'https://open.bigmodel.cn/api/paas/v4',
  discoveredModels: [
    'glm-4.5',
    'glm-4.5-air',
    'glm-4.6',
    'glm-4.7',
    'glm-5',
    'glm-5-turbo',
    'glm-5.1',
    'glm-5.2',
    'glm-5.3',
    'glm-5.3-flash',
    'glm-5.3-flashx',
  ],
};

test('the actual metadata-free Zhipu catalog gains sourced native icons without changing capacity or enablement', () => {
  const response = {
    data: zhipu.discoveredModels.map((id) => ({
      id,
      object: 'model',
      created: 1,
      owned_by: 'zhipu',
    })),
  };
  const stored = modelCatalogMetadata(response, time);
  const original = JSON.stringify(stored);
  expect(stored['glm-4.5'].capabilities).toEqual({});
  const result = modelServiceMetadata({ ...zhipu, modelMetadata: stored });
  expect(modelMetadataMapSchema.safeParse(result).success).toBe(true);
  for (const id of zhipu.discoveredModels) {
    expect(result[id].checkedAt).toBe(time);
    expect(result[id].capabilities.reasoning).toMatchObject({ supported: true, source: 'PROFILE' });
    expect(result[id].capabilities.tools).toMatchObject({ supported: true, source: 'PROFILE' });
    expect(result[id].capabilities.tools?.reference).toMatch(/^https:\/\/docs.bigmodel.cn\//);
    expect(result[id].capabilities.audio?.supported).not.toBe(true);
  }
  expect(Object.values(result).filter((m) => m.capabilities.webSearch?.supported)).toHaveLength(8);
  expect(result['glm-4.5'].capabilities.webSearch).toBeUndefined();
  expect(result['glm-5.3'].capabilities.vision?.supported).not.toBe(true);
  for (const id of ['glm-5.3-flash', 'glm-5.3-flashx']) {
    expect(result[id].capabilities.vision).toMatchObject({ supported: true, source: 'PROFILE' });
    expect(result[id].capabilities.video).toMatchObject({ supported: true, source: 'PROFILE' });
    expect(result[id].capabilities.webSearch).toBeUndefined();
  }
  expect(result['glm-5.2'].capacities).toEqual({});
  expect(JSON.stringify(stored)).toBe(original);
  expect(
    modelServiceMetadata({ ...zhipu, discoveredModels: [], manualModels: ['glm-4.5'] })['glm-4.5']
      .capabilities.tools?.supported,
  ).toBe(true);
});

test('actual API statements including false take precedence over documentation one capability at a time', () => {
  const actual = modelCatalogMetadata(
    {
      data: [
        {
          id: 'glm-5.3-flash',
          capabilities: { reasoning: false, web_search: false, vision: true },
        },
      ],
    },
    time,
  );
  const details = modelServiceMetadata({ ...zhipu, modelMetadata: actual })['glm-5.3-flash'];
  expect(details.capabilities).toMatchObject({
    reasoning: { supported: false, source: 'API' },
    webSearch: { supported: false, source: 'API' },
    vision: { supported: true, source: 'API' },
    tools: { supported: true, source: 'PROFILE' },
    video: { supported: true, source: 'PROFILE' },
  });
});

test.each([
  ['custom_0123456789abcdef01234567', 'https://proxy.example/api/paas/v4', 'glm-4.5'],
  ['custom_0123456789abcdef01234567', 'https://open.bigmodel.cn/api/coding/paas/v4', 'glm-4.5'],
  ['deepseek', zhipu.baseURL, 'glm-4.5'],
  ['zhipu-ai', 'https://proxy.example/api/paas/v4', 'glm-4.5'],
  ['zhipu-ai', 'https://open.bigmodel.cn.attacker.example/api/paas/v4', 'glm-4.5'],
  ['zhipu-ai', 'http://open.bigmodel.cn/api/paas/v4', 'glm-4.5'],
  ['zhipu-ai', 'https://open.bigmodel.cn:9443/api/paas/v4', 'glm-4.5'],
  ['zhipu-ai', 'https://open.bigmodel.cn/private', 'glm-4.5'],
  ['zhipu-ai', 'https://open.bigmodel.cn/api/coding/paas/v4', 'glm-4.5'],
  ['zhipu-ai', 'https://api.z.ai/api/paas/v4', 'glm-4.5'],
  ['zhipu-ai', 'https://user:password@open.bigmodel.cn/api/paas/v4', 'glm-4.5'],
  ['zhipu-ai', 'https://open.bigmodel.cn/api/paas/v4?route=proxy', 'glm-4.5'],
  ['zhipu-ai', 'https://open.bigmodel.cn/api/paas/v4#proxy', 'glm-4.5'],
  ['zhipu-ai', 'invalid-url', 'glm-4.5'],
  ['zhipu-ai', zhipu.baseURL, 'future-glm-4.5'],
  ['zhipu-ai', zhipu.baseURL, 'glm-4.5-unknown'],
  ['zhipu-ai', zhipu.baseURL, 'constructor'],
])('never borrows native capability profiles for %s / %s / %s', (providerId, baseURL, model) => {
  const details = modelServiceMetadata({
    ...zhipu,
    providerId,
    baseURL,
    discoveredModels: [model],
  });
  const declarations = details[model]?.capabilities ?? {};
  if (model === 'glm-4.5') {
    expect(declarations.tools).toMatchObject({ supported: true, source: 'CATALOG' });
    expect(declarations.reasoning).toMatchObject({ supported: true, source: 'CATALOG' });
    expect(Object.values(declarations).every((entry) => entry?.source === 'CATALOG')).toBe(true);
    expect(details[model].capacities).toEqual({});
    expect(details[model].protocols).toBeUndefined();
  } else expect(declarations).toEqual({});
});

test('profile identity permits a standard HTTPS port and trailing slash but retains real proxy declarations', () => {
  expect(
    modelServiceMetadata({ ...zhipu, baseURL: 'https://open.bigmodel.cn:443/api/paas/v4/' })[
      'glm-4.5'
    ].capabilities.tools?.supported,
  ).toBe(true);
  const actual = modelCatalogMetadata(
    { data: [{ id: 'glm-4.5', capabilities: { tools: true } }] },
    time,
  );
  expect(
    modelServiceMetadata({ ...zhipu, baseURL: 'https://proxy.example/v1', modelMetadata: actual })[
      'glm-4.5'
    ].capabilities,
  ).toMatchObject({ tools: { supported: true, source: 'API' } });
});
