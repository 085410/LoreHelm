import { useRecoilValue } from 'recoil';
import { useQuery } from '@tanstack/react-query';
import type { UseQueryOptions } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type { TCurrentTenantResponse, TListTenantsResponse } from '@lorehelm/data-provider';
import store from '~/store';

export const useCurrentTenantQuery = (config?: UseQueryOptions<TCurrentTenantResponse>) => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TCurrentTenantResponse>(
    [QueryKeys.currentTenant],
    () => dataService.getCurrentTenant(),
    {
      retry: false,
      refetchOnWindowFocus: 'always',
      ...config,
      enabled: (config?.enabled ?? true) === true && queriesEnabled,
    },
  );
};

export const useTenantsQuery = (config?: UseQueryOptions<TListTenantsResponse>) => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TListTenantsResponse>([QueryKeys.tenants], () => dataService.listTenants(), {
    retry: false,
    refetchOnWindowFocus: 'always',
    staleTime: 30_000,
    ...config,
    enabled: (config?.enabled ?? true) === true && queriesEnabled,
  });
};

export const useLorePierTenantMembers = (tenantId: string, query: string, enabled: boolean) => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery(
    [QueryKeys.LorePierTenantMembers, tenantId, query],
    () => dataService.listLorePierTenantMembers(tenantId, query),
    { enabled: enabled && queriesEnabled, retry: false },
  );
};
