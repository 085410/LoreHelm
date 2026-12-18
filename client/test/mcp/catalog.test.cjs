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
  Skeleton: (props) => <span {...props} />,
  TooltipAnchor: React.forwardRef(({ description, tooltipClassName, render = <span />, ...props }, ref) => React.cloneElement(render, { ...props, ref })),
  OGDialog: ({ children, open }) => open ? <div role="dialog">{children}</div> : null,
  OGDialogTemplate: ({ title, main, buttons }) => <><h2>{title}</h2>{main}{buttons}</>,
}));
const Settings = require('../../src/components/ModelServices/Settings').default;
const Capabilities = require('../../src/components/ModelServices/Capabilities').default;
const Picker = require('../../src/components/ModelServices/ModelSelectorDialog').default;
afterEach(cleanup);

async function mount(element, language = 'zh-Hans') {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: language, fallbackLng: 'en', resources: { en: { translation: en }, 'zh-Hans': { translation: zh } }, interpolation: { escapeValue: false }, initImmediate: false });
  const Wrapper = ({ children }) => <I18nextProvider i18n={i18n}>{children}</I18nextProvider>;
  return render(element, { wrapper: Wrapper });
}
function expand() {
  fireEvent.click(screen.getByText('模型能力与接口'));
}
async function choose(label, option) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: label }), { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: option, exact: true }));
}

test.each([
  ['API', '服务商接口'], ['PROFILE', '已确认的服务商规格'], ['CATALOG', '模型资料目录'], ['USER', '手动确认'],
])('capability badges distinguish source %s without claiming a tested or enabled feature', async (source, label) => {
  const view = await mount(<Capabilities metadata={{ capacities: {}, capabilities: { tools: { supported: true, source }, reasoning: { supported: true, source }, vision: { supported: false, source } } }} />);
  const tool = screen.getByRole('img', { name: `工具调用 · ${label}` });
  expect(tool.className).toContain('text-amber-700');
  expect(screen.getByRole('img', { name: `思考 · ${label}` }).className).toContain('text-violet-600');
  expect(screen.queryByRole('img', { name: /图片/ })).toBeNull();
  expect(tool.getAttribute('aria-label')).not.toMatch(/已实测|已开启/);
  expect(view.container.querySelector('.lucide-circle-help')).toBeNull();
});

test('manual capability confirmation, endpoint identity, protocol and replay save without enabling features or changing the request model ID', async () => {
  const save = jestApi.fn().mockResolvedValue(undefined);
  await mount(<Settings model="ep-202610220000-fixture" onSave={save} onClose={() => {}} />);
  expand();
  expect(screen.getAllByText('自动：未确认')).toHaveLength(8);
  await choose('工具调用', '支持');
  await choose('思考', '支持');
  await choose('图片输入', '不支持');
  fireEvent.change(screen.getByLabelText('实际模型型号'), { target: { value: '  deepseek-v4-flash  ' } });
  await choose('模型请求接口', 'OpenAI Responses');
  await choose('工具对话的思考内容回传', '回传已收到的思考内容');
  expect(screen.getByText('ep-202610220000-fixture')).toBeTruthy();
  expect(screen.getByRole('switch', { name: zh.com_ui_native_search_default }).getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_save }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({
    capabilityOverrides: { tools: true, reasoning: true, vision: false },
    modelIdentity: 'deepseek-v4-flash', requestProtocol: 'responses', reasoningReplay: 'enabled',
  }));
});

test.each(['API', 'PROFILE'])('explicit %s unsupported declarations cannot be promoted to supported', async (source) => {
  await mount(<Settings model="fixture" settings={{ capabilityOverrides: { tools: false } }} metadata={{ capacities: {}, capabilities: { tools: { supported: false, source } } }} onSave={jestApi.fn()} onClose={() => {}} />);
  expand();
  expect(screen.getByText('服务商已明确不支持，手动确认不能覆盖此限制。')).toBeTruthy();
  await choose('工具调用', '自动识别');
  fireEvent.keyDown(screen.getByRole('combobox', { name: '工具调用' }), { key: 'ArrowDown' });
  expect((await screen.findByRole('option', { name: '支持', exact: true })).getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('option', { name: '不支持', exact: true }).getAttribute('aria-disabled')).not.toBe('true');
});

test('catalog negatives may be corrected manually, and auto removes only the selected override', async () => {
  const save = jestApi.fn().mockResolvedValue(undefined);
  await mount(<Settings model="fixture" settings={{ capabilityOverrides: { reasoning: false, tools: false } }} metadata={{ capacities: {}, capabilities: { tools: { supported: false, source: 'CATALOG' } } }} onSave={save} onClose={() => {}} />);
  expand();
  await choose('工具调用', '支持');
  await choose('思考', '自动识别');
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_save }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ capabilityOverrides: { tools: true } }));
});

test('refresh and equivalent server settings preserve unsaved capability, identity and protocol drafts', async () => {
  const save = jestApi.fn().mockResolvedValue(undefined);
  const settings = { outputTokenLimit: 8000 };
  const refresh = jestApi.fn().mockResolvedValue({ capacities: {}, capabilities: { reasoning: { supported: true, source: 'CATALOG' } } });
  const props = { model: 'ep-fixture', settings, onRefresh: refresh, onSave: save, onClose: () => {} };
  const view = await mount(<Settings {...props} />);
  expand();
  await choose('工具调用', '支持');
  await choose('模型请求接口', 'Anthropic Messages');
  fireEvent.change(screen.getByLabelText('实际模型型号'), { target: { value: 'glm-4.6' } });
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_model_metadata_refresh }));
  await screen.findByText('资料：支持 · 模型资料目录');
  view.rerender(<Settings {...props} settings={{ ...settings }} />);
  expect(screen.getByRole('combobox', { name: '工具调用' }).textContent).toContain('支持');
  expect(screen.getByLabelText('实际模型型号').value).toBe('glm-4.6');
  expect(screen.getByRole('combobox', { name: '模型请求接口' }).textContent).toContain('Anthropic Messages');
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_save }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ outputTokenLimit: 8000, capabilityOverrides: { tools: true }, modelIdentity: 'glm-4.6', requestProtocol: 'anthropic' }));
});

test('restoring defaults clears manual capabilities and protocol while retaining sourced metadata', async () => {
  const save = jestApi.fn().mockResolvedValue(undefined);
  await mount(<Settings model="fixture" settings={{ capabilityOverrides: { tools: true }, modelIdentity: 'glm-4.6', requestProtocol: 'anthropic', reasoningReplay: 'enabled' }} metadata={{ capacities: {}, capabilities: { reasoning: { supported: true, source: 'CATALOG' } } }} onSave={save} onClose={() => {}} />);
  expand();
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_model_service_settings_reset }));
  expect(screen.getByLabelText('实际模型型号').value).toBe('');
  expect(screen.getByRole('combobox', { name: '工具调用' }).textContent).toContain('自动识别');
  expect(screen.getByText('资料：支持 · 模型资料目录')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_save }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({}));
});

test('declared protocol selection matches backend preference and unsupported native Gemini remains unavailable', async () => {
  await mount(<Settings model="fixture" metadata={{ capacities: {}, capabilities: {}, protocols: { supported: ['anthropic', 'responses', 'gemini'], source: 'API' } }} onSave={jestApi.fn()} onClose={() => {}} />);
  expand();
  expect(screen.getByText('当前采用：OpenAI Responses')).toBeTruthy();
  expect(screen.getByText('声明支持：Anthropic Messages / OpenAI Responses / Google Gemini · 服务商接口')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toBe('原生协议暂未接通，可使用 OpenAI 兼容端点。');
  fireEvent.keyDown(screen.getByRole('combobox', { name: '模型请求接口' }), { key: 'ArrowDown' });
  expect((await screen.findByRole('option', { name: 'Google Gemini' })).getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('option', { name: 'OpenAI Chat Completions' }).getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('option', { name: 'OpenAI Responses' }).getAttribute('aria-disabled')).not.toBe('true');
});

test('picker counts sourced capabilities independently for prefixed IDs and distinct variants', async () => {
  const provider = { providerId: 'custom_catalog_fixture', displayName: 'Catalog fixture', discoveredModels: ['openai/gpt-5.6-luna', 'qwen/qwen3.8-flash', 'DeepSeek-R1-0528-Qwen3-8B'], enabledModels: [], modelMetadata: {
    'openai/gpt-5.6-luna': { capacities: {}, capabilities: { tools: { supported: true, source: 'API' }, reasoning: { supported: true, source: 'CATALOG' } } },
    'qwen/qwen3.8-flash': { capacities: {}, capabilities: { tools: { supported: true, source: 'USER' } } },
    'DeepSeek-R1-0528-Qwen3-8B': { capacities: {}, capabilities: { reasoning: { supported: true, source: 'CATALOG' }, tools: { supported: false, source: 'CATALOG' } } },
  } };
  await mount(<Picker provider={provider} selectedModels={[]} search="" saving={false} onSearchChange={() => {}} onToggle={() => {}} onConfirm={() => {}} onClose={() => {}} />);
  expect(screen.getByRole('button', { name: /^工具调用/ }).textContent).toContain('2');
  fireEvent.click(screen.getByRole('button', { name: /^工具调用/ }));
  expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  expect(screen.queryByText('DeepSeek-R1-0528-Qwen3-8B')).toBeNull();
  expect(screen.getByRole('img', { name: '工具调用 · 手动确认' })).toBeTruthy();
});

test('manual search capability does not enable native search, and an explicit unsupported choice turns an existing default off', async () => {
  const save = jestApi.fn().mockResolvedValue(undefined);
  await mount(<Settings model="fixture" settings={{ nativeWebSearch: true }} metadata={{ capacities: {}, capabilities: { webSearch: { supported: true, source: 'CATALOG' } } }} capabilities={{ nativeSearch: 'responses', defaultWebSearch: true }} onSave={save} onClose={() => {}} />);
  expand();
  await choose('联网搜索', '不支持');
  const toggle = screen.getByRole('switch', { name: zh.com_ui_native_search_default });
  expect(toggle.disabled).toBe(true);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  await choose('联网搜索', '支持');
  expect(toggle.disabled).toBe(false);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_save }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ nativeWebSearch: false, capabilityOverrides: { webSearch: true } }));
});

test('new configuration text localizes in English and catalog references remain reviewable', async () => {
  await mount(<Settings model="fixture" metadata={{ capacities: {}, capabilities: { tools: { supported: true, source: 'CATALOG', reference: 'https://example.com/model-source' } } }} onSave={jestApi.fn()} onClose={() => {}} />, 'en');
  fireEvent.click(screen.getByText(en.com_ui_model_compatibility));
  expect(screen.getByRole('combobox', { name: en.com_ui_model_request_protocol })).toBeTruthy();
  expect(screen.getByRole('combobox', { name: en.com_ui_model_reasoning_replay })).toBeTruthy();
  expect(screen.getByRole('link', { name: en.com_ui_model_metadata_reference }).getAttribute('href')).toBe('https://example.com/model-source');
  expect(screen.queryByText('模型能力与接口')).toBeNull();
});

test.each([
  [{ supported: ['responses', 'anthropic'], source: 'API' }, 'OpenAI Responses'],
  [undefined, 'OpenAI Chat Completions'],
])('returning a saved manual protocol to automatic reflects current declarations rather than the previous runtime value', async (protocols, expected) => {
  await mount(<Settings model="fixture" settings={{ requestProtocol: 'anthropic' }} metadata={{ capacities: {}, capabilities: {}, ...(protocols ? { protocols } : {}) }} capabilities={{ requestProtocol: 'anthropic', defaultWebSearch: false }} onSave={jestApi.fn()} onClose={() => {}} />);
  expand();
  expect(screen.getByText('当前采用：Anthropic Messages')).toBeTruthy();
  await choose('模型请求接口', '自动选择');
  expect(screen.getByText(`当前采用：${expected}`)).toBeTruthy();
  await choose('模型请求接口', 'Anthropic Messages');
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_model_service_settings_reset }));
  expect(screen.getByText(`当前采用：${expected}`)).toBeTruthy();
});
