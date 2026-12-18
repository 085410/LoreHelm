import { useQuery } from '@tanstack/react-query';
import { useAuthContext } from '~/hooks/AuthContext';
import type { UseQueryOptions } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type {
  TKnowledgeBase,
  TKnowledgeBaseAccessGrant,
  TKnowledgeBaseDocument,
  TKnowledgeBaseManagement,
  TAgentKnowledgeBaseSummary,
} from '@lorehelm/data-provider';
import {
  knowledgeCatalogsPollingInterval,
  knowledgeDocumentsPollingInterval,
  useKnowledgeIndexingMutationCount,
} from './indexing';

export function useKnowledgeBasesQuery(config?: UseQueryOptions<TKnowledgeBase[]>) {
  return useQuery<TKnowledgeBase[]>(
    [QueryKeys.knowledgeBases],
    () => dataService.listKnowledgeBases(),
    { retry: false, refetchOnWindowFocus: true, ...config },
  );
}

export function useKnowledgeBaseManagementQuery(
  config?: UseQueryOptions<TKnowledgeBaseManagement>,
) {
  return useQuery<TKnowledgeBaseManagement>(
    [QueryKeys.knowledgeBaseManagement],
    () => dataService.getKnowledgeBaseManagement(),
    { retry: false, staleTime: 30_000, ...config },
  );
}

export function useSharedKnowledgeBasesQuery(config?: UseQueryOptions<TKnowledgeBase[]>) {
  const { user } = useAuthContext();
  return useQuery<TKnowledgeBase[]>(
    [QueryKeys.knowledgeBases, 'TENANT_SHARED', user?.tenantId, user?.id],
    () => dataService.listSharedKnowledgeBases(),
    { retry: false, refetchOnWindowFocus: true, ...config },
  );
}

export function usePlatformKnowledgeBasesQuery(config?: UseQueryOptions<TKnowledgeBase[]>) {
  return useQuery<TKnowledgeBase[]>(
    [QueryKeys.knowledgeBases, 'PLATFORM_MANAGED'],
    () => dataService.listPlatformKnowledgeBases(),
    { retry: false, refetchOnWindowFocus: true, ...config },
  );
}

export function useKnowledgeCatalogsQuery(
  config?: UseQueryOptions<import('@lorehelm/data-provider').TKnowledgeCatalog[]>,
) {
  const { user } = useAuthContext();
  return useQuery<import('@lorehelm/data-provider').TKnowledgeCatalog[]>(
    [QueryKeys.knowledgeBases, 'PLATFORM_CATALOG', user?.tenantId, user?.id],
    () => dataService.listKnowledgeCatalogs(),
    {
      retry: false,
      staleTime: 30_000,
      refetchInterval: knowledgeCatalogsPollingInterval,
      refetchIntervalInBackground: false,
      ...config,
    },
  );
}

export function useSharedKnowledgeBaseQuery(
  knowledgeBaseId?: string,
  config?: UseQueryOptions<TKnowledgeBase>,
) {
  return useQuery<TKnowledgeBase>(
    [QueryKeys.knowledgeBase, 'TENANT_SHARED', knowledgeBaseId],
    () => dataService.getSharedKnowledgeBase(knowledgeBaseId!),
    { retry: false, ...config, enabled: Boolean(knowledgeBaseId) && (config?.enabled ?? true) },
  );
}

export function usePlatformKnowledgeBaseQuery(
  knowledgeBaseId?: string,
  config?: UseQueryOptions<TKnowledgeBase>,
) {
  return useQuery<TKnowledgeBase>(
    [QueryKeys.knowledgeBase, 'PLATFORM_MANAGED', knowledgeBaseId],
    () => dataService.getPlatformKnowledgeBase(knowledgeBaseId!),
    { retry: false, ...config, enabled: Boolean(knowledgeBaseId) && (config?.enabled ?? true) },
  );
}

export function useSharedKnowledgeBaseDocumentsQuery(
  knowledgeBaseId?: string,
  config?: UseQueryOptions<TKnowledgeBaseDocument[]>,
) {
  const pending = useKnowledgeIndexingMutationCount(knowledgeBaseId, 'TENANT_SHARED');
  return useQuery<TKnowledgeBaseDocument[]>(
    [QueryKeys.knowledgeBaseDocuments, 'TENANT_SHARED', knowledgeBaseId],
    () => dataService.listSharedKnowledgeBaseDocuments(knowledgeBaseId!),
    {
      retry: false,
      refetchInterval: (data) => knowledgeDocumentsPollingInterval(data, pending > 0),
      refetchIntervalInBackground: false,
      ...config,
      enabled: Boolean(knowledgeBaseId) && (config?.enabled ?? true),
    },
  );
}

export function usePlatformKnowledgeBaseDocumentsQuery(
  knowledgeBaseId?: string,
  config?: UseQueryOptions<TKnowledgeBaseDocument[]>,
) {
  const pending = useKnowledgeIndexingMutationCount(knowledgeBaseId, 'PLATFORM_MANAGED');
  return useQuery<TKnowledgeBaseDocument[]>(
    [QueryKeys.knowledgeBaseDocuments, 'PLATFORM_MANAGED', knowledgeBaseId],
    () => dataService.listPlatformKnowledgeBaseDocuments(knowledgeBaseId!),
    {
      retry: false,
      refetchInterval: (data) => knowledgeDocumentsPollingInterval(data, pending > 0),
      refetchIntervalInBackground: false,
      ...config,
      enabled: Boolean(knowledgeBaseId) && (config?.enabled ?? true),
    },
  );
}

export function useKnowledgeBaseAccessGrantsQuery(
  knowledgeBaseId?: string,
  config?: UseQueryOptions<TKnowledgeBaseAccessGrant[]>,
) {
  return useQuery<TKnowledgeBaseAccessGrant[]>(
    [QueryKeys.knowledgeBaseAccess, knowledgeBaseId],
    () => dataService.listKnowledgeBaseAccessGrants(knowledgeBaseId!),
    { retry: false, ...config, enabled: Boolean(knowledgeBaseId) && (config?.enabled ?? true) },
  );
}

export function useAgentKnowledgeBasesQuery(
  agentId?: string,
  config?: UseQueryOptions<TAgentKnowledgeBaseSummary[]>,
) {
  const { user } = useAuthContext();
  return useQuery<TAgentKnowledgeBaseSummary[]>(
    [QueryKeys.agentKnowledgeBases, agentId, user?.tenantId, user?.id],
    () => dataService.listAgentKnowledgeBases(agentId!),
    { retry: false, ...config, enabled: Boolean(agentId) && (config?.enabled ?? true) },
  );
}

export function useKnowledgeBaseQuery(
  knowledgeBaseId?: string,
  config?: UseQueryOptions<TKnowledgeBase>,
) {
  return useQuery<TKnowledgeBase>(
    [QueryKeys.knowledgeBase, knowledgeBaseId],
    () => dataService.getKnowledgeBase(knowledgeBaseId!),
    { retry: false, ...config, enabled: Boolean(knowledgeBaseId) && (config?.enabled ?? true) },
  );
}

export function useKnowledgeBaseDocumentsQuery(
  knowledgeBaseId?: string,
  config?: UseQueryOptions<TKnowledgeBaseDocument[]>,
) {
  const pending = useKnowledgeIndexingMutationCount(knowledgeBaseId, 'PERSONAL');
  return useQuery<TKnowledgeBaseDocument[]>(
    [QueryKeys.knowledgeBaseDocuments, knowledgeBaseId],
    () => dataService.listKnowledgeBaseDocuments(knowledgeBaseId!),
    {
      retry: false,
      refetchInterval: (data) => knowledgeDocumentsPollingInterval(data, pending > 0),
      refetchIntervalInBackground: false,
      ...config,
      enabled: Boolean(knowledgeBaseId) && (config?.enabled ?? true),
    },
  );
}

export function useKnowledgeDocumentPreviewQuery(
  scope: TKnowledgeBase['scope'],
  knowledgeBaseId: string,
  documentId: string,
) {
  const { user } = useAuthContext();
  return useQuery<Blob>(
    [
      QueryKeys.knowledgeBaseDocumentPreview,
      user?.tenantId,
      user?.id,
      scope,
      knowledgeBaseId,
      documentId,
    ],
    ({ signal }) =>
      dataService.previewKnowledgeBaseDocument(scope, knowledgeBaseId, documentId, signal),
    {
      enabled: Boolean(knowledgeBaseId && documentId && user?.id),
      retry: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );
}
