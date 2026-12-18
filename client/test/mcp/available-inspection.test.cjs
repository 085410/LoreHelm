/* global jest, test, expect, afterEach, beforeEach */
const React = require('react');
const axios = require('axios');
const { render, screen, fireEvent, waitFor, cleanup } = require('@testing-library/react');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { QueryKeys } = require('@lorehelm/data-provider');
const i18next = require('i18next');
const { I18nextProvider } = require('react-i18next');
const en = require('../../src/locales/en/translation.json');
const zh = require('../../src/locales/zh-Hans/translation.json');
const mockToast = jest.fn();
jest.mock('~/hooks', () => ({
  useLocalize: jest.requireActual('../../src/hooks/useLocalize').default,
}));
jest.mock('@lorehelm/client', () => ({
  ...jest.requireActual('@lorehelm/client'),
  useToastContext: () => ({ showToast: mockToast }),
}));
const AvailableInspection = require('../../src/components/MCP/Center/AvailableInspection').default;
const i18n = i18next.createInstance();
void i18n.init({
  lng: 'zh-Hans',
  fallbackLng: 'en',
  initImmediate: false,
  resources: { en: { translation: en }, 'zh-Hans': { translation: zh } },
  interpolation: { escapeValue: false },
});
let client;
beforeEach(() => {
  mockToast.mockClear();
  client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
    logger: { log() {}, warn() {}, error() {} },
  });
});
afterEach(() => {
  cleanup();
  client.clear();
  jest.restoreAllMocks();
});
const mount = () =>
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <AvailableInspection serverId="private/service" name="My service" />
      </QueryClientProvider>
    </I18nextProvider>,
  );

test('available service test requests an authorized summary and prevents duplicate checks', async () => {
  let finish;
  const transport = jest.spyOn(axios, 'post').mockImplementation(
    () => new Promise((resolve) => { finish = resolve; }),
  );
  const invalidate = jest.spyOn(client, 'invalidateQueries');
  mount();
  const button = screen.getByRole('button', { name: 'My service 连接检测' });
  fireEvent.click(button);
  await waitFor(() => expect(button.disabled).toBe(true));
  fireEvent.click(button);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(transport.mock.calls[0][0]).toContain('/private%2Fservice/test-connection?summary=true');
  finish({ data: { success: true, latencyMs: 23, toolDiscovery: { success: true, count: 2 } } });
  await waitFor(() => expect(button.disabled).toBe(false));
  expect(mockToast).toHaveBeenCalledWith({
    status: 'success',
    message: 'My service · 连接正常 · 2 个可用工具 · 23 毫秒',
  });
  expect(invalidate).toHaveBeenCalledWith([QueryKeys.mcpEnablement]);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('failed summary and request errors remain retryable without exposing diagnostic details', async () => {
  const transport = jest.spyOn(axios, 'post')
    .mockResolvedValueOnce({ data: {
      success: false, latencyMs: 15, toolDiscovery: { success: false, count: 0 },
      error: { code: 'HTTP_401', message: 'private credential details' },
    } })
    .mockRejectedValueOnce(new Error('private internal endpoint'));
  mount();
  const button = screen.getByRole('button', { name: 'My service 连接检测' });
  fireEvent.click(button);
  await waitFor(() => expect(mockToast).toHaveBeenCalledWith({
    status: 'error', message: 'My service · 连接检测失败，请重试或联系服务创建者。',
  }));
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  await waitFor(() => expect(mockToast).toHaveBeenCalledWith({
    status: 'error', message: '连接检测未能完成，请稍后重试。',
  }));
  expect(transport).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(mockToast.mock.calls)).not.toContain('private credential');
  expect(JSON.stringify(mockToast.mock.calls)).not.toContain('private internal');
});
