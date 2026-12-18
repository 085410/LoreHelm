import { Constants, ConversationMode, getConversationMode } from '@lorehelm/data-provider';
import type { TConversation } from '@lorehelm/data-provider';

type ConversationModeSource = Pick<
  TConversation,
  'conversationId' | 'conversationMode' | 'endpoint' | 'agent_id'
>;

/**
 * New drafts default to ordinary chat when the caller omits a mode.
 * Persisted history must keep using getConversationMode so a missing
 * conversationMode field cannot strip an Agent conversation into a model chat.
 */
export function resolveRequestedConversationMode({
  mode,
  template,
}: {
  mode?: ConversationMode;
  template?: ConversationModeSource;
}): ConversationMode {
  if (mode) {
    return mode;
  }
  const conversationId = template?.conversationId;
  if (conversationId && conversationId !== Constants.NEW_CONVO) {
    return getConversationMode(template);
  }
  return template?.conversationMode === ConversationMode.ASSISTANT_CHAT
    ? ConversationMode.ASSISTANT_CHAT
    : ConversationMode.NORMAL_CHAT;
}
