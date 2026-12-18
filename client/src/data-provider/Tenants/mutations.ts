import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { UseMutationResult } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from '@lorehelm/data-provider';
import type {
  TCreateTenantRequest,
  TCreateTenantResponse,
  TUpdateTenantStatusRequest,
  TUpdateTenantStatusResponse,
  TUpdateTenantProfileRequest,
  TUpdateTenantProfileResponse,
} from '@lorehelm/data-provider';

export const useCreateTenantMutation = (): UseMutationResult<
  TCreateTenantResponse,
  unknown,
  TCreateTenantRequest,
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.createTenant], {
    mutationFn: (payload: TCreateTenantRequest) => dataService.createTenant(payload),
    onSuccess: () => queryClient.invalidateQueries([QueryKeys.tenants]),
  });
};

export const useUpdateTenantProfileMutation = (): UseMutationResult<
  TUpdateTenantProfileResponse,
  unknown,
  TUpdateTenantProfileRequest,
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateTenantProfile], {
    mutationFn: dataService.updateTenantProfile,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries([QueryKeys.tenants]),
        queryClient.invalidateQueries([QueryKeys.currentTenant]),
      ]);
    },
  });
};

export const useUpdateTenantStatusMutation = (): UseMutationResult<
  TUpdateTenantStatusResponse,
  unknown,
  TUpdateTenantStatusRequest,
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateTenantStatus], {
    mutationFn: (payload: TUpdateTenantStatusRequest) => dataService.updateTenantStatus(payload),
    onSuccess: () => queryClient.invalidateQueries([QueryKeys.tenants]),
  });
};

export const useDeleteTenantMutation = (): UseMutationResult<
  { status: 'RUNNING' },
  unknown,
  string,
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.deleteTenant], {
    mutationFn: (tenantId: string) => dataService.deleteTenant(tenantId),
    onSuccess: () => queryClient.invalidateQueries([QueryKeys.tenants]),
  });
};
