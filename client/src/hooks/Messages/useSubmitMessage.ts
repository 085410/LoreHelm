import { useCallback, useEffect, useRef } from 'react';
import { useRecoilValue, useSetRecoilState } from 'recoil';
import { replaceSpecialVars } from '@lorehelm/data-provider';
import { useChatContext, useChatFormContext, useAddedChatContext } from '~/Providers';
import { useLatestMessage } from '~/hooks/Messages/useLatestMessage';
import { useAuthContext } from '~/hooks/AuthContext';
import { mainTextareaId } from '~/common';
import store from '~/store';
import { failedTurn } from '~/utils/failedTurn';

export default function useSubmitMessage() {
  const { user } = useAuthContext();
  const methods = useChatFormContext();
  const { conversation: addedConvo } = useAddedChatContext();
  const { ask, index, getMessages, setMessages, isSubmitting } = useChatContext();
  const latestMessage = useLatestMessage(index);
  const restoredFailure = useRef<string>();

  useEffect(() => {
    if (isSubmitting) {
      restoredFailure.current = undefined;
      return;
    }
    const failed = failedTurn(getMessages() ?? [], latestMessage);
    if (!failed || restoredFailure.current === failed.response.messageId) return;
    restoredFailure.current = failed.response.messageId;
    if (!methods.getValues('text')?.trim()) {
      methods.setValue('text', failed.question.text, { shouldValidate: true });
    }
  }, [latestMessage, isSubmitting, getMessages, methods]);

  const autoSendPrompts = useRecoilValue(store.autoSendPrompts);
  const setActivePrompt = useSetRecoilState(store.activePromptByIndex(index));

  const submitMessage = useCallback(
    (data?: { text: string }) => {
      if (!data) {
        return console.warn('No data provided to submitMessage');
      }
      const rootMessages = getMessages();
      const isLatestInRootMessages = rootMessages?.some(
        (message) => message.messageId === latestMessage?.messageId,
      );
      if (!isLatestInRootMessages && latestMessage) {
        setMessages([...(rootMessages || []), latestMessage]);
      }

      const failed = failedTurn(rootMessages ?? [], latestMessage);
      const submitted = ask(
        {
          text: data.text,
          ...(failed && {
            overrideUserMessageId: failed.question.messageId,
            parentMessageId: failed.question.parentMessageId,
            conversationId: failed.question.conversationId,
          }),
        },
        {
          addedConvo: addedConvo ?? undefined,
          ...(failed && {
            editedMessageId: failed.response.messageId,
            overrideMessages: (rootMessages ?? []).filter(
              (message) =>
                message.messageId !== failed.question.messageId &&
                message.messageId !== failed.response.messageId,
            ),
            overrideFiles: failed.question.files,
            overrideManualSkills: failed.question.manualSkills,
            overrideQuotes: failed.question.quotes,
          }),
        },
      );
      if (submitted === false) {
        return false;
      }
      methods.reset();
    },
    [ask, methods, addedConvo, setMessages, getMessages, latestMessage],
  );

  const submitPrompt = useCallback(
    (text: string) => {
      const parsedText = replaceSpecialVars({ text, user });
      if (autoSendPrompts) {
        submitMessage({ text: parsedText });
        return;
      }

      const textarea = document.getElementById(mainTextareaId) as HTMLTextAreaElement | null;
      const currentText = textarea?.value ?? methods.getValues('text');
      const newText = currentText.trim().length > 1 ? `\n${parsedText}` : parsedText;
      setActivePrompt(newText);
    },
    [autoSendPrompts, submitMessage, setActivePrompt, methods, user],
  );

  return { submitMessage, submitPrompt };
}
