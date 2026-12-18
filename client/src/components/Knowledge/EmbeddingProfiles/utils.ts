import type {
  TEmbeddingModelDiscoveryErrorCode,
  TEmbeddingModelDiscoveryFailure,
  TEmbeddingProfileProvider,
  TEmbeddingProfileStatus,
  TEmbeddingProfileTestErrorCode,
  TEmbeddingProfileTestFailure,
} from '@lorehelm/data-provider';
import type { TranslationKeys } from '~/hooks';

export function isEmbeddingBaseUrlValid(value: string): boolean {
  if (!value.trim() || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export const providerOptions: Array<{
  value: TEmbeddingProfileProvider;
  label: string;
  descriptionKey: TranslationKeys;
  baseUrlPlaceholder: string;
  modelPlaceholder: string;
  credentialLabelKey: TranslationKeys;
}> = [
  {
    value: 'OPENAI_COMPATIBLE',
    label: 'OpenAI Compatible',
    descriptionKey: 'com_ui_embedding_provider_openai_help',
    baseUrlPlaceholder: 'https://example.com/v1',
    modelPlaceholder: 'text-embedding-model',
    credentialLabelKey: 'com_ui_embedding_api_key_optional',
  },
  {
    value: 'OLLAMA',
    label: 'Ollama',
    descriptionKey: 'com_ui_embedding_provider_ollama_help',
    baseUrlPlaceholder: 'http://localhost:11434',
    modelPlaceholder: 'nomic-embed-text',
    credentialLabelKey: 'com_ui_embedding_credential_optional',
  },
  {
    value: 'HUGGINGFACE_TEI',
    label: 'HuggingFace TEI',
    descriptionKey: 'com_ui_embedding_provider_tei_help',
    baseUrlPlaceholder: 'http://embedding.internal:8080',
    modelPlaceholder: 'BAAI/bge-m3',
    credentialLabelKey: 'com_ui_embedding_token_optional',
  },
];

export const embeddingStatusKeys: Record<TEmbeddingProfileStatus, TranslationKeys> = {
  UNVERIFIED: 'com_ui_embedding_status_unverified',
  READY: 'com_ui_embedding_status_ready',
  ERROR: 'com_ui_embedding_status_error',
};

export const embeddingTestErrorKeys: Record<TEmbeddingProfileTestErrorCode, TranslationKeys> = {
  NETWORK_POLICY_BLOCKED: 'com_ui_embedding_error_network_policy',
  EMBEDDING_PROVIDER_TIMEOUT: 'com_ui_embedding_error_timeout',
  EMBEDDING_PROVIDER_TEMPORARY_FAILURE: 'com_ui_embedding_error_temporary',
  EMBEDDING_AUTH_FAILED: 'com_ui_embedding_error_auth',
  EMBEDDING_MODEL_UNAVAILABLE: 'com_ui_embedding_error_model_not_found',
  EMBEDDING_RATE_LIMITED: 'com_ui_embedding_error_rate_limited',
  EMBEDDING_QUOTA_EXHAUSTED: 'com_ui_embedding_error_quota_exhausted',
  EMBEDDING_CONFIGURATION_INVALID: 'com_ui_embedding_error_configuration',
  INVALID_PROVIDER_RESPONSE: 'com_ui_embedding_error_invalid_response',
  PROVIDER_RESPONSE_TOO_LARGE: 'com_ui_embedding_error_response_too_large',
  EMBEDDING_DIMENSION_MISMATCH: 'com_ui_embedding_error_dimension_mismatch',
  STALE_PROFILE_CONFIGURATION: 'com_ui_embedding_error_stale',
};

export const embeddingDiscoveryErrorKeys: Record<
  TEmbeddingModelDiscoveryErrorCode,
  TranslationKeys
> = {
  NETWORK_POLICY_BLOCKED: 'com_ui_embedding_error_network_policy',
  CONNECTION_TIMEOUT: 'com_ui_embedding_error_timeout',
  CONNECTION_FAILED: 'com_ui_embedding_error_connection',
  AUTH_FAILED: 'com_ui_embedding_error_auth',
  PROVIDER_HTTP_ERROR: 'com_ui_embedding_error_provider_http',
  INVALID_MODEL_LIST_RESPONSE: 'com_ui_embedding_discovery_invalid_response',
  DISCOVERY_UNSUPPORTED: 'com_ui_embedding_discovery_unsupported',
  PROVIDER_RESPONSE_TOO_LARGE: 'com_ui_embedding_error_response_too_large',
  CREDENTIAL_REQUIRED_FOR_CHANGED_ENDPOINT: 'com_ui_embedding_discovery_credential_changed',
};

const embeddingTestErrorCodes = new Set<TEmbeddingProfileTestErrorCode>(
  Object.keys(embeddingTestErrorKeys) as TEmbeddingProfileTestErrorCode[],
);

const embeddingDiscoveryErrorCodes = new Set<TEmbeddingModelDiscoveryErrorCode>(
  Object.keys(embeddingDiscoveryErrorKeys) as TEmbeddingModelDiscoveryErrorCode[],
);

export function getProviderOption(provider: TEmbeddingProfileProvider) {
  return providerOptions.find(({ value }) => value === provider) ?? providerOptions[0];
}

export function getEmbeddingTestFailure(error: unknown): TEmbeddingProfileTestFailure | null {
  const data = (error as { response?: { data?: Partial<TEmbeddingProfileTestFailure> } }).response
    ?.data;
  if (
    data?.ok !== false ||
    data.status !== 'ERROR' ||
    !data.code ||
    !embeddingTestErrorCodes.has(data.code)
  ) {
    return null;
  }
  return data as TEmbeddingProfileTestFailure;
}

export function getEmbeddingModelDiscoveryFailure(
  error: unknown,
): TEmbeddingModelDiscoveryFailure | null {
  const data = (error as { response?: { data?: Partial<TEmbeddingModelDiscoveryFailure> } })
    .response?.data;
  if (!data?.code || !embeddingDiscoveryErrorCodes.has(data.code)) {
    return null;
  }
  return data as TEmbeddingModelDiscoveryFailure;
}

export function isNotFoundError(error: unknown): boolean {
  return (error as { response?: { status?: number } }).response?.status === 404;
}

export function isEmbeddingProfileInUseError(error: unknown): boolean {
  return (
    (
      error as {
        response?: { data?: { code?: string } };
      }
    ).response?.data?.code === 'EMBEDDING_PROFILE_IN_USE'
  );
}

export function getEmbeddingProfileValidationFields(error: unknown): string[] | null {
  const response = (
    error as {
      response?: { status?: number; data?: { issues?: Array<{ field?: unknown }> } };
    }
  ).response;
  if (response?.status !== 400) {
    return null;
  }
  if (!Array.isArray(response.data?.issues)) {
    return [];
  }
  return response.data.issues.flatMap(({ field }) =>
    typeof field === 'string' && field ? [field] : [],
  );
}
