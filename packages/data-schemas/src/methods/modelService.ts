import crypto from 'crypto';
import { modelMetadataSchema, clearModelServiceCompatibility } from '@lorehelm/data-provider';
import type { TModelServiceSettings, TModelMetadataMap } from '@lorehelm/data-provider';
import { Model } from 'mongoose';
import type { Types } from 'mongoose';
import type {
  IModelService,
  IModelServiceDocument,
  ModelServiceOwnerScope,
  ModelServiceConnectionStatus,
  ModelServiceProviderId,
  ModelServiceProviderType,
} from '~/types/modelService';
import { CUSTOM_MODEL_SERVICE_ID_PATTERN } from '~/types/modelService';
import { decryptV2, encryptV2 } from '~/crypto';
import { runAsSystem } from '~/config/tenantContext';

export type ModelServiceSummary = Omit<
  IModelService,
  '_id' | 'tenantId' | 'userId' | 'encryptedApiKey' | 'apiKeyHash' | 'createdBy' | 'updatedBy'
> & {
  modelCapabilities?: import('@lorehelm/data-provider').TModelRuntimeCapabilitiesMap;
  apiKeyConfigured: boolean;
  maskedApiKey?: string;
};

export type ModelServiceRuntimeConfig = Pick<
  IModelService,
  | '_id'
  | 'tenantId'
  | 'userId'
  | 'providerId'
  | 'displayName'
  | 'enabled'
  | 'baseURL'
  | 'connectionStatus'
  | 'discoveredModels'
  | 'enabledModels'
  | 'modelSettings'
  | 'modelMetadata'
  | 'apiKeyHash'
> & {
  providerType?: ModelServiceProviderType;
  manualModels?: string[];
  iconURL?: string;
  apiKey?: string;
};

export type UpsertModelServiceInput = {
  modelSettings?: TModelServiceSettings;
  scope: ModelServiceOwnerScope;
  providerId: ModelServiceProviderId;
  providerType?: ModelServiceProviderType;
  displayName: string;
  baseURL: string;
  enabled: boolean;
  apiKey?: string;
  enabledModels?: string[];
  updatedBy?: Types.ObjectId;
  resetConnection?: boolean;
};

export type CreateCustomModelServiceInput = {
  scope: ModelServiceOwnerScope;
  providerId: ModelServiceProviderId;
  displayName: string;
  baseURL: string;
  apiKey: string;
  iconURL?: string;
  createdBy?: Types.ObjectId;
};

export type AddManualModelServiceModelInput = {
  scope: ModelServiceOwnerScope;
  providerId: ModelServiceProviderId;
  modelId: string;
  displayName?: string;
};

export type UpdateModelServiceDiscoveryInput = {
  expectedBaseURL?: string;
  expectedApiKeyHash?: string | null;
  modelMetadata?: TModelMetadataMap;
  scope: ModelServiceOwnerScope;
  providerId: ModelServiceProviderId;
  connectionStatus: ModelServiceConnectionStatus;
  discoveredModels?: string[];
  discoveredModelIcons?: Record<string, string>;
  lastError?: string;
};

export type ModelServiceMethods = {
  listModelServices: (scope: ModelServiceOwnerScope) => Promise<ModelServiceSummary[]>;
  getModelServiceRuntimeConfig: (
    scope: ModelServiceOwnerScope,
    providerId: ModelServiceProviderId,
  ) => Promise<ModelServiceRuntimeConfig | null>;
  getModelServiceRuntimeConfigById: (input: {
    modelServiceId: string | Types.ObjectId;
    ownerUserId: string | Types.ObjectId;
    ownerTenantId: string;
  }) => Promise<ModelServiceRuntimeConfig | null>;
  listModelServiceRuntimeConfigs: (
    scope: ModelServiceOwnerScope,
  ) => Promise<ModelServiceRuntimeConfig[]>;
  upsertModelService: (input: UpsertModelServiceInput) => Promise<ModelServiceSummary>;
  createCustomModelService: (input: CreateCustomModelServiceInput) => Promise<ModelServiceSummary>;
  deleteModelService: (input: {
    scope: ModelServiceOwnerScope;
    providerId: ModelServiceProviderId;
  }) => Promise<boolean>;
  addManualModelServiceModel: (
    input: AddManualModelServiceModelInput,
  ) => Promise<ModelServiceSummary | null>;
  updateModelServiceDiscovery: (
    input: UpdateModelServiceDiscoveryInput,
  ) => Promise<ModelServiceSummary | null>;
};

const maskApiKey = (configured: boolean): string | undefined =>
  configured ? '********' : undefined;

function isCustomProviderId(providerId: string): boolean {
  return CUSTOM_MODEL_SERVICE_ID_PATTERN.test(providerId);
}

function resolveProviderType(
  providerId: string,
  providerType?: ModelServiceProviderType,
): ModelServiceProviderType {
  if (providerType) {
    return providerType;
  }
  return isCustomProviderId(providerId) ? 'openai_compatible' : 'builtin';
}

function toRuntimeConfig(row: IModelService, apiKey?: string): ModelServiceRuntimeConfig {
  return {
    _id: row._id,
    tenantId: row.tenantId,
    userId: row.userId,
    providerId: row.providerId,
    providerType: resolveProviderType(row.providerId, row.providerType),
    displayName: row.displayName,
    enabled: row.enabled,
    baseURL: row.baseURL,
    connectionStatus: row.connectionStatus,
    discoveredModels: normalizeModels(row.discoveredModels),
    enabledModels: normalizeModels(row.enabledModels),
    manualModels: normalizeModels(row.manualModels),
    iconURL: normalizeProviderIcon(row.iconURL),
    modelSettings: row.modelSettings,
    modelMetadata: normalizeMetadata(row.modelMetadata, [
      ...(row.discoveredModels ?? []),
      ...(row.manualModels ?? []),
    ]),
    apiKey,
    apiKeyHash: row.apiKeyHash,
  };
}

function summarize(row: IModelService): ModelServiceSummary {
  const configured = Boolean(row.encryptedApiKey);
  const availableModels = [
    ...normalizeModels(row.discoveredModels),
    ...normalizeModels(row.manualModels),
  ];
  const {
    _id: _id,
    tenantId: _tenantId,
    userId: _userId,
    encryptedApiKey: _encryptedApiKey,
    apiKeyHash: _apiKeyHash,
    createdBy: _createdBy,
    updatedBy: _updatedBy,
    discoveredModels,
    discoveredModelIcons,
    enabledModels,
    manualModels,
    modelLabels,
    modelMetadata,
    providerType,
    ...safe
  } = row;
  return {
    ...safe,
    providerType: resolveProviderType(row.providerId, providerType),
    discoveredModels: normalizeModels(discoveredModels),
    discoveredModelIcons: normalizeModelIcons(discoveredModelIcons, availableModels),
    enabledModels: normalizeModels(enabledModels),
    manualModels: normalizeModels(manualModels),
    modelLabels: normalizeModelLabels(modelLabels, availableModels),
    modelMetadata: normalizeMetadata(modelMetadata, availableModels),
    iconURL: normalizeProviderIcon(row.iconURL),
    apiKeyConfigured: configured,
    maskedApiKey: maskApiKey(configured),
  };
}

function normalizeModels(models: string[] | undefined): string[] {
  return [...new Set((models ?? []).map((model) => model.trim()).filter(Boolean))].sort();
}

function normalizeMetadata(
  metadata: TModelMetadataMap | undefined,
  models: string[],
): TModelMetadataMap {
  return Object.fromEntries(
    models.flatMap((model) => {
      if (['__proto__', 'prototype', 'constructor'].includes(model)) return [];
      const parsed = modelMetadataSchema.safeParse(metadata?.[model]);
      return parsed.success ? [[model, parsed.data]] : [];
    }),
  );
}

function isSafeModelIconUrl(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }

  try {
    const url = new URL(value);
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      !url.hostname ||
      url.username ||
      url.password
    ) {
      return false;
    }

    return ![...url.searchParams.keys()].some((key) =>
      /(api[-_]?key|token|secret|authorization|auth)/i.test(key),
    );
  } catch {
    return false;
  }
}

const MAX_PROVIDER_ICON_CHARS = 120000;
const PROVIDER_ICON_DATA_URL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/;

export function normalizeProviderIcon(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const icon = value.trim();
  if (!icon || icon.length > MAX_PROVIDER_ICON_CHARS) {
    return undefined;
  }

  if (PROVIDER_ICON_DATA_URL.test(icon)) {
    return icon.replace(/\s+/g, '');
  }

  return isSafeModelIconUrl(icon) ? icon : undefined;
}

function normalizeModelLabels(
  labels: unknown,
  availableModels: string[] | undefined,
): Record<string, string> {
  const available = new Set(normalizeModels(availableModels));
  let entries: Array<[string, unknown]> = [];
  if (labels instanceof Map) {
    entries = [...labels.entries()];
  } else if (labels && typeof labels === 'object') {
    entries = Object.entries(labels as Record<string, unknown>);
  }

  return Object.fromEntries(
    entries.flatMap(([modelId, label]) => {
      if (!available.has(modelId) || typeof label !== 'string') {
        return [];
      }
      const normalized = label.trim().slice(0, 80);
      return normalized && normalized !== modelId ? [[modelId, normalized]] : [];
    }),
  );
}

function normalizeModelIcons(
  icons: unknown,
  discoveredModels: string[] | undefined,
): Record<string, string> {
  const discovered = new Set(normalizeModels(discoveredModels));
  let entries: Array<[string, unknown]> = [];
  if (icons instanceof Map) {
    entries = [...icons.entries()];
  } else if (icons && typeof icons === 'object') {
    entries = Object.entries(icons as Record<string, unknown>);
  }

  return Object.fromEntries(
    entries.filter(
      ([modelId, iconUrl]) => discovered.has(modelId) && isSafeModelIconUrl(iconUrl),
    ) as Array<[string, string]>,
  );
}

export function createModelServiceMethods(
  mongoose: typeof import('mongoose'),
): ModelServiceMethods {
  const getModel = () => mongoose.models.ModelService as Model<IModelServiceDocument>;

  async function listModelServices(scope: ModelServiceOwnerScope): Promise<ModelServiceSummary[]> {
    const rows = await getModel()
      .find({ tenantId: scope.tenantId, userId: scope.userId })
      .select('+encryptedApiKey +apiKeyHash')
      .lean<IModelService[]>();
    return rows.map(summarize);
  }

  async function getModelServiceRuntimeConfig(
    scope: ModelServiceOwnerScope,
    providerId: ModelServiceProviderId,
  ): Promise<ModelServiceRuntimeConfig | null> {
    const row = await getModel()
      .findOne({ tenantId: scope.tenantId, userId: scope.userId, providerId })
      .select('+encryptedApiKey +apiKeyHash')
      .lean<IModelService | null>();
    if (!row) {
      return null;
    }
    const apiKey = row.encryptedApiKey ? await decryptV2(row.encryptedApiKey) : undefined;
    return toRuntimeConfig(row, apiKey);
  }

  async function getModelServiceRuntimeConfigById(input: {
    modelServiceId: string | Types.ObjectId;
    ownerUserId: string | Types.ObjectId;
    ownerTenantId: string;
  }): Promise<ModelServiceRuntimeConfig | null> {
    const row = await runAsSystem(async () =>
      getModel()
        .findOne({
          _id: input.modelServiceId,
          tenantId: input.ownerTenantId,
          userId: input.ownerUserId,
        })
        .select('+encryptedApiKey +apiKeyHash')
        .lean<IModelService | null>(),
    );
    if (!row) {
      return null;
    }
    return toRuntimeConfig(
      row,
      row.encryptedApiKey ? await decryptV2(row.encryptedApiKey) : undefined,
    );
  }

  async function listModelServiceRuntimeConfigs(
    scope: ModelServiceOwnerScope,
  ): Promise<ModelServiceRuntimeConfig[]> {
    const rows = await getModel()
      .find({ tenantId: scope.tenantId, userId: scope.userId })
      .select('+encryptedApiKey +apiKeyHash')
      .lean<IModelService[]>();
    return Promise.all(
      rows.map(async (row) =>
        toRuntimeConfig(
          row,
          row.encryptedApiKey ? await decryptV2(row.encryptedApiKey) : undefined,
        ),
      ),
    );
  }

  async function upsertModelService(input: UpsertModelServiceInput): Promise<ModelServiceSummary> {
    let clearLastError = false;
    const set: Partial<IModelService> = {
      tenantId: input.scope.tenantId,
      userId: input.scope.userId as Types.ObjectId,
      providerId: input.providerId,
      providerType: resolveProviderType(input.providerId, input.providerType),
      displayName: input.displayName,
      baseURL: input.baseURL,
      enabled: input.enabled,
      enabledModels: normalizeModels(input.enabledModels),
      updatedBy: input.updatedBy,
    };
    if (input.modelSettings !== undefined) set.modelSettings = input.modelSettings;
    if (input.apiKey !== undefined || input.resetConnection) {
      set.modelMetadata = {};
      const previousSettings =
        input.modelSettings ??
        (
          await getModel()
            .findOne({
              tenantId: input.scope.tenantId,
              userId: input.scope.userId,
              providerId: input.providerId,
            })
            .select('modelSettings')
            .lean<Pick<IModelService, 'modelSettings'> | null>()
        )?.modelSettings;
      if (previousSettings) set.modelSettings = clearModelServiceCompatibility(previousSettings);
    }
    if (input.apiKey?.trim()) {
      const apiKey = input.apiKey.trim();
      set.encryptedApiKey = await encryptV2(apiKey);
      set.apiKeyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
      set.connectionStatus = 'unchecked';
      clearLastError = true;
    } else if (input.apiKey !== undefined || input.resetConnection) {
      set.connectionStatus = 'unchecked';
      clearLastError = true;
    }
    const row = await getModel()
      .findOneAndUpdate(
        {
          tenantId: input.scope.tenantId,
          userId: input.scope.userId,
          providerId: input.providerId,
        },
        {
          $set: set,
          $setOnInsert: {
            createdBy: input.updatedBy,
            discoveredModels: [],
            manualModels: [],
          },
          ...(clearLastError
            ? {
                $unset: {
                  lastError: 1,
                  ...(input.apiKey !== undefined && !input.apiKey.trim()
                    ? { encryptedApiKey: 1, apiKeyHash: 1 }
                    : {}),
                },
              }
            : {}),
        },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      )
      .select('+encryptedApiKey +apiKeyHash')
      .lean<IModelService>();
    return summarize(row);
  }

  async function updateModelServiceDiscovery(
    input: UpdateModelServiceDiscoveryInput,
  ): Promise<ModelServiceSummary | null> {
    const set: Partial<IModelService> = {
      connectionStatus: input.connectionStatus,
      lastCheckedAt: new Date(),
    };
    if (input.lastError) {
      set.lastError = input.lastError;
    }
    if (input.discoveredModels) {
      set.discoveredModels = normalizeModels(input.discoveredModels);
    }
    if (input.discoveredModelIcons !== undefined) {
      set.discoveredModelIcons = normalizeModelIcons(
        input.discoveredModelIcons,
        input.discoveredModels,
      );
    }
    if (input.modelMetadata !== undefined) {
      set.modelMetadata = normalizeMetadata(input.modelMetadata, input.discoveredModels ?? []);
    }
    const row = await getModel()
      .findOneAndUpdate(
        {
          tenantId: input.scope.tenantId,
          userId: input.scope.userId,
          providerId: input.providerId,
          ...(input.expectedBaseURL ? { baseURL: input.expectedBaseURL } : {}),
          ...(input.expectedApiKeyHash !== undefined
            ? { apiKeyHash: input.expectedApiKeyHash ?? { $exists: false } }
            : {}),
        },
        { $set: set, ...(!input.lastError ? { $unset: { lastError: 1 } } : {}) },
        { new: true },
      )
      .select('+encryptedApiKey +apiKeyHash')
      .lean<IModelService | null>();
    return row ? summarize(row) : null;
  }

  async function createCustomModelService(
    input: CreateCustomModelServiceInput,
  ): Promise<ModelServiceSummary> {
    const apiKey = input.apiKey.trim();
    const iconURL = normalizeProviderIcon(input.iconURL);
    const created = await getModel().create({
      tenantId: input.scope.tenantId,
      userId: input.scope.userId,
      providerId: input.providerId,
      providerType: 'openai_compatible',
      displayName: input.displayName,
      enabled: false,
      baseURL: input.baseURL,
      ...(iconURL ? { iconURL } : {}),
      encryptedApiKey: await encryptV2(apiKey),
      apiKeyHash: crypto.createHash('sha256').update(apiKey).digest('hex'),
      connectionStatus: 'unchecked',
      discoveredModels: [],
      enabledModels: [],
      manualModels: [],
      createdBy: input.createdBy,
      updatedBy: input.createdBy,
    });
    const row = await getModel()
      .findOne({
        _id: created._id,
        tenantId: input.scope.tenantId,
        userId: input.scope.userId,
      })
      .select('+encryptedApiKey +apiKeyHash')
      .lean<IModelService | null>();
    if (!row) {
      throw new Error('模型服务配置不存在');
    }
    return summarize(row);
  }

  async function deleteModelService(input: {
    scope: ModelServiceOwnerScope;
    providerId: ModelServiceProviderId;
  }): Promise<boolean> {
    if (!isCustomProviderId(input.providerId)) {
      return false;
    }
    const result = await getModel().deleteOne({
      tenantId: input.scope.tenantId,
      userId: input.scope.userId,
      providerId: input.providerId,
      providerType: 'openai_compatible',
    });
    return result.deletedCount === 1;
  }

  async function addManualModelServiceModel(
    input: AddManualModelServiceModelInput,
  ): Promise<ModelServiceSummary | null> {
    const modelId = input.modelId.trim();
    const label = input.displayName?.trim();
    const set: Record<string, unknown> = {};
    if (label && label !== modelId) {
      set[`modelLabels.${modelId}`] = label.slice(0, 80);
    }
    const row = await getModel()
      .findOneAndUpdate(
        {
          tenantId: input.scope.tenantId,
          userId: input.scope.userId,
          providerId: input.providerId,
        },
        {
          $addToSet: { manualModels: modelId, discoveredModels: modelId },
          ...(Object.keys(set).length > 0 ? { $set: set } : {}),
        },
        { new: true },
      )
      .select('+encryptedApiKey +apiKeyHash')
      .lean<IModelService | null>();
    return row ? summarize(row) : null;
  }

  return {
    listModelServices,
    getModelServiceRuntimeConfig,
    getModelServiceRuntimeConfigById,
    listModelServiceRuntimeConfigs,
    upsertModelService,
    createCustomModelService,
    deleteModelService,
    addManualModelServiceModel,
    updateModelServiceDiscovery,
  };
}
