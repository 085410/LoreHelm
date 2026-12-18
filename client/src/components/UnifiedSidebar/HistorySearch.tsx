import { useState } from 'react';
import { Button, Input, Spinner } from '@lorehelm/client';
import { useMutation } from '@tanstack/react-query';
import { dataService } from '@lorehelm/data-provider';
import { useConversationsInfiniteQuery } from '~/data-provider';
import { useLocalize, useNavigateToConvo } from '~/hooks';
import useDebounce from '~/hooks/Input/useDebounce';
import ConversationsSection from './ConversationsSection';

export default function HistorySearch({ onSelect }: { onSelect: () => void }) {
  const localize = useLocalize();
  const { navigateToConvo } = useNavigateToConvo();
  const [query, setQuery] = useState('');
  const open = useMutation((id: string) => dataService.getConversationById(id), {
    onSuccess: (conversation) => {
      navigateToConvo(conversation);
      onSelect();
    },
  });
  const search = useDebounce(query.trim(), 350);
  const results = useConversationsInfiniteQuery({ search }, { enabled: Boolean(search) });
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 gap-2 border-b border-border-light p-3">
        <Input
          data-testid="nav-search-input"
          aria-label={localize('com_nav_search_placeholder')}
          placeholder={localize('com_nav_search_placeholder')}
          value={query}
          maxLength={200}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <Button size="sm" variant="ghost" onClick={() => setQuery('')}>
            {localize('com_ui_clear_search')}
          </Button>
        )}
      </div>
      {!query.trim() ? (
        <ConversationsSection hideSearch onSelect={onSelect} />
      ) : (
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3" aria-live="polite">
          {results.isFetching && <Spinner className="mx-auto size-5" />}
          {results.isError && (
            <Button variant="outline" onClick={() => results.refetch()}>
              {localize('com_ui_retry')}
            </Button>
          )}
          {open.isError && (
            <p role="alert" className="text-text-error text-sm">
              {localize('com_ui_error')}
            </p>
          )}
          {!results.isFetching &&
            results.isSuccess &&
            !results.data?.pages.some((p) => p.conversations.length) && (
              <p className="p-4 text-sm text-text-secondary">{localize('com_ui_nothing_found')}</p>
            )}
          {search === query.trim() &&
            results.data?.pages
              .flatMap((p) => p.conversations)
              .map((message) => (
                <button
                  key={message.conversationId}
                  type="button"
                  disabled={!message.conversationId || open.isLoading}
                  className="rateweave-agent-action block w-full space-y-2 rounded-lg border border-border-light p-3 text-left"
                  onClick={() => {
                    if (!message.conversationId) return;
                    open.mutate(message.conversationId);
                  }}
                >
                  <span className="block truncate text-sm font-medium">
                    {message.title || localize('com_ui_chat')}
                  </span>
                  <span className="line-clamp-3 block break-words text-xs leading-5 text-text-secondary">
                    {message.endpoint || localize('com_ui_chat')}
                  </span>
                </button>
              ))}
          {results.hasNextPage && (
            <Button
              variant="ghost"
              disabled={results.isFetchingNextPage}
              onClick={() => results.fetchNextPage()}
            >
              {localize('com_ui_load_more')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
