const { TextEncoder, TextDecoder } = require('node:util');
global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;
Object.assign(
  global,
  require('node:vm').runInThisContext('({ Request, AbortController, AbortSignal })'),
);
const React = require('react');
const { render, act, cleanup, fireEvent, screen } = require('@testing-library/react');
const { createMemoryRouter, RouterProvider } = require('react-router-dom');
const { test, expect, afterEach, jest: jestApi } = require('@jest/globals');
const useDraftBlocker = require('../../src/hooks/Nav/useDraftBlocker').default;

let management = { data: { platform: true, tenant: true }, isLoading: false };
let agentAccess = true;
jestApi.mock('~/data-provider', () => ({
  useBusinessSkillManagementQuery: () => management,
}));
jestApi.mock('~/hooks', () => ({ useLocalize: () => (key) => key, useHasAccess: () => agentAccess }));
jestApi.mock('~/components/BusinessSkills/Workflows/View', () => ({
  __esModule: true,
  default: () => null,
}));
jestApi.mock('@lorehelm/client', () => ({ Spinner: () => null }));
jestApi.mock('~/components/ui/WorkspaceBackground', () => ({
  __esModule: true,
  default: ({ children }) => children,
}));

function mockEditor(label) {
  return function Editor({ scope }) {
    const [dirty, setDirty] = React.useState(false);
    const blocker = useDraftBlocker(() => dirty);
    return React.createElement(
      React.Fragment,
      null,
      React.createElement('h1', null, `${label}:${scope}`),
      React.createElement('button', { onClick: () => setDirty(true) }, 'Edit'),
      blocker.state === 'blocked'
        ? React.createElement(
            'div',
            { role: 'dialog' },
            React.createElement('button', { onClick: blocker.proceed }, 'Discard'),
            React.createElement('button', { onClick: blocker.reset }, 'Cancel'),
          )
        : null,
    );
  };
}

jestApi.mock('~/components/BusinessSkills/BusinessSkillsView', () => ({
  __esModule: true,
  default: mockEditor('skill'),
}));
jestApi.mock('~/components/BusinessSkills/BusinessCapabilitiesView', () => ({
  __esModule: true,
  default: mockEditor('capability'),
}));
const View = require('../../src/components/BusinessSkills/View').default;

let router;
afterEach(() => {
  cleanup();
  router?.dispose();
  jestApi.restoreAllMocks();
  management = { data: { platform: true, tenant: true }, isLoading: false };
  agentAccess = true;
});

function mountView(path = '/business-skills') {
  router = createMemoryRouter(
    [
      { path: '/business-skills', element: React.createElement(View) },
      { path: '/mcp', element: React.createElement('h1', null, 'MCP') },
    ],
    { initialEntries: [path] },
  );
  const registered = new Set();
  const getBlocker = router.getBlocker;
  const deleteBlocker = router.deleteBlocker;
  jestApi.spyOn(router, 'getBlocker').mockImplementation((key, fn) => {
    registered.add(key);
    expect(registered.size).toBe(1);
    return getBlocker(key, fn);
  });
  jestApi.spyOn(router, 'deleteBlocker').mockImplementation((key) => {
    registered.delete(key);
    deleteBlocker(key);
  });
  render(React.createElement(RouterProvider, { router }));
  return registered;
}

test('editor tabs mount one guard and always show the active editor confirmation before leaving', async () => {
  const warn = jestApi.spyOn(console, 'warn').mockImplementation(() => {});
  const registered = mountView();
  expect(screen.getByRole('heading').textContent).toBe('skill:TENANT');
  fireEvent.click(screen.getByText('Edit'));
  await act(async () => {
    await router.navigate('/business-skills?tab=capabilities');
  });
  expect(screen.getByRole('dialog')).toBeTruthy();
  fireEvent.click(screen.getByText('Cancel'));
  expect(screen.getByRole('heading').textContent).toBe('skill:TENANT');
  await act(async () => {
    await router.navigate('/business-skills?tab=capabilities');
  });
  fireEvent.click(screen.getByText('Discard'));
  expect(screen.getByRole('heading').textContent).toBe('capability:TENANT');
  expect(registered.size).toBe(1);
  fireEvent.click(screen.getByText('Edit'));
  await act(async () => {
    await router.navigate('/mcp');
  });
  expect(screen.getByRole('dialog')).toBeTruthy();
  fireEvent.click(screen.getByText('Discard'));
  expect(screen.getByRole('heading').textContent).toBe('MCP');
  expect(registered.size).toBe(0);
  await act(async () => {
    await router.navigate('/business-skills');
  });
  expect(registered.size).toBe(1);
  expect(warn).not.toHaveBeenCalledWith('A router only supports one blocker at a time');
});

test('explicit official entry does not silently switch to tenant without official access', () => {
  management = { data: { platform: false, tenant: true }, isLoading: false };
  const registered = mountView('/business-skills?tab=capabilities&scope=PLATFORM');
  expect(screen.getByText('com_ui_business_skills_forbidden')).toBeTruthy();
  expect(screen.queryByRole('heading')).toBeNull();
  expect(registered.size).toBe(0);
});

test.each([
  ['/business-skills?scope=PLATFORM', 'skill:PLATFORM'],
  ['/business-skills?tab=capabilities&scope=PLATFORM', 'capability:PLATFORM'],
  ['/business-skills?tab=capabilities', 'capability:TENANT'],
])('entry %s mounts only the requested editor', (path, heading) => {
  const registered = mountView(path);
  expect(screen.getByRole('heading').textContent).toBe(heading);
  expect(registered.size).toBe(1);
});

test('editor entry does not mount editors or guards without management access', () => {
  management = { data: { platform: false, tenant: false }, isLoading: false };
  agentAccess = false;
  const registered = mountView();
  expect(screen.queryByRole('heading')).toBeNull();
  expect(registered.size).toBe(0);
});
