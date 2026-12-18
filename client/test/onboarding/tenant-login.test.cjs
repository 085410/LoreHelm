const React = require('react');
const { render, screen, cleanup, fireEvent, waitFor, act } = require('@testing-library/react');
const mockTranslations = require('../../src/locales/en/translation.json');
const mockCreate = jest.fn(async (payload) => payload);

jest.mock('~/hooks', () => ({
  useLocalize: () => (key, options) =>
    (mockTranslations[key] ?? key).replace('{{0}}', String(options?.[0] ?? '')),
}));
jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: require('~/hooks').useLocalize,
}));
jest.mock('~/utils', () => ({
  getLoginError: require('../../src/utils/getLoginError').default,
  validateAccount: () => true,
  cn: (...values) => require('tailwind-merge').twMerge(require('clsx').clsx(values)),
}));
jest.mock('~/data-provider', () => ({
  useCreateTenantMutation: () => ({ isLoading: false, mutateAsync: mockCreate }),
}));
jest.mock('~/components/MCP/MCPServiceIconField', () => () => null);
jest.mock('~/svgs', () => ({ Spinner: () => <span /> }));
jest.mock('@lorehelm/client', () => ({
  OGDialog: require('../../../packages/client/src/components/OriginalDialog').OGDialog,
  OGDialogTemplate: require('../../../packages/client/src/components/OGDialogTemplate').default,
  Button: require('../../../packages/client/src/components/Button').Button,
  Input: require('../../../packages/client/src/components/Input').Input,
  Label: require('../../../packages/client/src/components/Label').Label,
  Spinner: () => <span />,
  useToastContext: () => ({ showToast: () => {} }),
}));
const LoginError = require('../../src/components/Auth/LoginError').default;
const CreateTenantDialog = require('../../src/components/Admin/Tenants/CreateTenantDialog').default;

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  mockCreate.mockClear();
});

test('login displays the remaining cooldown and announces that retry is available at expiry', () => {
  jest.useFakeTimers();
  const view = render(<LoginError error="429" retryAt={Date.now() + 120000} />);
  expect(screen.getByRole('alert').textContent).toContain('120 seconds');
  act(() => jest.advanceTimersByTime(30000));
  expect(screen.getByRole('alert').textContent).toContain('90 seconds');
  act(() => jest.advanceTimersByTime(90000));
  expect(screen.getByRole('alert').textContent).toContain('You can try again now');
  view.unmount();
  expect(jest.getTimerCount()).toBe(0);
});

test('ordinary credential errors retain their existing localized error message', () => {
  render(<LoginError error="404" />);
  expect(screen.getByRole('alert').textContent).toBe(mockTranslations.com_auth_error_login);
});

async function fillAdministrator() {
  fireEvent.change(screen.getByLabelText(/Full name/), { target: { value: 'Fixture Admin' } });
  fireEvent.change(screen.getByLabelText(/Account/), { target: { value: 'fixture-user' } });
  fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: 'fixture-password' } });
  fireEvent.change(screen.getByLabelText(/Confirm password/), {
    target: { value: 'fixture-password' },
  });
}

test('tenant creation requires a manually specified, case-insensitive Tenant ID', async () => {
  render(<CreateTenantDialog open onOpenChange={() => {}} />);
  fireEvent.change(screen.getByLabelText(/Tenant name/), { target: { value: 'Baidu' } });
  expect(screen.getByLabelText(/^Tenant ID/).value).toBe('');
  await fillAdministrator();
  fireEvent.click(screen.getByRole('button', { name: 'Create', exact: true }));
  await screen.findByText('Tenant ID is required');
  expect(mockCreate).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText(/^Tenant ID/), { target: { value: 'Baidu' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create', exact: true }));
  await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
  expect(mockCreate.mock.calls[0][0]).toMatchObject({ name: 'Baidu', slug: 'baidu' });
});

test('an explicit Tenant identifier survives name edits and normalizes on submission', async () => {
  render(<CreateTenantDialog open onOpenChange={() => {}} />);
  fireEvent.change(screen.getByLabelText(/Tenant name/), { target: { value: 'Baidu' } });
  fireEvent.change(screen.getByLabelText(/^Tenant ID/), { target: { value: ' Baidu-Custom ' } });
  fireEvent.change(screen.getByLabelText(/Tenant name/), {
    target: { value: 'Baidu Research' },
  });
  expect(screen.getByLabelText(/^Tenant ID/).value).toBe(' Baidu-Custom ');
  await fillAdministrator();
  fireEvent.click(screen.getByRole('button', { name: 'Create', exact: true }));
  await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
  expect(mockCreate.mock.calls[0][0]).toMatchObject({
    name: 'Baidu Research',
    slug: 'baidu-custom',
  });
});
