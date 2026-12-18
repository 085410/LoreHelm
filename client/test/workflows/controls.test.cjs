/* global jest,test,expect,afterEach */
const React = require('react');
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
const { render, screen, fireEvent, cleanup, act, renderHook } = require('@testing-library/react');
jest.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jest.mock('~/utils', () => ({ cn: jest.requireActual('../../src/utils/cn').default }));
jest.mock('../../src/components/BusinessSkills/Workflows/ToolSelector', () => ({
  sameTool: () => false,
}));
const JsonEditor = require('../../src/components/BusinessSkills/Workflows/JsonValueEditor').default;
const SchemaInputs = require('../../src/components/BusinessSkills/Workflows/SchemaInputs').default;
const useGraphHistory =
  require('../../src/components/BusinessSkills/Workflows/useGraphHistory').default;
afterEach(cleanup);

test('streaming request failures preserve JSON diagnostic codes instead of only showing an HTTP status', () => {
  const { workflowErrorCode } = require('../../src/components/BusinessSkills/Workflows/draft');
  expect(workflowErrorCode({response:{data:'{"error":"WORKFLOW_INVALID_DEFINITION"}'}})).toBe('WORKFLOW_INVALID_DEFINITION');
  expect(workflowErrorCode({response:{data:'<html>upstream unavailable</html>'}})).toBeUndefined();
});

test('JSON form rejects a wrong container without emitting stale data, then reflects an external undo', () => {
  const change = jest.fn(),
    validity = jest.fn();
  const { rerender } = render(
    <JsonEditor
      label="parameters"
      value={{ limit: 2 }}
      objectOnly
      onChange={change}
      onValidityChange={validity}
    />,
  );
  fireEvent.change(screen.getByLabelText('parameters'), { target: { value: '[1,2]' } });
  expect(change).not.toHaveBeenCalled();
  expect(validity).toHaveBeenLastCalledWith(true);
  expect(screen.getByLabelText('parameters').value).toBe('[1,2]');
  rerender(
    <JsonEditor
      label="parameters"
      value={{ limit: 1 }}
      objectOnly
      onChange={change}
      onValidityChange={validity}
    />,
  );
  expect(JSON.parse(screen.getByLabelText('parameters').value)).toEqual({ limit: 1 });
  expect(validity).toHaveBeenLastCalledWith(false);
});

test('schema fields emit typed constants, preserve schema defaults until selected, and reject invalid object JSON', () => {
  let latest, invalid;
  const node = {
    id: 'tool',
    name: 'query',
    type: 'tool',
    config: { tool: { source: 'mcp', resourceId: 'service', operation: 'read' } },
    inputs: {},
  };
  const schema = {
    type: 'object',
    properties: {
      limit: { type: 'integer', default: 5 },
      enabled: { type: 'boolean' },
      options: { type: 'object' },
    },
    required: ['limit'],
  };
  function Fixture() {
    const [inputs, setInputs] = React.useState({});
    return (
      <SchemaInputs
        node={{ ...node, inputs }}
        definition={{ schemaVersion: 1, nodes: [node], edges: [] }}
        schema={schema}
        onChange={(value) => {
          latest = value;
          setInputs(value);
        }}
        onValidityChange={(value) => (invalid = value)}
      />
    );
  }
  render(<Fixture />);
  expect(latest).toBeUndefined();
  fireEvent.change(screen.getByLabelText('limit'), { target: { value: '12' } });
  fireEvent.click(screen.getByLabelText('enabled'));
  expect(latest.limit).toEqual({ kind: 'literal', value: 12 });
  expect(latest.enabled).toEqual({ kind: 'literal', value: true });
  fireEvent.change(screen.getByLabelText('options · com_ui_workflow_literal_json'), {
    target: { value: '[]' },
  });
  expect(invalid).toBe(true);
  expect(latest.options).toBeUndefined();
  fireEvent.change(screen.getByLabelText('options · com_ui_workflow_literal_json'), {
    target: { value: '{"region":"fixture"}' },
  });
  expect(invalid).toBe(false);
  expect(latest.options).toEqual({ kind: 'literal', value: { region: 'fixture' } });
});

test('a drag gesture undoes atomically, redo restores it, and a new edit discards the redo branch', () => {
  const graph = (x) => ({
    schemaVersion: 1,
    nodes: [{ id: 'n', position: { x, y: 0 } }],
    edges: [],
  });
  const { result } = renderHook(() => {
    const [definition, setDefinition] = React.useState(graph(0));
    const history = useGraphHistory(definition);
    return {
      definition,
      history,
      move: (x) => {
        history.record();
        setDefinition(graph(x));
      },
      undo: () => {
        const previous = history.undo();
        if (previous) setDefinition(previous);
      },
      redo: () => {
        const next = history.redo();
        if (next) setDefinition(next);
      },
    };
  });
  act(() => result.current.history.begin());
  act(() => result.current.move(10));
  act(() => result.current.move(20));
  act(() => result.current.history.end());
  act(() => result.current.undo());
  expect(result.current.definition.nodes[0].position.x).toBe(0);
  act(() => result.current.redo());
  expect(result.current.definition.nodes[0].position.x).toBe(20);
  act(() => result.current.undo());
  act(() => result.current.move(30));
  expect(result.current.history.canRedo).toBe(false);
});

test('clarification values follow the waiting snapshot schema while old checkpoints retain string answers', () => {
  const { parseWaitingAnswers } = require('../../src/components/Agents/Center/WaitingInputs');
  const schemas = [
    { name: 'count', schema: { type: 'integer' } },
    { name: 'approved', schema: { type: 'boolean' } },
    { name: 'payload', schema: { type: 'object' } },
    { name: 'rows', schema: { type: 'array' } },
    { name: 'region', schema: { type: 'string', enum: ['fixture-region'] } },
  ];
  expect(
    parseWaitingAnswers(
      schemas.map((f) => f.name),
      schemas,
      {
        count: '12',
        approved: 'false',
        payload: '{"total":10}',
        rows: '[2,3,5]',
        region: '"fixture-region"',
      },
      '',
    ),
  ).toEqual({
    count: 12,
    approved: false,
    payload: { total: 10 },
    rows: [2, 3, 5],
    region: 'fixture-region',
  });
  expect(() => parseWaitingAnswers(['count'], schemas, { count: '1.2' }, '')).toThrow(
    'WORKBENCH_WAITING_INPUT_TYPE:count:integer',
  );
  expect(() => parseWaitingAnswers(['payload'], schemas, { payload: '[]' }, '')).toThrow(
    'WORKBENCH_WAITING_INPUT_TYPE:payload:object',
  );
  expect(parseWaitingAnswers(['count'], undefined, { count: '12' }, '')).toEqual({ count: '12' });
});
