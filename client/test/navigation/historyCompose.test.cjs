/* global jest, test, expect, afterEach */
const React = require('react');
const { render, screen, fireEvent, cleanup, act } = require('@testing-library/react');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
let mockSmall = true;
const mockNewConversation = jest.fn();
const mockSelect = jest.fn();
jest.mock('recoil', () => ({
  useRecoilValue: (key) => (key === 'search' ? { query: '' } : { conversationId: 'old' }),
}));
jest.mock('~/store', () => ({
  __esModule: true,
  default: { search: 'search', conversationByIndex: () => 'conversation' },
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key) => key,
  useNewConvo: () => ({ newConversation: mockNewConversation }),
  useNavigateToConvo: () => ({ navigateToConvo: () => {} }),
  useElementSize: () => ({ ref: null, width: 393, height: 700 }),
}));
jest.mock('~/hooks/Agents/useSelectAgent', () => ({
  __esModule: true,
  default: () => ({ onSelect: mockSelect }),
}));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'owner', tenantId: 'tenant' } }),
}));
jest.mock('~/utils', () => ({
  cn: (...parts) => parts.filter(Boolean).join(' '),
  clearMessagesCache: () => {},
  dateKeys: {},
  groupConversationsByDate: () => [],
  getAgentAvatarUrl: () => undefined,
}));
jest.mock('~/data-provider', () => ({
  useActiveJobs: () => ({}),
  useListAgentsQuery: () => ({ data: { data: [{ id: 'agent-1', name: 'Fixture assistant' }] } }),
}));
jest.mock('~/components/Conversations/Convo', () => ({ __esModule: true, default: () => null }));
jest.mock('react-virtualized', () => ({
  CellMeasurerCache: class {
    clearAll() {}
    getHeight() {
      return 44;
    }
  },
  CellMeasurer: ({ children }) => children({ registerChild: () => {} }),
  List: React.forwardRef(({ rowCount, rowRenderer }, _ref) =>
    React.createElement(
      React.Fragment,
      null,
      Array.from({ length: rowCount }, (_, index) =>
        rowRenderer({ index, key: String(index), parent: {}, style: {} }),
      ),
    ),
  ),
}));
jest.mock('@lorehelm/client', () => ({
  useMediaQuery: () => mockSmall,
  NewChatIcon: () => null,
  Spinner: () => null,
  TooltipAnchor: ({ render }) => render,
  OGDialog: ({ open, onOpenChange, children }) =>
    open
      ? React.createElement(
          'section',
          { role: 'dialog' },
          children,
          React.createElement('button', { onClick: () => onOpenChange(false) }, 'Cancel picker'),
        )
      : null,
  OGDialogTemplate: ({ title, main }) =>
    React.createElement(React.Fragment, null, React.createElement('h2', null, title), main),
}));
const Conversations = require('../../src/components/Conversations/Conversations').default;
const { ConversationMode } = require('@lorehelm/data-provider');
let client;
afterEach(() => {
  cleanup();
  client?.clear();
  jest.clearAllMocks();
});
function mount(small = true, conversations = []) {
  mockSmall = small;
  client = new QueryClient();
  const close = jest.fn();
  render(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(Conversations, {
        conversations,
        moveToTop: () => {},
        toggleNav: close,
        containerRef: { current: null },
        loadMoreConversations: () => {},
        isLoading: false,
        isSearchLoading: false,
        isAssistantChatsExpanded: true,
        setIsAssistantChatsExpanded: () => {},
        isNormalChatsExpanded: true,
        setIsNormalChatsExpanded: () => {},
      }),
    ),
  );
  return close;
}
test('new normal chat uses the most recently updated normal conversation model and MCP choices', () => {
  const { LocalStorageKeys } = require('@lorehelm/data-provider');
  const { getDefaultStore } = require('jotai');
  const { mcpValuesAtomFamily } = require('../../src/store/mcp');
  localStorage.setItem(
    `${LocalStorageKeys.LAST_MCP_}latest`,
    JSON.stringify(['server-a', 'removed-server']),
  );
  mount(true, [
    {
      conversationId: 'old',
      endpoint: 'openAI',
      model: 'old-model',
      updatedAt: '2026-01-01T00:00:00Z',
    },
    {
      conversationId: 'latest',
      endpoint: 'openAI',
      model: 'latest-model',
      updatedAt: '2026-02-01T00:00:00Z',
    },
  ]);
  fireEvent.click(
    screen.getByRole('button', { name: 'com_ui_new_chat: com_ui_normal_conversations' }),
  );
  expect(mockNewConversation).toHaveBeenCalledWith({
    mode: ConversationMode.NORMAL_CHAT,
    freshStart: true,
    template: { endpoint: 'openAI', model: 'latest-model' },
  });
  expect(getDefaultStore().get(mcpValuesAtomFamily('tenant:owner'))).toEqual([
    'server-a',
    'removed-server',
  ]);
  localStorage.clear();
  sessionStorage.clear();
  mcpValuesAtomFamily.remove('tenant:owner');
});
test.each([true, false])(
  'new normal chat dismisses modal history only on small screens (%s)',
  (small) => {
    const close = mount(small);
    fireEvent.click(
      screen.getByRole('button', { name: 'com_ui_new_chat: com_ui_normal_conversations' }),
    );
    expect(mockNewConversation).toHaveBeenCalledWith({
      mode: ConversationMode.NORMAL_CHAT,
      freshStart: true,
    });
    expect(close).toHaveBeenCalledTimes(Number(small));
  },
);
test.each([true, false])(
  'assistant history dismisses only after a successful selection (%s)',
  async (small) => {
    const close = mount(small);
    let resolve;
    mockSelect.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'com_ui_new_chat: com_ui_assistant_conversations' }),
    );
    fireEvent.click(screen.getByRole('button', { name: /Fixture assistant/ }));
    expect(close).not.toHaveBeenCalled();
    await act(async () => resolve());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(close).toHaveBeenCalledTimes(Number(small));
  },
);
test('cancelled or failed assistant selection leaves history available', async () => {
  const close = mount();
  let resolve;
  mockSelect.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const compose = screen.getByRole('button', {
    name: 'com_ui_new_chat: com_ui_assistant_conversations',
  });
  fireEvent.click(compose);
  fireEvent.click(screen.getByRole('button', { name: /Fixture assistant/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel picker' }));
  await act(async () => resolve());
  expect(close).not.toHaveBeenCalled();
  mockSelect.mockRejectedValueOnce(new Error('fixture failure'));
  fireEvent.click(compose);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: /Fixture assistant/ })));
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(close).not.toHaveBeenCalled();
});
