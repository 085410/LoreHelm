import { QueryKeys } from '@lorehelm/data-provider';
import type { QueryClient } from '@tanstack/react-query';
import type { TMCPStateScope } from '@lorehelm/data-provider';

export const MCP_STATE_QUERY_KEYS: Record<TMCPStateScope, QueryKeys[]> = {
  enablement: [
    QueryKeys.mcpEnablement,
    QueryKeys.mcpServers,
    QueryKeys.mcpTools,
    QueryKeys.assistantOverview,
  ],
  authorization: [
    QueryKeys.mcpEnablement,
    QueryKeys.mcpServers,
    QueryKeys.mcpTools,
    QueryKeys.mcpPermissionState,
    QueryKeys.mcpPermissionMembers,
    QueryKeys.mcpPermissionServers,
    QueryKeys.assistantOverview,
  ],
  server: [
    QueryKeys.mcpServers,
    QueryKeys.mcpServer,
    QueryKeys.mcpTools,
    QueryKeys.mcpConnectionStatus,
    QueryKeys.mcpEnablement,
    QueryKeys.mcpPermissionServers,
    QueryKeys.mcpPermissionState,
    QueryKeys.mcpPermissionMembers,
    QueryKeys.agentInventory,
    QueryKeys.businessSkillCapabilityTools,
    QueryKeys.businessSkillCapabilityMappings,
    QueryKeys.businessSkillCapabilities,
    QueryKeys.businessSkills,
    QueryKeys.businessSkill,
    QueryKeys.assistantOverview,
  ],
  catalog: [
    QueryKeys.mcpProductCatalogs,
    QueryKeys.mcpProductDistribution,
    QueryKeys.agentProductMCPInventory,
    QueryKeys.mcpPermissionServers,
    QueryKeys.mcpPermissionState,
    QueryKeys.mcpPermissionMembers,
    QueryKeys.mcpEnablement,
    QueryKeys.mcpTools,
    QueryKeys.mcpServers,
    QueryKeys.mcpServer,
    QueryKeys.agentInventory,
    QueryKeys.businessSkillCapabilityTools,
    QueryKeys.businessSkillCapabilityMappings,
    QueryKeys.businessSkillCapabilities,
    QueryKeys.businessSkills,
    QueryKeys.businessSkill,
    QueryKeys.assistantOverview,
  ],
  entitlement: [
    QueryKeys.mcpProductDistribution,
    QueryKeys.mcpPermissionServers,
    QueryKeys.mcpPermissionState,
    QueryKeys.mcpPermissionMembers,
    QueryKeys.mcpEnablement,
    QueryKeys.mcpTools,
    QueryKeys.mcpServers,
    QueryKeys.businessSkillCapabilityTools,
    QueryKeys.businessSkillCapabilityMappings,
    QueryKeys.businessSkillCapabilities,
    QueryKeys.businessSkills,
    QueryKeys.businessSkill,
    QueryKeys.assistantOverview,
  ],
  network_policy: [
    QueryKeys.mcpNetworkPolicies,
    QueryKeys.mcpConnectionStatus,
    QueryKeys.mcpServers,
    QueryKeys.mcpTools,
  ],
  feature_permission: [QueryKeys.mcpEnablement, QueryKeys.mcpTools, QueryKeys.mcpServers],
};

const ALL_MCP_STATE_SCOPES = Object.keys(MCP_STATE_QUERY_KEYS) as TMCPStateScope[];

export function invalidateMCPStateQueries(
  queryClient: QueryClient,
  scope?: TMCPStateScope | null,
): void {
  const keys =
    scope && MCP_STATE_QUERY_KEYS[scope]
      ? MCP_STATE_QUERY_KEYS[scope]
      : ALL_MCP_STATE_SCOPES.flatMap((item) => MCP_STATE_QUERY_KEYS[item]);
  const unique = [...new Set([...keys, QueryKeys.mcpDirectory])];
  for (const key of unique) {
    void queryClient.invalidateQueries([key]);
  }
}
