jest.mock('@langchain/mistralai', () => ({}));
import { performance } from 'node:perf_hooks';
import { modelMetadataMapSchema } from '@lorehelm/data-provider';
import type { TModelMetadataMap } from '@lorehelm/data-provider';
import { modelServiceMetadata } from '~/modelServices/profiles';
import { modelCatalogMetadata } from '~/modelServices/metadata';
import { enrichModelCatalog } from '~/modelServices/supplement';
import { modelContextDeclarations } from '~/modelServices/declarations';
import { modelServiceCatalog } from '~/modelServices/catalog';
import { modelServiceRuntimeCapabilities } from '~/modelServices/native';

type MetadataService = Parameters<typeof modelServiceMetadata>[0];

test('Ark keeps exact model versions and uses its native capability and token declarations', () => {
  const baseURL = 'https://ark.cn-beijing.volces.com/api/v3';
  const model = 'doubao-seed-2-1-pro-260915';
  const payload = {
    data: [
      {
        id: model,
        domain: 'VLM',
        modalities: { input_modalities: ['text', 'image', 'video'], output_modalities: ['text'] },
        token_limits: {
          context_window: 1048576,
          max_input_token_length: 900000,
          max_output_token_length: 262144,
        },
        features: {
          thinking: { type: 'enabled' },
          tools: { function_calling: true, web_search: false },
        },
        api_supported: { chat_completions: false, responses: true },
      },
      {
        id: 'text-only',
        domain: 'LLM',
        modalities: { input_modalities: ['text'] },
        features: { tools: { function_calling: false } },
      },
      { id: 'image-generator', domain: 'ImageGeneration' },
      { id: 'opaque-model' },
    ],
  };
  const modelMetadata = modelCatalogMetadata(payload, undefined, 'ark');
  expect(Object.keys(modelMetadata)).toEqual([model, 'text-only', 'opaque-model']);
  expect(modelMetadata[model].capabilities).toMatchObject({
    reasoning: { supported: true, source: 'API' },
    tools: { supported: true, source: 'API' },
    vision: { supported: true, source: 'API' },
    video: { supported: true, source: 'API' },
    webSearch: { supported: false, source: 'API' },
  });
  expect(modelMetadata['text-only'].capabilities.vision?.supported).toBe(false);
  expect(modelMetadata['text-only'].capabilities.tools?.supported).toBe(false);
  expect(modelMetadata['opaque-model'].capabilities).toEqual({});
  expect(modelContextDeclarations(payload, 'ark')[model]).toEqual({
    context: 1048576,
    maxInputTokens: 900000,
    maxOutputTokens: 262144,
  });
  const service = { providerId: 'volcengine', baseURL, discoveredModels: [model], modelMetadata };
  expect(modelServiceCatalog(service)).toEqual({ baseURL, catalogFormat: 'ark' });
  expect(modelServiceRuntimeCapabilities(service)[model]).toMatchObject({
    tools: true,
    requestProtocol: 'responses',
    supportedProtocols: ['responses'],
  });
});
const baishanModels = [
  'bge-reranker-v2-m3',
  'GLM-5.3-Flash',
  'GLM-5',
  'BAAI/bge-m3',
  'DeepSeek-V4-Flash-0731',
  'GLM-5.2',
  'GLM-4.5',
  'GLM-4.7',
  'DeepSeek-V3.2',
  'DeepSeek-V4-Flash',
  'DeepSeek-V3',
  'Qwen2.5-72B-Instruct',
  'DeepSeek-V4-Pro-0813',
  'DeepSeek-R1-0528',
  'GLM-5.1',
  'DeepSeek-R1-Distill-Qwen-14B',
  'DeepSeek-R1-0528-Qwen3-8B',
  'Kimi-K2-Instruct',
  'KAT-Coder-Pro-V1',
  'MiniMax-M3',
  'GLM-5.3',
  'GLM-4.5V',
  'DeepSeek-V4-Pro',
  'GLM-4.6',
];
const baishan: MetadataService = {
  providerId: 'custom_unlisted-aggregator',
  baseURL: 'https://api.edgefn.net/v1',
  discoveredModels: baishanModels,
};

describe('custom provider capability projection integration', () => {
  test('enriches an arbitrary provider and 23 of 24 observed Baishan IDs without claiming an unknown variant', () => {
    const metadata = modelServiceMetadata(baishan);
    expect(Object.keys(metadata)).toEqual(baishanModels);
    expect(
      Object.values(metadata).filter((entry) => Object.keys(entry.capabilities).length > 0),
    ).toHaveLength(23);
    expect(metadata['KAT-Coder-Pro-V1'].capabilities).toEqual({});
    expect(metadata['Qwen2.5-72B-Instruct'].capabilities.tools).toMatchObject({
      supported: true,
      source: 'CATALOG',
    });
    expect(metadata['GLM-5.3-Flash'].capabilities).toMatchObject({
      tools: { supported: true },
      reasoning: { supported: true },
      vision: { supported: true },
    });
    expect(metadata['DeepSeek-R1-0528-Qwen3-8B'].capabilities.tools?.supported).toBe(false);
    expect(metadata['BAAI/bge-m3'].capabilities.embedding?.supported).toBe(true);
    expect(modelMetadataMapSchema.safeParse(metadata).success).toBe(true);
  });

  test('recognizes Ark exact dated IDs and opaque endpoints only with explicit identity, preserving original model keys', () => {
    const models = [
      'deepseek-v4-pro-ga-260813',
      'glm-5-3-flash-260828',
      'doubao-seed-2-1-pro-260628',
      'ep-known',
      'ep-unknown',
    ];
    const metadata = modelServiceMetadata({
      providerId: 'custom_ark',
      baseURL: 'https://ark.cn-beijing.volces.com/api/plan/v3',
      discoveredModels: models,
      modelSettings: { 'ep-known': { modelIdentity: 'deepseek/deepseek-v4-flash' } },
    });
    expect(Object.keys(metadata)).toEqual(models);
    for (const id of models.slice(0, 4))
      expect(metadata[id].capabilities.tools?.supported).toBe(true);
    expect(metadata['ep-known'].modelIdentity).toEqual({
      value: 'deepseek/deepseek-v4-flash',
      source: 'USER',
    });
    expect(metadata['ep-unknown'].capabilities).toEqual({});
    expect(models).toEqual([
      'deepseek-v4-pro-ga-260813',
      'glm-5-3-flash-260828',
      'doubao-seed-2-1-pro-260628',
      'ep-known',
      'ep-unknown',
    ]);
  });

  test.each(['API', 'PROFILE'] as const)(
    'a %s denial remains stronger than catalog and manual support',
    (source) => {
      const modelMetadata: TModelMetadataMap = {
        'deepseek-v4-flash': {
          capacities: {},
          capabilities: { tools: { supported: false, source } },
        },
      };
      const metadata = modelServiceMetadata({
        ...baishan,
        discoveredModels: ['deepseek-v4-flash'],
        modelMetadata,
        modelSettings: { 'deepseek-v4-flash': { capabilityOverrides: { tools: true } } },
      });
      expect(metadata['deepseek-v4-flash'].capabilities.tools).toEqual({
        supported: false,
        source,
      });
    },
  );

  test('manual choices can disable support or correct a catalog declaration without changing catalog-wide facts', () => {
    const models = ['deepseek-v4-flash', 'deepseek-r1-0528-qwen3-8b'];
    const metadata = modelServiceMetadata({
      ...baishan,
      discoveredModels: models,
      modelSettings: {
        'deepseek-v4-flash': { capabilityOverrides: { tools: false } },
        'deepseek-r1-0528-qwen3-8b': { capabilityOverrides: { tools: true } },
      },
    });
    expect(metadata[models[0]].capabilities.tools).toEqual({ supported: false, source: 'USER' });
    expect(metadata[models[1]].capabilities.tools).toEqual({ supported: true, source: 'USER' });
    const next = modelServiceMetadata({ ...baishan, discoveredModels: models });
    expect(next[models[0]].capabilities.tools?.supported).toBe(true);
    expect(next[models[1]].capabilities.tools?.supported).toBe(false);
  });

  test.each(['CATALOG', 'USER'] as const)(
    'saved %s support does not override a current endpoint PROFILE denial',
    (source) => {
      const model = 'deepseek-flash';
      const metadata = modelServiceMetadata({
        providerId: 'custom_official-deepseek',
        baseURL: 'https://api.deepseek.com/v1',
        discoveredModels: [model],
        modelMetadata: {
          [model]: {
            capacities: {},
            capabilities: { webSearch: { supported: true, source } },
          },
        },
        modelSettings: { [model]: { capabilityOverrides: { webSearch: true } } },
      });
      expect(metadata[model].capabilities.webSearch).toMatchObject({
        supported: false,
        source: 'PROFILE',
      });
    },
  );

  test('clearing capability overrides cannot restore saved USER conclusions on an unknown model', () => {
    const model = 'private-model-not-in-any-catalog';
    const configured = {
      ...baishan,
      discoveredModels: [model],
      modelSettings: { [model]: { capabilityOverrides: { tools: true, reasoning: false } } },
    };
    const previousProjection = modelServiceMetadata(configured);
    expect(previousProjection[model].capabilities.tools?.source).toBe('USER');
    const cleared = modelServiceMetadata({
      ...configured,
      modelSettings: {},
      modelMetadata: previousProjection,
    });
    expect(Object.keys(cleared)).toEqual([model]);
    expect(cleared[model].capabilities).toEqual({});
  });

  test('clearing a manual opaque endpoint identity discards its saved identity and derived catalog conclusions', () => {
    const model = 'ep-private-catalog-roundtrip';
    const configured = {
      ...baishan,
      discoveredModels: [model],
      modelSettings: { [model]: { modelIdentity: 'deepseek-v4-flash' } },
    };
    const previousProjection = modelServiceMetadata(configured);
    expect(previousProjection[model].capabilities.tools).toMatchObject({
      supported: true,
      source: 'CATALOG',
    });
    const cleared = modelServiceMetadata({
      ...configured,
      modelSettings: {},
      modelMetadata: previousProjection,
    });
    expect(Object.keys(cleared)).toEqual([model]);
    expect(cleared[model].modelIdentity).toBeUndefined();
    expect(cleared[model].capabilities).toEqual({});
    expect(configured.discoveredModels).toEqual([model]);
  });

  test('saved USER identity and capability declarations alone do not enable an opaque endpoint', () => {
    const model = 'ep-user-metadata-only';
    const metadata = modelServiceMetadata({
      ...baishan,
      discoveredModels: [model],
      modelMetadata: {
        [model]: {
          capacities: {},
          modelIdentity: { value: 'glm-5.3-flash', source: 'USER' },
          capabilities: { tools: { supported: true, source: 'USER' } },
        },
      },
    });
    expect(metadata[model].capabilities).toEqual({});
    expect(metadata[model].modelIdentity).toBeUndefined();
    expect(Object.keys(metadata)).toEqual([model]);
  });

  test.each(['CATALOG', 'USER'] as const)(
    'saved %s protocol and identity projections do not survive removal of current settings',
    (source) => {
      const model = 'ep-stale-projection';
      const metadata = modelServiceMetadata({
        ...baishan,
        discoveredModels: [model],
        modelMetadata: {
          [model]: {
            capacities: {},
            capabilities: { tools: { supported: true, source } },
            modelIdentity: { value: 'deepseek-v4-flash', source },
            protocols: { supported: ['responses'], source },
          },
        },
      });
      expect(metadata[model].capabilities).toEqual({});
      expect(metadata[model].modelIdentity).toBeUndefined();
      expect(metadata[model].protocols).toBeUndefined();
      expect(Object.keys(metadata)).toEqual([model]);
    },
  );

  test('unknown descriptive names do not produce labels and generic catalogs do not borrow capacities, native web or protocols', () => {
    const models = [
      'deepseek-v4-flash',
      'supports-everything-thinking-tool-vision',
      'deepseek-v4-pro-ga-260814',
    ];
    const metadata = modelServiceMetadata({ ...baishan, discoveredModels: models });
    for (const entry of Object.values(metadata)) {
      expect(entry.capacities).toEqual({});
      expect(entry.capabilities.webSearch).toBeUndefined();
      expect(entry.protocols).toBeUndefined();
    }
    expect(metadata[models[1]].capabilities).toEqual({});
    expect(metadata[models[2]].capabilities).toEqual({});
  });

  test('service/model-specific declarations remain isolated and projection does not mutate source objects', () => {
    const serviceA = {
      ...baishan,
      tenantId: 'tenant-a',
      discoveredModels: ['deepseek-v4-flash', 'glm-5.3-flash'],
      modelMetadata: {
        'deepseek-v4-flash': {
          capacities: {},
          capabilities: { tools: { supported: false, source: 'API' as const } },
        },
      },
    };
    const serviceB = {
      ...baishan,
      tenantId: 'tenant-b',
      discoveredModels: ['deepseek-v4-flash'],
      modelSettings: { 'deepseek-v4-flash': { capabilityOverrides: { tools: true } } },
    };
    const beforeA = JSON.stringify(serviceA);
    const beforeB = JSON.stringify(serviceB);
    Object.freeze(serviceA.modelMetadata['deepseek-v4-flash'].capabilities.tools);
    const resultA = modelServiceMetadata(serviceA);
    const resultB = modelServiceMetadata(serviceB);
    expect(resultA['deepseek-v4-flash'].capabilities.tools?.supported).toBe(false);
    expect(resultA['glm-5.3-flash'].capabilities.tools?.supported).toBe(true);
    expect(resultB['deepseek-v4-flash'].capabilities.tools?.supported).toBe(true);
    expect(JSON.stringify(serviceA)).toBe(beforeA);
    expect(JSON.stringify(serviceB)).toBe(beforeB);
    expect(modelServiceMetadata(serviceA)).toEqual(resultA);
  });

  test('CherryIN authorized two-model catalog gains snapshot protocols and capability sources without importing public availability', () => {
    const discoveredModels = ['openai/gpt-5.6-luna', 'qwen/qwen3.8-flash'];
    const metadata = modelServiceMetadata({
      providerId: 'custom_cherry',
      baseURL: 'https://open.cherryin.net/v1',
      discoveredModels,
    });
    expect(Object.keys(metadata)).toEqual(discoveredModels);
    expect(metadata[discoveredModels[0]].protocols).toMatchObject({
      supported: ['responses', 'anthropic'],
      source: 'PROFILE',
    });
    expect(metadata[discoveredModels[1]].protocols).toMatchObject({
      supported: ['chat-completions', 'anthropic'],
      source: 'PROFILE',
    });
    for (const entry of Object.values(metadata)) {
      expect(entry.capabilities.tools).toMatchObject({ supported: true, source: 'PROFILE' });
      expect(entry.capabilities.reasoning).toMatchObject({ supported: true, source: 'PROFILE' });
    }
    expect(discoveredModels).toHaveLength(2);
  });

  test('live public supplement enriches only authenticated IDs and respects stronger API denials', async () => {
    const payload = {
      data: [
        {
          id: 'openai/gpt-5.6-luna',
          supported_endpoint_types: ['openai-response', 'anthropic'],
          capabilities: { tools: false },
        },
        { id: 'qwen/qwen3.8-flash' },
      ],
    };
    const metadata = modelCatalogMetadata(payload);
    const fetcher = jest.fn(async () => ({
      data: [
        {
          model_name: 'openai/gpt-5.6-luna',
          tags: '推理,工具,视觉',
          supported_endpoint_types: ['openai-response', 'anthropic'],
        },
        {
          model_name: 'qwen/qwen3.8-flash',
          tags: '推理,工具,视觉',
          supported_endpoint_types: ['openai', 'anthropic'],
        },
        { model_name: 'public-only-model', tags: '工具' },
      ],
    }));
    const enriched = await enrichModelCatalog(
      { baseURL: 'https://open.cherryin.net/v1' },
      metadata,
      fetcher,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(Object.keys(enriched)).toEqual(Object.keys(metadata));
    expect(enriched['openai/gpt-5.6-luna'].capabilities.tools).toMatchObject({
      supported: false,
      source: 'API',
    });
    expect(enriched['qwen/qwen3.8-flash'].capabilities.tools).toMatchObject({
      supported: true,
      source: 'API',
      reference: 'https://open.cherryin.net/api/pricing',
    });
    expect(enriched['public-only-model']).toBeUndefined();
  });

  test('records bounded 24-model lookup cost without provider network activity', () => {
    const iterations = 100;
    const started = performance.now();
    for (let i = 0; i < iterations; i++) modelServiceMetadata(baishan);
    const totalMs = performance.now() - started;
    console.info(
      '[ModelRegistryProjectionTiming]',
      JSON.stringify({
        modelsPerProjection: 24,
        iterations,
        totalMs,
        averageMs: totalMs / iterations,
      }),
    );
    expect(totalMs).toBeLessThan(5000);
  });

  test('records isolated module initialization cost and builds lookup indexes once', () => {
    const started = performance.now();
    jest.isolateModules(() => {
      const registry = jest.requireActual<typeof import('~/modelServices/registry')>(
        '~/modelServices/registry',
      );
      expect(registry.modelRegistryInfo.counts.identities).toBeGreaterThanOrEqual(1000);
      expect(registry.lookupModelRegistry('deepseek-v4-flash')).toBeDefined();
    });
    console.info(
      '[ModelRegistryModuleTiming]',
      JSON.stringify({ isolatedJestModuleLoadMs: performance.now() - started }),
    );
  });
});
