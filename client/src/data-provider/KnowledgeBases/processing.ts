import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, QueryKeys } from '@lorehelm/data-provider';
import type {
  TChangeKnowledgeBaseEmbeddingProfileRequest,
  TKnowledgeBase,
  TKnowledgeProcessingSettings,
  TUpdateKnowledgeBaseRequest,
} from '@lorehelm/data-provider';

export function useKnowledgeProcessing(knowledgeBase: TKnowledgeBase) {
  const client = useQueryClient();
  const invalidate = () => {
    client.invalidateQueries([QueryKeys.knowledgeBases]);
    client.invalidateQueries([QueryKeys.knowledgeBase]);
    client.invalidateQueries([QueryKeys.knowledgeBaseDocuments]);
  };
  const settings = useMutation(
    (value: TKnowledgeProcessingSettings) =>
      dataService.updateKnowledgeProcessingSettings(knowledgeBase.scope, knowledgeBase.id, value),
    { onSuccess: invalidate },
  );
  const general = useMutation(
    (value: TUpdateKnowledgeBaseRequest) =>
      dataService.updateKnowledgeBaseConfiguration(knowledgeBase.scope, knowledgeBase.id, value),
    { onSuccess: invalidate },
  );
  return { settings, general };
}

export function useChangeKnowledgeBaseEmbeddingProfileMutation(knowledgeBase: TKnowledgeBase) {
  const client = useQueryClient();
  return useMutation(
    (payload: TChangeKnowledgeBaseEmbeddingProfileRequest) =>
      dataService.changeKnowledgeBaseEmbeddingProfile(
        knowledgeBase.scope,
        knowledgeBase.id,
        payload,
      ),
    {
      onSuccess: () => {
        client.invalidateQueries([QueryKeys.knowledgeBases]);
        client.invalidateQueries([QueryKeys.knowledgeBase]);
        client.invalidateQueries([QueryKeys.knowledgeBaseDocuments]);
      },
    },
  );
}
