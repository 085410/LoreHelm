import { useBusinessSkillScope } from './scope';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from '@lorehelm/data-provider';
import type {
  TBusinessSkillInput,
  TCapabilityCatalogItem,
  TCapabilityInput,
  TCapabilityMappingInput,
  TContextDimensionInput,
} from '@lorehelm/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';

const invalidate = (
  queryClient: ReturnType<typeof useQueryClient>,
  scope: 'PLATFORM' | 'TENANT' | undefined,
  tenantId: string | undefined,
  userId: string | undefined,
  id?: string,
) => {
  queryClient.invalidateQueries([QueryKeys.businessSkills, scope, tenantId, userId]);
  queryClient.invalidateQueries([QueryKeys.businessSkillBindings, scope, tenantId, userId]);
  queryClient.invalidateQueries([QueryKeys.agentInventory]);
  queryClient.invalidateQueries([QueryKeys.assistantOverview]);
  if (id) {
    queryClient.invalidateQueries([QueryKeys.businessSkill, id, scope, tenantId, userId]);
  }
};

const useBusinessSkillMutationScope = (scopeOverride?: 'PLATFORM' | 'TENANT') => {
  const routeScope = useBusinessSkillScope();
  const { user } = useAuthContext();
  return {
    scope: scopeOverride ?? routeScope,
    tenantId: user?.tenantId,
    userId: user?.id,
  };
};

export const useCreateBusinessSkillMutation = (scopeOverride?: 'PLATFORM' | 'TENANT') => {
  const queryClient = useQueryClient();
  const { scope, tenantId, userId } = useBusinessSkillMutationScope(scopeOverride);
  return useMutation([MutationKeys.createBusinessSkill], {
    mutationFn: (payload: TBusinessSkillInput) => dataService.createBusinessSkill(payload, scope),
    onSuccess: () => invalidate(queryClient, scope, tenantId, userId),
  });
};

export const useUpdateBusinessSkillMutation = (scopeOverride?: 'PLATFORM' | 'TENANT') => {
  const queryClient = useQueryClient();
  const { scope, tenantId, userId } = useBusinessSkillMutationScope(scopeOverride);
  return useMutation([MutationKeys.updateBusinessSkill], {
    mutationFn: ({ id, payload }: { id: string; payload: TBusinessSkillInput }) =>
      dataService.updateBusinessSkill(id, payload, scope),
    onSuccess: (_data, variables) => invalidate(queryClient, scope, tenantId, userId, variables.id),
  });
};

export const usePublishBusinessSkillMutation = (scopeOverride?: 'PLATFORM' | 'TENANT') => {
  const queryClient = useQueryClient();
  const { scope, tenantId, userId } = useBusinessSkillMutationScope(scopeOverride);
  return useMutation([MutationKeys.publishBusinessSkill], {
    mutationFn: (id: string) => dataService.publishBusinessSkill(id, scope),
    onSuccess: (_data, id) => invalidate(queryClient, scope, tenantId, userId, id),
  });
};

export const useDisableBusinessSkillMutation = (scopeOverride?: 'PLATFORM' | 'TENANT') => {
  const queryClient = useQueryClient();
  const { scope, tenantId, userId } = useBusinessSkillMutationScope(scopeOverride);
  return useMutation([MutationKeys.disableBusinessSkill], {
    mutationFn: (id: string) => dataService.disableBusinessSkill(id, scope),
    onSuccess: (_data, id) => invalidate(queryClient, scope, tenantId, userId, id),
  });
};

export const useEnableBusinessSkillMutation = (scopeOverride?: 'PLATFORM' | 'TENANT') => {
  const queryClient = useQueryClient();
  const { scope, tenantId, userId } = useBusinessSkillMutationScope(scopeOverride);
  return useMutation([MutationKeys.enableBusinessSkill], {
    mutationFn: (id: string) => dataService.enableBusinessSkill(id, scope),
    onSuccess: (_data, id) => invalidate(queryClient, scope, tenantId, userId, id),
  });
};

export const useDeleteBusinessSkillMutation = (scopeOverride?: 'PLATFORM' | 'TENANT') => {
  const queryClient = useQueryClient();
  const { scope, tenantId, userId } = useBusinessSkillMutationScope(scopeOverride);
  return useMutation([MutationKeys.deleteBusinessSkill], {
    mutationFn: (id: string) => dataService.deleteBusinessSkill(id, scope),
    onSuccess: (_data, id) => {
      queryClient.removeQueries([QueryKeys.businessSkill, id, scope, tenantId, userId]);
      invalidate(queryClient, scope, tenantId, userId);
    },
  });
};

export const useDiscardBusinessSkillDraftMutation = (scopeOverride?: 'PLATFORM' | 'TENANT') => {
  const queryClient = useQueryClient();
  const { scope, tenantId, userId } = useBusinessSkillMutationScope(scopeOverride);
  return useMutation([MutationKeys.discardBusinessSkillDraft], {
    mutationFn: (id: string) => dataService.discardBusinessSkillDraft(id, scope),
    onSuccess: (_data, id) => invalidate(queryClient, scope, tenantId, userId, id),
  });
};

const invalidateCapabilities = (
  queryClient: ReturnType<typeof useQueryClient>,
  scope: 'PLATFORM' | 'TENANT',
) => {
  queryClient.invalidateQueries([QueryKeys.businessSkills]);
  queryClient.invalidateQueries([QueryKeys.assistantOverview]);
  queryClient.invalidateQueries([QueryKeys.businessSkillCapabilities, scope]);
  queryClient.invalidateQueries([QueryKeys.businessSkillCapabilityMappings, scope]);
  queryClient.invalidateQueries([QueryKeys.businessSkillCapabilityTools, scope]);
  queryClient.invalidateQueries({
    predicate: (query) =>
      query.queryKey[0] === QueryKeys.businessSkill && query.queryKey[2] === scope,
  });
};

export const useCreateBusinessSkillCapabilityMutation = (scope: 'PLATFORM' | 'TENANT') => {
  const queryClient = useQueryClient();
  const { user } = useAuthContext();
  return useMutation([MutationKeys.createBusinessSkillCapability], {
    mutationFn: (payload: TCapabilityInput) =>
      dataService.createBusinessSkillCapability(payload, scope),
    onSuccess: (created) => {
      queryClient.setQueryData<{ capabilities: TCapabilityCatalogItem[] }>(
        [QueryKeys.businessSkillCapabilities, scope, true, false, user?.tenantId, user?.id],
        (current) => ({
          capabilities: [
            created,
            ...(current?.capabilities ?? []).filter((item) => item.key !== created.key),
          ],
        }),
      );
      invalidateCapabilities(queryClient, scope);
    },
  });
};

export const useUpdateBusinessSkillCapabilityMutation = (scope: 'PLATFORM' | 'TENANT') => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateBusinessSkillCapability], {
    mutationFn: ({ id, payload }: { id: string; payload: TCapabilityInput }) =>
      dataService.updateBusinessSkillCapability(id, payload, scope),
    onSuccess: () => invalidateCapabilities(queryClient, scope),
  });
};

export const useSetBusinessSkillCapabilityStatusMutation = (scope: 'PLATFORM' | 'TENANT') => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateBusinessSkillCapability], {
    mutationFn: ({
      id,
      status,
      version,
    }: {
      id: string;
      status: 'ACTIVE' | 'DISABLED';
      version: number;
    }) => dataService.setBusinessSkillCapabilityStatus(id, { status, version }, scope),
    onSuccess: () => invalidateCapabilities(queryClient, scope),
  });
};

export const useDeleteBusinessSkillCapabilityMutation = (scope: 'PLATFORM' | 'TENANT') => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.deleteBusinessSkillCapability], {
    mutationFn: ({ id, version }: { id: string; version: number }) =>
      dataService.deleteBusinessSkillCapability(id, version, scope),
    onSuccess: () => invalidateCapabilities(queryClient, scope),
  });
};

export const useAddBusinessSkillCapabilityMappingMutation = (scope: 'PLATFORM' | 'TENANT') => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateBusinessSkillCapabilityMapping], {
    mutationFn: ({
      key,
      payload,
    }: {
      key: string;
      payload: TCapabilityMappingInput | { mappings: TCapabilityMappingInput[] };
    }) => dataService.addBusinessSkillCapabilityMapping(key, payload, scope),
    onSuccess: () => invalidateCapabilities(queryClient, scope),
  });
};

export const useUpdateBusinessSkillCapabilityMappingMutation = (scope: 'PLATFORM' | 'TENANT') => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateBusinessSkillCapabilityMapping], {
    mutationFn: ({ id, payload }: { id: string; payload: TCapabilityMappingInput }) =>
      dataService.updateBusinessSkillCapabilityMapping(id, payload, scope),
    onSuccess: () => invalidateCapabilities(queryClient, scope),
  });
};

export const useDeleteBusinessSkillCapabilityMappingMutation = (scope: 'PLATFORM' | 'TENANT') => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateBusinessSkillCapabilityMapping], {
    mutationFn: ({ id, version }: { id: string; version: number }) =>
      dataService.deleteBusinessSkillCapabilityMapping(id, version, scope),
    onSuccess: () => invalidateCapabilities(queryClient, scope),
  });
};

export const useSyncBusinessSkillCapabilityToolsMutation = (scope: 'PLATFORM' | 'TENANT') => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateBusinessSkillCapabilityMapping], {
    mutationFn: (providerId: string) =>
      dataService.syncBusinessSkillCapabilityTools(providerId, scope),
    onSuccess: () => invalidateCapabilities(queryClient, scope),
  });
};

const invalidateDimensions = (queryClient: ReturnType<typeof useQueryClient>, scopeKey: string) =>
  queryClient.invalidateQueries([QueryKeys.businessSkillContextDimensions, scopeKey]);

export const useCreateBusinessSkillContextDimensionMutation = (
  scopeKey: string,
  scopeOverride?: 'PLATFORM' | 'TENANT',
) => {
  const queryClient = useQueryClient();
  const routeScope = useBusinessSkillScope();
  const scope = scopeOverride ?? routeScope;
  return useMutation([MutationKeys.createBusinessSkillContextDimension], {
    mutationFn: (payload: TContextDimensionInput) =>
      dataService.createBusinessSkillContextDimension(payload, scope),
    onSuccess: () => invalidateDimensions(queryClient, scopeKey),
  });
};

export const useUpdateBusinessSkillContextDimensionMutation = (
  scopeKey: string,
  scopeOverride?: 'PLATFORM' | 'TENANT',
) => {
  const queryClient = useQueryClient();
  const routeScope = useBusinessSkillScope();
  const scope = scopeOverride ?? routeScope;
  return useMutation([MutationKeys.updateBusinessSkillContextDimension], {
    mutationFn: ({ id, payload }: { id: string; payload: TContextDimensionInput }) =>
      dataService.updateBusinessSkillContextDimension(id, payload, scope),
    onSuccess: () => invalidateDimensions(queryClient, scopeKey),
  });
};

export const useDisableBusinessSkillContextDimensionMutation = (
  scopeKey: string,
  scopeOverride?: 'PLATFORM' | 'TENANT',
) => {
  const queryClient = useQueryClient();
  const routeScope = useBusinessSkillScope();
  const scope = scopeOverride ?? routeScope;
  return useMutation([MutationKeys.disableBusinessSkillContextDimension], {
    mutationFn: (id: string) => dataService.disableBusinessSkillContextDimension(id, scope),
    onSuccess: () => invalidateDimensions(queryClient, scopeKey),
  });
};
