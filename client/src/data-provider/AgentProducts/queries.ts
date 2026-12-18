import { useRecoilValue } from 'recoil';
import { useQuery } from '@tanstack/react-query';
import type { UseQueryOptions } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type {
  TAgentProductCatalogsResponse,
  TAgentProductDistributionResponse,
  TAgentProductMCPInventoryResponse,
} from '@lorehelm/data-provider';
import store from '~/store';
import { useAuthContext } from '~/hooks/AuthContext';

export const useAgentProductCatalogsQuery = (
  config?: UseQueryOptions<TAgentProductCatalogsResponse>,
) => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TAgentProductCatalogsResponse>(
    [QueryKeys.agentProductCatalogs],
    () => dataService.listAgentProductCatalogs(),
    {
      retry: false,
      refetchOnWindowFocus: false,
      ...config,
      enabled: (config?.enabled ?? true) && queriesEnabled,
    },
  );
};

export const useAgentProductMCPInventoryQuery = (
  config?: UseQueryOptions<TAgentProductMCPInventoryResponse>,
) => {
  const { user } = useAuthContext();
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TAgentProductMCPInventoryResponse>(
    [QueryKeys.agentProductMCPInventory, user?.tenantId, user?.id],
    () => dataService.getAgentProductMCPInventory(),
    {
      retry: false,
      // The catalog lifecycle and health can change while an official-assistant
      // editor is open.  Treat refocusing that editor as a fresh control-plane
      // read; this never performs MCP discovery or creates a transport.
      refetchOnWindowFocus: true,
      ...config,
      enabled: (config?.enabled ?? true) && queriesEnabled,
    },
  );
};

export const useAgentProductDistributionQuery = (
  catalogId?: string,
  config?: UseQueryOptions<TAgentProductDistributionResponse>,
) => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TAgentProductDistributionResponse>(
    [QueryKeys.agentProductDistribution, catalogId],
    () => dataService.getAgentProductDistribution(catalogId!),
    {
      retry: false,
      refetchOnWindowFocus: false,
      ...config,
      enabled: !!catalogId && (config?.enabled ?? true) && queriesEnabled,
    },
  );
};
