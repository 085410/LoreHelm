import { getConversationMode } from '@lorehelm/data-provider';
import type { TConversation } from '@lorehelm/data-provider';

export type ConversationRenderProps = {
  conversation: TConversation;
  isGenerating?: boolean;
  onDeleteSuccess?: (conversation: TConversation) => void;
};

/** Picks the adjacent history item without ever crossing the deleted conversation's mode. */
export function getSameModeConversationAfterDelete(
  conversations: TConversation[],
  deletedConversation: TConversation,
): TConversation | null {
  const mode = getConversationMode(deletedConversation);
  const sameMode = conversations.filter(
    (conversation) => getConversationMode(conversation) === mode,
  );
  const deletedIndex = sameMode.findIndex(
    (conversation) => conversation.conversationId === deletedConversation.conversationId,
  );
  if (deletedIndex < 0) return null;
  return sameMode[deletedIndex + 1] ?? sameMode[deletedIndex - 1] ?? null;
}

export function areConversationIconFieldsEqual(
  prevConversation: TConversation,
  nextConversation: TConversation,
) {
  return (
    prevConversation.endpoint === nextConversation.endpoint &&
    prevConversation.conversationMode === nextConversation.conversationMode &&
    prevConversation.endpointType === nextConversation.endpointType &&
    prevConversation.iconURL === nextConversation.iconURL &&
    prevConversation.model === nextConversation.model &&
    prevConversation.modelLabel === nextConversation.modelLabel &&
    prevConversation.chatGptLabel === nextConversation.chatGptLabel &&
    prevConversation.spec === nextConversation.spec &&
    prevConversation.agent_id === nextConversation.agent_id &&
    prevConversation.assistant_id === nextConversation.assistant_id
  );
}

export function areConversationListItemFieldsEqual(
  prevConversation: TConversation,
  nextConversation: TConversation,
) {
  return (
    areConversationIconFieldsEqual(prevConversation, nextConversation) &&
    prevConversation.conversationId === nextConversation.conversationId &&
    prevConversation.title === nextConversation.title &&
    prevConversation.createdAt === nextConversation.createdAt &&
    prevConversation.updatedAt === nextConversation.updatedAt
  );
}

export function areConversationRenderPropsEqual(
  prevProps: ConversationRenderProps,
  nextProps: ConversationRenderProps,
) {
  return (
    areConversationListItemFieldsEqual(prevProps.conversation, nextProps.conversation) &&
    prevProps.isGenerating === nextProps.isGenerating &&
    prevProps.onDeleteSuccess === nextProps.onDeleteSuccess
  );
}
