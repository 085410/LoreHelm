import type { TModelServiceSettings } from '../modelSettings';
import type { TModelMetadataMap } from '../modelMetadata';

export const BuiltinModelServiceProviderIds = [
  'alibaba-bailian',
  'zhipu-ai',
  'deepseek',
  'volcengine',
] as const;
export type TBuiltinModelServiceProviderId = (typeof BuiltinModelServiceProviderIds)[number];
export type TModelServiceProviderId = string;
export type TModelServiceProviderType = 'builtin' | 'openai_compatible';
export type TModelServiceConnectionStatus = 'unchecked' | 'connected' | 'error';

const CUSTOM_MODEL_SERVICE_ID_PATTERN = /^custom_[a-f0-9]{24}$/;

export function isCustomModelServiceProviderId(value: string): boolean {
  return CUSTOM_MODEL_SERVICE_ID_PATTERN.test(value);
}

export type TModelService = {
  providerId: TModelServiceProviderId;
  providerType?: TModelServiceProviderType;
  displayName: string;
  enabled: boolean;
  baseURL: string;
  iconURL?: string;
  apiKeyConfigured: boolean;
  maskedApiKey?: string;
  connectionStatus: TModelServiceConnectionStatus;
  lastCheckedAt?: string;
  lastError?: string;
  discoveredModels: string[];
  discoveredModelIcons?: Record<string, string>;
  enabledModels: string[];
  manualModels?: string[];
  modelLabels?: Record<string, string>;
  modelCapabilities?: import('../modelCapabilities').TModelRuntimeCapabilitiesMap;
  modelSettings?: TModelServiceSettings;
  modelMetadata?: TModelMetadataMap;
  createdAt?: string;
  updatedAt?: string;
};

export type TUpdateModelServiceRequest = {
  modelSettings?: TModelServiceSettings;
  enabled: boolean;
  baseURL: string;
  apiKey?: string;
  displayName?: string;
  enabledModels: string[];
};

export type TCreateModelServiceRequest = {
  displayName: string;
  baseURL: string;
  apiKey: string;
  iconURL?: string;
};

export type TAddModelServiceManualModelRequest = {
  modelId: string;
  displayName?: string;
};

export type TModelServiceActionResponse = {
  provider: TModelService;
  models?: string[];
};

export type TModelServiceApiKeyResponse = {
  apiKey: string;
};
