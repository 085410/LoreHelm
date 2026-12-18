const React = require('react');
const { TextEncoder, TextDecoder } = require('node:util');
global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;
const { MemoryRouter, Routes, Route } = require('react-router-dom');
const { render, cleanup } = require('@testing-library/react');
const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');
let models = { data: {}, isSuccess: true, isFetching: false, refetch: () => {} };
jestApi.mock('@lorehelm/data-provider/react-query', () => ({ useGetModelsQuery: () => models }));
jestApi.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jestApi.mock('@lorehelm/client', () => ({
  Button: ({ children, onClick }) => React.createElement('button', { onClick }, children),
  Spinner: () => React.createElement('span', null, 'loading'),
  OGDialog: ({ open, children }) =>
    open ? React.createElement('div', { role: 'dialog' }, children) : null,
  OGDialogTemplate: React.forwardRef(({ main, buttons }, ref) =>
    React.createElement('div', { ref }, main, buttons),
  ),
}));
const { ModelAccessProvider, ModelAccessGate } = require('../../src/Providers/ModelAccessContext');
function page(id) {
  return React.createElement(
    MemoryRouter,
    {
      initialEntries: ['/c/' + id],
      future: { v7_startTransition: true, v7_relativeSplatPath: true },
    },
    React.createElement(
      Routes,
      null,
      React.createElement(Route, {
        path: '/c/:conversationId',
        element: React.createElement(
          ModelAccessProvider,
          null,
          React.createElement(
            ModelAccessGate,
            { allowSavedConversation: true },
            React.createElement('main', null, 'saved history and export'),
          ),
        ),
      }),
    ),
  );
}
afterEach(() => {
  cleanup();
  models = { data: {}, isSuccess: true, isFetching: false, refetch: () => {} };
});
test('saved history remains accessible without model setup', () => {
  const view = render(page('existing-conversation'));
  expect(view.queryByText('saved history and export')).not.toBeNull();
  expect(view.queryByRole('dialog')).toBeNull();
});
test('saved history remains accessible when model configuration lookup fails', () => {
  models = { ...models, isError: true };
  expect(
    render(page('existing-conversation')).queryByText('saved history and export'),
  ).not.toBeNull();
});
test('new chat retains the existing model setup requirement', () => {
  const view = render(page('new'));
  expect(view.queryByText('saved history and export')).toBeNull();
  expect(view.queryByRole('dialog')).not.toBeNull();
});
