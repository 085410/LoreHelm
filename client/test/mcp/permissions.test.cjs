const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');
const React = require('react');
const axios = require('axios');
const { RecoilRoot } = require('recoil');
const Dialog = require('@radix-ui/react-dialog');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { render, cleanup, screen, fireEvent, waitFor, within } = require('@testing-library/react');
const { PrincipalType, SystemRoles } = require('@lorehelm/data-provider');
require('i18next')
  .use(require('react-i18next').initReactI18next)
  .init({
    lng: 'en',
    initImmediate: false,
    interpolation: { escapeValue: false },
    resources: { en: { translation: require('../../src/locales/en/translation.json') } },
  });

jestApi.mock('~/store', () => ({
  __esModule: true,
  default: {
    queriesEnabled: require('recoil').atom({
      key: 'mcp-permissions-fixture-enabled',
      default: true,
    }),
  },
}));
jestApi.mock('~/data-provider', () => ({
  ...jestApi.requireActual('../../src/data-provider/MCPPermissions/queries'),
  ...jestApi.requireActual('../../src/data-provider/MCPPermissions/mutations'),
  ...jestApi.requireActual('../../src/data-provider/TenantUsers/queries'),
}));
jestApi.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'manager', tenantId: 'fixture-tenant', role: 'ADMIN' } }),
}));
jestApi.mock('~/hooks', () => ({
  useLocalize: () => (key, options) => require('i18next').t(key, options),
}));
jestApi.mock('~/utils', () => ({ cn: jestApi.requireActual('../../src/utils/cn').default }));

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

const MCPPermissionEditor =
  require('../../src/components/Admin/MCPPermissions/MCPPermissionEditor').default;
const { SearchPicker } = require('../../src/components/Sharing/PeoplePicker/SearchPicker');
const localize = (key) => require('i18next').t(key);
const labels = [
  { id: 'default-label', name: 'Default', isDefault: true },
  { id: 'group-label', name: 'Monitoring' },
];
const users = [
  { id: 'member-a', name: 'Member A', email: 'member-a@example.test' },
  { id: 'member-b', name: 'Member B', email: 'member-b@example.test' },
];
const server = {
  id: 'fixture-server',
  serverName: 'air-quality',
  displayName: 'Air quality MCP',
  tools: ['query_air_quality', 'query_weather', 'list_stations'].map((name) => ({ name })),
};
let clients = [];

afterEach(() => {
  cleanup();
  clients.forEach((client) => client.clear());
  clients = [];
  jestApi.restoreAllMocks();
});

function mountEditor(overrides = {}, userFixtures = users, memberFixtures = []) {
  const states = new Map();
  const makeState = (principal) => ({
    server,
    principal,
    serverAllowed: true,
    serverEffectiveAllowed: true,
    discoveryStatus: 'ready',
    tools: server.tools.map(({ name }) => ({ name, allowed: false, effectiveAllowed: false })),
    ...overrides,
  });
  const getState = (principal) => {
    const key = `${principal.principalType}:${principal.principalId}`;
    if (!states.has(key)) states.set(key, makeState(principal));
    return states.get(key);
  };
  jestApi.spyOn(axios, 'get').mockImplementation(async (url) => {
    const parsed = new URL(url, 'http://fixture.test');
    if (parsed.pathname === '/api/admin/role-labels') {
      return { data: { labels, memberLabels: {} } };
    }
    if (
      parsed.pathname.startsWith('/api/admin/role-labels/') &&
      parsed.pathname.endsWith('/members')
    ) {
      const offset = Number(parsed.searchParams.get('offset') ?? 0);
      const q = (parsed.searchParams.get('q') ?? '').toLowerCase();
      const filtered = userFixtures.filter((user) => user.name.toLowerCase().includes(q));
      return { data: { members: filtered.slice(offset, offset + 30), total: filtered.length } };
    }
    if (parsed.pathname.endsWith('/members')) {
      return {
        data: {
          toolCount: server.tools.length,
          members: memberFixtures.filter(
            (member) => states.get(`user:${member.id}`)?.serverAllowed !== false,
          ),
        },
      };
    }
    if (parsed.pathname.endsWith('/permissions')) {
      return {
        data: getState({
          principalType: parsed.searchParams.get('principalType'),
          principalId: parsed.searchParams.get('principalId'),
        }),
      };
    }
    if (parsed.pathname === '/api/admin/users') {
      const offset = Number(parsed.searchParams.get('offset') ?? 0);
      const limit = Number(parsed.searchParams.get('limit') ?? 30);
      return {
        data: { users: userFixtures.slice(offset, offset + limit), total: userFixtures.length },
      };
    }
    if (parsed.pathname === '/api/admin/users/search') {
      const query = (parsed.searchParams.get('q') ?? '').toLowerCase();
      return {
        data: {
          users: userFixtures.filter((user) =>
            `${user.name} ${user.email}`.toLowerCase().includes(query),
          ),
        },
      };
    }
    throw new Error(`Unexpected fixture request: ${url}`);
  });
  const save = jestApi.spyOn(axios, 'put').mockImplementation(async (_url, payload) => {
    if (_url.endsWith('/permission-members'))
      return { data: { updated: JSON.parse(payload).userIds.length } };
    const { principalType, principalId, serverAllowed, tools } = JSON.parse(payload);
    const current = getState({ principalType, principalId });
    const next = {
      ...current,
      serverAllowed,
      serverEffectiveAllowed: serverAllowed || current.serverRoleAllowed === true,
      tools: current.tools.map((tool) => ({
        ...tool,
        allowed: tools.find(({ name }) => name === tool.name).allowed,
        effectiveAllowed:
          tools.find(({ name }) => name === tool.name).allowed || tool.roleAllowed === true,
      })),
    };
    states.set(`${principalType}:${principalId}`, next);
    return { data: next };
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log() {}, warn() {}, error() {} },
  });
  clients.push(client);
  render(
    <RecoilRoot>
      <QueryClientProvider client={client}>
        <MCPPermissionEditor serverId={server.id} server={server} />
      </QueryClientProvider>
    </RecoilRoot>,
  );
  return { save, states };
}

test('a member opens the existing editor and disappears from the refreshed summary after revocation', async () => {
  const member = {
    id: users[0].id,
    name: users[0].name,
    serverAllowed: true,
    allowedTools: 1,
    sources: ['DIRECT'],
  };
  const { save } = mountEditor({}, users, [member]);
  await screen.findByRole('heading', { name: localize('com_ui_mcp_authorized_regular_members') });
  const row = await screen.findByRole('button', { name: /Member A.*1 \/ 3 tools authorized/ });
  fireEvent.click(row);
  const serverAccess = await screen.findByRole('checkbox', {
    name: localize('com_ui_mcp_direct_user_grant'),
  });
  fireEvent.click(serverAccess);
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  await screen.findByText(localize('com_ui_mcp_regular_members_empty'));
});

async function chooseLabel(name = 'Default') {
  const picker = await screen.findByRole('button', { name, pressed: false });
  await waitFor(() => expect(picker.disabled).toBe(false));
  fireEvent.click(picker);
}

async function choosePrincipal(type, user = users[0]) {
  await chooseLabel();
  if (type === PrincipalType.GROUP) {
    fireEvent.click(screen.getByRole('switch', { name: 'Grant to the entire label' }));
    expect(screen.queryByRole('searchbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm grant scope' }));
  } else {
    fireEvent.click(await screen.findByRole('checkbox', { name: user.name }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm grant scope' }));
  }
  await screen.findByTestId('mcp-server-permission');
  await waitFor(() => expect(toolCheckboxes()).toHaveLength(3));
}

function toolCheckboxes() {
  return within(screen.getByTestId('mcp-tool-permission-list')).getAllByRole('checkbox');
}

function bulkCheckbox() {
  return screen.getByRole('checkbox', { name: /^(Select All|Deselect All)$/ });
}

test('label members are paginated and save the selected account directly', async () => {
  const manyUsers = Array.from({ length: 65 }, (_, index) => ({
    id: `user-${index + 1}`,
    name: `User ${index + 1}`,
  }));
  const { save } = mountEditor({}, manyUsers);
  await chooseLabel();
  await screen.findByRole('checkbox', { name: 'User 30' });
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  await screen.findByRole('checkbox', { name: 'User 60' });
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'User 65' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm grant scope' }));
  await screen.findByTestId('mcp-server-permission');
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(JSON.parse(save.mock.calls[0][1])).toMatchObject({
    principalType: PrincipalType.USER,
    principalId: 'user-65',
  });
});

test('multiple selected accounts go to the bulk direct endpoint and preserve other grants', async () => {
  const { save } = mountEditor();
  await chooseLabel();
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select this page' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm grant scope' }));
  await screen.findByTestId('mcp-server-permission');
  await waitFor(() => expect(toolCheckboxes()).toHaveLength(3));
  fireEvent.click(toolCheckboxes()[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0]).toContain('/permission-members');
  expect(JSON.parse(save.mock.calls[0][1])).toMatchObject({
    labelId: 'default-label',
    userIds: ['member-a', 'member-b'],
    serverAllowed: true,
  });
});

test('a user picker in a dialog closes before the dialog and restores focus', async () => {
  render(
    <Dialog.Root>
      <Dialog.Trigger>Open dialog</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Content>
          <Dialog.Title>Choose a user</Dialog.Title>
          <SearchPicker
            label="Authorized user"
            query=""
            onQueryChange={() => {}}
            options={[{ key: 'user-1', value: 'User 1' }]}
            onPick={() => {}}
            renderOptions={(option) => <div>{option.value}</div>}
            portal
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>,
  );
  const trigger = screen.getByRole('button', { name: 'Open dialog' });
  fireEvent.click(trigger);
  const input = screen.getByRole('combobox', { name: 'Authorized user' });
  fireEvent.focus(input);
  await screen.findByRole('option', { name: 'User 1' });
  fireEvent.keyDown(input, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('option', { name: 'User 1' })).toBeNull());
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test.each([PrincipalType.GROUP, PrincipalType.USER])(
  'select all and deselect all save only the selected %s direct grants',
  async (type) => {
    const { save } = mountEditor();
    await choosePrincipal(type);
    fireEvent.click(bulkCheckbox());
    expect(toolCheckboxes().every(({ checked }) => checked)).toBe(true);
    expect(
      screen.getByText(
        require('i18next').t('com_ui_agent_mcp_selected_tool_count', { 0: '3 / 3' }),
      ),
    ).toBeTruthy();
    expect(bulkCheckbox().getAttribute('aria-checked')).toBe('true');
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0][0]).toContain('/fixture-server/permissions');
    const principalId = type === PrincipalType.GROUP ? 'default-label' : users[0].id;
    expect(JSON.parse(save.mock.calls[0][1])).toEqual({
      principalType: type,
      principalId,
      serverAllowed: true,
      tools: server.tools.map(({ name }) => ({ name, allowed: true })),
    });
    await waitFor(() => expect(bulkCheckbox().disabled).toBe(false));
    fireEvent.click(bulkCheckbox());
    expect(toolCheckboxes().every(({ checked }) => !checked)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(JSON.parse(save.mock.calls[1][1])).toEqual({
      principalType: type,
      principalId,
      serverAllowed: true,
      tools: server.tools.map(({ name }) => ({ name, allowed: false })),
    });
  },
);

test('individual selections update the mixed state and the bulk checkbox completes the selection', async () => {
  mountEditor();
  await choosePrincipal(PrincipalType.GROUP);
  fireEvent.click(toolCheckboxes()[0]);
  expect(bulkCheckbox().indeterminate).toBe(true);
  expect(bulkCheckbox().getAttribute('aria-checked')).toBe('mixed');
  expect(
    screen.getByText(require('i18next').t('com_ui_agent_mcp_selected_tool_count', { 0: '1 / 3' })),
  ).toBeTruthy();
  fireEvent.click(bulkCheckbox());
  expect(bulkCheckbox().indeterminate).toBe(false);
  expect(toolCheckboxes().every(({ checked }) => checked)).toBe(true);
  fireEvent.click(toolCheckboxes()[1]);
  expect(bulkCheckbox().indeterminate).toBe(true);
  expect(
    screen.getByText(require('i18next').t('com_ui_agent_mcp_selected_tool_count', { 0: '2 / 3' })),
  ).toBeTruthy();
});

test('bulk grants require server access and never enable it automatically', async () => {
  const { save } = mountEditor({ serverAllowed: false, serverEffectiveAllowed: false });
  await choosePrincipal(PrincipalType.GROUP);
  expect(bulkCheckbox().disabled).toBe(true);
  expect(toolCheckboxes().every(({ disabled }) => disabled)).toBe(true);
  const serverGrant = within(screen.getByTestId('mcp-server-permission')).getByRole('checkbox');
  expect(serverGrant.checked).toBe(false);
  fireEvent.click(serverGrant);
  expect(bulkCheckbox().disabled).toBe(false);
  fireEvent.click(bulkCheckbox());
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(serverGrant);
  expect(bulkCheckbox().disabled).toBe(true);
});

test('deselecting direct user grants preserves inherited role access and its server grant', async () => {
  const { save } = mountEditor({
    serverAllowed: false,
    serverEffectiveAllowed: true,
    serverRoleAllowed: true,
    inheritedRole: SystemRoles.USER,
    tools: server.tools.map(({ name }) => ({
      name,
      allowed: true,
      roleAllowed: true,
      effectiveAllowed: true,
    })),
  });
  await choosePrincipal(PrincipalType.USER);
  expect(bulkCheckbox().disabled).toBe(false);
  fireEvent.click(bulkCheckbox());
  expect(toolCheckboxes().every(({ checked }) => !checked)).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(JSON.parse(save.mock.calls[0][1]).serverAllowed).toBe(false);
  expect(JSON.parse(save.mock.calls[0][1]).tools.every(({ allowed }) => !allowed)).toBe(true);
  await waitFor(() => expect(bulkCheckbox().disabled).toBe(false));
  expect(within(screen.getByTestId('mcp-server-permission')).getByRole('checkbox').checked).toBe(
    false,
  );
  for (const { name } of server.tools) {
    const card = within(screen.getByTestId(`mcp-tool-${name}`));
    expect(card.getByText('Authorized')).toBeTruthy();
    expect(
      card.getByText(
        require('i18next').t('com_ui_mcp_source_role', { 0: localize('com_ui_account_role_user') }),
      ),
    ).toBeTruthy();
  }
});

test.each(['empty', 'unavailable'])(
  'there is no bulk grant control for %s tool inventory',
  async (inventory) => {
    mountEditor({ tools: [], discoveryStatus: inventory === 'empty' ? 'ready' : 'unavailable' });
    await chooseLabel();
    fireEvent.click(screen.getByRole('switch', { name: 'Grant to the entire label' }));
    expect(screen.queryByRole('searchbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm grant scope' }));
    await screen.findByTestId('mcp-server-permission');
    expect(screen.queryByRole('checkbox', { name: /^(Select All|Deselect All)$/ })).toBeNull();
  },
);

test('switching labels discards the old tool draft', async () => {
  const { save } = mountEditor();
  await choosePrincipal(PrincipalType.GROUP);
  fireEvent.click(bulkCheckbox());
  await chooseLabel('Monitoring');
  fireEvent.click(screen.getByRole('switch', { name: 'Grant to the entire label' }));
  expect(screen.queryByRole('searchbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm grant scope' }));
  await waitFor(() => expect(toolCheckboxes().every(({ checked }) => !checked)).toBe(true));
  expect(save).not.toHaveBeenCalled();
});

test('search and selection do not modify grants until confirmed', async () => {
  const { save } = mountEditor();
  await chooseLabel();
  const search = screen.getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'nobody' } });
  await screen.findByText(localize('com_ui_agent_access_members_empty'));
  fireEvent.change(search, { target: { value: 'Member B' } });
  const member = await screen.findByRole('checkbox', { name: 'Member B' });
  fireEvent.click(member);
  expect(member.checked).toBe(true);
  fireEvent.click(member);
  expect(member.checked).toBe(false);
  expect(screen.getByRole('button', { name: 'Confirm grant scope' }).disabled).toBe(true);
  expect(save).not.toHaveBeenCalled();
});

test('bulk and individual grants are disabled while the save request is pending', async () => {
  const { save } = mountEditor();
  await choosePrincipal(PrincipalType.GROUP);
  let resolve;
  const pending = new Promise((done) => {
    resolve = done;
  });
  const savedResponse = save.getMockImplementation();
  save.mockImplementationOnce((...args) => pending.then(() => savedResponse(...args)));
  fireEvent.click(bulkCheckbox());
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(bulkCheckbox().disabled).toBe(true);
  expect(toolCheckboxes().every(({ disabled }) => disabled)).toBe(true);
  resolve();
  await waitFor(() => expect(bulkCheckbox().disabled).toBe(false));
});
