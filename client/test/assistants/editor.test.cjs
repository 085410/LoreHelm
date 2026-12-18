const { jest: jestApi, afterEach, test, expect } = require('@jest/globals');
const React = require('react');
const axios = require('axios');
const { RecoilRoot } = require('recoil');
const { QueryClient, QueryClientProvider, useMutation } = require('@tanstack/react-query');
const { FormProvider, useFormContext, Controller, useWatch } = require('react-hook-form');
const { render, cleanup, screen, waitFor, act, fireEvent } = require('@testing-library/react');
const { QueryKeys, PermissionBits, EModelEndpoint } = require('@lorehelm/data-provider');

jestApi.mock('~/store', () => ({
  __esModule: true,
  default: {
    queriesEnabled: require('recoil').atom({ key: 'assistant-fixture-enabled', default: true }),
  },
}));
jestApi.mock('~/data-provider', () => ({
  ...jestApi.requireActual('../../src/data-provider/Agents/queries'),
  ...jestApi.requireActual('../../src/data-provider/AgentCenter/queries'),
}));
let fixtureCanEdit = true;
let fixtureUserId = 'fixture-author';
jestApi.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: fixtureUserId } }),
}));
jestApi.mock('~/hooks/useResourcePermissions', () => ({
  useResourcePermissions: () => ({ hasPermission: () => fixtureCanEdit, isLoading: false }),
}));
jestApi.mock('~/hooks', () => ({
  useLocalize: () => (key) => key,
  useAgentDefaultPermissionLevel: () => PermissionBits.EDIT,
}));
jestApi.mock('~/utils', () => ({
  ...jestApi.requireActual('../../src/utils/forms'),
  cn: jestApi.requireActual('../../src/utils/cn').default,
}));
jestApi.mock('@lorehelm/client', () => ({ ControlCombobox: () => null }));

const useAgentEditor = require('../../src/hooks/Agents/useAgentEditor').default;
const AgentSelect = require('../../src/components/SidePanel/Agents/AgentSelect').default;
const useAgentForm = require('../../src/hooks/Agents/useAgentForm').default;
const Instructions = require('../../src/components/SidePanel/Agents/Instructions').default;
global.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
const { invalidateAgentStateQueries } = require('../../src/hooks/Agents/useAgentStateEvents');

const persistedAgent = {
  id: 'agent_shared',
  _id: '000000000000000000000001',
  name: '企业助手',
  author: 'fixture-author',
  description: '多个管理员共享的企业助手',
  model_parameters: { temperature: 0.7 },
  instructions: '企业共享系统提示词',
  provider: 'openAI',
  model: 'shared-model',
  sourceType: 'TENANT_MANAGED',
  tools: [],
  skillBindings: [],
  avatar: { filepath: '/images/creator/avatar.png' },
};
let clients = [];

function Fields() {
  const { control } = useFormContext();
  const model = useWatch({ control, name: 'model' });
  const avatar = useWatch({ control, name: 'avatar_preview' });
  const id = useWatch({ control, name: 'id' });
  return (
    <>
      <Controller
        name="name"
        control={control}
        render={({ field }) => <input aria-label="名称" {...field} value={field.value ?? ''} />}
      />
      <Controller
        name="description"
        control={control}
        render={({ field }) => <input aria-label="描述" {...field} value={field.value ?? ''} />}
      />
      <Instructions simplified />
      <output data-testid="model">{model}</output>
      <output data-testid="avatar">{avatar}</output>
      <button>{id ? '保存' : '创建'}</button>
    </>
  );
}

function Editor({ waitForConfig = true }) {
  const [id, setId] = React.useState('agent_shared');
  const { agentQuery, isLoading, canEdit } = useAgentEditor(id);
  if (isLoading && waitForConfig) return <span>正在加载</span>;
  if (!isLoading && (!canEdit || agentQuery.isError || !agentQuery.data))
    return <span>无法加载助手配置</span>;
  return (
    <>
      <button onClick={() => setId('agent_second')}>切换助手</button>
      <LoadedEditor setId={setId} agentQuery={agentQuery} loading={isLoading} />
    </>
  );
}

function LoadedEditor({ setId, agentQuery, loading }) {
  const methods = useAgentForm(agentQuery);
  const mutation = useMutation(async () => persistedAgent);
  return (
    <FormProvider {...methods}>
      <AgentSelect setCurrentAgentId={setId} createMutation={mutation} hideControl />
      {loading ? <span>正在加载</span> : <Fields />}
    </FormProvider>
  );
}

function mountEditor({ preloaded, waitForConfig = true, strict = false } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => {} },
  });
  clients.push(client);
  client.setQueryData([QueryKeys.endpoints], { [EModelEndpoint.agents]: {} });
  if (preloaded) {
    client.setQueryData([QueryKeys.agentManagement], { organization: true, platform: false });
    client.setQueryData([QueryKeys.agent, preloaded.id], preloaded);
    client.setQueryData([QueryKeys.agent, preloaded.id, 'expanded'], preloaded);
  }
  const tree = (
    <RecoilRoot>
      <QueryClientProvider client={client}>
        <Editor waitForConfig={waitForConfig} />
      </QueryClientProvider>
    </RecoilRoot>
  );
  render(strict ? <React.StrictMode>{tree}</React.StrictMode> : tree);
  return client;
}

afterEach(() => {
  cleanup();
  clients.forEach((client) => client.clear());
  clients = [];
  jestApi.restoreAllMocks();
  fixtureCanEdit = true;
  fixtureUserId = 'fixture-author';
});

test('an editor with actual EDIT permission loads the basic identity before full configuration', async () => {
  let resolveAgent;
  const http = jestApi.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/management')) return { data: { organization: true, platform: false } };
    if (url.endsWith('/expanded'))
      return await new Promise((resolve) => {
        resolveAgent = resolve;
      });
    if (url === '/api/agents/agent_shared') return { data: persistedAgent };
    throw new Error(`Unexpected request: ${url}`);
  });
  mountEditor();
  expect(screen.getByText('正在加载')).toBeTruthy();
  expect(screen.queryByText('创建')).toBeNull();
  await waitFor(() => expect(resolveAgent).toBeDefined());
  await act(async () => resolveAgent({ data: persistedAgent }));
  await waitFor(() => expect(screen.getByLabelText('名称').value).toBe(persistedAgent.name));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  expect(screen.getByLabelText('com_ui_agent_system_prompt').value).toBe(
    persistedAgent.instructions,
  );
  expect(screen.getByTestId('model').textContent).toBe(persistedAgent.model);
  expect(screen.getByTestId('avatar').textContent).toBe(persistedAgent.avatar.filepath);
  expect(screen.getByText('保存')).toBeTruthy();
  expect(screen.queryByText('创建')).toBeNull();
  expect(http.mock.calls.map(([url]) => url)).toEqual([
    '/api/agents/agent_shared',
    '/api/agents/agent_shared/expanded',
  ]);
});

test('tenant update invalidation refreshes clean fields and keeps unsaved edits', async () => {
  let agent = persistedAgent;
  jestApi.spyOn(axios, 'get').mockImplementation(async (url) => ({
    data: url.endsWith('/management') ? { organization: true, platform: false } : agent,
  }));
  const client = mountEditor();
  await waitFor(() => expect(screen.getByLabelText('名称').value).toBe(persistedAgent.name));
  client.setQueryData([QueryKeys.agentKnowledgeBases, persistedAgent.id], []);
  agent = { ...agent, name: '另一位管理员保存的名称', instructions: '同步提示词' };
  await act(async () => invalidateAgentStateQueries(client));
  await waitFor(() => expect(screen.getByLabelText('名称').value).toBe(agent.name));
  expect(screen.getByLabelText('com_ui_agent_system_prompt').value).toBe(agent.instructions);
  expect(
    client.getQueryState([QueryKeys.agentKnowledgeBases, persistedAgent.id]).isInvalidated,
  ).toBe(true);

  fireEvent.change(screen.getByLabelText('名称'), { target: { value: '未保存的草稿' } });
  agent = { ...agent, name: '新的远端名称', instructions: '新的远端提示词' };
  await act(async () => invalidateAgentStateQueries(client));
  await waitFor(() =>
    expect(screen.getByLabelText('com_ui_agent_system_prompt').value).toBe(agent.instructions),
  );
  expect(screen.getByLabelText('名称').value).toBe('未保存的草稿');
  expect(screen.getByText('保存')).toBeTruthy();
});

test('failed full configuration loading never becomes a blank create form', async () => {
  jestApi.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/management')) return { data: { organization: true, platform: false } };
    throw new Error('Service unavailable');
  });
  mountEditor();
  await waitFor(() => expect(screen.getByText('无法加载助手配置')).toBeTruthy());
  expect(screen.queryByText('创建')).toBeNull();
  expect(screen.queryByLabelText('名称')).toBeNull();
});

test('a use-only account cannot fetch management configuration', async () => {
  fixtureCanEdit = false;
  const http = jestApi.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/management')) return { data: { organization: false, platform: false } };
    throw new Error('Forbidden');
  });
  mountEditor();
  await waitFor(() => expect(screen.getByText('无法加载助手配置')).toBeTruthy());
  expect(http.mock.calls.some(([url]) => url.endsWith('/expanded'))).toBe(false);
});

test('a tenant administrator cannot fetch another author’s editable configuration', async () => {
  fixtureUserId = 'fixture-admin';
  const http = jestApi.spyOn(axios, 'get').mockResolvedValue({ data: persistedAgent });
  mountEditor();
  await waitFor(() => expect(screen.getByText('无法加载助手配置')).toBeTruthy());
  expect(http.mock.calls.some(([url]) => url.endsWith('/expanded'))).toBe(false);
});

test('cached configuration renders controlled inputs on the first mount, including StrictMode', async () => {
  jestApi.spyOn(axios, 'get').mockResolvedValue({ data: persistedAgent });
  mountEditor({ preloaded: persistedAgent, strict: true });
  expect(screen.getByLabelText('名称').value).toBe(persistedAgent.name);
  expect(screen.getByLabelText('描述').value).toBe(persistedAgent.description);
  expect(screen.getByLabelText('com_ui_agent_system_prompt').value).toBe(
    persistedAgent.instructions,
  );
  expect(screen.getByTestId('model').textContent).toBe(persistedAgent.model);
  expect(screen.getByText('保存')).toBeTruthy();
  await waitFor(() => expect(screen.queryByText('创建')).toBeNull());
});

test('an already mounted form hydrates controlled fields after configuration arrives', async () => {
  let resolveAgent;
  jestApi.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/management')) return { data: { organization: true, platform: false } };
    if (!url.endsWith('/expanded')) return { data: persistedAgent };
    return await new Promise((resolve) => {
      resolveAgent = resolve;
    });
  });
  mountEditor({ waitForConfig: false });
  await waitFor(() => expect(resolveAgent).toBeDefined());
  await act(async () => resolveAgent({ data: persistedAgent }));
  await waitFor(() => expect(screen.getByLabelText('名称').value).toBe(persistedAgent.name));
  expect(screen.getByLabelText('com_ui_agent_system_prompt').value).toBe(
    persistedAgent.instructions,
  );
  expect(screen.getByText('保存')).toBeTruthy();
});

test('switching to another cached assistant replaces the previous assistant’s draft', async () => {
  const second = {
    ...persistedAgent,
    id: 'agent_second',
    name: '第二个企业助手',
    instructions: '第二个助手的提示词',
    model: 'second-model',
    avatar: null,
  };
  jestApi.spyOn(axios, 'get').mockImplementation(async (url) => ({
    data: url.includes('/agent_second/') ? second : persistedAgent,
  }));
  const client = mountEditor({ preloaded: persistedAgent });
  client.setQueryData([QueryKeys.agent, second.id], second);
  client.setQueryData([QueryKeys.agent, second.id, 'expanded'], second);
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: '第一个助手的草稿' } });
  fireEvent.click(screen.getByText('切换助手'));
  await waitFor(() => expect(screen.getByLabelText('名称').value).toBe(second.name));
  expect(screen.getByLabelText('com_ui_agent_system_prompt').value).toBe(second.instructions);
  expect(screen.getByTestId('model').textContent).toBe(second.model);
  expect(screen.getByTestId('avatar').textContent).toBe('');
  expect(screen.getByText('保存')).toBeTruthy();
});
