import { useMemo } from 'react';
import { useRecoilValue } from 'recoil';
import { Constants, isAssistantsEndpoint } from '@lorehelm/data-provider';
import type { TAgentsMap } from '@lorehelm/data-provider';
import ConversationEndpointIcon from '~/components/Conversations/ConversationEndpointIcon';
import { useAgentsMapContext, useAssistantsMapContext } from '~/Providers';
import useConversationAgent from '~/hooks/Agents/useConversationAgent';
import { useLocalize } from '~/hooks';
import store from '~/store';

export default function AssistantIdentity() {
  const conversation = useRecoilValue(store.conversationByIndex(0));
  const agentsMap = useAgentsMapContext();
  const assistantsMap = useAssistantsMapContext();
  const localize = useLocalize();
  const { agent: conversationAgent, isLoading } = useConversationAgent(conversation?.agent_id);
  const displayAgentsMap = useMemo<TAgentsMap | undefined>(() => {
    if (!conversationAgent) {
      return agentsMap;
    }
    if (agentsMap?.[conversationAgent.id]) {
      return agentsMap;
    }
    return { ...(agentsMap ?? {}), [conversationAgent.id]: conversationAgent };
  }, [agentsMap, conversationAgent]);
  const name = useMemo(() => {
    if (!conversation) return localize('com_ui_deleted_assistant');
    if (
      conversation.conversationId === Constants.NEW_CONVO &&
      !conversation.agent_id &&
      !conversation.assistant_id
    ) {
      return localize('com_ui_select_assistant');
    }
    if (conversationAgent?.name) {
      return conversationAgent.name;
    }
    if (conversation.agent_id && isLoading) {
      return localize('com_ui_assistant');
    }
    const endpoint = conversation.endpoint;
    const assistantId = conversation.assistant_id;
    if (endpoint && isAssistantsEndpoint(endpoint) && assistantId) {
      const assistant = assistantsMap?.[endpoint]?.[assistantId];
      if (assistant?.name) return assistant.name;
    }
    if (conversation.agent_id) {
      return localize('com_ui_deleted_assistant');
    }
    return (
      conversation.modelLabel || conversation.chatGptLabel || localize('com_ui_deleted_assistant')
    );
  }, [assistantsMap, conversation, conversationAgent, isLoading, localize]);

  if (!conversation) return null;
  return (
    <div
      className="my-1 flex h-9 max-w-[70vw] items-center gap-2 rounded-xl border border-border-light bg-presentation px-3 py-2 text-sm"
      data-testid="assistant-identity"
    >
      <ConversationEndpointIcon
        conversation={conversation}
        agentsMap={displayAgentsMap}
        size={20}
      />
      <span className="truncate">{name}</span>
    </div>
  );
}
