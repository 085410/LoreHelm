import { logger, getRequestId } from '@lorehelm/data-schemas';
import type {
  BusinessSkillRouterModelInvoker,
  BusinessSkillRouterModelRequest,
  BusinessSkillRoutingDecision,
} from './types';

import { businessSkillClassificationProfile } from './parameters';
export { CLASSIFICATION_TIMEOUT_MS } from './parameters';
export const CLASSIFICATION_INPUT_MAX_CHARS: number = 24000;
export const CONTEXT_CLASSIFICATION_INPUT_MAX_CHARS: number = 100_000;
export const CLASSIFICATION_OUTPUT_MAX_CHARS: number = 12000;
const CLASSIFICATION_RETRY_DELAY_MS = 250;

export function businessSkillRoutingFailure(
  failure?: string,
): Extract<BusinessSkillRoutingDecision, { status: 'FAILED' }>['failureCode'] {
  if (failure === 'TIMEOUT') return 'ROUTER_TIMEOUT';
  if (failure?.startsWith('PROVIDER_')) return 'ROUTER_PROVIDER_FAILURE';
  return 'ROUTER_INVALID_OUTPUT';
}

type ProviderFailureDetails = {
  status?: number;
  code?: string;
  type?: string;
  param?: string;
  name?: string;
  summary?: string;
};

function errorRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function safeProviderField(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.replace(/[^a-zA-Z0-9_.\-[\]]/g, '').slice(0, 80) || undefined;
}

function safeProviderErrorSummary(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const sanitized = value
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(
      /(?:authorization|api[-_ ]?key)\s*[:=]?\s*(?:bearer\s+)?\S+|bearer\s+\S+/gi,
      '[redacted]',
    )
    .replace(/(["'`])[^"'`\r\n]{12,}\1/g, '[value]')
    .replace(/\s+/g, ' ')
    .trim();
  const validation = sanitized.match(
    /(?:invalid|unsupported|unknown|unrecognized|missing|required|must|not supported)[^.!?]{0,110}/i,
  );
  return validation?.[0].trim().slice(0, 120) || undefined;
}

function providerFailureDetails(error: unknown): ProviderFailureDetails {
  const value = errorRecord(error);
  const response = errorRecord(value?.response);
  const responseData = errorRecord(response?.data);
  const cause = errorRecord(value?.cause);
  const details =
    errorRecord(value?.error) ??
    errorRecord(responseData?.error) ??
    errorRecord(cause?.error) ??
    cause ??
    value;
  const status = value?.status ?? value?.statusCode ?? response?.status;
  const code = safeProviderField(details?.code ?? value?.code);
  const type = safeProviderField(details?.type);
  const param = safeProviderField(details?.param);
  const name = safeProviderField(value?.name);
  const summary = safeProviderErrorSummary(details?.message ?? value?.message);
  return {
    ...(Number.isInteger(status) ? { status: status as number } : {}),
    ...(code ? { code } : {}),
    ...(type ? { type } : {}),
    ...(param ? { param } : {}),
    ...(name ? { name } : {}),
    ...(summary ? { summary } : {}),
  };
}

function isRetryableProviderFailure(details: ProviderFailureDetails): boolean {
  if (details.status === undefined) return true;
  if ([408, 409, 425, 429].includes(details.status)) return true;
  return details.status >= 500;
}

async function waitForClassificationRetry(signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', abort);
    const abort = () => {
      clearTimeout(timer);
      cleanup();
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, CLASSIFICATION_RETRY_DELAY_MS);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

export function businessSkillRequestId(
  req: BusinessSkillRouterModelRequest['req'],
): string | undefined {
  const value = getRequestId() ?? req.headers?.['x-request-id'];
  return typeof value === 'string' ? value.slice(0, 128) : undefined;
}

/** Bounds database/ACL waits too; underlying read queries additionally use maxTimeMS. */
export async function boundedSkillRead<T>(
  read: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      onAbort = () => reject(signal?.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => reject(new Error('SKILL_READ_TIMEOUT')), 5000);
      read().then(resolve, reject);
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}

export function rethrowFatalSkillError(error: unknown, signal?: AbortSignal): void {
  signal?.throwIfAborted();
  const value = error as { name?: string; code?: string; status?: number; statusCode?: number };
  if (
    value?.name === 'AbortError' ||
    [401, 403].includes(value?.status ?? value?.statusCode ?? 0) ||
    /(?:AUTH|CREDENTIAL|MODEL_SERVICE_UNAVAILABLE)/.test(value?.code ?? '')
  )
    throw error;
}

export function parseClassificationJSON(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  return JSON.parse(fenced ? fenced[1] : trimmed);
}

export async function classifyBusinessSkill<T>(input: {
  request: BusinessSkillRouterModelRequest;
  invoke: BusinessSkillRouterModelInvoker;
  validate: (value: unknown) => T | undefined;
  repairInstructions?: string;
  validationIssue?: () => { code: string; path: string; reason: string } | undefined;
}): Promise<{ value?: T; failure?: string; attempts: number }> {
  const { request } = input;
  request.signal?.throwIfAborted();
  const inputLimit =
    request.stage === 'CONTEXT'
      ? CONTEXT_CLASSIFICATION_INPUT_MAX_CHARS
      : CLASSIFICATION_INPUT_MAX_CHARS;
  if (request.systemPrompt.length + request.userPrompt.length > inputLimit) {
    logger.info(
      `[BusinessSkillClassification] ${JSON.stringify({
        requestId: businessSkillRequestId(request.req),
        stage: request.stage ?? 'ROUTER',
        provider: request.agent.provider,
        model: request.agent.model,
        attemptCount: 0,
        result: 'INPUT_BUDGET',
        inputChars: request.systemPrompt.length + request.userPrompt.length,
      })}`,
    );
    return { failure: 'INPUT_BUDGET', attempts: 0 };
  }
  const started = Date.now();
  const profile = businessSkillClassificationProfile(
    request.agent.provider,
    request.agent.model,
    request.principal.modelService?.providerId,
  );
  let repairInvalidOutput = false;
  let previousFailure: string | undefined;
  let minimalParameters = false;
  for (let attempt = 1; attempt <= 2; attempt++) {
    request.signal?.throwIfAborted();
    const systemPrompt =
      request.systemPrompt +
      (repairInvalidOutput
        ? '\nPrevious response was invalid. Return only the complete required JSON object. Classify the original data again; never guess a token.' +
          (input.repairInstructions ? `\n${input.repairInstructions}` : '')
        : '');
    const userPrompt = request.userPrompt;
    const inputChars = systemPrompt.length + userPrompt.length;
    if (inputChars > inputLimit) {
      logger.info(
        `[BusinessSkillClassification] ${JSON.stringify({
          requestId: businessSkillRequestId(request.req),
          stage: request.stage ?? 'ROUTER',
          provider: request.agent.provider,
          model: request.agent.model,
          attemptCount: attempt - 1,
          result: 'INPUT_BUDGET',
          repairInput: repairInvalidOutput,
          inputChars,
        })}`,
      );
      return { failure: 'INPUT_BUDGET', attempts: attempt - 1 };
    }
    const controller = new AbortController();
    const signal = request.signal
      ? AbortSignal.any([request.signal, controller.signal])
      : controller.signal;
    const attemptStarted = Date.now();
    const timer = setTimeout(
      () => controller.abort(new Error('CLASSIFICATION_TIMEOUT')),
      profile.timeoutMs,
    );
    try {
      let failure = 'INVALID_JSON';
      let finishReason: string | undefined;
      let contentLength = 0;
      let providerFailure: ProviderFailureDetails | undefined;
      let retryProviderFailure = false;
      let retryUnsupportedParameter = false;
      let completionTokens: number | undefined;
      let reasoningTokens: number | undefined;
      let validationIssue: ReturnType<NonNullable<typeof input.validationIssue>>;
      try {
        const call = input.invoke({
          ...request,
          signal,
          classification: { attempt, previousFailure, minimalParameters },
          systemPrompt,
          userPrompt,
        });
        const output = await new Promise<Awaited<ReturnType<BusinessSkillRouterModelInvoker>>>(
          (resolve, reject) => {
            const cleanup = () => signal.removeEventListener('abort', abort);
            const abort = () => {
              cleanup();
              reject(signal.reason);
            };
            signal.addEventListener('abort', abort, { once: true });
            if (signal.aborted) abort();
            call.then(
              (value) => {
                cleanup();
                resolve(value);
              },
              (error) => {
                cleanup();
                reject(error);
              },
            );
          },
        );
        const text = typeof output === 'string' ? output : output.text;
        finishReason = typeof output === 'string' ? undefined : output.finishReason;
        completionTokens = typeof output === 'string' ? undefined : output.completionTokens;
        reasoningTokens = typeof output === 'string' ? undefined : output.reasoningTokens;
        contentLength = text.length;
        if (typeof output !== 'string' && output.truncated) failure = 'TRUNCATED';
        else if (!text.trim()) failure = 'EMPTY_FINAL_CONTENT';
        else if (text.length > CLASSIFICATION_OUTPUT_MAX_CHARS) failure = 'OUTPUT_BUDGET';
        else {
          const value = input.validate(parseClassificationJSON(text));
          if (value !== undefined) {
            log('SUCCESS');
            return { value, attempts: attempt };
          }
          validationIssue = input.validationIssue?.();
          failure = validationIssue?.code ?? 'INVALID_SCHEMA_OR_TOKEN';
        }
      } catch (error) {
        rethrowFatalSkillError(error, request.signal);
        if (controller.signal.aborted) failure = 'TIMEOUT';
        else if (!(error instanceof SyntaxError)) {
          failure = 'PROVIDER_FAILURE';
          providerFailure = providerFailureDetails(error);
          if (
            providerFailure.status === 400 &&
            (providerFailure.param ||
              /unsupported|invalid_parameter/i.test(providerFailure.code ?? ''))
          )
            failure = 'PROVIDER_UNSUPPORTED_PARAMETER';
          const rejectedParameter = providerFailure.param?.split(/[.[\]]/, 1)[0];
          retryUnsupportedParameter =
            failure === 'PROVIDER_UNSUPPORTED_PARAMETER' &&
            !minimalParameters &&
            rejectedParameter !== undefined &&
            Object.hasOwn(profile.parameters, rejectedParameter);
          retryProviderFailure = isRetryableProviderFailure(providerFailure);
        }
      }
      log(failure);
      previousFailure = failure;
      if (retryUnsupportedParameter && attempt < 2) {
        minimalParameters = true;
        repairInvalidOutput = false;
        continue;
      }
      if (failure === 'PROVIDER_FAILURE' && retryProviderFailure && attempt < 2) {
        repairInvalidOutput = false;
        await waitForClassificationRetry(signal);
        continue;
      }
      if (
        ['TIMEOUT', 'PROVIDER_FAILURE', 'PROVIDER_UNSUPPORTED_PARAMETER', 'OUTPUT_BUDGET'].includes(
          failure,
        ) ||
        attempt === 2
      ) {
        return { failure, attempts: attempt };
      }
      repairInvalidOutput = true;
      function log(result: string): void {
        logger.info(
          `[BusinessSkillClassification] ${JSON.stringify({
            stage: request.stage ?? 'ROUTER',
            requestId: businessSkillRequestId(request.req),
            provider: request.agent.provider,
            model: request.agent.model,
            attemptCount: attempt,
            finishReason: finishReason?.replace(/[^a-zA-Z_]/g, '').slice(0, 40),
            contentLength,
            completionTokens,
            reasoningTokens,
            result,
            ...(validationIssue
              ? { validationPath: validationIssue.path, validationReason: validationIssue.reason }
              : {}),
            ...(providerFailure?.status ? { providerStatus: providerFailure.status } : {}),
            ...(providerFailure?.code ? { providerCode: providerFailure.code } : {}),
            ...(providerFailure?.type ? { providerType: providerFailure.type } : {}),
            ...(providerFailure?.param ? { providerParam: providerFailure.param } : {}),
            ...(providerFailure?.name ? { providerErrorName: providerFailure.name } : {}),
            ...(providerFailure?.summary ? { providerErrorSummary: providerFailure.summary } : {}),
            retryAttempted:
              attempt < 2 &&
              !['SUCCESS', 'TIMEOUT', 'OUTPUT_BUDGET'].includes(result) &&
              (result !== 'PROVIDER_UNSUPPORTED_PARAMETER' || retryUnsupportedParameter) &&
              (result !== 'PROVIDER_FAILURE' || retryProviderFailure),
            compatibilityMode: minimalParameters ? 'PROMPT_JSON_ONLY' : 'DOCUMENTED_PARAMETERS',
            attemptLatencyMs: Date.now() - attemptStarted,
            attemptTimeoutMs: profile.timeoutMs,
            latencyMs: Date.now() - started,
            inputChars,
          })}`,
        );
      }
    } finally {
      clearTimeout(timer);
    }
  }
  return { failure: 'INVALID_OUTPUT', attempts: 2 };
}
