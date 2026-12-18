import type { TModelService } from '@lorehelm/data-provider';

export function isModelServiceAvailable(provider: TModelService): boolean {
  if (!provider.enabled || !provider.apiKeyConfigured || provider.connectionStatus !== 'connected')
    return false;
  const availableModels = new Set([...provider.discoveredModels, ...(provider.manualModels ?? [])]);
  return provider.enabledModels.some((model) => availableModels.has(model));
}
