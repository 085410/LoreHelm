export const embeddingProfileProviders = [
  'OPENAI_COMPATIBLE',
  'OLLAMA',
  'HUGGINGFACE_TEI',
] as const;

export type TEmbeddingProfileProvider = (typeof embeddingProfileProviders)[number];
export type TEmbeddingProfileStatus = 'UNVERIFIED' | 'READY' | 'ERROR';
export type TEmbeddingProfileRuntimeHealth = 'UNKNOWN' | 'HEALTHY' | 'DEGRADED' | 'ERROR';

export interface TEmbeddingProfile {
  id: string;
  name: string;
  scope: 'PERSONAL' | 'TENANT_SHARED' | 'PLATFORM_MANAGED';
  provider: TEmbeddingProfileProvider;
  baseUrl: string;
  model: string;
  dimensions: number | null;
  configVersion: number;
  embeddingFingerprint: string;
  status: TEmbeddingProfileStatus;
  hasCredential: boolean;
  lastTestedAt: string | null;
  runtimeHealth?: TEmbeddingProfileRuntimeHealth;
  lastRuntimeErrorCode?: string | null;
  lastRuntimeFailedAt?: string | null;
  lastRuntimeSucceededAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TCreateEmbeddingProfileRequest {
  /** @deprecated Display name is derived from model. */
  name?: string;
  provider: TEmbeddingProfileProvider;
  baseUrl: string;
  model: string;
  dimensions?: number | null;
  credential?: string;
}

export type TUpdateEmbeddingProfileRequest = Partial<
  Pick<TCreateEmbeddingProfileRequest, 'name' | 'provider' | 'baseUrl' | 'model' | 'dimensions'>
> & {
  credential?: string;
  clearCredential?: true;
};

export type TEmbeddingProfileTestErrorCode =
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

export interface TEmbeddingProfileTestSuccess {
  ok: true;
  status: 'READY';
  provider: TEmbeddingProfileProvider;
  model: string;
  dimensions: number;
  latencyMs: number;
  lastTestedAt: string;
  configVersion: number;
  embeddingFingerprint: string;
}

export interface TEmbeddingProfileTestFailure {
  ok: false;
  status: 'ERROR';
  code: TEmbeddingProfileTestErrorCode;
  message: string;
  lastTestedAt?: string;
  configuredDimensions?: number;
  actualDimensions?: number;
}

export type TEmbeddingProfileTestResult =
  | TEmbeddingProfileTestSuccess
  | TEmbeddingProfileTestFailure;

export type TEmbeddingModelDiscoveryErrorCode =
  | 'NETWORK_POLICY_BLOCKED'
  | 'CONNECTION_TIMEOUT'
  | 'CONNECTION_FAILED'
  | 'AUTH_FAILED'
  | 'PROVIDER_HTTP_ERROR'
  | 'INVALID_MODEL_LIST_RESPONSE'
  | 'DISCOVERY_UNSUPPORTED'
  | 'PROVIDER_RESPONSE_TOO_LARGE'
  | 'CREDENTIAL_REQUIRED_FOR_CHANGED_ENDPOINT';

export interface TDiscoverEmbeddingModelsRequest {
  provider: TEmbeddingProfileProvider;
  baseUrl: string;
  credential?: string;
  profileId?: string;
}

export interface TDiscoveredEmbeddingModel {
  id: string;
  label: string;
}

export interface TDiscoverEmbeddingModelsResponse {
  models: TDiscoveredEmbeddingModel[];
  discoveryType: 'BAILIAN' | 'OPENAI_COMPATIBLE' | 'OLLAMA' | 'HUGGINGFACE_TEI';
  truncated?: true;
}

export interface TEmbeddingModelDiscoveryFailure {
  code: TEmbeddingModelDiscoveryErrorCode;
  message: string;
}
