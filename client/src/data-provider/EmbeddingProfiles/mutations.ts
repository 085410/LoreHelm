import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from '@lorehelm/data-provider';
import type {
  TCreateEmbeddingProfileRequest,
  TDiscoverEmbeddingModelsRequest,
  TEmbeddingProfile,
  TEmbeddingProfileTestResult,
  TUpdateEmbeddingProfileRequest,
} from '@lorehelm/data-provider';

type EmbeddingProfileMode = boolean | 'platform';

function scopeFor(mode: EmbeddingProfileMode) {
  if (mode === 'platform') return 'PLATFORM_MANAGED';
  if (mode) return 'TENANT_SHARED';
  return 'PERSONAL';
}

export function useDiscoverEmbeddingModelsMutation(shared: EmbeddingProfileMode = false) {
  return useMutation([MutationKeys.discoverEmbeddingModels, scopeFor(shared)], {
    mutationFn: (payload: TDiscoverEmbeddingModelsRequest) => {
      if (shared === 'platform') return dataService.discoverPlatformEmbeddingModels(payload);
      if (shared) return dataService.discoverSharedEmbeddingModels(payload);
      return dataService.discoverEmbeddingModels(payload);
    },
  });
}

function upsertProfile(
  profiles: TEmbeddingProfile[] | undefined,
  profile: TEmbeddingProfile,
): TEmbeddingProfile[] {
  if (!profiles) {
    return [profile];
  }
  const index = profiles.findIndex(({ id }) => id === profile.id);
  if (index < 0) {
    return [profile, ...profiles];
  }
  return profiles.map((item) => (item.id === profile.id ? profile : item));
}

function applyTestResult(
  profile: TEmbeddingProfile,
  result: TEmbeddingProfileTestResult,
): TEmbeddingProfile {
  if (result.ok) {
    return {
      ...profile,
      status: result.status,
      dimensions: result.dimensions,
      lastTestedAt: result.lastTestedAt,
      configVersion: result.configVersion,
      embeddingFingerprint: result.embeddingFingerprint,
    };
  }
  if (result.code === 'STALE_PROFILE_CONFIGURATION') {
    return profile;
  }
  return {
    ...profile,
    status: result.status,
    lastTestedAt: result.lastTestedAt ?? profile.lastTestedAt,
  };
}

function updateTestCaches(
  queryClient: ReturnType<typeof useQueryClient>,
  profileId: string,
  result: TEmbeddingProfileTestResult,
  listKey: readonly unknown[] = [QueryKeys.embeddingProfiles],
): void {
  queryClient.setQueryData<TEmbeddingProfile[]>(listKey, (profiles) =>
    profiles?.map((profile) =>
      profile.id === profileId ? applyTestResult(profile, result) : profile,
    ),
  );
  queryClient.setQueryData<TEmbeddingProfile>([QueryKeys.embeddingProfile, profileId], (profile) =>
    profile ? applyTestResult(profile, result) : profile,
  );
}

export function useCreateEmbeddingProfileMutation(shared: EmbeddingProfileMode = false) {
  const queryClient = useQueryClient();
  const listKey = shared
    ? [QueryKeys.embeddingProfiles, scopeFor(shared)]
    : [QueryKeys.embeddingProfiles];
  return useMutation([MutationKeys.createEmbeddingProfile, scopeFor(shared)], {
    mutationFn: (payload: TCreateEmbeddingProfileRequest) => {
      if (shared === 'platform') return dataService.createPlatformEmbeddingProfile(payload);
      if (shared) return dataService.createSharedEmbeddingProfile(payload);
      return dataService.createEmbeddingProfile(payload);
    },
    onSuccess: (profile) => {
      queryClient.setQueryData<TEmbeddingProfile[]>(listKey, (profiles) =>
        upsertProfile(profiles, profile),
      );
      queryClient.setQueryData([QueryKeys.embeddingProfile, profile.id], profile);
      queryClient.invalidateQueries(listKey);
      queryClient.invalidateQueries([QueryKeys.embeddingProfile, profile.id]);
    },
  });
}

export function useUpdateEmbeddingProfileMutation(shared: EmbeddingProfileMode = false) {
  const queryClient = useQueryClient();
  const listKey = shared
    ? [QueryKeys.embeddingProfiles, scopeFor(shared)]
    : [QueryKeys.embeddingProfiles];
  return useMutation([MutationKeys.updateEmbeddingProfile, scopeFor(shared)], {
    mutationFn: ({
      profileId,
      payload,
    }: {
      profileId: string;
      payload: TUpdateEmbeddingProfileRequest;
    }) => {
      if (shared === 'platform') {
        return dataService.updatePlatformEmbeddingProfile(profileId, payload);
      }
      if (shared) return dataService.updateSharedEmbeddingProfile(profileId, payload);
      return dataService.updateEmbeddingProfile(profileId, payload);
    },
    onSuccess: (profile) => {
      queryClient.setQueryData<TEmbeddingProfile[]>(listKey, (profiles) =>
        upsertProfile(profiles, profile),
      );
      queryClient.setQueryData([QueryKeys.embeddingProfile, profile.id], profile);
      queryClient.invalidateQueries(listKey);
      queryClient.invalidateQueries([QueryKeys.embeddingProfile, profile.id]);
    },
  });
}

export function useDeleteEmbeddingProfileMutation(shared: EmbeddingProfileMode = false) {
  const queryClient = useQueryClient();
  const listKey = shared
    ? [QueryKeys.embeddingProfiles, scopeFor(shared)]
    : [QueryKeys.embeddingProfiles];
  return useMutation([MutationKeys.deleteEmbeddingProfile, scopeFor(shared)], {
    mutationFn: (profileId: string) => {
      if (shared === 'platform') return dataService.deletePlatformEmbeddingProfile(profileId);
      if (shared) return dataService.deleteSharedEmbeddingProfile(profileId);
      return dataService.deleteEmbeddingProfile(profileId);
    },
    onSuccess: (_data, profileId) => {
      queryClient.setQueryData<TEmbeddingProfile[]>(listKey, (profiles) =>
        profiles?.filter(({ id }) => id !== profileId),
      );
      queryClient.removeQueries([QueryKeys.embeddingProfile, profileId]);
      queryClient.invalidateQueries(listKey);
    },
  });
}

export function useTestEmbeddingProfileMutation(shared: EmbeddingProfileMode = false) {
  const queryClient = useQueryClient();
  const listKey = shared
    ? [QueryKeys.embeddingProfiles, scopeFor(shared)]
    : [QueryKeys.embeddingProfiles];
  return useMutation([MutationKeys.testEmbeddingProfile, scopeFor(shared)], {
    mutationFn: (profileId: string) => {
      if (shared === 'platform') return dataService.testPlatformEmbeddingProfile(profileId);
      if (shared) return dataService.testSharedEmbeddingProfile(profileId);
      return dataService.testEmbeddingProfile(profileId);
    },
    onSuccess: (result, profileId) => updateTestCaches(queryClient, profileId, result, listKey),
    onSettled: (_data, _error, profileId) => {
      queryClient.invalidateQueries(listKey);
      queryClient.invalidateQueries([QueryKeys.embeddingProfile, profileId]);
    },
  });
}
