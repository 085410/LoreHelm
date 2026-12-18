const { jest: jestApi, beforeEach, afterEach, test, expect } = require('@jest/globals');
const React = require('react');
const { render, act, cleanup, fireEvent, screen, waitFor } = require('@testing-library/react');
const { RecoilRoot, useRecoilValue } = require('recoil');
const { MemoryRouter, useLocation } = require('react-router-dom');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');

const mockSetConversation = jestApi.fn();
const mockHasSetConversation = { current: false };
jestApi.mock('~/store', () => ({
  __esModule: true,
  default: {
    submissionByIndex: require('recoil').atomFamily({ key: 'test-submission', default: null }),
    isSubmittingFamily: require('recoil').atomFamily({
      key: 'test-navigation-submitting',
      default: true,
    }),
    showStopButtonByIndex: require('recoil').atomFamily({
      key: 'test-navigation-stop',
      default: true,
    }),
    useClearConvoState: () => () => {},
    useCreateConversationAtom: () => ({
      hasSetConversation: mockHasSetConversation,
      setConversation: mockSetConversation,
    }),
  },
}));
jestApi.mock('~/hooks/Agents', () => ({ useApplyModelSpecEffects: () => () => {} }));
jestApi.mock('~/data-provider', () => ({ startupConfigKey: () => ['startup'] }));
jestApi.mock('~/utils', () => ({
  clearModelForNonEphemeralAgent: () => {},
  logger: { log: () => {}, warn: () => {} },
  isNotFoundError: (error) => error.status === 404,
  clearMessagesCache: (client, id) => client.setQueryData(['messages', id], []),
}));
jestApi.mock('@lorehelm/data-provider', () => ({
  QueryKeys: {
    messages: 'messages',
    conversation: 'conversation',
    endpoints: 'endpoints',
    activeJobs: 'activeJobs',
  },
  Constants: { NEW_CONVO: 'new', NO_PARENT: 'none' },
  dataService: { getConversationById: jestApi.fn(), getMessagesByConvoId: jestApi.fn() },
}));

const { dataService } = require('@lorehelm/data-provider');
const useNavigateToConvo = require('../../src/hooks/Conversations/useNavigateToConvo').default;
const { fetchMessages } = require('../../src/data-provider/Messages/queries');
const {
  getConversationLaunch,
  isConversationLaunchCurrent,
} = require('../../src/hooks/SSE/conversationLaunch');
let client;

function deferred() {
  let resolve;
  const promise = new Promise((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function NavigationButton({ id }) {
  const { navigateToConvo } = useNavigateToConvo();
  return (
    <button
      onClick={() =>
        navigateToConvo({ conversationId: id, endpoint: 'chat' }, { currentConvoId: 'current' })
      }
    >
      {id}
    </button>
  );
}

function Harness() {
  const location = useLocation();
  const submitting = useRecoilValue(require('../../src/store').default.isSubmittingFamily(0));
  const showStop = useRecoilValue(require('../../src/store').default.showStopButtonByIndex(0));
  return (
    <div>
      {['target', 'other'].map((id) => (
        <NavigationButton key={id} id={id} />
      ))}
      <output data-testid="path">{location.pathname}</output>
      <output data-testid="submission">
        {String(submitting)}:{String(showStop)}
      </output>
    </div>
  );
}

function openNavigation() {
  return render(
    <QueryClientProvider client={client}>
      <RecoilRoot>
        <MemoryRouter
          initialEntries={['/c/current']}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <Harness />
        </MemoryRouter>
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(['endpoints'], { chat: {} });
});

afterEach(() => {
  cleanup();
  client.clear();
  jestApi.clearAllMocks();
});

test('requests metadata and messages in parallel, preserving history caches while refreshing an empty target', async () => {
  const metadata = deferred();
  const messages = deferred();
  const history = [{ messageId: 'current-message' }];
  client.setQueryData(['messages', 'current'], history);
  client.setQueryData(['messages', 'target'], []);
  dataService.getConversationById.mockReturnValue(metadata.promise);
  dataService.getMessagesByConvoId.mockReturnValue(messages.promise);
  openNavigation();
  const oldLaunch = getConversationLaunch(0);
  fireEvent.click(screen.getByRole('button', { name: 'target' }));
  expect(screen.getByTestId('path').textContent).toBe('/c/target');
  expect(isConversationLaunchCurrent(0, oldLaunch)).toBe(false);
  expect(screen.getByTestId('submission').textContent).toBe('false:false');
  expect(dataService.getConversationById).toHaveBeenCalledWith('target');
  expect(dataService.getMessagesByConvoId).toHaveBeenCalledWith('target');
  expect(client.getQueryData(['messages', 'current'])).toEqual(history);
  expect(client.getQueryData(['messages', 'target'])).toEqual([]);
  await act(async () => {
    metadata.resolve({ conversationId: 'target', endpoint: 'chat' });
    messages.resolve([{ messageId: 'fresh-message' }]);
  });
  await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/c/target'));
  expect(client.getQueryData(['messages', 'target'])).toEqual([{ messageId: 'fresh-message' }]);
  expect(client.getQueryData(['messages', 'current'])).toEqual(history);
});

test('a late response from an earlier selection cannot override the latest conversation', async () => {
  const earlier = deferred();
  const latest = deferred();
  dataService.getConversationById.mockImplementation((id) =>
    id === 'target' ? earlier.promise : latest.promise,
  );
  dataService.getMessagesByConvoId.mockResolvedValue([]);
  openNavigation();
  fireEvent.click(screen.getByRole('button', { name: 'target' }));
  fireEvent.click(screen.getByRole('button', { name: 'other' }));
  await act(async () => latest.resolve({ conversationId: 'other', endpoint: 'chat' }));
  await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/c/other'));
  await act(async () => earlier.resolve({ conversationId: 'target', endpoint: 'chat' }));
  expect(screen.getByTestId('path').textContent).toBe('/c/other');
  expect(mockSetConversation).toHaveBeenCalledTimes(3);
  expect(mockSetConversation).toHaveBeenLastCalledWith({
    conversationId: 'other',
    endpoint: 'chat',
  });
});

test('navigation prefetch preserves an active streaming tail when the server returns a shorter prefix', async () => {
  const prefix = { messageId: 'user', isCreatedByUser: true, createdAt: 'date', updatedAt: 'date' };
  const pending = { messageId: 'pending_', parentMessageId: 'user', isCreatedByUser: false };
  const history = [prefix, pending];
  client.setQueryData(['messages', 'target'], history);
  client.setQueryData(['activeJobs'], { activeJobIds: ['target'] });
  dataService.getMessagesByConvoId.mockResolvedValue([prefix]);
  expect(await fetchMessages(client, 'target', '/c/target')).toEqual(history);
});

test('navigation prefetch preserves a pending tail on a transient 404 but propagates other failures', async () => {
  const history = [{ messageId: 'pending_', parentMessageId: 'user', isCreatedByUser: false }];
  client.setQueryData(['messages', 'target'], history);
  client.setQueryData(['activeJobs'], { activeJobIds: ['target'] });
  dataService.getMessagesByConvoId.mockRejectedValue({ status: 404 });
  expect(await fetchMessages(client, 'target', '/c/target')).toEqual(history);
  dataService.getMessagesByConvoId.mockRejectedValue({ status: 403 });
  await expect(fetchMessages(client, 'target', '/c/target')).rejects.toEqual({ status: 403 });
});
