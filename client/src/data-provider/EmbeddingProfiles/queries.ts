import { useQuery } from '@tanstack/react-query';
import type { UseQueryOptions } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type { TEmbeddingProfile } from '@lorehelm/data-provider';

export function useEmbeddingProfilesQuery(config?: UseQueryOptions<TEmbeddingProfile[]>) {
  return useQuery<TEmbeddingProfile[]>(
    [QueryKeys.embeddingProfiles],
    () => dataService.listEmbeddingProfiles(),
    { retry: false, refetchOnWindowFocus: true, ...config },
  );
}

export function useEmbeddingProfileQuery(
  profileId?: string,
  config?: UseQueryOptions<TEmbeddingProfile>,
) {
  return useQuery<TEmbeddingProfile>(
    [QueryKeys.embeddingProfile, profileId],
    () => dataService.getEmbeddingProfile(profileId!),
    { retry: false, ...config, enabled: Boolean(profileId) && (config?.enabled ?? true) },
  );
}

export function useSharedEmbeddingProfilesQuery(config?: UseQueryOptions<TEmbeddingProfile[]>) {
  return useQuery<TEmbeddingProfile[]>(
    [QueryKeys.embeddingProfiles, 'TENANT_SHARED'],
    () => dataService.listSharedEmbeddingProfiles(),
    { retry: false, refetchOnWindowFocus: true, ...config },
  );
}

export function usePlatformEmbeddingProfilesQuery(config?: UseQueryOptions<TEmbeddingProfile[]>) {
  return useQuery<TEmbeddingProfile[]>(
    [QueryKeys.embeddingProfiles, 'PLATFORM_MANAGED'],
    () => dataService.listPlatformEmbeddingProfiles(),
    { retry: false, refetchOnWindowFocus: true, ...config },
  );
}
