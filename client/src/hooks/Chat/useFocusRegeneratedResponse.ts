import { useRecoilCallback } from 'recoil';
import type { TMessage } from '@lorehelm/data-provider';
import store from '~/store';

export function regeneratedPreservedSiblingIndex(
  parentMessageId: string,
  targetMessageId: string,
  messages: TMessage[],
): number | undefined {
  const siblings = messages.filter((message) => message.parentMessageId === parentMessageId);
  const targetIndex = siblings.findIndex((message) => message.messageId === targetMessageId);
  return targetIndex >= 0 ? siblings.length - targetIndex : undefined;
}

export function historicalBlockedBranchIndex(
  messagesTree: Array<Partial<TMessage>>,
): number | undefined {
  if (messagesTree.length < 2) return;
  const latest = messagesTree[messagesTree.length - 1];
  const outcome = latest?.metadata?.businessSkillExecution as { status?: string } | undefined;
  if (outcome?.status !== 'BLOCKED' && latest?.error !== true) return;
  for (let index = messagesTree.length - 2; index >= 0; index--) {
    const prior = messagesTree[index];
    if ((prior?.children?.length ?? 0) > 0 && prior?.error !== true)
      return messagesTree.length - index - 1;
  }
}

/** Keep the selected answer visible during generation; focus the new sibling
 * only after a successful final response. */
export default function useFocusRegeneratedResponse() {
  return useRecoilCallback(
    ({ set }) =>
      (
        parentMessageId?: string | null,
        preserve?: { targetMessageId?: string | null; messages: TMessage[] },
      ) => {
        if (parentMessageId == null) {
          return;
        }
        if (preserve?.targetMessageId) {
          const preservedIndex = regeneratedPreservedSiblingIndex(
            parentMessageId,
            preserve.targetMessageId,
            preserve.messages,
          );
          if (preservedIndex !== undefined) {
            // One optimistic sibling is appended after the existing messages.
            set(store.messagesSiblingIdxFamily(parentMessageId), preservedIndex);
            return;
          }
        }
        set(store.messagesSiblingIdxFamily(parentMessageId), 0);
      },
    [],
  );
}
