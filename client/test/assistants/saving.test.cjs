const { jest: jestApi, afterEach, beforeEach, test, expect } = require('@jest/globals');
const React = require('react');
const { RecoilRoot } = require('recoil');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const {
  render,
  renderHook,
  cleanup,
  screen,
  fireEvent,
  waitFor,
  act,
} = require('@testing-library/react');
const toast = jestApi.fn();
jestApi.mock('@lorehelm/data-provider', () => {
  const actual = jestApi.requireActual('@lorehelm/data-provider');
  return { ...actual, dataService: { ...actual.dataService } };
});
jestApi.mock('@lorehelm/client', () => ({
  Button: ({ children, variant: _variant, size: _size, ...props }) => (
    <button {...props}>{children}</button>
  ),
  Spinner: () => <span>Loading</span>,
  Input: require('../../../packages/client/src/components/Input').Input,
  useToastContext: () => ({ showToast: toast }),
}));
jestApi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language: 'zh-Hans' } }),
}));
jestApi.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'admin', tenantId: 'tenant-a', role: 'ADMIN' } }),
}));
jestApi.mock('~/hooks', () => ({
  useLocalize: () => (key, options) => options?.defaultValue ?? key,
  useAuthContext: require('../../src/hooks/AuthContext').useAuthContext,
  useSelectAgent: () => ({ onSelect: () => {} }),
  useAgentModelOptions: () => ({ models: {}, providers: [] }),
}));
jestApi.mock('~/hooks/useResourcePermissions', () => ({
  useResourcePermissions: () => ({ hasPermission: () => true, isLoading: false }),
}));
jestApi.mock('~/store', () => ({
  __esModule: true,
  default: {
    queriesEnabled: require('recoil').atom({ key: 'assistant-saving-enabled', default: true }),
  },
}));
jestApi.mock('~/utils', () => ({
  ...jestApi.requireActual('../../src/utils/forms'),
  cn: jestApi.requireActual('../../src/utils/cn').default,
}));
jestApi.mock('~/data-provider', () => ({
  ...jestApi.requireActual('../../src/data-provider/Agents/queries'),
  ...jestApi.requireActual('../../src/data-provider/Agents/mutations'),
  ...jestApi.requireActual('../../src/data-provider/AgentCenter/queries'),
  ...jestApi.requireActual('../../src/data-provider/KnowledgeBases/queries'),
}));
jestApi.mock('~/Providers/AgentPanelContext', () => {
  const Context = React.createContext(null);
  return {
    TestProvider: ({ children, initialId }) => {
      const [agent_id, setCurrentAgentId] = React.useState(initialId);
      return (
        <Context.Provider value={{ agent_id, setCurrentAgentId }}>{children}</Context.Provider>
      );
    },
    useAgentPanelContext: () => React.useContext(Context),
  };
});
jestApi.mock('~/components/SidePanel/Agents/AgentConfig', () => ({
  __esModule: true,
  default: ({ configurationAfter }) => {
    const { register, setValue } = require('react-hook-form').useFormContext();
    const Conversation = jestApi.requireActual(
      '../../src/components/Agents/Center/Conversation',
    ).default;
    return (
      <>
        <input aria-label="名称" {...register('name')} />
        <input aria-label="模型" {...register('model')} />
        <button type="button" onClick={() => setValue('provider', 'openAI', { shouldDirty: true })}>
          选择服务
        </button>
        <button
          type="button"
          onClick={() => {
            setValue('avatar_file', new File(['image'], 'avatar.png'), { shouldDirty: true });
            setValue('avatar_action', 'upload', { shouldDirty: true });
          }}
        >
          更换头像
        </button>
        {configurationAfter}
        <Conversation />
      </>
    );
  },
}));
jestApi.mock('~/components/SidePanel/Agents/AgentFooter', () => ({
  __esModule: true,
  default: ({ createMutation, updateMutation, isAvatarUploading }) => (
    <button disabled={createMutation.isLoading || updateMutation.isLoading || isAvatarUploading}>
      保存
    </button>
  ),
}));
jestApi.mock('~/components/SidePanel/Agents/AgentSelect', () => ({
  __esModule: true,
  default: () => null,
}));
jestApi.mock('~/components/SidePanel/Agents/AgentPanelSkeleton', () => ({
  __esModule: true,
  default: () => <span>Loading</span>,
}));
jestApi.mock('~/components/SidePanel/Agents/Advanced/AdvancedPanel', () => ({
  __esModule: true,
  default: () => null,
}));
jestApi.mock('~/components/SidePanel/Agents/ModelPanel', () => ({
  __esModule: true,
  default: () => null,
}));

const { QueryKeys, dataService } = require('@lorehelm/data-provider');
const AgentPanel = require('../../src/components/SidePanel/Agents/AgentPanel').default;
const KnowledgeBaseBinding =
  require('../../src/components/Agents/Center/KnowledgeBaseBinding').default;
const { TestProvider } = require('../../src/Providers/AgentPanelContext');
const {
  useCreateAgentMutation,
  useDeleteAgentMutation,
  allAgentViewAndEditQueryKeys,
} = require('../../src/data-provider/Agents/mutations');
const baseAgent = {
  id: 'agent_a',
  _id: '000000000000000000000003',
  author: 'admin',
  name: '企业助手',
  version: 1,
  provider: 'openAI',
  model: 'model-a',
  sourceType: 'TENANT_MANAGED',
  tools: [],
  skillBindings: [],
};
global.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
const knowledge = {
  id: 'knowledge-a',
  name: '企业知识库',
  status: 'READY',
  embeddingFingerprint: 'fingerprint-a',
};
let bindings;
let clients = [];

beforeEach(() => {
  bindings = [];
  toast.mockClear();
  jestApi.spyOn(dataService, 'getAgentManagement').mockResolvedValue({ organization: true });
  jestApi.spyOn(dataService, 'getAgentById').mockResolvedValue(baseAgent);
  jestApi.spyOn(dataService, 'getExpandedAgentById').mockResolvedValue(baseAgent);
  jestApi.spyOn(dataService, 'listSharedKnowledgeBases').mockResolvedValue([knowledge]);
  jestApi
    .spyOn(dataService, 'listAgentKnowledgeBases')
    .mockImplementation(async () => [...bindings]);
  jestApi.spyOn(dataService, 'updateAgentKnowledgeBases').mockImplementation(async (_id, ids) => {
    bindings = ids.map((id) => ({ ...knowledge, id }));
    return [...bindings];
  });
  jestApi.spyOn(dataService, 'updateAgent').mockResolvedValue(baseAgent);
  jestApi.spyOn(dataService, 'createAgent').mockResolvedValue(baseAgent);
  jestApi
    .spyOn(dataService, 'uploadAgentAvatar')
    .mockResolvedValue({ ...baseAgent, avatar: { filepath: '/avatar-new.png' } });
});
afterEach(() => {
  cleanup();
  clients.forEach((client) => client.clear());
  clients = [];
  jestApi.restoreAllMocks();
});
function client() {
  const value = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log() {}, warn() {}, error() {} },
  });
  value.setQueryData([QueryKeys.agentManagement], { organization: true });
  clients.push(value);
  return value;
}
function Editor({ initialId = baseAgent.id, completed }) {
  const ref = React.useRef(null);
  return (
    <TestProvider initialId={initialId}>
      <AgentPanel
        simplified
        mcpAuthoringMode="organization"
        configurationAfter={<KnowledgeBaseBinding ref={ref} agentId={initialId} />}
        onPersisted={async (agent) => {
          if (!ref.current) throw new Error('Binding editor unmounted');
          await ref.current.persist(agent.id, agent.configVersion ?? 0);
          completed?.(agent);
        }}
      />
    </TestProvider>
  );
}
function mount(initialId = baseAgent.id, completed) {
  const value = client();
  const tree = (
    <RecoilRoot>
      <QueryClientProvider client={value}>
        <Editor initialId={initialId} completed={completed} />
      </QueryClientProvider>
    </RecoilRoot>
  );
  return { ...render(tree), client: value };
}
async function selectKnowledge() {
  await waitFor(() => expect(screen.getByLabelText('企业知识库')).toBeTruthy());
  fireEvent.click(screen.getByLabelText('企业知识库'));
}

test('the first knowledge-only save persists before the success toast and is selected after reopening', async () => {
  const completed = jestApi.fn();
  const first = mount(baseAgent.id, completed);
  await selectKnowledge();
  let finish;
  dataService.updateAgentKnowledgeBases.mockImplementationOnce(
    (_id, ids) =>
      new Promise((resolve) => {
        finish = () => {
          bindings = ids.map((id) => ({ ...knowledge, id }));
          resolve([...bindings]);
        };
      }),
  );
  fireEvent.click(screen.getByText('保存'));
  await waitFor(() => expect(finish).toBeDefined());
  expect(toast).not.toHaveBeenCalled();
  expect(completed).not.toHaveBeenCalled();
  await act(async () => finish());
  await waitFor(() => expect(completed).toHaveBeenCalledTimes(1));
  expect(dataService.updateAgentKnowledgeBases).toHaveBeenCalledWith(
    baseAgent.id,
    [knowledge.id],
    0,
  );
  expect(toast).toHaveBeenCalledWith({ message: '已更新', status: 'success' });
  first.unmount();
  mount();
  await waitFor(() => expect(screen.getByLabelText('企业知识库').checked).toBe(true));
});
test('saving an unchanged assistant reports Updated without a no-changes notice', async () => {
  mount();
  await waitFor(() => expect(screen.getByLabelText('名称').value).toBe(baseAgent.name));
  fireEvent.click(screen.getByText('保存'));
  await waitFor(() => expect(toast).toHaveBeenCalledWith({ message: '已更新', status: 'success' }));
  expect(dataService.updateAgentKnowledgeBases).not.toHaveBeenCalled();
  expect(JSON.stringify(toast.mock.calls)).not.toContain('com_ui_no_changes');
});

test('opening message and question UI reaches the real save payload and survives a refreshed editor', async () => {
  const first = mount();
  await waitFor(() => expect(screen.getByLabelText('名称').value).toBe(baseAgent.name));
  const greeting = '<img src=x onerror=alert(1)> 欢迎，请先选择要分析的数据。';
  fireEvent.change(screen.getByLabelText('com_ui_agents_greeting'), {
    target: { value: greeting },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_add' }));
  fireEvent.change(screen.getByLabelText('com_ui_agents_question_number'), {
    target: { value: '请分析本次受控测试数据' },
  });
  const persisted = {
    ...baseAgent,
    greeting,
    conversation_starters: ['请分析本次受控测试数据'],
    configVersion: 1,
  };
  dataService.updateAgent.mockResolvedValueOnce(persisted);
  fireEvent.click(screen.getByText('保存'));
  await waitFor(() =>
    expect(dataService.updateAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          greeting,
          conversation_starters: ['请分析本次受控测试数据'],
        }),
      }),
    ),
  );
  expect(document.querySelector('img')).toBeNull();
  first.unmount();
  dataService.getExpandedAgentById.mockResolvedValue(persisted);
  mount();
  await waitFor(() => expect(screen.getByLabelText('com_ui_agents_greeting').value).toBe(greeting));
  expect(screen.getByLabelText('com_ui_agents_question_number').value).toBe(
    '请分析本次受控测试数据',
  );
});

test('a refresh while editing keeps the original version; a conflict preserves the draft', async () => {
  dataService.getExpandedAgentById.mockResolvedValue({ ...baseAgent, configVersion: 3 });
  const mounted = mount();
  await waitFor(() => expect(screen.getByLabelText('名称').value).toBe(baseAgent.name));
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: '我的未保存草稿' } });
  await act(async () =>
    mounted.client.setQueryData([QueryKeys.agent, baseAgent.id, 'expanded'], {
      ...baseAgent,
      name: '另一位管理员的新配置',
      configVersion: 4,
    }),
  );
  dataService.updateAgent.mockRejectedValueOnce({
    response: { status: 409, data: { error: 'CONFIGURATION_CONFLICT' } },
  });
  fireEvent.click(screen.getByText('保存'));
  await waitFor(() =>
    expect(dataService.updateAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: '我的未保存草稿', expectedConfigVersion: 3 }),
      }),
    ),
  );
  expect(screen.getByLabelText('名称').value).toBe('我的未保存草稿');
  await waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'error',
        message: expect.stringContaining('当前草稿已保留'),
      }),
    ),
  );
});
test('a catalog refresh cannot silently discard selected knowledge before saving', async () => {
  const first = mount();
  await selectKnowledge();
  await act(async () => {
    first.client.setQueryData(
      [QueryKeys.knowledgeBases, 'TENANT_SHARED', 'tenant-a', 'admin'],
      [{ ...knowledge, status: 'REINDEXING' }],
    );
  });
  fireEvent.click(screen.getByText('保存'));
  await waitFor(() =>
    expect(dataService.updateAgentKnowledgeBases).toHaveBeenCalledWith(
      baseAgent.id,
      [knowledge.id],
      0,
    ),
  );
  expect(dataService.updateAgentKnowledgeBases).not.toHaveBeenCalledWith(baseAgent.id, [], 0);
});
test('unchecking the existing knowledge saves an explicit empty binding list', async () => {
  bindings = [knowledge];
  mount();
  await waitFor(() => expect(screen.getByLabelText('企业知识库').checked).toBe(true));
  fireEvent.click(screen.getByLabelText('企业知识库'));
  fireEvent.click(screen.getByText('保存'));
  await waitFor(() =>
    expect(dataService.updateAgentKnowledgeBases).toHaveBeenCalledWith(baseAgent.id, [], 0),
  );
  await waitFor(() => expect(toast).toHaveBeenCalledWith({ message: '已更新', status: 'success' }));
});
test('changing only the avatar plus knowledge does not bypass the knowledge save', async () => {
  dataService.updateAgent.mockResolvedValueOnce({ ...baseAgent, configVersion: 1 });
  dataService.uploadAgentAvatar.mockResolvedValueOnce({
    ...baseAgent,
    configVersion: 2,
    avatar: { filepath: '/avatar-new.png' },
  });
  mount();
  await selectKnowledge();
  fireEvent.click(screen.getByText('更换头像'));
  fireEvent.click(screen.getByText('保存'));
  await waitFor(() => expect(dataService.uploadAgentAvatar).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(dataService.updateAgentKnowledgeBases).toHaveBeenCalledWith(
      baseAgent.id,
      [knowledge.id],
      2,
    ),
  );
  await waitFor(() => expect(toast).toHaveBeenCalledWith({ message: '已更新', status: 'success' }));
});
test('new assistant binds knowledge exactly once before switching to persisted edit state', async () => {
  const completed = jestApi.fn();
  mount(null, completed);
  await selectKnowledge();
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: '新企业助手' } });
  fireEvent.change(screen.getByLabelText('模型'), { target: { value: 'model-a' } });
  fireEvent.click(screen.getByText('选择服务'));
  fireEvent.click(screen.getByText('保存'));
  await waitFor(() => expect(completed).toHaveBeenCalledTimes(1));
  expect(dataService.createAgent).toHaveBeenCalledTimes(1);
  expect(dataService.updateAgentKnowledgeBases).toHaveBeenCalledTimes(1);
  expect(dataService.updateAgentKnowledgeBases).toHaveBeenCalledWith(
    baseAgent.id,
    [knowledge.id],
    0,
  );
});
test('a new assistant avatar passes its resulting revision to the knowledge binding', async () => {
  const completed = jestApi.fn();
  dataService.uploadAgentAvatar.mockResolvedValueOnce({
    ...baseAgent,
    configVersion: 1,
    avatar: { filepath: '/avatar-new.png' },
  });
  mount(null, completed);
  await selectKnowledge();
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: '新企业助手' } });
  fireEvent.change(screen.getByLabelText('模型'), { target: { value: 'model-a' } });
  fireEvent.click(screen.getByText('选择服务'));
  fireEvent.click(screen.getByText('更换头像'));
  fireEvent.click(screen.getByText('保存'));
  await waitFor(() => expect(completed).toHaveBeenCalledTimes(1));
  expect(dataService.uploadAgentAvatar).toHaveBeenCalledTimes(1);
  expect(dataService.updateAgentKnowledgeBases).toHaveBeenCalledWith(
    baseAgent.id,
    [knowledge.id],
    1,
  );
});
test('failed initial binding keeps the selection and retries using the created assistant rather than creating another', async () => {
  const completed = jestApi.fn();
  mount(null, completed);
  await selectKnowledge();
  fireEvent.change(screen.getByLabelText('名称'), { target: { value: '新企业助手' } });
  fireEvent.change(screen.getByLabelText('模型'), { target: { value: 'model-a' } });
  fireEvent.click(screen.getByText('选择服务'));
  dataService.updateAgentKnowledgeBases.mockRejectedValueOnce(new Error('Connection failed'));
  fireEvent.click(screen.getByText('保存'));
  await waitFor(() =>
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'error', message: expect.stringContaining('已保留勾选') }),
    ),
  );
  expect(completed).not.toHaveBeenCalled();
  expect(screen.getByLabelText('企业知识库').checked).toBe(true);
  await waitFor(() => expect(screen.getByText('保存').disabled).toBe(false));
  fireEvent.click(screen.getByText('保存'));
  await waitFor(() => expect(completed).toHaveBeenCalledTimes(1));
  expect(dataService.createAgent).toHaveBeenCalledTimes(1);
  expect(dataService.updateAgent).toHaveBeenCalledTimes(1);
  expect(dataService.updateAgentKnowledgeBases).toHaveBeenCalledTimes(2);
});
test.each([0, 1, 2])(
  'create callback is awaited exactly once with %i cached legacy lists',
  async (count) => {
    const value = client();
    for (const key of allAgentViewAndEditQueryKeys.slice(0, count))
      value.setQueryData([QueryKeys.agents, key], { data: [] });
    let finish;
    const callback = jestApi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { result } = renderHook(() => useCreateAgentMutation({ onSuccess: callback }), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={value}>{children}</QueryClientProvider>
      ),
    });
    let saving;
    await act(async () => {
      saving = result.current.mutateAsync({
        name: '企业助手',
        model: 'model-a',
        provider: 'openAI',
      });
    });
    await waitFor(() => expect(callback).toHaveBeenCalledTimes(1));
    expect(result.current.isLoading).toBe(true);
    await act(async () => {
      finish();
      await saving;
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  },
);

test.each([0, 1, 2])(
  'delete updates paginated catalogs and inventory once with %i legacy cache keys',
  async (count) => {
    const value = client();
    const remaining = { ...baseAgent, id: 'agent_kept' };
    const keys = [
      { limit: 100, requiredPermission: 1 },
      { limit: 100, requiredPermission: 4 },
      ...allAgentViewAndEditQueryKeys.slice(0, count),
    ];
    for (const key of keys)
      value.setQueryData([QueryKeys.agents, key], { data: [baseAgent, remaining] });
    value.setQueryData([QueryKeys.agentInventory], { agents: [baseAgent, remaining] });
    value.setQueryData([QueryKeys.agent, baseAgent.id], baseAgent);
    jestApi.spyOn(dataService, 'deleteAgent').mockResolvedValue(undefined);
    const onSuccess = jestApi.fn();
    const { result } = renderHook(() => useDeleteAgentMutation({ onSuccess }), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={value}>{children}</QueryClientProvider>
      ),
    });
    await act(async () => {
      await result.current.mutateAsync({ agent_id: baseAgent.id });
    });
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(dataService.deleteAgent).toHaveBeenCalledWith({ agent_id: baseAgent.id });
    for (const key of keys)
      expect(value.getQueryData([QueryKeys.agents, key]).data.map((a) => a.id)).toEqual([
        'agent_kept',
      ]);
    expect(value.getQueryData([QueryKeys.agentInventory]).agents.map((a) => a.id)).toEqual([
      'agent_kept',
    ]);
    expect(value.getQueryData([QueryKeys.agent, baseAgent.id])).toBeUndefined();
  },
);
test('rejected agent deletion preserves cached cards and forwards the error once', async () => {
  const value = client();
  const key = [QueryKeys.agents, { limit: 100, requiredPermission: 1 }];
  value.setQueryData(key, { data: [baseAgent] });
  const denied = new Error('Permission revoked');
  jestApi.spyOn(dataService, 'deleteAgent').mockRejectedValue(denied);
  const onError = jestApi.fn(),
    onSuccess = jestApi.fn();
  const { result } = renderHook(() => useDeleteAgentMutation({ onError, onSuccess }), {
    wrapper: ({ children }) => <QueryClientProvider client={value}>{children}</QueryClientProvider>,
  });
  await act(async () => {
    await expect(result.current.mutateAsync({ agent_id: baseAgent.id })).rejects.toBe(denied);
  });
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onSuccess).not.toHaveBeenCalled();
  expect(value.getQueryData(key).data).toEqual([baseAgent]);
});
