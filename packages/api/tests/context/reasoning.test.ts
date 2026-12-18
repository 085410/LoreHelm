jest.mock('@langchain/mistralai', () => ({}));
import { StandardGraph, Providers } from '@librechat/agents';
import { HumanMessage } from '@librechat/agents/langchain/messages';
import type { OpenAIClientOptions } from '@librechat/agents';
import { getOpenAILLMConfig } from '../../src/endpoints/openai/llm';
import {
  applyMainReasoningPolicy,
  mainReasoningDiagnostics,
  resolveMainReasoningPolicy,
} from '../../src/agents/reasoning';
import type { MainReasoningOptions } from '../../src/agents/reasoning';
import { businessSkillClassificationProfile } from '../../src/businessSkills/runtime/parameters';
import { mainOutputPlan } from '../../src/agents/delivery';

const model = 'glm-5.3-flash';
const identity = { providerKind: 'zhipu-ai', sdkProvider: 'openAI', model };
const configured = (options: MainReasoningOptions = {}) =>
  resolveMainReasoningPolicy({ ...identity, options });

test.each(['glm-5.3', model])(
  '%s defaults to enabled + low without changing the source Assistant or title config',
  (currentModel) => {
    const assistant = { modelKwargs: { max_tokens: 99999 }, maxTokens: 99999 };
    const before = structuredClone(assistant);
    const run = { ...assistant };
    const policy = resolveMainReasoningPolicy({ ...identity, model: currentModel, options: run });
    applyMainReasoningPolicy(run, policy);
    expect(run).toEqual({
      maxTokens: 99999,
      modelKwargs: {
        max_tokens: 99999,
        thinking: { type: 'enabled' },
        reasoning_effort: 'low',
      },
    });
    expect(policy.source).toBe('platform_default');
    expect(assistant).toEqual(before);
  },
);

test.each([
  { reasoning_effort: 'high' },
  { modelKwargs: { reasoning_effort: 'max' } },
  { reasoning: { effort: 'high' } },
  { thinking: { type: 'enabled' } },
])('respects explicit legal reasoning parameters %j', (options) => {
  const policy = configured(options);
  expect(policy.source).toBe('explicit');
  expect(policy.parameters).toEqual({
    thinking: { type: 'enabled' },
    reasoning_effort:
      options.modelKwargs?.reasoning_effort ??
      options.reasoning_effort ??
      options.reasoning?.effort ??
      'low',
  });
});

test('resolved endpoint overrides retain precedence over requested settings', () => {
  const policy = resolveMainReasoningPolicy({
    ...identity,
    options: { modelKwargs: { reasoning_effort: 'max', thinking: { type: 'enabled' } } },
    requested: { reasoning_effort: 'high' },
  });
  expect(policy.parameters?.reasoning_effort).toBe('max');
  expect(policy.source).toBe('explicit');
});

test('request modelKwargs remain explicit when endpoint mapping replaces kwargs', () => {
  expect(
    resolveMainReasoningPolicy({
      ...identity,
      options: { modelKwargs: {} },
      requested: { modelKwargs: { reasoning_effort: 'high', thinking: { type: 'enabled' } } },
    }),
  ).toMatchObject({ source: 'explicit', parameters: { reasoning_effort: 'high' } });
});

test.each([
  { providerKind: 'unknown', model },
  { providerKind: 'openAI', model },
  { providerKind: 'zhipu-ai', model: 'glm-5.4-flash' },
  { providerKind: 'zhipu-ai', model: 'glm-5.3-flashx' },
  { providerKind: 'zhipu-ai', model: 'glm-4.7' },
  { providerKind: 'zhipu-ai', model, sdkProvider: 'anthropic' },
])('unknown model/provider/protocol remains unchanged: %j', (input) => {
  const options = { modelKwargs: { reasoning_effort: 'medium' } };
  const before = structuredClone(options);
  const policy = resolveMainReasoningPolicy({ ...identity, ...input, options });
  applyMainReasoningPolicy(options, policy);
  expect(options).toEqual(before);
  expect(policy).toMatchObject({ source: 'provider_default' });
  expect(policy.parameters).toBeUndefined();
});

test('endpoint dropParams, disabled mapping, and Responses protocol are respected', () => {
  const dropped = resolveMainReasoningPolicy({
    ...identity,
    options: {},
    dropParams: ['thinking', 'reasoning_effort'],
  });
  expect(dropped.parameters).toBeUndefined();
  expect(
    resolveMainReasoningPolicy({ ...identity, options: {}, reasoningDisabled: true }).parameters,
  ).toEqual({ thinking: { type: 'enabled' } });
  expect(
    resolveMainReasoningPolicy({ ...identity, options: { useResponsesApi: true } }).parameters,
  ).toBeUndefined();
});

test('Router and Context retain their independent policy and Main output cap stays 99999', () => {
  expect(businessSkillClassificationProfile('智谱 AI', model, 'zhipu-ai')).toMatchObject({
    parameters: {
      reasoning_effort: 'low',
      thinking: { type: 'enabled' },
      response_format: { type: 'json_object' },
    },
    maxTokens: 16384,
  });
  expect(mainOutputPlan({ providerMax: 128000, contextLimit: 1000000 }).maxTokens).toBe(128000);
});

test('SDK invocation diagnostics only expose policy values and source', () => {
  const params = {
    model,
    reasoning_effort: 'low',
    thinking: { type: 'enabled' },
    apiKey: 'fixture-secret',
    messages: [{ content: 'fixture Tool result' }],
  };
  expect(mainReasoningDiagnostics(params, configured())).toEqual({
    stage: 'MAIN_INVOCATION',
    providerKind: 'zhipu-ai',
    model,
    reasoningEffort: 'low',
    thinkingType: 'enabled',
    policySource: 'platform_default',
  });
  expect(mainReasoningDiagnostics({}, configured()).policySource).toBe('provider_default');
  expect(mainReasoningDiagnostics({ reasoning_effort: 'fixture-secret' }).reasoningEffort).toBe(
    'UNRECOGNIZED',
  );
});

test.each([
  { label: 'platform default', addParams: undefined, requested: undefined, effort: 'low' },
  {
    label: 'endpoint explicit',
    addParams: { reasoning_effort: 'high', thinking: { type: 'enabled' } },
    requested: undefined,
    effort: 'high',
  },
  {
    label: 'Assistant/request explicit',
    addParams: undefined,
    requested: { reasoning_effort: 'max', thinking: { type: 'enabled' } },
    effort: 'max',
  },
])(
  '$label reaches the real SDK HTTP payload without changing tokens or evidence',
  async (fixture) => {
    const options = getOpenAILLMConfig({
      apiKey: 'fixture-only',
      endpoint: '智谱 AI',
      streaming: false,
      modelOptions: { model, maxTokens: 99999, ...fixture.requested },
      addParams: fixture.addParams,
    }).llmConfig;
    const policy = resolveMainReasoningPolicy({
      ...identity,
      options,
      requested: fixture.requested,
    });
    applyMainReasoningPolicy(options, policy);
    const transport = jest.fn(async (_url: string, init: { body?: string }) => {
      const wire = JSON.parse(init.body ?? '{}') as {
        reasoning_effort?: string;
        thinking?: { type: string };
        max_tokens?: number;
        messages: Array<{ role: string; content: string }>;
      };
      expect(wire.reasoning_effort).toBe(fixture.effort);
      expect(wire.thinking).toEqual({ type: 'enabled' });
      expect(wire.max_tokens).toBe(99999);
      expect(wire.messages.at(-1).content).toBe('fixture complete evidence');
      expect(JSON.stringify(wire)).not.toContain('PROVIDER_DEFAULT');
      return new Response(
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion',
          created: 1,
          model,
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'fixture answer' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    const graph = new StandardGraph({
      agents: [
        {
          agentId: 'main',
          provider: Providers.OPENAI,
          tools: [],
          clientOptions: {
            ...options,
            configuration: { fetch: transport },
          } as OpenAIClientOptions,
        },
      ],
    });
    const result = await graph.createCallModel('main')(
      { messages: [new HumanMessage('fixture complete evidence')] },
      {
        configurable: { run_id: 'fixture', thread_id: 'fixture' },
        metadata: { langgraph_node: 'agent=main', langgraph_step: 0 },
      },
    );
    expect(result.messages?.at(-1)?.content).toBe('fixture answer');
    expect(transport).toHaveBeenCalledTimes(1);
  },
);
