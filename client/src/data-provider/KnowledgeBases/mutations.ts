import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from '@lorehelm/data-provider';
import type {
  TCreateKnowledgeBaseRequest,
  TKnowledgeBaseSearchRequest,
  TUpdateKnowledgeBaseRequest,
} from '@lorehelm/data-provider';
import { captureDocumentIndexingBaseline } from './indexing';

function useInvalidateKnowledgeBindings() {
  const queryClient = useQueryClient();
  return () => {
    for (const key of [
      QueryKeys.knowledgeBases,
      QueryKeys.agentKnowledgeBases,
      QueryKeys.agentInventory,
      QueryKeys.agentProductCatalogs,
      QueryKeys.agentProductDistribution,
      QueryKeys.agents,
      QueryKeys.agent,
    ]) {
      queryClient.invalidateQueries([key]);
    }
  };
}

function useInvalidateKnowledgeBase() {
  const queryClient = useQueryClient();
  return (knowledgeBaseId?: string) => {
    queryClient.invalidateQueries([QueryKeys.knowledgeBases]);
    if (knowledgeBaseId) {
      queryClient.invalidateQueries([QueryKeys.knowledgeBase, knowledgeBaseId]);
      queryClient.invalidateQueries([QueryKeys.knowledgeBaseDocuments, knowledgeBaseId]);
    }
  };
}

function useInvalidateSharedKnowledgeBase() {
  const queryClient = useQueryClient();
  return (knowledgeBaseId?: string) => {
    queryClient.invalidateQueries([QueryKeys.knowledgeBases, 'TENANT_SHARED']);
    if (knowledgeBaseId) {
      queryClient.invalidateQueries([QueryKeys.knowledgeBase, 'TENANT_SHARED', knowledgeBaseId]);
      queryClient.invalidateQueries([
        QueryKeys.knowledgeBaseDocuments,
        'TENANT_SHARED',
        knowledgeBaseId,
      ]);
      queryClient.invalidateQueries([QueryKeys.knowledgeBaseAccess, knowledgeBaseId]);
    }
  };
}

function useInvalidatePlatformKnowledgeBase() {
  const queryClient = useQueryClient();
  return (knowledgeBaseId?: string) => {
    queryClient.invalidateQueries([QueryKeys.knowledgeBases, 'PLATFORM_MANAGED']);
    queryClient.invalidateQueries([QueryKeys.knowledgeBases, 'PLATFORM_CATALOG']);
    if (knowledgeBaseId) {
      queryClient.invalidateQueries([QueryKeys.knowledgeBase, 'PLATFORM_MANAGED', knowledgeBaseId]);
      queryClient.invalidateQueries([
        QueryKeys.knowledgeBaseDocuments,
        'PLATFORM_MANAGED',
        knowledgeBaseId,
      ]);
    }
  };
}

export function useCreateKnowledgeBaseMutation() {
  const invalidate = useInvalidateKnowledgeBase();
  return useMutation([MutationKeys.createKnowledgeBase], {
    mutationFn: (payload: TCreateKnowledgeBaseRequest) => dataService.createKnowledgeBase(payload),
    onSuccess: (knowledgeBase) => invalidate(knowledgeBase.id),
  });
}

export function useUpdateKnowledgeBaseMutation() {
  const invalidate = useInvalidateKnowledgeBase();
  return useMutation([MutationKeys.updateKnowledgeBase], {
    mutationFn: ({
      knowledgeBaseId,
      payload,
    }: {
      knowledgeBaseId: string;
      payload: TUpdateKnowledgeBaseRequest;
    }) => dataService.updateKnowledgeBase(knowledgeBaseId, payload),
    onSuccess: (knowledgeBase) => invalidate(knowledgeBase.id),
  });
}

export function useDeleteKnowledgeBaseMutation() {
  const invalidate = useInvalidateKnowledgeBase();
  const invalidateBindings = useInvalidateKnowledgeBindings();
  return useMutation([MutationKeys.deleteKnowledgeBase], {
    mutationFn: (knowledgeBaseId: string) => dataService.deleteKnowledgeBase(knowledgeBaseId),
    onSettled: (_result, _error, knowledgeBaseId) => {
      invalidate(knowledgeBaseId);
      invalidateBindings();
    },
  });
}

export function useUploadKnowledgeBaseDocumentMutation() {
  const invalidate = useInvalidateKnowledgeBase();
  return useMutation([MutationKeys.uploadKnowledgeBaseDocument], {
    mutationFn: ({ knowledgeBaseId, file }: { knowledgeBaseId: string; file: File }) => {
      const formData = new FormData();
      formData.append('file', file);
      return dataService.uploadKnowledgeBaseDocument(knowledgeBaseId, formData);
    },
    onMutate: (variables) => invalidate(variables.knowledgeBaseId),
    onSettled: (_document, _error, variables) => invalidate(variables.knowledgeBaseId),
  });
}

export function useDeleteKnowledgeBaseDocumentMutation() {
  const invalidate = useInvalidateKnowledgeBase();
  return useMutation([MutationKeys.deleteKnowledgeBaseDocument], {
    mutationFn: ({
      knowledgeBaseId,
      documentId,
    }: {
      knowledgeBaseId: string;
      documentId: string;
    }) => dataService.deleteKnowledgeBaseDocument(knowledgeBaseId, documentId),
    onSuccess: (_result, variables) => invalidate(variables.knowledgeBaseId),
  });
}

export function useReindexKnowledgeBaseDocumentMutation() {
  const invalidate = useInvalidateKnowledgeBase();
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.reindexKnowledgeBaseDocument], {
    mutationFn: ({
      knowledgeBaseId,
      documentId,
    }: {
      knowledgeBaseId: string;
      documentId: string;
    }) => dataService.reindexKnowledgeBaseDocument(knowledgeBaseId, documentId),
    onMutate: (variables) => {
      const baseline = captureDocumentIndexingBaseline(queryClient, 'PERSONAL', variables);
      invalidate(variables.knowledgeBaseId);
      return baseline;
    },
    onSettled: (_document, _error, variables) => invalidate(variables.knowledgeBaseId),
  });
}

export function useCancelKnowledgeBaseDocumentIndexMutation(
  scope: 'PERSONAL' | 'TENANT_SHARED' | 'PLATFORM_MANAGED',
) {
  const queryClient = useQueryClient();
  const invalidate = (knowledgeBaseId: string) => {
    const key =
      scope === 'PERSONAL'
        ? [QueryKeys.knowledgeBaseDocuments, knowledgeBaseId]
        : [QueryKeys.knowledgeBaseDocuments, scope, knowledgeBaseId];
    queryClient.invalidateQueries(key);
  };
  return useMutation([MutationKeys.cancelKnowledgeBaseDocumentIndex, scope], {
    mutationFn: ({
      knowledgeBaseId,
      documentId,
      runId,
    }: {
      knowledgeBaseId: string;
      documentId: string;
      runId: string;
    }) => dataService.cancelKnowledgeBaseDocumentIndex(scope, knowledgeBaseId, documentId, runId),
    onMutate: ({ knowledgeBaseId }) => invalidate(knowledgeBaseId),
    onSettled: (_document, _error, { knowledgeBaseId }) => invalidate(knowledgeBaseId),
  });
}

export function useReindexKnowledgeBaseMutation() {
  const invalidate = useInvalidateKnowledgeBase();
  return useMutation([MutationKeys.reindexKnowledgeBase], {
    mutationFn: (knowledgeBaseId: string) => dataService.reindexKnowledgeBase(knowledgeBaseId),
    onMutate: (knowledgeBaseId) => invalidate(knowledgeBaseId),
    onSettled: (_knowledgeBase, _error, knowledgeBaseId) => invalidate(knowledgeBaseId),
  });
}

export function useSearchKnowledgeBaseMutation(knowledgeBaseId: string) {
  return useMutation([MutationKeys.searchKnowledgeBase, knowledgeBaseId], {
    mutationFn: (payload: TKnowledgeBaseSearchRequest) =>
      dataService.searchKnowledgeBase(knowledgeBaseId, payload),
  });
}

export function useCreateSharedKnowledgeBaseMutation() {
  const invalidate = useInvalidateSharedKnowledgeBase();
  return useMutation([MutationKeys.createKnowledgeBase, 'TENANT_SHARED'], {
    mutationFn: (payload: TCreateKnowledgeBaseRequest) =>
      dataService.createSharedKnowledgeBase(payload),
    onSuccess: (knowledgeBase) => invalidate(knowledgeBase.id),
  });
}

export function useDeleteSharedKnowledgeBaseMutation() {
  const invalidate = useInvalidateSharedKnowledgeBase();
  const invalidateBindings = useInvalidateKnowledgeBindings();
  return useMutation([MutationKeys.deleteKnowledgeBase, 'TENANT_SHARED'], {
    mutationFn: (knowledgeBaseId: string) => dataService.deleteSharedKnowledgeBase(knowledgeBaseId),
    onSettled: (_result, _error, knowledgeBaseId) => {
      invalidate(knowledgeBaseId);
      invalidateBindings();
    },
  });
}

export function useUploadSharedKnowledgeBaseDocumentMutation() {
  const invalidate = useInvalidateSharedKnowledgeBase();
  return useMutation([MutationKeys.uploadKnowledgeBaseDocument, 'TENANT_SHARED'], {
    mutationFn: ({ knowledgeBaseId, file }: { knowledgeBaseId: string; file: File }) => {
      const formData = new FormData();
      formData.append('file', file);
      return dataService.uploadSharedKnowledgeBaseDocument(knowledgeBaseId, formData);
    },
    onMutate: (variables) => invalidate(variables.knowledgeBaseId),
    onSettled: (_document, _error, variables) => invalidate(variables.knowledgeBaseId),
  });
}

export function useDeleteSharedKnowledgeBaseDocumentMutation() {
  const invalidate = useInvalidateSharedKnowledgeBase();
  return useMutation([MutationKeys.deleteKnowledgeBaseDocument, 'TENANT_SHARED'], {
    mutationFn: ({
      knowledgeBaseId,
      documentId,
    }: {
      knowledgeBaseId: string;
      documentId: string;
    }) => dataService.deleteSharedKnowledgeBaseDocument(knowledgeBaseId, documentId),
    onSuccess: (_result, variables) => invalidate(variables.knowledgeBaseId),
  });
}

export function useReindexSharedKnowledgeBaseDocumentMutation() {
  const invalidate = useInvalidateSharedKnowledgeBase();
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.reindexKnowledgeBaseDocument, 'TENANT_SHARED'], {
    mutationFn: ({
      knowledgeBaseId,
      documentId,
    }: {
      knowledgeBaseId: string;
      documentId: string;
    }) => dataService.reindexSharedKnowledgeBaseDocument(knowledgeBaseId, documentId),
    onMutate: (variables) => {
      const baseline = captureDocumentIndexingBaseline(queryClient, 'TENANT_SHARED', variables);
      invalidate(variables.knowledgeBaseId);
      return baseline;
    },
    onSettled: (_document, _error, variables) => invalidate(variables.knowledgeBaseId),
  });
}

export function useReindexSharedKnowledgeBaseMutation() {
  const invalidate = useInvalidateSharedKnowledgeBase();
  return useMutation([MutationKeys.reindexKnowledgeBase, 'TENANT_SHARED'], {
    mutationFn: (knowledgeBaseId: string) =>
      dataService.reindexSharedKnowledgeBase(knowledgeBaseId),
    onMutate: (knowledgeBaseId) => invalidate(knowledgeBaseId),
    onSettled: (_knowledgeBase, _error, knowledgeBaseId) => invalidate(knowledgeBaseId),
  });
}

export function useSearchSharedKnowledgeBaseMutation(knowledgeBaseId: string) {
  return useMutation([MutationKeys.searchKnowledgeBase, 'TENANT_SHARED', knowledgeBaseId], {
    mutationFn: (payload: TKnowledgeBaseSearchRequest) =>
      dataService.searchSharedKnowledgeBase(knowledgeBaseId, payload),
  });
}

export function useGrantKnowledgeBaseAccessMutation() {
  const invalidate = useInvalidateSharedKnowledgeBase();
  return useMutation([MutationKeys.updateKnowledgeBase, 'GRANT_ACCESS'], {
    mutationFn: ({ knowledgeBaseId, userIds }: { knowledgeBaseId: string; userIds: string[] }) =>
      dataService.grantKnowledgeBaseAccess(knowledgeBaseId, userIds),
    onSuccess: (_result, variables) => invalidate(variables.knowledgeBaseId),
  });
}

export function useRevokeKnowledgeBaseAccessMutation() {
  const invalidate = useInvalidateSharedKnowledgeBase();
  return useMutation([MutationKeys.updateKnowledgeBase, 'REVOKE_ACCESS'], {
    mutationFn: ({ knowledgeBaseId, userId }: { knowledgeBaseId: string; userId: string }) =>
      dataService.revokeKnowledgeBaseAccess(knowledgeBaseId, userId),
    onSuccess: (_result, variables) => invalidate(variables.knowledgeBaseId),
  });
}

export function useUpdateAgentKnowledgeBasesMutation(
  agentId: string,
  expectedConfigVersion: number,
) {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.updateAgentKnowledgeBases, agentId], {
    mutationFn: (knowledgeBaseIds: string[]) =>
      dataService.updateAgentKnowledgeBases(agentId, knowledgeBaseIds, expectedConfigVersion),
    onSuccess: () => {
      queryClient.invalidateQueries([QueryKeys.agentKnowledgeBases, agentId]);
      queryClient.invalidateQueries([QueryKeys.agentInventory]);
    },
  });
}

export function useCreatePlatformKnowledgeBaseMutation() {
  const invalidate = useInvalidatePlatformKnowledgeBase();
  return useMutation([MutationKeys.createKnowledgeBase, 'PLATFORM_MANAGED'], {
    mutationFn: (payload: TCreateKnowledgeBaseRequest) =>
      dataService.createPlatformKnowledgeBase(payload),
    onSuccess: (knowledgeBase) => invalidate(knowledgeBase.id),
  });
}

export function useDeletePlatformKnowledgeBaseMutation() {
  const invalidate = useInvalidatePlatformKnowledgeBase();
  const invalidateBindings = useInvalidateKnowledgeBindings();
  return useMutation([MutationKeys.deleteKnowledgeBase, 'PLATFORM_MANAGED'], {
    mutationFn: (knowledgeBaseId: string) =>
      dataService.deletePlatformKnowledgeBase(knowledgeBaseId),
    onSettled: (_result, _error, knowledgeBaseId) => {
      invalidate(knowledgeBaseId);
      invalidateBindings();
    },
  });
}

export function useUploadPlatformKnowledgeBaseDocumentMutation() {
  const invalidate = useInvalidatePlatformKnowledgeBase();
  return useMutation([MutationKeys.uploadKnowledgeBaseDocument, 'PLATFORM_MANAGED'], {
    mutationFn: ({ knowledgeBaseId, file }: { knowledgeBaseId: string; file: File }) => {
      const formData = new FormData();
      formData.append('file', file);
      return dataService.uploadPlatformKnowledgeBaseDocument(knowledgeBaseId, formData);
    },
    onMutate: (variables) => invalidate(variables.knowledgeBaseId),
    onSettled: (_document, _error, variables) => invalidate(variables.knowledgeBaseId),
  });
}

export function useDeletePlatformKnowledgeBaseDocumentMutation() {
  const invalidate = useInvalidatePlatformKnowledgeBase();
  return useMutation([MutationKeys.deleteKnowledgeBaseDocument, 'PLATFORM_MANAGED'], {
    mutationFn: ({
      knowledgeBaseId,
      documentId,
    }: {
      knowledgeBaseId: string;
      documentId: string;
    }) => dataService.deletePlatformKnowledgeBaseDocument(knowledgeBaseId, documentId),
    onSuccess: (_result, variables) => invalidate(variables.knowledgeBaseId),
  });
}

export function useReindexPlatformKnowledgeBaseDocumentMutation() {
  const invalidate = useInvalidatePlatformKnowledgeBase();
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.reindexKnowledgeBaseDocument, 'PLATFORM_MANAGED'], {
    mutationFn: ({
      knowledgeBaseId,
      documentId,
    }: {
      knowledgeBaseId: string;
      documentId: string;
    }) => dataService.reindexPlatformKnowledgeBaseDocument(knowledgeBaseId, documentId),
    onMutate: (variables) => {
      const baseline = captureDocumentIndexingBaseline(queryClient, 'PLATFORM_MANAGED', variables);
      invalidate(variables.knowledgeBaseId);
      return baseline;
    },
    onSettled: (_document, _error, variables) => invalidate(variables.knowledgeBaseId),
  });
}

export function useReindexPlatformKnowledgeBaseMutation() {
  const invalidate = useInvalidatePlatformKnowledgeBase();
  return useMutation([MutationKeys.reindexKnowledgeBase, 'PLATFORM_MANAGED'], {
    mutationFn: (knowledgeBaseId: string) =>
      dataService.reindexPlatformKnowledgeBase(knowledgeBaseId),
    onMutate: (knowledgeBaseId) => invalidate(knowledgeBaseId),
    onSettled: (_knowledgeBase, _error, knowledgeBaseId) => invalidate(knowledgeBaseId),
  });
}

export function useSearchPlatformKnowledgeBaseMutation(knowledgeBaseId: string) {
  return useMutation([MutationKeys.searchKnowledgeBase, 'PLATFORM_MANAGED', knowledgeBaseId], {
    mutationFn: (payload: TKnowledgeBaseSearchRequest) =>
      dataService.searchPlatformKnowledgeBase(knowledgeBaseId, payload),
  });
}

export function useRetryPlatformKnowledgeMaterializationMutation() {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.retryPlatformKnowledgeMaterialization], {
    mutationFn: (catalogId: string) => dataService.retryPlatformKnowledgeMaterialization(catalogId),
    onSettled: () => queryClient.invalidateQueries([QueryKeys.knowledgeBases, 'PLATFORM_CATALOG']),
  });
}

export function useSyncPlatformKnowledgeMaterializationMutation() {
  const queryClient = useQueryClient();
  return useMutation([MutationKeys.retryPlatformKnowledgeMaterialization, 'TENANT'], {
    mutationFn: ({ catalogId, tenantId }: { catalogId: string; tenantId: string }) =>
      dataService.syncPlatformKnowledgeMaterialization(catalogId, tenantId),
    onSettled: () => queryClient.invalidateQueries([QueryKeys.knowledgeBases, 'PLATFORM_CATALOG']),
  });
}
