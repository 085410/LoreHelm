jest.mock('@langchain/mistralai', () => ({}));
import axios from 'axios';
import type { ModelServiceRuntimeConfig } from '@lorehelm/data-schemas';
import {
  readModelServiceContextLimit,
  readCachedModelServiceContextLimit,
} from '../../src/modelServices/context';
import { modelContextDeclarations } from '../../src/modelServices/declarations';
import { modelServiceCatalog } from '../../src/modelServices/catalog';
import { resolveModelContextLimits } from '../../src/agents/budget';
import { mainOutputPlan, mainOutputConfiguration } from '../../src/agents/delivery';
import { getOpenAILLMConfig } from '../../src/endpoints/openai/llm';
import { getLLMConfig as getAnthropicLLMConfig } from '../../src/endpoints/anthropic/llm';
import { installInvocationGuard } from '../../src/agents/invocation';
import {
  builtinModelContextLimit,
  documentedModelCapacity,
  resolveModelCapacity,
} from '../../src/modelServices/profiles';
import { compactConversation } from '../../src/agents/history';
import { HumanMessage } from '@librechat/agents/langchain/messages';

jest.mock('axios', () => ({ get: jest.fn() }));
jest.mock('../../src/cache', () => {
  const stores = new Map();
  const store = (key) => {
    if (!stores.has(key)) {
      const values = new Map();
      stores.set(key, { get: async (k) => values.get(k), set: async (k, v) => values.set(k, v) });
    }
    return stores.get(key);
  };
  return { standardCache: (key) => store(key), tokenConfigCache: () => store('tokens') };
});
const get = jest.mocked(axios.get);
const service = (id: string, providerId = 'alibaba-bailian'): ModelServiceRuntimeConfig =>
  ({
    _id: id,
    providerId,
    displayName: 'test',
    baseURL: 'https://8.8.8.8/compatible-mode/v1',
    apiKey: `fixture-${id}`,
  }) as ModelServiceRuntimeConfig;
const info = {
  context_window: 1000000,
  max_input_tokens: 991808,
  max_output_tokens: 131072,
  reasoning_max_input_tokens: 983616,
  reasoning_max_output_tokens: 131072,
};
const native = (model: string, model_info = info) => ({
  output: { models: [{ model, model_info }] },
});

describe('provider-independent model capacity', () => {
  beforeEach(() => get.mockReset());
  test('legacy endpoints use exact known capacities without universal or substring fallbacks', () => {
    expect(builtinModelContextLimit('gpt-5.2')).toBe(400000);
    expect(builtinModelContextLimit('glm-5.2')).toBeUndefined();
    expect(builtinModelContextLimit('future-gpt-5.2-restricted')).toBeUndefined();
    expect(builtinModelContextLimit('toString')).toBeUndefined();
  });
  test.each(['glm-5.2', 'arbitrary-v100', 'future-model'])(
    '%s without capacity metadata stays unknown and preserves the requested output budget',
    (model) => {
      const runtime = {
        ...service(`metadata-free-${model}`, 'zhipu-ai'),
        baseURL: 'https://open.bigmodel.cn/api/paas/v4',
      };
      const catalog = modelContextDeclarations({ data: [{ id: model }] });
      const capacity = resolveModelCapacity(runtime, model, catalog[model]);
      expect(capacity.context).toBeUndefined();
      const limits = resolveModelContextLimits({ providerContextLimit: capacity.context });
      expect(limits).toMatchObject({
        modelContextLimit: Infinity,
        contextLimitSource: 'UNKNOWN',
      });
      expect(
        mainOutputPlan({
          query: '比较同期空气质量并形成报告',
          contextLimit: limits.modelContextLimit,
          configured: 99999,
        }),
      ).toMatchObject({ maxTokens: 99999 });
    },
  );
  test('metadata-free models preserve full history after deferred tool discovery', () => {
    const limits = resolveModelContextLimits({});
    const messages = [
      { role: 'user' as const, content: '原始请求'.repeat(1000) },
      { role: 'tool' as const, tool_call_id: 'search-4', content: '真实工具描述'.repeat(3000) },
    ];
    const result = compactConversation({
      messages,
      reserved: 24929,
      countTokens: () => 5770,
      contextWindow: limits.modelContextLimit,
    });
    expect(result.messages).toEqual(messages);
    expect(result.diagnostics.retainedTurnCount).toBe(1);
  });
  test('unknown OpenAI-compatible models retain provider output defaults without an invented request limit', () => {
    const requested = { model: 'glm-5.2' };
    const { llmConfig } = getOpenAILLMConfig({
      apiKey: 'fixture-only',
      streaming: true,
      modelOptions: requested,
    });
    expect(mainOutputConfiguration(llmConfig, [requested])).toEqual({});
    const plan = mainOutputPlan({
      query: '报告',
      contextLimit: Infinity,
      ...mainOutputConfiguration(llmConfig, [requested]),
    });
    expect(plan.maxTokens).toBeUndefined();
    expect(plan.limitedBy).toEqual(['PROVIDER_DEFAULT']);
  });
  test('native Anthropic model-aware adapter defaults survive without being labeled explicit', () => {
    const requested = { model: 'claude-sonnet-4-6' };
    const { llmConfig } = getAnthropicLLMConfig('fixture-only', {
      modelOptions: { ...requested },
    });
    const configuration = mainOutputConfiguration(llmConfig, [requested]);
    expect(configuration.configured).toBeUndefined();
    expect(configuration.providerDefault).toBeGreaterThan(0);
    const plan = mainOutputPlan({ query: '报告', contextLimit: Infinity, ...configuration });
    expect(plan.maxTokens).toBe(configuration.providerDefault);
    expect(plan.limitedBy).toEqual(['ADAPTER_DEFAULT']);
  });
  test.each([
    { requested: { maxTokens: 24000 } },
    { requested: { maxCompletionTokens: 24000 } },
    { requested: {}, endpoint: { max_tokens: 24000 } },
    { requested: {}, defaults: { max_tokens: 24000 } },
  ])(
    'explicit assistant or endpoint output settings survive normalization: %j',
    ({ requested, endpoint, defaults }) => {
      const { llmConfig } = getOpenAILLMConfig({
        apiKey: 'fixture-only',
        streaming: true,
        modelOptions: { model: 'unknown-model', ...requested },
        addParams: endpoint,
        defaultParams: defaults,
      });
      const configuration = mainOutputConfiguration(llmConfig, [requested, endpoint, defaults]);
      expect(configuration).toEqual({ configured: 24000 });
      expect(
        mainOutputPlan({ query: '', contextLimit: Infinity, ...configuration }).maxTokens,
      ).toBe(24000);
    },
  );
  test('adapter defaults do not override explicit output limits or known provider declarations', () => {
    expect(
      mainOutputPlan({
        query: '',
        contextLimit: Infinity,
        providerDefault: 64000,
        configured: 24000,
      }),
    ).toMatchObject({ maxTokens: 24000, limitedBy: ['EXPLICIT_CONFIG'] });
    expect(
      mainOutputPlan({
        query: '',
        contextLimit: Infinity,
        providerDefault: 8192,
        providerMax: 128000,
      }).maxTokens,
    ).toBe(128000);
  });
  test.each(['glm-5.3', 'glm-5.3-flash', 'glm-5.3-flashx'])(
    'a metadata-free official %s catalog uses a verified exact profile',
    async (model) => {
      const runtime = {
        ...service(`official-${model}`, 'zhipu-ai'),
        baseURL: 'https://open.bigmodel.cn/api/paas/v4',
      };
      const catalog = modelContextDeclarations({
        data: [{ id: model, object: 'model', created: 1, owned_by: 'zhipu' }],
      });
      expect(catalog).toEqual({});
      const capacity = resolveModelCapacity(runtime, model, catalog[model]);
      expect(capacity).toMatchObject({
        context: 1000000,
        maxOutputTokens: 128000,
        contextSource: 'DOCUMENTED_PROFILE',
      });
      expect(await readCachedModelServiceContextLimit(runtime, model)).toEqual(capacity);
      expect(get).not.toHaveBeenCalled();
      expect(
        mainOutputPlan({ contextLimit: capacity.context, providerMax: capacity.maxOutputTokens })
          .maxTokens,
      ).toBe(128000);
    },
  );
  test.each([
    ['zhipu-ai', 'https://proxy.example/api/paas/v4', 'glm-5.3'],
    ['zhipu-ai', 'https://open.bigmodel.cn.attacker.example/api/paas/v4', 'glm-5.3'],
    ['zhipu-ai', 'http://open.bigmodel.cn/api/paas/v4', 'glm-5.3'],
    ['zhipu-ai', 'https://open.bigmodel.cn:9443/api/paas/v4', 'glm-5.3'],
    ['zhipu-ai', 'https://open.bigmodel.cn/private', 'glm-5.3'],
    ['custom_fixture', 'https://proxy.example/api/paas/v4', 'glm-5.3'],
    ['zhipu-ai', 'https://open.bigmodel.cn/api/paas/v4', 'future-glm-5.3'],
  ])('never transfers documented capacity to %s / %s / %s', (providerId, baseURL, model) => {
    const runtime = { ...service('not-official', providerId), baseURL };
    expect(documentedModelCapacity(runtime, model)).toBeUndefined();
    expect(resolveModelCapacity(runtime, model).context).toBeUndefined();
  });
  test('an exact official endpoint retains its documented profile under a custom provider ID', () => {
    const runtime = {
      ...service('official-custom', 'custom_fixture'),
      baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    };
    expect(resolveModelCapacity(runtime, 'glm-5.3')).toMatchObject({
      context: 1000000,
      maxOutputTokens: 128000,
      contextSource: 'DOCUMENTED_PROFILE',
    });
  });
  test('credential-specific declarations and explicit operator limits remain authoritative', () => {
    const runtime = {
      ...service('smaller-official', 'zhipu-ai'),
      baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    };
    const capacity = resolveModelCapacity(runtime, 'glm-5.3', {
      context: 64000,
      maxOutputTokens: 16000,
    });
    expect(capacity).toMatchObject({
      context: 64000,
      maxOutputTokens: 16000,
      contextSource: 'CATALOG',
    });
    expect(
      resolveModelContextLimits({
        providerContextLimit: capacity.context,
        configuredContextLimit: 32000,
        fallback: 32000,
      }).modelContextLimit,
    ).toBe(32000);
    expect(
      resolveModelContextLimits({ configuredContextLimit: 1000000, fallback: 32000 })
        .modelContextLimit,
    ).toBe(1000000);
  });
  test('the reported second-invocation budget fits without changing the current Tool results', () => {
    const messages = [
      { role: 'user' as const, content: 'reference'.repeat(500) },
      { role: 'tool' as const, tool_call_id: 'search', content: 'actual upstream response' },
    ];
    const input = { messages, reserved: 27795, countTokens: () => 4622 };
    expect(compactConversation({ ...input, contextWindow: 32000 }).messages).toEqual(messages);
    const result = compactConversation({ ...input, contextWindow: 1000000 });
    expect(result.messages).toEqual(messages);
    expect(result.diagnostics.retainedTurnCount).toBe(1);
  });
  test('classification reads existing credential-scoped capacity without adding discovery network calls', async () => {
    const runtime = service('classification-cache');
    get.mockResolvedValueOnce({ data: native('cached-model') });
    const declaration = await readModelServiceContextLimit(runtime, 'cached-model');
    expect(await readCachedModelServiceContextLimit(runtime, 'cached-model')).toEqual(declaration);
    expect(
      await readCachedModelServiceContextLimit(service('other-credential'), 'cached-model'),
    ).toBeUndefined();
    expect(await readCachedModelServiceContextLimit(runtime, 'different-model')).toBeUndefined();
    expect(get).toHaveBeenCalledTimes(1);
  });
  test('native catalog is shared with discovery and targets exact model, never model-name inference', async () => {
    const runtime = service('native');
    expect(modelServiceCatalog(runtime).baseURL).toBe('https://8.8.8.8/api/v1');
    get.mockResolvedValueOnce({ data: native('qwen3.7-flash') });
    const result = await readModelServiceContextLimit(runtime, 'qwen3.7-flash');
    expect(result).toMatchObject({
      context: 1000000,
      maxInputTokens: 983616,
      maxOutputTokens: 131072,
      contextSource: 'CATALOG',
    });
    expect(get.mock.calls[0][0]).toContain('/api/v1/models?');
    expect(get.mock.calls[0][0]).toContain('model=qwen3.7-flash');
    get.mockResolvedValueOnce({
      data: native('future-model', { ...info, context_window: 2000000 }),
    });
    expect((await readModelServiceContextLimit(runtime, 'future-model')).context).toBe(2000000);
    expect(get).toHaveBeenCalledTimes(2);
  });
  test('same catalog/model may reuse metadata but different credentials cannot share declarations', async () => {
    get.mockResolvedValueOnce({ data: native('model-a') });
    const a = service('a');
    await readModelServiceContextLimit(a, 'model-a');
    expect((await readModelServiceContextLimit(a, 'model-a')).context).toBe(1000000);
    expect(get).toHaveBeenCalledTimes(1);
    get.mockResolvedValueOnce({ data: native('model-a', { ...info, context_window: 64000 }) });
    expect((await readModelServiceContextLimit(service('b'), 'model-a')).context).toBe(64000);
    expect(get).toHaveBeenCalledTimes(2);
  });
  test('OpenAI-compatible declarations stay supported without provider-specific model tables', async () => {
    get.mockResolvedValueOnce({
      data: { data: [{ id: 'arbitrary-v99', context_length: 200000, max_output_tokens: 24000 }] },
    });
    const result = await readModelServiceContextLimit(
      service('compatible', 'custom_123456789012345678901234'),
      'arbitrary-v99',
    );
    expect(result.context).toBe(200000);
    expect(result.maxOutputTokens).toBe(24000);
  });
  test('missing or invalid declarations never manufacture capacity or poison valid siblings', () => {
    expect(
      modelContextDeclarations({
        output: {
          models: [
            { model: 'image', model_info: { context_window: null } },
            { model: 'bad', model_info: { context_window: -1 } },
            { model: 'valid', model_info: info },
          ],
        },
      }),
    ).toEqual({ valid: { context: 1000000, maxInputTokens: 983616, maxOutputTokens: 131072 } });
    expect(modelContextDeclarations({ data: [{ id: 'qwen3.7-flash' }] })).toEqual({});
    expect(
      modelContextDeclarations({ data: [{ id: 'output-only', max_output_tokens: 8192 }] }),
    ).toEqual({
      'output-only': { context: undefined, maxInputTokens: undefined, maxOutputTokens: 8192 },
    });
  });
  test('lower configured limits and provider output cap remain binding', () => {
    expect(
      resolveModelContextLimits({
        providerContextLimit: 1000000,
        configuredContextLimit: 64000,
        fallback: 40960,
      }).modelContextLimit,
    ).toBe(64000);
    expect(
      resolveModelContextLimits({
        providerContextLimit: 32000,
        configuredContextLimit: 1000000,
        fallback: 40960,
      }).modelContextLimit,
    ).toBe(32000);
    expect(
      mainOutputPlan({
        analysisCount: 2,
        knowledgeRequired: true,
        query: '生成月报',
        contextLimit: 1000000,
        providerMax: 131072,
      }).maxTokens,
    ).toBe(131072);
    expect(
      mainOutputPlan({
        analysisCount: 2,
        contextLimit: 1000000,
        configured: 4096,
        providerMax: 2048,
      }).maxTokens,
    ).toBe(2048);
  });
  test('first-turn report preserves all messages for provider tokenization even when conservative estimates exceed a declared capacity', async () => {
    get.mockResolvedValueOnce({ data: native('report-model') });
    const declaration = await readModelServiceContextLimit(service('report'), 'report-model');
    const window = resolveModelContextLimits({
      providerContextLimit: declaration.context,
      fallback: 40960,
    }).modelContextLimit;
    const context: Parameters<typeof installInvocationGuard>[0] = {
      instructions: '必要规则'.repeat(2600),
      getToolsForBinding: () => [],
      clientOptions: { maxTokens: 16384 },
    };
    installInvocationGuard(context, window);
    context.getToolsForBinding();
    const messages = [new HumanMessage('生成有证据的月报')];
    expect(context.pruneMessages!({ messages }).remainingContextTokens).toBeGreaterThan(900000);
    const small: Parameters<typeof installInvocationGuard>[0] = {
      instructions: context.instructions,
      getToolsForBinding: () => [],
      clientOptions: { maxTokens: 10240 },
    };
    installInvocationGuard(small, 40960);
    small.getToolsForBinding();
    const smallResult = small.pruneMessages!({ messages });
    expect(smallResult.context).toEqual(expect.arrayContaining(messages));
  });
});
