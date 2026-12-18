jest.mock('@langchain/mistralai', () => ({}));
import { logger } from '@lorehelm/data-schemas';
import {
  classifyBusinessSkill,
  CLASSIFICATION_INPUT_MAX_CHARS,
  CONTEXT_CLASSIFICATION_INPUT_MAX_CHARS,
  CLASSIFICATION_TIMEOUT_MS,
  businessSkillRoutingFailure,
} from '../runtime/classification';
import { businessSkillClassificationProfile } from '../runtime/parameters';
import type { BusinessSkillRouterModelRequest } from '../runtime/types';

const request: BusinessSkillRouterModelRequest = {
  agent: { provider: 'unverified-vendor', model: 'future-thinking-model' },
  principal: { appConfig: undefined, modelService: null, credentialSource: 'MODEL_SERVICE' },
  req: { body: {} } as BusinessSkillRouterModelRequest['req'],
  systemPrompt: 'Choose one allowed token and return JSON.',
  userPrompt: 'fixture task',
};
const validate = (value: unknown): string | undefined =>
  value && typeof value === 'object' && 'selection' in value && value.selection === 'S1'
    ? 'S1'
    : undefined;

describe('provider-neutral classification reliability', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(logger, 'info').mockImplementation(() => logger);
  });
  afterEach(() => {
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test.each([
    ['TIMEOUT', 'ROUTER_TIMEOUT'],
    ['PROVIDER_UNSUPPORTED_PARAMETER', 'ROUTER_PROVIDER_FAILURE'],
    ['PROVIDER_FAILURE', 'ROUTER_PROVIDER_FAILURE'],
    ['INVALID_SCHEMA_OR_TOKEN', 'ROUTER_INVALID_OUTPUT'],
  ])('routing distinguishes %s from invalid final JSON', (failure, code) => {
    expect(businessSkillRoutingFailure(failure)).toBe(code);
  });

  test('unknown models get reasoning headroom and no invented vendor parameters', () => {
    expect(businessSkillClassificationProfile('new-vendor', 'future-model')).toEqual({
      parameters: {},
      maxTokens: 16384,
      timeoutMs: 60000,
    });
    expect(
      businessSkillClassificationProfile('new-vendor', 'future-model', undefined, {
        previousFailure: 'TRUNCATED',
      }).maxTokens,
    ).toBe(32768);
    expect(
      businessSkillClassificationProfile('new-vendor', 'future-model', undefined, {
        previousFailure: 'TRUNCATED',
        maxOutputTokens: 8192,
      }).maxTokens,
    ).toBe(8192);
    expect(
      businessSkillClassificationProfile('new-vendor', 'future-model', undefined, {
        context: 16000,
      }).maxTokens,
    ).toBe(4000);
  });

  test('a slow first invocation is not prematurely terminated by the old 30-second deadline', async () => {
    const invoke = jest.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 45000));
      return '{"selection":"S1"}';
    });
    const pending = classifyBusinessSkill({ request, invoke, validate });
    await jest.advanceTimersByTimeAsync(45000);
    expect(await pending).toEqual({ value: 'S1', attempts: 1 });
  });

  test('length retry gets a fresh deadline, a larger allowance and truthful retry diagnostics', async () => {
    const invoke = jest
      .fn()
      .mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 55000));
        return { text: '', truncated: true, finishReason: 'length', reasoningTokens: 16384 };
      })
      .mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20000));
        return { text: '{"selection":"S1"}', truncated: false, finishReason: 'stop' };
      });
    const pending = classifyBusinessSkill({ request, invoke, validate });
    await jest.advanceTimersByTimeAsync(75000);
    expect(await pending).toEqual({ value: 'S1', attempts: 2 });
    expect(invoke.mock.calls[1][0].classification).toMatchObject({
      attempt: 2,
      previousFailure: 'TRUNCATED',
    });
    const diagnostics = jest.mocked(logger.info).mock.calls.map(([line]) => String(line));
    expect(diagnostics[0]).toContain('"retryAttempted":true');
    expect(diagnostics[0]).toContain('"reasoningTokens":16384');
    expect(diagnostics[1]).toContain('"attemptLatencyMs":20000');
  });

  test('a documented optional parameter rejection gets exactly one prompt-only compatibility retry', async () => {
    const invoke = jest
      .fn()
      .mockRejectedValueOnce({
        status: 400,
        error: { code: 'unsupported_parameter', param: 'response_format' },
      })
      .mockResolvedValueOnce('{"selection":"S1"}');
    const pending = classifyBusinessSkill({
      request: { ...request, agent: { provider: '智谱 AI', model: 'glm-5.3-flash' } },
      invoke,
      validate,
    });
    expect(await pending).toEqual({ value: 'S1', attempts: 2 });
    expect(invoke.mock.calls[1][0].classification.minimalParameters).toBe(true);
    expect(invoke.mock.calls[1][0].systemPrompt).toBe(request.systemPrompt);
    expect(
      businessSkillClassificationProfile('智谱 AI', 'glm-5.3-flash', undefined, {
        minimalParameters: true,
      }).parameters,
    ).toEqual({});
  });

  test.each(['max_tokens', 'model', 'messages', 'unknown_parameter'])(
    'mandatory or unknown parameter %s is never silently removed',
    async (param) => {
      const invoke = jest.fn().mockRejectedValue({ status: 400, error: { param } });
      expect(await classifyBusinessSkill({ request, invoke, validate })).toEqual({
        failure: 'PROVIDER_UNSUPPORTED_PARAMETER',
        attempts: 1,
      });
      expect(invoke).toHaveBeenCalledTimes(1);
    },
  );

  test('provider transient failure retries once with unchanged original prompts and credential principal', async () => {
    const invoke = jest
      .fn()
      .mockRejectedValueOnce({ status: 503 })
      .mockResolvedValueOnce('{"selection":"S1"}');
    const pending = classifyBusinessSkill({ request, invoke, validate });
    await jest.advanceTimersByTimeAsync(250);
    expect(await pending).toEqual({ value: 'S1', attempts: 2 });
    expect(invoke.mock.calls[1][0].principal).toBe(request.principal);
    expect(invoke.mock.calls[1][0].systemPrompt).toBe(request.systemPrompt);
  });

  test.each([401, 403])('authorization failure %i is fatal and never retried', async (status) => {
    const error = { status };
    const invoke = jest.fn().mockRejectedValue(error);
    await expect(classifyBusinessSkill({ request, invoke, validate })).rejects.toBe(error);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  test('timeout stays bounded even when an external invoker ignores abort', async () => {
    const invoke = jest.fn(
      (_request: BusinessSkillRouterModelRequest) => new Promise<string>(() => {}),
    );
    const pending = classifyBusinessSkill({ request, invoke, validate });
    await jest.advanceTimersByTimeAsync(CLASSIFICATION_TIMEOUT_MS);
    expect(await pending).toEqual({ failure: 'TIMEOUT', attempts: 1 });
    expect(invoke.mock.calls[0][0].signal?.aborted).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  test('user cancellation propagates to the active request without fallback or retry', async () => {
    const controller = new AbortController();
    const invoke = jest.fn(
      (_request: BusinessSkillRouterModelRequest) => new Promise<string>(() => {}),
    );
    const pending = classifyBusinessSkill({
      request: { ...request, signal: controller.signal },
      invoke,
      validate,
    });
    const reason = new Error('user cancelled');
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(invoke.mock.calls[0][0].signal?.aborted).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  test('invalid or unrecognized selection never grants a guessed Skill', async () => {
    const invoke = jest.fn().mockResolvedValue('{"selection":"NOT_ALLOWED"}');
    const result = await classifyBusinessSkill({ request, invoke, validate });
    expect(result).toEqual({ failure: 'INVALID_SCHEMA_OR_TOKEN', attempts: 2 });
    expect(result.value).toBeUndefined();
  });

  describe('bounded context repair', () => {
    test('retries preserve the full published evidence and execution identity', async () => {
      const original = Object.freeze({
        ...request,
        stage: 'CONTEXT' as const,
        userPrompt: JSON.stringify({
          task: 'fixture task',
          publishedResources: ['规则'.repeat(15000)],
        }),
      });
      const invoke = jest.fn(
        async (_input: BusinessSkillRouterModelRequest): Promise<string> =>
          invoke.mock.calls.length === 1 ? '{"selection":"UNKNOWN"}' : '{"selection":"S1"}',
      );
      const result = await classifyBusinessSkill({
        request: original,
        invoke,
        validate,
        repairInstructions: 'Review the supplied published scenario evidence.',
      });
      expect(result).toEqual({ value: 'S1', attempts: 2 });
      expect(invoke.mock.calls[1][0].systemPrompt).toContain(
        'Review the supplied published scenario evidence.',
      );
      for (const [sent] of invoke.mock.calls) {
        expect(sent.userPrompt).toBe(original.userPrompt);
        expect(sent.principal).toBe(original.principal);
        expect(sent.req).toBe(original.req);
      }
      expect(original.systemPrompt).toBe(request.systemPrompt);
    });

    test('scenario repair still counts its added instructions against the input budget', async () => {
      const userPrompt = 'x'.repeat(
        CONTEXT_CLASSIFICATION_INPUT_MAX_CHARS - request.systemPrompt.length,
      );
      const invoke = jest.fn(
        async (_input: BusinessSkillRouterModelRequest) => '{"selection":"UNKNOWN"}',
      );
      expect(
        await classifyBusinessSkill({
          request: { ...request, stage: 'CONTEXT', userPrompt },
          invoke,
          validate,
        }),
      ).toEqual({ failure: 'INPUT_BUDGET', attempts: 1 });
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(invoke.mock.calls[0][0].userPrompt).toBe(userPrompt);
    });

    test.each([
      ['ROUTER', CLASSIFICATION_INPUT_MAX_CHARS],
      ['CONTEXT', CONTEXT_CLASSIFICATION_INPUT_MAX_CHARS],
    ] as const)('%s rejects an input one character over its own limit', async (stage, limit) => {
      const userPrompt = 'x'.repeat(limit - request.systemPrompt.length + 1);
      const invoke = jest.fn().mockResolvedValue('{"selection":"S1"}');
      expect(
        await classifyBusinessSkill({ request: { ...request, stage, userPrompt }, invoke, validate }),
      ).toEqual({ failure: 'INPUT_BUDGET', attempts: 0 });
      expect(invoke).not.toHaveBeenCalled();
    });

    test('the original cancellation signal also aborts a semantic repair request', async () => {
      const controller = new AbortController();
      let markRepairStarted!: () => void;
      const repairStarted = new Promise<void>((resolve) => {
        markRepairStarted = resolve;
      });
      const invoke = jest.fn(async (_input: BusinessSkillRouterModelRequest) => {
        if (invoke.mock.calls.length === 1) return '{"selection":"UNKNOWN"}';
        markRepairStarted();
        return new Promise<string>(() => {});
      });
      const pending = classifyBusinessSkill({
        request: { ...request, signal: controller.signal },
        invoke,
        validate,
      });
      await repairStarted;
      const reason = new Error('user cancelled during context repair');
      controller.abort(reason);
      await expect(pending).rejects.toBe(reason);
      expect(invoke).toHaveBeenCalledTimes(2);
      expect(invoke.mock.calls[1][0].userPrompt).toBe(request.userPrompt);
      expect(invoke.mock.calls[1][0].signal?.aborted).toBe(true);
    });
  });
});
