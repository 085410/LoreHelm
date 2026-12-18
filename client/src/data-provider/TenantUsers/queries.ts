import { useRecoilValue } from 'recoil';
import { useQuery } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type { UseQueryOptions } from '@tanstack/react-query';
import type {
  TListTenantUsersParams,
  TListTenantUsersResponse,
  TSearchTenantUsersParams,
  TSearchTenantUsersResponse,
} from '@lorehelm/data-provider';
import store from '~/store';

export const useTenantUsersQuery = (
  params: TListTenantUsersParams = {},
  config?: UseQueryOptions<TListTenantUsersResponse>,
) => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TListTenantUsersResponse>(
    [QueryKeys.tenantUsers, params],
    () => dataService.listTenantUsers(params),
    {
      retry: false,
      refetchOnWindowFocus: 'always',
      staleTime: 30_000,
      ...config,
      enabled: (config?.enabled ?? true) === true && queriesEnabled,
    },
  );
};

export const useTenantUserSearchQuery = (
  params: TSearchTenantUsersParams,
  config?: UseQueryOptions<TSearchTenantUsersResponse>,
) => {
  const queriesEnabled = useRecoilValue<boolean>(store.queriesEnabled);
  return useQuery<TSearchTenantUsersResponse>(
    [QueryKeys.tenantUsers, 'search', params],
    () => dataService.searchTenantUsers(params),
    {
      retry: false,
      refetchOnWindowFocus: 'always',
      staleTime: 30_000,
      ...config,
      enabled: (config?.enabled ?? true) === true && params.q.trim().length >= 2 && queriesEnabled,
    },
  );
};
