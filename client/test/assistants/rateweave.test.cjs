const { jest: jestApi } = require('@jest/globals');
const React = require('react');
const { render, screen, fireEvent, cleanup, waitFor } = require('@testing-library/react');
const { MemoryRouter, useLocation } = require('react-router-dom');
const { BUILTIN_REPORT_TOOLS } = require('@lorehelm/data-provider');

const save = jestApi.fn(async ({ data }) => ({ id: 'agent-preview', ...data }));
const skills = Array.from({ length: 4 }, (_, index) => ({
  _id: `plan-${index + 1}`,
  name: `方案 ${index + 1}`,
  description: '方案说明',
}));
jestApi.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: { id: 'author', tenantId: 'tenant' } }),
  useLocalize: () => (key) => key,
  useSelectAgent: () => ({ onSelect: jestApi.fn() }),
}));
jestApi.mock('~/utils', () => ({ cn: jestApi.requireActual('../../src/utils/cn').default }));
jestApi.mock('~/hooks/Nav/useDraftBlocker', () => () => ({ state: 'unblocked' }));
jestApi.mock('~/data-provider', () => ({
  useCreateAgentMutation: () => ({ mutateAsync: save }),
  useUpdateAgentMutation: () => ({ mutateAsync: save }),
  useBusinessSkillsQuery: () => ({ isSuccess: true, data: { skills } }),
  useBusinessSkillBindingSummariesQuery: () => ({ data: { skills: [] } }),
  useBusinessSkillManagementQuery: () => ({ data: { tenant: true } }),
  useWorkflowToolCatalogQuery: () => ({
    isSuccess: true,
    data: { tools: BUILTIN_REPORT_TOOLS.map((ref) => ({ ref, dependency: { status: 'READY' } })) },
  }),
}));
jestApi.mock('@lorehelm/client', () => ({
  Button: ({ variant, size, asChild, children, ...props }) =>
    asChild ? React.cloneElement(children, props) : <button {...props}>{children}</button>,
  Input: React.forwardRef((props, ref) => <input {...props} ref={ref} />),
  Spinner: () => null,
}));
jestApi.mock(
  '~/components/Agents/Center/WorkbenchShell',
  () =>
    ({ children, footer, className }) => (
      <div role="dialog" className={className}>
        {children}
        {footer}
      </div>
    ),
);
jestApi.mock('~/components/Agents/Center/Avatar', () => () => null);
jestApi.mock('~/components/BusinessSkills/Workflows/ModelConfig', () => () => null);
jestApi.mock('~/components/BusinessSkills/unsaved', () => () => null);
jestApi.mock('~/components/RemoteKnowledge/Selection', () => () => null);

const Editor = require('../../src/components/Agents/Center/RateWeaveEditor').default;
global.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
const agent = {
  id: 'agent-preview',
  name: '预览智能体',
  provider: 'openAI',
  model: 'preview-model',
  instructions: '前文后文',
  skillBindings: [],
  builtinTools: [],
  configVersion: 7,
};
afterEach(() => {
  cleanup();
  save.mockClear();
});
function mount() {
  function Location() {
    const location = useLocation();
    return <output data-testid="route">{location.pathname + location.search}</output>;
  }
  render(
    <MemoryRouter>
      <Editor agent={agent} />
      <Location />
    </MemoryRouter>,
  );
}

test('the compact plan action opens the selected plan and preserves the return destination', () => {
  mount();
  fireEvent.click(screen.getByRole('link', { name: 'com_ui_agents_open 方案 1' }));
  const route = screen.getByTestId('route').textContent;
  const [path, search] = route.split('?');
  expect(path).toBe('/business-skills/plan-1');
  expect(new URLSearchParams(search).get('scope')).toBe('TENANT');
  expect(new URLSearchParams(search).get('returnTo')).toBe('/assistants/agent-preview/edit');
});

test('runtime variables insert at the caret, replace a selection, and persist as template text', async () => {
  mount();
  const textarea = screen.getByLabelText('com_ui_agent_system_prompt');
  textarea.focus();
  textarea.setSelectionRange(2, 2);
  fireEvent.select(textarea);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_agent_insert_runtime_variable' }));
  expect(
    screen.getByRole('button', { name: 'com_ui_special_var_current_time {{current_time}}' }),
  ).toBeTruthy();
  expect(
    screen.getByRole('button', {
      name: 'com_ui_special_var_current_datetime {{current_datetime}}',
    }),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', { name: 'com_ui_special_var_current_date {{current_date}}' }),
  );
  expect(textarea.value).toBe('前文{{current_date}}后文');
  await waitFor(() => expect(document.activeElement).toBe(textarea));
  textarea.setSelectionRange(textarea.value.length - 2, textarea.value.length);
  fireEvent.select(textarea);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_agent_insert_runtime_variable' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_special_var_timezone {{timezone}}' }));
  expect(textarea.value).toBe('前文{{current_date}}{{timezone}}');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_agent_save_configuration' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0]).toMatchObject({
    agent_id: agent.id,
    data: { instructions: textarea.value, expectedConfigVersion: 7 },
  });
});

test('small plan and plugin cards preserve the plan limit and report tool bindings', async () => {
  mount();
  for (let i = 1; i <= 3; i++)
    fireEvent.click(screen.getByRole('checkbox', { name: `方案 ${i} 方案说明` }));
  expect(screen.getByRole('checkbox', { name: '方案 4 方案说明' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox', { name: 'com_ui_agent_report_plugin' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_agent_save_configuration' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0][0].data).toMatchObject({
    skillBindings: [{ skillId: 'plan-1' }, { skillId: 'plan-2' }, { skillId: 'plan-3' }],
    builtinTools: [...BUILTIN_REPORT_TOOLS],
  });
});
