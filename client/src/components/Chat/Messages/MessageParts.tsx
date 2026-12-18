import React, { useMemo } from 'react';
import { readClientDeliveryError } from '@lorehelm/data-provider';
import { useAtomValue } from 'jotai';
import { useRecoilValue } from 'recoil';
import {
  isAgentsEndpoint,
  isAssistantsEndpoint,
  type TMessageContentParts,
} from '@lorehelm/data-provider';
import type { TMessageProps, TMessageIcon } from '~/common';
import { useMessageHelpers, useLocalize, useAttachments, useContentMetadata } from '~/hooks';
import { cn, getHeaderPrefixForScreenReader, getMessageAriaLabel } from '~/utils';
import { getLoreHelmMessageLabel } from '~/utils/LoreHelmMessageLabel';
import MessageTimestamp from '~/components/Chat/Messages/ui/MessageTimestamp';
import MessageIcon from '~/components/Chat/Messages/MessageIcon';
import ContentParts from './Content/ContentParts';
import ReviewNotice from '../ReviewNotice';
import ResultWindow from './Content/ResultWindow';
import ResultTables from './Content/ResultTables';
import { fontSizeAtom } from '~/store/fontSize';
import { ErrorMessage } from './Content/MessageContent';
import { messageFailure } from '~/utils/failedTurn';
import MultiMessage from './MultiMessage';
import HoverButtons from './HoverButtons';
import SubRow from './SubRow';
import WorkflowDetails from './WorkflowDetails';
import store from '~/store';

export default function Message(props: TMessageProps) {
  const localize = useLocalize();
  const { message, siblingIdx, setSiblingIdx, currentEditId, setCurrentEditId } = props;
  const { attachments, searchResults } = useAttachments({
    messageId: message?.messageId,
    attachments: message?.attachments,
  });
  const {
    edit,
    agent,
    isLast,
    enterEdit,
    assistant,
    handleScroll,
    conversation,
    isSubmitting,
    latestMessageId,
    handleContinue,
    copyToClipboard,
    regenerateMessage,
  } = useMessageHelpers(props);

  const fontSize = useAtomValue(fontSizeAtom);
  const maximizeChatSpace = useRecoilValue(store.maximizeChatSpace);
  const { children, messageId = null, isCreatedByUser } = message ?? {};
  const execution = message?.metadata?.businessSkillExecution;
  const requiresReview = Boolean(
    !isCreatedByUser &&
      execution &&
      typeof execution === 'object' &&
      'reason' in execution &&
      execution.reason === 'ASSISTANT_REVIEW_REQUIRED',
  );

  const name = useMemo(() => {
    let result = '';
    if (isCreatedByUser === true) {
      result = localize('com_user_message');
    } else {
      result = getLoreHelmMessageLabel({
        agentName: agent?.name,
        assistantName: assistant?.name,
        isAgentConversation: isAgentsEndpoint(conversation?.endpoint),
        isAssistantConversation: isAssistantsEndpoint(conversation?.endpoint),
        storedSender: message?.sender,
        assistantFallback: localize('com_ui_assistant'),
        LoreHelmName: localize('com_ui_lorehelm_assistant_name'),
      });
    }

    return result;
  }, [assistant, agent, conversation?.endpoint, isCreatedByUser, localize, message?.sender]);

  const iconData: TMessageIcon = useMemo(
    () => ({
      endpoint: message?.endpoint ?? conversation?.endpoint,
      model: message?.model ?? conversation?.model,
      iconURL: message?.iconURL ?? conversation?.iconURL,
      modelLabel: name,
      isCreatedByUser: message?.isCreatedByUser,
    }),
    [
      name,
      conversation?.endpoint,
      conversation?.iconURL,
      conversation?.model,
      message?.model,
      message?.iconURL,
      message?.endpoint,
      message?.isCreatedByUser,
    ],
  );

  const { hasParallelContent } = useContentMetadata(message);
  const messageWidthClass = hasParallelContent ? 'w-full' : 'w-11/12';

  if (!message) {
    return null;
  }

  const getChatWidthClass = () => {
    if (maximizeChatSpace) {
      return 'w-full max-w-full md:px-5 lg:px-1 xl:px-5';
    }
    if (hasParallelContent) {
      return 'md:max-w-[58rem] xl:max-w-[70rem]';
    }
    return 'md:max-w-[47rem] xl:max-w-[55rem]';
  };

  const baseClasses = {
    common: 'group mx-auto flex flex-1 gap-3 transition-all duration-300 transform-gpu',
    chat: getChatWidthClass(),
  };

  return (
    <>
      <div
        className={cn(
          'rate-message-shell w-full border-0 bg-transparent dark:border-0 dark:bg-transparent',
          isCreatedByUser ? 'rate-user-message' : 'rate-assistant-message',
        )}
        onWheel={handleScroll}
        onTouchMove={handleScroll}
      >
        <div className="rate-message-padding m-auto justify-center p-4 py-2 md:gap-6">
          <div
            id={messageId ?? ''}
            aria-label={getMessageAriaLabel(message, localize)}
            className={cn(
              baseClasses.common,
              baseClasses.chat,
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-xheavy',
              'message-render',
            )}
          >
            {!hasParallelContent && !isCreatedByUser && (
              <div className="rate-message-avatar relative flex flex-shrink-0 flex-col items-center">
                <div className="flex size-7 items-center justify-center overflow-hidden rounded-full pt-0.5">
                  <MessageIcon iconData={iconData} assistant={assistant} agent={agent} />
                </div>
              </div>
            )}
            <div
              className={cn(
                'relative flex flex-col',
                messageWidthClass,
                isCreatedByUser && !hasParallelContent && 'w-auto min-w-0 flex-1',
                isCreatedByUser ? 'user-turn' : 'agent-turn',
              )}
            >
              {!hasParallelContent && isCreatedByUser && (
                <div className="mb-1 flex items-center justify-end gap-2">
                  <h2 className={cn('select-none font-semibold text-text-primary', fontSize)}>
                    <span className="sr-only">
                      {getHeaderPrefixForScreenReader(message, localize)}
                    </span>
                    {name}
                  </h2>
                  <div className="flex size-7 flex-shrink-0 items-center justify-center overflow-hidden rounded-full pt-0.5">
                    <MessageIcon iconData={iconData} assistant={assistant} agent={agent} />
                  </div>
                </div>
              )}
              {!hasParallelContent && !isCreatedByUser && (
                <h2 className={cn('select-none font-semibold text-text-primary', fontSize)}>
                  <span className="sr-only">
                    {getHeaderPrefixForScreenReader(message, localize)}
                  </span>
                  {name}
                  <MessageTimestamp value={message.createdAt ?? message.clientTimestamp} />
                </h2>
              )}
              <div className={cn('flex w-full flex-col gap-1', isCreatedByUser && 'items-end')}>
                <div className="flex min-h-[20px] w-full max-w-full flex-grow flex-col gap-0">
                  {!isCreatedByUser && message.metadata?.workflowRun != null && (
                    <WorkflowDetails value={message.metadata.workflowRun} />
                  )}
                  {!isCreatedByUser && <ResultWindow delivery={message.metadata?.resultDelivery} />}
                  {requiresReview && <ReviewNotice autoOpen={isLast && !isSubmitting} />}
                  {!requiresReview &&
                    (messageFailure(message) ? (
                      <ErrorMessage
                        message={message}
                        text={messageFailure(message)!}
                        onRetry={isSubmitting ? undefined : () => regenerateMessage()}
                      />
                    ) : (
                      <ContentParts
                        edit={edit}
                        isLast={isLast}
                        enterEdit={enterEdit}
                        siblingIdx={siblingIdx}
                        attachments={attachments}
                        isSubmitting={isSubmitting}
                        searchResults={searchResults}
                        manualSkills={message.manualSkills}
                        messageId={message.messageId}
                        setSiblingIdx={setSiblingIdx}
                        isCreatedByUser={message.isCreatedByUser}
                        conversationId={conversation?.conversationId}
                        isLatestMessage={messageId === latestMessageId}
                        content={message.content as Array<TMessageContentParts | undefined>}
                      />
                    ))}
                  {!isCreatedByUser && (
                    <ResultTables
                      value={message.metadata?.resultTables}
                      conversationId={message.conversationId}
                      messageId={message.messageId}
                    />
                  )}
                  {readClientDeliveryError(message.metadata?.resultDeliveryError)?.status ===
                    'PARTIAL' && (
                    <ErrorMessage
                      message={message}
                      onRetry={isSubmitting ? undefined : () => regenerateMessage()}
                    />
                  )}
                </div>
                {isCreatedByUser && (
                  <MessageTimestamp
                    value={message.createdAt ?? message.clientTimestamp}
                    className="ml-0 mr-1 mt-1 self-end"
                  />
                )}
                {isLast && isSubmitting ? (
                  <div className="mt-1 h-[31px] bg-transparent" />
                ) : (
                  <SubRow classes={cn('text-xs', isCreatedByUser && 'justify-end')}>
                    <HoverButtons
                      isEditing={edit}
                      message={message}
                      enterEdit={enterEdit}
                      isSubmitting={isSubmitting}
                      conversation={conversation ?? null}
                      regenerate={() => regenerateMessage()}
                      copyToClipboard={copyToClipboard}
                      handleContinue={handleContinue}
                      latestMessageId={latestMessageId}
                      isLast={isLast}
                    />
                  </SubRow>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      <MultiMessage
        messageId={messageId}
        conversation={conversation}
        messagesTree={children ?? []}
        currentEditId={currentEditId}
        setCurrentEditId={setCurrentEditId}
      />
    </>
  );
}
