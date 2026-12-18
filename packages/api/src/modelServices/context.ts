import type { ModelServiceRuntimeConfig } from '@lorehelm/data-schemas';
import { getScopedTokenConfigKey } from '~/endpoints/keys';
import { fetchModels } from '~/endpoints/models';
import { tokenConfigCache } from '~/cache';
import { modelServiceCatalog } from './catalog';
import { getModelServiceEndpointName } from './identity';
import type { ModelCapacity } from './profiles';
import { resolveModelCapacity } from './profiles';

/** Optional, credential-scoped declarations; never adds discovery network calls to routing. */
export async function readCachedModelServiceContextLimit(
  service: ModelServiceRuntimeConfig,
  model: string,
): Promise<ModelCapacity | undefined> {
  const tokenKey = getScopedTokenConfigKey('tenant-user', [
    String(service._id),
    service.baseURL,
    service.apiKeyHash ?? 'legacy',
    model,
  ]);
  const config = await tokenConfigCache().get(tokenKey);
  const capacity = resolveModelCapacity(service, model, config?.[model]);
  return capacity.context || capacity.maxOutputTokens || capacity.maxInputTokens
    ? capacity
    : undefined;
}

export async function readModelServiceContextLimit(
  service: ModelServiceRuntimeConfig,
  model: string,
  allowedAddresses?: string[] | null,
): Promise<ModelCapacity> {
  const tokenKey = getScopedTokenConfigKey('tenant-user', [
    String(service._id),
    service.baseURL,
    service.apiKeyHash ?? 'legacy',
    model,
  ]);
  const models = await fetchModels({
    apiKey: service.apiKey!,
    ...modelServiceCatalog(service, model),
    baseURLIsUserProvided: true,
    allowedAddresses,
    name: getModelServiceEndpointName(service),
    tokenKey,
    createTokenConfig: true,
  });
  if (!models.includes(model)) return resolveModelCapacity(service, model);
  const config = await tokenConfigCache().get(tokenKey);
  return resolveModelCapacity(service, model, config?.[model]);
}
