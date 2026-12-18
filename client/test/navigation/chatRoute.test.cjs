/* global jest, test, expect, afterEach */
const React = require('react');
const { act, cleanup, render, screen } = require('@testing-library/react');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { RecoilRoot } = require('recoil');
const { MemoryRouter, Route, Routes, useNavigate } = require('react-router-dom');

const mockHistory = {
  conversationId: 'air-quality',
  title: '全省空气质量同比',
  endpoint: 'openAI',
};
const mockStartup = { interface: {} };
const mockEndpoints = { openAI: {} };
const mockModels = { openAI: ['fixture'] };
const mockRoles = { USER: {} };
const mockAssistantMap = {};
const mockShowToast = jest.fn();
const mockClearMessages = jest.fn();
const mockFetchedRoutes = [];

jest.mock('~/store', () => {
  const { atom, atomFamily, useRecoilState } = require('recoil');
  const conversation = atom({ key: 'routeFixtureConversation', default: mockHistory });
  return {
    __esModule: true,
    default: {
      fixtureConversation: conversation,
      useCreateConversationAtom: () => {
        const [current, setConversation] = useRecoilState(conversation);
        return { conversation: current, setConversation };
      },
      useClearConvoState: () => () => {},
      isSubmittingFamily: atomFamily({ key: 'routeFixtureSubmitting', default: false }),
      submissionByIndex: atomFamily({ key: 'routeFixtureSubmission', default: null }),
      showStopButtonByIndex: atomFamily({ key: 'routeFixtureStop', default: false }),
    },
  };
});
jest.mock('~/store/temporary', () => ({
  __esModule: true,
  default: {
    isTemporary: require('recoil').atom({ key: 'routeFixtureTemporary', default: false }),
  },
}));
jest.mock('~/hooks', () => ({
  useAppStartup: () => {},
  useAssistantListMap: () => mockAssistantMap,
  useIdChangeEffect: () => {},
  useLocalize: () => (key) => key,
  useNewConvo: () => {
    const { useSetRecoilState } = require('recoil');
    const { fixtureConversation } = require('~/store').default;
    const set = useSetRecoilState(fixtureConversation);
    return { newConversation: ({ template }) => set(template ?? { conversationId: 'new' }) };
  },
}));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: mockStartup }),
  useGetEndpointsQuery: () => ({ data: mockEndpoints }),
  useGetConvoIdQuery: (id, { enabled }) => {
    if (!enabled) return {};
    mockFetchedRoutes.push(id);
    return { data: mockHistory };
  },
}));
jest.mock('~/hooks/Agents', () => ({ useApplyModelSpecEffects: () => () => {} }));
jest.mock('@lorehelm/data-provider/react-query', () => ({
  useGetModelsQuery: () => ({ data: mockModels }),
}));
jest.mock('@lorehelm/client', () => ({
  Spinner: () => null,
  useToastContext: () => ({ showToast: mockShowToast }),
}));
jest.mock('~/utils', () => ({
  getDefaultModelSpec: () => undefined,
  processValidSettings: () => ({}),
  isTemporaryConversation: () => false,
  clearModelForNonEphemeralAgent: () => {},
  clearMessagesCache: (...args) => mockClearMessages(...args),
  logger: { log: () => {} },
}));
jest.mock('~/Providers', () => ({ ToolCallsMapProvider: ({ children }) => children }));
jest.mock('~/common', () => ({}));
jest.mock('../../src/routes/useAuthRedirect', () => ({
  __esModule: true,
  default: () => ({ isAuthenticated: true, roles: mockRoles }),
}));
jest.mock('~/components/Chat/ChatView', () => ({
  __esModule: true,
  default: () => {
    const { useCreateConversationAtom } = require('~/store').default;
    const { useParams } = require('react-router-dom');
    const { conversation } = useCreateConversationAtom();
    const { conversationId } = useParams();
    if (conversation.conversationId !== conversationId) {
      throw new Error('Rendered a chat with conversation state from another route');
    }
    return React.createElement('div', null, conversation.title ?? 'Welcome');
  },
}));

const ChatRoute = require('../../src/routes/ChatRoute').default;
let client;
afterEach(() => {
  cleanup();
  client?.clear();
  mockFetchedRoutes.length = 0;
  mockClearMessages.mockClear();
});

test('browser back and forward restore the draft and the saved conversation after initial setup', async () => {
  let navigate;
  let updateConversation;
  function RouteFixture() {
    navigate = useNavigate();
    updateConversation = require('~/store').default.useCreateConversationAtom().setConversation;
    return React.createElement(ChatRoute);
  }
  client = new QueryClient();
  render(
    React.createElement(
      RecoilRoot,
      null,
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/c/new', '/c/air-quality'], initialIndex: 1 },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, {
              path: '/c/:conversationId',
              element: React.createElement(RouteFixture),
            }),
          ),
        ),
      ),
    ),
  );
  expect(screen.getByText(mockHistory.title)).toBeTruthy();

  await act(() => navigate(-1));
  expect(screen.getByText('Welcome')).toBeTruthy();
  expect(mockClearMessages).toHaveBeenCalledWith(client, 'new');

  // Recoil can commit before React Router during a draft-to-history transition.
  mockClearMessages.mockClear();
  await act(() => updateConversation(mockHistory));
  expect(screen.queryByText('Welcome')).toBeNull();
  expect(mockClearMessages).not.toHaveBeenCalled();

  await act(() => navigate(1));
  expect(screen.getByText(mockHistory.title)).toBeTruthy();
  await act(() => navigate(-1));
  expect(screen.getByText('Welcome')).toBeTruthy();
  await act(() => navigate(1));
  expect(screen.getByText(mockHistory.title)).toBeTruthy();
  expect(mockFetchedRoutes).toContain('air-quality');
});
