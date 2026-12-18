const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');
const React = require('react');
HTMLElement.prototype.scrollIntoView ??= () => {};
const i18next = require('i18next');
const { I18nextProvider } = require('react-i18next');
const { render, cleanup, screen, fireEvent, act } = require('@testing-library/react');
const en = require('../../src/locales/en/translation.json');
const zh = require('../../src/locales/zh-Hans/translation.json');

jestApi.mock('~/hooks', () => ({
  useLocalize: jestApi.requireActual('../../src/hooks/useLocalize').default,
}));
jestApi.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
jestApi.mock('@lorehelm/client', () => ({
  ...jestApi.requireActual('../../../packages/client/src/components/Select'),
  Button: ({ variant, ...props }) => <button {...props} />,
  Spinner: () => <span />,
  OGDialog: ({ children }) => <div role="dialog">{children}</div>,
  OGDialogTemplate: ({ title, main, buttons }) => <><h2>{title}</h2>{main}{buttons}</>,
}));
const Settings = require('../../src/components/ModelServices/Settings').default;
afterEach(cleanup);

test('Chinese mode localizes the complete settings dialog and English switching preserves its draft', async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: 'zh-Hans', fallbackLng: 'en', resources: { en: { translation: en }, 'zh-Hans': { translation: zh } }, initImmediate: false });
  const onSave = jestApi.fn();
  render(<I18nextProvider i18n={i18n}><Settings model="fixture-model" onSave={onSave} onClose={() => {}} /></I18nextProvider>);
  expect(screen.getByRole('heading', { name: '模型能力与参数设置' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '恢复默认' })).toBeTruthy();
  expect(screen.getAllByPlaceholderText('沿用默认设置')).toHaveLength(4);
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
  expect(await screen.findByRole('option', { name: '自动 · 使用 SDK 默认参数' })).toBeTruthy();
  expect(screen.getByRole('option', { name: '回答长度上限 · max_tokens' })).toBeTruthy();
  expect(screen.getByRole('option', { name: '回答与思考总长度上限 · max_completion_tokens' })).toBeTruthy();
  fireEvent.click(screen.getByRole('option', { name: '自动 · 使用 SDK 默认参数' }));
  expect(screen.queryByText(zh.com_ui_model_service_settings_help)).toBeNull();
  expect(screen.getByText(zh.com_ui_model_service_settings_limits_help)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('默认输出预算（Token）'), { target: { value: '-1' } });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(screen.getByRole('alert').textContent).toBe(zh.com_ui_model_service_settings_invalid);
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('默认输出预算（Token）'), { target: { value: '32000' } });
  await act(async () => i18n.changeLanguage('en'));
  expect(screen.getByRole('heading', { name: 'Model capabilities and settings' })).toBeTruthy();
  expect(screen.getByLabelText('Default output budget (tokens)').value).toBe('32000');
  expect(screen.getByRole('button', { name: 'Clear overrides' })).toBeTruthy();
});
