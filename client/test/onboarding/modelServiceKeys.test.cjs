const { jest: jestApi, afterEach, test, expect } = require('@jest/globals');
const React = require('react');
const { render, cleanup, screen, fireEvent, waitFor, act } = require('@testing-library/react');

const fixture = {
  providerId: 'alibaba-bailian',
  displayName: 'Bailian',
  baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  enabled: false,
  apiKeyConfigured: false,
  connectionStatus: 'unchecked',
  discoveredModels: [],
  enabledModels: [],
};
const update = jestApi.fn();
const discover = jestApi.fn();
const toast = jestApi.fn();
jestApi.mock('~/components/ModelServices/Capabilities.css', () => ({}));
jestApi.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jestApi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' } }) }));
jestApi.mock('~/utils', () => ({ cn: (...parts) => parts.filter(Boolean).join(' ') }));
jestApi.mock('~/data-provider', () => ({
  useModelServicesQuery: () => ({ data: [fixture] }),
  useUpdateModelServiceMutation: () => ({ mutateAsync: update }),
  useDiscoverModelServiceMutation: () => ({ mutateAsync: discover }),
  useDeleteModelServiceMutation: () => ({}),
  useRevealModelServiceApiKeyMutation: () => ({}),
  useTestModelServiceMutation: () => ({}),
}));
jestApi.mock('@lorehelm/client', () => ({
  Button: ({ children, ...props }) => <button {...props}>{children}</button>,
  OGDialog: () => null,
  OGDialogTemplate: () => null,
  Spinner: () => null,
  TooltipAnchor: () => null,
  useToastContext: () => ({ showToast: toast }),
}));
jestApi.mock('~/components/ui/EnableSwitch', () => ({
  __esModule: true,
  default: ({ checked, onCheckedChange, ...props }) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onCheckedChange(!checked)}
      {...props}
    />
  ),
}));
jestApi.mock('~/components/ui/WorkspaceBackground', () => ({
  __esModule: true,
  default: ({ children }) => <main>{children}</main>,
}));
jestApi.mock('~/components/ModelServices/Avatar', () => ({
  __esModule: true,
  default: () => null,
}));
jestApi.mock('~/components/ModelServices/Manual', () => ({
  __esModule: true,
  default: () => null,
}));
jestApi.mock('~/components/ModelServices/Settings', () => ({
  __esModule: true,
  default: () => null,
}));
jestApi.mock('~/components/ModelServices/ModelSelectorDialog', () => ({
  __esModule: true,
  default: ({ provider }) =>
    provider ? <div role="dialog">{provider.discoveredModels.join(',')}</div> : null,
}));

const View = require('../../src/components/ModelServices/View').default;
const input = () => screen.getByLabelText('com_ui_model_service_api_key');
const getModels = () => screen.getByRole('button', { name: 'com_ui_model_service_discover' });
const editKey = () => {
  fireEvent.change(input(), { target: { value: '  fixture-key  ' } });
  fireEvent.mouseLeave(input());
  fireEvent.blur(input());
};

afterEach(() => {
  cleanup();
  jestApi.resetAllMocks();
});

test('a key stays pending until an outside click, and discovery waits for the new key', async () => {
  let resolveSave;
  update.mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveSave = resolve;
      }),
  );
  const saved = { ...fixture, apiKeyConfigured: true };
  discover.mockResolvedValue({ provider: { ...saved, discoveredModels: ['fixture-model'] } });
  render(<View />);
  editKey();
  expect(screen.queryByRole('button', { name: 'com_ui_save' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'com_ui_model_service_add_provider' })).toBeNull();
  expect(update).not.toHaveBeenCalled();
  expect(getModels().disabled).toBe(false);
  fireEvent.click(getModels());
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][0].data.apiKey).toBe('fixture-key');
  expect(discover).not.toHaveBeenCalled();
  await act(async () => resolveSave(saved));
  expect(discover).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('dialog').textContent).toBe('fixture-model');
});

test('the enable click saves the key and new switch state together', async () => {
  update.mockResolvedValue({ ...fixture, apiKeyConfigured: true, enabled: true });
  render(<View />);
  editKey();
  fireEvent.click(screen.getByRole('switch'));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][0].data).toMatchObject({ apiKey: 'fixture-key', enabled: true });
});

test('an outside click saves the key and a failed save leaves it ready for retry', async () => {
  update.mockRejectedValueOnce(new Error('fixture failure')).mockResolvedValueOnce({
    ...fixture,
    apiKeyConfigured: true,
  });
  render(<View />);
  editKey();
  fireEvent.click(screen.getByRole('heading', { name: 'Bailian' }));
  await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
  expect(input().value).toContain('fixture-key');
  fireEvent.click(screen.getByRole('heading', { name: 'Bailian' }));
  await waitFor(() => expect(input().value).toBe(''));
  expect(update).toHaveBeenCalledTimes(2);
});
