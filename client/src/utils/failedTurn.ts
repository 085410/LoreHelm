import { readClientDeliveryError, sanitizeClientErrorMessage } from '@lorehelm/data-provider';
import type { TMessage } from '@lorehelm/data-provider';

export function messageFailure(message?: TMessage): string | undefined {
  if (!message || message.isCreatedByUser) return;
  const delivery = readClientDeliveryError(message.metadata?.resultDeliveryError);
  if (delivery) return delivery.status === 'FAILED' ? delivery.message : undefined;
  const errorPart = message.content?.find((part) => part?.type === 'error');
  if (errorPart?.type === 'error') return errorPart.error || 'GENERATION_FAILED';
  if (message.error) return message.text || 'GENERATION_FAILED';
}

export function failedTurn(messages: TMessage[], latest?: TMessage | null) {
  if (!latest || !messageFailure(latest)) return;
  const question = messages.find(
    (message) => message.messageId === latest.parentMessageId && message.isCreatedByUser,
  );
  if (!question || question.conversationId !== latest.conversationId) return;
  if (
    messages.some(
      (message) =>
        message.parentMessageId === latest.messageId ||
        (message.parentMessageId === question.messageId && message.messageId !== latest.messageId),
    )
  )
    return;
  return { question, response: latest };
}

export function failureDetail(text: string): string {
  return sanitizeClientErrorMessage(text);
}
