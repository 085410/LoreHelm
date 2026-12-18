import { useRecoilState } from 'recoil';
import { useEffect, useCallback, useRef } from 'react';
import { isAssistantsEndpoint } from '@lorehelm/data-provider';
import type { TMessage } from '@lorehelm/data-provider';
import type { TMessageProps } from '~/common';
import MessageContent from '~/components/Messages/MessageContent';
import MessageParts from './MessageParts';
import Message from './Message';
import { logger } from '~/utils';
import { historicalBlockedBranchIndex } from '~/hooks/Chat/useFocusRegeneratedResponse';
import store from '~/store';

export default function MultiMessage({
  // messageId is used recursively here
  messageId,
  messagesTree,
  currentEditId,
  setCurrentEditId,
}: TMessageProps) {
  const [siblingIdx, setSiblingIdx] = useRecoilState(store.messagesSiblingIdxFamily(messageId));
  const hydratedBranchChecked = useRef(false);

  const setSiblingIdxRev = useCallback(
    (value: number) => {
      setSiblingIdx((messagesTree?.length ?? 0) - value - 1);
    },
    [messagesTree?.length, setSiblingIdx],
  );

  useEffect(() => {
    if (messagesTree?.length && siblingIdx >= messagesTree.length) {
      setSiblingIdx(0);
    }
  }, [siblingIdx, messagesTree?.length, setSiblingIdx]);

  useEffect(() => {
    if (hydratedBranchChecked.current || !messagesTree?.length) return;
    hydratedBranchChecked.current = true;
    if (siblingIdx !== 0) return;
    const historicalIndex = historicalBlockedBranchIndex(messagesTree);
    if (historicalIndex !== undefined) setSiblingIdx(historicalIndex);
  }, [messagesTree, siblingIdx, setSiblingIdx]);

  useEffect(() => {
    if ((messagesTree?.length ?? 0) > 1) {
      logger.debug('message_branch', {
        source: 'render_tree',
        parentMessageId: messageId,
        branchSiblingCount: messagesTree?.length,
        assistantMessageIds: messagesTree?.map((message) => message?.messageId),
        activeSiblingIndex: (messagesTree?.length ?? 0) - siblingIdx - 1,
      });
    }
  }, [messageId, messagesTree, siblingIdx]);

  if (!(messagesTree && messagesTree.length)) {
    return null;
  }

  const currentSiblingIdx = messagesTree.length - siblingIdx - 1;
  const message = messagesTree[currentSiblingIdx] as TMessage | undefined;

  if (!message) {
    return null;
  }

  /**
   * No explicit key — React uses positional reconciliation since MultiMessage
   * always renders exactly one child at this position.
   *
   * Both messageId and parentMessageId change during the SSE lifecycle
   * (client UUID → createdHandler ID → server ID), so neither can serve as a
   * stable key. Using either caused React to unmount/remount the entire subtree
   * on each SSE event, destroying memoized state and causing visible flickering.
   *
   * Without a key, React reuses the component instance and updates props in place.
   * The memo comparators on ContentRender/MessageRender handle field-level diffing,
   * and sibling switches work correctly because the message prop changes entirely.
   */
  const sharedProps = {
    message,
    currentEditId,
    setCurrentEditId,
    siblingIdx: currentSiblingIdx,
    siblingCount: messagesTree.length,
    setSiblingIdx: setSiblingIdxRev,
  };

  if (isAssistantsEndpoint(message.endpoint) && message.content) {
    return <MessageParts {...sharedProps} />;
  } else if (message.content) {
    return <MessageContent {...sharedProps} />;
  }

  return <Message {...sharedProps} />;
}
