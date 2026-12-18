import { Agent, fetch as undiciFetch } from 'undici';
import type { Dispatcher, RequestInit, Response } from 'undici';
import { normalizeEmbeddingProfileBaseUrl } from '@lorehelm/data-schemas';
import type { EmbeddingProfileProvider } from '@lorehelm/data-schemas';
import { createSSRFSafeUndiciConnect } from '~/auth';

export const EMBEDDING_PROBE_TEXT = 'LoreHelm embedding connectivity probe.';
export const EMBEDDING_PROBE_TIMEOUT_MS = 10_000;
export const EMBEDDING_PROBE_MAX_RESPONSE_BYTES: number = 2 * 1024 * 1024;
export const EMBEDDING_VECTOR_MAX_DIMENSIONS = 65_536;
export const BAILIAN_MAX_EMBEDDING_INPUTS = 20;
export const BAILIAN_LEGACY_MAX_EMBEDDING_INPUTS = 10;
const DEFAULT_EMBEDDING_BATCH_SIZE = 64;
const MIN_ADAPTIVE_EMBEDDING_BATCH_SIZE = 1;
const MAX_EMBEDDING_RETRY_AFTER_SECONDS = 300;

export type EmbeddingEndpointFamily =
  | 'ALIBABA_BAILIAN_COMPATIBLE'
  | 'GENERIC_OPENAI_COMPATIBLE'
  | 'OLLAMA'
  | 'HUGGINGFACE_TEI';

export type EmbeddingBatchPolicy = {
  provider: EmbeddingProfileProvider;
  endpointFamily: EmbeddingEndpointFamily;
  exactModel?: string;
  knownMaxInputs: number;
  adaptive: boolean;
};

const EMBEDDING_BATCH_CAPABILITIES: readonly EmbeddingBatchPolicy[] = [
  {
    provider: 'OPENAI_COMPATIBLE',
    endpointFamily: 'ALIBABA_BAILIAN_COMPATIBLE',
    exactModel: 'qwen3.7-text-embedding',
    knownMaxInputs: BAILIAN_MAX_EMBEDDING_INPUTS,
    adaptive: false,
  },
  {
    provider: 'OPENAI_COMPATIBLE',
    endpointFamily: 'ALIBABA_BAILIAN_COMPATIBLE',
    exactModel: 'qwen3.7-text-embedding-flash',
    knownMaxInputs: BAILIAN_MAX_EMBEDDING_INPUTS,
    adaptive: false,
  },
  {
    provider: 'OPENAI_COMPATIBLE',
    endpointFamily: 'ALIBABA_BAILIAN_COMPATIBLE',
    exactModel: 'text-embedding-v3',
    knownMaxInputs: BAILIAN_LEGACY_MAX_EMBEDDING_INPUTS,
    adaptive: false,
  },
  {
    provider: 'OPENAI_COMPATIBLE',
    endpointFamily: 'ALIBABA_BAILIAN_COMPATIBLE',
    exactModel: 'text-embedding-v4',
    knownMaxInputs: BAILIAN_LEGACY_MAX_EMBEDDING_INPUTS,
    adaptive: false,
  },
];

/** Process-local hint only. Profile/config authority remains in the database. */
const effectiveBatchSizeCache = new Map<string, number>();
const MAX_EFFECTIVE_BATCH_CACHE_ENTRIES = 256;

export type EmbeddingProviderTestErrorCode =
  | 'NETWORK_POLICY_BLOCKED'
  | 'EMBEDDING_PROVIDER_TIMEOUT'
  | 'EMBEDDING_PROVIDER_TEMPORARY_FAILURE'
  | 'EMBEDDING_AUTH_FAILED'
  | 'EMBEDDING_MODEL_UNAVAILABLE'
  | 'EMBEDDING_RATE_LIMITED'
  | 'EMBEDDING_QUOTA_EXHAUSTED'
  | 'EMBEDDING_CONFIGURATION_INVALID'
  | 'INVALID_PROVIDER_RESPONSE'
  | 'PROVIDER_RESPONSE_TOO_LARGE'
  | 'EMBEDDING_DIMENSION_MISMATCH'
  | 'STALE_PROFILE_CONFIGURATION';

const SAFE_ERROR_MESSAGES: Record<EmbeddingProviderTestErrorCode, string> = {
  NETWORK_POLICY_BLOCKED: 'The endpoint is blocked by the platform network policy',
  EMBEDDING_PROVIDER_TIMEOUT: 'The embedding provider connection timed out',
  EMBEDDING_PROVIDER_TEMPORARY_FAILURE: 'The embedding provider is temporarily unavailable',
  EMBEDDING_AUTH_FAILED: 'The embedding provider rejected the configured credential',
  EMBEDDING_MODEL_UNAVAILABLE: 'The configured embedding model is unavailable',
  EMBEDDING_RATE_LIMITED: 'The embedding provider rate limit was reached',
  EMBEDDING_QUOTA_EXHAUSTED: 'The embedding provider quota is exhausted',
  EMBEDDING_CONFIGURATION_INVALID: 'The embedding provider configuration is invalid',
  INVALID_PROVIDER_RESPONSE: 'The embedding provider returned an invalid embedding response',
  PROVIDER_RESPONSE_TOO_LARGE: 'The embedding provider response exceeded the size limit',
  EMBEDDING_DIMENSION_MISMATCH: 'The returned embedding dimensions do not match the profile',
  STALE_PROFILE_CONFIGURATION: 'The embedding profile changed while the test was running',
};

export function getEmbeddingProviderTestErrorMessage(code: EmbeddingProviderTestErrorCode): string {
  return SAFE_ERROR_MESSAGES[code];
}

export function isHardEmbeddingProviderError(code: EmbeddingProviderTestErrorCode): boolean {
  return new Set<EmbeddingProviderTestErrorCode>([
    'NETWORK_POLICY_BLOCKED',
    'EMBEDDING_QUOTA_EXHAUSTED',
    'EMBEDDING_AUTH_FAILED',
    'EMBEDDING_MODEL_UNAVAILABLE',
    'EMBEDDING_CONFIGURATION_INVALID',
    'EMBEDDING_DIMENSION_MISMATCH',
  ]).has(code);
}

export class EmbeddingProviderTestError extends Error {
  constructor(
    public readonly code: EmbeddingProviderTestErrorCode,
    public readonly configuredDimensions?: number,
    public readonly actualDimensions?: number,
    public readonly httpStatus?: number,
    /** Bounded provider identifier for server diagnostics only. */
    public readonly providerCode?: string,
    /** True only for an explicit provider batch/payload boundary response. */
    public readonly batchSizeRejected = false,
    /** Sanitized provider delay; available only for an explicit rate-limit failure. */
    public readonly retryAfterSeconds?: number,
  ) {
    super(getEmbeddingProviderTestErrorMessage(code));
    this.name = 'EmbeddingProviderTestError';
  }
}

export type EmbeddingProbeFetch = (url: string, init: RequestInit) => Promise<Response>;

export type EmbeddingProbeResult = {
  dimensions: number;
  latencyMs: number;
};

const ENDPOINT_PATHS: Record<EmbeddingProfileProvider, string> = {
  OPENAI_COMPATIBLE: 'embeddings',
  OLLAMA: 'api/embed',
  HUGGINGFACE_TEI: 'embed',
};

export function isAlibabaBailianCompatibleBaseUrl(baseUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(normalizeEmbeddingProfileBaseUrl(baseUrl));
  } catch {
    return false;
  }
  const hostname = url.hostname.toLowerCase();
  const pathname = url.pathname.replace(/\/+$/, '');
  return (
    hostname.endsWith('.maas.aliyuncs.com') &&
    (pathname === '/compatible-mode/v1' || pathname.endsWith('/compatible-mode/v1'))
  );
}

function isAlibabaBailianEmbeddingEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (!url.pathname.replace(/\/+$/, '').endsWith('/compatible-mode/v1/embeddings')) {
    return false;
  }
  url.pathname = url.pathname.replace(/\/embeddings\/?$/, '');
  return isAlibabaBailianCompatibleBaseUrl(url.toString());
}

function embeddingEndpointFamily(
  provider: EmbeddingProfileProvider,
  endpoint: string,
): EmbeddingEndpointFamily {
  if (provider === 'OLLAMA') return 'OLLAMA';
  if (provider === 'HUGGINGFACE_TEI') return 'HUGGINGFACE_TEI';
  return isAlibabaBailianEmbeddingEndpoint(endpoint)
    ? 'ALIBABA_BAILIAN_COMPATIBLE'
    : 'GENERIC_OPENAI_COMPATIBLE';
}

export function getEmbeddingBatchPolicy(input: {
  provider: EmbeddingProfileProvider;
  endpoint: string;
  model: string;
}): EmbeddingBatchPolicy {
  const endpointFamily = embeddingEndpointFamily(input.provider, input.endpoint);
  const exactModel = input.model.trim().toLowerCase();
  const known = EMBEDDING_BATCH_CAPABILITIES.find(
    (capability) =>
      capability.provider === input.provider &&
      capability.endpointFamily === endpointFamily &&
      capability.exactModel === exactModel,
  );
  return (
    known ?? {
      provider: input.provider,
      endpointFamily,
      knownMaxInputs: DEFAULT_EMBEDDING_BATCH_SIZE,
      adaptive: input.provider === 'OPENAI_COMPATIBLE',
    }
  );
}

function batchCapabilityCacheKey(options: EmbeddingProviderOptions): string {
  return [
    options.provider,
    embeddingEndpointFamily(options.provider, options.endpoint),
    options.endpoint.replace(/\/+$/, '').toLowerCase(),
    options.model.trim().toLowerCase(),
  ].join('|');
}

function cacheEffectiveBatchSize(key: string, size: number): void {
  if (
    !effectiveBatchSizeCache.has(key) &&
    effectiveBatchSizeCache.size >= MAX_EFFECTIVE_BATCH_CACHE_ENTRIES
  ) {
    const oldest = effectiveBatchSizeCache.keys().next().value as string | undefined;
    if (oldest) effectiveBatchSizeCache.delete(oldest);
  }
  effectiveBatchSizeCache.set(key, size);
}

/** Test-only lifecycle helper; production cache remains process-local and bounded. */
export function clearEmbeddingBatchCapabilityCache(): void {
  effectiveBatchSizeCache.clear();
}

export function getEmbeddingProviderEndpoint(
  provider: EmbeddingProfileProvider,
  baseUrl: string,
): string {
  const endpoint = new URL(baseUrl);
  const basePath = endpoint.pathname.replace(/\/+$/, '');
  endpoint.pathname = `${basePath}/${ENDPOINT_PATHS[provider]}`;
  return endpoint.toString();
}

function requestBody(
  provider: EmbeddingProfileProvider,
  model: string,
  inputs: string[],
  dimensions?: number | null,
): Record<string, string | string[] | number> {
  const input = inputs.length === 1 ? inputs[0] : inputs;
  if (provider === 'HUGGINGFACE_TEI') {
    return { inputs: input };
  }
  if (provider === 'OPENAI_COMPATIBLE') {
    return {
      model,
      input,
      ...(dimensions != null && { dimensions }),
    };
  }
  return { model, input };
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Discard failures must not replace the stable probe error.
  }
}

async function readJsonWithLimit(response: Response, maxBytes: number): Promise<unknown> {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await cancelBody(response);
    throw new EmbeddingProviderTestError('PROVIDER_RESPONSE_TOO_LARGE');
  }
  if (!response.body) {
    throw new EmbeddingProviderTestError('INVALID_PROVIDER_RESPONSE');
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    const buffer = Buffer.from(chunk);
    total += buffer.byteLength;
    if (total > maxBytes) {
      await cancelBody(response);
      throw new EmbeddingProviderTestError('PROVIDER_RESPONSE_TOO_LARGE');
    }
    chunks.push(buffer);
  }

  try {
    return JSON.parse(Buffer.concat(chunks, total).toString('utf8')) as unknown;
  } catch {
    throw new EmbeddingProviderTestError('INVALID_PROVIDER_RESPONSE');
  }
}

function extractVectors(provider: EmbeddingProfileProvider, payload: unknown): unknown {
  if (provider === 'OPENAI_COMPATIBLE') {
    const data = (payload as { data?: Array<{ embedding?: unknown; index?: number }> })?.data;
    if (!Array.isArray(data) || data.some((item) => !item || typeof item !== 'object')) {
      return undefined;
    }
    if (data.some((item) => item.index !== undefined)) {
      const ordered = [...data].sort((a, b) => (a.index ?? -1) - (b.index ?? -1));
      if (ordered.some((item, index) => item.index !== index)) {
        return undefined;
      }
      return ordered.map((item) => item.embedding);
    }
    return data.map((item) => item.embedding);
  }
  if (provider === 'OLLAMA') {
    return (payload as { embeddings?: unknown[] })?.embeddings;
  }
  if (!Array.isArray(payload)) {
    return undefined;
  }
  return Array.isArray(payload[0]) ? payload : [payload];
}

function validateVector(vector: unknown): number {
  if (
    !Array.isArray(vector) ||
    vector.length === 0 ||
    vector.length > EMBEDDING_VECTOR_MAX_DIMENSIONS ||
    vector.some((value) => typeof value !== 'number' || !Number.isFinite(value))
  ) {
    throw new EmbeddingProviderTestError('INVALID_PROVIDER_RESPONSE');
  }
  return vector.length;
}

function safeProviderCode(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const value = payload as {
    code?: unknown;
    type?: unknown;
    error?: { code?: unknown; type?: unknown };
  };
  const candidate = value.code ?? value.error?.code ?? value.error?.type ?? value.type;
  return typeof candidate === 'string' && /^[A-Za-z0-9._:-]{1,120}$/.test(candidate)
    ? candidate
    : undefined;
}

async function readProviderErrorCode(response: Response): Promise<string | undefined> {
  const maxBytes = 64 * 1024;
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await cancelBody(response);
    return undefined;
  }
  if (!response.body) return undefined;
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      const buffer = Buffer.from(chunk);
      total += buffer.byteLength;
      if (total > maxBytes) {
        await cancelBody(response);
        return undefined;
      }
      chunks.push(buffer);
    }
    return safeProviderCode(JSON.parse(Buffer.concat(chunks, total).toString('utf8')));
  } catch {
    return undefined;
  }
}

function httpErrorCode(status: number, providerCode?: string): EmbeddingProviderTestErrorCode {
  if (
    providerCode?.toLowerCase() === 'allocationquota.freetieronly' ||
    providerCode?.toLowerCase() === 'insufficient_quota'
  ) {
    return 'EMBEDDING_QUOTA_EXHAUSTED';
  }
  if (status === 401 || status === 403) {
    return 'EMBEDDING_AUTH_FAILED';
  }
  if (status === 404) {
    return 'EMBEDDING_MODEL_UNAVAILABLE';
  }
  if (status === 429) return 'EMBEDDING_RATE_LIMITED';
  if (status === 408 || status === 504) return 'EMBEDDING_PROVIDER_TIMEOUT';
  if (status === 400 || status === 422) return 'EMBEDDING_CONFIGURATION_INVALID';
  return 'EMBEDDING_PROVIDER_TEMPORARY_FAILURE';
}

function retryAfterSeconds(value: string | null, now: number): number | undefined {
  if (!value?.trim()) return undefined;
  const trimmed = value.trim();
  let seconds = Number.NaN;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    seconds = Number(trimmed);
  } else if (/^[A-Za-z]{3}, /.test(trimmed)) {
    seconds = (Date.parse(trimmed) - now) / 1000;
  }
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.min(Math.ceil(seconds), MAX_EMBEDDING_RETRY_AFTER_SECONDS);
}

const EXPLICIT_BATCH_REJECTION_CODES = new Set([
  'batchsizeexceeded',
  'inputarraytoolarge',
  'invalid_batch_size',
  'payloadtoolarge',
  'requestentitytoolarge',
  'requesttoolarge',
  'too_many_inputs',
  'toomanyinputs',
]);

function isExplicitBatchSizeRejection(status: number, providerCode?: string): boolean {
  return (
    status === 413 ||
    (providerCode !== undefined && EXPLICIT_BATCH_REJECTION_CODES.has(providerCode.toLowerCase()))
  );
}

function endpointPort(endpoint: string): string {
  const url = new URL(endpoint);
  return url.port || (url.protocol === 'https:' ? '443' : '80');
}

export type EmbeddingProviderOptions = {
  provider: EmbeddingProfileProvider;
  endpoint: string;
  model: string;
  dimensions?: number | null;
  credential?: string;
  allowedAddresses?: string[] | null;
  timeoutMs?: number;
  maxResponseBytes?: number;
  fetchFn?: EmbeddingProbeFetch;
  dispatcherFactory?: (allowedAddresses: string[] | null, port: string) => Dispatcher | undefined;
  now?: () => number;
};

export type EmbeddingProviderResult = EmbeddingProbeResult & { vectors: number[][] };

/** Shared secure transport. Profile authority and outbound preflight belong to callers. */
async function requestEmbeddingProviderBatch(
  options: EmbeddingProviderOptions & { inputs: string[] },
): Promise<EmbeddingProviderResult> {
  if (
    !Array.isArray(options.inputs) ||
    options.inputs.length < 1 ||
    options.inputs.length > 64 ||
    options.inputs.some((input) => typeof input !== 'string' || !input.trim())
  ) {
    throw new EmbeddingProviderTestError('INVALID_PROVIDER_RESPONSE');
  }
  const timeoutMs = options.timeoutMs ?? EMBEDDING_PROBE_TIMEOUT_MS;
  const maxResponseBytes = options.maxResponseBytes ?? EMBEDDING_PROBE_MAX_RESPONSE_BYTES;
  const now = options.now ?? Date.now;
  const startedAt = now();
  const controller = new AbortController();
  let timeout: NodeJS.Timeout | undefined;
  const timeoutFailure = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      reject(new EmbeddingProviderTestError('EMBEDDING_PROVIDER_TIMEOUT'));
    }, timeoutMs);
  });

  const dispatcher = options.dispatcherFactory
    ? options.dispatcherFactory(options.allowedAddresses ?? null, endpointPort(options.endpoint))
    : new Agent({
        headersTimeout: timeoutMs,
        bodyTimeout: timeoutMs,
        connect: createSSRFSafeUndiciConnect(
          options.allowedAddresses,
          endpointPort(options.endpoint),
        ),
      });
  const fetchFn = options.fetchFn ?? (undiciFetch as EmbeddingProbeFetch);

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (options.credential !== undefined) {
      headers.Authorization = `Bearer ${options.credential}`;
    }
    const response = await Promise.race([
      fetchFn(options.endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(
          requestBody(options.provider, options.model, options.inputs, options.dimensions),
        ),
        redirect: 'error',
        signal: controller.signal,
        ...(dispatcher && { dispatcher }),
      }),
      timeoutFailure,
    ]);
    if (!response.ok) {
      const providerCode = await readProviderErrorCode(response);
      const code = httpErrorCode(response.status, providerCode);
      throw new EmbeddingProviderTestError(
        code,
        undefined,
        undefined,
        response.status,
        providerCode,
        isExplicitBatchSizeRejection(response.status, providerCode),
        code === 'EMBEDDING_RATE_LIMITED'
          ? retryAfterSeconds(response.headers.get('retry-after'), now())
          : undefined,
      );
    }
    const payload = await Promise.race([
      readJsonWithLimit(response, maxResponseBytes),
      timeoutFailure,
    ]);
    const vectors = extractVectors(options.provider, payload);
    if (!Array.isArray(vectors) || vectors.length !== options.inputs.length) {
      throw new EmbeddingProviderTestError('INVALID_PROVIDER_RESPONSE');
    }
    const dimensions = validateVector(vectors[0]);
    if (vectors.some((vector) => validateVector(vector) !== dimensions)) {
      throw new EmbeddingProviderTestError('INVALID_PROVIDER_RESPONSE');
    }
    if (options.dimensions != null && dimensions !== options.dimensions) {
      throw new EmbeddingProviderTestError(
        'EMBEDDING_DIMENSION_MISMATCH',
        options.dimensions,
        dimensions,
      );
    }
    return { vectors, dimensions, latencyMs: Math.max(0, now() - startedAt) };
  } catch (error) {
    if (error instanceof EmbeddingProviderTestError) {
      throw error;
    }
    if (controller.signal.aborted) {
      throw new EmbeddingProviderTestError('EMBEDDING_PROVIDER_TIMEOUT');
    }
    throw new EmbeddingProviderTestError('EMBEDDING_PROVIDER_TEMPORARY_FAILURE');
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
    if (dispatcher) {
      void dispatcher.destroy();
    }
  }
}

/** Shared secure transport with capability-driven and bounded adaptive batching. */
export async function embedProviderInputs(
  options: EmbeddingProviderOptions & { inputs: string[] },
): Promise<EmbeddingProviderResult> {
  if (
    !Array.isArray(options.inputs) ||
    options.inputs.length < 1 ||
    options.inputs.length > DEFAULT_EMBEDDING_BATCH_SIZE ||
    options.inputs.some((input) => typeof input !== 'string' || !input.trim())
  ) {
    throw new EmbeddingProviderTestError('INVALID_PROVIDER_RESPONSE');
  }

  const policy = getEmbeddingBatchPolicy(options);
  const cacheKey = batchCapabilityCacheKey(options);
  let batchSize = Math.min(
    options.inputs.length,
    effectiveBatchSizeCache.get(cacheKey) ?? policy.knownMaxInputs,
  );
  const vectors: number[][] = [];
  let dimensions: number | undefined;
  let latencyMs = 0;
  let offset = 0;

  while (offset < options.inputs.length) {
    const currentBatch = options.inputs.slice(offset, offset + batchSize);
    try {
      const result = await requestEmbeddingProviderBatch({ ...options, inputs: currentBatch });
      if (dimensions === undefined) {
        dimensions = result.dimensions;
      } else if (dimensions !== result.dimensions) {
        throw new EmbeddingProviderTestError(
          'EMBEDDING_DIMENSION_MISMATCH',
          dimensions,
          result.dimensions,
        );
      }
      vectors.push(...result.vectors);
      latencyMs += result.latencyMs;
      offset += currentBatch.length;
    } catch (error) {
      if (
        policy.adaptive &&
        error instanceof EmbeddingProviderTestError &&
        error.batchSizeRejected &&
        currentBatch.length > MIN_ADAPTIVE_EMBEDDING_BATCH_SIZE
      ) {
        batchSize = Math.max(
          MIN_ADAPTIVE_EMBEDDING_BATCH_SIZE,
          Math.floor(currentBatch.length / 2),
        );
        cacheEffectiveBatchSize(cacheKey, batchSize);
        continue;
      }
      throw error;
    }
  }

  if (dimensions === undefined || vectors.length !== options.inputs.length) {
    throw new EmbeddingProviderTestError('INVALID_PROVIDER_RESPONSE');
  }
  return { vectors, dimensions, latencyMs };
}
