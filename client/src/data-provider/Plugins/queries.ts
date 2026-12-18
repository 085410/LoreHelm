import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataService, QueryKeys, MutationKeys } from '@lorehelm/data-provider';
import type { PluginSearch } from '@lorehelm/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import { retryPluginQuery } from './status';

export function usePluginMarketDetail(slug: string) {
  const { user } = useAuthContext();
  return useQuery(
    [QueryKeys.pluginHub, 'detail', slug],
    ({ signal }) => dataService.getPluginMarketDetail(slug, signal),
    {
      enabled: Boolean(slug && user?.id),
      retry: retryPluginQuery,
      staleTime: 30000,
      refetchOnWindowFocus: false,
    },
  );
}

export function usePluginHub(
  input: PluginSearch,
  slug: string,
  chosenVersion: string,
  installedPage = 1,
  activeTab = 'market',
) {
  const { user } = useAuthContext();
  const client = useQueryClient();
  const owner = [user?.tenantId, user?.id];
  const inventory = useQuery(
    [QueryKeys.pluginHub, 'installed', ...owner, installedPage],
    ({ signal }) => dataService.getPersonalPlugins(installedPage, signal),
    { enabled: Boolean(user?.id), retry: retryPluginQuery, refetchOnWindowFocus: false },
  );
  const market = useQuery(
    [QueryKeys.pluginHub, 'market', input],
    ({ signal }) => dataService.searchPluginMarket(input, signal),
    {
      enabled: activeTab === 'market' && Boolean(user?.id),
      retry: retryPluginQuery,
      retryDelay: 800,
      staleTime: 30000,
      refetchInterval: 60000,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: true,
    },
  );
  const categories = useQuery(
    [QueryKeys.pluginHub, 'categories'],
    ({ signal }) => dataService.getPluginCategories(signal),
    {
      enabled: (activeTab === 'market' || Boolean(slug)) && Boolean(user?.id),
      retry: retryPluginQuery,
      retryDelay: 800,
      staleTime: 300000,
      refetchOnWindowFocus: false,
    },
  );
  const externalIds = market.data?.items.map((item) => item.externalId) ?? [];
  const statuses = useQuery(
    [QueryKeys.pluginHub, 'statuses', ...owner, externalIds],
    ({ signal }) => dataService.getPersonalPluginStatuses(externalIds, signal),
    {
      enabled: activeTab === 'market' && Boolean(user?.id) && externalIds.length > 0,
      retry: retryPluginQuery,
      refetchOnWindowFocus: false,
    },
  );
  const detail = usePluginMarketDetail(slug);
  const selection = useQuery(
    [QueryKeys.pluginHub, 'selection', ...owner, slug],
    ({ signal }) => dataService.getPersonalPluginForSlug(slug, signal),
    { enabled: Boolean(slug && user?.id), retry: retryPluginQuery, refetchOnWindowFocus: false },
  );
  const current = selection.isSuccess
    ? (selection.data?.installation ?? undefined)
    : inventory.data?.installations.find((row) => row.externalId === slug);
  const version = chosenVersion || current?.version || detail.data?.item.version || '';
  const installedId = current?.version === version ? current.id : undefined;
  const preview = useQuery(
    [QueryKeys.pluginHub, 'files', slug, version],
    ({ signal }) => dataService.getPluginMarketFiles(slug, version, signal),
    { enabled: Boolean(slug && version && !installedId), retry: false },
  );
  const body = useQuery(
    [QueryKeys.pluginHub, 'body', ...owner, installedId, version],
    ({ signal }) => dataService.getPersonalPluginBody(installedId!, version, signal),
    { enabled: Boolean(installedId), retry: false },
  );
  type Action =
    | { type: 'install'; slug: string; version: string }
    | { type: 'update'; id: string; revision: number; version: string }
    | { type: 'enable'; id: string; revision: number; enabled: boolean }
    | { type: 'uninstall'; id: string; revision: number };
  const mutation = useMutation(
    (action: Action) => {
      if (action.type === 'install')
        return dataService.installPersonalPlugin(action.slug, action.version).then(() => undefined);
      if (action.type === 'uninstall')
        return dataService.uninstallPersonalPlugin(action.id, action.revision);
      const change =
        action.type === 'update'
          ? { revision: action.revision, version: action.version }
          : { revision: action.revision, enabled: action.enabled };
      return dataService.changePersonalPlugin(action.id, change).then(() => undefined);
    },
    {
      mutationKey: [MutationKeys.pluginHub, ...owner],
      retry: false,
      onSuccess: async () => {
        await client.invalidateQueries([QueryKeys.pluginHub, 'installed', ...owner]);
        await client.invalidateQueries([QueryKeys.pluginHub, 'body', ...owner]);
        await client.invalidateQueries([QueryKeys.pluginHub, 'selection', ...owner]);
        await client.invalidateQueries([QueryKeys.pluginHub, 'statuses', ...owner]);
      },
    },
  );
  return {
    inventory,
    statuses,
    market,
    categories,
    detail,
    preview,
    body,
    mutation,
    selection,
    current,
    version,
  };
}
