import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type {
  TMCPNetworkPoliciesResponse,
  TMCPNetworkPolicyTenantsResponse,
} from '@lorehelm/data-provider';

export function useMCPNetworkPoliciesQuery(config?: UseQueryOptions<TMCPNetworkPoliciesResponse>) {
  return useQuery<TMCPNetworkPoliciesResponse>(
    [QueryKeys.mcpNetworkPolicies],
    () => dataService.listMCPNetworkPolicies(),
    { retry: false, ...config },
  );
}

export function useMCPNetworkPolicyTenantsQuery(
  config?: UseQueryOptions<TMCPNetworkPolicyTenantsResponse>,
) {
  return useQuery<TMCPNetworkPolicyTenantsResponse>(
    [QueryKeys.mcpNetworkPolicyTenants],
    () => dataService.listMCPNetworkPolicyTenants(),
    { retry: false, ...config },
  );
}
