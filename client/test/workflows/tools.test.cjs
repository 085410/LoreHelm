/* global jest,test,expect,afterEach */
const React = require('react');
const { render, screen, fireEvent, cleanup, waitFor, within } = require('@testing-library/react');
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView = () => {};
jest.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jest.mock('~/utils', () => ({ cn: jest.requireActual('../../src/utils/cn').default }));
const tools = [
  {
    ref: { source: 'mcp', resourceId: 'read-only-service', operation: 'search' },
    resourceName: 'Authorized MCP',
    name: 'Search records',
    effect: 'write',
    dependency: { status: 'READY' },
  },
  {
    ref: { source: 'builtin', resourceId: 'documents', operation: 'word.generate' },
    resourceName: 'Enterprise documents',
    name: 'Generate Word',
    effect: 'artifact',
    dependency: { status: 'READY' },
  },
  {
    ref: { source: 'builtin', resourceId: 'presentations', operation: 'pptx.generate' },
    resourceName: 'Presentations',
    name: 'Generate PPTX',
    effect: 'artifact',
    dependency: { status: 'UNAVAILABLE', reason: 'WORKFLOW_PRESENTATION_EXPORT_UNAVAILABLE' },
  },
  {
    ref: { source: 'builtin', resourceId: 'unsupported-writer', operation: 'write' },
    resourceName: 'Unsupported writer',
    name: 'Write outside workflow',
    effect: 'write',
    dependency: { status: 'READY' },
  },
];
let mockCatalogTools = tools;
jest.mock('~/data-provider', () => ({
  useWorkflowToolCatalogQuery: () => ({ data: { tools: mockCatalogTools }, isSuccess: true }),
}));
jest.mock('~/data-provider/MCP/directory', () => ({
  useMCPDirectoryQuery: () => ({
    isSuccess: true,
    data: {
      servers: [
        {
          serverId: 'fixture-stable-id',
          serverName: 'read-only-service',
          displayName: 'Authorized MCP',
          sourceType: 'TENANT_MANAGED',
          category: 'BUSINESS_DATA',
          available: true,
          serverEnabled: true,
          discoveryStatus: 'ready',
          tools: [{ name: 'search', enabled: true }],
        },
      ],
    },
  }),
}));
const Selector = require('../../src/components/BusinessSkills/Workflows/ToolSelector').default;
const Scope = require('../../src/components/BusinessSkills/Workflows/ToolSelector').ToolScope;
afterEach(() => {
  cleanup();
  mockCatalogTools = tools;
});

test.each([
  ['mcp', 'read-only-service', 'Authorized MCP', 'Enterprise documents'],
  ['builtin', 'documents', 'Enterprise documents', 'Authorized MCP'],
])(
  'the %s node picker only exposes its own source catalog',
  (source, resourceId, included, excluded) => {
    const change = jest.fn();
    render(<Selector value={{ source, resourceId, operation: '' }} onChange={change} />);
    if (source === 'mcp') {
      fireEvent.click(screen.getByRole('button', { name: /Authorized MCP/ }));
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(
        screen.getByRole('button', { name: /Authorized MCP.*com_ui_mcp_directory_business/ }),
      ).toBeTruthy();
      expect(screen.queryByText(excluded)).toBeNull();
    } else {
      fireEvent.click(screen.getByRole('combobox', { name: 'com_ui_workflow_service' }));
      expect(screen.getByRole('option', { name: included })).toBeTruthy();
      expect(screen.queryByRole('option', { name: excluded })).toBeNull();
    }
    expect(change).not.toHaveBeenCalled();
  },
);

test('an unavailable plugin remains a disabled catalog operation rather than a working node', () => {
  const change = jest.fn();
  render(
    <Selector
      value={{ source: 'builtin', resourceId: 'presentations', operation: '' }}
      onChange={change}
    />,
  );
  fireEvent.click(screen.getByRole('combobox', { name: 'com_ui_workflow_operation' }));
  const option = screen.getByRole('option', { name: /Generate PPTX/ });
  expect(option.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(option);
  expect(change).not.toHaveBeenCalled();
});

test('an authorized READY MCP operation remains selectable with its conservative write classification unchanged', () => {
  const change = jest.fn();
  render(
    <Selector
      value={{ source: 'mcp', resourceId: 'read-only-service', operation: '' }}
      onChange={change}
    />,
  );
  fireEvent.click(screen.getByRole('combobox', { name: 'com_ui_workflow_operation' }));
  const operation = screen.getByRole('option', { name: 'Search records' });
  expect(operation.getAttribute('aria-disabled')).not.toBe('true');
  fireEvent.click(operation);
  expect(change).toHaveBeenCalledWith(tools[0]);
  expect(tools[0].effect).toBe('write');
});

test('bounded agents may select authorized READY MCP tools without relabeling their effects or enabling unavailable plugins', () => {
  const change = jest.fn();
  render(<Scope value={[]} onChange={change} />);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workflow_add_tools' }));
  const operation = screen.getByRole('checkbox', { name: /Authorized MCP/ });
  expect(operation.disabled).toBe(false);
  fireEvent.click(operation);
  expect(change).toHaveBeenCalledWith([tools[0].ref]);
  expect(tools[0].effect).toBe('write');
  expect(screen.getByRole('checkbox', { name: /Presentations/ }).disabled).toBe(true);
  expect(screen.getByRole('checkbox', { name: /Unsupported writer/ }).disabled).toBe(true);
});

test('LLM scope lists services first, then shows each selected service’s tools and real schemas', async () => {
  const change = jest.fn();
  const first = {
    ...tools[0],
    inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
  };
  const other = {
    ...tools[0],
    ref: { ...tools[0].ref, resourceId: 'another-service', contractFingerprint: 'second-contract' },
    resourceName: 'Another MCP',
  };
  mockCatalogTools = [
    first,
    ...tools.slice(1),
    other,
    ...Array.from({ length: 100 }, (_, index) => ({
      ...other,
      ref: { ...other.ref, operation: `operation-${index}` },
      name: `Operation ${index}`,
    })),
  ];
  function Fixture() {
    const [selected, setSelected] = React.useState([]);
    return (
      <Scope
        source="mcp"
        value={selected}
        onChange={(next) => {
          setSelected(next);
          change(next);
        }}
      />
    );
  }
  render(<Fixture />);
  const trigger = screen.getByRole('button', { name: 'com_ui_workflow_add_tools' });
  fireEvent.click(trigger);
  const dialog = within(screen.getByRole('dialog', { name: 'com_ui_workflow_choose_skill' }));
  expect(dialog.queryAllByRole('checkbox')).toHaveLength(0);
  expect(dialog.queryByText('Generate Word')).toBeNull();

  const serverSearch = dialog.getByRole('textbox', { name: 'com_ui_search' });
  fireEvent.change(serverSearch, { target: { value: 'read-only-service' } });
  expect(dialog.queryByRole('button', { name: /Another MCP/ })).toBeNull();
  fireEvent.click(dialog.getByRole('button', { name: /Authorized MCP/ }));
  expect(screen.getByRole('dialog', { name: 'Authorized MCP' })).toBeTruthy();
  expect(dialog.getAllByRole('checkbox')).toHaveLength(1);
  fireEvent.click(dialog.getByText('com_ui_workflow_tool_schema'));
  expect(dialog.getByText(/"city"/)).toBeTruthy();
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Search records' }));
  expect(change).toHaveBeenLastCalledWith([first.ref]);

  fireEvent.click(dialog.getByRole('button', { name: 'com_ui_back' }));
  expect(dialog.getByRole('textbox', { name: 'com_ui_search' }).value).toBe('read-only-service');
  fireEvent.change(dialog.getByRole('textbox', { name: 'com_ui_search' }), {
    target: { value: '' },
  });
  fireEvent.click(dialog.getByRole('button', { name: /Another MCP/ }));
  const search = dialog.getByRole('textbox', { name: 'com_ui_workflow_search_tools' });
  expect(document.activeElement).toBe(search);
  expect(dialog.getAllByRole('checkbox')).toHaveLength(101);
  fireEvent.change(search, { target: { value: 'Search records' } });
  expect(dialog.getAllByRole('checkbox')).toHaveLength(1);
  const operation = dialog.getByRole('checkbox', { name: 'Search records' });
  expect(operation.checked).toBe(false);
  fireEvent.click(operation);
  expect(change).toHaveBeenLastCalledWith([first.ref, other.ref]);

  fireEvent.keyDown(operation, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  fireEvent.click(trigger);
  expect(screen.getByRole('dialog', { name: 'com_ui_workflow_choose_skill' })).toBeTruthy();
  expect(screen.queryByRole('checkbox')).toBeNull();
});

test('the MCP exception does not enable write operations from other sources', () => {
  const change = jest.fn();
  render(
    <Selector
      value={{ source: 'builtin', resourceId: 'unsupported-writer', operation: '' }}
      onChange={change}
    />,
  );
  fireEvent.click(screen.getByRole('combobox', { name: 'com_ui_workflow_operation' }));
  const operation = screen.getByRole('option', { name: 'Write outside workflow' });
  expect(operation.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(operation);
  expect(change).not.toHaveBeenCalled();
});
