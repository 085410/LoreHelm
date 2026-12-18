import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type { MCPDirectoryCategory, MCPDirectoryResponse } from '@lorehelm/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';

export function useMCPDirectoryQuery(enabled: boolean) {
  const { user } = useAuthContext();
  return useQuery(
    [QueryKeys.mcpDirectory, user?.tenantId, user?.id],
    () => dataService.getMCPDirectory(),
    { enabled, staleTime: 0, refetchInterval: 30000, refetchOnWindowFocus: true, retry: false },
  );
}

export function useMCPDirectoryCategoryMutation() {
  const client = useQueryClient();
  const { user } = useAuthContext();
  return useMutation(
    ({ serverId, category }: { serverId: string; category: MCPDirectoryCategory }) =>
      dataService.updateMCPDirectoryCategory(serverId, { category }),
    {
      onSuccess: ({ serverId, category }) => {
        client.setQueryData<MCPDirectoryResponse>(
          [QueryKeys.mcpDirectory, user?.tenantId, user?.id],
          (previous) =>
            previous && {
              ...previous,
              servers: previous.servers.map((server) =>
                server.serverId === serverId ? { ...server, category } : server,
              ),
            },
        );
        void client.invalidateQueries([QueryKeys.mcpDirectory, user?.tenantId, user?.id]);
      },
      onError: () => {
        void client.invalidateQueries([QueryKeys.mcpDirectory, user?.tenantId, user?.id]);
      },
    },
  );
}
