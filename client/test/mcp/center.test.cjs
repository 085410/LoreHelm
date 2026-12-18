/* global jest,test,expect,beforeEach,afterEach */
const React = require('react');
const axios = require('axios');
const { render, cleanup, screen, fireEvent, waitFor, within } = require('@testing-library/react');
const { MemoryRouter, Routes, Route, useLocation } = require('react-router-dom');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { QueryKeys } = require('@lorehelm/data-provider');
require('i18next')
  .use(require('react-i18next').initReactI18next)
  .init({
    lng: 'en',
    initImmediate: false,
    resources: { en: { translation: require('../../src/locales/en/translation.json') } },
    interpolation: { escapeValue: false },
  });

let mockCanUseMCP = true;
jest.mock('~/hooks', () => ({
  useLocalize: () => (key, options) => require('i18next').t(key, options),
  useHasAccess: () => mockCanUseMCP,
}));
jest.mock('~/utils', () => ({ cn: jest.requireActual('../../src/utils/cn').default }));
jest.mock('~/data-provider', () => ({
  ...jest.requireActual('../../src/data-provider/MCP/queries'),
  ...jest.requireActual('../../src/data-provider/MCP/mutations'),
}));
jest.mock('~/components/MCP/Center/Organization', () => ({
  __esModule: true,
  default: () => null,
  AddMCPServerButton: () => <button>Add MCP server</button>,
}));
jest.mock('~/components/MCP/Center/Platform', () => () => null);
jest.mock(
  '~/components/SidePanel/MCPBuilder/MCPServerDialog/MCPServerEditor',
  () =>
    ({ server, onClose }) => (
      <button onClick={onClose}>Close editor for {server.serverName}</button>
    ),
);
jest.mock('~/components/ui/WorkspaceBackground', () => ({ children, ...props }) => (
  <div {...props}>{children}</div>
));
jest.mock('@lorehelm/client', () => ({
  ...jest.requireActual('@lorehelm/client'),
  useToastContext: () => ({ showToast: jest.fn() }),
}));

window.matchMedia = (media) => ({
  matches: false,
  media,
  addEventListener() {},
  removeEventListener() {},
});
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
const Center = require('../../src/components/MCP/Center/Center').default;
const localize = (key) => require('i18next').t(key);
const fixture = {
  serverId: 'authorized-air',
  serverName: 'air',
  displayName: 'Air quality service',
  description: 'Read air quality from the authorized station network',
  sourceType: 'TENANT_MANAGED',
  serverEnabled: true,
  discoveryStatus: 'ready',
  healthStatus: 'AVAILABLE',
  tools: [{ name: 'query_air', description: 'Read air observations', enabled: true }],
};
const management = { organization: true, catalog: false, networkPolicy: false };
let client, server, patch, fail, ownedServers;

beforeEach(() => {
  mockCanUseMCP = true;
  fail = false;
  ownedServers = [];
  server = JSON.parse(JSON.stringify(fixture));
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/servers/air')) {
      return { data: { dbId: fixture.serverId, url: 'https://mcp.example.test' } };
    }
    if (!url.endsWith('/enablement')) throw Error(url);
    if (fail) throw Error('authorization changed');
    return {
      data: {
        servers: server ? [JSON.parse(JSON.stringify(server))] : [],
        ownedServers,
        management,
      },
    };
  });
  patch = jest.spyOn(axios, 'patch').mockImplementation(async (url, raw) => {
    expect(url.endsWith('/enablement/authorized-air')).toBe(true);
    const data = JSON.parse(raw);
    if (data.serverEnabled !== undefined) server.serverEnabled = data.serverEnabled;
    if (data.tools) {
      for (const tool of data.tools) {
        server.tools.find(({ name }) => name === tool.name).enabled = tool.enabled;
      }
    }
    return {
      data: {
        serverId: server.serverId,
        serverEnabled: server.serverEnabled,
        disabledTools: server.tools.filter(({ enabled }) => !enabled).map(({ name }) => name),
      },
    };
  });
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log() {}, warn() {}, error() {} },
  });
});
afterEach(() => {
  cleanup();
  client?.clear();
  jest.restoreAllMocks();
  management.catalog = false;
});

function Location() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname + location.search}</output>;
}
function mount(path = '/mcp?scope=my&q=Air') {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Location />
        <Routes>
          <Route path="/mcp" element={<Center />} />
          <Route path="/mcp/servers/:serverId" element={<Center />} />
          <Route path="/permissions/mcp" element={<p>MCP permissions destination</p>} />
          <Route path="/permissions/mcp/:serverId" element={<p>MCP permissions destination</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const cardName = `${fixture.displayName} · ${localize('com_ui_mcp_server_details')}`;
const editName = `${fixture.displayName} · ${localize('com_ui_edit')}`;

test('deletes an owned service beside the card connection check after confirmation', async () => {
  server.deletable = true;
  const remove = jest.spyOn(axios, 'delete').mockImplementation(async () => {
    server = null;
    return { data: { success: true } };
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: cardName }));
  const detail = await screen.findByRole('dialog');
  const deleteName = `${fixture.displayName} · ${localize('com_ui_delete')}`;
  expect(within(detail).queryByRole('button', { name: /delete/i })).toBeNull();
  fireEvent.keyDown(detail, { key: 'Escape', code: 'Escape' });
  const card = await screen.findByTestId('mcp-service-card');
  const trigger = within(card).getByRole('button', { name: deleteName });
  const inspect = within(card).getByRole('button', {
    name: `${fixture.displayName} ${localize('com_ui_mcp_inspection_action')}`,
  });
  expect(inspect.nextElementSibling).toBe(trigger);
  expect(trigger.className).toBe(inspect.className);
  trigger.focus();
  fireEvent.click(trigger);
  const firstConfirmation = await screen.findByRole('dialog', {
    name: localize('com_ui_delete_mcp_service'),
  });
  fireEvent.keyDown(firstConfirmation, { key: 'Escape', code: 'Escape' });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  fireEvent.click(trigger);
  const confirmation = await screen.findByRole('dialog', {
    name: localize('com_ui_delete_mcp_service'),
  });
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(within(confirmation).getByRole('button', { name: localize('com_ui_delete') }));
  await waitFor(() =>
    expect(remove).toHaveBeenCalledWith(
      expect.stringContaining('/servers/air?serverId=authorized-air'),
    ),
  );
  await waitFor(() => expect(screen.queryByRole('button', { name: cardName })).toBeNull());
  expect(screen.getByTestId('location').textContent).toBe('/mcp?scope=my&q=Air');
});

test('unavailable owned services retain deletion in the unavailable section', async () => {
  ownedServers = [{ serverId: 'offline', serverName: 'offline', title: 'Offline service' }];
  const remove = jest.spyOn(axios, 'delete').mockRejectedValue(new Error('Delete failed'));
  mount('/mcp');
  fireEvent.click(
    await screen.findByRole('button', { name: /Authorized but unavailable MCP services/i }),
  );
  const owned = await screen.findByText('Offline service');
  const card = owned.closest('[data-testid="mcp-service-card"]');
  expect(card.getAttribute('data-unavailable')).toBe('true');
  expect(within(card).queryByRole('switch')).toBeNull();
  expect(within(card).queryByRole('button', { name: /check connection/i })).toBeNull();
  fireEvent.click(
    within(card).getByRole('button', {
      name: `Offline service · ${localize('com_ui_delete')}`,
    }),
  );
  const confirmation = await screen.findByRole('dialog', {
    name: localize('com_ui_delete_mcp_service'),
  });
  fireEvent.click(within(confirmation).getByRole('button', { name: localize('com_ui_delete') }));
  expect((await within(confirmation).findByRole('alert')).textContent).toBe(
    localize('com_ui_mcp_server_delete_error'),
  );
  expect(remove).toHaveBeenCalledWith(expect.stringContaining('/servers/offline?serverId=offline'));
  expect(screen.getByText('Offline service')).toBeTruthy();
});

test('the tool count opens service details and returns focus on close', async () => {
  mount();
  const tools = await screen.findByRole('button', {
    name: `${fixture.displayName} · ${require('i18next').t('com_ui_mcp_directory_tools', { count: 1 })}`,
  });
  tools.focus();
  fireEvent.click(tools);
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('query_air')).toBeTruthy();
  fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(tools));
});

test('an editable card opens the configuration editor and restores focus to Edit', async () => {
  management.catalog = true;
  server.connectionEditable = true;
  mount();
  const edit = await screen.findByRole('button', { name: editName });
  edit.focus();
  fireEvent.click(edit);
  const dialog = await screen.findByRole('dialog', { name: localize('com_ui_mcp_edit_server') });
  fireEvent.click(await within(dialog).findByRole('button', { name: 'Close editor for air' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByRole('searchbox').value).toBe('Air');
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: editName })),
  );
  management.catalog = false;
});

test('an official service has no tenant edit or delete action', async () => {
  management.catalog = true;
  server.sourceType = 'PLATFORM_MANAGED';
  server.connectionEditable = true;
  server.deletable = true;
  mount();
  await screen.findByRole('button', { name: cardName });
  expect(screen.queryByRole('button', { name: editName })).toBeNull();
  expect(
    screen.queryByRole('button', { name: `${fixture.displayName} · ${localize('com_ui_delete')}` }),
  ).toBeNull();
  management.catalog = false;
});

test.each(['unavailable', 'read-only'])(
  'a direct edit URL does not load configuration for a %s service',
  async (state) => {
    server.connectionEditable = state === 'unavailable';
    if (state === 'unavailable') server.healthStatus = 'UNAVAILABLE';
    mount('/mcp/servers/authorized-air?tab=edit');
    await screen.findByText(localize('com_ui_mcp_server_not_available'));
    expect(screen.queryByRole('button', { name: editName, hidden: true })).toBeNull();
    expect(axios.get.mock.calls.some(([url]) => url.endsWith('/servers/air'))).toBe(false);
    if (state === 'unavailable') {
      expect(screen.queryByTestId('mcp-service-card')).toBeNull();
    }
  },
);

test('available services show the add action and aligned card identity without administrative tabs', async () => {
  management.catalog = true;
  try {
    mount();
    const card = await screen.findByRole('button', { name: cardName });
    const top = card.querySelector('.mcp-service-card-top');
    expect(top.querySelector('.mcp-service-card-avatar')).toBeTruthy();
    expect(top.querySelector('.mcp-service-card-name').textContent).toBe(fixture.displayName);
    expect(
      screen.queryByRole('navigation', { name: localize('com_ui_mcp_brand_name') }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'MCP Access Management' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'LoreHelm Official MCP Management' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add MCP server' })).toBeTruthy();
    expect(screen.queryByText(localize('com_ui_mcp_authorized_mcp_description'))).toBeNull();
    expect(screen.queryByText(localize('com_ui_mcp_management_description'))).toBeNull();
    expect(screen.queryByText(localize('com_ui_mcp_rate_platform_description'))).toBeNull();
  } finally {
    management.catalog = false;
  }
});

test('a permission-disabled query does not show a loading spinner or request the list', () => {
  mockCanUseMCP = false;
  mount();
  expect(screen.getByText(localize('com_ui_mcp_no_authorized_servers'))).toBeTruthy();
  expect(screen.queryByText(localize('com_ui_loading'))).toBeNull();
  expect(axios.get).not.toHaveBeenCalled();
});

test('an unavailable service leaves healthy cards visible and can be rechecked', async () => {
  const offline = {
    ...fixture,
    serverId: 'offline',
    serverName: 'offline-air',
    displayName: 'Offline air service',
    discoveryStatus: 'unavailable',
    healthStatus: 'UNAVAILABLE',
    serverEnabled: false,
    tools: [],
  };
  axios.get.mockResolvedValueOnce({
    data: {
      servers: [fixture, offline],
      ownedServers: [
        { serverId: 'offline', serverName: 'offline-air', title: 'Offline air service' },
      ],
      management,
    },
  });
  mount();
  await screen.findByRole('button', { name: cardName });
  const available = screen.getByRole('region', { name: /^Available MCP Services/i });
  const unavailable = screen.getByRole('region', {
    name: /Authorized but unavailable MCP services/i,
  });
  const toggle = within(unavailable).getByRole('button', {
    name: /Authorized but unavailable MCP services/i,
  });
  expect(within(unavailable).queryByRole('button', { name: localize('com_ui_retry') })).toBeNull();
  expect(within(available).getAllByTestId('mcp-service-card')).toHaveLength(1);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(within(unavailable).queryByTestId('mcp-service-card')).toBeNull();
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(within(unavailable).getByRole('button', { name: localize('com_ui_retry') })).toBeTruthy();
  const offlineCard = within(unavailable).getByTestId('mcp-service-card');
  expect(within(offlineCard).getByText('Offline air service')).toBeTruthy();
  expect(within(offlineCard).getByText(localize('com_ui_mcp_unavailable'))).toBeTruthy();
  expect(within(offlineCard).queryByRole('switch')).toBeNull();
  expect(offlineCard.querySelector('.mcp-service-card-offline-dot')).toBeTruthy();
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(within(unavailable).queryByTestId('mcp-service-card')).toBeNull();
  expect(within(unavailable).queryByRole('button', { name: localize('com_ui_retry') })).toBeNull();
  fireEvent.click(toggle);
  fireEvent.click(within(unavailable).getByRole('button', { name: localize('com_ui_retry') }));
  await waitFor(() =>
    expect(
      screen.queryByRole('region', { name: /Authorized but unavailable MCP services/i }),
    ).toBeNull(),
  );
  expect(screen.getByRole('button', { name: cardName })).toBeTruthy();
});

test.each([
  ['/mcp?scope=organization', '/permissions/mcp'],
  ['/mcp/servers/authorized-air?scope=organization', '/permissions/mcp/authorized-air'],
  ['/mcp/servers/authorized-air?tab=permissions', '/permissions/mcp/authorized-air'],
])('legacy permission URL %s opens the dedicated permission module', async (path, destination) => {
  mount(path);
  await screen.findByText('MCP permissions destination');
  expect(screen.getByTestId('location').textContent).toBe(destination);
  expect(screen.queryByTestId('mcp-service-card')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('authorized cards open real service/tool details and close with search, route and keyboard focus preserved', async () => {
  mount();
  const card = await screen.findByRole('button', { name: cardName });
  expect(screen.getAllByTestId('mcp-service-card')).toHaveLength(1);
  card.focus();
  fireEvent.click(card);
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByRole('heading', { level: 1, name: fixture.displayName })).toBeTruthy();
  expect(within(dialog).getByText('query_air')).toBeTruthy();
  const expandTool = within(dialog).getByRole('button', {
    name: require('i18next').t('com_ui_agent_mcp_tool_expand_details', { 0: 'query_air' }),
  });
  fireEvent.click(expandTool);
  expect(within(dialog).getByText(localize('com_ui_agent_mcp_tool_input_parameters'))).toBeTruthy();
  expect(
    within(dialog).queryByRole('link', {
      name: localize('com_ui_business_skills_manage_capabilities'),
    }),
  ).toBeNull();
  expect(screen.getByTestId('location').textContent).toBe(
    '/mcp/servers/authorized-air?scope=my&q=Air',
  );
  fireEvent.click(
    within(dialog).getByRole('button', { name: localize('com_ui_close'), exact: true }),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByRole('searchbox').value).toBe('Air');
  expect(screen.getByTestId('location').textContent).toBe('/mcp?scope=my&q=Air');
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: cardName })),
  );
  fireEvent.click(screen.getByRole('button', { name: cardName }));
  const reopened = await screen.findByRole('dialog');
  fireEvent.keyDown(reopened, { key: 'Escape', code: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByTestId('location').textContent).toBe('/mcp?scope=my&q=Air');
});

test('card service switch and modal tool switch persist through the real enablement API without opening another route or losing management flags', async () => {
  mount();
  const serviceSwitch = await screen.findByRole('switch', {
    name: `${fixture.displayName} ${localize('com_ui_mcp_use_in_my_sessions')}`,
  });
  fireEvent.click(serviceSwitch);
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  expect(JSON.parse(patch.mock.calls[0][1])).toEqual({ serverEnabled: false });
  await waitFor(() =>
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false'),
  );
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByTestId('location').textContent).toBe('/mcp?scope=my&q=Air');
  expect(client.getQueryData([QueryKeys.mcpEnablement]).management).toEqual(management);

  fireEvent.click(screen.getByRole('button', { name: cardName }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(
    within(dialog).getByRole('switch', { name: `query_air ${localize('com_ui_mcp_enable_tool')}` }),
  );
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
  expect(JSON.parse(patch.mock.calls[1][1])).toEqual({
    tools: [{ name: 'query_air', enabled: false }],
  });
  await waitFor(() =>
    expect(
      within(dialog)
        .getByRole('switch', { name: `query_air ${localize('com_ui_mcp_enable_tool')}` })
        .getAttribute('aria-checked'),
    ).toBe('false'),
  );
});

test('permission refresh failure removes cached service and tool details from an open modal', async () => {
  mount('/mcp/servers/authorized-air?scope=my&q=Air');
  await screen.findByText('query_air');
  fail = true;
  await client.invalidateQueries([QueryKeys.mcpEnablement]);
  await waitFor(() => expect(screen.queryByText('query_air')).toBeNull());
  expect(screen.queryByTestId('mcp-service-card')).toBeNull();
  expect(screen.getByText(localize('com_ui_mcp_server_not_available'))).toBeTruthy();
});
