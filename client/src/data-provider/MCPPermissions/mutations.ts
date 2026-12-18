import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from '@lorehelm/data-provider';
import type { UseMutationResult } from '@tanstack/react-query';
import type {
  TMCPPermissionServer,
  TMCPPermissionStateResponse,
  TUpdateMCPPermissionRequest,
  TUpdateMCPLabelMembersRequest,
} from '@lorehelm/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';

export const useUpdateMCPServerLifecycleMutation = (): UseMutationResult<
  TMCPPermissionServer,
  unknown,
  { serverId: string; status: 'ACTIVE' | 'DISABLED' },
  unknown
> => {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateMCPPermissionState, 'server-lifecycle'], {
    mutationFn: ({ serverId, status }) =>
      dataService.updateMCPServerLifecycle(serverId, { status }),
    onSuccess: (_data, { serverId }) => {
      queryClient.invalidateQueries([QueryKeys.mcpPermissionServers]);
      queryClient.invalidateQueries([QueryKeys.mcpPermissionMembers, serverId]);
      queryClient.invalidateQueries([QueryKeys.mcpEnablement]);
      queryClient.invalidateQueries([QueryKeys.mcpServers]);
      queryClient.invalidateQueries([QueryKeys.mcpTools]);
    },
  });
};

export interface UpdateMCPPermissionVariables {
  serverId: string;
  payload: TUpdateMCPPermissionRequest;
}

export const useUpdateMCPPermissionMutation = (): UseMutationResult<
  TMCPPermissionStateResponse,
  unknown,
  UpdateMCPPermissionVariables,
  unknown
> => {
  const { user } = useAuthContext();
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateMCPPermissionState], {
    mutationFn: ({ serverId, payload }) => dataService.updateMCPPermissionState(serverId, payload),
    onSuccess: (data) => {
      queryClient.setQueryData(
        [
          QueryKeys.mcpPermissionState,
          data.server.id,
          data.principal.principalType,
          data.principal.principalId,
          user?.id,
          user?.tenantId,
        ],
        data,
      );
      queryClient.invalidateQueries([QueryKeys.mcpPermissionState]);
      queryClient.invalidateQueries([QueryKeys.mcpPermissionMembers, data.server.id]);
      queryClient.invalidateQueries([QueryKeys.mcpEnablement]);
      queryClient.invalidateQueries([QueryKeys.mcpServers]);
      queryClient.invalidateQueries([QueryKeys.mcpTools]);
    },
  });
};

export function useUpdateMCPPermissionLabelMembersMutation() {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateMCPPermissionState, 'label-members'], {
    mutationFn: ({
      serverId,
      payload,
    }: {
      serverId: string;
      payload: TUpdateMCPLabelMembersRequest;
    }) => dataService.updateMCPPermissionLabelMembers(serverId, payload),
    onSuccess: async (_data, { serverId }) => {
      await Promise.all([
        queryClient.invalidateQueries([QueryKeys.mcpPermissionState, serverId]),
        queryClient.invalidateQueries([QueryKeys.mcpPermissionMembers, serverId]),
        queryClient.invalidateQueries([QueryKeys.mcpEnablement]),
        queryClient.invalidateQueries([QueryKeys.mcpServers]),
        queryClient.invalidateQueries([QueryKeys.mcpTools]),
      ]);
    },
  });
}
