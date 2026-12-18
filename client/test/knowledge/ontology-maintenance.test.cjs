const React = require('react');
const { cleanup, fireEvent, render, screen } = require('@testing-library/react');
const { MemoryRouter } = require('react-router-dom');

const messages = require('../../src/locales/en/translation.json');
const mockCatalogQuery = jest.fn(() => ({ data: [{ id: 'saved-source', name: 'Saved source' }] }));
const mockSourceQuery = jest.fn(() => ({}));
const mockOpenConnection = jest.fn(() => null);
const mockBrowser = jest.fn(() => null);

jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: { role: 'ADMIN' } }),
  useLocalize: () => (key) => messages[key],
}));
jest.mock('~/data-provider/RemoteKnowledge', () => ({
  useOntologyMaintenance: () => true,
  useRemoteKnowledgeSourcesQuery: (...args) => mockCatalogQuery(...args),
  useRemoteKnowledgeSourceQuery: (...args) => mockSourceQuery(...args),
  useRefreshRemoteKnowledge: () => jest.fn(),
}));
jest.mock('~/components/RemoteKnowledge/Browser', () => ({
  default: mockBrowser,
  __esModule: true,
}));
jest.mock('~/components/RemoteKnowledge/Connection', () => ({
  default: mockOpenConnection,
  __esModule: true,
}));
jest.mock('~/components/RemoteKnowledge/Hero', () => () => null);
jest.mock('~/components/RemoteKnowledge/style.css', () => ({}));
jest.mock('~/components/ui/ResourceCardBackdrop', () => () => null);
jest.mock(
  '~/components/ui/WorkspaceBackground',
  () =>
    ({ children }) =>
      children,
);

const RemoteKnowledgeView = require('../../src/components/RemoteKnowledge/View').default;

afterEach(cleanup);

test('a bookmarked graph opens the upgrade notice and disables catalog management', () => {
  render(
    React.createElement(
      MemoryRouter,
      {
        initialEntries: ['/remote-knowledge?source=saved-source&view=graph'],
        future: { v7_startTransition: true, v7_relativeSplatPath: true },
      },
      React.createElement(RemoteKnowledgeView),
    ),
  );

  expect(screen.getByRole('status').textContent).toBe('当前知识库正在升级，暂不可用。');
  const manage = screen.getByRole('button', { name: messages.com_ui_ontology_manage_sources });
  expect(manage.disabled).toBe(true);
  fireEvent.click(manage);
  expect(mockOpenConnection).not.toHaveBeenCalled();
  expect(mockBrowser).not.toHaveBeenCalled();
  expect(screen.queryByText('Saved source')).toBeNull();
  expect(mockCatalogQuery).toHaveBeenCalledWith(false);
  expect(mockSourceQuery).toHaveBeenCalledWith(undefined, false);
});
