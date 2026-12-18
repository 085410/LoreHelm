import ExecutionDetails from '~/components/Chat/Messages/Content/ExecutionDetails';
import { readClientDeliveryError } from '@lorehelm/data-provider';
import { useCallback, useMemo, memo } from 'react';
import { useAtomValue } from 'jotai';
import { useRecoilValue } from 'recoil';
import type { TMessage, TMessageContentParts } from '@lorehelm/data-provider';
import type { TMessageProps, TMessageIcon, TMessageChatContext } from '~/common';
import { useAttachments, useLocalize, useMessageActions, useContentMetadata } from '~/hooks';
import { cn, getHeaderPrefixForScreenReader, getMessageAriaLabel } from '~/utils';
import MessageTimestamp from '~/components/Chat/Messages/ui/MessageTimestamp';
import ContentParts from '~/components/Chat/Messages/Content/ContentParts';
import CloudMedia from '~/components/Chat/Messages/Content/CloudMedia';
import Images from '~/components/Chat/Messages/Content/Images';
import PlaceholderRow from '~/components/Chat/Messages/ui/PlaceholderRow';
import PendingMessage from '~/components/Chat/Messages/ui/PendingMessage';
import { isAwaitingAnswer, isContinuingAnswer } from '~/components/Chat/Messages/ui/pending';
import ToolSources from '~/components/Chat/Messages/ui/ToolSources';
import HoverButtons from '~/components/Chat/Messages/HoverButtons';
import MessageIcon from '~/components/Chat/Messages/MessageIcon';
import SubRow from '~/components/Chat/Messages/SubRow';
import { fontSizeAtom } from '~/store/fontSize';
import store from '~/store';
import { messageFailure } from '~/utils/failedTurn';
import { ErrorMessage } from '~/components/Chat/Messages/Content/MessageContent';
import KnowledgeBaseSources from '~/components/Chat/Messages/KnowledgeBaseSources';
import WorkflowDetails from '~/components/Chat/Messages/WorkflowDetails';

type ContentRenderProps = {
  message?: TMessage;
  /**
   * Effective isSubmitting: false for non-latest messages, real value for latest.
   * Computed by the wrapper (MessageContent.tsx) so this memo'd component only re-renders
   * when the value actually matters.
   */
  isSubmitting?: boolean;
  /** Stable context object from wrapper — avoids ChatContext subscription inside memo */
  chatContext: TMessageChatContext;
} & Pick<
  TMessageProps,
  'currentEditId' | 'setCurrentEditId' | 'siblingIdx' | 'setSiblingIdx' | 'siblingCount'
>;

/**
 * Custom comparator for React.memo: compares `message` by key fields instead of reference
 * because `buildTree` creates new message objects on every streaming update for ALL messages.
 */
function areContentRenderPropsEqual(prev: ContentRenderProps, next: ContentRenderProps): boolean {
  if (prev.isSubmitting !== next.isSubmitting) {
    return false;
  }
  if (prev.chatContext !== next.chatContext) {
    return false;
  }
  if (prev.siblingIdx !== next.siblingIdx) {
    return false;
  }
  if (prev.siblingCount !== next.siblingCount) {
    return false;
  }
  if (prev.currentEditId !== next.currentEditId) {
    return false;
  }
  if (prev.setSiblingIdx !== next.setSiblingIdx) {
    return false;
  }
  if (prev.setCurrentEditId !== next.setCurrentEditId) {
    return false;
  }

  const prevMsg = prev.message;
  const nextMsg = next.message;
  if (prevMsg === nextMsg) {
    return true;
  }
  if (!prevMsg || !nextMsg) {
    return prevMsg === nextMsg;
  }

  return (
    prevMsg.messageId === nextMsg.messageId &&
    prevMsg.text === nextMsg.text &&
    prevMsg.error === nextMsg.error &&
    prevMsg.unfinished === nextMsg.unfinished &&
    prevMsg.createdAt === nextMsg.createdAt &&
    prevMsg.depth === nextMsg.depth &&
    prevMsg.isCreatedByUser === nextMsg.isCreatedByUser &&
    (prevMsg.children?.length ?? 0) === (nextMsg.children?.length ?? 0) &&
    prevMsg.content === nextMsg.content &&
    prevMsg.model === nextMsg.model &&
    prevMsg.endpoint === nextMsg.endpoint &&
    prevMsg.iconURL === nextMsg.iconURL &&
    prevMsg.metadata === nextMsg.metadata &&
    prevMsg.feedback?.rating === nextMsg.feedback?.rating &&
    (prevMsg.attachments?.length ?? 0) === (nextMsg.attachments?.length ?? 0) &&
    (prevMsg.manualSkills?.length ?? 0) === (nextMsg.manualSkills?.length ?? 0) &&
    (prevMsg.alwaysAppliedSkills?.length ?? 0) === (nextMsg.alwaysAppliedSkills?.length ?? 0) &&
    (prevMsg.quotes?.length ?? 0) === (nextMsg.quotes?.length ?? 0)
  );
}

const ContentRender = memo(function ContentRender({
  message: msg,
  siblingIdx,
  setSiblingIdx,
  currentEditId,
  setCurrentEditId,
  isSubmitting = false,
  chatContext,
}: ContentRenderProps) {
  const localize = useLocalize();
  const { attachments, searchResults } = useAttachments({
    messageId: msg?.messageId,
    attachments: msg?.attachments,
  });
  const {
    edit,
    agent,
    assistant,
    enterEdit,
    conversation,
    messageLabel,
    handleContinue,
    handleFeedback,
    latestMessageId,
    copyToClipboard,
    regenerateMessage,
    latestMessageDepth,
  } = useMessageActions({
    message: msg,
    searchResults,
    currentEditId,
    setCurrentEditId,
    chatContext,
  });
  const fontSize = useAtomValue(fontSizeAtom);
  const maximizeChatSpace = useRecoilValue(store.maximizeChatSpace);

  const handleRegenerateMessage = useCallback(() => regenerateMessage(), [regenerateMessage]);
  const isLast = useMemo(
    () => !(msg?.children?.length ?? 0) && (msg?.depth === latestMessageDepth || msg?.depth === -1),
    [msg?.children, msg?.depth, latestMessageDepth],
  );
  const hasNoChildren = !(msg?.children?.length ?? 0);
  const isLatestMessage = msg?.messageId === latestMessageId;

  const iconData: TMessageIcon = useMemo(
    () => ({
      endpoint: msg?.endpoint ?? conversation?.endpoint,
      model: msg?.model ?? conversation?.model,
      iconURL: msg?.iconURL,
      modelLabel: messageLabel,
      isCreatedByUser: msg?.isCreatedByUser,
    }),
    [
      messageLabel,
      conversation?.endpoint,
      conversation?.model,
      msg?.model,
      msg?.iconURL,
      msg?.endpoint,
      msg?.isCreatedByUser,
    ],
  );

  const { hasParallelContent } = useContentMetadata(msg);
  const messageWidthClass = hasParallelContent ? 'w-full' : 'w-11/12';

  if (!msg) {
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
    common: 'group mx-auto flex flex-1 gap-3 transition-all duration-300 transform-gpu ',
    chat: getChatWidthClass(),
  };

  const conditionalClasses = {
    focus: 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-xheavy',
  };

  return (
    <div
      id={msg.messageId}
      aria-label={getMessageAriaLabel(msg, localize)}
      className={cn(
        baseClasses.common,
        baseClasses.chat,
        conditionalClasses.focus,
        'message-render',
      )}
    >
      {!hasParallelContent && !msg.isCreatedByUser && (
        <div className="rate-message-avatar relative flex flex-shrink-0 flex-col items-center">
          <div className="flex size-7 items-center justify-center overflow-hidden rounded-full">
            <MessageIcon iconData={iconData} assistant={assistant} agent={agent} />
          </div>
        </div>
      )}

      <div
        className={cn(
          'relative flex flex-col',
          messageWidthClass,
          msg.isCreatedByUser && !hasParallelContent && 'w-auto min-w-0 flex-1',
          msg.isCreatedByUser ? 'user-turn' : 'agent-turn',
        )}
      >
        {!hasParallelContent && msg.isCreatedByUser && (
          <div className="mb-1 flex items-center justify-end gap-2">
            <h2 className={cn('select-none font-semibold', fontSize)}>
              <span className="sr-only">{getHeaderPrefixForScreenReader(msg, localize)}</span>
              {messageLabel}
            </h2>
            <div className="flex size-7 flex-shrink-0 items-center justify-center overflow-hidden rounded-full">
              <MessageIcon iconData={iconData} assistant={assistant} agent={agent} />
            </div>
          </div>
        )}
        {!hasParallelContent && !msg.isCreatedByUser && (
          <h2 className={cn('select-none font-semibold', fontSize)}>
            <span className="sr-only">{getHeaderPrefixForScreenReader(msg, localize)}</span>
            {messageLabel}
            <MessageTimestamp value={msg.createdAt ?? msg.clientTimestamp} />
          </h2>
        )}

        <div className={cn('flex w-full flex-col gap-1', msg.isCreatedByUser && 'items-end')}>
          <div className="flex min-h-[20px] w-full max-w-full flex-grow flex-col gap-0">
            {!msg.isCreatedByUser && msg.metadata?.workflowRun != null && (
              <WorkflowDetails value={msg.metadata.workflowRun} />
            )}
            {messageFailure(msg) ? (
              <>
                {msg.metadata?.executionTrace && (
                  <ExecutionDetails
                    trace={msg.metadata.executionTrace}
                    isSubmitting={isSubmitting}
                    toolCallCount={0}
                  />
                )}
                <CloudMedia trace={msg.metadata?.executionTrace} />
                <Images attachments={attachments} />
                <ErrorMessage
                  message={msg}
                  text={messageFailure(msg) ?? ''}
                  onRetry={isSubmitting ? undefined : handleRegenerateMessage}
                />
              </>
            ) : (
              <ContentParts
                edit={edit}
                isLast={isLast}
                enterEdit={enterEdit}
                siblingIdx={siblingIdx}
                messageId={msg.messageId}
                attachments={attachments}
                searchResults={searchResults}
                manualSkills={msg.manualSkills}
                executionTrace={msg.metadata?.executionTrace}
                hideEmptyCursor={true}
                setSiblingIdx={setSiblingIdx}
                isLatestMessage={isLatestMessage}
                isSubmitting={isSubmitting}
                isCreatedByUser={msg.isCreatedByUser}
                createdAt={msg.createdAt ?? msg.clientTimestamp}
                conversationId={conversation?.conversationId}
                content={msg.content as Array<TMessageContentParts | undefined>}
              />
            )}
            {readClientDeliveryError(msg.metadata?.resultDeliveryError)?.status === 'PARTIAL' && (
              <ErrorMessage
                message={msg}
                onRetry={isSubmitting ? undefined : handleRegenerateMessage}
              />
            )}
            <ToolSources message={msg} />
            <KnowledgeBaseSources message={msg} />
            <PendingMessage
              compact
              active={Boolean(
                isSubmitting &&
                  !messageFailure(msg) &&
                  (isAwaitingAnswer(msg) || (isLast && isContinuingAnswer(msg))),
              )}
              trace={msg.metadata?.executionTrace}
            />
          </div>
          {msg.isCreatedByUser && (
            <MessageTimestamp
              value={msg.createdAt ?? msg.clientTimestamp}
              className="ml-0 mr-1 mt-1 self-end"
            />
          )}
          {hasNoChildren && isSubmitting ? (
            <PlaceholderRow />
          ) : (
            <SubRow classes={cn('text-xs', msg.isCreatedByUser && 'justify-end')}>
              <HoverButtons
                message={msg}
                isEditing={edit}
                enterEdit={enterEdit}
                isSubmitting={chatContext.isSubmitting}
                conversation={conversation ?? null}
                regenerate={handleRegenerateMessage}
                copyToClipboard={copyToClipboard}
                handleContinue={handleContinue}
                latestMessageId={latestMessageId}
                handleFeedback={handleFeedback}
                isLast={isLast}
              />
            </SubRow>
          )}
        </div>
      </div>
    </div>
  );
}, areContentRenderPropsEqual);
ContentRender.displayName = 'ContentRender';

export default ContentRender;
