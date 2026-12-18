import type { ModelServiceRuntimeConfig } from '@lorehelm/data-schemas';
import type { FetchModelsParams } from '~/endpoints/models';
import { normalizeBaseURL, resolveOpenAICompatibleBaseURL } from './url';
import { isCustomModelServiceProviderId } from './identity';

/** Discovery and runtime must use the same provider catalog, scoped to the configured host. */
export function modelServiceCatalog(
  provider: Pick<ModelServiceRuntimeConfig, 'providerId' | 'baseURL'>,
  model?: string,
): Pick<FetchModelsParams, 'baseURL' | 'modelsPath' | 'catalogFormat'> {
  if (provider.providerId === 'alibaba-bailian') {
    const nativeBaseURL = new URL(normalizeBaseURL(provider.baseURL));
    nativeBaseURL.pathname = nativeBaseURL.pathname.replace(/\/compatible-mode\/v1\/?$/, '/api/v1');
    const query = new URLSearchParams({ capabilities: 'TG', page_size: '200', language: 'zh-CN' });
    if (model) query.set('model', model);
    return {
      baseURL: nativeBaseURL.toString().replace(/\/$/, ''),
      modelsPath: `/models?${query}`,
      catalogFormat: 'bailian',
    };
  }
  if (provider.providerId === 'volcengine') {
    return { baseURL: normalizeBaseURL(provider.baseURL), catalogFormat: 'ark' };
  }
  return {
    baseURL: isCustomModelServiceProviderId(provider.providerId)
      ? resolveOpenAICompatibleBaseURL(provider.baseURL)
      : normalizeBaseURL(provider.baseURL),
  };
}
