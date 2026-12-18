const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');
const React = require('react');
const i18next = require('i18next');
const { I18nextProvider } = require('react-i18next');
const { render, cleanup, screen, fireEvent, waitFor } = require('@testing-library/react');
const en = require('../../src/locales/en/translation.json');
const zh = require('../../src/locales/zh-Hans/translation.json');
HTMLElement.prototype.scrollIntoView ??= () => {};
jestApi.mock('~/hooks', () => ({ useLocalize: jestApi.requireActual('../../src/hooks/useLocalize').default }));
jestApi.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
jestApi.mock('../../src/components/ModelServices/Capabilities.css', () => ({}));
jestApi.mock('@lorehelm/client', () => ({
  ...jestApi.requireActual('../../../packages/client/src/components/Select'),
  Button: React.forwardRef(({ variant, size, ...props }, ref) => <button ref={ref} {...props} />),
  Spinner: () => <span />,
  Skeleton: (props) => <span {...props} data-testid="avatar-loading" />,
  TooltipAnchor: React.forwardRef(({ description, tooltipClassName, render = <span />, ...props }, ref) => React.cloneElement(render, { ...props, ref })),
  OGDialog: ({ children, open }) => open ? <div role="dialog">{children}</div> : null,
  OGDialogTemplate: ({ title, main, buttons }) => <><h2>{title}</h2>{main}{buttons}</>,
}));
const Settings = require('../../src/components/ModelServices/Settings').default;
const Picker = require('../../src/components/ModelServices/ModelSelectorDialog').default;
const Capabilities = require('../../src/components/ModelServices/Capabilities').default;
const Avatar = require('../../src/components/ModelServices/Avatar').default;
const { DEFAULT_ENTERPRISE_AGENT_AVATAR } = require('../../src/constants/rateAssets');
afterEach(cleanup);
const metadata = {
  capacities: { contextWindow: { value: 100000, source: 'API' }, maxOutputTokens: { value: 32000, source: 'PROFILE', reference: 'https://example.com/spec' } },
  capabilities: { reasoning: { supported: true, source: 'API' }, tools: { supported: true, source: 'API' }, webSearch: { supported: false, source: 'API' } },
  checkedAt: '2026-10-16T00:00:00.000Z',
};
async function mount(children, language = 'zh-Hans') {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: language, fallbackLng: 'en', resources: { en: { translation: en }, 'zh-Hans': { translation: zh } }, initImmediate: false });
  return render(<I18nextProvider i18n={i18n}>{children}</I18nextProvider>);
}

test('detected values, each source and unknown capacities are visible without persisting automatic values as manual overrides', async () => {
  const save = jestApi.fn().mockResolvedValue(undefined);
  await mount(<Settings model="fixture" metadata={metadata} onSave={save} onClose={() => {}} />);
  const context = screen.getByLabelText(zh.com_ui_model_service_context_window);
  expect(context.value).toBe(''); expect(context.placeholder).toBe('100000');
  expect(screen.getByText('自动识别：100,000 Token · 服务商接口')).toBeTruthy();
  expect(screen.getByText('自动识别：32,000 Token · 已确认的服务商规格')).toBeTruthy();
  expect(screen.getByRole('link', { name: zh.com_ui_model_metadata_reference }).getAttribute('href')).toBe('https://example.com/spec');
  expect(screen.getByText(zh.com_ui_model_capacity_unconfirmed)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(zh.com_ui_model_service_max_input), { target: { value: '90000' } });
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_save }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ maxInputTokens: 90000 }));
});

test('manual restrictions show the effective smaller value; restoring defaults keeps automatic details', async () => {
  await mount(<Settings model="fixture" metadata={metadata} settings={{ maxOutputTokens: 64000 }} onSave={jestApi.fn()} onClose={() => {}} />);
  expect(screen.getByText('当前采用：32,000 Token')).toBeTruthy();
  fireEvent.change(screen.getByLabelText(zh.com_ui_model_service_max_output), { target: { value: '16000' } });
  expect(screen.getByText('当前采用：16,000 Token')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_model_service_settings_reset }));
  expect(screen.getByLabelText(zh.com_ui_model_service_max_output).value).toBe('');
  expect(screen.getByText('自动识别：32,000 Token · 已确认的服务商规格')).toBeTruthy();
});

test('failed refresh retains confirmed details and unsaved input; successful metadata-free refresh clears stale declarations', async () => {
  const refresh = jestApi.fn().mockRejectedValueOnce(new Error('fixture')).mockResolvedValueOnce({ capacities: {}, capabilities: {}, checkedAt: '2026-10-16T01:00:00.000Z' });
  const save = jestApi.fn();
  await mount(<Settings model="fixture" metadata={metadata} onRefresh={refresh} onSave={save} onClose={() => {}} />);
  fireEvent.change(screen.getByLabelText(zh.com_ui_model_service_output_budget), { target: { value: '16000' } });
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_model_metadata_refresh }));
  expect(await screen.findByRole('status')).toBeTruthy();
  expect(screen.getByText('自动识别：100,000 Token · 服务商接口')).toBeTruthy();
  expect(screen.getByLabelText(zh.com_ui_model_service_output_budget).value).toBe('16000');
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_model_metadata_refresh }));
  await waitFor(() => expect(screen.getAllByText(zh.com_ui_model_capacity_unconfirmed)).toHaveLength(3));
  expect(screen.queryByText('自动识别：100,000 Token · 服务商接口')).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByLabelText(zh.com_ui_model_service_output_budget).value).toBe('16000');
  expect(save).not.toHaveBeenCalled();
});

test('only confirmed native capabilities have colored icons, without question marks or application reminders', async () => {
  const view = await mount(<Capabilities metadata={metadata} />);
  const tools = screen.getByRole('img', { name: /工具调用 · 服务商接口/ });
  expect(tools.getAttribute('data-support')).toBe('supported');
  expect(tools.className).toContain('text-amber-700');
  expect(screen.getByRole('img', { name: /思考 · 服务商接口/ }).className).toContain('text-violet-600');
  expect(screen.queryByRole('img', { name: /联网搜索/ })).toBeNull();
  expect(view.container.querySelector('.lucide-circle-help')).toBeNull();
  expect(tools.getAttribute('title')).toBeNull();
  expect(tools.getAttribute('aria-label')).not.toMatch(/权限|LoreHelm|开启/);
  cleanup();
  await mount(<Capabilities />);
  expect(screen.queryByRole('img')).toBeNull();
});

test('capability filters, combined search and bulk selection preserve hidden selections and icons cannot toggle a model', async () => {
  const provider = { providerId: 'custom_fixture', displayName: 'Fixture', discoveredModels: ['capable', 'tool-only', 'unknown'], enabledModels: ['unknown'],
    modelMetadata: { capable: metadata, 'tool-only': { capacities: {}, capabilities: { tools: { supported: true, source: 'API' } } } } };
  function Harness() {
    const [selected, setSelected] = React.useState(['unknown']);
    const [search, setSearch] = React.useState('');
    return <><Picker provider={provider} selectedModels={selected} search={search} saving={false} onSearchChange={setSearch}
      onToggle={(model, checked) => setSelected((current) => checked ? [...current, model] : current.filter((id) => id !== model))}
      onSelectionChange={setSelected} onConfirm={() => {}} onClose={() => {}} />
      <output aria-label="selection">{selected.join(',')}</output></>;
  }
  await mount(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: /^工具调用/ }));
  expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_model_select_visible }));
  expect(screen.getByLabelText('selection').textContent).toBe('unknown,capable,tool-only');
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_model_deselect_visible }));
  expect(screen.getByLabelText('selection').textContent).toBe('unknown');
  const check = screen.getByRole('checkbox', { name: 'capable' });
  fireEvent.click(screen.getAllByRole('img', { name: /工具调用 · 服务商接口/ })[0]);
  expect(check.checked).toBe(false);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'tool-only' } });
  expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_model_select_visible }));
  expect(screen.getByLabelText('selection').textContent).toBe('unknown,tool-only');
});

test('English mode localizes metadata status and capability explanations', async () => {
  await mount(<><Settings model="fixture" metadata={metadata} onSave={jestApi.fn()} onClose={() => {}} /><Capabilities metadata={metadata} /></>, 'en');
  expect(screen.getByText('Detected: 100,000 tokens · Provider API')).toBeTruthy();
  expect(screen.getByRole('img', { name: /Tool calling · Provider API/ })).toBeTruthy();
  expect(screen.queryByText(zh.com_ui_model_capacity_unconfirmed)).toBeNull();
});

test.each([
  [{ providerId: 'deepseek' }, '/assets/deepseek.svg'],
  [{ providerId: 'deepseek', iconURL: 'https://example.com/provider.png' }, 'https://example.com/provider.png'],
  [{ providerId: 'custom_0123456789abcdef01234567' }, DEFAULT_ENTERPRISE_AGENT_AVATAR],
  [{ providerId: 'custom_0123456789abcdef01234567', iconURL: 'javascript:alert(1)' }, DEFAULT_ENTERPRISE_AGENT_AVATAR],
  [{ providerId: 'custom_0123456789abcdef01234567', iconURL: 'https://example.com/icon?token=secret' }, DEFAULT_ENTERPRISE_AGENT_AVATAR],
])('provider avatars use brand/custom images and safe robot fallbacks: %j', (provider, expected) => {
  const view = render(<Avatar {...provider} />);
  expect(view.container.querySelector('img').getAttribute('src')).toBe(expected);
  fireEvent.load(view.container.querySelector('img'));
  expect(screen.queryByTestId('avatar-loading')).toBeNull();
});

test('broken provider avatars recover to the enterprise robot and eventually stop loading if both fail', () => {
  const view = render(<Avatar providerId="deepseek" iconURL="https://example.com/broken.png" />);
  fireEvent.error(view.container.querySelector('img'));
  expect(view.container.querySelector('img').getAttribute('src')).toBe(DEFAULT_ENTERPRISE_AGENT_AVATAR);
  fireEvent.error(view.container.querySelector('img'));
  expect(view.container.querySelector('img')).toBeNull();
  expect(view.container.querySelector('.lucide-bot')).toBeTruthy();
  expect(screen.queryByTestId('avatar-loading')).toBeNull();
});

test('model selection uses the service avatar instead of model artwork or initials and removes the reminder', async () => {
  const provider = { providerId: 'deepseek', displayName: 'DeepSeek', discoveredModels: ['fixture'], enabledModels: ['fixture'],
    discoveredModelIcons: { fixture: 'https://example.com/model.png' }, modelMetadata: { fixture: metadata } };
  const view = await mount(<Picker provider={provider} selectedModels={['fixture']} search="" saving={false} onSearchChange={() => {}} onToggle={() => {}} onConfirm={() => {}} onClose={() => {}} />);
  expect(view.container.querySelector('img').getAttribute('src')).toBe('/assets/deepseek.svg');
  expect(view.container.querySelector('[data-model-icon]')).toBeNull();
  expect(screen.queryByText(zh.com_ui_model_capabilities_notice)).toBeNull();
  expect(screen.queryByRole('button', { name: /^未确认/ })).toBeNull();
  expect(view.container.querySelector('.lucide-circle-help')).toBeNull();
  expect(screen.getByRole('checkbox', { name: 'fixture' }).checked).toBe(true);
});
