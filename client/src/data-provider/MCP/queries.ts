import { useQuery, UseQueryOptions, QueryObserverResult } from '@tanstack/react-query';
import { QueryKeys, dataService } from '@lorehelm/data-provider';
import type * as t from '@lorehelm/data-provider';

/**
 * Hook for fetching all accessible MCP servers with permission metadata
 */
export const useMCPServersQuery = <TData = t.MCPServersListResponse>(
  config?: UseQueryOptions<t.MCPServersListResponse, unknown, TData>,
): QueryObserverResult<TData> => {
  return useQuery<t.MCPServersListResponse, unknown, TData>(
    [QueryKeys.mcpServers],
    () => dataService.getMCPServers(),
    {
      staleTime: 30 * 1000, // 30 seconds — short enough to pick up servers that finish initializing after first load
      refetchOnWindowFocus: true,
      refetchOnReconnect: false,
      refetchOnMount: true,
      retry: false,
      ...config,
    },
  );
};

export const useMCPServerQuery = (
  serverName?: string,
  config?: UseQueryOptions<t.MCPServerDBObjectResponse>,
) => {
  return useQuery<t.MCPServerDBObjectResponse>(
    [QueryKeys.mcpServer, serverName],
    () => dataService.getMCPServer(serverName!),
    { enabled: Boolean(serverName), retry: false, ...config },
  );
};

/**
 * Hook for fetching MCP-specific tools
 * @param config - React Query configuration
 * @returns MCP servers with their tools
 */
export const useMCPToolsQuery = <TData = t.MCPServersResponse>(
  config?: UseQueryOptions<t.MCPServersResponse, unknown, TData>,
): QueryObserverResult<TData> => {
  return useQuery<t.MCPServersResponse, unknown, TData>(
    [QueryKeys.mcpTools],
    () => dataService.getMCPTools(),
    {
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
      staleTime: 5 * 60 * 1000, // 5 minutes
      ...config,
    },
  );
};

/** Security-authorized MCP servers/tools plus this user's persisted enablement. */
export const useMCPEnablementQuery = <TData = t.TMCPEnablementResponse>(
  config?: UseQueryOptions<t.TMCPEnablementResponse, unknown, TData>,
): QueryObserverResult<TData> => {
  return useQuery<t.TMCPEnablementResponse, unknown, TData>(
    [QueryKeys.mcpEnablement],
    ({ signal }) => dataService.getMCPEnablement(signal),
    {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: false,
      ...config,
    },
  );
};
