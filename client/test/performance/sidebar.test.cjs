const { jest: jestApi, beforeEach, afterEach, test, expect } = require('@jest/globals');
const React = require('react');
const { render, cleanup, fireEvent, screen } = require('@testing-library/react');
const { RecoilRoot } = require('recoil');
const { MemoryRouter, Routes, Route } = require('react-router-dom');
let mockSmallScreen = false;
const mockChatHelpers = jestApi.fn(() => ({}));
const mockFileMap = jestApi.fn(() => ({}));

jestApi.mock('@lorehelm/client', () => ({ useMediaQuery: () => mockSmallScreen }));
jestApi.mock('~/store', () => ({
  __esModule: true,
  default: {
    sidebarExpanded: require('recoil').atom({ key: 'test-sidebar-expanded', default: true }),
  },
}));
jestApi.mock('~/Providers', () => ({
  ChatContext: React.createContext({}),
  ChatFormProvider: ({ children }) => children,
  ActivePanelProvider: require('../../src/Providers/ActivePanelContext').ActivePanelProvider,
  AssistantsMapContext: React.createContext({}),
  AgentsMapContext: React.createContext({}),
  FileMapContext: React.createContext({}),
  SetConvoProvider: ({ children }) => children,
}));
jestApi.mock('~/hooks', () => ({
  useChatHelpers: (...args) => mockChatHelpers(...args),
  useLocalize: () => (key) => key,
  useAuthContext: () => ({ isAuthenticated: true }),
  useSearchEnabled: () => {},
  useAssistantsMap: () => ({}),
  useAgentsMap: () => ({}),
  useAgentStateEvents: () => {},
  useFileMap: (...args) => mockFileMap(...args),
  useMCPStateEvents: () => {},
}));
jestApi.mock('~/hooks/Nav/useUnifiedSidebarLinks', () => ({ __esModule: true, default: () => [] }));
jestApi.mock('~/Providers/ModelAccessContext', () => ({
  ModelAccessProvider: ({ children }) => children,
}));
jestApi.mock('~/utils', () => ({ cn: (...classes) => classes.filter(Boolean).join(' ') }));
jestApi.mock('~/data-provider', () => ({
  useUserTermsQuery: () => ({}),
  useGetStartupConfig: () => ({}),
  useHealthCheck: () => {},
}));
jestApi.mock('~/components/UnifiedSidebar/ExpandedPanel', () => ({
  __esModule: true,
  default: ({ expanded = true, onCollapse, onExpand }) => (
    <button onClick={expanded ? onCollapse : onExpand}>{expanded ? 'Close' : 'Open'}</button>
  ),
}));
jestApi.mock('~/components/SidePanel/Nav', () => ({
  __esModule: true,
  default: () => <p>Panel</p>,
}));
jestApi.mock('~/components/UnifiedSidebar/ConversationsSection', () => ({
  __esModule: true,
  default: () => null,
}));
jestApi.mock('~/components/Nav/KeyboardShortcutsDialog', () => ({
  __esModule: true,
  default: () => null,
}));
jestApi.mock('~/components/Nav/KeyboardDeleteDialog', () => ({
  __esModule: true,
  default: () => null,
}));
jestApi.mock('~/hooks/useKeyboardShortcuts', () => ({ __esModule: true, default: () => {} }));
jestApi.mock('~/components/ui', () => ({ TermsAndConditionsModal: () => null }));
jestApi.mock('~/components/Banners', () => ({ Banner: () => null }));
const Root = require('../../src/routes/Root').default;

beforeEach(() => {
  mockSmallScreen = false;
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  jestApi.clearAllMocks();
});

function openWorkspace() {
  return render(
    <RecoilRoot>
      <MemoryRouter
        initialEntries={['/chat']}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      >
        <Routes>
          <Route element={<Root />}>
            <Route path="chat" element={<p>Workspace</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </RecoilRoot>,
  );
}

test('desktop sidebar toggles leave root subscriptions and chat helper initialization untouched', () => {
  const view = openWorkspace();
  const rootCalls = mockFileMap.mock.calls.length;
  const helperCalls = mockChatHelpers.mock.calls.length;
  for (let i = 0; i < 5; i++) {
    fireEvent.click(screen.getByRole('button', { name: 'Close', exact: true }));
    expect(view.container.querySelector('aside').style.width).toBe('52px');
    expect(view.container.querySelector('nav').hasAttribute('inert')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Open', exact: true }));
    expect(view.container.querySelector('aside').style.width).toBe('360px');
  }
  expect(mockFileMap).toHaveBeenCalledTimes(rootCalls);
  expect(mockChatHelpers).toHaveBeenCalledTimes(helperCalls);
  expect(view.container.querySelector('aside').style.transition).toBe(
    'width 300ms cubic-bezier(0.2, 0, 0, 1)',
  );
});

test('mobile sidebar still moves and blocks the workspace while open', () => {
  mockSmallScreen = true;
  openWorkspace();
  const workspace = screen.getByText('Workspace').parentElement;
  expect(workspace.style.transform).toBe('translateX(min(85vw, 380px))');
  expect(workspace.hasAttribute('inert')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Close', exact: true }));
  expect(workspace.style.transform).toBe('none');
  expect(workspace.hasAttribute('inert')).toBe(false);
});
