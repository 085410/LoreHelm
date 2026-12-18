const React = require('react');
const { renderHook, waitFor, act } = require('@testing-library/react');
const { RecoilRoot, useRecoilValue } = require('recoil');
const { Provider, createStore } = require('jotai');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { LocalStorageKeys, PermissionBits } = require('@lorehelm/data-provider');
let mockState;
jest.mock('~/utils', () => ({ logger: { log() {}, warn() {}, error() {} } }));
jest.mock('~/store', () => ({
  ...require('../../src/store/agents'),
  ...require('../../src/store/mcp'),
}));
jest.mock('@lorehelm/client', () => ({ useToastContext: () => ({ showToast() {} }) }));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => mockState.auth }));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key) => key,
  useHasAccess: () => mockState.allowed,
  useMCPSelect: (...args) => require('../../src/hooks/MCP/useMCPSelect').useMCPSelect(...args),
  useMCPConnectionStatus: () => ({ connectionStatus: {} }),
}));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { interface: {} } }),
  useMCPServersQuery: () => ({ data: mockState.servers, isLoading: false }),
}));
jest.mock('@lorehelm/data-provider/react-query', () => ({
  useGetAllEffectivePermissionsQuery: () => ({ data: mockState.permissions, isLoading: false }),
  useCancelMCPOAuthMutation: () => ({}),
  useUpdateUserPluginsMutation: () => ({}),
  useReinitializeMCPServerMutation: () => ({
    mutateAsync: (serverName) => mockState.initialize(serverName),
  }),
}));
const { useMCPServerManager } = require('../../src/hooks/MCP/useMCPServerManager');
const { ephemeralAgentByConvoId } = require('~/store');

test('role loading or a failed directory refresh cannot erase selection; confirmed denial clears it', async () => {
  const id = 'auth-restoration-fixture';
  localStorage.setItem(`${LocalStorageKeys.LAST_MCP_}${id}`, JSON.stringify(['allowed']));
  mockState = {
    auth: { isAuthenticated: true, user: { id: 'owner', role: 'ADMIN' }, roles: {} },
    allowed: false,
    servers: undefined,
    permissions: undefined,
  };
  const store = createStore(),
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }) =>
    React.createElement(
      QueryClientProvider,
      { client: queryClient },
      React.createElement(Provider, { store }, React.createElement(RecoilRoot, null, children)),
    );
  const view = renderHook(
    () => {
      const manager = useMCPServerManager({ conversationId: id });
      return { manager, agent: useRecoilValue(ephemeralAgentByConvoId(id)) };
    },
    { wrapper },
  );
  expect(view.result.current.agent).toBeNull();
  expect(view.result.current.manager.mcpValues).toEqual(['allowed']);
  expect(JSON.parse(localStorage.getItem(`${LocalStorageKeys.LAST_MCP_}${id}`))).toEqual([
    'allowed',
  ]);
  mockState = {
    auth: { ...mockState.auth, roles: { ADMIN: {} } },
    allowed: true,
    servers: { allowed: { title: 'Current allowed source' } },
    permissions: {},
  };
  view.rerender();
  await waitFor(() => expect(view.result.current.agent?.mcp).toEqual(['allowed']));
  mockState = { ...mockState, servers: undefined, permissions: undefined };
  view.rerender();
  expect(view.result.current.agent.mcp).toEqual(['allowed']);
  mockState = { ...mockState, allowed: false };
  view.rerender();
  await waitFor(() => expect(view.result.current.agent?.mcp).toEqual([]));
  view.unmount();
  queryClient.clear();
});

test('personal MCP creator access needs no ACL and cannot be extended to another owner by grants', () => {
  mockState = {
    auth: { isAuthenticated: true, user: { id: 'owner', role: 'USER' }, roles: { USER: {} } },
    allowed: true,
    servers: {
      own: { dbId: 'own-id', title: 'Own MCP', sourceType: 'PERSONAL', author: 'owner' },
      other: { dbId: 'other-id', title: 'Other MCP', sourceType: 'PERSONAL', author: 'peer' },
    },
    permissions: { 'other-id': PermissionBits.VIEW | PermissionBits.SHARE },
  };
  const store = createStore();
  const queryClient = new QueryClient();
  const wrapper = ({ children }) =>
    React.createElement(
      QueryClientProvider,
      { client: queryClient },
      React.createElement(Provider, { store }, React.createElement(RecoilRoot, null, children)),
    );
  const view = renderHook(() => useMCPServerManager({ conversationId: 'personal-fixture' }), {
    wrapper,
  });
  expect(view.result.current.selectableServers.map(({ serverName }) => serverName)).toEqual([
    'own',
  ]);
  const own = view.result.current.selectableServers[0];
  expect(own.effectivePermissions).toBe(
    PermissionBits.VIEW | PermissionBits.EDIT | PermissionBits.DELETE,
  );
  expect(own.effectivePermissions & PermissionBits.SHARE).toBe(0);
  view.unmount();
  queryClient.clear();
});

test('late connection completion neither overwrites rapid selections nor resurrects a deselected source', async () => {
  const pending = new Map();
  mockState = {
    auth: { isAuthenticated: true, user: { id: 'owner', role: 'ADMIN' }, roles: { ADMIN: {} } },
    allowed: true,
    servers: { first: { title: 'First' }, second: { title: 'Second' } },
    permissions: {},
    initialize: (name) => new Promise((resolve) => pending.set(name, resolve)),
  };
  const store = createStore(),
    queryClient = new QueryClient();
  const wrapper = ({ children }) =>
    React.createElement(
      QueryClientProvider,
      { client: queryClient },
      React.createElement(Provider, { store }, React.createElement(RecoilRoot, null, children)),
    );
  const view = renderHook(
    () => useMCPServerManager({ conversationId: 'connection-race-fixture' }),
    { wrapper },
  );
  act(() => {
    view.result.current.toggleServerSelection('first');
    view.result.current.toggleServerSelection('second');
  });
  expect(view.result.current.mcpValues).toEqual(['first', 'second']);
  act(() => view.result.current.toggleServerSelection('first'));
  expect(view.result.current.mcpValues).toEqual(['second']);
  await act(async () => {
    pending.get('second')({ success: true });
    pending.get('first')({ success: true });
  });
  expect(view.result.current.mcpValues).toEqual(['second']);
  view.unmount();
  queryClient.clear();
});
