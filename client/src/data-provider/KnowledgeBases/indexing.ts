import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import { MutationKeys, QueryKeys } from '@lorehelm/data-provider';
import type { QueryClient } from '@tanstack/react-query';
import type {
  TKnowledgeBase,
  TKnowledgeBaseDocument,
  TKnowledgeCatalog,
} from '@lorehelm/data-provider';

const indexingMutations = new Set<string>([
  MutationKeys.reindexKnowledgeBase,
  MutationKeys.reindexKnowledgeBaseDocument,
  MutationKeys.uploadKnowledgeBaseDocument,
]);

export function knowledgeCatalogsPollingInterval(catalogs?: TKnowledgeCatalog[]): number | false {
  let waitingForSync = false;
  for (const catalog of catalogs ?? []) {
    for (const materialization of catalog.materializations ?? []) {
      if (materialization.status === 'SYNCING') return 2000;
      if (materialization.status === 'IDLE' && materialization.currentVersion < catalog.version)
        waitingForSync = true;
    }
  }
  return waitingForSync ? 5000 : false;
}

function documentsQueryKey(knowledgeBaseId: string | undefined, scope: TKnowledgeBase['scope']) {
  return scope === 'PERSONAL'
    ? [QueryKeys.knowledgeBaseDocuments, knowledgeBaseId]
    : [QueryKeys.knowledgeBaseDocuments, scope, knowledgeBaseId];
}

export function captureDocumentIndexingBaseline(
  queryClient: QueryClient,
  scope: TKnowledgeBase['scope'],
  variables: { knowledgeBaseId: string; documentId: string },
) {
  const document = queryClient
    .getQueryData<TKnowledgeBaseDocument[]>(documentsQueryKey(variables.knowledgeBaseId, scope))
    ?.find((candidate) => candidate.id === variables.documentId);
  return {
    indexingBaselineRunId:
      document?.indexingRunId ?? document?.indexingProgress?.indexingRunId ?? null,
    indexingDocumentKnown: document != null,
  };
}

export function isDocumentIndexing(document: TKnowledgeBaseDocument): boolean {
  if (document.indexingStatus)
    return (
      document.indexingStatus === 'RUNNING' ||
      document.indexingStatus === 'CANCEL_REQUESTED' ||
      document.indexingStatus === 'CANCELLING'
    );
  return document.status === 'PENDING' || document.status === 'INDEXING';
}

export function knowledgeDocumentsPollingInterval(
  documents: TKnowledgeBaseDocument[] | undefined,
  requestPending = false,
): number | false {
  return requestPending || documents?.some(isDocumentIndexing) ? 1500 : false;
}

export function useKnowledgeIndexingMutationCount(
  knowledgeBaseId: string | undefined,
  scope: TKnowledgeBase['scope'],
): number {
  const queryClient = useQueryClient();
  return useIsMutating({
    predicate: (mutation) => {
      const key = mutation.options.mutationKey;
      if (typeof key?.[0] !== 'string' || !indexingMutations.has(key[0])) return false;
      if ((key[1] ?? 'PERSONAL') !== scope) return false;
      const variables = mutation.state.variables;
      if (typeof variables === 'string') return variables === knowledgeBaseId;
      if (
        variables == null ||
        typeof variables !== 'object' ||
        !('knowledgeBaseId' in variables) ||
        variables.knowledgeBaseId !== knowledgeBaseId
      )
        return false;
      if (key[0] !== MutationKeys.reindexKnowledgeBaseDocument || !('documentId' in variables))
        return true;
      const context = mutation.state.context;
      if (context == null || typeof context !== 'object' || !('indexingBaselineRunId' in context))
        return true;
      const current = queryClient
        .getQueryData<TKnowledgeBaseDocument[]>(documentsQueryKey(knowledgeBaseId, scope))
        ?.find((document) => document.id === variables.documentId);
      if (!current)
        return !('indexingDocumentKnown' in context && context.indexingDocumentKnown === true);
      const currentRunId = current.indexingRunId ?? current.indexingProgress?.indexingRunId;
      const terminal = current.indexingStatus === 'READY' || current.indexingStatus === 'ERROR';
      return !(currentRunId && currentRunId !== context.indexingBaselineRunId && terminal);
    },
  });
}
