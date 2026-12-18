/* global jest */
const React = require('react');
const i18next = require('i18next');
const { I18nextProvider } = require('react-i18next');
const { render, cleanup, screen, fireEvent, act } = require('@testing-library/react');
const { beforeAll, beforeEach, afterEach, test, expect } = require('@jest/globals');
const mockDiscover = jest.fn();
const mockScope = jest.fn();

jest.mock('~/hooks', () => ({
  useLocalize: () => require('react-i18next').useTranslation().t,
}));
jest.mock('~/data-provider', () => ({
  useDiscoverEmbeddingModelsMutation: (scope) => {
    mockScope(scope);
    return { mutateAsync: mockDiscover };
  },
}));

const Dialog = require('../../src/components/Knowledge/EmbeddingProfiles/Dialog').default;
const i18n = i18next.createInstance();
const result = (id = 'text-embedding-fixture') => ({
  models: [{ id, label: id }],
  discoveryType: 'BAILIAN',
});
const translations = {
  com_ui_cancel: '取消',
  com_ui_save: '保存',
  com_ui_model: '模型',
  com_ui_required_field: '此项为必填项',
  com_ui_embedding_base_url: '基础地址',
  com_ui_embedding_interface_type: '接口类型',
  com_ui_embedding_api_key_optional: 'API Key（可选）',
  com_ui_embedding_discover_models: '获取模型',
  com_ui_embedding_discovering_models: '正在获取模型',
  com_ui_embedding_refresh_models: '刷新',
  com_ui_embedding_error_auth: '访问凭据无效，请检查后重试。',
  com_ui_embedding_manual_model: '手动填写模型',
};

beforeAll(async () => {
  await i18n.init({ lng: 'zh', resources: { zh: { translation: translations } } });
  window.matchMedia = () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  });
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
beforeEach(() => {
  jest.useFakeTimers();
  mockDiscover.mockReset().mockResolvedValue(result());
  mockScope.mockClear();
});
afterEach(() => {
  cleanup();
  jest.clearAllTimers();
  jest.useRealTimers();
});

function mount(props = {}) {
  const onSubmit = jest.fn(async () => false);
  const fullProps = { open: true, busy: false, onOpenChange: jest.fn(), onSubmit, ...props };
  const content = (values) =>
    React.createElement(I18nextProvider, { i18n }, React.createElement(Dialog, values));
  const view = render(content(fullProps));
  return {
    ...view,
    onSubmit,
    rerenderDialog: (next) => view.rerender(content({ ...fullProps, ...next })),
  };
}
function connect(key = 'fixture-key') {
  fireEvent.change(document.querySelector('#embedding-base-url'), {
    target: { value: 'https://models.example.test/v1' },
  });
  fireEvent.change(document.querySelector('#embedding-profile-credential'), {
    target: { value: key },
  });
}
async function advance(ms = 800) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    await Promise.resolve();
  });
}
async function choose(id = 'text-embedding-fixture') {
  fireEvent.click(screen.getByRole('combobox', { name: '模型' }));
  await advance(50);
  fireEvent.click(screen.getByRole('option', { name: id }));
  await advance(50);
}

test('loads automatically after credentials settle and only a save without a model shows required feedback', async () => {
  const view = mount();
  await advance();
  expect(mockDiscover).not.toHaveBeenCalled();
  connect();
  await advance(799);
  expect(mockDiscover).not.toHaveBeenCalled();
  await advance(1);
  expect(mockDiscover).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('此项为必填项')).toBeNull();
  expect(screen.queryByText('请选择一个模型后再保存。')).toBeNull();
  expect(screen.getByRole('combobox', { name: '模型' }).textContent).toBe('请选择模型');
  expect(screen.getByRole('status').textContent).toContain('已获取 1 个可选模型');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '保存' })));
  expect(screen.getByRole('alert').textContent).toBe('请选择一个模型后再保存。');
  expect(view.onSubmit).not.toHaveBeenCalled();
  await choose();
  expect(screen.queryByRole('alert')).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '保存' })));
  expect(view.onSubmit).toHaveBeenCalledWith({
    provider: 'OPENAI_COMPATIBLE',
    baseUrl: 'https://models.example.test/v1',
    credential: 'fixture-key',
    model: 'text-embedding-fixture',
  });
});

test('manual fetching cancels the pending auto attempt and refresh preserves the selected model', async () => {
  mount();
  connect();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '获取模型' })));
  await advance(1000);
  expect(mockDiscover).toHaveBeenCalledTimes(1);
  await choose();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '刷新' })));
  expect(mockDiscover).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('combobox', { name: '模型' }).textContent).toBe('text-embedding-fixture');
  expect(screen.queryByRole('alert')).toBeNull();
});

test('ignores an earlier connection response after the credential changes', async () => {
  let finishOld;
  mockDiscover.mockImplementationOnce(() => new Promise((resolve) => (finishOld = resolve)));
  mount();
  connect();
  await advance();
  expect(screen.getByRole('button', { name: '保存' }).disabled).toBe(true);
  fireEvent.change(document.querySelector('#embedding-profile-credential'), {
    target: { value: 'replacement-key' },
  });
  await advance();
  expect(mockDiscover).toHaveBeenCalledTimes(2);
  await act(async () => finishOld(result('stale-model')));
  await choose();
  expect(screen.queryByText('stale-model')).toBeNull();
  expect(screen.getByRole('combobox', { name: '模型' }).textContent).toBe('text-embedding-fixture');
  expect(mockDiscover.mock.calls[1][0].credential).toBe('replacement-key');
});

test('closing and reopening invalidates the previous discovery result', async () => {
  let finishOld;
  mockDiscover.mockImplementationOnce(() => new Promise((resolve) => (finishOld = resolve)));
  const view = mount();
  connect();
  await advance();
  view.rerenderDialog({ open: false });
  view.rerenderDialog({ open: true });
  await act(async () => finishOld(result('stale-model')));
  expect(screen.queryByText('stale-model')).toBeNull();
  expect(document.querySelector('#embedding-base-url').value).toBe('');
  expect(screen.getByRole('combobox', { name: '模型' }).disabled).toBe(true);
});

test('keyless compatible services can fetch manually without premature validation', async () => {
  mount();
  connect('');
  await advance();
  expect(mockDiscover).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '获取模型' })));
  expect(mockDiscover).toHaveBeenCalledWith({
    provider: 'OPENAI_COMPATIBLE',
    baseUrl: 'https://models.example.test/v1',
  });
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a discovery failure offers retry and manual entry without a false required error', async () => {
  mockDiscover.mockRejectedValueOnce({ response: { data: { code: 'AUTH_FAILED' } } });
  const view = mount();
  connect();
  await advance();
  expect(screen.getByRole('alert').textContent).toBe('访问凭据无效，请检查后重试。');
  expect(screen.queryByText('请选择一个模型后再保存。')).toBeNull();
  expect(screen.getByRole('button', { name: '刷新' }).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '手动填写模型' }));
  fireEvent.change(document.querySelector('#embedding-profile-model'), {
    target: { value: 'private-embedding-model' },
  });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '保存' })));
  expect(view.onSubmit.mock.calls[0][0].model).toBe('private-embedding-model');
});

test.each([
  [{}, false],
  [{ shared: true }, true],
  [{ platform: true }, 'platform'],
])(
  'editing uses the existing stored credential through its scoped profile reference (%s)',
  async (scopeProps, expectedScope) => {
    mount({
      ...scopeProps,
      profile: {
        id: 'existing-profile',
        provider: 'OPENAI_COMPATIBLE',
        baseUrl: 'https://models.example.test/v1',
        model: 'retained-model',
        hasCredential: true,
      },
    });
    await advance();
    expect(mockScope).toHaveBeenLastCalledWith(expectedScope);
    expect(mockDiscover).toHaveBeenCalledWith({
      provider: 'OPENAI_COMPATIBLE',
      baseUrl: 'https://models.example.test/v1',
      profileId: 'existing-profile',
    });
    expect(screen.getByRole('combobox', { name: '模型' }).textContent).toBe('retained-model');
    expect(document.querySelector('#embedding-profile-credential')).toBeNull();
  },
);
