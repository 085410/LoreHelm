const { jest: jestApi } = require('@jest/globals');
const React = require('react');
const { render, screen, fireEvent, cleanup, waitFor } = require('@testing-library/react');
const { MemoryRouter, Routes, Route, useLocation } = require('react-router-dom');
const { AccessRoleIds, PrincipalType, ResourceType } = require('@lorehelm/data-provider');

const save = jestApi.fn(async () => ({}));
const invalidateQueries = jestApi.fn(async () => {});
const showToast = jestApi.fn();
const refetch = jestApi.fn();
const permissionIds = [];
const memberRequests = [];
const inventory = [
  {
    _id: 'db-one',
    id: 'agent-one',
    name: '租户智能体',
    description: '仅管理成员授权',
    sourceType: 'TENANT_MANAGED',
    author: 'admin',
    canEdit: true,
    canDelete: true,
  },
  {
    _id: 'db-two',
    id: 'agent-two',
    name: '官方智能体',
    description: '官方分发',
    sourceType: 'PLATFORM_MANAGED',
  },
];
const principal = (id, accessRoleId, type = PrincipalType.USER) => ({
  id,
  idOnTheSource: id,
  name: id,
  email: `${id}@example.test`,
  type,
  accessRoleId,
});
const initialPrincipals = [
  principal('owner', AccessRoleIds.AGENT_OWNER),
  principal('editor', AccessRoleIds.AGENT_EDITOR),
  principal('viewer', AccessRoleIds.AGENT_VIEWER),
  principal('USER', AccessRoleIds.AGENT_VIEWER, PrincipalType.ROLE),
  principal('team', AccessRoleIds.AGENT_VIEWER, PrincipalType.GROUP),
  principal('role-label-id', AccessRoleIds.AGENT_VIEWER, PrincipalType.GROUP),
];
const firstMembers = {
  users: [
    { id: 'owner', name: 'owner', email: 'owner@example.test' },
    { id: 'editor', name: 'editor', email: 'editor@example.test' },
    { id: 'viewer', name: 'viewer', email: 'viewer@example.test' },
    { id: 'new-user', name: '新成员', email: 'new-user@example.test' },
  ],
  total: 5,
};
const moreMembers = {
  users: [{ id: 'last-user', name: '底部成员', email: 'last-user@example.test' }],
  total: 5,
};
const searchResults = {
  users: [{ id: 'found-user', name: '搜索命中', email: 'found@example.test' }],
};
let permissionFailure = null;
let inventoryFailure = false;
let isSaving = false;

jestApi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries }),
}));
jestApi.mock('@lorehelm/client', () => ({
  Button: ({ variant, size, children, ...props }) => <button {...props}>{children}</button>,
  Dropdown: ({ id, value, options, onChange, disabled }) => (
    <select
      id={id}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      disabled={disabled}
    >
      <option value="">Choose</option>
      {options.map((item) => (
        <option key={item.value} value={item.value}>
          {item.label}
        </option>
      ))}
    </select>
  ),
  Label: (props) => <label {...props} />,
  Input: (props) => <input {...props} />,
  Switch: ({ onCheckedChange, checked, ...props }) => (
    <button
      role="switch"
      aria-checked={checked}
      onClick={() => onCheckedChange(!checked)}
      {...props}
    />
  ),
  Spinner: () => <span role="status">Loading</span>,
  useToastContext: () => ({ showToast }),
  OGDialog: ({ children }) => children,
  OGDialogContent: ({ children }) => <div>{children}</div>,
  OGDialogTitle: ({ children }) => <h2>{children}</h2>,
  OGDialogTrigger: ({ children }) => children,
}));
jestApi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' } }) }));
jestApi.mock('~/data-provider/TenantRoleLabels', () => {
  const labels = [
    { id: 'default', name: 'Default', isDefault: true },
    { id: 'role-label-id', name: 'Monitoring' },
  ];
  return {
    useTenantRoleLabelsQuery: () => ({ data: { labels }, isSuccess: true }),
    useTenantRoleLabelMembersQuery: (labelId, q, offset) => {
      memberRequests.push({ labelId, q, offset });
      const source = q ? searchResults : offset ? moreMembers : firstMembers;
      return { data: { members: source.users, total: q ? 1 : 31 }, isSuccess: true };
    },
  };
});
jestApi.mock('~/hooks', () => ({
  useLocalize: () => (key, options) => (options?.[0] ? `${key} ${options[0]}` : key),
  useAuthContext: () => ({ user: { id: 'admin', role: 'ADMIN' } }),
  useDebounce: (value) => value,
  usePeoplePickerPermissions: () => ({ canViewUsers: true }),
  useResourcePermissionState: (_type, resourceId) => {
    permissionIds.push(resourceId);
    return {
      permissionsData: permissionFailure ? undefined : { principals: initialPrincipals },
      isLoadingPermissions: false,
      permissionsError: permissionFailure,
      refetchPermissions: refetch,
      updatePermissionsMutation: { mutateAsync: save, isLoading: isSaving },
    };
  },
}));
jestApi.mock('~/data-provider', () => ({
  useAgentInventoryQuery: () => ({
    data: { agents: inventory },
    isLoading: false,
    isError: inventoryFailure,
    refetch,
  }),
  useTenantUsersQuery: ({ offset }, config) => {
    memberRequests.push({ offset, enabled: config.enabled });
    return { data: offset ? moreMembers : firstMembers, isLoading: false, refetch };
  },
  useTenantUserSearchQuery: () => ({ data: searchResults, isLoading: false, refetch }),
}));
jestApi.mock('~/utils', () => ({
  cn: (...classes) => classes.filter(Boolean).join(' '),
  renderAgentAvatar: () => <span aria-hidden="true">Avatar</span>,
}));
jestApi.mock('~/components/Sharing/PrincipalAvatar', () => () => <span aria-hidden="true" />);

const Organization = require('../../src/components/Agents/Center/Organization').default;
const Access = require('../../src/components/Agents/Center/AssistantAccessDialog').default;
function Location() {
  const { pathname, search } = useLocation();
  return <output data-testid="route">{pathname + search}</output>;
}
function mount(path = '/permissions/agents') {
  return render(
    <MemoryRouter
      initialEntries={[path]}
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      <Routes>
        <Route path="/permissions/agents/:agentId?" element={<Organization />} />
      </Routes>
      <Location />
    </MemoryRouter>,
  );
}
afterEach(() => {
  cleanup();
  save.mockClear();
  showToast.mockClear();
  invalidateQueries.mockClear();
  refetch.mockClear();
  memberRequests.length = 0;
  permissionIds.length = 0;
  permissionFailure = null;
  inventoryFailure = false;
  isSaving = false;
});

test('the directory selects an agent straight into member authorization without edit or delete actions', async () => {
  const view = mount();
  expect(screen.getByTestId('organization-assistant-list').className).toContain('overflow-y-auto');
  expect(screen.getByTestId('organization-assistant-list').className).not.toContain(
    'rateweave-agent-grid',
  );
  fireEvent.click(screen.getByRole('button', { name: /租户智能体/ }));
  await screen.findByRole('region', { name: 'com_ui_agent_access_existing' });
  expect(screen.getByTestId('route').textContent).toBe('/permissions/agents/agent-one');
  expect(permissionIds).toContain('db-one');
  expect(view.container.querySelector('[role="dialog"]')).toBeNull();
  expect(screen.queryByRole('button', { name: 'com_ui_edit' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'com_ui_delete_assistant' })).toBeNull();
  expect(view.container.querySelector('a[href*="/edit"]')).toBeNull();
});

test('directory searching preserves the selected detail and search when returning to the list', async () => {
  mount('/permissions/agents/agent-one');
  fireEvent.change(screen.getByRole('searchbox', { name: 'com_ui_agents_search' }), {
    target: { value: '官方' },
  });
  expect(screen.queryByRole('button', { name: /租户智能体/ })).toBeNull();
  expect(screen.getByRole('heading', { name: '租户智能体' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_back' }));
  await waitFor(() =>
    expect(screen.getByTestId('route').textContent).toBe(
      '/permissions/agents?q=%E5%AE%98%E6%96%B9',
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: /官方智能体/ }));
  await waitFor(() => expect(permissionIds).toContain('db-two'));
});

test('user and role-label viewer changes preserve owners, editors, legacy groups and role grants', async () => {
  render(<Access resourceDbId="db-one" inline />);
  chooseDefault();
  await screen.findByRole('checkbox', { name: '新成员' });
  expect(screen.queryByRole('button', { name: 'com_ui_agent_access_remove owner' })).toBeNull();
  expect(screen.queryByText('USER@example.test')).toBeNull();
  expect(screen.queryByText('team@example.test')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_agent_access_remove viewer' }));
  const scope = screen.getByRole('switch', { name: 'com_ui_role_label_grant_all' });
  fireEvent.click(scope);
  expect(screen.queryByRole('searchbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_label_confirm_scope' }));
  fireEvent.click(scope);
  fireEvent.click(screen.getByRole('checkbox', { name: '新成员' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_label_confirm_scope' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0]).toEqual({
    resourceType: ResourceType.AGENT,
    resourceId: 'db-one',
    data: {
      updated: [
        expect.objectContaining({
          id: 'default',
          type: PrincipalType.GROUP,
          accessRoleId: AccessRoleIds.AGENT_VIEWER,
        }),
        expect.objectContaining({
          id: 'new-user',
          type: PrincipalType.USER,
          accessRoleId: AccessRoleIds.AGENT_VIEWER,
        }),
      ],
      removed: [initialPrincipals[2]],
    },
  });
});

function chooseDefault() {
  fireEvent.click(
    screen.getByRole('button', { name: 'com_ui_role_label_default', pressed: false }),
  );
}

test('members paginate within the role label and search resets to the first page', async () => {
  render(<Access resourceDbId="db-one" inline />);
  chooseDefault();
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_role_label_next_page' }));
  await screen.findByRole('checkbox', { name: '底部成员' });
  expect(memberRequests).toContainEqual({ labelId: 'default', q: '', offset: 30 });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '搜索' } });
  await screen.findByRole('checkbox', { name: '搜索命中' });
  expect(memberRequests).toContainEqual({ labelId: 'default', q: '搜索', offset: 0 });
});

test('permission loading failures disable mutations and provide retry', () => {
  permissionFailure = new Error('Forbidden');
  render(<Access resourceDbId="db-one" inline />);
  expect(screen.getByRole('button', { name: 'com_ui_save' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(refetch).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
});

test('failed saves retain the selected users for retry and reset only restores direct users', async () => {
  save.mockRejectedValueOnce(new Error('Network error'));
  render(<Access resourceDbId="db-one" inline />);
  chooseDefault();
  await screen.findByRole('checkbox', { name: '新成员' });
  fireEvent.click(screen.getByRole('checkbox', { name: '新成员' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_role_label_confirm_scope' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() =>
    expect(showToast).toHaveBeenCalledWith({
      status: 'error',
      message: 'com_ui_agent_access_save_error',
    }),
  );
  expect(screen.getByRole('button', { name: 'com_ui_agent_access_remove 新成员' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_agent_access_reset' }));
  expect(screen.queryByRole('button', { name: 'com_ui_agent_access_remove 新成员' })).toBeNull();
  expect(screen.getByRole('button', { name: 'com_ui_save' }).disabled).toBe(true);
});
