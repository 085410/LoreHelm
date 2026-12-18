import { useRecoilValue } from 'recoil';
import { useQuery } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type { UseQueryOptions } from '@tanstack/react-query';
import type {
  TMCPPermissionPrincipal,
  TMCPPermissionMembers,
  TMCPPermissionServersResponse,
  TMCPPermissionStateResponse,
} from '@lorehelm/data-provider';
import store from '~/store';
import { useAuthContext } from '~/hooks/AuthContext';
import { recoverableRead } from '~/utils/errors';

export const useMCPManagementQuery = (enabled: boolean) => {
  const { user } = useAuthContext();
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery(
    [QueryKeys.mcpManagement, user?.tenantId, user?.id],
    ({ signal }) => dataService.getMCPManagement(signal),
    {
      ...recoverableRead,
      enabled: enabled && queriesEnabled && Boolean(user?.id),
      staleTime: 30_000,
    },
  );
};

export const useMCPPermissionServersQuery = (
  config?: UseQueryOptions<TMCPPermissionServersResponse>,
  metadataOnly = false,
  includePersonal = false,
) => {
  const { user } = useAuthContext();
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TMCPPermissionServersResponse>(
    [QueryKeys.mcpPermissionServers, user?.id, user?.tenantId, metadataOnly, includePersonal],
    () => dataService.listMCPPermissionServers(metadataOnly, includePersonal),
    {
      ...recoverableRead,
      // Lifecycle and health may change while an assistant editor is open.
      // A focus refresh reads only the management inventory; it never creates
      // an MCP transport or performs discovery.
      refetchOnWindowFocus: true,
      staleTime: 30_000,
      ...config,
      enabled: (config?.enabled ?? true) === true && queriesEnabled,
    },
  );
};

export const useMCPPermissionStateQuery = (
  serverId: string | null,
  principal: TMCPPermissionPrincipal | null,
  config?: UseQueryOptions<TMCPPermissionStateResponse>,
) => {
  const { user } = useAuthContext();
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TMCPPermissionStateResponse>(
    [
      QueryKeys.mcpPermissionState,
      serverId,
      principal?.principalType,
      principal?.principalId,
      user?.id,
      user?.tenantId,
    ],
    () => dataService.getMCPPermissionState(serverId ?? '', principal!),
    {
      ...recoverableRead,
      refetchOnWindowFocus: false,
      staleTime: 10_000,
      ...config,
      enabled:
        (config?.enabled ?? true) === true &&
        Boolean(user?.id) &&
        queriesEnabled &&
        serverId != null &&
        principal != null,
    },
  );
};

export const useMCPPermissionMembersQuery = (serverId: string) => {
  const { user } = useAuthContext();
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TMCPPermissionMembers>(
    [QueryKeys.mcpPermissionMembers, serverId, user?.id, user?.tenantId],
    () => dataService.getMCPPermissionMembers(serverId),
    { ...recoverableRead, enabled: Boolean(user?.id && queriesEnabled && serverId) },
  );
};
