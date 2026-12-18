import { ContentTypes } from '@lorehelm/data-provider';
import type { TMessage } from '@lorehelm/data-provider';
import { messageFailure } from '~/utils/failedTurn';

export function isAwaitingAnswer(
  message: Pick<TMessage, 'isCreatedByUser' | 'error' | 'text' | 'content'>,
): boolean {
  if (message.isCreatedByUser || message.error || message.text?.trim()) return false;
  return !(message.content ?? []).some((part) => {
    if (!part) return false;
    if (part.type === ContentTypes.TEXT) {
      return Boolean((typeof part.text === 'string' ? part.text : part.text?.value)?.trim());
    }
    return (
      part.type === ContentTypes.ERROR ||
      part.type === ContentTypes.IMAGE_FILE ||
      part.type === ContentTypes.IMAGE_URL ||
      part.type === ContentTypes.VIDEO_URL ||
      part.type === ContentTypes.INPUT_AUDIO
    );
  });
}

export function isContinuingAnswer(message: TMessage): boolean {
  return !message.isCreatedByUser && !messageFailure(message) && !isAwaitingAnswer(message);
}
