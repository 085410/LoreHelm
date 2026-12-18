import type { ModelServiceRuntimeConfig } from '@lorehelm/data-schemas';
import { EModelEndpoint } from '@lorehelm/data-provider';
import type { TModelCapability, TModelMetadata, TModelMetadataMap } from '@lorehelm/data-provider';
import { maxTokensMap } from '~/utils/tokens';
import { lookupModelRegistry } from './registry';
import { documentedCatalogSupplement } from './supplement';

/** Legacy native endpoints may use exact known model declarations, never substring guesses. */
export function builtinModelContextLimit(
  model: string,
  endpoint: EModelEndpoint = EModelEndpoint.openAI,
): number | undefined {
  const declarations = maxTokensMap[endpoint];
  if (!declarations || !Object.hasOwn(declarations, model)) return;
  const value = declarations[model];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export type ModelCapacity = {
  context?: number;
  maxOutputTokens?: number;
  maxInputTokens?: number;
  contextSource?: 'CATALOG' | 'DOCUMENTED_PROFILE' | 'CONFIGURED';
  documentationURL?: string;
};

type ProfileEndpoint = { hosts: readonly string[]; paths: readonly string[] };
type CapacityProfile = ModelCapacity & ProfileEndpoint;
type CapabilityProfile = ProfileEndpoint & { capabilities: TModelMetadata['capabilities'] };

type MetadataService = Pick<
  ModelServiceRuntimeConfig,
  'providerId' | 'baseURL' | 'modelMetadata' | 'discoveredModels' | 'manualModels' | 'modelSettings'
>;

const sourcePriority = { CATALOG: 1, USER: 2, PROFILE: 3, API: 4 };

function mergeCapabilities(
  ...sources: Array<TModelMetadata['capabilities'] | undefined>
): TModelMetadata['capabilities'] {
  const result: TModelMetadata['capabilities'] = {};
  for (const source of sources) {
    for (const key of Object.keys(source ?? {}) as TModelCapability[]) {
      const declaration = source?.[key];
      if (!declaration || declaration.source === 'USER') continue;
      const previous = result[key];
      if (
        !previous ||
        sourcePriority[declaration.source] > sourcePriority[previous.source] ||
        (sourcePriority[declaration.source] === sourcePriority[previous.source] &&
          !declaration.supported)
      )
        result[key] = { ...declaration };
    }
  }
  return result;
}

export function modelServiceMetadata(service: MetadataService): TModelMetadataMap {
  const metadata: TModelMetadataMap = {};
  for (const model of new Set([
    ...(service.discoveredModels ?? []),
    ...(service.manualModels ?? []),
  ])) {
    if (['__proto__', 'prototype', 'constructor'].includes(model)) continue;
    const saved = service.modelMetadata?.[model];
    const settings = service.modelSettings?.[model];
    const supplement = documentedCatalogSupplement(service, model);
    const savedProtocols =
      saved?.protocols && ['API', 'PROFILE'].includes(saved.protocols.source)
        ? saved.protocols
        : undefined;
    const protocols =
      savedProtocols &&
      (!supplement?.protocols ||
        sourcePriority[savedProtocols.source] >= sourcePriority[supplement.protocols.source])
        ? savedProtocols
        : supplement?.protocols;
    const entry: TModelMetadata = structuredClone({
      capacities: { ...saved?.capacities },
      capabilities: mergeCapabilities(
        supplement?.capabilities,
        Object.fromEntries(
          Object.entries(saved?.capabilities ?? {}).filter(([, value]) =>
            ['API', 'PROFILE'].includes(value.source),
          ),
        ),
      ),
      ...(saved?.checkedAt ? { checkedAt: saved.checkedAt } : {}),
      ...(protocols ? { protocols } : {}),
      ...(saved?.modelIdentity && ['API', 'PROFILE'].includes(saved.modelIdentity.source)
        ? { modelIdentity: saved.modelIdentity }
        : {}),
    });
    if (settings?.modelIdentity)
      entry.modelIdentity = { value: settings.modelIdentity, source: 'USER' };
    const profile = documentedModelCapacity(service, model);
    for (const [field, count] of [
      ['contextWindow', profile?.context],
      ['maxInputTokens', profile?.maxInputTokens],
      ['maxOutputTokens', profile?.maxOutputTokens],
    ] as const) {
      if (count && !entry.capacities[field])
        entry.capacities[field] = {
          value: count,
          source: 'PROFILE',
          reference: profile?.documentationURL,
        };
    }
    const capabilities = serviceProfile(service, model, capabilityProfiles)?.capabilities;
    const catalog = lookupModelRegistry(model, entry.modelIdentity?.value);
    entry.capabilities = mergeCapabilities(catalog?.capabilities, entry.capabilities, capabilities);
    for (const key of Object.keys(settings?.capabilityOverrides ?? {}) as TModelCapability[]) {
      const supported = settings?.capabilityOverrides?.[key];
      const declaration = entry.capabilities[key];
      if (supported == null) continue;
      if (declaration?.supported === false && ['API', 'PROFILE'].includes(declaration.source))
        continue;
      entry.capabilities[key] = { supported, source: 'USER' };
    }
    metadata[model] = entry;
  }
  return metadata;
}
const glm53 = {
  context: 1000000,
  maxOutputTokens: 128000,
  hosts: ['open.bigmodel.cn', 'api.z.ai'],
  paths: ['/api/paas/v4', '/api/coding/paas/v4', '/api/v1'],
};
const profiles: ReadonlyMap<string, ReadonlyMap<string, CapacityProfile>> = new Map([
  [
    'zhipu-ai',
    new Map([
      ['glm-5.3', { ...glm53, documentationURL: 'https://docs.z.ai/guides/llm/glm-5.3' }],
      [
        'glm-5.3-flash',
        { ...glm53, documentationURL: 'https://docs.z.ai/guides/vlm/glm-5.3-flash' },
      ],
      [
        'glm-5.3-flashx',
        { ...glm53, documentationURL: 'https://docs.z.ai/guides/vlm/glm-5.3-flash' },
      ],
    ]),
  ],
]);

const zhipuEndpoint: ProfileEndpoint = {
  hosts: ['open.bigmodel.cn'],
  paths: ['/api/paas/v4'],
};
const zhipuDocs = 'https://docs.bigmodel.cn/cn/guide/models/';
const zhipuChatDocs = 'https://docs.bigmodel.cn/api-reference/模型-api/对话补全';
const zhipuModels: ReadonlyArray<readonly [string, string]> = [
  ['glm-4.5', 'text/glm-4.5'],
  ['glm-4.5-air', 'text/glm-4.5'],
  ['glm-4.6', 'text/glm-4.6'],
  ['glm-4.7', 'text/glm-4.7'],
  ['glm-5', 'text/glm-5'],
  ['glm-5-turbo', 'text/glm-5-turbo'],
  ['glm-5.1', 'text/glm-5.1'],
  ['glm-5.2', 'text/glm-5.2'],
  ['glm-5.3', 'text/glm-5.3'],
  ['glm-5.3-flash', 'vlm/glm-5.3-flash'],
  ['glm-5.3-flashx', 'vlm/glm-5.3-flash'],
];
/** The text request schema explicitly permits native web_search for these exact model IDs. */
const zhipuSearchModels = new Set([
  'glm-4.5-air',
  'glm-4.6',
  'glm-4.7',
  'glm-5',
  'glm-5-turbo',
  'glm-5.1',
  'glm-5.2',
  'glm-5.3',
]);
const capabilityProfiles: ReadonlyMap<string, ReadonlyMap<string, CapabilityProfile>> = new Map<
  string,
  ReadonlyMap<string, CapabilityProfile>
>([
  [
    'deepseek',
    new Map(
      ['deepseek-flash', 'deepseek-v4-pro'].map((model) => [
        model,
        {
          hosts: ['api.deepseek.com'],
          paths: ['', '/v1'],
          capabilities: {
            tools: {
              supported: true,
              source: 'PROFILE' as const,
              reference: 'https://api-docs.deepseek.com/guides/responses_api/',
            },
            webSearch: {
              supported: model === 'deepseek-v4-pro',
              source: 'PROFILE' as const,
              reference: 'https://api-docs.deepseek.com/guides/responses_api/',
            },
          },
        },
      ]),
    ),
  ],
  [
    'zhipu-ai',
    new Map(
      zhipuModels.map(([model, documentation]) => {
        const reference = `${zhipuDocs}${documentation}`;
        const supported = { supported: true, source: 'PROFILE' as const, reference };
        const capabilities: TModelMetadata['capabilities'] = {
          reasoning: supported,
          tools: supported,
        };
        if (documentation === 'vlm/glm-5.3-flash') {
          capabilities.vision = supported;
          capabilities.video = supported;
        }
        if (zhipuSearchModels.has(model))
          capabilities.webSearch = { ...supported, reference: zhipuChatDocs };
        return [model, { ...zhipuEndpoint, capabilities }];
      }),
    ),
  ],
]);

function verifiedProfile<T extends ProfileEndpoint>(
  service: Pick<ModelServiceRuntimeConfig, 'providerId' | 'baseURL'>,
  profile?: T,
): T | undefined {
  if (!profile) return;
  let endpoint: URL;
  try {
    endpoint = new URL(service.baseURL);
  } catch {
    return;
  }
  if (
    endpoint.protocol !== 'https:' ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    !profile.hosts.includes(endpoint.hostname) ||
    (endpoint.port && endpoint.port !== '443') ||
    !profile.paths.includes(endpoint.pathname.replace(/\/+$/, ''))
  )
    return;
  return profile;
}

function serviceProfile<T extends ProfileEndpoint>(
  service: Pick<ModelServiceRuntimeConfig, 'providerId' | 'baseURL'>,
  model: string,
  registry: ReadonlyMap<string, ReadonlyMap<string, T>>,
): T | undefined {
  const direct = verifiedProfile(service, registry.get(service.providerId)?.get(model));
  if (direct || !service.providerId.startsWith('custom_')) return direct;
  for (const profiles of registry.values()) {
    const profile = verifiedProfile(service, profiles.get(model));
    if (profile) return profile;
  }
}

/** Exact documented endpoint/model matches apply equally to a custom service ID. */
export function documentedModelCapacity(
  service: Pick<ModelServiceRuntimeConfig, 'providerId' | 'baseURL'>,
  model: string,
): ModelCapacity | undefined {
  const profile = serviceProfile(service, model, profiles);
  if (!profile) return;
  return {
    context: profile.context,
    maxOutputTokens: profile.maxOutputTokens,
    maxInputTokens: profile.maxInputTokens,
    contextSource: 'DOCUMENTED_PROFILE',
    documentationURL: profile.documentationURL,
  };
}

export function resolveModelCapacity(
  service: ModelServiceRuntimeConfig,
  model: string,
  catalog?: ModelCapacity,
): ModelCapacity {
  const documented = documentedModelCapacity(service, model);
  const saved = service.modelMetadata?.[model]?.capacities;
  const settings = service.modelSettings?.[model];
  const minimum = (...values: Array<number | undefined>): number | undefined => {
    const limits = values.filter(
      (value): value is number =>
        typeof value === 'number' && value > 0 && Number.isSafeInteger(value),
    );
    return limits.length ? Math.min(...limits) : undefined;
  };
  const declaredContext = catalog?.context ?? saved?.contextWindow?.value;
  const context = minimum(declaredContext ?? documented?.context, settings?.contextWindow);
  let contextSource = declaredContext ? 'CATALOG' : documented?.contextSource;
  if (settings?.contextWindow && context === settings.contextWindow) contextSource = 'CONFIGURED';
  const documentationURL = declaredContext ? undefined : documented?.documentationURL;
  return {
    ...catalog,
    context,
    maxInputTokens: minimum(
      catalog?.maxInputTokens ?? saved?.maxInputTokens?.value ?? documented?.maxInputTokens,
      settings?.maxInputTokens,
    ),
    maxOutputTokens: minimum(
      catalog?.maxOutputTokens ?? saved?.maxOutputTokens?.value ?? documented?.maxOutputTokens,
      settings?.maxOutputTokens,
    ),
    ...(contextSource ? { contextSource } : {}),
    ...(documentationURL ? { documentationURL } : {}),
  };
}
