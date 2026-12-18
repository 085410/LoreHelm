/* global jest, test, expect, afterEach */
const React = require('react');
const {
  act,
  render,
  cleanup,
  screen,
  fireEvent,
  waitFor,
  within,
} = require('@testing-library/react');
const { createMemoryRouter, Outlet, RouterProvider, useLocation } = require('react-router-dom');
global.Request = require('cross-fetch').Request;
window.matchMedia = (media) => ({
  media,
  matches: false,
  addEventListener() {},
  removeEventListener() {},
});

const mockAgents = [
  {
    id: 'own',
    name: 'Own agent',
    author: 'owner',
    sourceType: 'TENANT_MANAGED',
    workflowRequired: true,
    description: 'Owned workflow agent',
  },
  {
    id: 'official',
    name: 'LoreHelm official',
    author: 'rate',
    sourceType: 'PLATFORM_MANAGED',
    description: 'Official read-only agent',
  },
];
const mockOnSelect = jest.fn(async () => {});
let mockUser = { id: 'owner', role: 'USER' };
let mockManagement = { personal: true, organization: false, catalog: false };
let mockPlatformAccess = false;
let mockPickerAgents = [];

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: mockUser }),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key, options) =>
    key === 'com_ui_agent_card_author' ? `Author: ${options[0]}` : key,
  useAuthContext: () => ({ user: mockUser }),
  useHasAccess: () => false,
  useSelectAgent: () => ({ onSelect: mockOnSelect }),
}));
jest.mock('~/hooks/Agents/useSelectAgent', () => ({
  __esModule: true,
  default: () => ({ onSelect: mockOnSelect }),
}));
jest.mock('~/data-provider', () => ({
  useAgentManagementQuery: () => ({ data: mockManagement }),
  useMCPEnablementQuery: () => ({ data: {} }),
  useTenantsQuery: () => ({ isSuccess: mockPlatformAccess }),
  useMyAssistantsQuery: () => ({ data: { data: mockAgents }, isSuccess: true }),
  useListAgentsQuery: () => ({ data: { data: mockPickerAgents } }),
}));
jest.mock('~/utils', () => ({
  cn: (...v) => v.filter(Boolean).join(' '),
  renderAgentAvatar: () => <span aria-hidden="true">A</span>,
}));
jest.mock('~/components/ui/WorkspaceBackground', () => ({
  __esModule: true,
  default: ({ children }) => <main>{children}</main>,
}));
jest.mock('~/components/Agents/Center/Organization', () => ({
  __esModule: true,
  default: () => <p>organization fixture</p>,
}));
jest.mock('~/components/Agents/Center/Platform', () => ({
  __esModule: true,
  default: () => <p>platform fixture</p>,
}));
jest.mock('~/components/MCP/Center/Organization', () => ({
  __esModule: true,
  default: () => <p>MCP organization fixture</p>,
}));
jest.mock('~/components/MCP/Center/Platform', () => ({
  __esModule: true,
  default: () => <p>MCP platform fixture</p>,
}));
jest.mock('~/components/Chat/Messages/Content/FileAttachmentCard', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/components/Chat/Messages/Content/Parts/LogLink', () => ({
  useAttachmentLink: () => ({ handleDownload: () => {} }),
}));
jest.mock('~/hooks/Agents/useAgentEditor', () => ({
  __esModule: true,
  default: (agentId) => ({
    agentQuery: { data: mockAgents.find(({ id }) => id === agentId) },
    canEdit: agentId === 'own',
    isLoading: false,
  }),
}));

const Builder = require('../../src/components/Agents/Center/Builder').default;
const Center = require('../../src/components/Agents/Center/Center').default;
const Management = require('../../src/components/Admin/Management').default;
const AssistantPicker = require('../../src/components/Conversations/AssistantPicker').default;

function Fixture() {
  const { pathname, search } = useLocation();
  return (
    <>
      <Outlet />
      <output data-testid="route">{pathname + search}</output>
    </>
  );
}

function mount(url = '/assistants') {
  const router = createMemoryRouter(
    [
      {
        element: <Fixture />,
        children: [
          {
            path: '/assistants',
            element: <Center />,
            children: [
              { path: 'builder', element: <Builder /> },
              { path: ':agentId/edit', element: <Builder /> },
            ],
          },
          { path: '/rateweave', element: <p>Canvas route boundary</p> },
          { path: '/permissions/:tab', element: <Management /> },
          { path: '/official-platform', element: <Management platform /> },
        ],
      },
    ],
    { initialEntries: [url] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

afterEach(() => {
  cleanup();
  mockUser = { id: 'owner', role: 'USER' };
  mockManagement = { personal: true, organization: false, catalog: false };
  mockPlatformAccess = false;
  mockPickerAgents = [];
  mockOnSelect.mockClear();
});

test('ordinary users can create their own agents without organization management and open the unified editor', async () => {
  const router = mount();
  expect(screen.getByRole('button', { name: 'com_ui_agents_create' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'com_ui_agents_permissions' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'com_ui_agents_official' })).toBeNull();
  expect(screen.getAllByTestId('my-assistant-card')).toHaveLength(2);
  expect(screen.getByText('com_ui_agent_rate_official')).toBeTruthy();
  const officialCard = screen.getByRole('heading', { name: 'LoreHelm official' }).closest('article');
  expect(within(officialCard).getByText('Author: com_ui_agent_rate_official')).toBeTruthy();
  const ownCard = screen.getByRole('heading', { name: 'Own agent' }).closest('article');
  expect(within(ownCard).getByText('com_ui_agent_card_author_unknown')).toBeTruthy();

  fireEvent.click(screen.getAllByRole('link', { name: 'com_ui_agents_open_named' })[0]);
  await screen.findByText('Canvas route boundary');
  expect(screen.getByTestId('route').textContent).toBe('/rateweave?assistantId=own');

  await act(() => router.navigate('/assistants/own/edit'));
  await waitFor(() =>
    expect(screen.getByTestId('route').textContent).toBe('/rateweave?assistantId=own'),
  );
  expect(screen.queryByRole('textbox', { name: 'com_ui_agents_greeting' })).toBeNull();

  await act(() => router.navigate('/assistants?scope=organization'));
  await screen.findByText('com_ui_access_denied');
  expect(screen.getByTestId('route').textContent).toBe('/permissions/agents');
  expect(screen.queryByText('organization fixture')).toBeNull();
});

test('workflow cards show maintenance while other agents can still start a chat', async () => {
  mount();
  const workflowCard = screen.getByRole('heading', { name: 'Own agent' }).closest('article');
  expect(within(workflowCard).getByText(/com_ui_workflow_maintenance/)).toBeTruthy();
  expect(within(workflowCard).queryByRole('button', { name: 'com_ui_agent_open_chat' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_agent_open_chat' }));
  await waitFor(() => expect(mockOnSelect).toHaveBeenCalledWith('official', mockAgents[1]));
  expect(screen.getByTestId('route').textContent).toBe('/assistants');
});

test('the chat picker explains why a workflow agent cannot be selected', async () => {
  mockPickerAgents = mockAgents;
  render(<AssistantPicker open onOpenChange={jest.fn()} />);
  const workflow = screen.getByRole('button', { name: /Own agent.*com_ui_workflow_maintenance/ });
  expect(workflow.disabled).toBe(true);
  fireEvent.click(workflow);
  expect(mockOnSelect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /LoreHelm official/ }));
  await waitFor(() => expect(mockOnSelect).toHaveBeenCalledWith('official', mockAgents[1]));
});

test('an official creator edits the original catalog entry from the assistant card', () => {
  mockAgents[1].officialEditorCatalogId = 'official-original';
  try {
    mount();
    const officialCard = screen.getByRole('heading', { name: 'LoreHelm official' }).closest('article');
    expect(
      within(officialCard).getByRole('link', { name: 'com_ui_agents_edit' }).getAttribute('href'),
    ).toBe('/official-platform?tab=agents&editCatalog=official-original');
    expect(
      within(officialCard).getByRole('button', { name: 'com_ui_agent_open_chat' }),
    ).toBeTruthy();
  } finally {
    delete mockAgents[1].officialEditorCatalogId;
  }
});

test('administrator navigation exposes only server-advertised management scopes', async () => {
  mockUser = { id: 'owner', role: 'ADMIN' };
  mockManagement = { personal: true, organization: true, catalog: false };
  const router = mount('/assistants?scope=organization');
  await screen.findByText('organization fixture');
  expect(screen.getByTestId('route').textContent).toBe('/permissions/agents');
  expect(screen.queryByRole('button', { name: 'com_ui_agents_create' })).toBeNull();

  await act(() => router.navigate('/assistants?scope=platform'));
  await screen.findByText('com_ui_access_denied');
  expect(screen.queryByText('platform fixture')).toBeNull();

  mockPlatformAccess = true;
  await act(() => router.navigate('/official-platform?tab=agents'));
  await screen.findByText('com_ui_access_denied');
  expect(screen.queryByText('platform fixture')).toBeNull();

  mockManagement = { ...mockManagement, catalog: true };
  await act(() => router.navigate('/assistants?scope=platform'));
  await screen.findByText('platform fixture');
  expect(screen.getByTestId('route').textContent).toBe('/official-platform?tab=agents');
});
