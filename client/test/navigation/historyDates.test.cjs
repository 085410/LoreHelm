/* global test, expect */
const { QueryClient } = require('@tanstack/react-query');
const { QueryKeys } = require('@lorehelm/data-provider');
const {
  groupConversationsByDate,
  dateKeys,
  upsertConvoInAllQueries,
} = require('../../src/utils/convos');
function convo(id, updatedAt, extra = {}) {
  return { conversationId: id, updatedAt, ...extra };
}
test('all four local-calendar groups are exclusive and exhaustive at the seven-day boundary', () => {
  const now = new Date(2026, 10, 10, 12);
  const boundary = new Date(2026, 10, 3);
  const values = [
    convo('today', new Date(2026, 10, 10, 0).toISOString()),
    convo('yesterday', new Date(2026, 10, 9, 23, 59).toISOString()),
    convo('week', boundary.toISOString()),
    convo('older-boundary', new Date(+boundary - 1).toISOString()),
    convo('last-month', new Date(2026, 9, 1).toISOString()),
    convo('last-year', new Date(2025, 0, 1).toISOString()),
    convo('future', new Date(2027, 0, 1).toISOString()),
    convo('invalid', 'bad-date'),
    convo('fallback', 'bad-date', { createdAt: new Date(2024, 0, 1).toISOString() }),
  ];
  const result = groupConversationsByDate(values, 'updatedAt', now);
  expect(result.map(([name]) => name)).toEqual([
    dateKeys.today,
    dateKeys.yesterday,
    dateKeys.previous7Days,
    dateKeys.older,
  ]);
  const byGroup = Object.fromEntries(
    result.map(([key, rows]) => [key, rows.map((row) => row.conversationId)]),
  );
  expect(byGroup[dateKeys.today]).toEqual(['future', 'today']);
  expect(byGroup[dateKeys.previous7Days]).toEqual(['week']);
  expect(byGroup[dateKeys.older]).toEqual([
    'older-boundary',
    'last-month',
    'last-year',
    'fallback',
    'invalid',
  ]);
  expect(new Set(result.flatMap(([, rows]) => rows.map((row) => row.conversationId))).size).toBe(
    values.length,
  );
  expect(values.find((row) => row.conversationId === 'future').updatedAt).toBe(
    new Date(2027, 0, 1).toISOString(),
  );
});
test('old history has no thirty-row display cap and updated existing conversations move to today', () => {
  const now = new Date(2026, 10, 10, 12);
  const values = Array.from({ length: 45 }, (_, i) => convo(String(i), '2020-01-01T00:00:00Z'));
  expect(groupConversationsByDate(values, 'updatedAt', now)[0][1]).toHaveLength(45);
  const moved = values.map((row, i) => (i === 5 ? { ...row, updatedAt: now.toISOString() } : row));
  const result = groupConversationsByDate(moved, 'updatedAt', now);
  expect(result[0][0]).toBe(dateKeys.today);
  expect(result[0][1][0].conversationId).toBe('5');
  expect(result[1][1]).toHaveLength(44);
});

test('history grouping keeps pin state without mutating source conversations', () => {
  const pinned = convo('pinned', '2020-01-01T00:00:00Z', { pinned: true });
  const grouped = groupConversationsByDate([pinned], 'updatedAt', new Date(2026, 10, 10), true);
  expect(grouped[0][1][0]).toBe(pinned);
  expect(grouped[0][1][0].pinned).toBe(true);
  expect(groupConversationsByDate([pinned])).toEqual([]);
});

test('stream updates with draft timestamps keep a single new saved row in today', () => {
  const client = new QueryClient();
  const key = [QueryKeys.allConversations];
  const saved = convo('older', '2020-01-01T00:00:00Z', { title: 'New Chat' });
  client.setQueryData(key, { pages: [{ conversations: [saved] }], pageParams: [undefined] });
  const now = new Date();
  const optimistic = convo('live', now.toISOString(), {
    createdAt: now.toISOString(),
    title: 'New Chat',
  });
  upsertConvoInAllQueries(client, optimistic);
  upsertConvoInAllQueries(client, convo('live', '', { createdAt: '', title: '你好' }));
  upsertConvoInAllQueries(client, convo('PENDING', '', { title: 'New Chat' }));
  const rows = client.getQueryData(key).pages[0].conversations;
  expect(rows.map((row) => row.conversationId)).toEqual(['live', 'older']);
  expect(rows[0].createdAt).toBe(optimistic.createdAt);
  expect(groupConversationsByDate(rows, 'updatedAt', now)).toEqual([
    [dateKeys.today, [rows[0]]],
    [dateKeys.older, [saved]],
  ]);
  client.clear();
});
