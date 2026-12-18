const React = require('react');
const { jest: j, test, expect, afterEach } = require('@jest/globals');
const { render, screen, cleanup, waitFor, act } = require('@testing-library/react');
const { QueryClient, QueryClientProvider, useQuery } = require('@tanstack/react-query');

let owner = { id: 'alice', tenantId: 'tenant-a' };
j.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: owner }) }));
j.mock('~/hooks', () => ({
  useLocalize:
    () =>
    (key, values = {}) =>
      Object.entries(values).reduce(
        (text, [name, value]) => text.replaceAll(`{{${name}}}`, String(value)),
        require('../../src/locales/en/translation.json')[key] ?? key,
      ),
}));
j.mock('@lorehelm/data-provider', () => {
  const actual = j.requireActual('@lorehelm/data-provider');
  return {
    ...actual,
    dataService: { ...actual.dataService, cloudConnections: j.fn(), cloudConnectionTools: j.fn() },
  };
});
const { dataService, QueryKeys } = require('@lorehelm/data-provider');
const { useCloudConnections } = require('../../src/data-provider/Cloud/queries');
const Tools = require('../../src/components/MCP/Cloud/Tools').default;
const connection = {
  id: 'connection-one',
  configRevision: 1,
  credentialRevision: 1,
  schemaRevision: 'schema-one',
  discovery: 'COMPLETE',
  toolCount: 1,
};
const snapshot = (row) => ({
  ...row,
  tools: [{ name: 'generate_radar_chart', description: 'Generate a radar chart', inputSchema: {} }],
});
const summaryKey = [QueryKeys.cloudConnections, 'tenant-a', 'alice'];
const clients = [];

function ConnectedTools() {
  const query = useCloudConnections();
  return owner && query.data?.[0] ? <Tools connection={query.data[0]} /> : null;
}

function mount(content = <ConnectedTools />) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, cacheTime: 0 } },
    logger: { log: () => {}, warn: () => {}, error: () => {} },
  });
  clients.push(client);
  const wrap = (children) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const view = render(wrap(content));
  return { ...view, client, renderContent: (value) => view.rerender(wrap(value)) };
}

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  j.clearAllMocks();
  owner = { id: 'alice', tenantId: 'tenant-a' };
});

test.each([{ configRevision: 2 }, { credentialRevision: 2 }, { schemaRevision: 'schema-two' }])(
  'a newer tools snapshot refreshes the stale connection summary: %j',
  async (change) => {
    const latest = { ...connection, ...change };
    dataService.cloudConnections.mockResolvedValueOnce([connection]).mockResolvedValue([latest]);
    dataService.cloudConnectionTools.mockResolvedValue(snapshot(latest));
    const view = mount();

    await screen.findByText('generate_radar_chart');
    expect(view.client.getQueryData(summaryKey)).toEqual([latest]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(dataService.cloudConnections).toHaveBeenCalledTimes(2);
    expect(dataService.cloudConnectionTools).toHaveBeenCalledTimes(2);
  },
);

test('matching versions display the tools without refreshing the connection summary again', async () => {
  dataService.cloudConnections.mockResolvedValue([connection]);
  dataService.cloudConnectionTools.mockResolvedValue(snapshot(connection));
  mount();

  await screen.findByText('generate_radar_chart');
  expect(dataService.cloudConnections).toHaveBeenCalledTimes(1);
  expect(dataService.cloudConnectionTools).toHaveBeenCalledTimes(1);
});

test('reconciliation only refreshes the exact current owner summary', async () => {
  const latest = { ...connection, schemaRevision: 'schema-two' };
  const unrelated = [
    [QueryKeys.cloudConnections, 'tenant-b', 'alice'],
    [QueryKeys.cloudConnections, 'tenant-a', 'bob'],
    [...summaryKey, 'tools', 'another-connection', 1, 1, 'another-schema'],
  ];
  const refetchOther = j.fn();
  function OtherQuery({ queryKey }) {
    useQuery(queryKey, refetchOther, { initialData: ['unrelated'], staleTime: Infinity });
    return null;
  }
  dataService.cloudConnections.mockResolvedValueOnce([connection]).mockResolvedValue([latest]);
  dataService.cloudConnectionTools.mockResolvedValue(snapshot(latest));
  const view = mount(
    <>
      <ConnectedTools />
      {unrelated.map((key) => (
        <OtherQuery key={key.join(':')} queryKey={key} />
      ))}
    </>,
  );

  await screen.findByText('generate_radar_chart');
  expect(dataService.cloudConnections).toHaveBeenCalledTimes(2);
  expect(refetchOther).not.toHaveBeenCalled();
  for (const key of unrelated) {
    expect(view.client.getQueryData(key)).toEqual(['unrelated']);
    expect(view.client.getQueryState(key).isInvalidated).toBe(false);
  }
});

test.each(['cancel', 'sign out'])(
  '%s ignores a late tools response without refreshing a summary',
  async (action) => {
    let finish;
    let requestSignal;
    dataService.cloudConnections.mockResolvedValue([connection]);
    dataService.cloudConnectionTools.mockImplementation((_id, signal) => {
      requestSignal = signal;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const view = mount();
    await waitFor(() => expect(finish).toBeDefined());
    if (action === 'cancel') {
      await act(async () => {
        await view.client.cancelQueries({
          queryKey: [...summaryKey, 'tools', connection.id, 1, 1, 'schema-one'],
          exact: true,
        });
      });
    } else {
      owner = undefined;
      view.renderContent(<ConnectedTools />);
    }
    expect(requestSignal.aborted).toBe(true);
    await act(async () => {
      finish(snapshot({ ...connection, schemaRevision: 'schema-two' }));
    });
    expect(dataService.cloudConnections).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('generate_radar_chart')).toBeNull();
  },
);

test('a response for another connection never changes the selected summary or exposes its tools', async () => {
  dataService.cloudConnections.mockResolvedValue([connection]);
  dataService.cloudConnectionTools.mockResolvedValue(
    snapshot({ ...connection, id: 'other-connection' }),
  );
  const view = mount();

  await screen.findByRole('alert');
  expect(screen.queryByText('generate_radar_chart')).toBeNull();
  expect(view.client.getQueryData(summaryKey)).toEqual([connection]);
  expect(dataService.cloudConnections).toHaveBeenCalledTimes(1);
});
