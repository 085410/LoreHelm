import { memo, useRef, useMemo, useCallback } from 'react';
import { ContentTypes } from '@lorehelm/data-provider';
import type {
  TMessageContentParts,
  SearchResultData,
  TAttachment,
  Agents,
  PartMetadata,
  TFile,
} from '@lorehelm/data-provider';
import type { ToolCallGroupExpansionState } from './ToolCallGroup';
import { ParallelContentRenderer, type PartWithIndex } from './ParallelContent';
import { mapAttachments, groupSequentialToolCalls } from '~/utils';
import { MessageContext, SearchContext } from '~/Providers';
import useMessageRenderKey from '~/hooks/Messages/useMessageRenderKey';
import { isPrivateDocumentAttachment } from './Parts/attachmentTypes';
import { EditTextPart, EmptyText, AttachmentGroup } from './Parts';
import ExecutionDetails from './ExecutionDetails';
import ToolCallGroup from './ToolCallGroup';
import ToolCall from './ToolCall';
import Container from './Container';
import Delivery from './Delivery';
import CloudMedia from './CloudMedia';
import { splitToolImages } from './Images';
import Part from './Part';

const getToolCallId = (part: TMessageContentParts): string =>
  (part?.[ContentTypes.TOOL_CALL] as Agents.ToolCall | undefined)?.id ?? '';

const isExecutionPart = (part: TMessageContentParts): boolean =>
  part.type === ContentTypes.THINK ||
  part.type === ContentTypes.TOOL_CALL ||
  part.type === ContentTypes.AGENT_UPDATE ||
  part.type === ContentTypes.SUMMARY;

const getToolGroupId = (parts: PartWithIndex[], fallbackScope: number): string => {
  const firstPart = parts[0];
  if (!firstPart) {
    return 'empty';
  }
  const toolCallId = getToolCallId(firstPart.part);
  if (toolCallId) {
    return `tool:${toolCallId}`;
  }
  return `fallback:${fallbackScope}:${firstPart.idx}`;
};

type PartWithContextProps = {
  part: TMessageContentParts;
  idx: number;
  isLastPart: boolean;
  messageId: string;
  conversationId?: string | null;
  nextType?: string;
  isSubmitting: boolean;
  isLatestMessage?: boolean;
  isCreatedByUser: boolean;
  isLast: boolean;
  partAttachments: TAttachment[] | undefined;
  hideAttachments?: boolean;
  onToolExpand?: () => void;
};

const PartWithContext = memo(function PartWithContext({
  part,
  idx,
  isLastPart,
  messageId,
  conversationId,
  nextType,
  isSubmitting,
  isLatestMessage,
  isCreatedByUser,
  isLast,
  partAttachments,
  hideAttachments,
  onToolExpand,
}: PartWithContextProps) {
  const contextValue = useMemo(
    () => ({
      messageId,
      isExpanded: true as const,
      conversationId,
      partIndex: idx,
      nextType,
      isSubmitting,
      isLatestMessage,
    }),
    [messageId, conversationId, idx, nextType, isSubmitting, isLatestMessage],
  );

  return (
    <MessageContext.Provider value={contextValue}>
      <Part
        part={part}
        attachments={partAttachments}
        isSubmitting={isSubmitting}
        isCreatedByUser={isCreatedByUser}
        isLast={isLastPart}
        showCursor={isLastPart && isLast}
        hideAttachments={hideAttachments}
        onToolExpand={onToolExpand}
      />
    </MessageContext.Provider>
  );
});

type ContentPartsProps = {
  content: Array<TMessageContentParts | undefined> | undefined;
  messageId: string;
  /**
   * Skill names the user invoked manually via the `$` popover on this turn.
   * `createdHandler` seeds this on the assistant placeholder from
   * `submission.manualSkills`, and `finalHandler`'s server-backed
   * `responseMessage` replacement drops it — so the field is naturally
   * present only for the lifetime of the stream. Scalar string array (not
   * the full message object) so `React.memo` stays shallow-happy.
   */
  manualSkills?: string[];
  executionTrace?: unknown;
  /** ISO timestamp of the parent message, surfaced in parallel column headers. */
  createdAt?: string | null;
  conversationId?: string | null;
  attachments?: TAttachment[];
  searchResults?: { [key: string]: SearchResultData };
  isCreatedByUser: boolean;
  isLast: boolean;
  isSubmitting: boolean;
  isLatestMessage?: boolean;
  hideEmptyCursor?: boolean;
  edit?: boolean;
  enterEdit?: (cancel?: boolean) => void | null | undefined;
  siblingIdx?: number;
  setSiblingIdx?:
    | ((value: number) => void | React.Dispatch<React.SetStateAction<number>>)
    | null
    | undefined;
};

/**
 * ContentParts renders message content parts, handling both sequential and parallel layouts.
 *
 * For 90% of messages (single-agent, no parallel execution), this renders sequentially.
 * For multi-agent parallel execution, it uses ParallelContentRenderer to show columns.
 */
const ContentParts = memo(function ContentParts({
  edit,
  isLast,
  content,
  manualSkills,
  executionTrace,
  messageId,
  enterEdit,
  siblingIdx,
  attachments,
  isSubmitting,
  setSiblingIdx,
  searchResults,
  conversationId,
  isCreatedByUser,
  isLatestMessage,
  hideEmptyCursor = false,
  createdAt,
}: ContentPartsProps) {
  const { attachmentMap, deliveredFiles, toolImages } = useMemo(() => {
    const inline: TAttachment[] = [];
    const files = new Map<string, TAttachment>();
    const { images, remaining } = isCreatedByUser
      ? { images: [], remaining: attachments ?? [] }
      : splitToolImages(attachments, content);
    for (const attachment of remaining) {
      const file = attachment as Partial<TFile>;
      if (
        !isCreatedByUser &&
        isPrivateDocumentAttachment(attachment) &&
        file.file_id &&
        file.filepath &&
        file.status !== 'pending'
      ) {
        files.set(file.file_id, attachment);
      } else {
        inline.push(attachment);
      }
    }
    return {
      attachmentMap: mapAttachments(inline),
      deliveredFiles: [...files.values()],
      toolImages: images,
    };
  }, [attachments, content, isCreatedByUser]);
  const effectiveIsSubmitting = !isCreatedByUser && isLatestMessage ? isSubmitting : false;
  const toolGroupExpansionRef = useRef(new Map<string, ToolCallGroupExpansionState>());
  const renderKey = useMessageRenderKey({
    messageId,
    conversationId,
    siblingIdx,
    isSubmitting: effectiveIsSubmitting,
  });
  const fallbackScopeRef = useRef(renderKey);
  if (fallbackScopeRef.current !== renderKey) {
    toolGroupExpansionRef.current.clear();
    fallbackScopeRef.current = renderKey;
  }
  const fallbackScope = renderKey;

  const handleGroupExpansionChange = useCallback(
    (groupId: string, state: ToolCallGroupExpansionState) => {
      if (!state.userOverride) {
        toolGroupExpansionRef.current.delete(groupId);
        return;
      }
      toolGroupExpansionRef.current.set(groupId, state);
    },
    [],
  );

  /**
   * Interim skill cards — rendered in a separate slot ABOVE the Parts
   * iteration based purely on the `manualSkills` message field. `content`
   * is only read to determine the "Running → Ran" visual transition
   * (`hasRealContent`), never to gate visibility, so backend deltas /
   * optimistic emissions can't race the pending cards off the screen.
   *
   * Lifecycle:
   *  - `useChatFunctions` seeds `manualSkills` on the assistant placeholder
   *    at construction → cards appear immediately on submit, with the
   *    animated "Running X" state (no content yet).
   *  - Through the stream, `useStepHandler` spreads the response on every
   *    update so `manualSkills` rides along; once the first real content
   *    part lands, `hasRealContent` flips true and the cards switch to
   *    the static "Ran X" state — matching what users see for
   *    model-invoked skills as they finish priming.
   *  - At finalize, `finalHandler` replaces the message with the server
   *    response (no `manualSkills` field) → interim cards disappear and
   *    the real `skill` tool_call part in `content` takes over.
   *
   * Skipped on the user side (they get `SkillPills` on the user
   * bubble) and when no skills were invoked on this turn.
   */
  const pendingSkills = useMemo(
    () => (!isCreatedByUser && manualSkills != null ? manualSkills : []),
    [isCreatedByUser, manualSkills],
  );
  const hasPendingSkills = pendingSkills.length > 0;

  const renderPart = useCallback(
    (part: TMessageContentParts, idx: number, isLastPart: boolean) => {
      if (hideEmptyCursor && !isCreatedByUser && part.type === ContentTypes.TEXT) {
        const text = typeof part.text === 'string' ? part.text : part.text?.value;
        if (!text?.trim()) return null;
      }
      return (
        <PartWithContext
          key={`provider-${renderKey}-${idx}`}
          idx={idx}
          part={part}
          isLast={isLast}
          messageId={messageId}
          isLastPart={isLastPart}
          conversationId={conversationId}
          isLatestMessage={isLatestMessage}
          isCreatedByUser={isCreatedByUser}
          nextType={content?.[idx + 1]?.type}
          isSubmitting={effectiveIsSubmitting}
          partAttachments={attachmentMap[getToolCallId(part)]}
        />
      );
    },
    [
      attachmentMap,
      content,
      conversationId,
      effectiveIsSubmitting,
      isCreatedByUser,
      isLast,
      isLatestMessage,
      messageId,
      hideEmptyCursor,
      renderKey,
    ],
  );

  const renderGroupedPart = useCallback(
    (part: TMessageContentParts, idx: number, isLastPart: boolean, onToolExpand?: () => void) => {
      return (
        <PartWithContext
          key={`provider-${renderKey}-${idx}`}
          idx={idx}
          part={part}
          isLast={isLast}
          messageId={messageId}
          isLastPart={isLastPart}
          conversationId={conversationId}
          isLatestMessage={isLatestMessage}
          isCreatedByUser={isCreatedByUser}
          nextType={content?.[idx + 1]?.type}
          isSubmitting={effectiveIsSubmitting}
          partAttachments={attachmentMap[getToolCallId(part)]}
          hideAttachments
          onToolExpand={onToolExpand}
        />
      );
    },
    [
      attachmentMap,
      content,
      conversationId,
      effectiveIsSubmitting,
      isCreatedByUser,
      isLast,
      isLatestMessage,
      messageId,
      renderKey,
    ],
  );

  const sequentialParts = useMemo<PartWithIndex[]>(() => {
    if (!content) {
      return [];
    }
    const result: PartWithIndex[] = [];
    content.forEach((part, idx) => {
      if (part) {
        result.push({ part, idx });
      }
    });
    return result;
  }, [content]);

  const groupedParts = useMemo(
    () =>
      groupSequentialToolCalls(sequentialParts).map((group) => {
        if (group.type === 'single') {
          return group;
        }
        const groupId = getToolGroupId(group.parts, fallbackScope);
        const groupAttachments = group.parts.flatMap(
          ({ part }) => attachmentMap[getToolCallId(part)] ?? [],
        );
        return { ...group, groupId, groupAttachments };
      }),
    [sequentialParts, attachmentMap, fallbackScope],
  );

  const executionParts = useMemo(
    () => (isCreatedByUser ? [] : sequentialParts.filter(({ part }) => isExecutionPart(part))),
    [isCreatedByUser, sequentialParts],
  );
  const toolCallCount = useMemo(
    () => executionParts.filter(({ part }) => part.type === ContentTypes.TOOL_CALL).length,
    [executionParts],
  );
  const hasExecutionDetails =
    !isCreatedByUser &&
    (effectiveIsSubmitting ||
      executionParts.length > 0 ||
      hasPendingSkills ||
      executionTrace != null);
  const answerGroups = useMemo(
    () =>
      isCreatedByUser
        ? groupedParts
        : groupedParts.filter((group) => {
            if (group.type === 'tool-group') {
              return false;
            }
            return !isExecutionPart(group.part.part);
          }),
    [groupedParts, isCreatedByUser],
  );

  // Early return: no content to render AND no pending skill cards
  if (
    !content &&
    !hasPendingSkills &&
    !executionTrace &&
    !hasExecutionDetails &&
    deliveredFiles.length === 0 &&
    toolImages.length === 0
  ) {
    return null;
  }

  // Edit mode: render editable text parts. Interim skill cards are a
  // mid-stream concern, not relevant in edit mode.
  if (edit === true && enterEdit && setSiblingIdx) {
    return (
      <>
        {(content ?? []).map((part, idx) => {
          if (!part) {
            return null;
          }
          const isTextPart =
            part?.type === ContentTypes.TEXT ||
            typeof (part as unknown as Agents.MessageContentText)?.text === 'string';
          const isThinkPart =
            part?.type === ContentTypes.THINK ||
            typeof (part as unknown as Agents.ReasoningDeltaUpdate)?.think === 'string';
          if (!isTextPart || isThinkPart) {
            return null;
          }

          const isToolCall = part.type === ContentTypes.TOOL_CALL || part['tool_call_ids'] != null;
          if (isToolCall) {
            return null;
          }

          return (
            <EditTextPart
              index={idx}
              part={part as Agents.MessageContentText | Agents.ReasoningDeltaUpdate}
              messageId={messageId}
              isSubmitting={isSubmitting}
              enterEdit={enterEdit}
              siblingIdx={siblingIdx ?? null}
              setSiblingIdx={setSiblingIdx}
              key={`edit-${renderKey}-${idx}`}
            />
          );
        })}
      </>
    );
  }

  const safeContent = content ?? [];
  const showEmptyCursor = !hideEmptyCursor && safeContent.length === 0 && effectiveIsSubmitting;
  const lastContentIdx = safeContent.length - 1;

  const renderGroup = (group: (typeof groupedParts)[number]) => {
    if (group.type === 'single') {
      const { part, idx } = group.part;
      return renderPart(part, idx, idx === lastContentIdx);
    }
    const { groupId } = group;
    return (
      <ToolCallGroup
        key={`tool-group-${groupId}`}
        parts={group.parts}
        isSubmitting={effectiveIsSubmitting}
        isLast={group.parts.some((p) => p.idx === lastContentIdx)}
        renderPart={renderGroupedPart}
        lastContentIdx={lastContentIdx}
        groupAttachments={group.groupAttachments}
        initialExpansionState={toolGroupExpansionRef.current.get(groupId)}
        onExpansionChange={(state) => handleGroupExpansionChange(groupId, state)}
      />
    );
  };

  const auditTools = executionParts.flatMap(({ part }) =>
    part.type === ContentTypes.TOOL_CALL && part.tool_call && 'name' in part.tool_call
      ? [part.tool_call.name]
      : [],
  );
  const executionAttachments = executionParts.flatMap(
    ({ part }) => attachmentMap[getToolCallId(part)] ?? [],
  );
  const sequentialExecutionDetails = hasExecutionDetails ? (
    <>
      <ExecutionDetails
        trace={executionTrace}
        isSubmitting={effectiveIsSubmitting}
        toolCallCount={toolCallCount}
        legacyTools={auditTools}
        legacyCalls={executionParts.flatMap(({ part }) => {
          if (part.type !== ContentTypes.TOOL_CALL || !part.tool_call) return [];
          const call = part.tool_call as Agents.ToolCall;
          return [{ id: call.id, name: call.name ?? '', hasOutput: call.output != null }];
        })}
      />
      {executionParts.map(({ part, idx }) => {
        if (part.type !== ContentTypes.TOOL_CALL) return null;
        const call = part.tool_call as Agents.ToolCall & PartMetadata;
        if (!call.auth) return null;
        return (
          <ToolCall
            key={`auth-${call.id ?? idx}`}
            name={call.name ?? ''}
            args=""
            auth={call.auth}
            initialProgress={call.progress ?? 0.1}
            isSubmitting={effectiveIsSubmitting}
            authorizationOnly
            hideAttachments
          />
        );
      })}
    </>
  ) : null;
  const executionResults = !isCreatedByUser ? (
    <>
      <CloudMedia trace={executionTrace} />
      {(executionAttachments.length > 0 || toolImages.length > 0) && (
        <AttachmentGroup attachments={[...executionAttachments, ...toolImages]} />
      )}
    </>
  ) : null;

  // Parallel content: use dedicated renderer with columns (TMessageContentParts includes ContentMetadata)
  const hasParallelContent = safeContent.some((part) => part?.groupId != null);
  if (hasParallelContent) {
    const answerContent = isCreatedByUser
      ? content
      : safeContent.map((part) => (part && isExecutionPart(part) ? undefined : part));
    const parallelExecutionDetails = (
      <>
        {sequentialExecutionDetails}
        {executionResults}
      </>
    );

    return (
      <SearchContext.Provider key={renderKey} value={{ searchResults }}>
        <ParallelContentRenderer
          content={answerContent}
          messageId={messageId}
          createdAt={createdAt}
          conversationId={conversationId}
          searchResults={searchResults}
          isSubmitting={effectiveIsSubmitting}
          executionDetails={parallelExecutionDetails}
          renderPart={renderPart}
        />
        <Delivery attachments={deliveredFiles} />
      </SearchContext.Provider>
    );
  }

  // Sequential content: render parts in order (90% of cases)
  return (
    <SearchContext.Provider key={renderKey} value={{ searchResults }}>
      {sequentialExecutionDetails}
      {executionResults}
      {showEmptyCursor && (
        <Container>
          <EmptyText />
        </Container>
      )}
      {answerGroups.map(renderGroup)}
      <Delivery attachments={deliveredFiles} />
    </SearchContext.Provider>
  );
});

export default ContentParts;
