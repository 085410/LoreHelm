import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from '@lorehelm/data-provider';
import type { UseMutationResult } from '@tanstack/react-query';
import type {
  TCreateTenantUserRequest,
  TCreateTenantUserResponse,
  TUpdateTenantUserLifecycleRequest,
  TUpdateTenantUserRoleRequest,
  TUpdateTenantUserRoleResponse,
} from '@lorehelm/data-provider';

export const useCreateTenantUserMutation = (): UseMutationResult<
  TCreateTenantUserResponse,
  unknown,
  TCreateTenantUserRequest,
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.createTenantUser], {
    mutationFn: (payload: TCreateTenantUserRequest) => dataService.createTenantUser(payload),
    onSuccess: () => queryClient.invalidateQueries([QueryKeys.tenantUsers]),
  });
};

export const useUpdateTenantUserRoleMutation = (): UseMutationResult<
  TUpdateTenantUserRoleResponse,
  unknown,
  TUpdateTenantUserRoleRequest,
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateTenantUserRole], {
    mutationFn: (payload: TUpdateTenantUserRoleRequest) =>
      dataService.updateTenantUserRole(payload),
    onSuccess: () => queryClient.invalidateQueries([QueryKeys.tenantUsers]),
  });
};

export const useUpdateTenantUserLifecycleMutation = () => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateTenantUserLifecycle], {
    mutationFn: (payload: TUpdateTenantUserLifecycleRequest) =>
      dataService.updateTenantUserLifecycle(payload),
    onSuccess: () => queryClient.invalidateQueries([QueryKeys.tenantUsers]),
  });
};

export const useDeleteTenantUserMutation = () => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.deleteTenantUser], {
    mutationFn: (userId: string) => dataService.deleteTenantUser(userId),
    onSuccess: async () => {
      await queryClient.invalidateQueries([QueryKeys.tenantUsers]);
      await queryClient.invalidateQueries([QueryKeys.tenantRoleLabels]);
    },
  });
};
