const React = require('react');
const { TextEncoder, TextDecoder } = require('node:util');
global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');
const { MemoryRouter, useLocation, useNavigate } = require('react-router-dom');
const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');
jestApi.mock('~/hooks', () => ({
  useLocalize: () => (key) =>
    ({ com_nav_settings: '设置', com_ui_v42_brand: 'LoreHelm' })[key] ?? key,
}));
jestApi.mock('~/Providers', () => ({
  useActivePanel: () => ({ active: 'skills', setActive: () => {} }),
}));
jestApi.mock('~/hooks/Nav/useWorkspaceResourceTitle', () => ({
  __esModule: true,
  default: () => (key) => key,
}));
jestApi.mock('@lorehelm/client', () => ({
  CloseButton: (props) => React.createElement('button', props),
  Button: ({ children, size, variant, ...props }) => React.createElement('button', props, children),
  TooltipAnchor: ({ render, description, side }) =>
    React.cloneElement(render, { 'data-tooltip': description, 'data-tooltip-side': side }),
  useMediaQuery: () => false,
}));
jestApi.mock('~/components/UnifiedSidebar/HistorySearch', () => ({
  __esModule: true,
  default: ({ onSelect }) => React.createElement('button', { onClick: onSelect }, 'Select history'),
}));
jestApi.mock('~/components/Nav/Settings', () => ({
  __esModule: true,
  default: ({ onOpenChange }) =>
    React.createElement(
      'div',
      { role: 'dialog', 'aria-label': '设置' },
      React.createElement('button', { onClick: () => onOpenChange(false) }, '关闭设置'),
    ),
}));
const { LayoutContext } = require('../../src/components/ui/Layout');
const Navigation = require('../../src/components/UnifiedSidebar/Navigation').default;
const History = require('../../src/components/UnifiedSidebar/History').default;
afterEach(cleanup);
test.each([true, false])('sidebar collapse and expand remain accessible on mobile=%s', (mobile) => {
  function Fixture() {
    const [collapsed, setCollapsed] = React.useState(false);
    return React.createElement(Navigation, {
      links: [{ id: 'conversations', title: '对话', icon: () => null }],
      mobile,
      collapsed,
      onToggleCollapse: () => setCollapsed(!collapsed),
    });
  }
  render(
    React.createElement(MemoryRouter, { initialEntries: ['/c/new'] }, React.createElement(Fixture)),
  );
  const toggle = screen.getByRole('button', { name: 'com_ui_collapse com_nav_control_panel' });
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(toggle);
  expect(
    screen
      .getByRole('button', { name: 'com_ui_expand com_nav_control_panel' })
      .getAttribute('aria-expanded'),
  ).toBe('false');
  expect(screen.getByRole('link', { name: 'LoreHelm' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '对话' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '设置' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '对话' }).getAttribute('data-tooltip')).toBe('对话');
  expect(screen.getByRole('button', { name: '设置' }).getAttribute('data-tooltip')).toBe('设置');
  expect(screen.getByRole('button', { name: '对话' }).getAttribute('data-tooltip-side')).toBe(
    'right',
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_expand com_nav_control_panel' }));
  expect(
    screen
      .getByRole('button', { name: 'com_ui_collapse com_nav_control_panel' })
      .getAttribute('aria-expanded'),
  ).toBe('true');
});
test('desktop navigation toggles history and keeps settings separate from the account', async () => {
  const links = [
    {
      id: 'conversations',
      title: '对话',
      icon: () => null,
      Component: () => React.createElement('p', null, 'Historical conversations'),
    },
    { id: 'skills', title: '技能', icon: () => null, onClick: () => {} },
  ];
  const setHistoryOpen = jestApi.fn();
  render(
    React.createElement(
      MemoryRouter,
      { initialEntries: ['/c/new'] },
      React.createElement(
        LayoutContext.Provider,
        { value: { historyOpen: false, setHistoryOpen, immersive: false, setImmersive: () => {} } },
        React.createElement(Navigation, { links }),
      ),
    ),
  );
  expect(screen.queryByText('Historical conversations')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '对话', exact: true }));
  expect(setHistoryOpen).toHaveBeenCalledWith(true);
  expect(screen.getByRole('button', { name: '对话' }).getAttribute('aria-current')).toBe('page');
  expect(screen.queryByTestId('nav-user')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '设置', exact: true }));
  expect(await screen.findByRole('dialog', { name: '设置' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '关闭设置' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('button', { name: '技能', exact: true })).toBeTruthy();
});

test('history navigation opens chat with an adjacent panel and leaves the conversation visible', () => {
  function Fixture() {
    const navigate = useNavigate();
    const { pathname } = useLocation();
    const [historyOpen, setHistoryOpen] = React.useState(false);
    const links = [
      { id: 'conversations', title: '对话', icon: () => null },
      {
        id: 'model-services',
        title: '模型',
        icon: () => null,
        onClick: () => navigate('/model-services'),
      },
    ];
    return React.createElement(
      LayoutContext.Provider,
      { value: { historyOpen, setHistoryOpen, immersive: false, setImmersive: () => {} } },
      React.createElement(Navigation, { links }),
      React.createElement(History),
      React.createElement('main', null, pathname),
    );
  }
  render(
    React.createElement(
      MemoryRouter,
      { initialEntries: ['/model-services'] },
      React.createElement(Fixture),
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: '对话' }));
  expect(screen.getByRole('main').textContent).toBe('/c/new');
  expect(screen.getByRole('complementary', { name: 'com_ui_chat_history' })).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Select history' }));
  expect(screen.getByRole('complementary', { name: 'com_ui_chat_history' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_collapse' }));
  expect(screen.queryByRole('complementary', { name: 'com_ui_chat_history' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '对话' }));
  fireEvent.click(screen.getByRole('button', { name: '对话' }));
  expect(screen.getByRole('complementary', { name: 'com_ui_chat_history' })).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('complementary', { name: 'com_ui_chat_history' }), {
    key: 'Escape',
  });
  expect(screen.queryByRole('complementary', { name: 'com_ui_chat_history' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '对话' }));
  fireEvent.click(screen.getByRole('button', { name: '对话' }));
  fireEvent.click(screen.getByRole('button', { name: '模型' }));
  expect(screen.getByRole('main').textContent).toBe('/model-services');
  expect(screen.queryByRole('complementary', { name: 'com_ui_chat_history' })).toBeNull();
});
