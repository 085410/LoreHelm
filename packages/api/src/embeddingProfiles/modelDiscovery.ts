import type { EmbeddingProfileOutboundPolicy } from './testService';
import { Agent, fetch as undiciFetch } from 'undici';
import type { Dispatcher, RequestInit, Response } from 'undici';
import { decryptV2, normalizeEmbeddingProfileBaseUrl } from '@lorehelm/data-schemas';
import type {
  EmbeddingProfileMethods,
  EmbeddingProfileOwnerScope,
  EmbeddingProfileProvider,
} from '@lorehelm/data-schemas';
import { createSSRFSafeUndiciConnect } from '~/auth';
import { evaluateOutboundTarget } from '~/network/outboundPolicy';
import {
  EMBEDDING_PROBE_MAX_RESPONSE_BYTES,
  EMBEDDING_PROBE_TIMEOUT_MS,
  isAlibabaBailianCompatibleBaseUrl,
} from './providerProbe';

export { isAlibabaBailianCompatibleBaseUrl } from './providerProbe';

export type EmbeddingModelDiscoveryErrorCode =
  | 'NETWORK_POLICY_BLOCKED'
  | 'CONNECTION_TIMEOUT'
  | 'CONNECTION_FAILED'
  | 'AUTH_FAILED'
  | 'PROVIDER_HTTP_ERROR'
  | 'INVALID_MODEL_LIST_RESPONSE'
  | 'DISCOVERY_UNSUPPORTED'
  | 'PROVIDER_RESPONSE_TOO_LARGE'
  | 'CREDENTIAL_REQUIRED_FOR_CHANGED_ENDPOINT';

const SAFE_DISCOVERY_MESSAGES: Record<EmbeddingModelDiscoveryErrorCode, string> = {
  NETWORK_POLICY_BLOCKED: 'The endpoint is blocked by the platform network policy',
  CONNECTION_TIMEOUT: 'The embedding provider connection timed out',
  CONNECTION_FAILED: 'The embedding provider could not be reached',
  AUTH_FAILED: 'The embedding provider rejected the configured credential',
  PROVIDER_HTTP_ERROR: 'The embedding provider returned an HTTP error',
  INVALID_MODEL_LIST_RESPONSE: 'The embedding provider returned an invalid model list',
  DISCOVERY_UNSUPPORTED: 'The embedding provider does not support model discovery',
  PROVIDER_RESPONSE_TOO_LARGE: 'The embedding provider response exceeded the size limit',
  CREDENTIAL_REQUIRED_FOR_CHANGED_ENDPOINT:
    'A new credential is required after changing the provider endpoint',
};

export function getEmbeddingModelDiscoveryErrorMessage(
  code: EmbeddingModelDiscoveryErrorCode,
): string {
  return SAFE_DISCOVERY_MESSAGES[code];
}

export class EmbeddingModelDiscoveryError extends Error {
  constructor(public readonly code: EmbeddingModelDiscoveryErrorCode) {
    super(getEmbeddingModelDiscoveryErrorMessage(code));
    this.name = 'EmbeddingModelDiscoveryError';
  }
}

export type DiscoveredEmbeddingModel = {
  id: string;
  label: string;
};

export type EmbeddingModelDiscoveryType =
  | 'BAILIAN'
  | 'OPENAI_COMPATIBLE'
  | 'OLLAMA'
  | 'HUGGINGFACE_TEI';

export type EmbeddingModelDiscoverySuccess = {
  models: DiscoveredEmbeddingModel[];
  discoveryType: EmbeddingModelDiscoveryType;
  truncated?: true;
};

export type EmbeddingModelDiscoveryFailure = {
  code: EmbeddingModelDiscoveryErrorCode;
  message: string;
};

export type EmbeddingModelDiscoveryOutcome = {
  httpStatus: number;
  result: EmbeddingModelDiscoverySuccess | EmbeddingModelDiscoveryFailure;
};

export type DiscoverEmbeddingModelsInput = {
  provider: EmbeddingProfileProvider;
  baseUrl: string;
  credential?: string;
  profileId?: string;
};

export type EmbeddingModelDiscoveryTarget = {
  url: string;
  discoveryType: EmbeddingModelDiscoveryType;
};

export type EmbeddingModelDiscoveryFetch = (url: string, init: RequestInit) => Promise<Response>;

export type EmbeddingModelDiscoveryPrincipal = EmbeddingProfileOwnerScope & {
  role?: string;
};

export type EmbeddingModelDiscoveryService = {
  discoverModels: (
    principal: EmbeddingModelDiscoveryPrincipal,
    input: DiscoverEmbeddingModelsInput,
  ) => Promise<EmbeddingModelDiscoveryOutcome | null>;
};

type DiscoveryMethods = Pick<EmbeddingProfileMethods, 'getEmbeddingProfileForTest'>;

export type EmbeddingModelDiscoveryServiceDependencies = DiscoveryMethods & {
  resolveOutboundPolicy: (
    principal: EmbeddingModelDiscoveryPrincipal,
  ) => Promise<EmbeddingProfileOutboundPolicy>;
  evaluateTarget?: typeof evaluateOutboundTarget;
  decryptCredential?: typeof decryptV2;
  discoverProviderModels?: typeof discoverEmbeddingProviderModels;
};

function appendEndpointPath(baseUrl: string, path: string): string {
  const endpoint = new URL(baseUrl);
  const basePath = endpoint.pathname.replace(/\/+$/, '');
  endpoint.pathname = `${basePath}/${path}`;
  return endpoint.toString();
}

export function getEmbeddingModelDiscoveryTarget(
  provider: EmbeddingProfileProvider,
  baseUrl: string,
): EmbeddingModelDiscoveryTarget {
  const normalizedBaseUrl = normalizeEmbeddingProfileBaseUrl(baseUrl);
  if (provider === 'OPENAI_COMPATIBLE' && isAlibabaBailianCompatibleBaseUrl(normalizedBaseUrl)) {
    const endpoint = new URL(normalizedBaseUrl);
    endpoint.pathname = '/api/v1/models';
    endpoint.searchParams.set('capabilities', 'TR');
    endpoint.searchParams.set('page_no', '1');
    endpoint.searchParams.set('page_size', '100');
    return { url: endpoint.toString(), discoveryType: 'BAILIAN' };
  }
  if (provider === 'OPENAI_COMPATIBLE') {
    return {
      url: appendEndpointPath(normalizedBaseUrl, 'models'),
      discoveryType: 'OPENAI_COMPATIBLE',
    };
  }
  if (provider === 'OLLAMA') {
    return {
      url: appendEndpointPath(normalizedBaseUrl, 'api/tags'),
      discoveryType: 'OLLAMA',
    };
  }
  return {
    url: appendEndpointPath(normalizedBaseUrl, 'info'),
    discoveryType: 'HUGGINGFACE_TEI',
  };
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Discard failures must not replace a stable discovery error.
  }
}

async function readJsonWithLimit(response: Response, maxBytes: number): Promise<unknown> {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await cancelBody(response);
    throw new EmbeddingModelDiscoveryError('PROVIDER_RESPONSE_TOO_LARGE');
  }
  if (!response.body) {
    throw new EmbeddingModelDiscoveryError('INVALID_MODEL_LIST_RESPONSE');
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    const buffer = Buffer.from(chunk);
    total += buffer.byteLength;
    if (total > maxBytes) {
      await cancelBody(response);
      throw new EmbeddingModelDiscoveryError('PROVIDER_RESPONSE_TOO_LARGE');
    }
    chunks.push(buffer);
  }

  try {
    return JSON.parse(Buffer.concat(chunks, total).toString('utf8')) as unknown;
  } catch {
    throw new EmbeddingModelDiscoveryError('INVALID_MODEL_LIST_RESPONSE');
  }
}

function cleanString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const cleaned = value.trim();
  return cleaned || null;
}

export function isBailianSynchronousEmbeddingModel(model: {
  model?: unknown;
  capabilities?: unknown;
}): boolean {
  const id = cleanString(model.model);
  if (!id) {
    return false;
  }
  if (
    model.capabilities !== undefined &&
    (!Array.isArray(model.capabilities) || !model.capabilities.includes('TR'))
  ) {
    return false;
  }

  const normalizedId = id.toLowerCase();
  return (
    normalizedId.includes('embedding') &&
    !normalizedId.includes('rerank') &&
    !normalizedId.includes('re-rank') &&
    !normalizedId.includes('async')
  );
}

function uniqueModels(models: DiscoveredEmbeddingModel[]): DiscoveredEmbeddingModel[] {
  const seen = new Set<string>();
  return models.filter(({ id }) => {
    if (seen.has(id)) {
      return false;
    }
    seen.add(id);
    return true;
  });
}

function parseBailianModels(payload: unknown): EmbeddingModelDiscoverySuccess {
  const response = payload as {
    success?: unknown;
    output?: { models?: unknown; total?: unknown };
  };
  if (response?.success !== true || !Array.isArray(response.output?.models)) {
    throw new EmbeddingModelDiscoveryError('INVALID_MODEL_LIST_RESPONSE');
  }
  const models = uniqueModels(
    response.output.models.flatMap((item) => {
      const candidate = item as { model?: unknown; name?: unknown; capabilities?: unknown };
      if (!isBailianSynchronousEmbeddingModel(candidate)) {
        return [];
      }
      const id = cleanString(candidate?.model);
      // The compatibility predicate guarantees a non-empty model ID.
      if (!id) {
        return [];
      }
      return [{ id, label: cleanString(candidate.name) ?? id }];
    }),
  );
  const total = response.output.total;
  return {
    models,
    discoveryType: 'BAILIAN',
    ...(typeof total === 'number' && total > response.output.models.length && { truncated: true }),
  };
}

function parseOpenAICompatibleModels(payload: unknown): EmbeddingModelDiscoverySuccess {
  const data = (payload as { data?: unknown })?.data;
  if (!Array.isArray(data)) {
    throw new EmbeddingModelDiscoveryError('INVALID_MODEL_LIST_RESPONSE');
  }
  return {
    models: uniqueModels(
      data.flatMap((item) => {
        const id = cleanString((item as { id?: unknown })?.id);
        return id ? [{ id, label: id }] : [];
      }),
    ),
    discoveryType: 'OPENAI_COMPATIBLE',
  };
}

function parseOllamaModels(payload: unknown): EmbeddingModelDiscoverySuccess {
  const data = (payload as { models?: unknown })?.models;
  if (!Array.isArray(data)) {
    throw new EmbeddingModelDiscoveryError('INVALID_MODEL_LIST_RESPONSE');
  }
  return {
    models: uniqueModels(
      data.flatMap((item) => {
        const candidate = item as { name?: unknown; model?: unknown };
        const id = cleanString(candidate?.name) ?? cleanString(candidate?.model);
        return id ? [{ id, label: id }] : [];
      }),
    ),
    discoveryType: 'OLLAMA',
  };
}

function parseTEIModel(payload: unknown): EmbeddingModelDiscoverySuccess {
  const id = cleanString((payload as { model_id?: unknown })?.model_id);
  if (!id) {
    throw new EmbeddingModelDiscoveryError('DISCOVERY_UNSUPPORTED');
  }
  return {
    models: [{ id, label: id }],
    discoveryType: 'HUGGINGFACE_TEI',
  };
}

function parseDiscoveryResponse(
  type: EmbeddingModelDiscoveryType,
  payload: unknown,
): EmbeddingModelDiscoverySuccess {
  if (type === 'BAILIAN') {
    return parseBailianModels(payload);
  }
  if (type === 'OPENAI_COMPATIBLE') {
    return parseOpenAICompatibleModels(payload);
  }
  if (type === 'OLLAMA') {
    return parseOllamaModels(payload);
  }
  return parseTEIModel(payload);
}

function endpointPort(endpoint: string): string {
  const url = new URL(endpoint);
  return url.port || (url.protocol === 'https:' ? '443' : '80');
}

export async function discoverEmbeddingProviderModels(options: {
  target: EmbeddingModelDiscoveryTarget;
  credential?: string;
  allowedAddresses?: string[] | null;
  timeoutMs?: number;
  maxResponseBytes?: number;
  fetchFn?: EmbeddingModelDiscoveryFetch;
  dispatcherFactory?: (allowedAddresses: string[] | null, port: string) => Dispatcher | undefined;
}): Promise<EmbeddingModelDiscoverySuccess> {
  const timeoutMs = options.timeoutMs ?? EMBEDDING_PROBE_TIMEOUT_MS;
  const maxResponseBytes = options.maxResponseBytes ?? EMBEDDING_PROBE_MAX_RESPONSE_BYTES;
  const controller = new AbortController();
  let timeout: NodeJS.Timeout | undefined;
  const timeoutFailure = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      reject(new EmbeddingModelDiscoveryError('CONNECTION_TIMEOUT'));
    }, timeoutMs);
  });
  const port = endpointPort(options.target.url);
  const dispatcher = options.dispatcherFactory
    ? options.dispatcherFactory(options.allowedAddresses ?? null, port)
    : new Agent({
        headersTimeout: timeoutMs,
        bodyTimeout: timeoutMs,
        connect: createSSRFSafeUndiciConnect(options.allowedAddresses, port),
      });
  const fetchFn = options.fetchFn ?? (undiciFetch as EmbeddingModelDiscoveryFetch);

  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    if (options.credential !== undefined) {
      headers.Authorization = `Bearer ${options.credential}`;
    }
    const response = await Promise.race([
      fetchFn(options.target.url, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: controller.signal,
        ...(dispatcher && { dispatcher }),
      }),
      timeoutFailure,
    ]);
    if (!response.ok) {
      await cancelBody(response);
      if (response.status === 401 || response.status === 403) {
        throw new EmbeddingModelDiscoveryError('AUTH_FAILED');
      }
      if (response.status === 404) {
        throw new EmbeddingModelDiscoveryError('DISCOVERY_UNSUPPORTED');
      }
      throw new EmbeddingModelDiscoveryError('PROVIDER_HTTP_ERROR');
    }
    const payload = await Promise.race([
      readJsonWithLimit(response, maxResponseBytes),
      timeoutFailure,
    ]);
    return parseDiscoveryResponse(options.target.discoveryType, payload);
  } catch (error) {
    if (error instanceof EmbeddingModelDiscoveryError) {
      throw error;
    }
    if (controller.signal.aborted) {
      throw new EmbeddingModelDiscoveryError('CONNECTION_TIMEOUT');
    }
    throw new EmbeddingModelDiscoveryError('CONNECTION_FAILED');
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
    if (dispatcher) {
      void dispatcher.destroy();
    }
  }
}

function failureOutcome(code: EmbeddingModelDiscoveryErrorCode): EmbeddingModelDiscoveryOutcome {
  let httpStatus = 422;
  if (code === 'NETWORK_POLICY_BLOCKED') {
    httpStatus = 403;
  } else if (code === 'CREDENTIAL_REQUIRED_FOR_CHANGED_ENDPOINT') {
    httpStatus = 400;
  }
  return {
    httpStatus,
    result: { code, message: getEmbeddingModelDiscoveryErrorMessage(code) },
  };
}

export function createEmbeddingModelDiscoveryService(
  deps: EmbeddingModelDiscoveryServiceDependencies,
): EmbeddingModelDiscoveryService {
  const evaluateTarget = deps.evaluateTarget ?? evaluateOutboundTarget;
  const decryptCredential = deps.decryptCredential ?? decryptV2;
  const discoverProviderModels = deps.discoverProviderModels ?? discoverEmbeddingProviderModels;

  async function discoverModels(
    principal: EmbeddingModelDiscoveryPrincipal,
    input: DiscoverEmbeddingModelsInput,
  ): Promise<EmbeddingModelDiscoveryOutcome | null> {
    const normalizedBaseUrl = normalizeEmbeddingProfileBaseUrl(input.baseUrl);
    let savedCredentialEncrypted: string | undefined;

    if (input.profileId) {
      const stored = await deps.getEmbeddingProfileForTest(principal, input.profileId);
      if (!stored) {
        return null;
      }
      const endpointUnchanged =
        stored.provider === input.provider && stored.baseUrl === normalizedBaseUrl;
      if (
        !endpointUnchanged &&
        input.credential === undefined &&
        stored.credentialEncrypted !== undefined
      ) {
        return failureOutcome('CREDENTIAL_REQUIRED_FOR_CHANGED_ENDPOINT');
      }
      if (endpointUnchanged && input.credential === undefined) {
        savedCredentialEncrypted = stored.credentialEncrypted;
      }
    }

    const target = getEmbeddingModelDiscoveryTarget(input.provider, normalizedBaseUrl);
    let allowedAddresses: string[];
    try {
      const outboundPolicy = await deps.resolveOutboundPolicy(principal);
      allowedAddresses = outboundPolicy.allowedAddresses ?? [];
      await evaluateTarget({
        url: target.url,
        endpointName: 'Embedding model discovery',
        allowedDomains: outboundPolicy.allowedDomains,
        dynamicAllowedAddresses: allowedAddresses,
      });
    } catch {
      return failureOutcome('NETWORK_POLICY_BLOCKED');
    }

    let credential = input.credential;
    if (credential === undefined && savedCredentialEncrypted) {
      try {
        credential = await decryptCredential(savedCredentialEncrypted);
      } catch {
        return failureOutcome('CONNECTION_FAILED');
      }
    }

    try {
      return {
        httpStatus: 200,
        result: await discoverProviderModels({
          target,
          credential,
          allowedAddresses,
        }),
      };
    } catch (error) {
      const code = error instanceof EmbeddingModelDiscoveryError ? error.code : 'CONNECTION_FAILED';
      return failureOutcome(code);
    }
  }

  return { discoverModels };
}
