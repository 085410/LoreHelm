const React = require('react');
const { render, screen, cleanup, fireEvent, waitFor } = require('@testing-library/react');
const mockTranslations = require('../../src/locales/en/translation.json');
const mockUpdate = jest.fn(async (payload) => ({ tenant: payload }));
const mockToast = jest.fn();

jest.mock('~/hooks', () => ({
  useLocalize: () => (key) => mockTranslations[key] ?? key,
}));
jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: require('~/hooks').useLocalize,
}));
jest.mock('../../src/components/Admin/Tenants/tenantAdminCopy', () => ({
  useTenantAdminCopy: () => ({}),
}));
jest.mock('~/data-provider', () => ({
  useUpdateTenantProfileMutation: () => ({ isLoading: false, mutateAsync: mockUpdate }),
}));
jest.mock('~/utils', () => ({
  cn: (...values) => require('tailwind-merge').twMerge(require('clsx').clsx(values)),
}));
jest.mock('~/components/MCP/MCPServiceIconField', () => ({ value, onChange }) => (
  <button type="button" onClick={() => onChange('/images/new/avatar-1.png')}>
    {value || 'Choose avatar'}
  </button>
));
jest.mock('~/svgs', () => ({ Spinner: () => <span /> }));
jest.mock('@lorehelm/client', () => ({
  OGDialog: require('../../../packages/client/src/components/OriginalDialog').OGDialog,
  OGDialogTemplate: require('../../../packages/client/src/components/OGDialogTemplate').default,
  Button: require('../../../packages/client/src/components/Button').Button,
  Input: require('../../../packages/client/src/components/Input').Input,
  Label: require('../../../packages/client/src/components/Label').Label,
  Spinner: () => <span />,
  useToastContext: () => ({ showToast: mockToast }),
}));
const EditTenantDialog = require('../../src/components/Admin/Tenants/EditTenantDialog').default;

afterEach(() => {
  cleanup();
  mockUpdate.mockReset();
  mockUpdate.mockImplementation(async (payload) => ({ tenant: payload }));
  mockToast.mockClear();
});

test('edits the name and avatar without exposing other tenant fields', async () => {
  const onClose = jest.fn();
  render(
    <EditTenantDialog
      tenant={{ _id: 'tenant-1', name: 'Old', slug: 'old-id', avatar: '' }}
      onClose={onClose}
    />,
  );
  expect(screen.getByLabelText(/Tenant name/).value).toBe('Old');
  expect(screen.queryByDisplayValue('old-id')).toBeNull();
  expect(screen.getAllByRole('textbox')).toHaveLength(1);
  fireEvent.change(screen.getByLabelText(/Tenant name/), { target: { value: ' Updated ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Choose avatar' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
  await waitFor(() =>
    expect(mockUpdate).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      name: 'Updated',
      avatar: '/images/new/avatar-1.png',
    }),
  );
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
});

test('rejects a blank name and keeps the dialog open when saving fails', async () => {
  const onClose = jest.fn();
  render(
    <EditTenantDialog tenant={{ _id: 'tenant-1', name: 'Old', avatar: '' }} onClose={onClose} />,
  );
  fireEvent.change(screen.getByLabelText(/Tenant name/), { target: { value: '  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
  await waitFor(() =>
    expect(screen.getByText(mockTranslations.com_ui_required_field)).toBeTruthy(),
  );
  expect(mockUpdate).not.toHaveBeenCalled();
  mockUpdate.mockRejectedValueOnce(new Error('Failed'));
  fireEvent.change(screen.getByLabelText(/Tenant name/), { target: { value: 'New' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }));
  await waitFor(() =>
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ status: 'error' })),
  );
  expect(onClose).not.toHaveBeenCalled();
});
