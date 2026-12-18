const { TextEncoder, TextDecoder } = require('node:util');
global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;
Object.assign(
  global,
  require('node:vm').runInThisContext('({ Request, AbortController, AbortSignal })'),
);
const React = require('react');
const { render, screen, fireEvent, cleanup, waitFor, act } = require('@testing-library/react');
const {
  createMemoryRouter,
  RouterProvider,
  useLocation,
  useNavigate,
} = require('react-router-dom');
const { jest: jestApi } = require('@jest/globals');

const update = jestApi.fn();
const create = jestApi.fn();
let user = { id: 'author', tenantId: 'tenant' };
let management = { tenant: true, platform: true };
jestApi.mock('~/hooks', () => ({
  useAuthContext: () => ({ user }),
  useLocalize: () => (key) => key,
  useSelectAgent: () => ({ onSelect: jestApi.fn() }),
}));
jestApi.mock('~/utils', () => ({ cn: jestApi.requireActual('../../src/utils/cn').default }));
jestApi.mock('~/data-provider', () => ({
  useCreateAgentMutation: () => ({ mutateAsync: create }),
  useUpdateAgentMutation: () => ({ mutateAsync: update }),
  useBusinessSkillsQuery: () => ({
    isSuccess: true,
    data: { skills: [{ _id: 'plan-1', name: '方案一' }] },
  }),
  useBusinessSkillBindingSummariesQuery: () => ({ data: { skills: [] } }),
  useBusinessSkillManagementQuery: () => ({ data: management }),
}));
jestApi.mock('@lorehelm/client', () => ({
  Button: ({ variant, size, asChild, children, ...props }) =>
    asChild ? React.cloneElement(children, props) : <button {...props}>{children}</button>,
  Input: React.forwardRef((props, ref) => <input {...props} ref={ref} />),
}));
jestApi.mock('~/components/Agents/Center/WorkbenchShell', () => ({ children, footer, onClose }) => (
  <div>
    <button onClick={onClose}>close</button>
    {children}
    {footer}
  </div>
));
jestApi.mock('~/components/Agents/Center/Avatar', () => () => null);
jestApi.mock('~/components/Agents/Center/Builtins', () => () => null);
jestApi.mock('~/components/BusinessSkills/Workflows/ModelConfig', () => ({ onChange }) => (
  <button onClick={() => onChange({ provider: 'openAI', model: 'model' })}>select model</button>
));
jestApi.mock(
  '~/components/BusinessSkills/unsaved',
  () =>
    ({ open, descriptionKey, onDiscard, onSave, onOpenChange }) =>
      open ? (
        <div role="dialog" aria-label="unsaved">
          <span>{descriptionKey}</span>
          <button onClick={onDiscard}>discard</button>
          <button onClick={onSave}>save draft</button>
          <button onClick={() => onOpenChange(false)}>stay</button>
        </div>
      ) : null,
);
jestApi.mock('~/components/RemoteKnowledge/Selection', () => () => null);
const Editor = require('../../src/components/Agents/Center/RateWeaveEditor').default;
global.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
const agent = {
  id: 'agent-1',
  name: '智能体',
  provider: 'openAI',
  model: 'model',
  configVersion: 7,
};
let router;
function mount(props = { agent }) {
  function Management() {
    const location = useLocation();
    const navigate = useNavigate();
    return (
      <div>
        management page
        <button onClick={() => navigate(new URLSearchParams(location.search).get('returnTo'))}>
          back editor
        </button>
      </div>
    );
  }
  router = createMemoryRouter(
    [
      { path: '/edit', element: <Editor {...props} /> },
      { path: '/business-skills/*', element: <Management /> },
      { path: '/assistants/builder', element: <Editor {...props} /> },
      { path: '/assistants/:id/edit', element: <Editor {...props} /> },
      { path: '/official-platform', element: <Editor {...props} /> },
      { path: '/assistants', element: <div>assistant list</div> },
    ],
    { initialEntries: ['/edit'] },
  );
  render(<RouterProvider router={router} />);
}
afterEach(() => {
  cleanup();
  router?.dispose();
  update.mockReset();
  create.mockReset();
  jestApi.restoreAllMocks();
  sessionStorage.clear();
  user = { id: 'author', tenantId: 'tenant' };
  management = { tenant: true, platform: true };
});

test('saving edits completes before opening a plan, without a leave confirmation', async () => {
  let resolve;
  update.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  mount();
  fireEvent.change(screen.getByLabelText('com_ui_agent_modal_name'), {
    target: { value: '修改名称' },
  });
  fireEvent.click(screen.getByRole('link', { name: 'com_ui_agents_open 方案一' }));
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({
      agent_id: 'agent-1',
      data: expect.objectContaining({ name: '修改名称', expectedConfigVersion: 7 }),
    }),
  );
  expect(router.state.location.pathname).toBe('/edit');
  expect(screen.queryByRole('dialog', { name: 'unsaved' })).toBeNull();
  await act(async () => resolve({ ...agent, name: '修改名称' }));
  expect(router.state.location.pathname).toBe('/business-skills/plan-1');
  expect(new URLSearchParams(router.state.location.search).get('returnTo')).toBe(
    '/assistants/agent-1/edit',
  );
});

test('new agent is created before opening management and returns to the created editor', async () => {
  create.mockResolvedValue({ ...agent, id: 'new-agent' });
  mount({});
  fireEvent.change(screen.getByLabelText('com_ui_agent_modal_name'), {
    target: { value: '新智能体' },
  });
  fireEvent.click(screen.getByText('select model'));
  fireEvent.click(screen.getByRole('link', { name: 'com_ui_agent_manage_rateweave' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/business-skills'));
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ name: '新智能体', orchestrationMode: 'rateweave' }),
  );
  expect(new URLSearchParams(router.state.location.search).get('returnTo')).toBe(
    '/assistants/new-agent/edit',
  );
});

test('ordinary users can open their plan directory from an unfinished agent', async () => {
  management = { tenant: false, platform: false };
  mount({});
  fireEvent.click(screen.getByRole('link', { name: 'com_ui_agent_manage_rateweave' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/business-skills'));
  expect(new URLSearchParams(router.state.location.search).get('scope')).toBe('TENANT');
  expect(create).not.toHaveBeenCalled();
});

test('failed saves preserve the editor and explain the failure', async () => {
  update.mockRejectedValue(new Error('save failed'));
  mount();
  const name = screen.getByLabelText('com_ui_agent_modal_name');
  fireEvent.change(name, { target: { value: '修改名称' } });
  fireEvent.click(screen.getByRole('link', { name: 'com_ui_agent_manage_rateweave' }));
  expect((await screen.findByRole('alert')).textContent).toBe('save failed');
  expect(router.state.location.pathname).toBe('/edit');
  expect(name.value).toBe('修改名称');
  expect(update).toHaveBeenCalledTimes(1);
});

test.each(['close', 'com_ui_cancel'])(
  'dirty editor asks for confirmation on %s',
  async (button) => {
    mount();
    fireEvent.change(screen.getByLabelText('com_ui_agent_modal_name'), {
      target: { value: '修改名称' },
    });
    fireEvent.click(screen.getByRole('button', { name: button }));
    expect((await screen.findByRole('dialog', { name: 'unsaved' })).textContent).toContain(
      'com_ui_agent_unsaved_leave_description',
    );
    fireEvent.click(screen.getByText('discard'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/assistants'));
  },
);

test('official agent saves before navigating to platform management without a scripted popup', async () => {
  const open = jestApi.spyOn(window, 'open');
  let resolve;
  const onSave = jestApi.fn(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const onClose = jestApi.fn();
  mount({ initial: agent, official: { busy: false, onSave, onClose } });
  fireEvent.change(screen.getByLabelText('com_ui_agent_modal_name'), {
    target: { value: '官方智能体' },
  });
  fireEvent.click(screen.getByRole('link', { name: 'com_ui_agent_manage_official_rateweave' }));
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(router.state.location.pathname).toBe('/edit');
  expect(screen.queryByRole('dialog', { name: 'unsaved' })).toBeNull();
  await act(async () => resolve());
  expect(router.state.location.pathname).toBe('/business-skills');
  expect(new URLSearchParams(router.state.location.search).get('scope')).toBe('PLATFORM');
  expect(new URLSearchParams(router.state.location.search).get('returnTo')).toBe(
    '/official-platform?tab=agents',
  );
  expect(open).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

test('dirty official editor still confirms before discarding on close', () => {
  const onClose = jestApi.fn();
  mount({ initial: agent, official: { busy: false, onSave: jestApi.fn(), onClose } });
  fireEvent.change(screen.getByLabelText('com_ui_agent_modal_name'), {
    target: { value: '再次修改' },
  });
  fireEvent.click(screen.getByText('close'));
  expect(screen.getByRole('dialog', { name: 'unsaved' })).toBeTruthy();
  fireEvent.click(screen.getByText('discard'));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('official save failure preserves the editor and does not open a blank tab', async () => {
  const open = jestApi.spyOn(window, 'open');
  const onClose = jestApi.fn();
  mount({
    initial: agent,
    official: {
      busy: false,
      onSave: jestApi.fn().mockRejectedValue(new Error('official save failed')),
      onClose,
    },
  });
  fireEvent.change(screen.getByLabelText('com_ui_agent_modal_name'), {
    target: { value: '未保存的官方智能体' },
  });
  fireEvent.click(screen.getByRole('link', { name: 'com_ui_agents_open 方案一' }));
  expect((await screen.findByRole('alert')).textContent).toBe('official save failed');
  expect(open).not.toHaveBeenCalled();
  expect(router.state.location.pathname).toBe('/edit');
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByLabelText('com_ui_agent_modal_name').value).toBe('未保存的官方智能体');
});

test.each([
  [false, 'management'],
  [false, 'plan'],
  [true, 'management'],
  [true, 'plan'],
])(
  'incomplete editor opens %s %s in the same tab and restores the draft on return',
  (isOfficial, action) => {
    const open = jestApi.spyOn(window, 'open');
    const onSave = jestApi.fn();
    mount(isOfficial ? { official: { busy: false, onSave, onClose: jestApi.fn() } } : {});
    const name = screen.getByLabelText('com_ui_agent_modal_name');
    fireEvent.change(name, { target: { value: '未选模型的草稿' } });
    const management = screen.getByRole('link', {
      name: isOfficial ? 'com_ui_agent_manage_official_rateweave' : 'com_ui_agent_manage_rateweave',
    });
    const link =
      action === 'management'
        ? management
        : screen.getByRole('link', { name: 'com_ui_agents_open 方案一' });
    expect(link.target).toBe('');
    fireEvent.click(link);
    expect(router.state.location.pathname).toBe(
      action === 'management' ? '/business-skills' : '/business-skills/plan-1',
    );
    expect(new URLSearchParams(router.state.location.search).get('scope')).toBe(
      isOfficial ? 'PLATFORM' : 'TENANT',
    );
    expect(create).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'unsaved' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'back editor' }));
    expect(screen.getByLabelText('com_ui_agent_modal_name').value).toBe('未选模型的草稿');
    expect(router.state.location.pathname).toBe(
      isOfficial ? '/official-platform' : '/assistants/builder',
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'unsaved' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'close' }));
    expect(screen.getByRole('dialog', { name: 'unsaved' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'discard' }));
    expect(sessionStorage.length).toBe(0);
  },
);

test('the temporary draft is not restored for a different user', () => {
  mount({});
  fireEvent.change(screen.getByLabelText('com_ui_agent_modal_name'), {
    target: { value: '用户私有草稿' },
  });
  fireEvent.click(screen.getByRole('link', { name: 'com_ui_agent_manage_rateweave' }));
  user = { id: 'another-user', tenantId: 'tenant' };
  fireEvent.click(screen.getByRole('button', { name: 'back editor' }));
  expect(screen.getByLabelText('com_ui_agent_modal_name').value).toBe('');
});

test('draft storage failure stays in the editor and preserves the input', async () => {
  jestApi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('storage full');
  });
  mount({});
  fireEvent.change(screen.getByLabelText('com_ui_agent_modal_name'), {
    target: { value: '不可丢失的草稿' },
  });
  fireEvent.click(screen.getByRole('link', { name: 'com_ui_agent_manage_rateweave' }));
  expect((await screen.findByRole('alert')).textContent).toBe('storage full');
  expect(router.state.location.pathname).toBe('/edit');
  expect(screen.getByLabelText('com_ui_agent_modal_name').value).toBe('不可丢失的草稿');
});
