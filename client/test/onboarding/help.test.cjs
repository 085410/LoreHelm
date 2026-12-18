const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');
const React = require('react');
const i18next = require('i18next');
const { I18nextProvider } = require('react-i18next');
const { render, cleanup, screen, fireEvent, waitFor, act } = require('@testing-library/react');
const en = require('../../src/locales/en/translation.json');
const zh = require('../../src/locales/zh-Hans/translation.json');
HTMLElement.prototype.scrollIntoView ??= () => {};

jestApi.mock('~/hooks', () => ({
  useLocalize: jestApi.requireActual('../../src/hooks/useLocalize').default,
}));
jestApi.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
jestApi.mock('@lorehelm/client', () => {
  const dialog = jestApi.requireActual('../../../packages/client/src/components/OriginalDialog');
  return {
    ...dialog,
    ...jestApi.requireActual('../../../packages/client/src/components/Select'),
    Button: React.forwardRef(({ variant, ...props }, ref) => <button ref={ref} {...props} />),
    Spinner: () => <span />,
    OGDialogTemplate: ({ title, description, main, buttons }) => (
      <dialog.OGDialogContent showCloseButton={false}>
        <dialog.OGDialogTitle>{title}</dialog.OGDialogTitle>
        <dialog.OGDialogDescription>{description}</dialog.OGDialogDescription>
        {main}{buttons}
      </dialog.OGDialogContent>
    ),
  };
});
const Settings = require('../../src/components/ModelServices/Settings').default;
afterEach(cleanup);

async function mount(language = 'zh-Hans') {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: language, fallbackLng: 'en', resources: { en: { translation: en }, 'zh-Hans': { translation: zh } }, initImmediate: false });
  const onSave = jestApi.fn();
  const onClose = jestApi.fn();
  render(<I18nextProvider i18n={i18n}><Settings model="fixture-model" onSave={onSave} onClose={onClose} /></I18nextProvider>);
  return { i18n, onSave, onClose };
}

test.each([
  ['context_window', 'context'],
  ['max_input', 'input'],
  ['max_output', 'output'],
  ['output_budget', 'budget'],
  ['output_parameter', 'parameter'],
])('opens the explanation for %s without submitting or changing the draft', async (labelKey, topic) => {
  const { onSave, onClose } = await mount();
  const budget = screen.getByLabelText(zh.com_ui_model_service_output_budget);
  fireEvent.change(budget, { target: { value: '16000' } });
  const label = zh[`com_ui_model_service_${labelKey}`];
  const trigger = screen.getByRole('button', { name: `了解${label}` });
  fireEvent.click(trigger);
  const help = screen.getByRole('dialog', { name: label });
  expect(help.style.zIndex).toBe('200');
  expect(screen.getByText(zh[`com_ui_model_service_help_${topic}_meaning`])).toBeTruthy();
  expect(screen.getByText(zh[`com_ui_model_service_help_${topic}_filling`])).toBeTruthy();
  expect(screen.getByText(zh[`com_ui_model_service_help_${topic}_example`])).toBeTruthy();
  expect(screen.getByRole('heading', { name: zh.com_ui_model_service_help_example })).toBeTruthy();
  expect(screen.getByText(zh.com_ui_model_service_help_tokens)).toBeTruthy();
  expect(onSave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: zh.com_ui_close }));
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(screen.getByLabelText(zh.com_ui_model_service_output_budget).value).toBe('16000');
  expect(onSave).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

test('Escape closes only the nested help and returns keyboard focus to the question mark', async () => {
  const { onClose } = await mount();
  const trigger = screen.getByRole('button', { name: `了解${zh.com_ui_model_service_max_input}` });
  fireEvent.click(trigger);
  fireEvent.keyDown(screen.getByRole('dialog', { name: zh.com_ui_model_service_max_input }), { key: 'Escape' });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(screen.getByRole('dialog', { name: '模型能力与参数设置' })).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
});

test('an open explanation follows language changes without losing unsaved settings', async () => {
  const { i18n, onSave } = await mount();
  fireEvent.change(screen.getByLabelText(zh.com_ui_model_service_context_window), { target: { value: '100000' } });
  fireEvent.click(screen.getByRole('button', { name: `了解${zh.com_ui_model_service_output_budget}` }));
  await act(async () => i18n.changeLanguage('en'));
  expect(screen.getByRole('dialog', { name: en.com_ui_model_service_output_budget })).toBeTruthy();
  expect(screen.getByText(en.com_ui_model_service_help_budget_meaning)).toBeTruthy();
  expect(screen.queryByText(zh.com_ui_model_service_help_budget_meaning)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: en.com_ui_close }));
  expect(screen.getByLabelText(en.com_ui_model_service_context_window).value).toBe('100000');
  expect(onSave).not.toHaveBeenCalled();
});
