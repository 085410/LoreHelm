import { useRecoilValue } from 'recoil';
import { useQuery } from '@tanstack/react-query';
import type { UseQueryOptions } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type {
  TMCPProductCatalogsResponse,
  TMCPProductDistributionResponse,
} from '@lorehelm/data-provider';
import store from '~/store';

export const useMCPProductCatalogsQuery = (
  config?: UseQueryOptions<TMCPProductCatalogsResponse>,
) => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TMCPProductCatalogsResponse>(
    [QueryKeys.mcpProductCatalogs],
    () => dataService.listMCPProductCatalogs(),
    {
      retry: false,
      refetchOnWindowFocus: false,
      ...config,
      enabled: (config?.enabled ?? true) && queriesEnabled,
    },
  );
};

export const useMCPProductDistributionQuery = (
  catalogId?: string,
  config?: UseQueryOptions<TMCPProductDistributionResponse>,
) => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TMCPProductDistributionResponse>(
    [QueryKeys.mcpProductDistribution, catalogId],
    () => dataService.getMCPProductDistribution(catalogId!),
    {
      retry: false,
      refetchOnWindowFocus: false,
      ...config,
      enabled: !!catalogId && (config?.enabled ?? true) && queriesEnabled,
    },
  );
};
