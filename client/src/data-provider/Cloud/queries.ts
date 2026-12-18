import { useAuthContext } from '~/hooks/AuthContext';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type {
  CloudInstall,
  CloudChange,
  CloudConnection,
  CloudMarketPage,
} from '@lorehelm/data-provider';

export function useCloudMarket(
  search: string,
  page: number,
  enabled = true,
  category = '',
  hosting: 'all' | 'hosted' | 'local' = 'all',
) {
  return useQuery(
    [QueryKeys.cloudMarket, search, page, category, hosting],
    () => dataService.cloudMarket(search, page, category, hosting),
    { staleTime: 60_000, retry: false, enabled },
  );
}
export function useCloudDetail(id?: string) {
  const client = useQueryClient();
  return useQuery(
    [QueryKeys.cloudMarket, 'detail', id],
    () => dataService.cloudListingDetail(id!),
    {
      staleTime: 60_000,
      retry: false,
      enabled: !!id,
      onSuccess: ({ listing }) => {
        if (!('availability' in listing)) return;
        client.setQueriesData<CloudMarketPage>(
          {
            queryKey: [QueryKeys.cloudMarket],
            predicate: (query) => query.queryKey[1] !== 'detail',
          },
          (page) =>
            page?.listings
              ? {
                  ...page,
                  listings: page.listings.map((row) => (row.id === listing.id ? listing : row)),
                }
              : page,
        );
      },
    },
  );
}
export function useCloudConnections() {
  const { user } = useAuthContext();
  return useQuery(
    [QueryKeys.cloudConnections, user?.tenantId, user?.id],
    dataService.cloudConnections,
    {
      retry: false,
      enabled: !!user?.id,
      refetchOnWindowFocus: true,
    },
  );
}
export function useCloudConnectionTools(connection: CloudConnection) {
  const { user } = useAuthContext();
  const client = useQueryClient();
  const connectionsKey = [QueryKeys.cloudConnections, user?.tenantId, user?.id];
  return useQuery(
    [
      ...connectionsKey,
      'tools',
      connection.id,
      connection.configRevision,
      connection.credentialRevision,
      connection.schemaRevision,
    ],
    async ({ signal }) => {
      const snapshot = await dataService.cloudConnectionTools(connection.id, signal);
      if (
        !signal?.aborted &&
        snapshot.id === connection.id &&
        (snapshot.configRevision !== connection.configRevision ||
          snapshot.credentialRevision !== connection.credentialRevision ||
          snapshot.schemaRevision !== connection.schemaRevision)
      ) {
        await client.invalidateQueries({ queryKey: connectionsKey, exact: true });
      }
      return snapshot;
    },
    { enabled: !!user?.id, staleTime: 30_000, retry: false },
  );
}
export function useCloudMutation() {
  const client = useQueryClient();
  return useMutation<
    CloudConnection | { removed: boolean },
    unknown,
    { install: CloudInstall } | { id: string; change: CloudChange } | { remove: string }
  >(
    (
      input: { install: CloudInstall } | { id: string; change: CloudChange } | { remove: string },
    ) => {
      if ('install' in input) return dataService.installCloudMCP(input.install);
      if ('remove' in input) return dataService.removeCloudMCP(input.remove);
      return dataService.changeCloudMCP(input.id, input.change);
    },
    { onSuccess: () => client.invalidateQueries([QueryKeys.cloudConnections]) },
  );
}
