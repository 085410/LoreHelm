import { memo, useCallback, useEffect } from 'react';
import { useRecoilValue } from 'recoil';
import { useForm } from 'react-hook-form';
import { Button, Spinner } from '@lorehelm/client';
import { useParams } from 'react-router-dom';
import { Constants, buildTree, dataService, WORKFLOW_MAINTENANCE } from '@lorehelm/data-provider';
import { useMutation } from '@tanstack/react-query';
import type { TMessage } from '@lorehelm/data-provider';
import type { ChatFormValues } from '~/common';
import {
  useAddedResponse,
  useResumeOnLoad,
  useAdaptiveSSE,
  useChatHelpers,
  useLocalize,
} from '~/hooks';
import { ChatContext, AddedChatContext, ChatFormProvider, useFileMapContext } from '~/Providers';
import ConversationStarters from './Input/ConversationStarters';
import { useGetMessagesByConvoId } from '~/data-provider';
import MessagesView from './Messages/MessagesView';
import RateDynamicBackground from './Background';
import Presentation from './Presentation';
import ChatForm from './Input/ChatForm';
import Landing from './Landing';
import Header from './Header';
import Footer from './Footer';
import { cn, logger } from '~/utils';
import store from '~/store';

function LoadingSpinner() {
  return (
    <div className="relative flex-1 overflow-hidden overflow-y-auto">
      <div className="relative flex h-full items-center justify-center">
        <Spinner className="text-text-primary" />
      </div>
    </div>
  );
}

function ChatView({ index = 0 }: { index?: number }) {
  const { conversationId } = useParams();
  const rootSubmission = useRecoilValue(store.submissionByIndex(index));
  const isSubmitting = useRecoilValue(store.isSubmittingFamily(index));
  const centerFormOnLanding = useRecoilValue(store.centerFormOnLanding);

  const methods = useForm<ChatFormValues>({
    defaultValues: { text: '' },
  });

  const fileMap = useFileMapContext();

  const {
    data: messagesTree = null,
    isLoading,
    isFetching,
  } = useGetMessagesByConvoId(
    conversationId ?? '',
    {
      select: useCallback(
        (data: TMessage[]) => {
          if (!isSubmitting) {
            const siblings = new Map<string, string[]>();
            for (const message of data) {
              if (message.isCreatedByUser || !message.parentMessageId) continue;
              const ids = siblings.get(message.parentMessageId) ?? [];
              ids.push(message.messageId);
              siblings.set(message.parentMessageId, ids);
            }
            for (const [parentMessageId, assistantMessageIds] of siblings) {
              if (assistantMessageIds.length < 2) continue;
              logger.debug('message_branch', {
                source: 'query_cache',
                conversationId,
                parentMessageId,
                assistantMessageIds,
                branchSiblingCount: assistantMessageIds.length,
              });
            }
          }
          const dataTree = buildTree({ messages: data, fileMap });
          return dataTree?.length === 0 ? null : (dataTree ?? null);
        },
        [fileMap, isSubmitting, conversationId],
      ),
      enabled: !!fileMap,
      refetchOnMount: (query) =>
        !isSubmitting &&
        Boolean(conversationId && conversationId !== Constants.NEW_CONVO) &&
        query.state.data?.length === 0,
    },
    { isStreaming: isSubmitting },
  );

  const chatHelpers = useChatHelpers(index, conversationId);
  const localize = useLocalize();
  const { data: waitingData, refetch: refetchWaiting } = chatHelpers.workflowChatWait;
  const workflowUnavailable = WORKFLOW_MAINTENANCE && Boolean(chatHelpers.workflowAgent);
  const waiting = workflowUnavailable ? undefined : waitingData?.run;
  const messages =
    waiting || conversationId !== Constants.NEW_CONVO ? chatHelpers.getMessages() : [];
  const welcome = messages?.find((message) => typeof message.metadata?.workflowWelcome === 'string')
    ?.metadata?.workflowWelcome;
  const hasQuestionMessage = messages?.some(
    (message) => message.messageId === waiting?.deliveryMessageId,
  );
  const cancelWaiting = useMutation(dataService.cancelWorkflowRun, {
    onSuccess: () => refetchWaiting(),
  });
  useEffect(() => {
    if (!isSubmitting && chatHelpers.workflowChatWait.isFetched) void refetchWaiting();
  }, [
    isSubmitting,
    chatHelpers.latestMessageId,
    chatHelpers.workflowChatWait.isFetched,
    refetchWaiting,
  ]);
  const addedChatHelpers = useAddedResponse();

  useAdaptiveSSE(rootSubmission, chatHelpers, false, index);

  // Auto-resume if navigating back to conversation with active job
  // Wait for messages to load before resuming to avoid race condition
  const isLoadingMessages = isLoading || (isFetching && !messagesTree);
  useResumeOnLoad(conversationId, chatHelpers.getMessages, index, !isLoadingMessages);

  let content: JSX.Element | null | undefined;
  const isLandingPage =
    (!messagesTree || messagesTree.length === 0) &&
    (conversationId === Constants.NEW_CONVO || !conversationId);
  const hasOverview = isLandingPage && Boolean(chatHelpers.conversation?.agent_id);

  if (isLoadingMessages && !isLandingPage) {
    content = <LoadingSpinner />;
  } else if (!isLandingPage) {
    content = <MessagesView messagesTree={messagesTree} />;
  } else {
    content = <Landing centerFormOnLanding={centerFormOnLanding} />;
  }

  return (
    <ChatFormProvider {...methods}>
      <ChatContext.Provider value={chatHelpers}>
        <AddedChatContext.Provider value={addedChatHelpers}>
          <Presentation>
            <div
              className="lorehelm-chat-background relative flex h-full w-full flex-col"
              data-landing={isLandingPage || undefined}
            >
              <RateDynamicBackground />
              <Header />
              <>
                <div
                  className={cn(
                    'lorehelm-chat-body flex min-h-0 flex-col',
                    isLandingPage ? 'flex-1 items-center overflow-y-auto' : 'flex-1',
                  )}
                >
                  {!isLandingPage && typeof welcome === 'string' && welcome.trim() && (
                    <div className="mx-auto w-full max-w-3xl whitespace-pre-wrap px-5 py-3 text-sm text-text-secondary">
                      {welcome}
                    </div>
                  )}
                  {content}
                  <div
                    className={cn(
                      'lorehelm-composer-dock w-full shrink-0',
                      isLandingPage && 'max-w-3xl transition-all duration-200 xl:max-w-4xl',
                      isLandingPage && !hasOverview && centerFormOnLanding && 'sm:mb-auto',
                      hasOverview && 'mt-auto shrink-0 pb-2 pt-4',
                    )}
                  >
                    {isLandingPage && !workflowUnavailable && <ConversationStarters />}
                    {waiting?.waiting && !isSubmitting && (
                      <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-2 px-4 py-2 text-sm">
                        <span role="status" className="flex-1 whitespace-pre-wrap">
                          {localize('com_ui_workflow_chat_waiting')}
                          {!hasQuestionMessage && ` ${waiting.waiting.question}`}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={cancelWaiting.isLoading}
                          onClick={() => cancelWaiting.mutate(waiting.runId)}
                        >
                          {localize('com_ui_workflow_chat_cancel_waiting')}
                        </Button>
                        {cancelWaiting.isError && (
                          <span role="alert" className="w-full">
                            {localize('com_ui_workflow_chat_cancel_error')}
                          </span>
                        )}
                      </div>
                    )}
                    {workflowUnavailable ? (
                      <p role="status" className="px-4 py-3 text-center text-sm text-text-secondary">
                        {localize('com_ui_workflow_maintenance')}
                      </p>
                    ) : (
                      <ChatForm index={index} />
                    )}
                    {!isLandingPage && <Footer />}
                  </div>
                </div>
                {isLandingPage && <Footer />}
              </>
            </div>
          </Presentation>
        </AddedChatContext.Provider>
      </ChatContext.Provider>
    </ChatFormProvider>
  );
}

export default memo(ChatView);
