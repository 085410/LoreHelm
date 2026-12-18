import { QueryClient } from '@tanstack/react-query';
import { Constants, LocalStorageKeys, QueryKeys } from '@lorehelm/data-provider';
import { isValid, parseISO, startOfDay, subDays } from 'date-fns';
import type { TConversation, GroupedConversations } from '@lorehelm/data-provider';
import type { InfiniteData } from '@tanstack/react-query';

export function isSavedConversationId(id: string | null | undefined): id is string {
  return Boolean(
    id && id !== Constants.NEW_CONVO && id !== Constants.PENDING_CONVO && id !== Constants.SEARCH,
  );
}

function validHistoryDate(value: string | undefined): string | undefined {
  return value && isValid(parseISO(value)) ? value : undefined;
}

// Date group helpers
export const dateKeys = {
  today: 'com_ui_date_today',
  yesterday: 'com_ui_date_yesterday',
  previous7Days: 'com_ui_date_previous_7_days',
  older: 'com_ui_date_older_than_7_days',
  previous30Days: 'com_ui_date_previous_30_days',
  january: 'com_ui_date_january',
  february: 'com_ui_date_february',
  march: 'com_ui_date_march',
  april: 'com_ui_date_april',
  may: 'com_ui_date_may',
  june: 'com_ui_date_june',
  july: 'com_ui_date_july',
  august: 'com_ui_date_august',
  september: 'com_ui_date_september',
  october: 'com_ui_date_october',
  november: 'com_ui_date_november',
  december: 'com_ui_date_december',
};

/** Calendar boundaries use the browser's local timezone, including DST changes. */
export const groupConversationsByDate = (
  conversations: Array<TConversation | null>,
  dateField: 'updatedAt' | 'createdAt' = 'updatedAt',
  now = new Date(Date.now()),
  includePinned = false,
): GroupedConversations => {
  if (!Array.isArray(conversations)) return [];
  const today = startOfDay(now).getTime();
  const yesterday = startOfDay(subDays(now, 1)).getTime();
  const week = startOfDay(subDays(now, 7)).getTime();
  const seen = new Set<string | null | undefined>();
  const order = [dateKeys.today, dateKeys.yesterday, dateKeys.previous7Days, dateKeys.older];
  const groups = new Map<string, Array<{ conversation: TConversation; time: number }>>();
  for (const conversation of conversations) {
    if (
      !conversation ||
      !isSavedConversationId(conversation.conversationId) ||
      (conversation.pinned && !includePinned) ||
      seen.has(conversation.conversationId)
    )
      continue;
    seen.add(conversation.conversationId);
    let time = 0;
    for (const value of [conversation[dateField], conversation.updatedAt, conversation.createdAt]) {
      if (!value) continue;
      const date = parseISO(value);
      if (!isValid(date)) continue;
      time = Math.min(date.getTime(), now.getTime());
      break;
    }
    let group = dateKeys.older;
    if (time >= today) group = dateKeys.today;
    else if (time >= yesterday) group = dateKeys.yesterday;
    else if (time >= week) group = dateKeys.previous7Days;
    const entries = groups.get(group) ?? [];
    entries.push({ conversation, time });
    groups.set(group, entries);
  }
  return order.flatMap((name) => {
    const entries = groups.get(name);
    return entries
      ? [
          [
            name,
            entries.sort((a, b) => b.time - a.time).map(({ conversation }) => conversation),
          ] as [string, TConversation[]],
        ]
      : [];
  });
};

export type ConversationCursorData = {
  conversations: TConversation[];
  nextCursor?: string | null;
};

// === InfiniteData helpers for cursor-based convo queries ===

export function findConversationInInfinite(
  data: InfiniteData<ConversationCursorData> | undefined,
  conversationId: string,
): TConversation | undefined {
  if (!data) {
    return undefined;
  }
  for (const page of data.pages) {
    const found = page.conversations.find((c) => c.conversationId === conversationId);
    if (found) {
      return found;
    }
  }
  return undefined;
}

export function updateInfiniteConvoPage(
  data: InfiniteData<ConversationCursorData> | undefined,
  conversationId: string,
  updater: (c: TConversation) => TConversation,
): InfiniteData<ConversationCursorData> | undefined {
  if (!data) {
    return data;
  }
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      conversations: page.conversations.map((c) =>
        c.conversationId === conversationId ? updater(c) : c,
      ),
    })),
  };
}

export function addConversationToInfinitePages(
  data: InfiniteData<ConversationCursorData> | undefined,
  newConversation: TConversation,
): InfiniteData<ConversationCursorData> {
  if (!data) {
    return {
      pageParams: [undefined],
      pages: [{ conversations: [newConversation], nextCursor: null }],
    };
  }
  return {
    ...data,
    pages: [
      { ...data.pages[0], conversations: [newConversation, ...data.pages[0].conversations] },
      ...data.pages.slice(1),
    ],
  };
}

export function addConversationToAllConversationsQueries(
  queryClient: QueryClient,
  newConversation: TConversation,
) {
  // Find all keys that start with QueryKeys.allConversations
  const queries = queryClient
    .getQueryCache()
    .findAll([QueryKeys.allConversations], { exact: false });

  for (const query of queries) {
    queryClient.setQueryData<InfiniteData<ConversationCursorData>>(query.queryKey, (old) => {
      if (
        !old ||
        old.pages[0].conversations.some((c) => c.conversationId === newConversation.conversationId)
      ) {
        return old;
      }
      return {
        ...old,
        pages: [
          {
            ...old.pages[0],
            conversations: [newConversation, ...old.pages[0].conversations],
          },
          ...old.pages.slice(1),
        ],
      };
    });
  }
}

export function removeConvoFromInfinitePages(
  data: InfiniteData<ConversationCursorData> | undefined,
  conversationId: string,
): InfiniteData<ConversationCursorData> | undefined {
  if (!data) {
    return data;
  }
  return {
    ...data,
    pages: data.pages
      .map((page) => ({
        ...page,
        conversations: page.conversations.filter((c) => c.conversationId !== conversationId),
      }))
      .filter((page) => page.conversations.length > 0),
  };
}

// Used for partial update (e.g., title, etc.), updating AND possibly bumping to front of visible convos
export function updateConvoFieldsInfinite(
  data: InfiniteData<ConversationCursorData> | undefined,
  updatedConversation: Partial<TConversation> & { conversationId: string },
  keepPosition = false,
): InfiniteData<ConversationCursorData> | undefined {
  if (!data) {
    return data;
  }
  let found: TConversation | undefined;
  let pageIdx = -1,
    convoIdx = -1;
  for (let i = 0; i < data.pages.length; ++i) {
    const idx = data.pages[i].conversations.findIndex(
      (c) => c.conversationId === updatedConversation.conversationId,
    );
    if (idx !== -1) {
      pageIdx = i;
      convoIdx = idx;
      found = data.pages[i].conversations[idx];
      break;
    }
  }
  if (!found) {
    return data;
  }

  if (keepPosition) {
    return {
      ...data,
      pages: data.pages.map((page, pi) =>
        pi === pageIdx
          ? {
              ...page,
              conversations: page.conversations.map((c, ci) =>
                ci === convoIdx ? { ...c, ...updatedConversation } : c,
              ),
            }
          : page,
      ),
    };
  } else {
    const patched = { ...found, ...updatedConversation, updatedAt: new Date().toISOString() };
    const pages = data.pages.map((page) => ({
      ...page,
      conversations: page.conversations.filter((c) => c.conversationId !== patched.conversationId),
    }));

    pages[0].conversations = [patched, ...pages[0].conversations];

    const finalPages = pages.filter((page) => page.conversations.length > 0);
    return { ...data, pages: finalPages };
  }
}

export function storeEndpointSettings(conversation: TConversation | null) {
  if (!conversation) {
    return;
  }
  const { endpoint, model } = conversation;
  if (!endpoint) {
    return;
  }
  const lastModel = JSON.parse(localStorage.getItem(LocalStorageKeys.LAST_MODEL) ?? '{}');
  lastModel[endpoint] = model;
  localStorage.setItem(LocalStorageKeys.LAST_MODEL, JSON.stringify(lastModel));
}

// Add
export function addConvoToAllQueries(queryClient: QueryClient, newConvo: TConversation) {
  const queries = queryClient
    .getQueryCache()
    .findAll([QueryKeys.allConversations], { exact: false });

  for (const query of queries) {
    queryClient.setQueryData<InfiniteData<ConversationCursorData>>(query.queryKey, (oldData) => {
      if (!oldData) {
        return oldData;
      }
      if (
        oldData.pages.some((p) =>
          p.conversations.some((c) => c.conversationId === newConvo.conversationId),
        )
      ) {
        return oldData;
      }
      return {
        ...oldData,
        pages: [
          {
            ...oldData.pages[0],
            conversations: [newConvo, ...oldData.pages[0].conversations],
          },
          ...oldData.pages.slice(1),
        ],
      };
    });
  }
}

export function upsertConvoInAllQueries(
  queryClient: QueryClient,
  nextConvo: TConversation,
  moveToTop = true,
) {
  if (!isSavedConversationId(nextConvo.conversationId)) {
    return;
  }

  const queries = queryClient
    .getQueryCache()
    .findAll([QueryKeys.allConversations], { exact: false });

  for (const query of queries) {
    queryClient.setQueryData<InfiniteData<ConversationCursorData>>(query.queryKey, (oldData) => {
      if (!oldData) {
        return oldData;
      }

      let pageIdx = -1;
      let convoIdx = -1;
      for (let pi = 0; pi < oldData.pages.length; pi++) {
        const ci = oldData.pages[pi].conversations.findIndex(
          (c) => c.conversationId === nextConvo.conversationId,
        );
        if (ci !== -1) {
          pageIdx = pi;
          convoIdx = ci;
          break;
        }
      }

      const now = new Date().toISOString();
      const createdAt = validHistoryDate(nextConvo.createdAt);
      const updatedAt = validHistoryDate(nextConvo.updatedAt);
      if (pageIdx === -1) {
        const firstPage = oldData.pages[0] ?? { conversations: [], nextCursor: null };
        return {
          ...oldData,
          pages: [
            {
              ...firstPage,
              conversations: [
                {
                  ...nextConvo,
                  createdAt: createdAt ?? updatedAt ?? now,
                  updatedAt: updatedAt ?? now,
                },
                ...firstPage.conversations,
              ],
            },
            ...oldData.pages.slice(1),
          ],
        };
      }

      const found = oldData.pages[pageIdx].conversations[convoIdx];
      const updated = {
        ...found,
        ...nextConvo,
        createdAt: createdAt ?? validHistoryDate(found.createdAt) ?? updatedAt ?? now,
        updatedAt: updatedAt ?? (moveToTop ? now : (validHistoryDate(found.updatedAt) ?? now)),
      };

      if (!moveToTop || (pageIdx === 0 && convoIdx === 0)) {
        return {
          ...oldData,
          pages: oldData.pages.map((page, pi) =>
            pi === pageIdx
              ? {
                  ...page,
                  conversations: page.conversations.map((c, ci) => (ci === convoIdx ? updated : c)),
                }
              : page,
          ),
        };
      }

      const pages = oldData.pages.map((page, pi) => {
        if (pi === 0 && pageIdx === 0) {
          const conversations = page.conversations.filter((_, ci) => ci !== convoIdx);
          return { ...page, conversations: [updated, ...conversations] };
        }
        if (pi === 0) {
          return { ...page, conversations: [updated, ...page.conversations] };
        }
        if (pi === pageIdx) {
          return {
            ...page,
            conversations: page.conversations.filter((_, ci) => ci !== convoIdx),
          };
        }
        return page;
      });

      return { ...oldData, pages };
    });
  }
}

// Update
export function updateConvoInAllQueries(
  queryClient: QueryClient,
  conversationId: string,
  updater: (c: TConversation) => TConversation,
  moveToTop = false,
) {
  const queries = queryClient
    .getQueryCache()
    .findAll([QueryKeys.allConversations], { exact: false });

  for (const query of queries) {
    queryClient.setQueryData<InfiniteData<ConversationCursorData>>(query.queryKey, (oldData) => {
      if (!oldData) {
        return oldData;
      }

      // Find conversation location (single pass with early exit)
      let pageIdx = -1;
      let convoIdx = -1;
      for (let pi = 0; pi < oldData.pages.length; pi++) {
        const ci = oldData.pages[pi].conversations.findIndex(
          (c) => c.conversationId === conversationId,
        );
        if (ci !== -1) {
          pageIdx = pi;
          convoIdx = ci;
          break;
        }
      }

      if (pageIdx === -1) {
        return oldData;
      }

      const found = oldData.pages[pageIdx].conversations[convoIdx];
      const updated = moveToTop
        ? { ...updater(found), updatedAt: new Date().toISOString() }
        : updater(found);

      // If not moving to top, or already at top of page 0, update in place
      if (!moveToTop || (pageIdx === 0 && convoIdx === 0)) {
        return {
          ...oldData,
          pages: oldData.pages.map((page, pi) =>
            pi === pageIdx
              ? {
                  ...page,
                  conversations: page.conversations.map((c, ci) => (ci === convoIdx ? updated : c)),
                }
              : page,
          ),
        };
      }

      // Move to top: only modify affected pages
      const newPages = oldData.pages.map((page, pi) => {
        if (pi === 0 && pageIdx === 0) {
          // Source is page 0: remove from current position, add to front
          const convos = page.conversations.filter((_, ci) => ci !== convoIdx);
          return { ...page, conversations: [updated, ...convos] };
        }
        if (pi === 0) {
          // Add to front of page 0
          return { ...page, conversations: [updated, ...page.conversations] };
        }
        if (pi === pageIdx) {
          // Remove from source page
          return {
            ...page,
            conversations: page.conversations.filter((_, ci) => ci !== convoIdx),
          };
        }
        return page;
      });

      return { ...oldData, pages: newPages };
    });
  }
}

// Remove
export function removeConvoFromAllQueries(queryClient: QueryClient, conversationId: string) {
  const queries = queryClient
    .getQueryCache()
    .findAll([QueryKeys.allConversations], { exact: false });

  for (const query of queries) {
    queryClient.setQueryData<InfiniteData<ConversationCursorData>>(query.queryKey, (oldData) => {
      if (!oldData) {
        return oldData;
      }
      return {
        ...oldData,
        pages: oldData.pages
          .map((page) => ({
            ...page,
            conversations: page.conversations.filter((c) => c.conversationId !== conversationId),
          }))
          .filter((page) => page.conversations.length > 0),
      };
    });
  }
}
