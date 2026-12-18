import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from '@lorehelm/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';

export function useTenantRoleLabelsQuery(config: { enabled?: boolean } = {}) {
  const { user } = useAuthContext();
  return useQuery(
    [QueryKeys.tenantRoleLabels, user?.tenantId, user?.id],
    dataService.listTenantRoleLabels,
    {
      enabled: Boolean(user?.id && config.enabled !== false),
      retry: false,
      staleTime: 15_000,
    },
  );
}

export function useTenantRoleLabelMembersQuery(labelId: string, q: string, offset: number) {
  const { user } = useAuthContext();
  return useQuery(
    [QueryKeys.tenantRoleLabels, user?.tenantId, user?.id, 'members', labelId, q, offset],
    () => dataService.listTenantRoleLabelMembers(labelId, { q, offset, limit: 30 }),
    { enabled: Boolean(user?.id && labelId), retry: false },
  );
}

function useRoleLabelMutation<TInput, TData>(
  name: string,
  mutate: (input: TInput) => Promise<TData>,
) {
  const client = useQueryClient();
  return useMutation([MutationKeys.updateTenantRoleLabels, name], mutate, {
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries([QueryKeys.tenantRoleLabels]),
        client.invalidateQueries([QueryKeys.mcpPermissionMembers]),
        client.invalidateQueries([QueryKeys.mcpPermissionState]),
        client.invalidateQueries([QueryKeys.agents]),
        client.invalidateQueries([QueryKeys.agentInventory]),
      ]);
    },
  });
}

export const useCreateTenantRoleLabelMutation = () =>
  useRoleLabelMutation('create', dataService.createTenantRoleLabel);
export const useRenameTenantRoleLabelMutation = () =>
  useRoleLabelMutation('rename', dataService.renameTenantRoleLabel);
export const useDeleteTenantRoleLabelMutation = () =>
  useRoleLabelMutation('delete', dataService.deleteTenantRoleLabel);
export const useAssignTenantRoleLabelMutation = () =>
  useRoleLabelMutation('assign', dataService.assignTenantRoleLabel);
