import { assertModelRequestProtocol } from '~/modelServices/protocol';
import { nativeSearchFetch } from '~/modelServices/native';
import { Providers } from '@librechat/agents';
import type { ModelServiceOutputOptions } from '~/modelServices/parameters';
import {
  applyModelServiceOutputSettings,
  modelServiceOutputFetch,
} from '~/modelServices/parameters';
import {
  ReasoningResponseKey,
  ErrorTypes,
  envVarRegex,
  EModelEndpoint,
  FetchTokenConfig,
  extractEnvVariable,
} from '@lorehelm/data-provider';
import type { TEndpoint } from '@lorehelm/data-provider';
import type { AppConfig } from '@lorehelm/data-schemas';
import type {
  BaseInitializeParams,
  InitializeResultBase,
  EndpointTokenConfig,
  AnthropicModelOptions,
} from '~/types';
import { getLLMConfig as getAnthropicLLMConfig } from '~/endpoints/anthropic/llm';
import { extractDefaultParams } from '~/endpoints/openai/llm';
import { isUserProvided, checkUserKeyExpiry } from '~/utils';
import { getOpenAIConfig } from '~/endpoints/openai/config';
import { getScopedTokenConfigKey } from '~/endpoints/keys';
import { getCustomEndpointConfig } from '~/app/config';
import { fetchModels } from '~/endpoints/models';
import { validateEndpointURL } from '~/auth';
import { tokenConfigCache } from '~/cache';

const { PROXY } = process.env;

function getTenantTokenScope(tenantId?: string | null): string {
  const normalizedTenantId = typeof tenantId === 'string' ? tenantId.trim() : '';
  return normalizedTenantId;
}

/**
 * Cache key for an endpoint's fetched token config. User-scoped when the
 * model fetch can resolve per-user: user-provided key/URL, or header
 * templates forwarded against an admin-trusted base URL — making the
 * response, and therefore the derived token config, user-specific. Otherwise
 * tenant-scoped when a tenant id is available because custom endpoint config
 * is resolved per tenant.
 */
export function getTokenConfigKey(
  endpointConfig: Partial<TEndpoint>,
  endpoint: string,
  userId: string,
  tenantId?: string | null,
): string {
  const hasTokenConfig = endpointConfig.tokenConfig != null;
  if (hasTokenConfig) {
    return endpoint;
  }

  const userProvidesKey = isUserProvided(extractEnvVariable(endpointConfig.apiKey ?? ''));
  const userProvidesURL = isUserProvided(extractEnvVariable(endpointConfig.baseURL ?? ''));
  const willForwardUserScopedHeaders = !!endpointConfig?.headers && !userProvidesURL;
  const tenantScope = getTenantTokenScope(tenantId);

  if (userProvidesKey || userProvidesURL || willForwardUserScopedHeaders) {
    return tenantScope
      ? getScopedTokenConfigKey('tenant-user', [tenantScope, endpoint, userId])
      : `${endpoint}:${userId}`;
  }

  return tenantScope ? getScopedTokenConfigKey('tenant', [tenantScope, endpoint]) : endpoint;
}

/**
 * Maps an admin-facing static `tokenConfig` to the billing shape: the UI uses
 * `cacheWrite`/`cacheRead`, but `getCacheMultiplier` indexes `write`/`read`.
 * Adds those keys (preserving the originals) so cache tokens bill at the
 * configured rate instead of the prompt-rate fallback.
 */
function toBillingTokenConfig(
  tokenConfig: Record<string, Record<string, number>>,
): EndpointTokenConfig {
  const result: EndpointTokenConfig = {};
  for (const [model, rates] of Object.entries(tokenConfig)) {
    const mapped = { ...rates } as Record<string, number>;
    if (rates.cacheWrite != null) {
      mapped.write = rates.cacheWrite;
    }
    if (rates.cacheRead != null) {
      mapped.read = rates.cacheRead;
    }
    result[model] = mapped as EndpointTokenConfig[string];
  }
  return result;
}

/**
 * Builds custom options from endpoint configuration
 */
function buildCustomOptions(
  endpointConfig: Partial<TEndpoint>,
  appConfig?: AppConfig,
  endpointTokenConfig?: Record<string, unknown>,
  forwardHeaders = true,
) {
  const customOptions: Record<string, unknown> = {
    addParams: endpointConfig.addParams,
    dropParams: endpointConfig.dropParams,
    customParams: endpointConfig.customParams,
    titleConvo: endpointConfig.titleConvo,
    titleModel: endpointConfig.titleModel,
    modelDisplayLabel: endpointConfig.modelDisplayLabel,
    titleMethod: endpointConfig.titleMethod ?? 'completion',
    directEndpoint: endpointConfig.directEndpoint,
    titleMessageRole: endpointConfig.titleMessageRole,
    streamRate: endpointConfig.streamRate,
    endpointTokenConfig,
  };

  if (forwardHeaders) {
    customOptions.headers = endpointConfig.headers;
  }

  const allConfig = appConfig?.endpoints?.all;
  if (allConfig) {
    customOptions.streamRate = allConfig.streamRate;
  }

  return customOptions;
}

/**
 * Builds a native Anthropic (`/v1/messages`) config for a custom endpoint that
 * declares `provider: anthropic`, pointing the Anthropic client at the custom
 * `baseURL`/`apiKey`. Returns `provider: anthropic` so the agent uses the native
 * Anthropic client instead of the OpenAI-compatible one. Headers stay unresolved
 * here and resolve at request time via `resolveConfigHeaders`.
 */
function buildAnthropicCustomConfig({
  apiKey,
  baseURL,
  modelOptions,
  endpointConfig,
  userProvidesURL,
  allowedAddresses,
}: {
  apiKey: string;
  baseURL: string;
  modelOptions: AnthropicModelOptions;
  endpointConfig: Partial<TEndpoint>;
  userProvidesURL: boolean;
  allowedAddresses?: string[] | null;
}): InitializeResultBase {
  const anthropicBaseURL = new URL(baseURL);
  anthropicBaseURL.pathname = anthropicBaseURL.pathname.replace(/\/v1\/?$/, '');
  const result = getAnthropicLLMConfig(apiKey, {
    modelOptions,
    proxy: PROXY ?? undefined,
    reverseProxyUrl: anthropicBaseURL.toString().replace(/\/$/, ''),
    baseURLIsUserProvided: userProvidesURL,
    allowedAddresses,
    headers: userProvidesURL ? undefined : endpointConfig.headers,
    addParams: endpointConfig.addParams,
    dropParams: endpointConfig.dropParams,
    /** Apply admin `customParams.paramDefinitions` defaults (e.g. promptCache,
     *  web_search, thinking) the OpenAI-compatible path gets via `getOpenAIConfig`. */
    defaultParams: extractDefaultParams(endpointConfig.customParams?.paramDefinitions),
  });
  return {
    llmConfig: result.llmConfig as InitializeResultBase['llmConfig'],
    tools: result.tools,
    provider: Providers.ANTHROPIC,
  };
}

/**
 * Initializes a custom endpoint client configuration.
 * This function handles custom endpoints defined in lorehelm.yaml, including
 * user-provided API keys and URLs.
 *
 * @param params - Configuration parameters
 * @returns Promise resolving to endpoint configuration options
 * @throws Error if config is missing, API key is not provided, or base URL is missing
 */
export async function initializeCustom({
  req,
  endpoint,
  model_parameters,
  db,
}: BaseInitializeParams): Promise<InitializeResultBase> {
  const appConfig = req.config;
  const { key: expiresAt } = req.body;

  const endpointConfig = getCustomEndpointConfig({
    endpoint,
    appConfig,
  });

  if (!endpointConfig) {
    throw new Error(`Config not found for the ${endpoint} custom endpoint.`);
  }

  const CUSTOM_API_KEY = extractEnvVariable(endpointConfig.apiKey ?? '');
  const CUSTOM_BASE_URL = extractEnvVariable(endpointConfig.baseURL ?? '');

  if (CUSTOM_API_KEY.match(envVarRegex)) {
    throw new Error(`Missing API Key for ${endpoint}.`);
  }

  if (CUSTOM_BASE_URL.match(envVarRegex)) {
    throw new Error(`Missing Base URL for ${endpoint}.`);
  }

  const userProvidesKey = isUserProvided(CUSTOM_API_KEY);
  const userProvidesURL = isUserProvided(CUSTOM_BASE_URL);

  // Expiry is only checked when present: the Agents API sends an OpenAI-compatible
  // request body that does not include `key` (the expiry timestamp), so expiresAt
  // will be undefined in that flow. The key is still fetched regardless.
  if (expiresAt && (userProvidesKey || userProvidesURL)) {
    checkUserKeyExpiry(expiresAt, endpoint);
  }

  let userValues = null;
  if (userProvidesKey || userProvidesURL) {
    userValues = await db.getUserKeyValues({ userId: req.user?.id ?? '', name: endpoint });
  }

  const apiKey = userProvidesKey || userProvidesURL ? userValues?.apiKey : CUSTOM_API_KEY;
  const baseURL = userProvidesURL ? userValues?.baseURL : CUSTOM_BASE_URL;

  if ((userProvidesKey || userProvidesURL) && !apiKey) {
    throw new Error(
      JSON.stringify({
        type: ErrorTypes.NO_USER_KEY,
      }),
    );
  }

  if (userProvidesURL && !baseURL) {
    throw new Error(
      JSON.stringify({
        type: ErrorTypes.NO_BASE_URL,
      }),
    );
  }

  if (!apiKey) {
    throw new Error(`${endpoint} API key not provided.`);
  }

  if (!baseURL) {
    throw new Error(`${endpoint} Base URL not provided.`);
  }

  if (userProvidesURL) {
    await validateEndpointURL(baseURL, endpoint, appConfig?.endpoints?.allowedAddresses);
  }

  let endpointTokenConfig: EndpointTokenConfig | undefined;

  const userId = req.user?.id ?? '';
  const tenantId = req.user?.tenantId;

  const cache = tokenConfigCache();
  const hasTokenConfig = endpointConfig.tokenConfig != null;
  const tokenKey = getTokenConfigKey(endpointConfig, endpoint, userId, tenantId);

  if (hasTokenConfig) {
    /** A static override is authoritative — use it for the agent's billing
     *  and balance checks, not just the advertised UI token config. Mirror
     *  the admin-facing `cacheWrite`/`cacheRead` keys onto the `write`/`read`
     *  keys the billing multiplier reads. */
    endpointTokenConfig = toBillingTokenConfig(
      endpointConfig.tokenConfig as Record<string, Record<string, number>>,
    );
  } else {
    const cachedConfig =
      FetchTokenConfig[endpoint.toLowerCase() as keyof typeof FetchTokenConfig] &&
      (await cache.get(tokenKey));
    endpointTokenConfig = (cachedConfig as EndpointTokenConfig) || undefined;
  }

  if (
    FetchTokenConfig[endpoint.toLowerCase() as keyof typeof FetchTokenConfig] &&
    endpointConfig &&
    endpointConfig.models?.fetch &&
    !endpointTokenConfig
  ) {
    await fetchModels({
      apiKey,
      baseURL,
      baseURLIsUserProvided: userProvidesURL,
      allowedAddresses: appConfig?.endpoints?.allowedAddresses,
      name: endpoint,
      user: userId,
      tokenKey,
      userObject: req.user,
      // Mirror the security guard in `loadConfigModels`: never forward
      // header overrides when the base URL is user-supplied — configured
      // templates like {{LOREHELM_OPENID_ID_TOKEN}} would otherwise resolve
      // and leak the user's identity token to a destination the user controls.
      headers: userProvidesURL ? undefined : endpointConfig.headers,
      // Note: when both `headers` and `userObject` are supplied below, the
      // MODEL_QUERIES cache inside `fetchModels` is automatically skipped,
      // which prevents a per-user filtered model list from leaking across
      // users. The token-config cache key (`tokenKey`) is also user-scoped
      // above when these headers will be forwarded.
    });
    endpointTokenConfig = (await cache.get(tokenKey)) as EndpointTokenConfig | undefined;
  }

  const customOptions = buildCustomOptions(
    endpointConfig,
    appConfig,
    endpointTokenConfig,
    !userProvidesURL,
  );

  const clientOptions: Record<string, unknown> = {
    reverseProxyUrl: baseURL ?? null,
    baseURLIsUserProvided: userProvidesURL,
    allowedAddresses: appConfig?.endpoints?.allowedAddresses,
    proxy: PROXY ?? null,
    ...customOptions,
  };

  const model = String(model_parameters?.model ?? '');
  const native = endpointConfig.modelCapabilities?.[model];
  const requestProtocol =
    native?.requestProtocol ??
    (endpointConfig.provider === EModelEndpoint.anthropic ? 'anthropic' : undefined);
  if (requestProtocol) assertModelRequestProtocol(requestProtocol, native?.supportedProtocols);
  if (requestProtocol === 'gemini')
    throw Object.assign(
      new Error(
        '当前自定义模型服务尚未适配原生 Gemini 请求协议，请选择该服务提供的 OpenAI 兼容接口或其他受支持模型。',
      ),
      { code: 'MODEL_PROTOCOL_UNSUPPORTED', statusCode: 400 },
    );
  if (native?.reasoningReplay != null) {
    clientOptions.customParams = {
      ...endpointConfig.customParams,
      ...(native.reasoningReplay ? { reasoningKey: ReasoningResponseKey.reasoningContent } : {}),
      includeReasoningContent: native.reasoningReplay,
      includeReasoningHistory: native.reasoningReplay,
    };
  }
  const nativeEnabled = Boolean(native?.nativeSearch && model_parameters?.web_search === true);
  const modelOptions: Record<string, unknown> = { ...(model_parameters ?? {}), user: userId };
  if (endpointConfig.modelCapabilities) {
    modelOptions.web_search =
      nativeEnabled && ['responses', 'ark'].includes(native?.nativeSearch ?? '');
  }
  if (nativeEnabled && ['zhipu', 'bailian', 'openrouter'].includes(native?.nativeSearch ?? '')) {
    modelOptions.useResponsesApi = false;
  }

  if (requestProtocol) modelOptions.useResponsesApi = requestProtocol === 'responses';
  if (nativeEnabled && ['responses', 'ark'].includes(native?.nativeSearch ?? ''))
    modelOptions.useResponsesApi = true;

  let options: InitializeResultBase;
  if (requestProtocol === 'anthropic') {
    /** Native Anthropic `/v1/messages` client against the custom baseURL/apiKey.
     *  `useLegacyContent` is intentionally left unset (matches the built-in
     *  Anthropic endpoint, which uses native content formatting). */
    options = buildAnthropicCustomConfig({
      apiKey,
      baseURL,
      modelOptions: modelOptions as AnthropicModelOptions,
      endpointConfig,
      userProvidesURL,
      allowedAddresses: appConfig?.endpoints?.allowedAddresses,
    });
    options.endpointTokenConfig = endpointTokenConfig;
  } else {
    const finalClientOptions = {
      modelOptions,
      ...clientOptions,
    };
    options = getOpenAIConfig(apiKey, finalClientOptions, endpoint);
    if (options != null) {
      options.useLegacyContent = true;
      options.endpointTokenConfig = endpointTokenConfig;
      // Known vendor names select SDK subclasses (e.g. ChatDeepSeek) that only
      // implement Chat Completions. Native Responses tools need the Responses
      // adapter, with the same authorized URL, key and guarded transport.
      if (modelOptions.useResponsesApi === true) options.provider = Providers.OPENAI;
    }
  }

  const serviceSettings =
    endpointConfig.modelServiceSettings?.[String(model_parameters?.model ?? '')];
  if (serviceSettings && requestProtocol !== 'anthropic') {
    applyModelServiceOutputSettings(
      options.llmConfig,
      serviceSettings,
      model_parameters as ModelServiceOutputOptions | undefined,
    );
    const parameter = serviceSettings.outputTokenParameter;
    if (parameter) {
      options.configOptions ??= {};
      options.configOptions.fetch = modelServiceOutputFetch(
        options.configOptions.fetch ?? globalThis.fetch,
        parameter,
      );
    }
  }

  if (native?.nativeSearch) {
    options.configOptions ??= {};
    options.configOptions.fetch = nativeSearchFetch(
      options.configOptions.fetch ?? globalThis.fetch,
      native.nativeSearch,
      nativeEnabled,
      req.body,
    );
  }

  const streamRate = clientOptions.streamRate as number | undefined;
  if (streamRate) {
    (options.llmConfig as Record<string, unknown>)._lc_stream_delay = streamRate;
  }

  return options;
}
