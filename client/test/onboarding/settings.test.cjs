const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');
const React = require('react');
HTMLElement.prototype.scrollIntoView ??= () => {};
const { render, cleanup, screen, fireEvent, waitFor } = require('@testing-library/react');
const translations = require('../../src/locales/en/translation.json');

jestApi.mock('~/hooks', () => ({ useLocalize: () => (key) => translations[key] ?? key }));
jestApi.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
jestApi.mock('@lorehelm/client', () => ({
  ...jestApi.requireActual('../../../packages/client/src/components/Select'),
  Button: (props) => { const { variant, ...rest } = props; return <button {...rest} />; },
  Spinner: () => <span />,
  OGDialog: ({ children }) => <div role="dialog">{children}</div>,
  OGDialogTemplate: ({ title, main, buttons }) => <><h2>{title}</h2>{main}{buttons}</>,
}));
const Settings = require('../../src/components/ModelServices/Settings').default;
afterEach(cleanup);

function mount(settings, onSave = jestApi.fn().mockResolvedValue(undefined)) {
  const onClose = jestApi.fn();
  render(<Settings model="fixture-model" settings={settings} onSave={onSave} onClose={onClose} />);
  return { onSave, onClose };
}

test('loads persisted values and saves one explicit model output parameter', async () => {
  const { onSave, onClose } = mount({ contextWindow: 200000, outputTokenLimit: 32000, outputTokenParameter: 'max_completion_tokens' });
  expect(screen.getByLabelText(translations.com_ui_model_service_context_window).value).toBe('200000');
  expect(screen.getByRole('combobox').textContent).toContain(translations.com_ui_model_service_output_total);
  fireEvent.change(screen.getByLabelText(translations.com_ui_model_service_output_budget), { target: { value: '16000' } });
  fireEvent.click(screen.getByRole('button', { name: translations.com_ui_save }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ contextWindow: 200000, outputTokenLimit: 16000, outputTokenParameter: 'max_completion_tokens' }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
});

test.each(['-1', '0', '1.5', '1e4', '9007199254740992'])('rejects invalid token input %s without saving', async (value) => {
  const { onSave } = mount();
  fireEvent.change(screen.getByLabelText(translations.com_ui_model_service_output_budget), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: translations.com_ui_save }));
  await screen.findByRole('alert');
  expect(onSave).not.toHaveBeenCalled();
});

test('rejects a budget larger than the model capacity', async () => {
  const { onSave } = mount({ maxOutputTokens: 16000, outputTokenLimit: 32000 });
  fireEvent.click(screen.getByRole('button', { name: translations.com_ui_save }));
  await screen.findByRole('alert');
  expect(onSave).not.toHaveBeenCalled();
});

test('clearing overrides requires save and submits an empty override', async () => {
  const { onSave } = mount({ contextWindow: 200000, outputTokenLimit: 32000 });
  fireEvent.click(screen.getByRole('button', { name: translations.com_ui_model_service_settings_reset }));
  expect(onSave).not.toHaveBeenCalled();
  expect(screen.getByLabelText(translations.com_ui_model_service_context_window).value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: translations.com_ui_save }));
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({}));
});

test('cancel does not save, and server failure preserves the editable draft', async () => {
  const onSave = jestApi.fn().mockRejectedValue(new Error('fixture'));
  const { onClose } = mount({ outputTokenLimit: 32000 }, onSave);
  fireEvent.click(screen.getByRole('button', { name: translations.com_ui_save }));
  await screen.findByRole('alert');
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByLabelText(translations.com_ui_model_service_output_budget).value).toBe('32000');
  fireEvent.click(screen.getByRole('button', { name: translations.com_ui_cancel }));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onSave).toHaveBeenCalledTimes(1);
});
