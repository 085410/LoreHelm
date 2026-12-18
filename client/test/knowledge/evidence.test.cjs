const React = require('react');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');
const { beforeEach, afterEach, test, expect, jest: testJest } = require('@jest/globals');

testJest.mock('~/hooks/AuthContext', () => ({ AuthContext: require('react').createContext(null) }));
testJest.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
testJest.mock('@lorehelm/client', () => ({
  Button: 'button',
  CloseButton: 'button',
  DialogDescription: 'p',
  DialogTitle: 'h2',
}));
testJest.mock('~/data-provider/RemoteKnowledge', () => ({
  RemoteWikiSourceContext: require('react').createContext(null),
  useOntologyMaintenance: () => false,
  useRemoteKnowledgeSourceQuery: testJest.fn(),
}));
testJest.mock('../../src/components/RemoteKnowledge/Browser', () => ({
  __esModule: true,
  default: function Browser({ slug, onCitation }) {
    const source = React.useContext(RemoteWikiSourceContext);
    return React.createElement(
      'button',
      { onClick: () => onCitation({ source: 'other', page: slug }) },
      source + '/' + slug,
    );
  },
}));

const { AuthContext } = require('~/hooks/AuthContext');
const {
  RemoteWikiSourceContext,
  useRemoteKnowledgeSourceQuery,
} = require('~/data-provider/RemoteKnowledge');
const Evidence = require('../../src/components/RemoteKnowledge/Evidence').default;
const initial = { source: 'team', page: 'entity/harness' };
const mount = () =>
  render(
    React.createElement(
      AuthContext.Provider,
      { value: { user: { id: 'reader' } } },
      React.createElement(Evidence, { initial, onClose() {} }),
    ),
  );

beforeEach(() => useRemoteKnowledgeSourceQuery.mockReset());
afterEach(cleanup);

test('opens the original Wiki at the cited slug and scopes cross-library navigation and back to the open dialog', async () => {
  useRemoteKnowledgeSourceQuery.mockImplementation((id) => ({
    data: { id, name: id, status: 'ready' },
  }));
  const url = window.location.href;
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'team/entity/harness' }));
  expect(useRemoteKnowledgeSourceQuery).toHaveBeenLastCalledWith('other', true, 'always');
  expect(await screen.findByRole('button', { name: 'other/entity/harness' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_back' }));
  expect(await screen.findByRole('button', { name: 'team/entity/harness' })).toBeTruthy();
  expect(window.location.href).toBe(url);
});

test.each([{ isFetching: true }, { isPaused: true }, { isError: true, error: { status: 403 } }])(
  'withholds cached Wiki data until the active reader can access the source (%j)',
  (state) => {
    useRemoteKnowledgeSourceQuery.mockReturnValue({
      data: { id: 'team', name: 'cached private source', status: 'ready' },
      ...state,
    });
    mount();
    expect(screen.queryByText('cached private source')).toBeNull();
    expect(screen.queryByText('team/entity/harness')).toBeNull();
    expect(screen.getByRole(state.isFetching ? 'status' : 'alert')).toBeTruthy();
  },
);
