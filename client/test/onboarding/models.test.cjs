const { jest: jestApi, afterEach, test, expect } = require('@jest/globals');
const React = require('react');
const axios = require('axios');
const { render, cleanup, screen, fireEvent, waitFor, act } = require('@testing-library/react');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { MemoryRouter, Routes, Route, useNavigate } = require('react-router-dom');
const { QueryKeys } = require('@lorehelm/data-provider');
const translations = require('../../src/locales/zh-Hans/translation.json');

jestApi.mock('~/hooks', () => ({
  useLocalize: () => (key) => translations[key] ?? key,
}));
jestApi.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
jestApi.mock('~/utils/', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
jestApi.mock('~/svgs', () => ({ Spinner: () => <span /> }));
jestApi.mock('@lorehelm/client', () => ({
  OGDialog: require('../../../packages/client/src/components/OriginalDialog').OGDialog,
  OGDialogTemplate: require('../../../packages/client/src/components/OGDialogTemplate').default,
  Button: require('../../../packages/client/src/components/Button').Button,
  Spinner: () => <span />,
}));
const { ModelAccessProvider, ModelAccessGate } = require('../../src/Providers/ModelAccessContext');
const { useUpdateModelServiceMutation } = require('../../src/data-provider/ModelServices/mutations');

afterEach(() => {
  cleanup();
  jestApi.restoreAllMocks();
});

function mount(path = '/c/new') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Configuration() {
    const navigate = useNavigate();
    const update = useUpdateModelServiceMutation();
    return <>
      <button onClick={() => navigate('/c/new')}>配置页面：进入对话</button>
      <button onClick={() => update.mutate({ providerId: 'alibaba-bailian', data: { enabled: true, enabledModels: ['model-a'] } })}>保存模型配置</button>
    </>;
  }
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ModelAccessProvider>
          <Routes>
            <Route path="/c/:id" element={<><ModelAccessGate><p>对话内容</p></ModelAccessGate><ModelAccessGate><p>历史列表</p></ModelAccessGate></>} />
            <Route path="/model-services" element={<Configuration />} />
          </Routes>
        </ModelAccessProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

test('no models blocks both history and direct chat, requires confirmation and opens configuration', async () => {
  let complete;
  jestApi.spyOn(axios, 'get').mockImplementation(() => new Promise((resolve) => { complete = resolve; }));
  const client = mount();
  try {
    expect(screen.queryByText('对话内容')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(complete).toBeDefined());
    await act(async () => complete({ data: {} }));
    const dialog = await screen.findByRole('dialog');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByText(translations.com_ui_model_setup_message)).toBeTruthy();
    expect(screen.queryByText('对话内容')).toBeNull();
    expect(screen.queryByText('历史列表')).toBeNull();
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' });
    fireEvent.pointerDown(document.body);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: translations.com_ui_confirm }));
    await screen.findByText('配置页面：进入对话');
    expect(screen.queryByRole('dialog')).toBeNull();
  } finally { client.clear(); }
});

test('available models allow entry without prompting for configuration', async () => {
  jestApi.spyOn(axios, 'get').mockResolvedValue({ data: { Provider: ['model-a'] } });
  const client = mount('/model-services');
  try {
    await waitFor(() => expect(client.getQueryData([QueryKeys.models])).toEqual({ Provider: ['model-a'] }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByText('配置页面：进入对话'));
    await screen.findByText('对话内容');
    expect(screen.getByText('历史列表')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  } finally { client.clear(); }
});

test('an unconfigured account can open configuration and is prompted only when entering conversations', async () => {
  jestApi.spyOn(axios, 'get').mockResolvedValue({ data: {} });
  const client = mount('/model-services');
  try {
    await waitFor(() => expect(client.getQueryData([QueryKeys.models])).toEqual({}));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByText('配置页面：进入对话'));
    await screen.findByRole('dialog');
    expect(screen.queryByText('对话内容')).toBeNull();
  } finally { client.clear(); }
});

test('saving configuration refetches available models and unlocks the conversation module', async () => {
  let configured = false;
  jestApi.spyOn(axios, 'get').mockImplementation(async () => ({ data: configured ? { Provider: ['model-a'] } : {} }));
  jestApi.spyOn(axios, 'put').mockImplementation(async () => {
    configured = true;
    return { data: {} };
  });
  const client = mount();
  try {
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: translations.com_ui_confirm }));
    await screen.findByText('配置页面：进入对话');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByText('保存模型配置'));
    await waitFor(() => expect(client.getQueryData([QueryKeys.models])).toEqual({ Provider: ['model-a'] }));
    fireEvent.click(screen.getByText('配置页面：进入对话'));
    await screen.findByText('对话内容');
    expect(screen.getByText('历史列表')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  } finally { client.clear(); }
});

test('a failed model request shows retry instead of claiming there are no configured models', async () => {
  jestApi.spyOn(axios, 'get').mockRejectedValueOnce(new Error('Fixture network failure')).mockResolvedValueOnce({ data: { Provider: ['model-a'] } });
  jestApi.spyOn(console, 'error').mockImplementation(() => {});
  const client = mount();
  try {
    await screen.findAllByText(translations.com_ui_model_access_error);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('对话内容')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: translations.com_ui_retry })[0]);
    await screen.findByText('对话内容');
  } finally { client.clear(); }
});
