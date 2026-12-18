import { createContext, useContext } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import { useGetStartupConfig } from '../Endpoints';

export function useOntologyMaintenance() {
  const { data } = useGetStartupConfig();
  return data?.ontologyMaintenance !== false;
}

export const RemoteWikiSourceContext = createContext<string | undefined>(undefined);

export function useRemoteKnowledgeSourceId() {
  const [params] = useSearchParams();
  return useContext(RemoteWikiSourceContext) ?? (params.get('source') || undefined);
}

export function useRemoteKnowledgeScope() {
  const { user } = useAuthContext();
  const sourceId = useRemoteKnowledgeSourceId();
  return [QueryKeys.remoteKnowledge, user?.tenantId, user?.id, sourceId || 'default'];
}

const options = { retry: false, staleTime: 60_000, refetchOnWindowFocus: false };

export function useRemoteKnowledgeSourcesQuery(
  enabled = true,
  purpose: 'browse' | 'enhance' = 'browse',
) {
  const { user } = useAuthContext();
  return useQuery(
    [QueryKeys.remoteKnowledge, user?.tenantId, user?.id, 'catalog', purpose],
    () => dataService.getRemoteKnowledgeSources(purpose),
    { ...options, enabled: Boolean(enabled && user?.id) },
  );
}

export function useRemoteKnowledgeConnection(enabled: boolean) {
  const { user } = useAuthContext();
  return useQuery(
    [QueryKeys.remoteKnowledge, user?.tenantId, user?.id, 'connection'],
    dataService.getRemoteKnowledgeConnection,
    { ...options, enabled: Boolean(enabled && user?.id) },
  );
}

export function useRemoteKnowledgeSourceQuery(
  sourceId?: string,
  enabled = true,
  refetchOnMount: true | 'always' = true,
) {
  const scope = useRemoteKnowledgeScope();
  const selectedSourceId = useRemoteKnowledgeSourceId();
  const id = sourceId ?? selectedSourceId;
  return useQuery(
    [...scope.slice(0, 3), id || 'default', 'source'],
    () => dataService.getRemoteKnowledgeSource(id),
    { ...options, refetchOnMount, enabled: Boolean(enabled && id && scope[2]) },
  );
}

export function useRefreshRemoteKnowledge() {
  const scope = useRemoteKnowledgeScope();
  const client = useQueryClient();
  return () => client.invalidateQueries(scope.slice(0, 3));
}

export function useRemoteWikiStats() {
  const scope = useRemoteKnowledgeScope();
  const sourceId = useRemoteKnowledgeSourceId();
  return useQuery([...scope, 'stats'], () => dataService.getRemoteWikiStats(sourceId), {
    ...options,
    enabled: Boolean(sourceId),
  });
}

export function useRemoteWikiIndex() {
  const scope = useRemoteKnowledgeScope();
  const sourceId = useRemoteKnowledgeSourceId();
  return useQuery(
    [...scope, 'index'],
    () => dataService.getRemoteWikiIndex(undefined, undefined, sourceId),
    { ...options, enabled: Boolean(sourceId) },
  );
}

export function useRemoteWikiPage(slug?: string, revalidate = false) {
  const scope = useRemoteKnowledgeScope();
  const sourceId = useRemoteKnowledgeSourceId();
  return useQuery([...scope, 'page', slug], () => dataService.getRemoteWikiPage(slug!, sourceId), {
    ...options,
    refetchOnMount: revalidate ? 'always' : true,
    enabled: Boolean(sourceId && slug && scope[2]),
  });
}

export function useRemoteWikiGraph(enabled: boolean) {
  const scope = useRemoteKnowledgeScope();
  const sourceId = useRemoteKnowledgeSourceId();
  return useQuery(
    [...scope, 'graph'],
    () => dataService.getRemoteWikiGraph({ limit: 1000 }, sourceId),
    {
      ...options,
      enabled: Boolean(sourceId && enabled),
    },
  );
}

export function useRemoteWikiSearch(q: string) {
  const scope = useRemoteKnowledgeScope();
  const sourceId = useRemoteKnowledgeSourceId();
  return useQuery([...scope, 'search', q], () => dataService.searchRemoteWiki(q, sourceId), {
    ...options,
    enabled: Boolean(sourceId && q),
  });
}

export function useRemoteWikiFolders(parentId: string, pageTypes: string, enabled = true) {
  const scope = useRemoteKnowledgeScope();
  const sourceId = useRemoteKnowledgeSourceId();
  return useQuery(
    [...scope, 'folders', parentId, pageTypes],
    () => dataService.getRemoteWikiFolders(parentId, pageTypes, sourceId),
    { ...options, enabled: Boolean(sourceId && enabled) },
  );
}

export function useRemoteWikiPages(
  folderId: string | undefined,
  pageTypes: string,
  enabled = true,
) {
  const scope = useRemoteKnowledgeScope();
  const sourceId = useRemoteKnowledgeSourceId();
  return useInfiniteQuery(
    [...scope, 'pages', folderId, pageTypes],
    ({ pageParam = 1 }: { pageParam?: number }) =>
      dataService.getRemoteWikiPages(
        {
          folder_id: folderId,
          page_type: pageTypes,
          page: pageParam,
          page_size: 100,
          sort_by: 'wiki_path',
          sort_order: 'asc',
        },
        sourceId,
      ),
    {
      ...options,
      enabled: Boolean(sourceId && enabled),
      getNextPageParam: (last) => (last.page < last.total_pages ? last.page + 1 : undefined),
    },
  );
}
