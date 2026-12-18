const React = require('react');
HTMLElement.prototype.scrollIntoView ??= () => {};
const { render, screen, fireEvent, waitFor, cleanup } = require('@testing-library/react');
const translations = require('../../src/locales/en/translation.json');
jest.mock('~/hooks', () => ({ useLocalize: () => key => require('../../src/locales/en/translation.json')[key] ?? key }));
jest.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
jest.mock('@lorehelm/client', () => ({
  ...jest.requireActual('../../../packages/client/src/components/Select'),
  Button: ({ variant, ...props }) => <button {...props} />,
  Spinner: () => <span />,
  OGDialog: ({ children }) => <div role="dialog">{children}</div>,
  OGDialogTemplate: ({ title, main, buttons }) => <><h2>{title}</h2>{main}{buttons}</>,
}));
const Settings = require('../../src/components/ModelServices/Settings').default;
afterEach(cleanup);
test.each([true, false, undefined])('native default switch respects confirmed support (%s) and saves only explicit configuration', async (supported) => {
  const save = jest.fn().mockResolvedValue(undefined);
  render(<Settings model="fixture" onClose={() => {}} onSave={save}
    metadata={{ capacities: {}, capabilities: supported === undefined ? {} : { webSearch: { supported, source: 'API' } } }}
    capabilities={{ tools: true, nativeSearch: supported ? 'zhipu' : undefined, defaultWebSearch: false }} />);
  const toggle = screen.getByRole('switch', { name: translations.com_ui_native_search_default });
  expect(toggle.disabled).toBe(supported !== true);
  if (supported) {
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: translations.com_ui_save }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ nativeWebSearch: true }));
  }
});
test('custom compatible services can select their documented protocol without treating it as a capability declaration', async () => {
  const save = jest.fn().mockResolvedValue(undefined);
  render(<Settings model="fixture" onClose={() => {}} onSave={save}
    metadata={{ capacities: {}, capabilities: { webSearch: { supported: true, source: 'API' } } }} />);
  const toggle = screen.getByRole('switch');
  expect(toggle.disabled).toBe(true);
  const protocol = screen.getByLabelText(translations.com_ui_native_search_protocol);
  fireEvent.keyDown(protocol, { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: translations.com_ui_native_protocol_responses }));
  await waitFor(() => expect(toggle.disabled).toBe(false));
  fireEvent.click(toggle);
  fireEvent.click(screen.getByRole('button', { name: translations.com_ui_save }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ nativeWebSearch: true, nativeSearchProtocol: 'responses' }));
});
