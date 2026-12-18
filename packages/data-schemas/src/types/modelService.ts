import type { Document, Types } from 'mongoose';
import type { TModelServiceSettings, TModelMetadataMap } from '@lorehelm/data-provider';
import { BuiltinModelServiceProviderIds } from '@lorehelm/data-provider';

export const ModelServiceProviderIds: typeof BuiltinModelServiceProviderIds =
  BuiltinModelServiceProviderIds;
export type BuiltinModelServiceProviderId = (typeof ModelServiceProviderIds)[number];
export type ModelServiceProviderId = BuiltinModelServiceProviderId | string;

export const ModelServiceProviderTypes = ['builtin', 'openai_compatible'] as const;
export type ModelServiceProviderType = (typeof ModelServiceProviderTypes)[number];

export const CUSTOM_MODEL_SERVICE_ID_PREFIX = 'custom_';
export const CUSTOM_MODEL_SERVICE_ID_PATTERN: RegExp = /^custom_[a-f0-9]{24}$/;

export type ModelServiceConnectionStatus = 'unchecked' | 'connected' | 'error';

export interface IModelService {
  _id?: Types.ObjectId;
  tenantId: string;
  userId: Types.ObjectId;
  providerId: ModelServiceProviderId;
  providerType: ModelServiceProviderType;
  displayName: string;
  enabled: boolean;
  baseURL: string;
  iconURL?: string;
  encryptedApiKey?: string;
  apiKeyHash?: string;
  connectionStatus: ModelServiceConnectionStatus;
  lastCheckedAt?: Date;
  lastError?: string;
  discoveredModels: string[];
  /** Optional, provider-supplied image URLs keyed by discovered model ID. */
  discoveredModelIcons?: Record<string, string>;
  enabledModels: string[];
  manualModels: string[];
  modelLabels?: Record<string, string>;
  modelSettings?: TModelServiceSettings;
  modelMetadata?: TModelMetadataMap;
  createdBy?: Types.ObjectId;
  updatedBy?: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
}

export type ModelServiceOwnerScope = {
  tenantId: string;
  userId: string | Types.ObjectId;
};

export type ModelServiceCredentialBinding = {
  modelServiceId: Types.ObjectId;
  modelCredentialOwnerUserId: Types.ObjectId;
  modelCredentialOwnerTenantId: string;
};

export interface IModelServiceDocument
  extends Omit<IModelService, '_id'>,
    Document<Types.ObjectId> {}
