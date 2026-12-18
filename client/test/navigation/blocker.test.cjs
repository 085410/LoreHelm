const { TextEncoder, TextDecoder } = require('node:util');
global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;
Object.assign(
  global,
  require('node:vm').runInThisContext('({ Request, AbortController, AbortSignal })'),
);

const refresh = require('../../node_modules/@vitejs/plugin-react/dist/refresh-runtime.js');
refresh.injectIntoGlobalHook(window);
const React = require('react');
const { render, act, cleanup, fireEvent, screen } = require('@testing-library/react');
const { createMemoryRouter, RouterProvider, useBlocker } = require('react-router-dom');
const useDraftBlocker = require('../../src/hooks/Nav/useDraftBlocker').default;

const { test, expect, afterEach, jest: jestApi } = require('@jest/globals');
let router;
afterEach(() => {
  cleanup();
  router?.dispose();
  jestApi.restoreAllMocks();
});

function editorWith(useGuard) {
  return function Editor() {
    const [dirty, setDirty] = React.useState(false);
    const blocker = useGuard(() => dirty);
    return React.createElement(
      React.Fragment,
      null,
      React.createElement('button', { onClick: () => setDirty(true) }, 'Edit'),
      React.createElement('button', { onClick: () => setDirty(false) }, 'Save'),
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

async function hotRefresh(previous, next, id) {
  refresh.register(next, id);
  await act(async () => {
    refresh.validateRefreshBoundaryAndEnqueueUpdate(id, { Editor: previous }, { Editor: next });
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

test('reproduces the upstream blocker surviving Fast Refresh and freezing navigation after leaving', async () => {
  const warn = jestApi.spyOn(console, 'warn').mockImplementation(() => {});
  const First = editorWith(useBlocker);
  const Next = editorWith(useBlocker);
  refresh.register(First, 'upstream-editor');
  router = createMemoryRouter(
    [
      { path: '/business-skills', element: React.createElement(First) },
      { path: '/mcp', element: React.createElement('h1', null, 'MCP') },
      { path: '/assistants', element: React.createElement('h1', null, 'Assistants') },
    ],
    { initialEntries: ['/business-skills'] },
  );
  render(React.createElement(RouterProvider, { router }));
  fireEvent.click(screen.getByText('Edit'));
  await hotRefresh(First, Next, 'upstream-editor');
  await act(async () => {
    await router.navigate('/mcp');
  });
  fireEvent.click(screen.getByText('Discard'));
  expect(router.state.location.pathname).toBe('/mcp');
  await act(async () => {
    await router.navigate('/assistants');
  });
  expect(router.state.location.pathname).toBe('/mcp');
  expect([...router.state.blockers.values()].some((b) => b.state === 'blocked')).toBe(true);
  expect(warn).toHaveBeenCalledWith('A router only supports one blocker at a time');
});

function mountEditor(Editor, strict = false) {
  router = createMemoryRouter(
    [
      { path: '/business-skills', element: React.createElement(Editor) },
      { path: '/mcp', element: React.createElement('h1', null, 'MCP') },
      { path: '/assistants', element: React.createElement('h1', null, 'Assistants') },
    ],
    { initialEntries: ['/business-skills'] },
  );
  const registered = new Set();
  const getBlocker = router.getBlocker;
  const deleteBlocker = router.deleteBlocker;
  jestApi.spyOn(router, 'getBlocker').mockImplementation((key, fn) => {
    registered.add(key);
    return getBlocker(key, fn);
  });
  jestApi.spyOn(router, 'deleteBlocker').mockImplementation((key) => {
    registered.delete(key);
    deleteBlocker(key);
  });
  const provider = React.createElement(RouterProvider, { router });
  render(strict ? React.createElement(React.StrictMode, null, provider) : provider);
  return registered;
}

test('LoreHelm guard survives repeated Fast Refresh, then releases every registration on leaving', async () => {
  const warn = jestApi.spyOn(console, 'warn').mockImplementation(() => {});
  let Editor = editorWith(useDraftBlocker);
  refresh.register(Editor, 'lorehelm-editor');
  const registered = mountEditor(Editor);
  fireEvent.click(screen.getByText('Edit'));
  for (let i = 0; i < 3; i++) {
    const Next = editorWith(useDraftBlocker);
    await hotRefresh(Editor, Next, 'lorehelm-editor');
    Editor = Next;
    expect(registered.size).toBe(1);
  }
  await act(async () => {
    await router.navigate('/mcp');
  });
  expect(screen.getByRole('dialog')).toBeTruthy();
  fireEvent.click(screen.getByText('Discard'));
  expect(router.state.location.pathname).toBe('/mcp');
  expect(registered.size).toBe(0);
  await act(async () => {
    await router.navigate('/assistants');
  });
  expect(router.state.location.pathname).toBe('/assistants');
  expect(router.state.blockers.size).toBe(0);
  expect(warn).not.toHaveBeenCalledWith('A router only supports one blocker at a time');
});

test('LoreHelm guard preserves cancel, save and discard protection under Strict Mode', async () => {
  const registered = mountEditor(editorWith(useDraftBlocker), true);
  expect(registered.size).toBe(1);
  fireEvent.click(screen.getByText('Edit'));
  await act(async () => {
    await router.navigate('/mcp');
  });
  expect(router.state.location.pathname).toBe('/business-skills');
  fireEvent.click(screen.getByText('Cancel'));
  expect(screen.queryByRole('dialog')).toBeNull();
  await act(async () => {
    await router.navigate('/assistants');
  });
  expect(screen.getByRole('dialog')).toBeTruthy();
  fireEvent.click(screen.getByText('Cancel'));
  fireEvent.click(screen.getByText('Save'));
  await act(async () => {
    await router.navigate('/mcp');
  });
  expect(router.state.location.pathname).toBe('/mcp');
  expect(registered.size).toBe(0);
});

test('LoreHelm guard cancels a pending leave safely when refreshed with its dialog open', async () => {
  const First = editorWith(useDraftBlocker);
  const Next = editorWith(useDraftBlocker);
  refresh.register(First, 'blocked-editor');
  const registered = mountEditor(First);
  fireEvent.click(screen.getByText('Edit'));
  await act(async () => {
    await router.navigate('/mcp');
  });
  expect(screen.getByRole('dialog')).toBeTruthy();
  await hotRefresh(First, Next, 'blocked-editor');
  expect(router.state.location.pathname).toBe('/business-skills');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(registered.size).toBe(1);
  await act(async () => {
    await router.navigate('/mcp');
  });
  expect(screen.getByRole('dialog')).toBeTruthy();
  fireEvent.click(screen.getByText('Discard'));
  expect(router.state.location.pathname).toBe('/mcp');
  expect(registered.size).toBe(0);
});

test('LoreHelm guard handles query tabs and browser back without leaving a hidden blocker', async () => {
  const registered = mountEditor(editorWith(useDraftBlocker));
  await act(async () => {
    await router.navigate('/business-skills?tab=capabilities');
  });
  fireEvent.click(screen.getByText('Edit'));
  await act(async () => {
    await router.navigate(-1);
  });
  expect(router.state.location.search).toBe('?tab=capabilities');
  fireEvent.click(screen.getByText('Cancel'));
  await act(async () => {
    await router.navigate('/mcp');
  });
  fireEvent.click(screen.getByText('Discard'));
  await act(async () => {
    await router.navigate('/mcp?scope=manage');
  });
  expect(router.state.location.search).toBe('?scope=manage');
  expect(registered.size).toBe(0);
});
