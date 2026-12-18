import { modelServiceRuntimeCapabilities } from './native';
import axios from 'axios';
import type { Types } from 'mongoose';
import {
  modelServiceSettingsSchema,
  ReasoningResponseKey,
  clearModelServiceCompatibility,
} from '@lorehelm/data-provider';
import type {
  Agent,
  TModelRuntimeCapabilities,
  TEndpoint,
  TModelServiceSettings,
} from '@lorehelm/data-provider';
import type { TModelMetadataMap } from '@lorehelm/data-provider';
import type { FetchModelsParams } from '~/endpoints/models';
import type { AppConfig, ModelServiceCredentialBinding } from '@lorehelm/data-schemas';
import type {
  ModelServiceProviderId,
  ModelServiceOwnerScope,
  ModelServiceRuntimeConfig,
  ModelServiceSummary,
  UpdateModelServiceDiscoveryInput,
  UpsertModelServiceInput,
} from '@lorehelm/data-schemas';
import { normalizeProviderIcon } from '@lorehelm/data-schemas';
import {
  createCustomModelServiceProviderId,
  getModelServiceEndpointName,
  isCustomModelServiceProviderId,
  isModelServiceProviderId,
} from './identity';
import { ModelServiceError } from './errors';
import { modelServiceCatalog } from './catalog';
import { normalizeBaseURL, resolveOpenAICompatibleBaseURL } from './url';
import { modelServiceMetadata } from './profiles';
import { modelServiceReasoningReplay } from './reasoning';
import { enrichModelCatalog } from './supplement';
import { assertModelRequestProtocol } from './protocol';

export {
  createCustomModelServiceProviderId,
  getModelServiceEndpointName,
  isBuiltinModelServiceProviderId,
  isCustomModelServiceProviderId,
  isModelServiceProviderId,
} from './identity';
export { ModelServiceError, isModelServiceError } from './errors';
export type { ModelServiceErrorCode } from './errors';

export const MODEL_SERVICE_DEFINITIONS: ReadonlyArray<{
  providerId: ModelServiceProviderId;
  displayName: string;
  defaultBaseURL: string;
  aliases: readonly string[];
}> = [
  {
    providerId: 'alibaba-bailian',
    displayName: '阿里云百炼',
    defaultBaseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    aliases: ['Alibaba Bailian'],
  },
  {
    providerId: 'zhipu-ai',
    displayName: '智谱 AI',
    defaultBaseURL: 'https://open.bigmodel.cn/api/paas/v4',
    aliases: ['Zhipu AI'],
  },
  {
    providerId: 'deepseek',
    displayName: 'DeepSeek',
    defaultBaseURL: 'https://api.deepseek.com',
    aliases: [],
  },
  {
    providerId: 'volcengine',
    displayName: '火山引擎',
    defaultBaseURL: 'https://ark.cn-beijing.volces.com/api/v3',
    aliases: ['Volcengine', '火山方舟'],
  },
] as const;

export type ModelServiceRepository = {
  listModelServices: (scope: ModelServiceOwnerScope) => Promise<ModelServiceSummary[]>;
  getModelServiceRuntimeConfig: (
    scope: ModelServiceOwnerScope,
    providerId: ModelServiceProviderId,
  ) => Promise<ModelServiceRuntimeConfig | null>;
  upsertModelService: (input: UpsertModelServiceInput) => Promise<ModelServiceSummary>;
  createCustomModelService: (input: {
    scope: ModelServiceOwnerScope;
    providerId: ModelServiceProviderId;
    displayName: string;
    baseURL: string;
    apiKey: string;
    iconURL?: string;
    createdBy?: Types.ObjectId;
  }) => Promise<ModelServiceSummary>;
  deleteModelService: (input: {
    scope: ModelServiceOwnerScope;
    providerId: ModelServiceProviderId;
  }) => Promise<boolean>;
  addManualModelServiceModel: (input: {
    scope: ModelServiceOwnerScope;
    providerId: ModelServiceProviderId;
    modelId: string;
    displayName?: string;
  }) => Promise<ModelServiceSummary | null>;
  updateModelServiceDiscovery: (
    input: UpdateModelServiceDiscoveryInput,
  ) => Promise<ModelServiceSummary | null>;
};

export type ModelServiceRuntimeRepository = {
  getModelServiceRuntimeConfig: (
    scope: ModelServiceOwnerScope,
    providerId: ModelServiceProviderId,
  ) => Promise<ModelServiceRuntimeConfig | null>;
  getModelServiceRuntimeConfigById: (input: {
    modelServiceId: string | Types.ObjectId;
    ownerUserId: string | Types.ObjectId;
    ownerTenantId: string;
  }) => Promise<ModelServiceRuntimeConfig | null>;
};

export type ModelCredentialBoundAgent = Partial<{
  [Key in keyof ModelServiceCredentialBinding]: ModelServiceCredentialBinding[Key] | string;
}> & {
  provider: string;
  model: string | null;
};

/**
 * Request-scoped model execution identity for a persisted Assistant.
 *
 * The resolved ModelService record may contain a credential and must never be
 * cached process-wide or serialized to a client. Both the Business Skill
 * router and the main Agent initializer consume this same object so a shared
 * Assistant cannot accidentally route with the consumer's model credential.
 */
export type AssistantModelExecutionPrincipal = {
  appConfig: AppConfig | undefined;
  modelService: ModelServiceRuntimeConfig | null;
  credentialSource: 'MODEL_SERVICE' | 'LEGACY_REQUEST';
};

export type AssistantModelExecutionIdentity = {
  assistantId: string;
  provider: string | null;
  model: string | null;
  sourceType: string;
  tenantId: string;
  modelServiceId: string;
  ownerUserId: string;
  ownerTenantId: string;
};

type ModelExecutionIdentityAgent = ModelCredentialBoundAgent & {
  id?: unknown;
  sourceType?: unknown;
  tenantId?: unknown;
};

/**
 * Captures persisted Assistant identity before provider initialization mutates
 * the Agent into an SDK-compatible representation (for example DeepSeek ->
 * openai). This contains identifiers only, never credentials.
 */
export function captureAssistantModelExecutionIdentity(
  agent: ModelExecutionIdentityAgent,
): AssistantModelExecutionIdentity {
  return Object.freeze({
    assistantId: String(agent.id ?? ''),
    provider: typeof agent.provider === 'string' ? agent.provider : null,
    model: typeof agent.model === 'string' ? agent.model : null,
    sourceType: typeof agent.sourceType === 'string' ? agent.sourceType : 'TENANT_MANAGED',
    tenantId: String(agent.tenantId ?? ''),
    modelServiceId: String(agent.modelServiceId ?? ''),
    ownerUserId: String(agent.modelCredentialOwnerUserId ?? ''),
    ownerTenantId: String(agent.modelCredentialOwnerTenantId ?? ''),
  });
}

export function getAssistantModelExecutionHandoffFailure(input: {
  expected: AssistantModelExecutionIdentity;
  currentAgent: ModelExecutionIdentityAgent;
  currentModelService: ModelServiceRuntimeConfig | null;
}): 'MODEL_EXECUTION_BINDING_CHANGED' | 'MODEL_EXECUTION_PRINCIPAL_CHANGED' | null {
  const current = captureAssistantModelExecutionIdentity(input.currentAgent);
  if (
    current.assistantId !== input.expected.assistantId ||
    current.provider !== input.expected.provider ||
    current.model !== input.expected.model ||
    current.sourceType !== input.expected.sourceType ||
    current.tenantId !== input.expected.tenantId ||
    current.modelServiceId !== input.expected.modelServiceId ||
    current.ownerUserId !== input.expected.ownerUserId ||
    current.ownerTenantId !== input.expected.ownerTenantId
  ) {
    return 'MODEL_EXECUTION_BINDING_CHANGED';
  }

  if (
    String(input.currentModelService?._id ?? '') !== input.expected.modelServiceId ||
    String(input.currentModelService?.userId ?? '') !== input.expected.ownerUserId ||
    String(input.currentModelService?.tenantId ?? '') !== input.expected.ownerTenantId
  ) {
    return 'MODEL_EXECUTION_PRINCIPAL_CHANGED';
  }

  return null;
}

export class AgentModelServiceUnavailableError extends Error {
  code = 'AGENT_MODEL_SERVICE_UNAVAILABLE';
  statusCode = 409;
  status = 409;

  reasonCode: string;

  constructor(reasonCode = 'MODEL_SERVICE_UNAVAILABLE') {
    super('该智能助手当前使用的模型服务不可用，请联系助手管理员');
    this.name = 'AgentModelServiceUnavailableError';
    this.reasonCode = reasonCode;
  }
}

export type ModelServiceDeps = {
  repository: ModelServiceRepository;
  scope: ModelServiceOwnerScope;
  fetchModels: (params: FetchModelsParams) => Promise<ModelServiceDiscoveredModel[]>;
  allowedAddresses?: string[] | null;
};

/**
 * Model discovery remains string-ID compatible while allowing provider adapters
 * to supply a best-effort visual identity when their API contract exposes one.
 */
export type ModelServiceDiscoveredModel =
  | string
  | {
      id: string;
      displayName?: string;
      iconUrl?: string;
    };

export type ModelServiceApi = {
  list: () => Promise<ModelServiceSummary[]>;
  revealApiKey: (providerId: ModelServiceProviderId) => Promise<{ apiKey: string }>;
  create: (input: CreateInput) => Promise<ModelServiceSummary>;
  update: (providerId: ModelServiceProviderId, input: UpdateInput) => Promise<ModelServiceSummary>;
  remove: (providerId: ModelServiceProviderId) => Promise<void>;
  addManualModel: (
    providerId: ModelServiceProviderId,
    input: { modelId: string; displayName?: string },
  ) => Promise<ModelServiceSummary>;
  discover: (providerId: ModelServiceProviderId) => Promise<{
    provider: ModelServiceSummary;
    models: string[];
  }>;
  test: (providerId: ModelServiceProviderId) => Promise<{
    provider: ModelServiceSummary;
    models: string[];
  }>;
};

export type CreateInput = {
  displayName: string;
  baseURL: string;
  apiKey: string;
  iconURL?: string;
  createdBy?: Types.ObjectId;
};

export type UpdateInput = {
  modelSettings?: TModelServiceSettings;
  enabled: boolean;
  baseURL: string;
  apiKey?: string;
  displayName?: string;
  enabledModels?: string[];
  updatedBy?: Types.ObjectId;
};

const MODEL_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.:/@+-]{0,255}$/;
const DISPLAY_NAME_PATTERN = /^[\s\S]{1,80}$/;

function getDefinition(providerId: string) {
  return MODEL_SERVICE_DEFINITIONS.find((provider) => provider.providerId === providerId);
}

export function getModelServiceDefinition(
  provider: string,
): (typeof MODEL_SERVICE_DEFINITIONS)[number] | undefined {
  const normalized = provider.trim().toLowerCase();
  return MODEL_SERVICE_DEFINITIONS.find(
    (definition) =>
      definition.providerId === normalized ||
      definition.displayName.toLowerCase() === normalized ||
      definition.aliases.some((alias) => alias.toLowerCase() === normalized),
  );
}

export function resolveManagedModelServiceProviderId(
  provider: string,
): ModelServiceProviderId | null {
  const definition = getModelServiceDefinition(provider);
  if (definition) {
    return definition.providerId;
  }
  const trimmed = provider.trim();
  return isCustomModelServiceProviderId(trimmed) ? trimmed : null;
}

export function isManagedModelServiceProvider(provider: string): boolean {
  return resolveManagedModelServiceProviderId(provider) != null;
}

function availableModelIds(provider: {
  discoveredModels?: string[];
  manualModels?: string[];
}): Set<string> {
  return new Set([...(provider.discoveredModels ?? []), ...(provider.manualModels ?? [])]);
}

function isRuntimeModelAvailable(provider: ModelServiceRuntimeConfig, model: string): boolean {
  return (
    provider.enabled &&
    provider.connectionStatus === 'connected' &&
    Boolean(provider.apiKey) &&
    (provider.enabledModels ?? []).includes(model) &&
    availableModelIds(provider).has(model)
  );
}

export async function resolveUserModelCredentialBinding(input: {
  repository: ModelServiceRuntimeRepository;
  scope: ModelServiceOwnerScope;
  provider: string;
  model: string | null;
}): Promise<ModelServiceCredentialBinding | null> {
  const providerId = resolveManagedModelServiceProviderId(input.provider);
  if (!providerId) {
    return null;
  }
  if (!input.model) {
    throw new AgentModelServiceUnavailableError();
  }
  const runtime = await input.repository.getModelServiceRuntimeConfig(input.scope, providerId);
  if (!runtime?._id || !isRuntimeModelAvailable(runtime, input.model)) {
    throw new AgentModelServiceUnavailableError();
  }
  return {
    modelServiceId: runtime._id,
    modelCredentialOwnerUserId: runtime.userId,
    modelCredentialOwnerTenantId: runtime.tenantId,
  };
}

export async function resolveAgentModelService(input: {
  repository: Pick<ModelServiceRuntimeRepository, 'getModelServiceRuntimeConfigById'>;
  agent: ModelCredentialBoundAgent;
}): Promise<ModelServiceRuntimeConfig | null> {
  const providerId = resolveManagedModelServiceProviderId(input.agent.provider);
  if (!providerId) {
    return null;
  }
  const { modelServiceId, modelCredentialOwnerUserId, modelCredentialOwnerTenantId } = input.agent;
  if (
    !modelServiceId ||
    !modelCredentialOwnerUserId ||
    !modelCredentialOwnerTenantId ||
    !input.agent.model
  ) {
    throw new AgentModelServiceUnavailableError('MODEL_CREDENTIAL_BINDING_INCOMPLETE');
  }
  const runtime = await input.repository.getModelServiceRuntimeConfigById({
    modelServiceId,
    ownerUserId: modelCredentialOwnerUserId,
    ownerTenantId: modelCredentialOwnerTenantId,
  });
  if (!runtime) throw new AgentModelServiceUnavailableError('MODEL_SERVICE_NOT_FOUND_OR_DENIED');
  if (runtime.providerId !== providerId)
    throw new AgentModelServiceUnavailableError('MODEL_PROVIDER_BINDING_MISMATCH');
  if (!isRuntimeModelAvailable(runtime, input.agent.model))
    throw new AgentModelServiceUnavailableError('MODEL_SERVICE_RUNTIME_UNAVAILABLE');
  return {
    ...runtime,
    displayName: isCustomModelServiceProviderId(runtime.providerId)
      ? runtime.displayName
      : input.agent.provider,
  };
}

export async function resolveAssistantModelExecutionPrincipal(input: {
  repository: Partial<Pick<ModelServiceRuntimeRepository, 'getModelServiceRuntimeConfigById'>>;
  agent: ModelCredentialBoundAgent;
  appConfig: AppConfig | undefined;
  persistedAssistant: boolean;
}): Promise<AssistantModelExecutionPrincipal> {
  const usesManagedModelService = isManagedModelServiceProvider(input.agent.provider);
  if (!usesManagedModelService || !input.persistedAssistant) {
    return {
      appConfig: input.appConfig,
      modelService: null,
      credentialSource: 'LEGACY_REQUEST',
    };
  }

  if (!input.repository.getModelServiceRuntimeConfigById) {
    throw new AgentModelServiceUnavailableError('MODEL_SERVICE_REPOSITORY_UNAVAILABLE');
  }

  const modelService = await resolveAgentModelService({
    repository: {
      getModelServiceRuntimeConfigById: input.repository.getModelServiceRuntimeConfigById,
    },
    agent: input.agent,
  });
  if (!modelService) {
    throw new AgentModelServiceUnavailableError('MODEL_PROVIDER_CONFIG_INVALID');
  }
  return {
    appConfig: withModelServiceConfig(input.appConfig, modelService),
    modelService,
    credentialSource: 'MODEL_SERVICE',
  };
}

export function modelServiceToCustomEndpoint(provider: ModelServiceRuntimeConfig): TEndpoint {
  return {
    name: getModelServiceEndpointName(provider),
    apiKey: provider.apiKey!,
    baseURL: isCustomModelServiceProviderId(provider.providerId)
      ? resolveOpenAICompatibleBaseURL(provider.baseURL)
      : provider.baseURL,
    modelDisplayLabel: provider.displayName,
    modelServiceSettings: provider.modelSettings,
    modelCapabilities: modelServiceRuntimeCapabilities(provider),
    ...(modelServiceReasoningReplay(provider.baseURL)
      ? {
          customParams: {
            defaultParamsEndpoint: 'custom',
            reasoningKey: ReasoningResponseKey.reasoningContent,
            includeReasoningContent: true,
            includeReasoningHistory: true,
          },
        }
      : {}),
    iconURL: normalizeProviderIcon(provider.iconURL),
    models: { default: provider.enabledModels, fetch: false },
  };
}

export function withModelServiceConfig(
  appConfig: AppConfig | undefined,
  provider: ModelServiceRuntimeConfig,
): AppConfig | undefined {
  if (!appConfig) {
    return appConfig;
  }
  const boundName = getModelServiceEndpointName(provider).toLowerCase();
  const managedNames = new Set(
    MODEL_SERVICE_DEFINITIONS.flatMap((definition) => [
      definition.displayName,
      ...definition.aliases,
    ]).map((name) => name.toLowerCase()),
  );
  const custom = Array.isArray(appConfig.endpoints?.custom)
    ? appConfig.endpoints.custom.filter((endpoint) => {
        const name = endpoint.name?.toLowerCase() ?? '';
        return !managedNames.has(name) && name !== boundName;
      })
    : [];
  return {
    ...appConfig,
    endpoints: {
      ...(appConfig.endpoints ?? {}),
      custom: [...custom, modelServiceToCustomEndpoint(provider)],
    },
  };
}

function normalizeDisplayName(value: string): string {
  const displayName = value.trim();
  if (!DISPLAY_NAME_PATTERN.test(displayName)) {
    throw new ModelServiceError('PROVIDER_NOT_FOUND', '服务商名称无效');
  }
  return displayName.slice(0, 80);
}

function normalizeOptionalIcon(value?: string): string | undefined {
  if (value == null || !value.trim()) {
    return undefined;
  }
  const iconURL = normalizeProviderIcon(value);
  if (!iconURL) {
    throw new ModelServiceError('INVALID_ICON', '头像无效');
  }
  return iconURL;
}

function normalizeModels(models: string[] | undefined): string[] {
  return [
    ...new Set(
      (models ?? []).map((model) => model.trim()).filter((model) => MODEL_ID_PATTERN.test(model)),
    ),
  ].sort();
}

function getSafeModelIconUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  try {
    const url = new URL(value);
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      !url.hostname ||
      url.username ||
      url.password
    ) {
      return undefined;
    }

    if (
      [...url.searchParams.keys()].some((key) =>
        /(api[-_]?key|token|secret|authorization|auth)/i.test(key),
      )
    ) {
      return undefined;
    }

    return url.toString();
  } catch {
    return undefined;
  }
}

function normalizeDiscoveredModels(models: ModelServiceDiscoveredModel[]): {
  models: string[];
  icons: Record<string, string>;
} {
  const iconCandidates = new Map<string, string>();
  const modelIds = models.flatMap((model) => {
    if (typeof model === 'string') {
      return [model];
    }

    const iconUrl = getSafeModelIconUrl(model.iconUrl);
    if (iconUrl) {
      iconCandidates.set(model.id, iconUrl);
    }
    return [model.id];
  });
  const normalizedModels = normalizeModels(modelIds);

  return {
    models: normalizedModels,
    icons: Object.fromEntries(
      normalizedModels.flatMap((modelId) => {
        const iconUrl = iconCandidates.get(modelId);
        return iconUrl ? [[modelId, iconUrl]] : [];
      }),
    ),
  };
}

function emptySummary(definition: (typeof MODEL_SERVICE_DEFINITIONS)[number]): ModelServiceSummary {
  return {
    providerId: definition.providerId,
    providerType: 'builtin',
    displayName: definition.displayName,
    enabled: false,
    baseURL: definition.defaultBaseURL,
    connectionStatus: 'unchecked',
    discoveredModels: [],
    enabledModels: [],
    manualModels: [],
    apiKeyConfigured: false,
  };
}

function mapCatalogError(error: unknown): ModelServiceError {
  if (error instanceof ModelServiceError) {
    return error;
  }
  if (axios.isAxiosError(error)) {
    const status = error.response?.status;
    if (status === 401 || status === 403) {
      return new ModelServiceError('INVALID_API_KEY', 'API Key 无效或无权限', 401);
    }
    if (status === 404 || status === 405) {
      return new ModelServiceError(
        'MODEL_LIST_UNSUPPORTED',
        '该服务未提供标准模型列表接口，可手动添加模型。',
      );
    }
    if (error.response == null) {
      return new ModelServiceError('PROVIDER_UNREACHABLE', '无法连接到模型服务', 502);
    }
  }
  const message = error instanceof Error ? error.message : '';
  if (/(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|timeout|aborted)/i.test(message)) {
    return new ModelServiceError('PROVIDER_UNREACHABLE', '无法连接到模型服务', 502);
  }
  return new ModelServiceError('MODEL_LIST_FETCH_FAILED', '获取模型列表失败');
}

export function createModelService(deps: ModelServiceDeps): ModelServiceApi {
  const annotate = (provider: ModelServiceSummary): ModelServiceSummary => ({
    ...provider,
    modelMetadata: modelServiceMetadata(provider),
    modelCapabilities: modelServiceRuntimeCapabilities(provider),
  });
  const identity = (provider: ModelServiceRuntimeConfig) => ({
    expectedBaseURL: provider.baseURL,
    expectedApiKeyHash: provider.apiKeyHash ?? null,
  });
  async function list(): Promise<ModelServiceSummary[]> {
    const configured = await deps.repository.listModelServices(deps.scope);
    const byId = new Map(configured.map((provider) => [provider.providerId, provider]));
    const builtins = MODEL_SERVICE_DEFINITIONS.map(
      (definition) => byId.get(definition.providerId) ?? emptySummary(definition),
    );
    const custom = configured
      .filter((provider) => isCustomModelServiceProviderId(provider.providerId))
      .sort(
        (left, right) =>
          left.displayName.localeCompare(right.displayName, 'zh-CN') ||
          left.providerId.localeCompare(right.providerId),
      );
    return [...builtins, ...custom].map(annotate);
  }

  async function create(input: CreateInput): Promise<ModelServiceSummary> {
    const displayName = normalizeDisplayName(input.displayName);
    const apiKey = input.apiKey.trim();
    if (!apiKey) {
      throw new ModelServiceError('INVALID_API_KEY', '请先配置 API Key');
    }
    return deps.repository.createCustomModelService({
      scope: deps.scope,
      providerId: createCustomModelServiceProviderId(),
      displayName,
      baseURL: normalizeBaseURL(input.baseURL),
      apiKey,
      iconURL: normalizeOptionalIcon(input.iconURL),
      createdBy: input.createdBy,
    });
  }

  async function revealApiKey(providerId: ModelServiceProviderId): Promise<{ apiKey: string }> {
    const current = await deps.repository.getModelServiceRuntimeConfig(deps.scope, providerId);
    if (!current) {
      throw new ModelServiceError('PROVIDER_NOT_FOUND', '模型服务不存在', 404);
    }
    if (!current.apiKey) {
      throw new ModelServiceError('INVALID_API_KEY', '尚未配置 API Key');
    }
    return { apiKey: current.apiKey };
  }

  async function update(
    providerId: ModelServiceProviderId,
    input: UpdateInput,
  ): Promise<ModelServiceSummary> {
    const definition = getDefinition(providerId);
    const current = await deps.repository.getModelServiceRuntimeConfig(deps.scope, providerId);
    const configured = (await deps.repository.listModelServices(deps.scope)).find(
      (row) => row.providerId === providerId,
    );
    if (!definition && !configured && !current) {
      throw new ModelServiceError('PROVIDER_NOT_FOUND', '模型服务不存在', 404);
    }
    if (isCustomModelServiceProviderId(providerId) && !configured && !current) {
      throw new ModelServiceError('PROVIDER_NOT_FOUND', '模型服务不存在', 404);
    }
    if (!isModelServiceProviderId(providerId)) {
      throw new ModelServiceError('PROVIDER_NOT_FOUND', '不支持的模型服务商', 404);
    }
    const available = availableModelIds({
      discoveredModels: configured?.discoveredModels,
      manualModels: configured?.manualModels,
    });
    const configurableModels = new Set([
      ...available,
      ...Object.keys(configured?.modelSettings ?? {}),
    ]);
    const parsedSettings =
      input.modelSettings === undefined
        ? undefined
        : modelServiceSettingsSchema.safeParse(input.modelSettings);
    if (
      parsedSettings &&
      (!parsedSettings.success ||
        Object.keys(parsedSettings.data).some((model) => !configurableModels.has(model)))
    )
      throw new ModelServiceError(
        'INVALID_MODEL_SETTINGS',
        '模型参数无效：请填写正整数、核对容量关系，并只配置当前服务中的模型',
      );
    const enabledModels = normalizeModels(input.enabledModels ?? configured?.enabledModels).filter(
      (model) => available.has(model),
    );
    if (!(input.apiKey === undefined ? current?.apiKey : input.apiKey.trim())) {
      if (input.enabled) {
        throw new ModelServiceError('INVALID_API_KEY', '请先配置 API Key');
      }
    }
    const displayName = definition
      ? definition.displayName
      : normalizeDisplayName(
          input.displayName ?? configured?.displayName ?? current?.displayName ?? '',
        );
    const baseURL = normalizeBaseURL(
      input.baseURL || definition?.defaultBaseURL || current?.baseURL || '',
    );
    if (providerId === 'volcengine' && baseURL !== definition?.defaultBaseURL) {
      throw new ModelServiceError('INVALID_BASE_URL', '火山引擎使用内置的火山方舟 API 地址。');
    }
    const bindingChanged =
      input.apiKey !== undefined || (current != null && current.baseURL !== baseURL);
    const configuredSettings = parsedSettings?.success
      ? parsedSettings.data
      : current?.modelSettings;
    let settingsToSave = parsedSettings?.success ? parsedSettings.data : undefined;
    if (bindingChanged && configuredSettings)
      settingsToSave = clearModelServiceCompatibility(configuredSettings);
    if (parsedSettings?.success && current) {
      const projected = modelServiceRuntimeCapabilities({
        ...current,
        baseURL,
        ...(bindingChanged ? { modelMetadata: {} } : {}),
        modelSettings: settingsToSave,
      });
      for (const [model, settings] of Object.entries(settingsToSave ?? {})) {
        const previous = current.modelSettings?.[model];
        if (settings.requestProtocol && settings.requestProtocol !== 'auto') {
          try {
            assertModelRequestProtocol(
              settings.requestProtocol,
              projected[model]?.supportedProtocols,
            );
            if (settings.requestProtocol === 'gemini')
              throw new Error('原生 Gemini 协议暂未接通，请使用该服务的 OpenAI 兼容端点。');
          } catch {
            throw new ModelServiceError(
              'INVALID_MODEL_SETTINGS',
              '当前请求协议尚未接通或不在服务商声明的模型接口清单中，请选择受支持的协议。',
            );
          }
        }
        if (
          settings.nativeWebSearch &&
          (!previous?.nativeWebSearch ||
            previous.nativeSearchProtocol !== settings.nativeSearchProtocol) &&
          !projected[model]?.nativeSearch
        ) {
          throw new ModelServiceError(
            'INVALID_MODEL_SETTINGS',
            '当前模型的原生联网能力或接口协议未确认，请刷新资料并核对服务商协议',
          );
        }
      }
    }
    const updated = await deps.repository.upsertModelService({
      scope: deps.scope,
      providerId,
      providerType: definition ? 'builtin' : 'openai_compatible',
      displayName,
      baseURL,
      enabled: input.enabled,
      enabledModels,
      apiKey: input.apiKey,
      updatedBy: input.updatedBy,
      resetConnection: current != null && current.baseURL !== baseURL,
      ...(settingsToSave ? { modelSettings: settingsToSave } : {}),
    });
    return annotate(updated);
  }

  async function remove(providerId: ModelServiceProviderId): Promise<void> {
    if (!isCustomModelServiceProviderId(providerId)) {
      throw new ModelServiceError('FORBIDDEN', '内置模型服务商不可删除', 403);
    }
    const deleted = await deps.repository.deleteModelService({
      scope: deps.scope,
      providerId,
    });
    if (!deleted) {
      throw new ModelServiceError('PROVIDER_NOT_FOUND', '模型服务不存在', 404);
    }
  }

  async function addManualModel(
    providerId: ModelServiceProviderId,
    input: { modelId: string; displayName?: string },
  ): Promise<ModelServiceSummary> {
    if (!MODEL_ID_PATTERN.test(input.modelId.trim())) {
      throw new ModelServiceError('MODEL_NOT_FOUND', '模型 ID 无效');
    }
    const current = await deps.repository.getModelServiceRuntimeConfig(deps.scope, providerId);
    if (!current) {
      throw new ModelServiceError('PROVIDER_NOT_FOUND', '模型服务不存在', 404);
    }
    const provider = await deps.repository.addManualModelServiceModel({
      scope: deps.scope,
      providerId,
      modelId: input.modelId,
      displayName: input.displayName,
    });
    if (!provider) {
      throw new ModelServiceError('PROVIDER_NOT_FOUND', '模型服务不存在', 404);
    }
    if (current.apiKey && current.connectionStatus !== 'connected') {
      await deps.repository.updateModelServiceDiscovery({
        scope: deps.scope,
        providerId,
        connectionStatus: 'connected',
      });
      const refreshed = (await deps.repository.listModelServices(deps.scope)).find(
        (row) => row.providerId === providerId,
      );
      if (refreshed) {
        return annotate(refreshed);
      }
    }
    return annotate(provider);
  }

  async function fetchCatalog(provider: ModelServiceRuntimeConfig) {
    if (!provider.apiKey) {
      throw new ModelServiceError('INVALID_API_KEY', '请先保存 API Key');
    }
    const discoveryConfig = modelServiceCatalog(provider);
    let modelMetadata: TModelMetadataMap = {};
    const discovered = normalizeDiscoveredModels(
      await deps.fetchModels({
        name: getModelServiceEndpointName(provider),
        apiKey: provider.apiKey,
        ...discoveryConfig,
        baseURLIsUserProvided: true,
        allowedAddresses: deps.allowedAddresses,
        createTokenConfig: false,
        skipCache: true,
        throwOnError: true,
        onMetadata: (metadata) => {
          modelMetadata = metadata;
        },
      }),
    );
    return { ...discovered, modelMetadata: await enrichModelCatalog(provider, modelMetadata) };
  }

  async function persistDiscoveryError(current: ModelServiceRuntimeConfig, error: unknown) {
    const mapped = mapCatalogError(error);
    const updated = await deps.repository.updateModelServiceDiscovery({
      scope: deps.scope,
      providerId: current.providerId,
      ...identity(current),
      connectionStatus: mapped.code === 'MODEL_LIST_UNSUPPORTED' ? 'connected' : 'error',
      lastError: mapped.message.slice(0, 500),
    });
    if (!updated)
      return new ModelServiceError(
        'MODEL_SERVICE_CHANGED',
        '模型服务已更改，请重新获取模型资料',
        409,
      );
    return mapped;
  }

  async function discover(providerId: ModelServiceProviderId): Promise<{
    provider: ModelServiceSummary;
    models: string[];
  }> {
    const current = await deps.repository.getModelServiceRuntimeConfig(deps.scope, providerId);
    if (!current?.apiKey) {
      throw new ModelServiceError('INVALID_API_KEY', '请先保存 API Key');
    }
    try {
      const discovered = await fetchCatalog(current);
      const models = normalizeModels([...discovered.models, ...(current.manualModels ?? [])]);
      if (discovered.models.length === 0 && !isCustomModelServiceProviderId(providerId)) {
        throw new ModelServiceError('MODEL_LIST_FETCH_FAILED', '服务商未返回可用模型');
      }
      const provider = await deps.repository.updateModelServiceDiscovery({
        scope: deps.scope,
        providerId,
        connectionStatus: 'connected',
        discoveredModels: models,
        discoveredModelIcons: discovered.icons,
        modelMetadata: discovered.modelMetadata,
        ...identity(current),
        lastError: undefined,
      });
      if (!provider) {
        throw new ModelServiceError(
          'MODEL_SERVICE_CHANGED',
          '模型服务已更改，请重新获取模型资料',
          409,
        );
      }
      return { provider: annotate(provider), models: provider.discoveredModels };
    } catch (error) {
      throw await persistDiscoveryError(current, error);
    }
  }

  async function test(providerId: ModelServiceProviderId): Promise<{
    provider: ModelServiceSummary;
    models: string[];
  }> {
    const current = await deps.repository.getModelServiceRuntimeConfig(deps.scope, providerId);
    if (!current?.apiKey) {
      throw new ModelServiceError('INVALID_API_KEY', '请先保存 API Key');
    }
    try {
      const discovered = await fetchCatalog(current);
      const models = normalizeModels([...discovered.models, ...(current.manualModels ?? [])]);
      const provider = await deps.repository.updateModelServiceDiscovery({
        scope: deps.scope,
        providerId,
        connectionStatus: 'connected',
        discoveredModels: models,
        discoveredModelIcons: discovered.icons,
        modelMetadata: discovered.modelMetadata,
        ...identity(current),
        lastError: undefined,
      });
      if (!provider) {
        throw new ModelServiceError(
          'MODEL_SERVICE_CHANGED',
          '模型服务已更改，请重新获取模型资料',
          409,
        );
      }
      return { provider: annotate(provider), models: provider.discoveredModels };
    } catch (error) {
      const mapped = await persistDiscoveryError(current, error);
      if (mapped.code === 'MODEL_LIST_UNSUPPORTED') {
        const provider = (await deps.repository.listModelServices(deps.scope)).find(
          (row) => row.providerId === providerId,
        );
        if (provider) {
          return { provider: annotate(provider), models: provider.discoveredModels };
        }
      }
      throw mapped;
    }
  }

  return { list, revealApiKey, create, update, remove, addManualModel, discover, test };
}

export function modelServicesToCustomEndpoints(
  providers: ModelServiceRuntimeConfig[],
): TEndpoint[] {
  return providers.flatMap((provider) => {
    const available = availableModelIds(provider);
    const enabledModels = (provider.enabledModels ?? []).filter((model: string) =>
      available.has(model),
    );
    if (
      !provider.enabled ||
      provider.connectionStatus !== 'connected' ||
      !provider.apiKey ||
      enabledModels.length === 0
    ) {
      return [];
    }
    return [modelServiceToCustomEndpoint({ ...provider, enabledModels })];
  });
}

/** Called only after the existing agent VIEW authorization. Returns no credential identity or secrets. */
export async function assistantModelCapabilities(
  agent: Agent,
  repository: Pick<ModelServiceRuntimeRepository, 'getModelServiceRuntimeConfigById'>,
): Promise<TModelRuntimeCapabilities | undefined> {
  try {
    const principal = await resolveAssistantModelExecutionPrincipal({
      agent,
      repository,
      persistedAssistant: true,
      appConfig: undefined,
    });
    if (!principal.modelService) return;
    return modelServiceRuntimeCapabilities(principal.modelService)[agent.model ?? ''];
  } catch {
    return;
  }
}
