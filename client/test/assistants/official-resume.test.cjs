const React = require('react');
const { jest: jestApi } = require('@jest/globals');
const { render, screen, cleanup, fireEvent } = require('@testing-library/react');
const { MemoryRouter } = require('react-router-dom');

let catalogs = { isSuccess: true, data: { catalogs: [] } };
const user = { id: 'author', tenantId: 'tenant' };
const mutateAsync = jestApi.fn();
jestApi.mock('~/hooks', () => ({
  useLocalize: () => (key) => key,
  useAuthContext: () => ({ user }),
}));
jestApi.mock('@lorehelm/client', () => ({
  Button: ({ variant, size, children, ...props }) => <button {...props}>{children}</button>,
  Input: (props) => <input {...props} />,
  Spinner: () => null,
  useMediaQuery: () => false,
  useToastContext: () => ({ showToast: jestApi.fn() }),
}));
jestApi.mock('~/data-provider', () => ({
  useAgentProductCatalogsQuery: () => catalogs,
  useAgentProductDistributionQuery: () => ({}),
  ...Object.fromEntries(
    [
      'CreateAgentProductCatalog',
      'DeleteAgentProductCatalog',
      'RepublishAgentProduct',
      'RevokeAgentProductEntitlement',
      'UpdateAgentProductCatalog',
      'UpdateAgentProductEntitlement',
    ].map((name) => [`use${name}Mutation`, () => ({ mutateAsync })]),
  ),
}));
jestApi.mock('~/utils', () => ({
  cn: () => '',
  getResponseStatus: () => undefined,
  renderAgentAvatar: () => null,
}));
jestApi.mock('~/utils/agents', () => ({ getAgentAvatarUrl: () => undefined }));
jestApi.mock(
  '~/components/Admin/AgentProducts/CatalogDialog',
  () =>
    ({ catalog, resumeRateWeave, onOpenChange }) => (
      <div role="dialog">
        <output data-testid="catalog">{catalog?._id ?? 'new'}</output>
        <output data-testid="mode">{String(resumeRateWeave)}</output>
        <button onClick={() => onOpenChange(false)}>close</button>
      </div>
    ),
);
jestApi.mock('~/components/Chat/Menus/OpenSidebar', () => () => null);
jestApi.mock('~/components/ui/ResourceCardBackdrop', () => () => null);
jestApi.mock('~/components/ui/ManagedResourceDeleteDialog', () => () => null);
jestApi.mock('~/components/Admin/PlatformDistributionDrawer', () => () => null);
jestApi.mock('~/components/Admin/DirectoryAvatar', () => () => null);
jestApi.mock('~/components/ui/StatusDot', () => () => null);

const Platform = require('../../src/components/Admin/AgentProducts/AgentProductsView').default;
const {
  rateWeaveDraftKey,
  writeRateWeaveDraft,
} = require('../../src/components/Agents/Center/draft');
const draft = {
  name: '未完成草稿',
  description: '说明',
  greeting: '',
  instructions: '',
  bindings: [],
  ontologySourceIds: [],
  builtinTools: [],
  avatar: { kind: 'preset', key: 'rateweave' },
  dirty: true,
};
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  catalogs = { isSuccess: true, data: { catalogs: [] } };
});

function seed(id, userId = user.id) {
  writeRateWeaveDraft(rateWeaveDraftKey(user.tenantId, userId, 'PLATFORM', id), draft);
}
function mount(id) {
  return render(
    <MemoryRouter initialEntries={[`/official-platform?tab=agents&resumeRateweave=${id}`]}>
      <Platform embedded />
    </MemoryRouter>,
  );
}

test('returning to the official page reopens an incomplete new Agent Orchestration editor', () => {
  seed('new');
  mount('new');
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(screen.getByTestId('catalog').textContent).toBe('new');
  expect(screen.getByTestId('mode').textContent).toBe('true');
  fireEvent.click(screen.getByText('close'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(mutateAsync).not.toHaveBeenCalled();
});

test('restoring an existing official editor waits for the catalog and selects the same item', () => {
  seed('catalog-1');
  catalogs = { isSuccess: false };
  const view = mount('catalog-1');
  expect(screen.queryByRole('dialog')).toBeNull();
  catalogs = {
    isSuccess: true,
    data: {
      catalogs: [
        {
          _id: 'catalog-1',
          name: '官方智能体',
          key: 'catalog',
          status: 'ACTIVE',
          orchestrationMode: 'rateweave',
        },
      ],
    },
  };
  view.rerender(
    <MemoryRouter>
      <Platform embedded />
    </MemoryRouter>,
  );
  expect(screen.getByTestId('catalog').textContent).toBe('catalog-1');
});

test.each(['other-user', 'missing-catalog'])(
  'does not reopen a draft owned by %s or an unavailable catalog',
  (id) => {
    if (id === 'other-user') seed('new', 'another-user');
    else seed(id);
    mount(id === 'other-user' ? 'new' : id);
    expect(screen.queryByRole('dialog')).toBeNull();
  },
);
