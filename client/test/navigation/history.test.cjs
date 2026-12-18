const React = require('react');
const { render, screen, fireEvent, cleanup, waitFor } = require('@testing-library/react');
const { TextEncoder, TextDecoder } = require('node:util');
global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { MemoryRouter, useLocation } = require('react-router-dom');
const { test, expect, afterEach } = require('@jest/globals');
jest.mock('@lorehelm/data-provider', () => ({
  dataService: {
    getConversationById: async (id) => ({
      conversationId: id,
      title: 'Synthetic report',
      endpoint: 'agents',
      createdAt: '2026-11-03',
      updatedAt: '2026-11-03',
    }),
  },
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key) => key,
  useNavigateToConvo: jest.fn(),
}));
jest.mock('~/data-provider', () => ({
  useConversationsInfiniteQuery: (_params, options) => ({
    isSuccess: options.enabled,
    data: {
      pages: [
        {
          conversations: [
            {
              messageId: 'fixture-reply',
              conversationId: 'owned-conversation',
              title: 'Synthetic report',
              text: 'Isolated fixture message',
            },
          ],
        },
      ],
    },
  }),
}));
jest.mock('@lorehelm/client', () => ({
  Input: (props) => React.createElement('input', props),
  Button: ({ children, variant, size, ...props }) => React.createElement('button', props, children),
  Spinner: () => React.createElement('span', null, 'loading'),
}));
jest.mock('~/components/UnifiedSidebar/ConversationsSection', () => ({
  __esModule: true,
  default: () => React.createElement('div', null, 'Conversation directory'),
}));
const { useNavigateToConvo } = require('~/hooks');
const HistorySearch = require('../../src/components/UnifiedSidebar/HistorySearch').default;
afterEach(cleanup);

function CurrentRoute() {
  return React.createElement('output', null, useLocation().pathname);
}
test('history searches inside the drawer without replacing the current page and opens the selected real conversation', async () => {
  const navigateToConvo = jest.fn();
  const onSelect = jest.fn();
  useNavigateToConvo.mockReturnValue({ navigateToConvo });
  render(
    React.createElement(
      QueryClientProvider,
      {
        client: new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        }),
      },
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/c/unchanged'] },
        React.createElement(CurrentRoute),
        React.createElement(HistorySearch, { onSelect }),
      ),
    ),
  );
  expect(screen.getByText('Conversation directory')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: 'com_nav_search_placeholder' }), {
    target: { value: 'report' },
  });
  const result = await screen.findByRole('button', { name: /Synthetic report/ });
  expect(screen.getByText('/c/unchanged')).toBeTruthy();
  fireEvent.click(result);
  await waitFor(() =>
    expect(navigateToConvo).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'owned-conversation',
        title: 'Synthetic report',
        endpoint: 'agents',
      }),
    ),
  );
  expect(onSelect).toHaveBeenCalledTimes(1);
});
