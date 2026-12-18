/* global jest, test, expect, beforeEach, afterEach */
const React = require('react');
const axios = require('axios');
const { render, screen, fireEvent, cleanup, waitFor, within } = require('@testing-library/react');
const { createMemoryRouter, RouterProvider } = require('react-router-dom');
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const { I18nextProvider } = require('react-i18next');
const i18next = require('i18next');
global.Request = require('cross-fetch').Request;
Element.prototype.scrollIntoView = () => {};
Element.prototype.scrollTo = () => {};

let mockWorkflowMaintenance = false;
jest.mock('@lorehelm/data-provider', () => ({
  ...jest.requireActual('@lorehelm/data-provider'),
  get WORKFLOW_MAINTENANCE() {
    return mockWorkflowMaintenance;
  },
}));

jest.mock('~/hooks', () => ({
  useSelectAgent: () => ({onSelect:jest.fn()}),
  useLocalize: jest.requireActual('../../src/hooks/useLocalize').default,
  useAgentModelOptions: () => ({
    models: { openAI: ['fixture-model'] },
    providers: [{ value: 'openAI', label: 'Fixture' }],
  }),
}));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'fixture-author', tenantId: 'fixture-tenant' } }),
}));
jest.mock('~/components/Nav/AccountSettings', () => ({__esModule:true,default:()=> <button>Account menu</button>}));
jest.mock('~/utils', () => ({ cn: jest.requireActual('../../src/utils/cn').default }));
jest.mock('~/data-provider', () => ({
  ...jest.requireActual('../../src/data-provider/Workflows/queries'),
  useSharedKnowledgeBasesQuery: () => ({ data: [] }),
  useGetAgentByIdQuery: () => ({ data: undefined }),
}));
jest.mock('~/components/Chat/Menus/OpenSidebar', () => ({ __esModule: true, default: () => null }));
jest.mock('~/components/ui/WorkspaceBackground', () => ({
  __esModule: true,
  default: ({ children }) => <main>{children}</main>,
}));
window.matchMedia = (media) => ({
  matches: false,
  media,
  addEventListener() {},
  removeEventListener() {},
});
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
const View = require('../../src/components/BusinessSkills/Workflows/View').default;
const { createWorkflowTemplate } = require('../../src/components/BusinessSkills/Workflows/draft');
function legacyBusinessTemplate() {
 return { schemaVersion:1, nodes:[
 {id:'source',name:'业务数据源',type:'mcp',position:{x:32,y:80},inputs:{},config:{serverName:'',toolName:'',contractFingerprint:'',effect:'read'}},
 {id:'compute',name:'代码',type:'python',position:{x:308,y:80},inputs:{data:{kind:'node',nodeId:'source',path:''}},config:{code:'import json\nprint(json.dumps(inputs["data"]))',timeoutMs:30000}},
 {id:'answer',name:'大模型',type:'llm',position:{x:584,y:80},inputs:{data:{kind:'node',nodeId:'compute',path:''}},config:{prompt:'{{data}}'}},
 {id:'deliver',name:'结束',type:'output',position:{x:860,y:80},inputs:{text:{kind:'node',nodeId:'answer',path:'text'}},config:{format:'combined'}}],edges:[{source:'source',target:'compute'},{source:'compute',target:'answer'},{source:'answer',target:'deliver'}] };
}
const originalAdapter = axios.defaults.adapter;
const clone = (value) => JSON.parse(JSON.stringify(value));
let draft;
let calls;
let fixtureVersions;
let fixtureTools;
let fixtureDomain;
let fixtureWorkbench;
let workbenchConflict;
let validationValid;
let clients = [];

beforeEach(() => {
  mockWorkflowMaintenance = false;
  calls = [];
  fixtureTools = [];
  fixtureVersions = [];
  fixtureDomain = undefined;
  workbenchConflict = false;
  validationValid = true;
  fixtureWorkbench = {
    assistantId: 'fixture-assistant',
    revision: 7,
    config: {
      mode: 'workflow',
      name: 'Fixture assistant',
      greeting: 'Retain greeting',
      conversation_starters: [],
      description: '',
      autonomous: {
        model: { provider: 'openAI', model: 'fixture-model', model_parameters: {} },
        prompt: 'Inactive prompt',
        tools: [],
        knowledgeBaseIds: [],
      },
      workflow: { kind: 'draft', workflowId: 'fixture-workflow', revision: 1 },
    },
    published: {
      publicationId: 'live',
      revision: 3,
      mode: 'workflow',
      workflowId: 'fixture-workflow',
      versionId: 'live-version',
    },
  };

  const definition = legacyBusinessTemplate();
  Object.assign(definition.nodes[0].config, {
    serverName: 'fixture-source',
    toolName: 'read_numbers',
    contractFingerprint: 'fixture-contract',
  });
  draft = {
    workflowId: 'fixture-workflow',
    name: 'Controlled workflow',
    revision: 1,
    definition,
    createdAt: '2026-10-29T00:00:00Z',
    updatedAt: '2026-10-29T00:00:00Z',
  };
  axios.defaults.adapter = async (config) => {
    const body = config.data ? JSON.parse(config.data) : {};
    const pathname = new URL(config.url, 'http://fixture').pathname;
    calls.push({ method: config.method, pathname, body });
    let data;
    if (pathname.endsWith('/workbench')) {
      if (config.method === 'put') {
        if (workbenchConflict) {
          const error = new Error('Conflict');
          error.response = { status: 409, data: { error: 'WORKBENCH_REVISION_CONFLICT' } };
          throw error;
        }
        fixtureWorkbench = {
          ...fixtureWorkbench,
          revision: fixtureWorkbench.revision + 1,
          config: body.config,
        };
      }
      data = { workbench: clone(fixtureWorkbench) };
    } else if (pathname === '/api/workflows') data = { workflows: [clone(draft)] };
    else if (pathname === '/api/mcp/directory') data = {servers:fixtureTools.map(tool=>({serverId:'fixture-server-id',serverName:tool.serverName,displayName:tool.serverName,sourceType:'TENANT_MANAGED',category:'OTHER',available:true,serverEnabled:true,discoveryStatus:'ready',tools:[{name:tool.toolName,enabled:true}]}))};
    else if (pathname === '/api/workflows/tools') data = { tools: fixtureTools };
    else if(pathname === '/api/workflows/tool-catalog') data={tools:fixtureTools.map(tool=>({ref:{source:'mcp',resourceId:tool.serverName,operation:tool.toolName,contractFingerprint:tool.contractFingerprint},resourceName:tool.serverName,name:tool.toolName,description:tool.description,inputSchema:tool.inputSchema,output:{kind:'schema',schema:tool.outputSchema},effect:'read',dependency:{status:'READY'}}))};
    else if (pathname === '/api/workflows/domains')
      data = { domains: fixtureDomain ? [fixtureDomain] : [] };
    else if (pathname.startsWith('/api/workflows/domains/')) data = { domain: fixtureDomain };
    else if (pathname === '/api/workflows/runs') data = { runs: [] };
    else if (pathname.endsWith('/versions')) data = { versions: clone(fixtureVersions) };
    else if (pathname.endsWith('/validate'))
      data = {
        valid: validationValid,
        issues: validationValid
          ? []
          : [{ path: 'nodes.0.config', message: 'Fixture validation rejected' }],
      };
    else if (pathname.endsWith('/publish'))
      data = {
        version: { workflowId: draft.workflowId, versionId: 'fixture-version', version: 1 },
      };
    else {
      if (config.method === 'patch') {
        if (body.expectedRevision !== draft.revision) {
          const error = new Error('Conflict');
          error.response = { status: 409, data: { error: 'WORKFLOW_CONFLICT_OR_NOT_FOUND' } };
          throw error;
        }
        draft = {
          ...draft,
          name: body.name,
          definition: body.definition,
          revision: draft.revision + 1,
        };
      }
      data = { workflow: clone(draft) };
    }
    return { status: 200, statusText: 'OK', headers: {}, config, data };
  };
});
afterEach(() => {
  cleanup();
  clients.forEach((client) => client.clear());
  clients = [];
  axios.defaults.adapter = originalAdapter;
});

async function show(extraSearch = '') {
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
  const router = createMemoryRouter([{ path: '*', element: <View scope="TENANT" /> }], {
    initialEntries: ['/business-skills?tab=workflows&workflowId=fixture-workflow' + extraSearch],
  });
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await screen.findByDisplayValue(extraSearch.includes('versionId=') ? 'Fixed release' : 'Controlled workflow');
  return router;
}

function expandNode(id) {
  fireEvent.click(screen.getByTestId(`workflow-node-${id}`).closest('article').querySelector('.rateweave-node-toggle'));
}

test('the pinned library adds collapsed nodes; selection, dragging and the menu never expand configuration', async () => {
  await show('&nodeId=answer');
  const header = screen.getByTestId('workflow-node-answer');
  const card = header.closest('article');
  expect(card.dataset.expanded).toBe('false');
  fireEvent.click(header);
  expect(card.dataset.expanded).toBe('false');
  fireEvent.keyDown(header, { key: 'ArrowRight' });
  expect(card.dataset.expanded).toBe('false');
  expect(card.dataset.selected).toBe('true');
  fireEvent.keyDown(card.querySelector('.rateweave-node-menu-trigger'), { key: 'Enter' });
  expect(screen.queryByRole('menuitem', { name: 'Node configuration' })).toBeNull();
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  expandNode('answer');
  expect(card.dataset.expanded).toBe('true');
  fireEvent.click(header);
  expect(card.dataset.expanded).toBe('true');
  fireEvent.click(screen.getByTestId('workflow-node-compute'));
  expect(card.dataset.expanded).toBe('false');
  expect(screen.getByTestId('workflow-node-compute').closest('article').dataset.expanded).toBe('false');
  fireEvent.click(screen.getByTestId('workflow-add-python-'));
  const added = Array.from(document.querySelectorAll('[data-workflow-node]')).at(-1);
  expect(added.dataset.selected).toBe('true');
  expect(added.dataset.expanded).toBe('false');
  expect(screen.getByTestId('workflow-add-python-')).toBeTruthy();
  fireEvent.click(added.querySelector('.rateweave-node-toggle'));
  expect(added.dataset.expanded).toBe('true');
});

test('invalid node bindings cannot be hidden by reselecting the same node or persisted as stale valid data', async () => {
  const router = await show();
  expandNode('compute');
  fireEvent.change(screen.getByLabelText('Input bindings (JSON)'), {
    target: { value: '{invalid' },
  });
  expect(screen.getByRole('button', { name: 'Save draft' }).disabled).toBe(true);
  fireEvent.click(screen.getByTestId('workflow-node-compute'));
  expect(screen.getByRole('button', { name: 'Save draft' }).disabled).toBe(true);
  expandNode('source');
  expect(screen.getByLabelText('Python code')).toBeTruthy();
  expect(screen.getByLabelText('Input bindings (JSON)').value).toBe('{invalid');
  expect(calls.some((call) => call.method === 'patch')).toBe(false);
  expect(router.state.location.search).toBe('?tab=workflows&workflowId=fixture-workflow');
  fireEvent.click(screen.getByRole('button', { name: /Back to agents|返回智能体创建/ }));
  await screen.findByRole('dialog');
});

test('a concurrent save conflict preserves the local draft and reports the actual server diagnostic', async () => {
  await show();
  draft.revision = 2;
  fireEvent.change(screen.getByLabelText('Workflow name'), {
    target: { value: 'My unsaved changes' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await screen.findByText('WORKFLOW_CONFLICT_OR_NOT_FOUND');
  expect(screen.getByLabelText('Workflow name').value).toBe('My unsaved changes');
  expect(screen.getByText(/Another editor saved a newer revision/)).toBeTruthy();
  expect(draft.name).toBe('Controlled workflow');
});

test('publication saves the current draft, validates it, then publishes the saved revision without extra body fields', async () => {
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
  await screen.findByText(/Published an immutable workflow version/);
  const mutations = calls.filter((call) => ['patch', 'post'].includes(call.method));
  expect(mutations.map((call) => [call.method, call.pathname])).toEqual([
    ['patch', '/api/workflows/fixture-workflow'],
    ['post', '/api/workflows/fixture-workflow/validate'],
    ['post', '/api/workflows/fixture-workflow/publish'],
  ]);
  expect(mutations[2].body).toEqual({ expectedRevision: 2 });
});

test('maintenance keeps the canvas and draft save available while execution actions stay disabled', async () => {
  mockWorkflowMaintenance = true;
  await show();
  expect(screen.getByRole('status').textContent).toContain('工作流正在升级维护，暂不可用。');
  expect(screen.getByRole('button', { name: 'Publish' }).disabled).toBe(true);
  const translations = require('../../src/locales/en/translation.json');
  expect(screen.getByRole('button', { name: translations.com_ui_workflow_validate }).disabled).toBe(true);
  expect(screen.getByRole('button', { name: translations.com_ui_workbench_debug }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(calls.filter(({ method }) => method === 'patch')).toHaveLength(1));
  expect(calls.filter(({ method }) => method === 'post')).toHaveLength(0);
});

test('unsaved navigation uses the existing dialog and discard proceeds without making a server mutation', async () => {
  const router = await show();
  fireEvent.change(screen.getByLabelText('Workflow name'), {
    target: { value: 'Unpublished title' },
  });
  fireEvent.click(screen.getByRole('button', { name: /Back to agents|返回智能体创建/ }));
  await screen.findByRole('dialog');
  fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
  await waitFor(() => expect(router.state.location.pathname).toBe('/assistants'));
  expect(calls.some((call) => call.method === 'patch')).toBe(false);
});

test('tool schema metadata is visible but never copied into the executable MCP configuration', async () => {
  fixtureTools = [
    {
      serverName: 'fixture-source',
      toolName: 'read_numbers',
      contractFingerprint: 'fixture-contract-v2',
      description: 'Controlled read-only contract',
      inputSchema: { type: 'object', properties: { limit: { type: 'integer' } } },
      outputSchema: { type: 'object' },
    },
  ];
  await show();
  expandNode('source');
  fireEvent.click(await screen.findByRole('button', { name: /fixture-source/ }));
  const skillDialog = await screen.findByRole('dialog');
  fireEvent.click(within(skillDialog).getByRole('button', { name: /fixture-source/ }));
  fireEvent.click(screen.getByRole('combobox',{name:'Operation',exact:true}));
  fireEvent.click(await screen.findByRole('option', { name: 'read_numbers' }));
  expect(await screen.findByText('Controlled read-only contract')).toBeTruthy();
  expect(screen.queryByLabelText('Contract fingerprint')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(calls.some((c) => c.method === 'patch')).toBe(true));
  expect(calls.find((c) => c.method === 'patch').body.definition.nodes.find((node) => node.id === 'source').config).toEqual({
    tool:{source:'mcp',resourceId:'fixture-source',operation:'read_numbers',contractFingerprint:'fixture-contract-v2'},
  });
});

test('a legacy domain revision remains readable without offering obsolete resource editing', async () => {
  fixtureDomain = {
    skillId: '100000000000000000000001',
    revisionId: '200000000000000000000001',
    name: 'Controlled domain',
    revision: 1,
    instructions: 'Controlled prompt',
    resources: [
      {
        resourceKey: 'rules',
        name: 'Evidence rule',
        content: 'Cite the source.',
        status: 'ACTIVE',
        requiredCapabilities: [{ key: 'read.evidence' }],
      },
    ],
    capabilities: [],
    toolRefs: [
      {
        mappingId: '300000000000000000000001',
        capabilityKey: 'read.evidence',
        providerId: 'fixture-source',
        toolName: 'read_numbers',
      },
    ],
  };
  draft.definition.nodes.push({
    id: 'domain',
    name: 'Domain capability',
    type: 'domain',
    inputs: {},
    config: {
      skillId: fixtureDomain.skillId,
      revisionId: fixtureDomain.revisionId,
      includeInstructions: true,
      resourceKeys: [],
      capabilityKeys: [],
      mappingIds: [],
      parameters: {},
    },
  });
  await show();
  expandNode('domain');
  await screen.findByText(/Legacy node retained for historical compatibility/);
  expect(screen.queryByLabelText(/Evidence rule/)).toBeNull();
  expect(screen.queryByLabelText('Fixed parameters (JSON object)')).toBeNull();
  expect(draft.definition.nodes.at(-1).config.revisionId).toBe(fixtureDomain.revisionId);
  expect(calls.some(call=>call.method==='patch')).toBe(false);

});

test('new nodes avoid cards whose positions have been moved away from the initial grid', () => {
  const { createWorkflowNode } = require('../../src/components/BusinessSkills/Workflows/draft');
  const nodes = createWorkflowTemplate().nodes.map((node, index) => ({
    ...node,
    position: { x: 32 + index * 276, y: 200 },
  }));
  for (const type of ['data', 'tool', 'python']) {
    const created = createWorkflowNode(type, nodes);
    for (const other of nodes)
      expect(
        created.position.x + 256 <= other.position.x ||
          other.position.x + 256 <= created.position.x ||
          created.position.y + 164 <= other.position.y ||
          other.position.y + 164 <= created.position.y,
      ).toBe(true);
    nodes.push(created);
  }
});

test('saving and validating a selected node keeps its configuration expanded on that node', async () => {
  await show();
  expandNode('answer');
  fireEvent.change(screen.getByLabelText('Prompt'), {
    target: { value: 'Use the controlled input: {{data}}' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(calls.filter((c) => c.method === 'patch')).toHaveLength(1));
  expect(screen.getByLabelText('Prompt').value).toBe(
    'Use the controlled input: {{data}}',
  );
  expect(screen.queryByLabelText('Python code')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Validate' }));
  await waitFor(() => expect(calls.some((c) => c.pathname.endsWith('/validate'))).toBe(true));
  expect(screen.getByLabelText('Prompt').value).toBe(
    'Use the controlled input: {{data}}',
  );
});

test('fit respects viewport height and reserves toolbar space for nodes below the first row', async () => {
  draft.definition.nodes[3].position.y = 600;
  await show();
  const viewport = screen
    .getAllByLabelText('Workflow canvas')
    .find((element) => element.classList.contains('overflow-auto'));
  Object.defineProperties(viewport, { clientWidth: { value: 1400 }, clientHeight: { value: 500 } });
  viewport.scrollTo = () => {};
  fireEvent.click(screen.getByRole('button', { name: 'Fit workflow' }));
  const group = screen.getByRole('group', { name: 'Workflow canvas' });
  const zoom = Number(group.style.transform.match(/scale\(([^)]+)\)/)[1]);
  expect(zoom).toBeLessThan(1);
  expect((600 + 140 + 48) * zoom).toBeLessThanOrEqual(500 - 112);
  expect((860 + 232 + 48) * zoom).toBeLessThanOrEqual(1400 - 48);
});

test('canvas debug saves and validates before CAS-updating only the matching owned draft, then opens the real workbench without executing a model', async () => {
  const router = await show('&assistantId=fixture-assistant');
  fireEvent.change(screen.getByLabelText('Workflow name'), { target: { value: 'Changed draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Debug in agent workbench' }));
  await waitFor(() =>
    expect(router.state.location.pathname).toBe('/assistants/fixture-assistant/edit'),
  );
  expect(router.state.location.search).toBe('?focus=debug');
  const relevant = calls.filter(
    (call) =>
      call.method === 'patch' ||
      call.pathname.endsWith('/validate') ||
      call.pathname.endsWith('/workbench'),
  );
  expect(relevant.map((call) => [call.method, call.pathname])).toEqual([
    ['get', '/api/workflows/agents/fixture-assistant/workbench'],
    ['patch', '/api/workflows/fixture-workflow'],
    ['post', '/api/workflows/fixture-workflow/validate'],
    ['get', '/api/workflows/agents/fixture-assistant/workbench'],
    ['put', '/api/workflows/agents/fixture-assistant/workbench'],
  ]);
  expect(relevant.find(call=>call.method==='put').body.expectedRevision).toBe(7);
  expect(relevant.find(call=>call.method==='put').body.config.workflow).toEqual({
    kind: 'draft',
    workflowId: 'fixture-workflow',
    revision: 2,
  });
  expect(fixtureWorkbench.config.greeting).toBe('Retain greeting');
  expect(fixtureWorkbench.published.versionId).toBe('live-version');
  expect(
    calls.some((call) => call.pathname.endsWith('/debug') || call.pathname.endsWith('/publish')),
  ).toBe(false);
});

test.each([
  ['autonomous', { mode: 'autonomous' }],
  [
    'published',
    { workflow: { kind: 'published', workflowId: 'fixture-workflow', versionId: 'live-version' } },
  ],
  [
    'another workflow',
    { workflow: { kind: 'draft', workflowId: 'different-workflow', revision: 4 } },
  ],
  [
    'reused source',
    {
      workflow: {
        kind: 'draft',
        workflowId: 'fixture-workflow',
        revision: 1,
        sourceAssistantId: 'other-agent',
      },
    },
  ],
])('canvas debug cannot replace a %s reference', async (_name, patch) => {
  fixtureWorkbench.config = { ...fixtureWorkbench.config, ...patch };
  const original = clone(fixtureWorkbench);
  const router = await show('&assistantId=fixture-assistant');
  fireEvent.click(screen.getByRole('button', { name: 'Debug in agent workbench' }));
  await screen.findByText('WORKFLOW_DEBUG_DRAFT_NOT_SELECTED');
  expect(router.state.location.pathname).toBe('/business-skills');
  expect(fixtureWorkbench).toEqual(original);
  expect(calls.some((call) => call.method === 'put')).toBe(false);
});

test('canvas debug refuses an invalid graph and a later workbench CAS conflict without navigating or issuing a run', async () => {
  validationValid = false;
  const router = await show('&assistantId=fixture-assistant');
  fireEvent.click(screen.getByRole('button', { name: 'Debug in agent workbench' }));
  await screen.findByText(/Fixture validation rejected/);
  expect(calls.some((call) => call.method !== 'get' && call.pathname.endsWith('/workbench'))).toBe(false);
  validationValid = true;
  workbenchConflict = true;
  fireEvent.click(screen.getByRole('button', { name: 'Debug in agent workbench' }));
  await screen.findByText('WORKBENCH_REVISION_CONFLICT');
  expect(router.state.location.pathname).toBe('/business-skills');
  expect(fixtureWorkbench.config.workflow.revision).toBe(1);
  expect(calls.some((call) => call.pathname.endsWith('/debug'))).toBe(false);
});

test('a standalone canvas labels its history action as run audit and does not save or dispatch', async () => {
  await show();
  expect(screen.queryByRole('button', { name: 'Debug in agent workbench' })).toBeNull();
  fireEvent.click(
    within(screen.getByRole('toolbar', {name:'Canvas tools'})).getByRole('button', { name: 'Run audit', exact: true }),
  );
  await screen.findByLabelText('Run ID');
  expect(calls.some((call) => ['post', 'patch', 'put'].includes(call.method))).toBe(false);
});


test('published version viewing renders its immutable graph and cannot save or edit the current draft', async () => {
  const definition = clone(draft.definition);
  definition.nodes[0].name='Release source';
  fixtureVersions=[{versionId:'stable-v1',workflowId:draft.workflowId,name:'Fixed release',version:1,purpose:'release',definition}];
  await show('&versionId=stable-v1');
  await screen.findByDisplayValue('Fixed release');
  expect(screen.getByLabelText('Workflow name').disabled).toBe(true);
  expect(screen.getByRole('button',{name:'Save draft',exact:true}).disabled).toBe(true);
  expect(screen.getByRole('button',{name:'Publish',exact:true}).disabled).toBe(true);
  expect(screen.getByText('Release source',{exact:true})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Expand Release source configuration',exact:true}));
  expect(screen.getByRole('textbox',{name:'Name',exact:true}).matches(':disabled')).toBe(true);
  expect(calls.filter(call=>['post','put','patch'].includes(call.method))).toHaveLength(0);
  expect(draft.name).toBe('Controlled workflow');
});

test('node configuration lives in its canvas card, retains edits when collapsed, and reloads the saved draft', async () => {
  await show();
  expandNode('answer');
  const card = screen.getByTestId('workflow-node-answer').closest('article');
  expect(card.dataset.expanded).toBe('true');
  expect(within(card).getByRole('region', { name: 'Node configuration' })).toBeTruthy();
  expect(document.querySelector('.rateweave-drawer').querySelector('[aria-label="Node configuration"]')).toBeNull();
  fireEvent.change(within(card).getByLabelText('Prompt'), { target: { value: 'Saved inside the node: {{data}}' } });
  fireEvent.click(screen.getByRole('button', { name: 'Collapse LLM configuration' }));
  expect(card.dataset.expanded).toBe('false');
  expect(card.querySelector('[data-workflow-config]').hidden).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Expand LLM configuration' }));
  expect(within(card).getByLabelText('Prompt').value).toBe('Saved inside the node: {{data}}');
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(draft.definition.nodes.find(node => node.id === 'answer').config.prompt).toBe('Saved inside the node: {{data}}'));
  cleanup();
  await show();
  expandNode('answer');
  expect(screen.getByLabelText('Prompt').value).toBe('Saved inside the node: {{data}}');
});

test('invalid raw bindings survive collapse and re-expansion while save and node switching remain blocked', async () => {
  await show();
  expandNode('compute');
  fireEvent.change(screen.getByLabelText('Input bindings (JSON)'), { target: { value: '{unfinished' } });
  fireEvent.click(screen.getByRole('button', { name: 'Collapse 代码 configuration' }));
  expect(screen.getByRole('button', { name: 'Save draft' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Expand 代码 configuration' }));
  expect(screen.getByLabelText('Input bindings (JSON)').value).toBe('{unfinished');
  expandNode('answer');
  expect(screen.queryByLabelText('Prompt')).toBeNull();
  expect(screen.getByLabelText('Input bindings (JSON)').value).toBe('{unfinished');
  expect(calls.filter(call => ['post','put','patch'].includes(call.method))).toHaveLength(0);
});

test('node toolbar opens a test dialog without expanding configuration; a newly added node accepts Del and undo restores its graph', async () => {
  await show();
  fireEvent.click(screen.getByTestId('workflow-node-answer'));
  fireEvent.click(screen.getByRole('button',{name:'Run 大模型 node'}));
  expect(await screen.findByRole('dialog')).toBeTruthy();
  expect(screen.getByTestId('workflow-node-answer').closest('article').dataset.expanded).toBe('false');
  expect(screen.getByRole('button',{name:'Test node',exact:true}).disabled).toBe(false);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button',{name:'Close'}));
  fireEvent.click(screen.getByTestId('workflow-add-python-'));
  const card = Array.from(document.querySelectorAll('[data-workflow-node]')).at(-1);
  const header = card.querySelector('[data-testid]');
  await waitFor(()=>expect(document.activeElement).toBe(header));
  fireEvent.keyDown(header,{key:'Delete'});
  expect(document.querySelector(`[data-workflow-node="${card.dataset.workflowNode}"]`)).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Undo'}));
  expect(document.querySelector(`[data-workflow-node="${card.dataset.workflowNode}"]`)).toBeTruthy();
});


test('Chatflow keeps greeting on Start, input fields on Input and End free of configuration', async () => {
  draft.definition = createWorkflowTemplate();
  await show();
  const start = screen.getByTestId('workflow-node-start').closest('article');
  const input = screen.getByTestId('workflow-node-input').closest('article');
  const end = screen.getByTestId('workflow-node-end').closest('article');
  expect(start.querySelector('[data-workflow-input]')).toBeNull();
  expect(end.querySelector('[data-workflow-input="end"]')).toBeTruthy();
  expect(end.querySelector('.rateweave-node-toggle')).toBeNull();
  expect(end.querySelectorAll('.rateweave-port')).toHaveLength(1);
  expect(end.textContent.trim()).toBe('结束');
  expandNode('start');
  expect(within(start).getByRole('textbox', { name: 'Opening message' })).toBeTruthy();
  expect(within(start).queryByRole('textbox', { name: 'Field name' })).toBeNull();
  expandNode('input');
  expect(within(input).queryByRole('textbox', { name: 'Opening message' })).toBeNull();
  expect(within(input).getByDisplayValue('text')).toBeTruthy();
  expect(within(input).queryByText(/time zone|system context/i)).toBeNull();
});

test('only a waiting output displays its question and the fixed reply variable', async () => {
  draft.definition = createWorkflowTemplate();
  draft.definition.nodes[2].config.waitForReply = { question: '继续分析吗？' };
  const ordinary = clone(draft.definition.nodes[2]);
  ordinary.id = 'ordinary';
  ordinary.config = { format: 'text' };
  ordinary.position = { x: 550, y: 650 };
  draft.definition.nodes.push(ordinary);
  await show();
  const waiting = screen.getByTestId('workflow-node-output').closest('article');
  expandNode('output');
  expect(within(waiting).getByDisplayValue('继续分析吗？')).toBeTruthy();
  expect(within(waiting).getByText('reply', { selector: 'code' })).toBeTruthy();
  const regular = screen.getByTestId('workflow-node-ordinary').closest('article');
  expandNode('ordinary');
  expect(within(regular).queryByText('reply')).toBeNull();
});
