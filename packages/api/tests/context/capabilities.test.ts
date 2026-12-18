jest.mock('@langchain/mistralai', () => ({}));
import axios from 'axios';
import { modelMetadataMapSchema } from '@lorehelm/data-provider';
import type { ModelServiceRuntimeConfig } from '@lorehelm/data-schemas';
import { MODEL_SERVICE_DEFINITIONS } from '../../src/modelServices/service';
import { modelCatalogMetadata } from '../../src/modelServices/metadata';
import { modelServiceMetadata } from '../../src/modelServices/profiles';
import { modelServiceCatalog } from '../../src/modelServices/catalog';
import { fetchModels } from '../../src/endpoints/models';
import catalogs from '../fixtures/catalogs.json';

jest.mock('axios', () => ({ get: jest.fn() }));
const get = jest.mocked(axios.get);
const time = '2026-10-16T09:00:00.000Z';
const bailian = (models: object[]) => ({ output: { models } });

test('real native Bailian contracts supply API-sourced capabilities for Qwen and third-party models', () => {
  const parsed = modelCatalogMetadata(catalogs.bailian, time, 'bailian');
  expect(modelMetadataMapSchema.safeParse(parsed).success).toBe(true);
  for (const id of ['qwen3.8-max', 'qwen3.5-plus']) {
    expect(parsed[id].capabilities).toEqual(
      Object.fromEntries(
        ['reasoning', 'tools', 'webSearch', 'vision', 'video'].map((key) => [
          key,
          { supported: true, source: 'API' },
        ]),
      ),
    );
  }
  expect(parsed['MiniMax-M2.5'].capabilities).toEqual({
    reasoning: { supported: true, source: 'API' },
    tools: { supported: true, source: 'API' },
  });
  expect(parsed['ZHIPU/GLM-5'].capabilities).toEqual(parsed['MiniMax-M2.5'].capabilities);
  expect(parsed['qwen-mt-flash'].capabilities).toEqual({});
  expect(parsed['qwen3.8-max'].capacities).toEqual({
    contextWindow: { value: 1000000, source: 'API' },
    maxInputTokens: { value: 983616, source: 'API' },
    maxOutputTokens: { value: 131072, source: 'API' },
  });
  expect(JSON.stringify(parsed)).not.toMatch(/model-experience|provider|prices|inference_metadata/);
});

test('native syntax requires its declared catalog format and response envelope', () => {
  const generic = modelCatalogMetadata(catalogs.bailian, time);
  expect(generic['qwen3.8-max'].capabilities).toEqual({});
  expect(generic['qwen3.8-max'].capacities.contextWindow?.value).toBe(1000000);
  const row = {
    id: 'not-native',
    capabilities: ['Reasoning'],
    features: ['function-calling', 'web-search'],
    inference_metadata: { request_modality: ['Image'] },
  };
  expect(modelCatalogMetadata({ data: [row] }, time, 'bailian')['not-native'].capabilities).toEqual(
    {},
  );
  expect(
    modelCatalogMetadata({ models: [row] }, time, 'bailian')['not-native'].capabilities,
  ).toEqual({});
});

test('future model IDs use their native declarations without a per-model patch or tool-to-search inference', () => {
  const result = modelCatalogMetadata(
    bailian([
      {
        model: 'future-anything-v999',
        capabilities: ['TG', 'Reasoning'],
        features: ['function-calling'],
        inference_metadata: { request_modality: ['Audio', 'Text'] },
      },
      { model: 'web-only', features: ['web-search'] },
      {
        model: 'thinking-tools-web-vision',
        description: 'Reasoning function-calling web-search VU',
      },
    ]),
    time,
    'bailian',
  );
  expect(result['future-anything-v999'].capabilities).toEqual({
    reasoning: { supported: true, source: 'API' },
    tools: { supported: true, source: 'API' },
    audio: { supported: true, source: 'API' },
  });
  expect(result['web-only'].capabilities).toEqual({
    webSearch: { supported: true, source: 'API' },
  });
  expect(result['thinking-tools-web-vision'].capabilities).toEqual({});
});

test('input icons do not mislabel generation modalities, VU categories, protocol behavior or embeddings', () => {
  const result = modelCatalogMetadata(
    bailian([
      {
        model: 'outputs-only',
        capabilities: ['IG', 'VG', 'TTS', 'VU'],
        inference_metadata: {
          request_modality: ['Text'],
          response_modality: ['Image', 'Video', 'Audio'],
        },
        api_capabilities: { anthropic_messages: { system_prompt_update: 'in-history' } },
      },
      { model: 'text-embedding', capabilities: ['TR'] },
      { model: 'multi-embedding', capabilities: ['ME'] },
    ]),
    time,
    'bailian',
  );
  expect(result['outputs-only'].capabilities).toEqual({});
  for (const id of ['text-embedding', 'multi-embedding'])
    expect(result[id].capabilities).toEqual({ embedding: { supported: true, source: 'API' } });
});

test('invalid optional fields do not discard independent declarations; explicit false and duplicate denials win', () => {
  const result = modelCatalogMetadata(
    bailian([
      {
        model: 'mixed',
        capabilities: ['Reasoning'],
        thinking: false,
        features: ['web-search', 'function-calling'],
        inference_metadata: { request_modality: ['Image'] },
      },
      { model: 'mixed', capabilities: { tools: false, web_search: false } },
      {
        model: 'malformed',
        capabilities: ['Reasoning'],
        features: 'function-calling',
        inference_metadata: { request_modality: 'Image' },
        model_info: { context_window: 128000 },
      },
      { model: '__proto__', capabilities: ['Reasoning'] },
    ]),
    time,
    'bailian',
  );
  expect(result.mixed.capabilities).toEqual({
    reasoning: { supported: false, source: 'API' },
    tools: { supported: false, source: 'API' },
    webSearch: { supported: false, source: 'API' },
    vision: { supported: true, source: 'API' },
  });
  expect(result.malformed.capabilities).toEqual({ reasoning: { supported: true, source: 'API' } });
  expect(result.malformed.capacities.contextWindow?.value).toBe(128000);
  expect(Object.hasOwn(result, '__proto__')).toBe(false);
});

test('discovery forwards the native format into normalization and isolates real HTTP replies per key', async () => {
  get.mockReset();
  get.mockImplementation(async (_url, options) => ({
    data:
      options?.headers?.Authorization === 'Bearer fixture-a'
        ? catalogs.bailian
        : bailian([{ model: 'qwen3.8-max', features: ['function-calling'] }]),
  }));
  const runtime = {
    providerId: 'alibaba-bailian',
    baseURL: 'https://8.8.8.8/compatible-mode/v1',
  } as ModelServiceRuntimeConfig;
  const first = jest.fn();
  const second = jest.fn();
  const common = {
    ...modelServiceCatalog(runtime),
    baseURLIsUserProvided: true,
    createTokenConfig: false,
    skipCache: true,
  };
  expect(await fetchModels({ ...common, apiKey: 'fixture-a', onMetadata: first })).toEqual(
    catalogs.bailian.output.models.map((row) => row.model),
  );
  expect(await fetchModels({ ...common, apiKey: 'fixture-b', onMetadata: second })).toEqual([
    'qwen3.8-max',
  ]);
  expect(first.mock.calls[0][0]['qwen3.8-max'].capabilities.webSearch).toEqual({
    supported: true,
    source: 'API',
  });
  expect(second.mock.calls[0][0]['qwen3.8-max'].capabilities).toEqual({
    tools: { supported: true, source: 'API' },
  });
  expect(get.mock.calls[0][0]).toContain('/api/v1/models?');
  expect(get).toHaveBeenCalledTimes(2);
});

const matrix = [
  {
    providerId: 'alibaba-bailian',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    payload: catalogs.bailian,
    model: 'qwen3.8-max',
    declared: ['reasoning', 'tools', 'webSearch', 'vision', 'video'],
  },
  {
    providerId: 'zhipu-ai',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    payload: catalogs.zhipu,
    model: 'glm-4.5',
    declared: ['reasoning', 'tools'],
  },
  {
    providerId: 'deepseek',
    baseURL: 'https://api.deepseek.com',
    payload: catalogs.deepseek,
    model: 'deepseek-flash',
    declared: ['reasoning', 'vision', 'tools', 'webSearch'],
  },
];

test('each built-in provider must have an explicit catalog regression contract', () => {
  expect(MODEL_SERVICE_DEFINITIONS.map((row) => row.providerId).sort()).toEqual(
    matrix.map((row) => row.providerId).sort(),
  );
});

test.each(matrix)(
  '$providerId catalog selection, normalization and service summary share one contract',
  ({ providerId, baseURL, payload, model, declared }) => {
    const service = { providerId, baseURL } as ModelServiceRuntimeConfig;
    const format = modelServiceCatalog(service).catalogFormat;
    const parsed = modelCatalogMetadata(payload, time, format);
    const summary = modelServiceMetadata({
      providerId,
      baseURL,
      discoveredModels: Object.keys(parsed),
      modelMetadata: parsed,
    });
    expect(
      Object.entries(summary[model].capabilities)
        .filter(([, declaration]) => declaration.source !== 'CATALOG')
        .map(([key]) => key)
        .sort(),
    ).toEqual(declared.sort());
    expect(summary[model].capabilities).toMatchObject(parsed[model].capabilities);
    expect(summary[model].checkedAt).toBe(time);
  },
);
