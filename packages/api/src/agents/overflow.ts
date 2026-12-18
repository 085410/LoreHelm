import { ContentTypes } from '@lorehelm/data-provider';
import type { TMessage } from '@lorehelm/data-provider';
import {
  CONTEXT_EXHAUSTED_MESSAGE,
  CONTEXT_CAPACITY_MESSAGE,
  isContextWindowError,
} from './budget';

export async function persistContextFailure(input: {
  error: { code?: string; message?: string; reason?: string };
  userMessage: TMessage;
  responseMessageId: string;
  model?: string;
  save: (message: TMessage) => Promise<unknown>;
}): Promise<TMessage | undefined> {
  if (!isContextWindowError(input.error)) return undefined;
  const message =
    input.error.reason === 'HISTORY_TOO_LARGE'
      ? CONTEXT_EXHAUSTED_MESSAGE
      : CONTEXT_CAPACITY_MESSAGE;
  const response: TMessage = {
    messageId: input.responseMessageId,
    parentMessageId: input.userMessage.messageId,
    conversationId: input.userMessage.conversationId,
    sender: 'Assistant',
    model: input.model,
    isCreatedByUser: false,
    error: true,
    text: message,
    content: [{ type: ContentTypes.TEXT, text: message }],
  };
  await input.save(input.userMessage);
  await input.save(response);
  return response;
}
