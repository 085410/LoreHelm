import { useCallback, useMemo, useEffect } from 'react';
import throttle from 'lodash/throttle';
import { isAssistantsEndpoint, isAgentsEndpoint } from '@lorehelm/data-provider';
import type { TMessageProps } from '~/common';
import { useMessagesViewContext, useAssistantsMapContext, useAgentsMapContext } from '~/Providers';
import useConversationAgent from '~/hooks/Agents/useConversationAgent';
import useCopyToClipboard from './useCopyToClipboard';
import { logger, resolveMessageAgent } from '~/utils';
import { useGetAddedConvo } from '~/hooks/Chat';

export default function useMessageHelpers(props: TMessageProps) {
  const { message, currentEditId, setCurrentEditId } = props;

  const {
    ask,
    index,
    regenerate,
    isSubmitting,
    conversation,
    setAbortScroll,
    handleContinue,
    latestMessageId,
  } = useMessagesViewContext();
  const agentsMap = useAgentsMapContext();
  const assistantMap = useAssistantsMapContext();
  const { agent: conversationAgent } = useConversationAgent(
    isAgentsEndpoint(conversation?.endpoint) ? conversation?.agent_id : undefined,
  );

  const getAddedConvo = useGetAddedConvo();

  const { text, content, children, messageId = null, isCreatedByUser } = message ?? {};
  const edit = messageId === currentEditId;
  const isLast = children?.length === 0 || children?.length === undefined;

  const enterEdit = useCallback(
    (cancel?: boolean) => setCurrentEditId && setCurrentEditId(cancel === true ? -1 : messageId),
    [messageId, setCurrentEditId],
  );

  const handleScroll = useMemo(
    () =>
      throttle(
        () => {
          logger.log(
            'message_scrolling',
            `useMessageHelpers: setting abort scroll to ${isSubmitting}, handleScroll event`,
          );
          if (isSubmitting) {
            setAbortScroll(true);
          } else {
            setAbortScroll(false);
          }
        },
        500,
        { leading: true, trailing: false },
      ),
    [isSubmitting, setAbortScroll],
  );
  useEffect(() => () => handleScroll.cancel(), [handleScroll]);

  const assistant = useMemo(() => {
    if (!isAssistantsEndpoint(conversation?.endpoint)) {
      return undefined;
    }

    const endpointKey = conversation?.endpoint ?? '';
    const modelKey = message?.model ?? '';

    return assistantMap?.[endpointKey] ? assistantMap[endpointKey][modelKey] : undefined;
  }, [conversation?.endpoint, message?.model, assistantMap]);

  const agent = useMemo(() => {
    if (!isAgentsEndpoint(conversation?.endpoint)) {
      return undefined;
    }

    return (
      resolveMessageAgent(agentsMap, message?.model, conversation?.agent_id) ?? conversationAgent
    );
  }, [
    agentsMap,
    conversation?.agent_id,
    conversation?.endpoint,
    conversationAgent,
    message?.model,
  ]);

  const regenerateMessage = () => {
    if ((isSubmitting && isCreatedByUser === true) || !message) {
      return;
    }

    regenerate(message, { addedConvo: getAddedConvo() });
  };

  const copyToClipboard = useCopyToClipboard({ text, content });

  return {
    ask,
    edit,
    agent,
    index,
    isLast,
    assistant,
    enterEdit,
    conversation,
    isSubmitting,
    handleScroll,
    handleContinue,
    latestMessageId,
    copyToClipboard,
    regenerateMessage,
  };
}
