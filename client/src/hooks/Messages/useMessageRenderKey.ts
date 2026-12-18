import { useRef } from 'react';
import { Constants } from '@lorehelm/data-provider';

/** Keep a streaming turn mounted through server ID handover, but reset distinct branches. */
export default function useMessageRenderKey({
  messageId,
  conversationId,
  siblingIdx,
  isSubmitting,
}: {
  messageId: string;
  conversationId?: string | null;
  siblingIdx?: number;
  isSubmitting: boolean;
}): number {
  const state = useRef({ messageId, conversationId, siblingIdx, isSubmitting, key: 0 });
  const previous = state.current;
  const inStream = isSubmitting || previous.isSubmitting;
  const isConversationHandover =
    inStream && (!previous.conversationId || previous.conversationId === Constants.NEW_CONVO);
  const changedConversation = conversationId !== previous.conversationId && !isConversationHandover;
  const changedMessage = messageId !== previous.messageId && !inStream;
  const changedBranch = siblingIdx !== previous.siblingIdx;
  const key = previous.key + (changedConversation || changedMessage || changedBranch ? 1 : 0);
  state.current = { messageId, conversationId, siblingIdx, isSubmitting, key };
  return key;
}
