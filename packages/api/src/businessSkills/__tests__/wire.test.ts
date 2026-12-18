jest.mock('@langchain/mistralai', () => ({}));
jest.mock('~/endpoints/config/providers', () => ({ getProviderConfig: jest.fn() }));
jest.mock('~/modelServices/context', () => ({ readCachedModelServiceContextLimit: jest.fn() }));
import { Providers } from '@librechat/agents';
import { Types } from 'mongoose';
import { logger } from '@lorehelm/data-schemas';
import { getProviderConfig } from '~/endpoints/config/providers';
import { readCachedModelServiceContextLimit } from '~/modelServices/context';
import { extractBusinessSkillFinalContent, invokeBusinessSkillRouterModel } from '../runtime/model';
import { classifyBusinessSkill } from '../runtime/classification';
import type { BusinessSkillRouterModelRequest } from '../runtime/types';

const request = (providerId: string, model: string): BusinessSkillRouterModelRequest => ({
  agent: { provider: 'fixture-endpoint', model },
  principal: {
    credentialSource: 'MODEL_SERVICE',
    appConfig: undefined,
    modelService: {
      _id: new Types.ObjectId('000000000000000000000001'),
      userId: new Types.ObjectId('000000000000000000000002'),
      tenantId: 'fixture-tenant',
      enabled: true,
      displayName: 'fixture',
      connectionStatus: 'connected',
      discoveredModels: [model],
      enabledModels: [model],
      providerId,
      baseURL: 'https://fixture.invalid/v1',
      apiKey: 'fixture-key',
    },
  },
  req: { body: {} } as BusinessSkillRouterModelRequest['req'],
  systemPrompt: 'Classify the fixture.',
  userPrompt: 'fixture task',
});

describe('real SDK classification requests', () => {
  beforeEach(() => {
    jest.spyOn(logger, 'info').mockImplementation(() => logger);
    jest.mocked(readCachedModelServiceContextLimit).mockReset().mockResolvedValue(undefined);
    jest.mocked(getProviderConfig).mockReset();
  });
  afterEach(() => jest.restoreAllMocks());

  test.each([
    ['zhipu-ai', 'glm-5.3-flash', false, 16384, 'enabled', 'low'],
    ['zhipu-ai', 'glm-5.3', false, 16384, 'enabled', 'low'],
    ['zhipu-ai', 'glm-5.1', false, 16384, 'disabled', undefined],
    ['custom-fixture', 'future-model', false, 16384, undefined, undefined],
    ['zhipu-ai', 'glm-5.3-flash', true, 16384, undefined, undefined],
    ['custom-fixture', 'future-model', false, 32768, undefined, undefined],
    ['custom-fixture', 'small-output-model', false, 8192, undefined, undefined],
    ['custom-fixture', 'small-context-model', false, 4000, undefined, undefined],
  ] as const)(
    '%s/%s minimal=%s sends exact bounded output and supported parameters',
    async (providerId, model, minimal, tokens, thinking, effort) => {
      if (tokens === 8192)
        jest
          .mocked(readCachedModelServiceContextLimit)
          .mockResolvedValue({ maxOutputTokens: 8192 });
      if (tokens === 4000)
        jest.mocked(readCachedModelServiceContextLimit).mockResolvedValue({ context: 16000 });
      const transport = jest.fn(async (_url: string, options: { body?: string }) => {
        const wire = JSON.parse(options.body ?? '{}');
        expect(wire.max_tokens).toBe(tokens);
        expect(wire.thinking?.type).toBe(thinking);
        expect(wire.reasoning_effort).toBe(effort);
        expect(wire.response_format).toEqual(thinking ? { type: 'json_object' } : undefined);
        expect(wire.tools).toBeUndefined();
        expect(wire.tool_choice).toBeUndefined();
        return new Response(
          JSON.stringify({
            id: 'fixture',
            object: 'chat.completion',
            created: 1,
            model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: '{"selection":"S1"}' },
                finish_reason: 'stop',
              },
            ],
            usage: {
              prompt_tokens: 100,
              completion_tokens: 2048,
              total_tokens: 2148,
              completion_tokens_details: { reasoning_tokens: 2000 },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      });
      const originalConfig = {
        apiKey: 'fixture-key',
        temperature: 0.7,
        modelKwargs: {
          thinking: { type: 'disabled' },
          response_format: { type: 'json_schema' },
          max_tokens: 1024,
          tools: [{ type: 'function', function: { name: 'must-not-bind' } }],
        },
      };
      const original = JSON.stringify(originalConfig);
      jest.mocked(getProviderConfig).mockReturnValue({
        overrideProvider: Providers.OPENAI,
        getOptions: jest.fn().mockResolvedValue({
          llmConfig: originalConfig,
          configOptions: { baseURL: 'https://fixture.invalid/v1', fetch: transport },
        }),
      } as ReturnType<typeof getProviderConfig>);
      const result = await invokeBusinessSkillRouterModel({
        ...request(providerId, model),
        classification: {
          attempt: tokens === 32768 ? 2 : 1,
          previousFailure: tokens === 32768 ? 'TRUNCATED' : undefined,
          minimalParameters: minimal,
        },
      });
      expect(result).toMatchObject({
        text: '{"selection":"S1"}',
        truncated: false,
        completionTokens: 2048,
        reasoningTokens: 2000,
      });
      expect(transport).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(originalConfig)).toBe(original);
    },
  );

  test.each(['ROUTER', 'CONTEXT'] as const)(
    '%s negotiates a rejected optional parameter through the real SDK exactly once',
    async (stage) => {
      const transport = jest.fn(async (_url: string, options: { body?: string }) => {
        const wire = JSON.parse(options.body ?? '{}');
        expect(wire.max_tokens).toBe(16384);
        expect(wire.model).toBe('glm-5.3-flash');
        if (wire.response_format) {
          return new Response(
            JSON.stringify({
              error: {
                message: 'Unsupported parameter response_format',
                type: 'invalid_request_error',
                param: 'response_format',
                code: 'unsupported_parameter',
              },
            }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          );
        }
        expect(wire.thinking).toBeUndefined();
        expect(wire.reasoning_effort).toBeUndefined();
        expect(wire.messages[0].content).not.toContain('Previous response was invalid');
        return new Response(
          JSON.stringify({
            id: 'fixture',
            object: 'chat.completion',
            created: 1,
            model: wire.model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: '{"selection":"S1"}' },
                finish_reason: 'stop',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      });
      jest.mocked(getProviderConfig).mockReturnValue({
        overrideProvider: Providers.OPENAI,
        getOptions: jest.fn().mockResolvedValue({
          llmConfig: { apiKey: 'fixture-key' },
          configOptions: { baseURL: 'https://fixture.invalid/v1', fetch: transport },
        }),
      } as ReturnType<typeof getProviderConfig>);
      const result = await classifyBusinessSkill({
        request: { ...request('zhipu-ai', 'glm-5.3-flash'), stage },
        invoke: invokeBusinessSkillRouterModel,
        validate: (value): string | undefined =>
          value && typeof value === 'object' && 'selection' in value && value.selection === 'S1'
            ? 'S1'
            : undefined,
      });
      expect(result).toEqual({ value: 'S1', attempts: 2 });
      expect(transport).toHaveBeenCalledTimes(2);
    },
  );

  test('reasoning is never parsed as final classification JSON', () => {
    const result = {
      content: '',
      additional_kwargs: { reasoning_content: '{"selection":"S1"}' },
      response_metadata: { finish_reason: 'length' },
      usage_metadata: { output_tokens: 1024, output_token_details: { reasoning: 1024 } },
    };
    expect(extractBusinessSkillFinalContent(result)).toEqual({
      text: '',
      finishReason: 'length',
      truncated: true,
      completionTokens: 1024,
      reasoningTokens: 1024,
    });
  });

  test('native Anthropic transport uses the shared budget and extracts only final text', async () => {
    const transport = jest.fn(async (_url: string, options: { body?: string }) => {
      const wire = JSON.parse(options.body ?? '{}');
      expect(wire.max_tokens).toBe(16384);
      expect(wire.model).toBe('claude-fixture');
      expect(wire.tools).toBeUndefined();
      expect(wire.response_format).toBeUndefined();
      return new Response(
        JSON.stringify({
          id: 'fixture',
          type: 'message',
          role: 'assistant',
          model: wire.model,
          content: [{ type: 'text', text: '{"selection":"S1"}' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 100, output_tokens: 20 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    jest.mocked(getProviderConfig).mockReturnValue({
      overrideProvider: Providers.ANTHROPIC,
      getOptions: jest.fn().mockResolvedValue({
        llmConfig: {
          apiKey: 'fixture-key',
          clientOptions: { baseURL: 'https://fixture.invalid', fetch: transport },
        },
      }),
    } as ReturnType<typeof getProviderConfig>);
    expect(await invokeBusinessSkillRouterModel(request('anthropic', 'claude-fixture'))).toEqual({
      text: '{"selection":"S1"}',
      finishReason: 'end_turn',
      truncated: false,
      completionTokens: 20,
      reasoningTokens: undefined,
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
