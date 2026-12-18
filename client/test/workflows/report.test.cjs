/* global jest,test,expect,afterEach */
const React = require('react');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');
const { BUILTIN_REPORT_TOOLS } = require('@lorehelm/data-provider');
const mockTools = BUILTIN_REPORT_TOOLS.map((ref) => ({
  ref: { ...ref, version: 'fixture-version', digest: 'fixture-digest' },
  dependency: { status: 'READY' },
}));
let mockUnavailable = false;
jest.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));
jest.mock('~/data-provider', () => ({
  useWorkflowToolCatalogQuery: () => ({
    isSuccess: true,
    data: {
      tools: mockUnavailable
        ? mockTools.map((tool) => ({ ...tool, dependency: { status: 'UNAVAILABLE' } }))
        : mockTools,
    },
  }),
}));
jest.mock('@lorehelm/client', () => ({
  Button: ({ children, variant: _variant, size: _size, ...props }) => (
    <button {...props}>{children}</button>
  ),
  Spinner: () => <span>loading</span>,
}));
const Builtins = require('../../src/components/Agents/Center/Builtins').default;
afterEach(() => {
  cleanup();
  mockUnavailable = false;
});

test('one report checkbox selects the complete existing file delivery bundle and clears it together', () => {
  let selected = [];
  function Fixture() {
    const [value, setValue] = React.useState([]);
    return (
      <Builtins
        value={value}
        onChange={(next) => {
          selected = next;
          setValue(next);
        }}
      />
    );
  }
  render(<Fixture />);
  expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(selected).toEqual(mockTools.map((tool) => tool.ref));
  expect(selected.some((ref) => ref.operation === 'data.aggregate')).toBe(false);
  expect(selected.every((ref) => ref.source === 'builtin')).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(selected).toEqual([]);
});

test('an existing single operation appears as the report switch without silently rewriting its pin', () => {
  const change = jest.fn();
  const legacy = { ...mockTools[0].ref, digest: 'preserved-legacy-pin' };
  render(<Builtins value={[legacy]} onChange={change} />);
  expect(screen.getByRole('checkbox').checked).toBe(true);
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox'));
  expect(change).toHaveBeenCalledWith([]);
});

test('catalog authorization or dependency failure cannot enable file delivery but permits deselection', () => {
  mockUnavailable = true;
  const change = jest.fn();
  const view = render(<Builtins value={[]} onChange={change} />);
  expect(screen.getByRole('checkbox').disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(change).not.toHaveBeenCalled();
  view.rerender(<Builtins value={[mockTools[0].ref]} onChange={change} />);
  expect(screen.getByRole('checkbox').disabled).toBe(false);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(change).toHaveBeenCalledWith([]);
});
