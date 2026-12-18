import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useRecoilState } from 'recoil';
import { Constants, ConversationMode, getConversationMode } from '@lorehelm/data-provider';
import type { TKnowledgeBase } from '@lorehelm/data-provider';
import { useToastContext } from '@lorehelm/client';
import {
  useKnowledgeBasesQuery,
  useSharedKnowledgeBasesQuery,
  useUpdateConversationMutation,
} from '~/data-provider';
import store from '~/store';
import { NotificationSeverity } from '~/common';
import { useLocalize } from '~/hooks';
import { useAuthContext } from '~/hooks/AuthContext';
import {
  getChatCapabilityScope,
  readLastKnowledgeBase,
  writeLastKnowledgeBase,
} from '~/utils/chatCapabilities';

export default function useNormalChatKnowledgeBases() {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const { showToast } = useToastContext();
  const initializedNewChatScopeRef = useRef<string | null>(null);
  const [conversation, setConversation] = useRecoilState(store.conversationByIndex(0));
  const conversationId = conversation?.conversationId ?? '';
  const updateMutation = useUpdateConversationMutation(conversationId);
  const personalQuery = useKnowledgeBasesQuery();
  const sharedQuery = useSharedKnowledgeBasesQuery();

  const knowledgeBases = useMemo<TKnowledgeBase[]>(() => {
    const personal = (personalQuery.data ?? []).filter(
      (knowledgeBase) =>
        knowledgeBase.scope === 'PERSONAL' &&
        knowledgeBase.canUse &&
        knowledgeBase.status === 'READY',
    );
    const shared = (sharedQuery.data ?? []).filter(
      (knowledgeBase) =>
        knowledgeBase.scope === 'TENANT_SHARED' &&
        knowledgeBase.canUse &&
        knowledgeBase.status === 'READY',
    );
    return [...personal, ...shared];
  }, [personalQuery.data, sharedQuery.data]);
  const capabilityScope = useMemo(() => getChatCapabilityScope(user), [user]);
  const isLoaded = personalQuery.isSuccess && sharedQuery.isSuccess;

  useEffect(() => {
    if (conversationId !== Constants.NEW_CONVO) {
      initializedNewChatScopeRef.current = null;
      return;
    }
    if (
      !conversation ||
      getConversationMode(conversation) !== ConversationMode.NORMAL_CHAT ||
      !capabilityScope ||
      !isLoaded ||
      initializedNewChatScopeRef.current === capabilityScope
    ) {
      return;
    }

    initializedNewChatScopeRef.current = capabilityScope;
    if (conversation.knowledgeBaseId) {
      return;
    }
    const rememberedId = readLastKnowledgeBase(capabilityScope);
    if (!rememberedId) {
      return;
    }
    const isStillUsable = knowledgeBases.some(({ id }) => id === rememberedId);
    if (!isStillUsable) {
      writeLastKnowledgeBase(capabilityScope, null);
      return;
    }
    setConversation((current) =>
      current?.conversationId === Constants.NEW_CONVO
        ? { ...current, knowledgeBaseId: rememberedId }
        : current,
    );
  }, [capabilityScope, conversation, conversationId, isLoaded, knowledgeBases, setConversation]);

  const selectKnowledgeBase = useCallback(
    async (knowledgeBaseId: string | null) => {
      if (!conversation || getConversationMode(conversation) !== ConversationMode.NORMAL_CHAT) {
        return false;
      }
      const previous = conversation.knowledgeBaseId ?? null;
      setConversation((current) =>
        current?.conversationId === conversationId ? { ...current, knowledgeBaseId } : current,
      );
      if (!conversationId || conversationId === Constants.NEW_CONVO) {
        writeLastKnowledgeBase(capabilityScope, knowledgeBaseId);
        return true;
      }
      try {
        await updateMutation.mutateAsync({ conversationId, knowledgeBaseId });
        writeLastKnowledgeBase(capabilityScope, knowledgeBaseId);
        return true;
      } catch {
        // A failed selection should roll back, but a failed safety-clear must
        // remain cleared in the active UI so a revoked/stale KB is never shown
        // as usable. The backend independently re-authorizes every request.
        if (knowledgeBaseId !== null) {
          setConversation((current) =>
            current?.conversationId === conversationId
              ? { ...current, knowledgeBaseId: previous }
              : current,
          );
        }
        showToast({
          message: localize('com_ui_knowledge_base_unavailable_reselect'),
          severity: NotificationSeverity.WARNING,
          showIcon: true,
        });
        return false;
      }
    },
    [
      capabilityScope,
      conversation,
      conversationId,
      localize,
      setConversation,
      showToast,
      updateMutation,
    ],
  );

  const clearUnavailableKnowledgeBase = useCallback(async () => {
    if (await selectKnowledgeBase(null)) {
      showToast({
        message: localize('com_ui_knowledge_base_unavailable_reselect'),
        severity: NotificationSeverity.WARNING,
        showIcon: true,
      });
    }
  }, [localize, selectKnowledgeBase, showToast]);

  return {
    conversation,
    knowledgeBases,
    selectKnowledgeBase,
    clearUnavailableKnowledgeBase,
    isLoading: personalQuery.isLoading || sharedQuery.isLoading,
    isLoaded,
  };
}
