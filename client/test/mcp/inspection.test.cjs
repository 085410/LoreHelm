/* global jest */
const React = require('react');
const { test, expect, afterEach } = require('@jest/globals');
const { render, screen, fireEvent, waitFor, cleanup } = require('@testing-library/react');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { QueryKeys } = require('@lorehelm/data-provider');
const axios = require('axios');
require('i18next')
  .use(require('react-i18next').initReactI18next)
  .init({
    lng: 'en',
    initImmediate: false,
    resources: { en: { translation: require('../../src/locales/en/translation.json') } },
  });
jest.mock('~/hooks', () => ({
  useLocalize: () => (key, options) =>
    options?.defaultValue ?? require('../../src/locales/en/translation.json')[key],
}));
jest.mock('~/utils', () => ({ cn: jest.requireActual('../../src/utils/cn').default }));
window.matchMedia = (media) => ({
  matches: false,
  media,
  addEventListener() {},
  removeEventListener() {},
});
const Inspection = require('../../src/components/MCP/Center/Inspection').default;
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});
const server = {
  id: 'tenant-server-id',
  serverName: 'hubei',
  displayName: '湖北大气 MCP',
  sourceType: 'TENANT_MANAGED',
  inspectionStatus: 'SUCCESS',
  healthStatus: 'AVAILABLE',
  healthCheckedAt: '2026-10-10T10:00:00Z',
};
test('tenant connection check displays complete tools, prevents repeat clicks and refreshes dependency views', async () => {
  let resolve;
  const response = new Promise((done) => {
    resolve = done;
  });
  const transport = jest.spyOn(axios, 'post').mockImplementation(() => response);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  render(
    <QueryClientProvider client={client}>
      <Inspection server={server} />
    </QueryClientProvider>,
  );
  expect(screen.getByText(/每 24 小时自动巡检/)).toBeTruthy();
  const button = screen.getByRole('button', { name: '连接检测' });
  fireEvent.click(button);
  await waitFor(() => expect(button.disabled).toBe(true));
  expect(transport.mock.calls[0][0]).toContain('/servers/tenant-server-id/test-connection');
  resolve({
    data: {
      source: 'MCP_SERVER',
      success: true,
      latencyMs: 25,
      transport: 'sse',
      networkPolicy: { allowed: true },
      endpoint: { reachable: true, url: 'http://fixture/sse' },
      authentication: { type: 'none', configured: false, accepted: null },
      initialization: { success: true },
      redirect: { encountered: false },
      toolDiscovery: {
        success: true,
        count: 13,
        tools: [{ name: 'query_air_quality', description: 'Fresh complete inventory' }],
      },
    },
  });
  await waitFor(() => expect(screen.getByText('query_air_quality')).toBeTruthy());
  expect(screen.getByText('Organization configured')).toBeTruthy();
  expect(transport).toHaveBeenCalledTimes(1);
  expect(invalidate).toHaveBeenCalledWith([QueryKeys.assistantOverview]);
  expect(invalidate).toHaveBeenCalledWith([QueryKeys.businessSkillCapabilityMappings]);
  client.clear();
});
test('user credentials are explicitly marked for manual verification', () => {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <Inspection
        server={{ ...server, healthCheckedAt: undefined, inspectionStatus: 'MANUAL_REQUIRED' }}
      />
    </QueryClientProvider>,
  );
  expect(screen.getByText('需用户认证，请手动核验连接')).toBeTruthy();
  expect(screen.queryByText(/连接异常/)).toBeNull();
  client.clear();
});
test('a failed check shows a friendly message in the dialog and permits a manual retry', async () => {
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('Inspection already running'));
  const client = new QueryClient({ logger: { log() {}, warn() {}, error() {} } });
  render(
    <QueryClientProvider client={client}>
      <Inspection server={server} />
    </QueryClientProvider>,
  );
  const button = screen.getByRole('button', { name: '连接检测' });
  fireEvent.click(button);
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toContain('暂时没能完成检测，请稍后重试。'),
  );
  expect(button.disabled).toBe(false);
  expect(screen.getByRole('dialog')).toBeTruthy();
  client.clear();
});
