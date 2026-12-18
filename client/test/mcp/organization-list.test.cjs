const React = require('react');
const { render, screen, fireEvent, cleanup, within } = require('@testing-library/react');
const { MemoryRouter, Routes, Route, useLocation } = require('react-router-dom');

jest.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jest.mock('~/utils', () => ({ cn: jest.requireActual('../../src/utils/cn').default }));
jest.mock('~/data-provider', () => ({
  useMCPPermissionServersQuery: () => ({
    isSuccess: true,
    data: {
      servers: [
        {
          id: 'air',
          serverName: 'air',
          displayName: 'Air',
          sourceType: 'TENANT_MANAGED',
          connectionEditable: true,
          status: 'DISABLED',
          healthStatus: 'UNAVAILABLE',
          tools: [],
        },
        {
          id: 'noise',
          serverName: 'noise',
          displayName: 'Noise',
          sourceType: 'PLATFORM_MANAGED',
          status: 'ACTIVE',
          tools: [],
        },
        {
          id: 'private',
          serverName: 'private',
          displayName: 'Private personal service',
          sourceType: 'PERSONAL',
          deletable: true,
          status: 'ACTIVE',
          tools: [],
        },
      ],
    },
  }),
  useDeleteMCPServerMutation: () => ({ mutate: jest.fn() }),
  useUpdateMCPServerLifecycleMutation: () => ({ mutate: jest.fn() }),
  useMCPServerQuery: (serverName) => ({
    isSuccess: true,
    data: { dbId: serverName, url: 'https://mcp.example.test' },
  }),
}));
jest.mock('@lorehelm/client', () => ({
  Button: ({ children, variant, ...props }) => <button {...props}>{children}</button>,
  OGDialogTrigger: ({ children }) => children,
  Spinner: () => null,
  useToastContext: () => ({ showToast: jest.fn() }),
}));
jest.mock('~/components/Admin/MCPPermissions/MCPPermissionEditor', () => ({ serverId }) => (
  <div>Permissions for {serverId}</div>
));
jest.mock(
  '~/components/SidePanel/MCPBuilder/MCPServerDialog',
  () =>
    ({ children }) =>
      children,
);
jest.mock(
  '~/components/SidePanel/MCPBuilder/MCPServerDialog/MCPServerEditor',
  () =>
    ({ server, onClose }) => (
      <button onClick={onClose}>Close editor for {server.serverName}</button>
    ),
);
jest.mock('~/components/ui/ManagedResourceDeleteDialog', () => () => null);
jest.mock('~/components/ui/EnableSwitch', () => () => null);
jest.mock('~/components/MCP/Center/Inspection', () => () => <div>旧的检测入口</div>);
jest.mock('~/components/MCP/Center/Icon', () => () => null);
jest.mock('~/components/ui/StatusDot', () => () => null);
const Organization = require('../../src/components/MCP/Center/Organization').default;
function CurrentRoute() {
  const { pathname, search } = useLocation();
  return (
    <output>
      {pathname}
      {search}
    </output>
  );
}
afterEach(cleanup);
test('management uses a searchable service list and shows permissions beside it', () => {
  render(
    <MemoryRouter initialEntries={['/permissions/mcp']}>
      <Routes>
        <Route
          path="/permissions/mcp"
          element={
            <>
              <Organization />
              <CurrentRoute />
            </>
          }
        />
        <Route
          path="/permissions/mcp/:serverId"
          element={
            <>
              <Organization />
              <CurrentRoute />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
  const list = screen.getByRole('complementary', { name: 'com_ui_mcp_server_list' });
  const tenant = within(list).getByRole('button', { name: /^Air/ });
  const official = within(list).getByRole('button', { name: /^Noise/ });
  expect(within(tenant).getByText('com_ui_mcp_card_tenant').className).toContain('bg-blue-500/10');
  expect(within(official).getByText('com_ui_mcp_rate_official').className).toContain(
    'bg-red-500/10',
  );
  expect(within(list).getByRole('button', { name: /^Private personal service/ })).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Air' } });
  expect(within(list).queryByRole('button', { name: /^Noise/ })).toBeNull();
  fireEvent.click(within(list).getByRole('button', { name: /^Air/ }));
  expect(screen.getByText('Permissions for air')).toBeTruthy();
  expect(screen.queryByText('旧的检测入口')).toBeNull();
  expect(screen.getByText('/permissions/mcp/air?org_q=Air')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('searchbox').value).toBe('Air');
  expect(screen.getByRole('button', { name: /^Air/ }).getAttribute('aria-current')).toBe('page');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_mcp_edit_server' }));
  expect(screen.getByText('/permissions/mcp/air?org_q=Air&tab=edit')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Close editor for air' }));
  expect(screen.getByText('Permissions for air')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_back' }));
  expect(screen.queryByText('Permissions for air')).toBeNull();
  expect(screen.getByRole('searchbox').value).toBe('Air');
});

test('official services do not offer tenant connection editing', () => {
  render(
    <MemoryRouter initialEntries={['/permissions/mcp/noise']}>
      <Routes>
        <Route path="/permissions/mcp/:serverId" element={<Organization />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(screen.getByText('Permissions for noise')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'com_ui_mcp_edit_server' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'com_ui_delete' })).toBeNull();
});

test('personal services in tenant management offer deletion without access to tools or settings', () => {
  render(
    <MemoryRouter initialEntries={['/permissions/mcp/private']}>
      <Routes>
        <Route path="/permissions/mcp/:serverId" element={<Organization />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(screen.getByRole('button', { name: 'com_ui_delete' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'com_ui_mcp_edit_server' })).toBeNull();
  expect(screen.queryByText('Permissions for private')).toBeNull();
});
