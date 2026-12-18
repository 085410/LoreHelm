const React = require('react');
const { TextEncoder, TextDecoder } = require('node:util');
global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;
const { RecoilRoot, useRecoilValue } = require('recoil');
const { render, renderHook, screen, cleanup, act, fireEvent } = require('@testing-library/react');
const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');

let smallScreen = false;
jestApi.mock('@lorehelm/client', () => ({ useMediaQuery: () => smallScreen }));
jestApi.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { sharedLinksEnabled: true } }),
}));
jestApi.mock('~/store', () => {
  const { atom } = require('recoil');
  const conversation = atom({ key: 'header-test-conversation', default: {} });
  return {
    __esModule: true,
    default: {
      sidebarExpanded: atom({ key: 'header-test-sidebar', default: false }),
      conversationByIndex: () => conversation,
      customShortcuts: atom({ key: 'header-test-shortcuts', default: {} }),
    },
  };
});
jestApi.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
jestApi.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jestApi.mock('~/hooks/useNewConvo', () => ({ __esModule: true, default: () => ({}) }));
jestApi.mock('~/common', () => ({ mainTextareaId: 'chat-input', NotificationSeverity: {} }));
jestApi.mock('~/components/Chat/Menus', () => ({
  OpenSidebar: () => React.createElement('button', null, 'Open sidebar'),
}));
jestApi.mock('~/components/Chat/Menus/Endpoints/ModelSelector', () => ({
  __esModule: true,
  default: () => React.createElement('button', null, 'Model selector'),
}));
jestApi.mock('~/components/Chat/AssistantIdentity', () => ({
  __esModule: true,
  default: () => React.createElement('span', null, 'Assistant identity'),
}));
jestApi.mock('~/components/Nav/AccountSettings', () => ({
  __esModule: true,
  default: () => React.createElement('button', { 'aria-label': 'Account menu' }),
}));

const store = require('../../src/store').default;
const temporary = require('../../src/store/temporary').default;
jestApi.mock('~/components/Chat/ExportPdf', () => ({ __esModule: true, default: () => null }));
const Header = require('../../src/components/Chat/Header').default;
const { LayoutContext } = require('../../src/components/ui/Layout');
const { useShortcutBindings } = require('../../src/hooks/useKeyboardShortcuts');
const { isTemporaryConversation } = require('../../src/utils/conversation');

afterEach(() => {
  cleanup();
  localStorage.clear();
  smallScreen = false;
});

test.each([
  ['NORMAL', false, false],
  ['ASSISTANT', false, false],
  ['NORMAL', false, true],
  ['ASSISTANT', false, true],
  ['NORMAL', true, false],
  ['ASSISTANT', true, false],
  ['NORMAL', true, true],
  ['ASSISTANT', true, true],
])('chat header preserves %s identity with mobile=%s and sidebar=%s', (mode, mobile, sidebar) => {
  smallScreen = mobile;
  const view = render(
    React.createElement(
      RecoilRoot,
      {
        initializeState: ({ set }) => {
          set(store.sidebarExpanded, sidebar);
          set(store.conversationByIndex(0), { conversationMode: mode, conversationId: 'chat-a' });
        },
      },
      React.createElement(Header),
    ),
  );
  const identityVisible = !(mobile && sidebar);
  expect(
    Boolean(screen.queryByText(mode === 'NORMAL' ? 'Model selector' : 'Assistant identity')),
  ).toBe(identityVisible);
  expect(Boolean(screen.queryByRole('button', { name: 'Open sidebar' }))).toBe(mobile);
  expect(Boolean(screen.queryByRole('button', { name: 'Account menu' }))).toBe(mobile);
  expect(screen.queryByRole('button', { name: /temporary|share|export/i })).toBeNull();
  expect(view.container.querySelectorAll('button').length).toBe(
    2 * Number(mobile) + Number(identityVisible && mode === 'NORMAL') + Number(identityVisible),
  );
});

test.each([false, true])(
  'history control opens the panel beside the model on mobile=%s',
  (mobile) => {
    smallScreen = mobile;
    function Fixture() {
      const [historyOpen, setHistoryOpen] = React.useState(false);
      return React.createElement(
        LayoutContext.Provider,
        { value: { historyOpen, setHistoryOpen, immersive: false, setImmersive: () => {} } },
        React.createElement(Header),
      );
    }
    render(React.createElement(RecoilRoot, null, React.createElement(Fixture)));
    const open = screen.getByRole('button', { name: 'com_ui_expand com_ui_chat_history' });
    expect(open.getAttribute('aria-controls')).toBe('lorehelm-history-panel');
    expect(
      open.compareDocumentPosition(screen.getByRole('button', { name: 'Model selector' })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(open);
    expect(screen.queryByRole('button', { name: 'com_ui_expand com_ui_chat_history' })).toBeNull();
  },
);

test('old browser preferences cannot enable temporary mode when the app starts', () => {
  localStorage.setItem('isTemporary', 'true');
  localStorage.setItem('defaultTemporaryChat', 'true');
  const view = renderHook(() => useRecoilValue(temporary.isTemporary), {
    wrapper: ({ children }) => React.createElement(RecoilRoot, null, children),
  });
  expect(view.result.current).toBe(false);
  expect(isTemporaryConversation({ isTemporary: true })).toBe(true);
  expect(isTemporaryConversation({ expiredAt: '2026-10-14T00:00:00Z' })).toBe(true);
});

test('a saved temporary chat keyboard shortcut no longer has an active binding', () => {
  const view = renderHook(useShortcutBindings, {
    wrapper: ({ children }) =>
      React.createElement(
        RecoilRoot,
        {
          initializeState: ({ set }) =>
            set(store.customShortcuts, {
              toggleTemporaryChat: { mac: 'Meta+Shift+Y', other: 'Control+Shift+Y' },
              newChat: { mac: 'Meta+Alt+O', other: 'Control+Alt+O' },
            }),
        },
        children,
      ),
  });
  expect(view.result.current.bindings.some(({ id }) => id === 'toggleTemporaryChat')).toBe(false);
  expect([...view.result.current.bindingMap.values()]).not.toContain('toggleTemporaryChat');
  expect(view.result.current.bindings.some(({ id }) => id === 'newChat')).toBe(true);
  act(() => view.result.current.resetBinding('newChat'));
  expect([...view.result.current.bindingMap.values()]).not.toContain('toggleTemporaryChat');
});
