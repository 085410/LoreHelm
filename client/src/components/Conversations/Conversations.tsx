import { memo, type FC, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import throttle from 'lodash/throttle';
import { useRecoilValue } from 'recoil';
import { useStore } from 'jotai';
import { ChevronRight } from 'lucide-react';
import { ConversationMode, getConversationMode, LocalStorageKeys } from '@lorehelm/data-provider';
import { List, CellMeasurer, CellMeasurerCache } from 'react-virtualized';
import { Spinner, TooltipAnchor, NewChatIcon, useMediaQuery } from '@lorehelm/client';
import type { TConversation } from '@lorehelm/data-provider';
import {
  useLocalize,
  type TranslationKeys,
  useNewConvo,
  useElementSize,
  useNavigateToConvo,
} from '~/hooks';
import { groupConversationsByDate, cn } from '~/utils';
import { useActiveJobs } from '~/data-provider';
import AssistantPicker from './AssistantPicker';
import Convo from './Convo';
import { getSameModeConversationAfterDelete } from './utils';
import store from '~/store';
import { mcpValuesAtomFamily, mcpTabIsolatedStorage } from '~/store/mcp';
import { useAuthContext } from '~/hooks/AuthContext';
import { getChatCapabilityScope } from '~/utils/chatCapabilities';

export type CellPosition = { columnIndex: number; rowIndex: number };
export type MeasuredCellParent = {
  invalidateCellSizeAfterRender?: (cell: CellPosition) => void;
  recomputeGridSize?: (cell: CellPosition) => void;
};

interface ConversationsProps {
  conversations: Array<TConversation | null>;
  moveToTop: () => void;
  toggleNav: () => void;
  containerRef: React.RefObject<List>;
  loadMoreConversations: () => void;
  isLoading: boolean;
  isSearchLoading: boolean;
  isAssistantChatsExpanded: boolean;
  setIsAssistantChatsExpanded: (expanded: boolean) => void;
  isNormalChatsExpanded: boolean;
  setIsNormalChatsExpanded: (expanded: boolean) => void;
}

const MeasuredRow: FC<{
  cache: CellMeasurerCache;
  rowKey: string;
  parent: MeasuredCellParent;
  index: number;
  style: React.CSSProperties;
  children: React.ReactNode;
}> = memo(({ cache, rowKey, parent, index, style, children }) => (
  <CellMeasurer cache={cache} columnIndex={0} key={rowKey} parent={parent} rowIndex={index}>
    {({ registerChild }) => (
      <div ref={registerChild as React.LegacyRef<HTMLDivElement>} style={style} className="px-3">
        {children}
      </div>
    )}
  </CellMeasurer>
));
MeasuredRow.displayName = 'MeasuredRow';

const headerIconButtonClassName =
  'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-secondary outline-none transition-colors hover:bg-surface-active-alt hover:text-text-primary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-black dark:focus-visible:ring-white';

const SectionHeader: FC<{
  label: string;
  expanded: boolean;
  onToggle: () => void;
  onCompose: () => void;
}> = memo(({ label, expanded, onToggle, onCompose }) => {
  const localize = useLocalize();
  return (
    <div className="flex h-10 w-full items-center gap-1">
      <button
        type="button"
        aria-label={label}
        aria-expanded={expanded}
        className={headerIconButtonClassName}
        onClick={onToggle}
      >
        <ChevronRight
          className={cn('h-4 w-4 transition-transform duration-200', expanded && 'rotate-90')}
          aria-hidden="true"
        />
      </button>
      <span className="min-w-0 flex-1 truncate text-[0.92rem] font-semibold text-text-primary">
        {label}
      </span>
      <TooltipAnchor
        description={localize('com_ui_new_chat')}
        render={
          <button
            type="button"
            aria-label={`${localize('com_ui_new_chat')}: ${label}`}
            className={headerIconButtonClassName}
            onClick={onCompose}
          >
            <NewChatIcon className="h-4 w-4" />
          </button>
        }
      />
    </div>
  );
});
SectionHeader.displayName = 'SectionHeader';

export const DateLabel: FC<{ groupName: string; isFirst?: boolean }> = memo(
  ({ groupName, isFirst }) => {
    const localize = useLocalize();
    const label = localize(groupName as TranslationKeys) || groupName;
    return (
      <h2
        aria-label={localize('com_a11y_chats_date_section', { date: label })}
        className={cn(
          'text-text-secondary/80 flex items-center gap-2 py-1 text-[0.68rem] font-normal',
          isFirst ? 'mt-0' : 'mt-2',
        )}
      >
        <span className="h-px flex-1 bg-border-light" />
        <span className="shrink-0">{label}</span>
        <span className="h-px flex-1 bg-border-light" />
      </h2>
    );
  },
);
DateLabel.displayName = 'DateLabel';

type FlattenedItem =
  | { type: 'section'; mode: ConversationMode }
  | { type: 'date'; mode: ConversationMode; groupName: string }
  | { type: 'convo'; mode: ConversationMode; convo: TConversation }
  | { type: 'loading' };

function groupsForSection(conversations: TConversation[], searching: boolean) {
  if (searching) return [['', conversations] as [string, TConversation[]]];
  return groupConversationsByDate(conversations, 'updatedAt', new Date(Date.now()), true);
}

const Conversations: FC<ConversationsProps> = ({
  conversations: rawConversations,
  moveToTop,
  toggleNav,
  containerRef,
  loadMoreConversations,
  isLoading,
  isSearchLoading,
  isAssistantChatsExpanded,
  setIsAssistantChatsExpanded,
  isNormalChatsExpanded,
  setIsNormalChatsExpanded,
}) => {
  const localize = useLocalize();
  const search = useRecoilValue(store.search);
  const { newConversation } = useNewConvo();
  const mcpStore = useStore();
  const { user } = useAuthContext();
  const { navigateToConvo } = useNavigateToConvo();
  const isSmallScreen = useMediaQuery('(max-width: 768px)');
  const [assistantPickerOpen, setAssistantPickerOpen] = useState(false);
  const convoHeight = isSmallScreen ? 44 : 34;
  const { ref: listContainerRef, width, height } = useElementSize<HTMLDivElement>();
  const { data: activeJobsData } = useActiveJobs();
  const activeJobIds = useMemo(
    () => new Set(activeJobsData?.activeJobIds ?? []),
    [activeJobsData?.activeJobIds],
  );

  const conversations = useMemo(
    () => rawConversations.filter(Boolean) as TConversation[],
    [rawConversations],
  );
  const byMode = useMemo(
    () => ({
      [ConversationMode.ASSISTANT_CHAT]: conversations.filter(
        (conversation) => getConversationMode(conversation) === ConversationMode.ASSISTANT_CHAT,
      ),
      [ConversationMode.NORMAL_CHAT]: conversations.filter(
        (conversation) => getConversationMode(conversation) === ConversationMode.NORMAL_CHAT,
      ),
    }),
    [conversations],
  );

  const startNormalChat = useCallback(() => {
    const latest = byMode[ConversationMode.NORMAL_CHAT].reduce<TConversation | undefined>(
      (recent, conversation) => {
        if (!recent) return conversation;
        return (Date.parse(conversation.updatedAt || '') || 0) >
          (Date.parse(recent.updatedAt || '') || 0)
          ? conversation
          : recent;
      },
      undefined,
    );
    const scope = getChatCapabilityScope(user);
    if (scope && latest?.conversationId) {
      const key = `${LocalStorageKeys.LAST_MCP_}${latest.conversationId}`;
      try {
        if (sessionStorage.getItem(key) !== null || localStorage.getItem(key) !== null) {
          mcpStore.set(mcpValuesAtomFamily(scope), mcpTabIsolatedStorage.getItem(key, []));
        }
      } catch {
        // Preferences are optional when browser storage is unavailable.
      }
    }
    newConversation({
      mode: ConversationMode.NORMAL_CHAT,
      freshStart: true,
      ...(latest?.model && latest.endpoint
        ? { template: { endpoint: latest.endpoint, model: latest.model } }
        : {}),
    });
    if (isSmallScreen) toggleNav();
  }, [byMode, user, mcpStore, newConversation, isSmallScreen, toggleNav]);

  const startAssistantSelection = useCallback(() => {
    setAssistantPickerOpen(true);
  }, []);

  const navigateAfterDelete = useCallback(
    (deletedConversation: TConversation) => {
      const nextConversation = getSameModeConversationAfterDelete(
        conversations,
        deletedConversation,
      );
      if (nextConversation) {
        navigateToConvo(nextConversation);
        return;
      }
      if (getConversationMode(deletedConversation) === ConversationMode.ASSISTANT_CHAT) {
        newConversation({
          mode: ConversationMode.ASSISTANT_CHAT,
          freshStart: true,
          buildDefault: false,
          template: {
            conversationMode: ConversationMode.ASSISTANT_CHAT,
            endpoint: null,
            model: null,
            agent_id: undefined,
            assistant_id: undefined,
            knowledgeBaseId: null,
          },
        });
        startAssistantSelection();
        return;
      }
      startNormalChat();
    },
    [conversations, navigateToConvo, newConversation, startAssistantSelection, startNormalChat],
  );

  const flattenedItems = useMemo(() => {
    const items: FlattenedItem[] = [];
    const addSection = (mode: ConversationMode, expanded: boolean) => {
      items.push({ type: 'section', mode });
      if (!expanded) return;
      for (const [groupName, conversations] of groupsForSection(byMode[mode], !!search.query)) {
        if (groupName) items.push({ type: 'date', mode, groupName });
        items.push(...conversations.map((convo) => ({ type: 'convo' as const, mode, convo })));
      }
    };
    addSection(ConversationMode.ASSISTANT_CHAT, isAssistantChatsExpanded);
    addSection(ConversationMode.NORMAL_CHAT, isNormalChatsExpanded);
    if (isLoading) items.push({ type: 'loading' });
    return items;
  }, [byMode, isAssistantChatsExpanded, isLoading, isNormalChatsExpanded, search.query]);

  const itemsRef = useRef(flattenedItems);
  itemsRef.current = flattenedItems;
  const cache = useMemo(
    () =>
      new CellMeasurerCache({
        fixedWidth: true,
        defaultHeight: convoHeight,
        keyMapper: (index) => {
          const item = itemsRef.current[index];
          if (!item) return `unknown-${index}`;
          if (item.type === 'section') return `section-${item.mode}`;
          if (item.type === 'date') return `date-${item.mode}-${item.groupName}`;
          if (item.type === 'convo') return `convo-${item.convo.conversationId}`;
          return 'loading';
        },
      }),
    [convoHeight],
  );

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      cache.clearAll();
      containerRef.current?.recomputeRowHeights(0);
    });
    return () => cancelAnimationFrame(frame);
  }, [cache, containerRef, flattenedItems]);

  const rowRenderer = useCallback(
    ({ index, key, parent, style }) => {
      const item = flattenedItems[index];
      const rowProps = { cache, rowKey: key, parent, index, style };
      if (item.type === 'loading') {
        return (
          <MeasuredRow key={key} {...rowProps}>
            <div className="flex justify-center py-2">
              <Spinner className="size-5 text-text-primary" />
            </div>
          </MeasuredRow>
        );
      }
      if (item.type === 'section') {
        const assistant = item.mode === ConversationMode.ASSISTANT_CHAT;
        return (
          <MeasuredRow key={key} {...rowProps}>
            <SectionHeader
              label={localize(
                assistant ? 'com_ui_assistant_conversations' : 'com_ui_normal_conversations',
              )}
              expanded={assistant ? isAssistantChatsExpanded : isNormalChatsExpanded}
              onToggle={() =>
                assistant
                  ? setIsAssistantChatsExpanded(!isAssistantChatsExpanded)
                  : setIsNormalChatsExpanded(!isNormalChatsExpanded)
              }
              onCompose={() => (assistant ? setAssistantPickerOpen(true) : startNormalChat())}
            />
          </MeasuredRow>
        );
      }
      if (item.type === 'date') {
        return (
          <MeasuredRow key={key} {...rowProps}>
            <DateLabel groupName={item.groupName} isFirst={false} />
          </MeasuredRow>
        );
      }
      return (
        <MeasuredRow key={key} {...rowProps}>
          <Convo
            conversation={item.convo}
            retainView={moveToTop}
            toggleNav={toggleNav}
            isGenerating={activeJobIds.has(item.convo.conversationId ?? '')}
            onDeleteSuccess={navigateAfterDelete}
          />
        </MeasuredRow>
      );
    },
    [
      activeJobIds,
      cache,
      flattenedItems,
      isAssistantChatsExpanded,
      isNormalChatsExpanded,
      localize,
      moveToTop,
      setIsAssistantChatsExpanded,
      setIsNormalChatsExpanded,
      startNormalChat,
      navigateAfterDelete,
      toggleNav,
    ],
  );

  const throttledLoadMore = useMemo(
    () => throttle(loadMoreConversations, 300),
    [loadMoreConversations],
  );
  const onRowsRendered = useCallback(
    ({ stopIndex }: { stopIndex: number }) => {
      if (stopIndex >= flattenedItems.length - 8) throttledLoadMore();
    },
    [flattenedItems.length, throttledLoadMore],
  );

  return (
    <div className="relative flex h-full min-h-0 flex-col pb-2 text-sm text-text-primary">
      {isSearchLoading ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner className="text-text-primary" />
          <span className="ml-2">{localize('com_ui_loading')}</span>
        </div>
      ) : (
        <div ref={listContainerRef} className="min-h-0 flex-1 overflow-hidden">
          <List
            ref={containerRef}
            width={width}
            height={height}
            deferredMeasurementCache={cache}
            rowCount={flattenedItems.length}
            rowHeight={({ index }) => cache.getHeight(index, 0)}
            rowRenderer={rowRenderer}
            overscanRowCount={10}
            aria-readonly={false}
            aria-label="Conversations"
            onRowsRendered={onRowsRendered}
            tabIndex={-1}
            style={{ outline: 'none' }}
            containerRole="rowgroup"
          />
        </div>
      )}
      <AssistantPicker
        open={assistantPickerOpen}
        onOpenChange={setAssistantPickerOpen}
        onSelected={isSmallScreen ? toggleNav : undefined}
      />
    </div>
  );
};

export default memo(Conversations);
