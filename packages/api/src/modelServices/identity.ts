import crypto from 'crypto';
import { CUSTOM_MODEL_SERVICE_ID_PATTERN, ModelServiceProviderIds } from '@lorehelm/data-schemas';
import type { ModelServiceProviderId, ModelServiceRuntimeConfig } from '@lorehelm/data-schemas';

export function isBuiltinModelServiceProviderId(value: string): boolean {
  return (ModelServiceProviderIds as readonly string[]).includes(value);
}

export function isCustomModelServiceProviderId(value: string): boolean {
  return CUSTOM_MODEL_SERVICE_ID_PATTERN.test(value);
}

export function isModelServiceProviderId(value: string): value is ModelServiceProviderId {
  return isBuiltinModelServiceProviderId(value) || isCustomModelServiceProviderId(value);
}

export function createCustomModelServiceProviderId(): string {
  return `custom_${crypto.randomBytes(12).toString('hex')}`;
}

export function getModelServiceEndpointName(
  provider: Pick<ModelServiceRuntimeConfig, 'providerId' | 'displayName'>,
): string {
  return isCustomModelServiceProviderId(provider.providerId)
    ? provider.providerId
    : provider.displayName;
}
