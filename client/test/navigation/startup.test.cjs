const React = require('react');
const { TextEncoder, TextDecoder } = require('node:util');
global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;
window.matchMedia = () => ({ matches: false });
const { MemoryRouter } = require('react-router-dom');
const { render, cleanup } = require('@testing-library/react');
const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');

let response = { data: undefined, isFetching: true };
jestApi.mock('~/data-provider', () => ({ useGetStartupConfig: () => response }));
jestApi.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jestApi.mock('~/utils', () => ({ REDIRECT_PARAM: 'redirect', SESSION_KEY: 'session' }));
jestApi.mock('~/components/Auth/AuthLayout', () => ({
  __esModule: true,
  default: ({ children, startupConfigError }) =>
    React.createElement(
      'main',
      null,
      startupConfigError && React.createElement('p', { role: 'alert' }, 'Startup failed'),
      children,
    ),
}));
const Startup = require('../../src/routes/Layouts/Startup').default;
const page = (isAuthenticated) =>
  React.createElement(
    MemoryRouter,
    {
      initialEntries: ['/login'],
      future: { v7_startTransition: true, v7_relativeSplatPath: true },
    },
    React.createElement(Startup, { isAuthenticated }),
  );

afterEach(() => {
  cleanup();
  jestApi.restoreAllMocks();
  response = { data: undefined, isFetching: true };
});

test('login retains LoreHelm while startup configuration is loading', () => {
  document.title = 'LoreHelm';
  const title = jestApi.spyOn(document, 'title', 'set');
  const view = render(page());
  expect(document.title).toBe('LoreHelm');
  response = { data: { appTitle: 'LoreHelm' }, isFetching: false };
  view.rerender(page());
  expect(document.title).toBe('LoreHelm');
  expect(title.mock.calls.every(([value]) => value === 'LoreHelm')).toBe(true);
});

test('a configured title replaces the default after loading', () => {
  document.title = 'LoreHelm';
  const title = jestApi.spyOn(document, 'title', 'set');
  const view = render(page());
  response = { data: { appTitle: 'LoreHelm Enterprise' }, isFetching: false };
  view.rerender(page());
  expect(document.title).toBe('LoreHelm Enterprise');
  expect(title.mock.calls.at(-1)).toEqual(['LoreHelm Enterprise']);
});

test('a startup failure stays on the login page only until authentication succeeds', () => {
  response = { data: undefined, isFetching: false, error: new Error('Startup failed') };
  const view = render(page(false));
  expect(view.getByRole('alert').textContent).toBe('Startup failed');
  view.rerender(page(true));
  expect(view.queryByRole('alert')).toBeNull();
});
