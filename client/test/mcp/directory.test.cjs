/* global jest,test,expect,beforeEach,afterEach */
const React = require('react');
const axios = require('axios');
const { render, cleanup, screen, fireEvent, waitFor } = require('@testing-library/react');
const { MemoryRouter } = require('react-router-dom');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const i18n = require('i18next');
i18n.use(require('react-i18next').initReactI18next).init({
  lng: 'en',
  initImmediate: false,
  resources: { en: { translation: require('../../src/locales/en/translation.json') } },
  interpolation: { escapeValue: false },
});
jest.mock('~/hooks', () => ({
  useLocalize: () => (key, options) => require('i18next').t(key, options),
  useHasAccess: () => true,
}));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'a', tenantId: 'fixture' } }),
}));
jest.mock('~/hooks/MCP/useMCPStateEvents', () => ({ useMCPStateEvents: () => {} }));
jest.mock('~/data-provider', () => ({
  ...jest.requireActual('../../src/data-provider/MCP/queries'),
}));
jest.mock('~/components/Chat/Menus/OpenSidebar', () => () => null);
jest.mock('~/components/ui/WorkspaceBackground', () => ({ children, ...props }) => (
  <div {...props}>{children}</div>
));
jest.mock('~/utils', () => ({ cn: jest.requireActual('../../src/utils/cn').default }));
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
Element.prototype.scrollIntoView = () => {};
const Directory = require('../../src/components/MCP/Directory').default;
const base = {
  serverId: 'abc',
  serverName: 'internal-key',
  displayName: 'Air quality service',
  description: 'Air data',
  sourceType: 'TENANT_MANAGED',
  serverEnabled: true,
  discoveryStatus: 'ready',
  healthStatus: 'AVAILABLE',
  available: true,
  category: 'OTHER',
  tools: [{ name: 'query_air', description: 'Read air', enabled: true }],
};
let server, client, save, manage, fail;
beforeEach(() => {
  server = JSON.parse(JSON.stringify(base));
  manage = false;
  fail = false;
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/directory')) {
      if (fail) throw Error('revoked');
      return {
        data: {
          servers: [JSON.parse(JSON.stringify(server))],
          management: { organization: manage, catalog: false, networkPolicy: false },
        },
      };
    }
    if (url.endsWith('/enablement'))
      return {
        data: {
          servers: [],
          management: { organization: manage, catalog: false, networkPolicy: false },
        },
      };
    throw Error(url);
  });
  save = jest.spyOn(axios, 'patch').mockImplementation(async (_url, body) => {
    const { category } = JSON.parse(body);
    server.category = category;
    return { data: { serverId: server.serverId, category } };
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
});
function mount() {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <Directory />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

test('directory only searches authorized service metadata and tools, without install or manage actions for users', async () => {
  mount();
  await screen.findByRole('heading', { name: 'Air quality service' });
  expect(screen.queryByRole('button', { name: /Permission Center/ })).toBeNull();
  expect(screen.queryByText(/Install|Download|SkillHub/)).toBeNull();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'query_air' } });
  expect(screen.getByRole('heading', { name: 'Air quality service' })).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'internal-key' } });
  expect(screen.queryByRole('heading', { name: 'Air quality service' })).toBeNull();
  expect(screen.getByText('No services match this category or search.')).toBeTruthy();
});
test('category saves immediately through shared API and survives a fresh mount; ALL is not a selectable stored value', async () => {
  mount();
  await screen.findByRole('heading', { name: 'Air quality service' });
  fireEvent.click(screen.getByRole('button', { name: 'Change category', exact: true }));
  fireEvent.click(screen.getByRole('combobox'));
  expect(screen.queryByRole('option', { name: 'All', exact: true })).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: 'Business data', exact: true }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(server.category).toBe('BUSINESS_DATA');
  cleanup();
  client.clear();
  mount();
  await screen.findByRole('heading', { name: 'Air quality service' });
  fireEvent.click(screen.getByRole('button', { name: 'Other', exact: true }));
  expect(screen.queryByRole('heading', { name: 'Air quality service' })).toBeNull();
});
test('a permission refetch failure removes cached cards and an open tool drawer instead of leaving stale access visible', async () => {
  manage = true;
  mount();
  await screen.findByRole('heading', { name: 'Air quality service' });
  fireEvent.click(screen.getByRole('button', { name: 'View tools', exact: true }));
  expect(screen.getByText('query_air')).toBeTruthy();
  fail = true;
  await client.invalidateQueries(['mcpDirectory']);
  await waitFor(() => expect(screen.queryByText('query_air')).toBeNull());
  expect(screen.queryByTestId('mcp-skill-card')).toBeNull();
  expect(screen.queryByRole('button', { name: 'MCP Center' })).toBeNull();
});

test('management shortcut follows the backend management hint without adding directory management rights', async () => {
  manage = true;
  mount();
  await screen.findByRole('heading', { name: 'Air quality service' });
  expect(screen.getByRole('button', { name: 'MCP Center' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Install|Grant|Enable/ })).toBeNull();
});
