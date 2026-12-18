const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');
const React = require('react');
const axios = require('axios');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { FormProvider, useForm } = require('react-hook-form');
const { render, cleanup, screen, fireEvent, waitFor, act } = require('@testing-library/react');
require('i18next')
  .use(require('react-i18next').initReactI18next)
  .init({
    lng: 'en',
    initImmediate: false,
    interpolation: { escapeValue: false },
    resources: { en: { translation: require('../../src/locales/en/translation.json') } },
  });
jestApi.mock('~/hooks', () => ({
  useLocalize: () => (key, options) => require('i18next').t(key, options),
}));
jestApi.mock('~/utils', () => ({ cn: jestApi.requireActual('../../src/utils/cn').default }));
jestApi.mock('~/data-provider', () =>
  jestApi.requireActual('../../src/data-provider/MCPNetworkPolicies/mutations'),
);
jestApi.mock('~/components/MCP/MCPServiceIconField', () => ({
  __esModule: true,
  default: () => null,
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
const CatalogDialog = require('../../src/components/Admin/MCPProducts/CatalogDialog').default;
const ConnectionSection =
  require('../../src/components/SidePanel/MCPBuilder/MCPServerDialog/sections/ConnectionSection').default;
const denied = 'This MCP address is not allowed by the LoreHelm platform network access policy.';
const approved = 'This private address has passed platform network access approval.';
const privateUrl = 'http://10.0.0.42:18002/mcp';
const blockedResponse = { data: { privateEndpoint: true, approved: false } };
let clients = [];

afterEach(() => {
  cleanup();
  clients.forEach((client) => client.clear());
  clients = [];
  jestApi.restoreAllMocks();
});

function TenantForm() {
  const methods = useForm({ defaultValues: { url: '' } });
  return (
    <FormProvider {...methods}>
      <ConnectionSection />
    </FormProvider>
  );
}

function mount(kind = 'platform', props = {}) {
  const submit = jestApi.fn();
  const defaults = { open: true, busy: false, onOpenChange() {}, onSubmit: submit, ...props };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log() {}, warn() {}, error() {} },
  });
  clients.push(client);
  const tree = (overrides = {}) => (
    <QueryClientProvider client={client}>
      {kind === 'platform' ? <CatalogDialog {...defaults} {...overrides} /> : <TenantForm />}
    </QueryClientProvider>
  );
  const view = render(tree());
  return { submit, rerender: (overrides) => view.rerender(tree(overrides)) };
}

function changeUrl(url) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Endpoint URL' }), {
    target: { value: url },
  });
}

test.each(['platform', 'tenant'])(
  '%s form shows the same dynamic warning using its own policy scope',
  async (kind) => {
    const transport = jestApi.spyOn(axios, 'post').mockResolvedValue(blockedResponse);
    const { submit } = mount(kind);
    expect(transport).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
    changeUrl(privateUrl);
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain(denied));
    expect(screen.getByRole('status').className).toContain('text-text-destructive');
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][0]).toContain(
      kind === 'platform'
        ? '/api/admin/mcp-products/catalogs/network-access/check'
        : '/api/mcp/network-access/check',
    );
    expect(JSON.parse(transport.mock.calls[0][1])).toEqual({ url: privateUrl });
    expect(submit).not.toHaveBeenCalled();
  },
);

test('changing the address clears old approval immediately and public addresses have no whitelist hint', async () => {
  const transport = jestApi
    .spyOn(axios, 'post')
    .mockResolvedValueOnce({ data: { privateEndpoint: true, approved: true } })
    .mockResolvedValueOnce({ data: { privateEndpoint: false, approved: false } });
  mount();
  changeUrl(privateUrl);
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe(approved));
  expect(screen.getByRole('status').className).toContain('text-green-600');
  changeUrl('https://8.8.8.8/mcp');
  expect(screen.queryByRole('status')).toBeNull();
  await waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('status')).toBeNull();
});

test('a delayed approval for an old address cannot replace the current rejection', async () => {
  let resolve;
  const pending = new Promise((done) => {
    resolve = done;
  });
  const transport = jestApi
    .spyOn(axios, 'post')
    .mockImplementationOnce(() => pending)
    .mockResolvedValue(blockedResponse);
  mount();
  changeUrl(privateUrl);
  await waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
  changeUrl('http://10.0.0.42:18003/mcp');
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain(denied));
  await act(async () => resolve({ data: { privateEndpoint: true, approved: true } }));
  expect(screen.getByRole('status').textContent).toContain(denied);
  expect(transport).toHaveBeenCalledTimes(2);
});

test('clearing the field or entering an invalid scheme removes the previous hint without another check', async () => {
  const transport = jestApi.spyOn(axios, 'post').mockResolvedValue(blockedResponse);
  mount();
  changeUrl(privateUrl);
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain(denied));
  changeUrl('file:///tmp/mcp');
  expect(screen.queryByRole('status')).toBeNull();
  changeUrl('');
  expect(screen.queryByRole('status')).toBeNull();
  expect(transport).toHaveBeenCalledTimes(1);
});

test('closing the official dialog cancels a pending debounced check', async () => {
  const transport = jestApi.spyOn(axios, 'post').mockResolvedValue(blockedResponse);
  const view = mount();
  changeUrl(privateUrl);
  view.rerender({ open: false });
  view.rerender({ open: true });
  changeUrl('http://10.0.0.42:18003/mcp');
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain(denied));
  expect(transport).toHaveBeenCalledTimes(1);
  expect(JSON.parse(transport.mock.calls[0][1]).url).toBe('http://10.0.0.42:18003/mcp');
});

test('editing an official service checks its existing endpoint and does not submit the form', async () => {
  const transport = jestApi.spyOn(axios, 'post').mockResolvedValue(blockedResponse);
  const { submit } = mount('platform', {
    catalog: { _id: 'catalog', key: 'air', name: 'Air', connectionTemplate: { url: privateUrl } },
  });
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain(denied));
  expect(transport.mock.calls[0][0]).toContain(
    '/api/admin/mcp-products/catalogs/network-access/check',
  );
  expect(submit).not.toHaveBeenCalled();
});
