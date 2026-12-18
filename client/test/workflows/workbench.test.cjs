/* global jest,test,expect,beforeEach,afterEach */
const React = require('react');
const axios = require('axios');
const { render, screen, fireEvent, cleanup, waitFor, within } = require('@testing-library/react');
const { createMemoryRouter, RouterProvider } = require('react-router-dom');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { I18nextProvider } = require('react-i18next');
const i18next = require('i18next');
global.Request = require('cross-fetch').Request;
Element.prototype.scrollIntoView = () => {};
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
jest.mock('~/hooks', () => ({
  useLocalize: jest.requireActual('../../src/hooks/useLocalize').default,
  useAuthContext: () => ({ user: { id: 'owner', tenantId: 'tenant' } }),
}));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'owner', tenantId: 'tenant' } }),
}));
jest.mock('~/utils', () => ({
  cn: jest.requireActual('../../src/utils/cn').default,
  renderAgentAvatar: () => <span>avatar</span>,
}));
jest.mock('~/data-provider', () => ({
  ...jest.requireActual('../../src/data-provider/Workflows/queries'),
  useGetFileConfig: () => ({ data: undefined }),
  useUploadAgentPortraitMutation: () =>
    jest.requireActual('@tanstack/react-query').useMutation(
      jest.requireActual('@lorehelm/data-provider').dataService.uploadAgentAvatarAsset,
    ),
  useCreateAgentMutation: () =>
    jest
      .requireActual('@tanstack/react-query')
      .useMutation(jest.requireActual('@lorehelm/data-provider').dataService.createAgent),
}));
jest.mock('../../src/components/Chat/Messages/Content/FileAttachmentCard', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../../src/components/Chat/Messages/Content/Parts/LogLink', () => ({
  useAttachmentLink: () => ({ handleDownload: () => {} }),
}));
const Editor = require('../../src/components/Agents/Center/WorkbenchEditor').default;
const Create = require('../../src/components/Agents/Center/CreateWorkbench').default;
const {
  editorDraftKey,
  updateEditorWorkflow,
} = require('../../src/components/Agents/Center/session');
const original = axios.defaults.adapter;
let wb,
  calls,
  conflict,
  clients = [],
  debugResult,
  targetsFailure,
  publishError,
  resolveTargets;
const wf = '10000000-0000-4000-8000-000000000001';
const portraitEndpoint = '/api/files/images/agent-avatar';
const stagedAvatar = require('@lorehelm/data-provider').agentAvatarUploadSchema.parse({
  kind: 'upload',
  fileId: '50000000-0000-4000-8000-000000000001',
  filepath: '/images/draft-portrait.png',
  source: 'local',
});
const clone = (value) => JSON.parse(JSON.stringify(value));
const targets = [
  {
    nodeId: 'extract',
    name: 'Parameter reader',
    type: 'llm',
    promptRole: 'parameter_extraction',
    hasOutputSchema: true,
  },
  {
    nodeId: 'task',
    name: 'Business planner',
    type: 'agent',
    promptRole: 'task',
    hasOutputSchema: false,
  },
  {
    nodeId: 'report',
    name: 'Report writer',
    type: 'llm',
    promptRole: 'report',
    hasOutputSchema: false,
  },
];
beforeEach(() => {
  sessionStorage.clear();
  calls = [];
  conflict = false;
  targetsFailure = false;
  publishError = undefined;
  resolveTargets = undefined;
  wb = {
    assistantId: 'owned-agent',
    revision: 1,
    updatedAt: '2026-10-30',
    config: {
      mode: 'workflow',
      name: 'Draft agent',
      description: '',
      greeting: 'Welcome',
      conversation_starters: [],
      avatar: { kind: 'existing' },
      prompts: {
        goal: 'Original goal',
        workflowInstructions: 'Extract parameters',
        outputPreferences: 'Professional output',
        constraints: 'Never invent data',
      },
      promptBindings: {
        goalNodeIds: ['task'],
        inputNodeIds: ['extract'],
        outputNodeIds: ['report'],
        constraintNodeIds: ['task'],
      },
      workflow: { kind: 'published', workflowId: wf, versionId: 'v1' },
    },
    published: {
      publicationId: 'p1',
      revision: 1,
      mode: 'workflow',
      publishedAt: '2026-10-30',
      workflowId: wf,
      versionId: 'v1',
    },
  };
  debugResult = {
    runId: '20000000-0000-4000-8000-000000000001',
    status: 'SUCCEEDED',
    text: 'Streamed report',
    files: [],
    conversationId: '30000000-0000-4000-8000-000000000001',
    versionId: 'debug-v1',
    draftRevision: 2,
  };
  axios.defaults.adapter = async (config) => {
    const path = new URL(config.url, 'http://fixture').pathname;
    const body = path === portraitEndpoint
      ? { filename: config.data.get('file').name }
      : config.data ? JSON.parse(config.data) : {};
    calls.push({ method: config.method, path, body });
    let data;
    if (path === portraitEndpoint) data = stagedAvatar;
    else if (path === '/api/agents') data = { id: 'owned-agent', name: 'Created draft' };
    else if (path.endsWith('/cancel')) data = { requested: true };
    else if (path.endsWith('/targets')) {
      if (targetsFailure) throw new Error('Targets unavailable');
      data = resolveTargets
        ? await new Promise((resolve) => {
            resolveTargets.current = resolve;
          })
        : { targets };
    } else if (path.endsWith('/workbench/debug')) {
      const first =
        JSON.stringify({
          type: 'event',
          event: {
            runId: debugResult.runId,
            sequence: 1,
            type: 'node',
            nodeId: 'task',
            status: 'RUNNING',
            occurredAt: '2026-10-30',
          },
        }) +
        '\n' +
        JSON.stringify({ type: 'text', text: 'Streamed' }) +
        '\n';
      config.onDownloadProgress?.({ event: { currentTarget: { responseText: first } } });
      data = first + JSON.stringify({ type: 'result', result: debugResult }) + '\n';
    } else if (path.endsWith('/workbench/publish')) {
      if (publishError) {
        const error = new Error('Publish rejected');
        error.response = { status: 400, data: publishError };
        throw error;
      }
      wb.published = { ...wb.published, revision: wb.revision };
      data = { workbench: clone(wb) };
    } else if (path.endsWith('/workbench')) {
      if (config.method === 'put') {
        if (conflict || body.expectedRevision !== wb.revision) {
          const error = new Error('Conflict');
          error.response = { status: 409, data: { error: 'WORKBENCH_REVISION_CONFLICT' } };
          throw error;
        }
        wb = { ...wb, revision: wb.revision + 1, config: body.config };
      }
      data = { workbench: clone(wb) };
    } else if (path === '/api/workflows')
      data = { workflows: [{ workflowId: wf, name: 'Owned flow', revision: 1 }] };
    else if (path.endsWith('/reusable')) data = { workflows: [] };
    else if (path.endsWith('/versions')) data = { versions: [{versionId:'v1',workflowId:wf,version:1,name:'Released flow',purpose:'release',publishedAt:'2026-10-30',definition:{schemaVersion:1,nodes:targets.map(node=>({id:node.nodeId,name:node.name,type:node.type,inputs:{},config:{prompt:''}})),edges:[]}}] };
    else if (path === `/api/workflows/${wf}`)
      data = {
        workflow: {
          workflowId: wf,
          name: 'Owned flow',
          revision: 1,
          definition: {
            schemaVersion: 1,
            nodes: targets.map((node) => ({
              id: node.nodeId,
              name: node.name,
              type: node.type,
              inputs: {},
              config: { prompt: '' },
            })),
            edges: [],
          },
        },
      };
    else if (path.includes('/runs/'))
      data = { run: { ...debugResult, createdAt: '2026-10-30' }, events: [] };
    else data = { tools: [] };
    return { config, data, status: 200, statusText: 'OK', headers: {} };
  };
});
afterEach(() => {
  cleanup();
  clients.forEach((client) => client.clear());
  clients = [];
  axios.defaults.adapter = original;
  sessionStorage.clear();
});
async function mount(search = '', creation = false) {
  const i18n = i18next.createInstance();
  await i18n.init({
    lng: 'en',
    initImmediate: false,
    resources: { en: { translation: require('../../src/locales/en/translation.json') } },
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log() {}, warn() {}, error() {} },
  });
  clients.push(client);
  const router = createMemoryRouter(
    [
      { path: '/assistants/builder', element: <Create /> },
      {
        path: '/assistants/:agentId/edit',
        element: <Editor agent={{ id: 'owned-agent', name: 'Draft agent' }} onChat={() => {}} />,
      },
      { path: '/business-skills', element: <p>Canvas route boundary</p> },
      { path: '/rateweave', element: <p>Canvas route boundary</p> },
      { path: '/assistants', element: <p>Catalog route boundary</p> },
    ],
    {
      initialEntries: [
        (creation ? '/assistants/builder' : '/assistants/owned-agent/edit') + search,
      ],
    },
  );
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  if (creation) await screen.findByRole('textbox', { name: 'Agent name' });
  else await screen.findByDisplayValue('Original goal');
  return router;
}
const changes = () =>
  calls.filter((call) => ['put', 'post'].includes(call.method) && !call.path.endsWith('/targets'));
async function openDebug() {
  fireEvent.click(screen.getByRole('button', { name: 'Debug draft', exact: true }));
  return screen.findByRole('dialog', { name: 'Debug draft' });
}

test('V2 modal exposes five sections with automatic inheritance and no node IDs or top-level model',async()=>{
 await mount();
 expect(screen.getByRole('dialog',{name:'Draft agent'})).toBeTruthy();
 for(const name of ['Opening message','Goal and responsibilities','Input understanding','Output preferences','Constraints']) expect(screen.getByRole('textbox',{name})).toBeTruthy();
 expect(screen.queryByRole('button',{name:'Autonomous planning'})).toBeNull();
 expect(screen.queryByLabelText('Model')).toBeNull();
 expect(screen.queryByText('Unavailable target')).toBeNull();
 expect(screen.queryByText('Choose effective nodes')).toBeNull();
 expect(screen.queryByRole('checkbox',{name:'Report writer'})).toBeNull();
 expect(calls.some(call=>call.path.endsWith('/targets'))).toBe(false);
});

async function stagePortrait(filename) {
  const label = 'Upload agent avatar image';
  fireEvent.click(screen.getByRole('button', { name: label }));
  fireEvent.change(screen.getByLabelText(label, { selector: 'input' }), {
    target: { files: [new File(['portrait fixture'], filename, { type: 'image/png' })] },
  });
  await waitFor(() =>
    expect(screen.getByRole('img', { name: 'Draft agent' }).getAttribute('src')).toBe(
      stagedAvatar.filepath,
    ),
  );
}

test('saving edits the draft only, preserves all sections, and stages an uploaded portrait without calling the old avatar route', async () => {
  await mount();
  fireEvent.change(screen.getByRole('textbox', { name: 'Goal and responsibilities' }), {
    target: { value: 'New goal' },
  });
  await stagePortrait('document.png');
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(wb.revision).toBe(2));
  expect(wb.config.prompts).toEqual({
    goal: 'New goal',
    workflowInstructions: 'Extract parameters',
    outputPreferences: 'Professional output',
    constraints: 'Never invent data',
  });
  expect(wb.config.avatar).toEqual(stagedAvatar);
  expect(wb.published.revision).toBe(1);
  expect(changes().map(({ method, path }) => [method, path])).toEqual([
    ['post', portraitEndpoint],
    ['put', '/api/workflows/agents/owned-agent/workbench'],
  ]);
  expect(calls.find(({ path }) => path === portraitEndpoint).body).toEqual({
    filename: 'document.png',
  });
});

test('cancel discards unsubmitted fields and the staged portrait without saving the agent or workflow', async () => {
  const router = await mount();
  fireEvent.change(screen.getByRole('textbox', { name: 'Goal and responsibilities' }), {
    target: { value: 'Discard this' },
  });
  await stagePortrait('analysis.png');
  fireEvent.click(screen.getByRole('button', { name: 'Cancel', exact: true }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/assistants'));
  expect(changes()).toEqual([
    { method: 'post', path: portraitEndpoint, body: { filename: 'analysis.png' } },
  ]);
  expect(wb.config.prompts.goal).toBe('Original goal');
  expect(wb.config.avatar).toEqual({ kind: 'existing' });
  expect(wb.published.revision).toBe(1);
});

test('canvas navigation preserves unsubmitted editor fields and restores the revised graph reference without saving the agent', async () => {
  wb.config.workflow = {kind:'draft',workflowId:wf,revision:1};
  const router = await mount();
  fireEvent.change(screen.getByRole('textbox', { name: 'Goal and responsibilities' }), {
    target: { value: 'Retain while editing canvas' },
  });
  fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Local name' } });
  fireEvent.click(screen.getByRole('button', { name: /View original draft/ }));
  await screen.findByText('Canvas route boundary');
  expect(changes()).toHaveLength(0);
  expect(updateEditorWorkflow(editorDraftKey('tenant', 'owner', 'owned-agent'), wf, 2)).toBe(true);
  await router.navigate('/assistants/owned-agent/edit');
  await screen.findByDisplayValue('Retain while editing canvas');
  expect(screen.getByLabelText('Agent name').value).toBe('Local name');
  expect(screen.getByText(/No published entry workflow is bound/)).toBeTruthy();
  expect(changes()).toHaveLength(0);
});

test('a workbench CAS conflict retains the actual editor fields and does not partially publish', async () => {
  await mount();
  conflict = true;
  fireEvent.change(screen.getByRole('textbox', { name: 'Goal and responsibilities' }), {
    target: { value: 'Conflicted goal' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
  await screen.findByText('WORKBENCH_REVISION_CONFLICT');
  expect(screen.getByRole('textbox', { name: 'Goal and responsibilities' }).value).toBe(
    'Conflicted goal',
  );
  expect(calls.some((call) => call.path.endsWith('/publish'))).toBe(false);
});

test('opening debug does not execute, and submitting saves dirty sections before the real NDJSON transport', async () => {
  await mount();
  fireEvent.change(screen.getByRole('textbox', { name: 'Goal and responsibilities' }), {
    target: { value: 'Debug this goal' },
  });
  const drawer = await openDebug();
  expect(calls.some((call) => call.path.endsWith('/debug'))).toBe(false);
  fireEvent.change(within(drawer).getByLabelText(/Enter a test message/), {
    target: { value: 'Analyze fixture data' },
  });
  fireEvent.click(within(drawer).getByRole('button', { name: 'Run test' }));
  await within(drawer).findByText('Streamed report');
  expect(changes().map((call) => call.path)).toEqual([
    '/api/workflows/agents/owned-agent/workbench',
    '/api/workflows/agents/owned-agent/workbench/debug',
  ]);
  expect(changes()[1].body.expectedRevision).toBe(2);
});

test('typed clarification resumes the same run, and a debug return focuses its drawer input without automatic execution', async () => {
  await mount('?focus=debug');
  const drawer = await screen.findByRole('dialog', { name: 'Debug draft' });
  await waitFor(() =>
    expect(document.activeElement).toBe(within(drawer).getByLabelText(/Enter a test message/)),
  );
  expect(changes()).toHaveLength(0);
  debugResult = {
    ...debugResult,
    status: 'WAITING_INPUT',
    text: 'Which region?',
    waiting: {
      nodeId: 'start',
      question: 'Which region?',
      fields: ['region'],
      fieldSchemas: [{ name: 'region', label: 'Region', schema: { type: 'string' } }],
      revision: 4,
    },
  };
  fireEvent.change(within(drawer).getByLabelText(/Enter a test message/), {
    target: { value: 'Prepare report' },
  });
  fireEvent.click(within(drawer).getByRole('button', { name: 'Run test' }));
  await within(drawer).findByLabelText('Region');
  expect(within(drawer).getAllByText('Which region?')).toHaveLength(1);
  fireEvent.change(within(drawer).getByLabelText('Region'), {
    target: { value: 'fixture-region' },
  });
  debugResult = { ...debugResult, status: 'SUCCEEDED', waiting: undefined, text: 'Resumed report' };
  fireEvent.click(within(drawer).getByRole('button', { name: 'Resume task' }));
  await within(drawer).findByText('Resumed report');
  expect(changes().filter((call) => call.path.endsWith('/debug'))[1].body.resume).toEqual({
    runId: debugResult.runId,
    expectedRevision: 4,
    input: { region: 'fixture-region' },
  });
});

test('V2 context stays before workflow and saves without stale manual bindings',async()=>{
 await mount();
 const goal=screen.getByRole('group',{name:'Goal and responsibilities'});
 const resource=screen.getByRole('region',{name:'Workflow'});
 expect(goal.compareDocumentPosition(resource)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 fireEvent.change(screen.getByRole('textbox',{name:'Goal and responsibilities'}),{target:{value:'Inherited goal'}});
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(wb.revision).toBe(2));
 expect(wb.config.promptContextVersion).toBe(2);
 expect(Object.values(wb.config.promptBindings).flat()).toEqual([]);
 expect(wb.config.prompts.goal).toBe('Inherited goal');
});

test('V2 context editing does not depend on node metadata lookup',async()=>{
 resolveTargets={};await mount();
 expect(screen.queryByText('Reading workflow nodes…')).toBeNull();
 expect(screen.queryByText('Unavailable target')).toBeNull();
 expect(calls.some(call=>call.path.endsWith('/targets'))).toBe(false);
});

test('unavailable target endpoint cannot prevent V2 context draft saving',async()=>{
 targetsFailure=true;await mount();
 fireEvent.change(screen.getByRole('textbox',{name:'Input understanding'}),{target:{value:'Read province explicitly'}});
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(wb.revision).toBe(2));
 expect(wb.config.prompts.workflowInstructions).toBe('Read province explicitly');
 expect(wb.config.promptContextVersion).toBe(2);
 expect(calls.some(call=>call.path.endsWith('/targets'))).toBe(false);
});

test('child activities with the same sequence are retained separately and never mislabeled as parent nodes', async () => {
  const originalAdapter = axios.defaults.adapter;
  axios.defaults.adapter = async (config) => {
    if (!config.url.endsWith('/debug')) return originalAdapter(config);
    const activities = [
      {
        runId: debugResult.runId,
        sequence: 1,
        nodeId: 'task',
        nodeType: 'agent',
        status: 'SUCCEEDED',
      },
      {
        runId: '20000000-0000-4000-8000-000000000002',
        sequence: 1,
        nodeId: 'task',
        nodeType: 'python',
        status: 'SUCCEEDED',
      },
    ];
    const data =
      activities.map((event) => JSON.stringify({ type: 'event', event })).join('\n') +
      '\n' +
      JSON.stringify({ type: 'result', result: debugResult }) +
      '\n';
    return { config, data, status: 200, statusText: 'OK', headers: {} };
  };
  await mount();
  const drawer = await openDebug();
  fireEvent.change(within(drawer).getByLabelText(/Enter a test message/), {
    target: { value: 'Run child fixture' },
  });
  fireEvent.click(within(drawer).getByRole('button', { name: 'Run test' }));
  await within(drawer).findByText('Streamed report');
  fireEvent.click(within(drawer).getByRole('button', { name: 'Execution steps' }));
  const summaries = Array.from(drawer.querySelectorAll('summary')).map(
    (element) => element.textContent,
  );
  expect(summaries).toHaveLength(2);
  expect(summaries[0]).toContain('Business planner');
  expect(summaries[1]).not.toContain('Business planner');
  expect(summaries[1]).toContain('Code');
});

test('new agents use real Chinese prompt defaults and explicit draft creation without a top-level model', async () => {
  await mount('', true);
  const { AGENT_WORKBENCH_PROMPT_DEFAULTS } = require('@lorehelm/data-provider');
  expect(screen.getByRole('textbox', { name: 'Goal and responsibilities' }).value).toBe(
    AGENT_WORKBENCH_PROMPT_DEFAULTS.goal,
  );
  expect(screen.getByRole('textbox', { name: 'Opening message' }).value).toBe(
    AGENT_WORKBENCH_PROMPT_DEFAULTS.greeting,
  );
  expect(changes()).toHaveLength(0);
  fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'New draft only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(wb.revision).toBe(2));
  const request = calls.find((call) => call.path === '/api/agents');
  expect(request.body.name).toBe('New draft only');
  expect(request.body.provider).toBeUndefined();
  expect(request.body.model).toBeUndefined();
  expect(request.body.model_parameters).toBeUndefined();
  expect(wb.config.prompts.goal).toBe(AGENT_WORKBENCH_PROMPT_DEFAULTS.goal);
  expect(wb.config.mode).toBe('workflow');
  expect(calls.some((call) => call.path.endsWith('/publish'))).toBe(false);
});

test('cancelling a new modal leaves no agent or workflow creation behind', async () => {
  const router = await mount('', true);
  fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Discard new draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel', exact: true }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/assistants'));
  expect(changes()).toHaveLength(0);
});

test('Escape and the close control protect unsubmitted modal edits, while staying restores the live draft', async () => {
  const router = await mount();
  fireEvent.change(screen.getByRole('textbox', { name: 'Goal and responsibilities' }), {
    target: { value: 'Keep before close' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Close', exact: true }));
  await screen.findByText('Save this draft?');
  expect(router.state.location.pathname).toBe('/assistants/owned-agent/edit');
  expect(changes()).toHaveLength(0);
  fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByText('Save this draft?')).toBeNull());
  expect(screen.getByRole('textbox', { name: 'Goal and responsibilities' }).value).toBe(
    'Keep before close',
  );
});

test('multiline question suggestions preserve separate entries, and dirty pages protect browser unload', async () => {
  await mount();
  fireEvent.change(screen.getByLabelText('Suggested questions'), {
    target: { value: 'First question\nSecond question' },
  });
  const unload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(wb.revision).toBe(2));
  expect(wb.config.conversation_starters).toEqual(['First question', 'Second question']);
});

test('missing node models show actionable guidance and open the precise node without dispatching a model', async () => {
  const router = await mount();
  publishError = { error: 'WORKFLOW_NODE_MODEL_REQUIRED' };
  fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
  await screen.findByText(
    'Configure a model on each parameter reader, task agent, and report node in the workflow before publishing.',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Parameter reader · Configure model' }));
  await screen.findByText('Canvas route boundary');
  expect(new URLSearchParams(router.state.location.search).get('nodeId')).toBe('extract');
  expect(changes().map((call) => call.path)).toEqual([
    '/api/workflows/agents/owned-agent/workbench',
    '/api/workflows/agents/owned-agent/workbench/publish',
  ]);
});

test('server publication issues stay visible with a node-specific route for the author', async () => {
  const router = await mount();
  publishError = {
    error: 'WORKFLOW_INVALID_DEFINITION',
    issues: [{ path: 'nodes.0.config.model', message: 'Select the parameter-reader model' }],
  };
  fireEvent.click(screen.getByRole('button', { name: 'Publish', exact: true }));
  await screen.findByText('Select the parameter-reader model');
  fireEvent.click(screen.getByRole('button', { name: 'Parameter reader', exact: true }));
  await screen.findByText('Canvas route boundary');
  expect(new URLSearchParams(router.state.location.search).get('nodeId')).toBe('extract');
});

test('closing a new dirty modal requires an explicit discard and never creates an agent', async () => {
  const router = await mount('', true);
  fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Protect new draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Close', exact: true }));
  await screen.findByText('Save this draft?');
  expect(router.state.location.pathname).toBe('/assistants/builder');
  expect(changes()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/assistants'));
  expect(changes()).toHaveLength(0);
});

test('shared published workflows keep source prompts fixed while allowing an independent greeting and unbound draft notes', async () => {
  wb.config.workflow = {
    kind: 'published',
    workflowId: wf,
    versionId: 'shared-v1',
    sourceAssistantId: 'shared-agent',
  };
  wb.config.promptBindings = {
    goalNodeIds: [],
    inputNodeIds: [],
    outputNodeIds: [],
    constraintNodeIds: [],
  };
  await mount();
  await screen.findByText(
    'Reused workflows execute their fixed published prompts. The opening message still applies. The four sections below remain draft text and do not change the reused workflow. Create your own workflow draft to bind and apply them.',
  );
  const goal = screen.getByRole('group', { name: 'Goal and responsibilities' });
  expect(within(goal).queryByRole('checkbox')).toBeNull();
  fireEvent.change(screen.getByRole('textbox', { name: 'Opening message' }), {
    target: { value: 'Independent greeting' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: 'Goal and responsibilities' }), {
    target: { value: 'Future own workflow note' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(wb.revision).toBe(2));
  expect(wb.config.greeting).toBe('Independent greeting');
  expect(wb.config.prompts.goal).toBe('Future own workflow note');
  expect(wb.config.promptBindings.goalNodeIds).toEqual([]);
  expect(wb.config.workflow.sourceAssistantId).toBe('shared-agent');
});

test('V2 source workflow draft notes discard obsolete target IDs without mutating source prompts', async () => {
  wb.config.workflow = {
    kind: 'published',
    workflowId: wf,
    versionId: 'shared-v1',
    sourceAssistantId: 'shared-agent',
  };
  await mount();
  expect(screen.queryByRole('button',{name:'Clear incompatible bindings'})).toBeNull();
  expect(changes()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(wb.revision).toBe(2));
  expect(wb.config.promptBindings).toEqual({
    goalNodeIds: [],
    inputNodeIds: [],
    outputNodeIds: [],
    constraintNodeIds: [],
  });
  expect(wb.config.workflow.versionId).toBe('shared-v1');
});

test('waiting-task cancellation posts the actual run, confirms server status, and does not resume or invoke the model again', async () => {
  await mount();
  debugResult = {
    ...debugResult,
    status: 'WAITING_INPUT',
    waiting: {
      nodeId: 'start',
      question: 'Which region?',
      fields: ['region'],
      fieldSchemas: [{ name: 'region', label: 'Region', schema: { type: 'string' } }],
      revision: 4,
    },
  };
  const drawer = await openDebug();
  fireEvent.change(within(drawer).getByLabelText(/Enter a test message/), {
    target: { value: 'Prepare a report' },
  });
  fireEvent.click(within(drawer).getByRole('button', { name: 'Run test' }));
  await within(drawer).findByLabelText('Region');
  debugResult = { ...debugResult, status: 'UNKNOWN', waiting: undefined };
  fireEvent.click(within(drawer).getByRole('button', { name: 'Cancel task' }));
  await within(drawer).findByText('Unknown result');
  expect(calls.filter((call) => call.path.endsWith('/cancel'))).toEqual([
    { method: 'post', path: `/api/workflows/runs/${debugResult.runId}/cancel`, body: {} },
  ]);
  expect(calls.filter((call) => call.path.endsWith('/debug'))).toHaveLength(1);
  expect(within(drawer).queryByLabelText('Region')).toBeNull();
  expect(within(drawer).queryByRole('button', { name: 'Resume task' })).toBeNull();
  expect(within(drawer).queryByText('Cancelled')).toBeNull();
});

test('published workflow selection stages an exact release in the agent draft without mutating the workflow', async () => {
  wb.config.workflow = undefined;
  const adapter = axios.defaults.adapter;
  axios.defaults.adapter = async config => {
    if (new URL(config.url,'http://fixture').pathname === '/api/workflows') {
      return {config,status:200,statusText:'OK',headers:{},data:{workflows:[{workflowId:wf,name:'Released flow',revision:9,publishedVersionId:'v1'},{workflowId:'draft-only',name:'Unpublished flow',revision:1}]}};
    }
    return adapter(config);
  };
  await mount();
  expect(screen.getByRole('button',{name:'Publish',exact:true}).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'Select a published Agent Orchestration workflow',exact:true}));
  const picker = await screen.findByRole('dialog',{name:'Select a published Agent Orchestration workflow'});
  expect(within(picker).queryByText('Unpublished flow')).toBeNull();
  fireEvent.click(await within(picker).findByRole('button',{name:/Released flow/}));
  expect(changes()).toHaveLength(0);
  fireEvent.click(screen.getByRole('button',{name:'Save draft',exact:true}));
  await waitFor(()=>expect(wb.revision).toBe(2));
  expect(wb.config.workflow).toEqual({kind:'published',workflowId:wf,versionId:'v1'});
  expect(wb.published.revision).toBe(1);
  expect(changes().every(call=>call.path.endsWith('/workbench'))).toBe(true);
});
