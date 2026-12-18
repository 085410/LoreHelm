const React = require('react');
const { renderHook, act, waitFor } = require('@testing-library/react');
const { RecoilRoot, useRecoilState } = require('recoil');
const { Provider, createStore } = require('jotai');
const { Constants, LocalStorageKeys } = require('@lorehelm/data-provider');
jest.mock('~/utils', () => ({ logger: { log() {}, warn() {}, error() {} } }));
jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => ({ data: { interface: {} } }) }));
jest.mock('~/store', () => ({
  ...require('../../src/store/agents'),
  ...require('../../src/store/mcp'),
}));
const { ephemeralAgentByConvoId, mcpValuesAtomFamily } = require('~/store');
const { useMCPSelect } = require('../../src/hooks/MCP/useMCPSelect');

let number = 0;
const servers = ['allowed', 'other'].map((serverName) => ({ serverName, config: {} }));
function fixture(props, agent) {
  const store = createStore();
  const wrapper = ({ children }) =>
    React.createElement(
      Provider,
      { store },
      React.createElement(
        RecoilRoot,
        {
          initializeState: ({ set }) => {
            if (agent !== undefined) set(ephemeralAgentByConvoId(props.conversationId), agent);
          },
        },
        children,
      ),
    );
  return renderHook(
    (input) => {
      const selection = useMCPSelect(input);
      const [ephemeral, setEphemeral] = useRecoilState(
        ephemeralAgentByConvoId(input.conversationId),
      );
      return { ...selection, ephemeral, setEphemeral };
    },
    { initialProps: props, wrapper },
  );
}
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

test('refresh/old conversation restoration reaches both dropdown and submitted agent', async () => {
  const key = `restore-${++number}`;
  localStorage.setItem(`${LocalStorageKeys.LAST_MCP_}${key}`, JSON.stringify(['allowed']));
  const view = fixture({ conversationId: key, servers });
  await waitFor(() => expect(view.result.current.ephemeral?.mcp).toEqual(['allowed']));
  expect(view.result.current.mcpValues).toEqual(['allowed']);
  view.unmount();
  mcpValuesAtomFamily.remove(key);
  const refreshed = fixture({ conversationId: key, servers });
  await waitFor(() => expect(refreshed.result.current.ephemeral?.mcp).toEqual(['allowed']));
});

test('explicit empty selection survives refresh and never falls back to old stored choices', async () => {
  const key = `off-${++number}`;
  localStorage.setItem(`${LocalStorageKeys.LAST_MCP_}${key}`, JSON.stringify(['allowed']));
  const view = fixture({ conversationId: key, servers }, { mcp: [] });
  await waitFor(() => expect(view.result.current.mcpValues).toEqual([]));
  expect(view.result.current.ephemeral.mcp).toEqual([]);
  expect(JSON.parse(localStorage.getItem(`${LocalStorageKeys.LAST_MCP_}${key}`))).toEqual([]);
});

test('conversation switches and account-scoped new-chat defaults remain independent', async () => {
  const a = `a-${++number}`,
    b = `b-${number}`;
  localStorage.setItem(`${LocalStorageKeys.LAST_MCP_}${a}`, JSON.stringify(['allowed']));
  localStorage.setItem(`${LocalStorageKeys.LAST_MCP_}${b}`, JSON.stringify(['other']));
  const view = fixture({ conversationId: a, servers });
  await waitFor(() => expect(view.result.current.ephemeral?.mcp).toEqual(['allowed']));
  view.rerender({ conversationId: b, servers });
  await waitFor(() => expect(view.result.current.ephemeral?.mcp).toEqual(['other']));
  view.rerender({ conversationId: a, servers });
  await waitFor(() => expect(view.result.current.ephemeral?.mcp).toEqual(['allowed']));
  view.unmount();
  const scope = `tenant-${number}:owner`;
  localStorage.setItem(`${LocalStorageKeys.LAST_MCP_}${scope}`, JSON.stringify(['allowed']));
  const own = fixture({ conversationId: Constants.NEW_CONVO, storageContextKey: scope, servers });
  await waitFor(() => expect(own.result.current.ephemeral?.mcp).toEqual(['allowed']));
  own.unmount();
  const peer = fixture({
    conversationId: Constants.NEW_CONVO,
    storageContextKey: scope + '-peer',
    servers,
  });
  await waitFor(() => expect(peer.result.current.ephemeral?.mcp).toEqual([]));
});

test('loading cannot erase selection; confirmed unavailable servers are removed before submission', async () => {
  const key = `acl-${++number}`;
  localStorage.setItem(
    `${LocalStorageKeys.LAST_MCP_}${key}`,
    JSON.stringify(['allowed', 'revoked']),
  );
  const view = fixture({ conversationId: key, servers: [], serversReady: false });
  expect(view.result.current.ephemeral).toBeNull();
  expect(view.result.current.mcpValues).toEqual(['allowed', 'revoked']);
  view.rerender({ conversationId: key, servers, serversReady: true });
  await waitFor(() => expect(view.result.current.ephemeral?.mcp).toEqual(['allowed']));
  act(() => view.result.current.setMCPValues([]));
  expect(view.result.current.ephemeral.mcp).toEqual([]);
});

test('same-event selections use the current atom without waiting for a render or connection', () => {
  const key = `immediate-${++number}`;
  const view = fixture({ conversationId: key, servers });
  act(() => {
    view.result.current.setMCPValues(['allowed']);
    view.result.current.setMCPValues((current) => [...current, 'other']);
  });
  expect(view.result.current.mcpValues).toEqual(['allowed', 'other']);
  expect(view.result.current.ephemeral.mcp).toEqual(['allowed', 'other']);
});

test('another tab cannot overwrite this tab selection on refresh', () => {
  const { mcpTabIsolatedStorage } = require('../../src/store/mcp');
  const key = `${LocalStorageKeys.LAST_MCP_}tab-${++number}`;
  mcpTabIsolatedStorage.setItem(key, ['allowed']);
  localStorage.setItem(key, JSON.stringify(['other']));
  window.dispatchEvent(new StorageEvent('storage', { key, newValue: JSON.stringify(['other']) }));
  expect(mcpTabIsolatedStorage.getItem(key, [])).toEqual(['allowed']);
  expect(localStorage.getItem(key)).toBe(JSON.stringify(['other']));
});

test('an existing chat updates new-chat defaults even when this mobile tab has a stale cache', async () => {
  const scope = `tenant-${++number}:owner`;
  const id = `recent-${number}`;
  sessionStorage.setItem(`${LocalStorageKeys.LAST_MCP_}${scope}`, JSON.stringify([]));
  const view = fixture({ conversationId: id, storageContextKey: scope, servers });
  act(() => view.result.current.setMCPValues(['allowed', 'other']));
  view.rerender({ conversationId: Constants.NEW_CONVO, storageContextKey: scope, servers });
  await waitFor(() => expect(view.result.current.ephemeral?.mcp).toEqual(['allowed', 'other']));
  expect(view.result.current.mcpValues).toEqual(['allowed', 'other']);
  view.unmount();
  sessionStorage.clear();
  mcpValuesAtomFamily.remove(scope);
  const reopened = fixture({
    conversationId: Constants.NEW_CONVO,
    storageContextKey: scope,
    servers: [servers[0]],
  });
  await waitFor(() => expect(reopened.result.current.ephemeral?.mcp).toEqual(['allowed']));
});

test('new-chat preference preserves an intentional empty selection', async () => {
  const scope = `tenant-${++number}:owner`;
  const id = `recent-${number}`;
  const view = fixture({ conversationId: id, storageContextKey: scope, servers });
  act(() => view.result.current.setMCPValues(['allowed']));
  act(() => view.result.current.setMCPValues([]));
  view.rerender({ conversationId: Constants.NEW_CONVO, storageContextKey: scope, servers });
  await waitFor(() => expect(view.result.current.ephemeral?.mcp).toEqual([]));
  expect(view.result.current.mcpValues).toEqual([]);
});

test('new-chat defaults replace stale draft state only after permissions are loaded', async () => {
  const scope = `tenant-${++number}:owner`;
  localStorage.setItem(`lorehelm:last-mcp:${scope}`, JSON.stringify(['allowed', 'removed']));
  const view = fixture(
    {
      conversationId: Constants.NEW_CONVO,
      storageContextKey: scope,
      servers: [],
      serversReady: false,
    },
    { mcp: ['other'] },
  );
  expect(view.result.current.ephemeral.mcp).toEqual(['other']);
  view.rerender({
    conversationId: Constants.NEW_CONVO,
    storageContextKey: scope,
    servers,
    serversReady: true,
  });
  await waitFor(() => expect(view.result.current.ephemeral?.mcp).toEqual(['allowed']));
  expect(view.result.current.mcpValues).toEqual(['allowed']);
});

test('legacy mobile defaults migrate the latest selection instead of a stale tab cache', async () => {
  const scope = `tenant-${++number}:owner`;
  const key = `${LocalStorageKeys.LAST_MCP_}${scope}`;
  sessionStorage.setItem(key, JSON.stringify([]));
  localStorage.setItem(key, JSON.stringify(['allowed']));
  const view = fixture({ conversationId: Constants.NEW_CONVO, storageContextKey: scope, servers });
  await waitFor(() => expect(view.result.current.ephemeral?.mcp).toEqual(['allowed']));
});
