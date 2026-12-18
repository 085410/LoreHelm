function _extends() {
  return (
    (_extends = Object.assign
      ? Object.assign.bind()
      : function (n) {
          for (var e = 1; e < arguments.length; e++) {
            var t = arguments[e];
            for (var r in t) ({}).hasOwnProperty.call(t, r) && (n[r] = t[r]);
          }
          return n;
        }),
    _extends.apply(null, arguments)
  );
}
const React = require('react');
const { jest: jestApi, test, expect, afterEach } = require('@jest/globals');
const { render, screen, fireEvent, cleanup, waitFor } = require('@testing-library/react');
const { TextEncoder, TextDecoder } = require('node:util');
global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;
const { MemoryRouter, Routes, Route, useLocation } = require('react-router-dom');
const { SystemRoles } = require('@lorehelm/data-provider');
let user = {
  id: 'admin',
  role: SystemRoles.ADMIN,
};
const requestOptions = [];
const loaded = (data) => ({
  data,
  isSuccess: true,
  isLoading: false,
  isError: false,
});
const emptyAccess = () => ({
  isSuccess: false,
  isLoading: false,
  isError: true,
  refetch: jestApi.fn(),
});
let platformAccess = emptyAccess();
let tenantUsers = emptyAccess();
let agentManagement = loaded({
  personal: true,
  organization: true,
  catalog: true,
});
let mcpEnablement = loaded({
  management: {
    organization: true,
    catalog: true,
    networkPolicy: true,
  },
  servers: [],
});
const baseLinks = [
  {
    id: 'model-services',
    title: 'models',
    icon: () => null,
  },
];
const refetch = jestApi.fn();
jestApi.mock('recoil', () => ({
  useRecoilValue: () => ({
    endpoint: 'openAI',
  }),
}));
jestApi.mock('@lorehelm/data-provider/react-query', () => ({
  useUserKeyQuery: () => ({
    data: {
      expiresAt: null,
    },
  }),
}));
jestApi.mock('~/store', () => ({
  __esModule: true,
  default: {
    conversationByIndex: () => null,
  },
}));
jestApi.mock('~/hooks', () => ({
  useLocalize: () => (key) => key,
  useAuthContext: () => ({
    user,
  }),
  useHasAccess: () => true,
}));
jestApi.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user, isAuthenticated: true }),
}));
jestApi.mock('~/hooks/Nav/useSideNavLinks', () => ({
  __esModule: true,
  default: () => baseLinks,
}));
jestApi.mock('~/utils', () => ({
  cn: (...classes) => classes.filter(Boolean).join(' '),
}));
jestApi.mock('~/data-provider', () => ({
  useAgentManagementQuery: (options) => {
    requestOptions.push(['agents', options]);
    return agentManagement;
  },
  useMCPEnablementQuery: (options) => {
    return mcpEnablement;
  },
  useMCPManagementQuery: (enabled) => {
    requestOptions.push(['mcp', { enabled }]);
    return { ...mcpEnablement, data: mcpEnablement.data?.management };
  },
  useTenantsQuery: (options) => {
    requestOptions.push(['platform', options]);
    return platformAccess;
  },
  useTenantUsersQuery: () => tenantUsers,
  useGetEndpointsQuery: () => ({
    data: {},
  }),
  useMyAssistantsQuery: (options) => {
    requestOptions.push(['my-agents', options]);
    return loaded({
      data: [],
    });
  },
  useUpdateMCPEnablementMutation: () => ({
    mutate: jestApi.fn(),
    isLoading: false,
  }),
}));
jestApi.mock('@lorehelm/client', () => ({
  Button: ({ variant, size, children, ...props }) =>
    /*#__PURE__*/ React.createElement('button', props, children),
  Spinner: () =>
    /*#__PURE__*/ React.createElement(
      'span',
      {
        role: 'status',
      },
      'Loading',
    ),
  useToastContext: () => ({
    showToast: jestApi.fn(),
  }),
}));
jestApi.mock('~/components/ui/WorkspaceBackground', () => ({
  __esModule: true,
  default: ({ children }) => /*#__PURE__*/ React.createElement('main', null, children),
}));
jestApi.mock('~/components/Agents/Center/Organization', () => ({
  __esModule: true,
  default: () =>
    /*#__PURE__*/ React.createElement(
      'div',
      {
        'data-testid': 'agent-permissions',
      },
      'Agent authorization',
    ),
}));
jestApi.mock('~/components/MCP/Center/Organization', () => ({
  __esModule: true,
  default: ({ allowConnectionEdit = true }) =>
    /*#__PURE__*/ React.createElement(
      'div',
      {
        'data-testid': 'mcp-permissions',
        'data-connection-edit': String(allowConnectionEdit),
      },
      'MCP authorization',
    ),
  AddMCPServerButton: () => /*#__PURE__*/ React.createElement('button', null, 'Add MCP'),
}));
jestApi.mock('~/components/Agents/Center/Platform', () => ({
  __esModule: true,
  default: () =>
    /*#__PURE__*/ React.createElement(
      'div',
      {
        'data-testid': 'agent-platform',
      },
      'Official agent management',
    ),
}));
jestApi.mock('~/components/MCP/Center/Platform', () => ({
  __esModule: true,
  default: ({ canManageCatalog, canManageNetworkPolicy }) =>
    /*#__PURE__*/ React.createElement(
      'div',
      {
        'data-testid': 'mcp-platform',
        'data-catalog': canManageCatalog,
        'data-network': canManageNetworkPolicy,
      },
      'Official MCP management',
    ),
}));
jestApi.mock('~/components/Agents/Center/style.css', () => ({}));
jestApi.mock('~/components/MCP/Center/center.css', () => ({}));
jestApi.mock(
  '~/components/Agents/Center/Catalog',
  () => () => /*#__PURE__*/ React.createElement('div', null, 'My agents'),
);
jestApi.mock(
  '~/components/Agents/Center/RetiredMarket',
  () => () => /*#__PURE__*/ React.createElement('div', null, 'Retired'),
);
jestApi.mock('~/components/MCP/Center/Detail', () => () => null);
jestApi.mock(
  '~/components/MCP/Center/List',
  () => () => /*#__PURE__*/ React.createElement('div', null, 'Available MCP services'),
);
jestApi.mock('~/components/MCP/Center/Hero', () => () => null);
jestApi.mock('~/components/MCP/Center/Modal', () => () => null);
jestApi.mock('~/components/UnifiedSidebar/ConversationsSection', () => () => null);
jestApi.mock('~/components/RemoteKnowledge/Icon', () => () => null);
const Management = require('../../src/components/Admin/Management').default;
const AgentCenter = require('../../src/components/Agents/Center/Center').default;
const MCPCenter = require('../../src/components/MCP/Center/Center').default;
const useSidebar = require('../../src/hooks/Nav/useUnifiedSidebarLinks').default;
const routerOptions = {
  future: {
    v7_startTransition: true,
    v7_relativeSplatPath: true,
  },
};
function Location() {
  const { pathname, search } = useLocation();
  return /*#__PURE__*/ React.createElement(
    'output',
    {
      'data-testid': 'route',
    },
    pathname + search,
  );
}
function Sidebar() {
  return /*#__PURE__*/ React.createElement(
    'nav',
    {
      'aria-label': 'sidebar',
    },
    useSidebar().map((link) =>
      /*#__PURE__*/ React.createElement(
        'button',
        {
          key: link.id,
          'data-testid': `link-${link.id}`,
          'aria-current': link.isActive ? 'page' : undefined,
          onClick: link.onClick,
        },
        link.title,
      ),
    ),
  );
}
function mount(element, path = '/permissions/mcp') {
  return render(
    /*#__PURE__*/ React.createElement(
      MemoryRouter,
      _extends({}, routerOptions, {
        initialEntries: [path],
      }),
      element,
      /*#__PURE__*/ React.createElement(Location, null),
    ),
  );
}
afterEach(() => {
  cleanup();
  user = {
    id: 'admin',
    role: SystemRoles.ADMIN,
  };
  platformAccess = emptyAccess();
  tenantUsers = emptyAccess();
  agentManagement = loaded({
    personal: true,
    organization: true,
    catalog: true,
  });
  mcpEnablement = loaded({
    management: {
      organization: true,
      catalog: true,
      networkPolicy: true,
    },
    servers: [],
  });
  requestOptions.length = 0;
  refetch.mockClear();
});
test('USER cannot render either management area even when disabled queries return cached admin data', () => {
  user = {
    id: 'member',
    role: SystemRoles.USER,
  };
  platformAccess = loaded({
    tenants: [],
  });
  const view = mount(/*#__PURE__*/ React.createElement(Management, null));
  expect(screen.getByText('com_ui_access_denied')).toBeTruthy();
  expect(screen.queryByTestId('mcp-permissions')).toBeNull();
  expect(requestOptions).toContainEqual([
    'agents',
    {
      enabled: false,
    },
  ]);
  expect(requestOptions).toContainEqual([
    'mcp',
    {
      enabled: false,
    },
  ]);
  view.unmount();
  mount(
    /*#__PURE__*/ React.createElement(Management, {
      platform: true,
    }),
    '/official-platform?tab=agents',
  );
  expect(screen.queryByTestId('agent-platform')).toBeNull();
  expect(screen.getByText('com_ui_access_denied')).toBeTruthy();
  expect(requestOptions).toContainEqual(['platform', expect.objectContaining({ enabled: false })]);
});
test('tenant ADMIN gets separate MCP and agent authorization panels without platform privilege', () => {
  mount(/*#__PURE__*/ React.createElement(Management, null));
  expect(screen.getByTestId('mcp-permissions')).toBeTruthy();
  expect(screen.queryByTestId('mcp-platform')).toBeNull();
  fireEvent.click(
    screen.getByRole('button', {
      name: 'com_ui_agents_permissions',
    }),
  );
  expect(screen.getByTestId('route').textContent).toBe('/permissions/agents');
  expect(screen.getByTestId('agent-permissions')).toBeTruthy();
  expect(screen.queryByTestId('mcp-permissions')).toBeNull();
});

test('platform catalog capability does not hide tenant connection editing', () => {
  mcpEnablement = loaded({
    management: { organization: true, catalog: true, networkPolicy: true },
    servers: [],
  });
  mount(React.createElement(Management, null));
  expect(screen.getByTestId('mcp-permissions').getAttribute('data-connection-edit')).toBe('true');
});
test('management capabilities still deny a specific panel despite the ADMIN role', () => {
  agentManagement = loaded({
    organization: false,
    catalog: false,
  });
  mount(/*#__PURE__*/ React.createElement(Management, null), '/permissions/agents');
  expect(screen.getByText('com_ui_access_denied')).toBeTruthy();
  expect(screen.queryByTestId('agent-permissions')).toBeNull();
});
test('official management waits for the platform check and denies tenant ADMIN on failure', () => {
  platformAccess = {
    isLoading: true,
    isSuccess: false,
    isError: false,
  };
  const view = mount(
    /*#__PURE__*/ React.createElement(Management, {
      platform: true,
    }),
    '/official-platform?tab=agents',
  );
  expect(screen.getByText('Loading')).toBeTruthy();
  expect(screen.queryByTestId('agent-platform')).toBeNull();
  expect(requestOptions).toContainEqual([
    'agents',
    {
      enabled: false,
    },
  ]);
  view.unmount();
  platformAccess = {
    ...emptyAccess(),
    refetch,
  };
  mount(
    /*#__PURE__*/ React.createElement(Management, {
      platform: true,
    }),
    '/official-platform?tab=agents',
  );
  expect(screen.getByText('com_ui_management_load_error')).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', {
      name: 'com_ui_retry',
    }),
  );
  expect(refetch).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('agent-platform')).toBeNull();
});
test('platform ADMIN sees both migrated catalogs and passes network-policy authorization independently', () => {
  platformAccess = loaded({
    tenants: [],
  });
  mcpEnablement = loaded({
    management: {
      organization: true,
      catalog: false,
      networkPolicy: true,
    },
    servers: [],
  });
  mount(
    /*#__PURE__*/ React.createElement(Management, {
      platform: true,
    }),
    '/official-platform?tab=agents',
  );
  expect(screen.getByTestId('agent-platform')).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', {
      name: 'com_ui_mcp_rate_platform',
    }),
  );
  expect(screen.getByTestId('route').textContent).toBe('/official-platform?tab=mcp');
  expect(screen.getByTestId('mcp-platform').getAttribute('data-catalog')).toBe('false');
  expect(screen.getByTestId('mcp-platform').getAttribute('data-network')).toBe('true');
});
test('sidebar adds ADMIN permissions and reserves official management for platform ADMIN', () => {
  const view = mount(
    /*#__PURE__*/ React.createElement(Sidebar, null),
    '/permissions/agents/agent-one',
  );
  expect(screen.getByTestId('link-permissions').getAttribute('aria-current')).toBe('page');
  expect(screen.queryByTestId('link-official-platform')).toBeNull();
  expect(screen.queryByTestId('link-tenant-management')).toBeNull();
  view.unmount();
  platformAccess = loaded({
    tenants: [],
  });
  tenantUsers = loaded({
    users: [],
  });
  mount(/*#__PURE__*/ React.createElement(Sidebar, null), '/official-platform');
  expect(screen.getByTestId('link-official-platform').getAttribute('aria-current')).toBe('page');
  expect(screen.getByTestId('link-tenant-management')).toBeTruthy();
  const apiIntegration = screen.getByTestId('link-integrations');
  expect(screen.getByTestId('link-tenant-management').nextElementSibling).toBe(apiIntegration);
  expect(apiIntegration.textContent).toBe('com_ui_integration_api');
  fireEvent.click(apiIntegration);
  expect(screen.getByTestId('route').textContent).toBe('/integrations/api');
  expect(apiIntegration.getAttribute('aria-current')).toBe('page');
  fireEvent.click(screen.getByTestId('link-permissions'));
  expect(screen.getByTestId('route').textContent).toBe('/permissions/mcp');
});
test('sidebar does not expose new admin links to USER from disabled platform-query cached success', () => {
  user = {
    id: 'member',
    role: SystemRoles.USER,
  };
  platformAccess = loaded({
    tenants: [],
  });
  mount(/*#__PURE__*/ React.createElement(Sidebar, null), '/mcp');
  expect(screen.queryByTestId('link-permissions')).toBeNull();
  expect(screen.queryByTestId('link-official-platform')).toBeNull();
  expect(screen.getByTestId('link-model-services')).toBeTruthy();
  expect(screen.getByTestId('link-conversations')).toBeTruthy();
  expect(requestOptions).toContainEqual([
    'platform',
    {
      enabled: false,
    },
  ]);
});
test.each([
  ['/assistants?scope=organization', '/permissions/agents'],
  ['/assistants/agent-one?scope=organization', '/permissions/agents/agent-one'],
  ['/assistants/agent-one/edit?mode=organization', '/permissions/agents/agent-one'],
  ['/assistants?scope=platform', '/official-platform?tab=agents'],
  ['/mcp?scope=organization', '/permissions/mcp'],
  ['/mcp/servers/server-one?scope=organization', '/permissions/mcp/server-one'],
  ['/mcp/servers/server-one?tab=permissions', '/permissions/mcp/server-one'],
  ['/mcp?scope=platform', '/official-platform?tab=mcp'],
])('old management deep link %s migrates to %s', async (source, destination) => {
  mount(
    /*#__PURE__*/ React.createElement(
      Routes,
      null,
      /*#__PURE__*/ React.createElement(Route, {
        path: '/assistants',
        element: /*#__PURE__*/ React.createElement(AgentCenter, null),
      }),
      /*#__PURE__*/ React.createElement(Route, {
        path: '/assistants/:agentId',
        element: /*#__PURE__*/ React.createElement(AgentCenter, null),
      }),
      /*#__PURE__*/ React.createElement(Route, {
        path: '/assistants/:agentId/edit',
        element: /*#__PURE__*/ React.createElement(AgentCenter, null),
      }),
      /*#__PURE__*/ React.createElement(Route, {
        path: '/mcp',
        element: /*#__PURE__*/ React.createElement(MCPCenter, null),
      }),
      /*#__PURE__*/ React.createElement(Route, {
        path: '/mcp/servers/:serverId',
        element: /*#__PURE__*/ React.createElement(MCPCenter, null),
      }),
      /*#__PURE__*/ React.createElement(Route, {
        path: '/permissions/*',
        element: /*#__PURE__*/ React.createElement('div', null, 'Migrated permissions'),
      }),
      /*#__PURE__*/ React.createElement(Route, {
        path: '/official-platform',
        element: /*#__PURE__*/ React.createElement('div', null, 'Migrated platform'),
      }),
    ),
    source,
  );
  await waitFor(() => expect(screen.getByTestId('route').textContent).toBe(destination));
});
test('ordinary application centers no longer render organization or platform subtabs', () => {
  const view = mount(/*#__PURE__*/ React.createElement(AgentCenter, null), '/assistants');
  expect(
    screen.queryByRole('button', {
      name: 'com_ui_agents_permissions',
    }),
  ).toBeNull();
  expect(
    screen.queryByRole('button', {
      name: 'com_ui_agents_official',
    }),
  ).toBeNull();
  view.unmount();
  mount(/*#__PURE__*/ React.createElement(MCPCenter, null), '/mcp');
  expect(
    screen.queryByRole('button', {
      name: 'com_ui_mcp_management',
    }),
  ).toBeNull();
  expect(
    screen.queryByRole('button', {
      name: 'com_ui_mcp_rate_platform',
    }),
  ).toBeNull();
});
