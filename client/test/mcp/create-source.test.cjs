/* global jest, test, expect, afterEach, beforeEach */
const React = require('react');
const axios = require('axios');
const { render, screen, fireEvent, waitFor, cleanup } = require('@testing-library/react');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
jest.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jest.mock('@lorehelm/client', () => ({
  ...jest.requireActual('@lorehelm/client'),
  useToastContext: () => ({ showToast() {} }),
}));
const {
  useMCPServerForm,
} = require('../../src/components/SidePanel/MCPBuilder/MCPServerDialog/hooks/useMCPServerForm');
let client;
beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
});
afterEach(() => {
  cleanup();
  client.clear();
  jest.restoreAllMocks();
});
function Fixture() {
  const form = useMCPServerForm({});
  return (
    <>
      <button
        onClick={() => {
          form.methods.setValue('serverName', 'my-service');
          form.methods.setValue('title', 'My service');
          form.methods.setValue('url', 'https://approved.example/mcp');
          form.onSubmit();
        }}
      >
        Create
      </button>
    </>
  );
}
function mount() {
  return render(
    <QueryClientProvider client={client}>
      <Fixture />
    </QueryClientProvider>,
  );
}
function observeCreate() {
  return jest.spyOn(axios, 'post').mockImplementation(async (_url, body) => ({
    data: { serverName: JSON.parse(body).serverName, configVersion: 0 },
  }));
}
test('creating a service leaves ownership to the server', async () => {
  const request = observeCreate();
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  const payload = JSON.parse(request.mock.calls[0][1]);
  expect(payload).toMatchObject({ serverName: 'my-service', config: { title: 'My service' } });
  expect(payload).not.toHaveProperty('sourceType');
});
