const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');
const React = require('react');
HTMLElement.prototype.scrollIntoView ??= () => {};
const { render, cleanup, screen, fireEvent, waitFor } = require('@testing-library/react');
const translations = require('../../src/locales/en/translation.json');
const provider = {
  providerId: 'custom_0123456789abcdef01234567', providerType: 'openai_compatible',
  displayName: 'Fixture service', enabled: true, baseURL: 'https://example.com/v1', apiKeyConfigured: true,
  connectionStatus: 'connected', discoveredModels: ['fixture-model'], enabledModels: ['fixture-model'],
  modelSettings: { 'fixture-model': { outputTokenLimit: 32000 } },
};
const update = jestApi.fn().mockResolvedValue(provider);
jestApi.mock('~/hooks', () => ({ useLocalize: () => (key, options = {}) => Object.entries(options).reduce((text, [name, value]) => text.replace(`{{${name}}}`, value), translations[key] ?? key) }));
jestApi.mock('~/utils', () => ({ cn: (...values) => values.filter(Boolean).join(' ') }));
jestApi.mock('../../src/components/ModelServices/Capabilities.css', () => ({}));
jestApi.mock('@lorehelm/client', () => ({
  ...jestApi.requireActual('../../../packages/client/src/components/Select'),
  Button: (props) => { const { variant, size, ...rest } = props; return <button {...rest} />; },
  Spinner: () => <span />,
  Skeleton: (props) => <span {...props} />,
  TooltipAnchor: React.forwardRef(({ description, tooltipClassName, render = <span />, ...props }, ref) => React.cloneElement(render, { ...props, ref })),
  OGDialog: ({ children, open }) => open ? <div role="dialog">{children}</div> : null,
  OGDialogTemplate: ({ title, main, buttons }) => <><h2>{title}</h2>{main}{buttons}</>,
  useMediaQuery: () => false,
  useToastContext: () => ({ showToast: jestApi.fn() }),
}));
jestApi.mock('~/components/Chat/Menus/OpenSidebar', () => () => null);
jestApi.mock('~/components/ui/WorkspaceBackground', () => ({ children }) => <div>{children}</div>);
jestApi.mock('~/components/ui/EnableSwitch', () => () => null);
jestApi.mock('~/components/ui/StatusDot', () => () => null);
jestApi.mock('../../src/components/ModelServices/Manual', () => () => null);
jestApi.mock('../../src/components/ModelServices/ModelSelectorDialog', () => () => null);
jestApi.mock('~/data-provider', () => ({
  useModelServicesQuery: () => ({ data: [provider], isLoading: false }),
  useUpdateModelServiceMutation: () => ({ mutateAsync: update, isLoading: false }),
  useDeleteModelServiceMutation: () => ({ isLoading: false }),
  useDiscoverModelServiceMutation: () => ({ isLoading: false }),
  useRevealModelServiceApiKeyMutation: () => ({ isLoading: false }),
  useTestModelServiceMutation: () => ({ isLoading: false }),
}));
const View = require('../../src/components/ModelServices/View').default;
afterEach(() => { cleanup(); update.mockClear(); });

test('the model-service entry opens the selected model and persists its settings without changing the key', async () => {
  render(<View />);
  fireEvent.click(await screen.findByRole('button', { name: 'Configure fixture-model' }));
  expect(await screen.findByRole('dialog')).toBeTruthy();
  expect(screen.getByLabelText(translations.com_ui_model_service_output_budget).value).toBe('32000');
  fireEvent.change(screen.getByLabelText(translations.com_ui_model_service_output_budget), { target: { value: '16000' } });
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: translations.com_ui_model_service_output_total }));
  fireEvent.click(screen.getAllByRole('button', { name: translations.com_ui_save }).find((button) => button.type === 'submit'));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][0]).toEqual({ providerId: provider.providerId, data: { enabled: true, baseURL: provider.baseURL, displayName: provider.displayName, enabledModels: ['fixture-model'], modelSettings: { 'fixture-model': { outputTokenLimit: 16000, outputTokenParameter: 'max_completion_tokens' } } } });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});
