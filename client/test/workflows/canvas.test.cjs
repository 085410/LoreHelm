/* global jest,test,expect,afterEach */
const React = require('react');
const { render, screen, fireEvent, cleanup, act, within } = require('@testing-library/react');
jest.mock('~/hooks', () => ({
  useLocalize: () => (key, values) => key + (values ? JSON.stringify(values) : ''),
}));
jest.mock('~/utils', () => ({ cn: jest.requireActual('../../src/utils/cn').default }));
jest.mock('../../src/components/BusinessSkills/Workflows/ToolSelector', () => ({
  sameTool: () => false,
}));
const Canvas = require('../../src/components/BusinessSkills/Workflows/Canvas').default;
const {
  connectionPath,
  cardHeight,
  cardWidth,
} = require('../../src/components/BusinessSkills/Workflows/geometry');
Element.prototype.scrollTo = () => {};
afterEach(cleanup);

function setup(disabled = false) {
  const definition = {
    schemaVersion: 1,
    nodes: [
      {
        id: 'if',
        name: '地区',
        type: 'condition',
        position: { x: 40, y: 40 },
        inputs: {},
        config: {
          branches: [
            { id: 'hubei', label: '湖北', left: 'city', operator: 'equals', right: 'value' },
          ],
        },
      },
      {
        id: 'out',
        name: '输出',
        type: 'output',
        position: { x: 420, y: 120 },
        inputs: {},
        config: { format: 'combined' },
      },
    ],
    edges: [{ source: 'if', target: 'out', sourceHandle: 'hubei' }],
  };
  const props = {
    definition,
    disabled,
    allowInspect: disabled,
    onSelect: jest.fn(),
    onMove: jest.fn(),
    onAdd: jest.fn(),
    onRemove: jest.fn(),
    onDuplicate: jest.fn(),
    onEdgesChange: jest.fn(),
    onRun: jest.fn(),
    onUndo: jest.fn(),
    onRedo: jest.fn(),
  };
  const view = render(
    <div className="rateweave-editor">
      <Canvas {...props} />
    </div>,
  );
  return { ...view, props, edge: view.container.querySelector('[data-workflow-edge]') };
}

test('read-only graphs remain inspectable but keyboard edits, history and edge deletion cannot mutate them', () => {
  const { props, edge } = setup(true);
  const node = screen.getByTestId('workflow-node-if');
  fireEvent.click(node);
  expect(props.onSelect).toHaveBeenCalledWith('if');
  fireEvent.keyDown(node, { key: 'ArrowRight' });
  fireEvent.keyDown(edge, { key: 'Delete' });
  fireEvent.keyDown(node, { key: 'z', ctrlKey: true });
  fireEvent.keyDown(node, { key: 'y', ctrlKey: true });
  expect(props.onMove).not.toHaveBeenCalled();
  expect(props.onEdgesChange).not.toHaveBeenCalled();
  expect(props.onUndo).not.toHaveBeenCalled();
  expect(props.onRedo).not.toHaveBeenCalled();
});

test('selecting a branch edge shows a plus on its curve; insertion keeps the branch handle', async () => {
  const { props, edge } = setup();
  fireEvent.keyDown(edge, { key: 'Enter' });
  expect(edge.getAttribute('data-selected')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rw_insert_node' }));
  const picker = await screen.findByRole('dialog');
  fireEvent.click(within(picker).getByTestId('workflow-add-python-'));
  expect(props.onAdd).toHaveBeenCalledWith('python', undefined, props.definition.edges[0]);
  fireEvent.keyDown(edge, { key: 'Delete' });
  expect(props.onEdgesChange).toHaveBeenCalledWith([]);
});

test('a new condition connection binds the chosen branch and uses the same curved preview', () => {
  const { props, container } = setup();
  const source = screen.getByRole('button', {
    name: 'com_ui_workflow_connect_source{"0":"地区","1":"else"}',
  });
  fireEvent.click(source);
  fireEvent.pointerMove(container.querySelector('.rateweave-canvas-viewport'), {
    clientX: 300,
    clientY: 300,
  });
  fireEvent.click(
    screen.getByRole('button', { name: 'com_ui_workflow_connect_target{"0":"输出"}' }),
  );
  expect(props.onEdgesChange).toHaveBeenCalledWith([
    props.definition.edges[0],
    { source: 'if', target: 'out', sourceHandle: 'else' },
  ]);
});

test('dropping a library node respects canvas scroll and zoom, and rejects legacy/forged drags', () => {
  const {props,container} = setup();
  const viewport = container.querySelector('.rateweave-canvas-viewport');
  jest.spyOn(viewport,'getBoundingClientRect').mockReturnValue({left:264,top:80});
  Object.assign(viewport,{scrollLeft:120,scrollTop:50});
  fireEvent.click(screen.getByRole('button',{name:'com_ui_workflow_zoom_out'}));
  const drop = (data) => {
    const event = new Event('drop',{bubbles:true,cancelable:true});
    Object.assign(event,{clientX:500,clientY:250,dataTransfer:{getData:()=>JSON.stringify(data)}});
    fireEvent(viewport,event);
  };
  drop({type:'llm'});
  expect(props.onAdd).toHaveBeenCalledTimes(1);
  const [type,source,edge,position] = props.onAdd.mock.calls[0];
  expect([type,source,edge]).toEqual(['llm',undefined,undefined]);
  expect(position.x).toBeCloseTo((500-264+120)/0.9);
  expect(position.y).toBeCloseTo((250-80+50)/0.9);
  drop({type:'tool',source:'mcp'});
  drop({type:'domain'});
  drop({type:'loop'});
  expect(props.onAdd).toHaveBeenCalledTimes(1);
});

test('the left library remains mounted after adding and retains its search text', () => {
  const { props } = setup();
  const search = screen.getByRole('textbox', { name: 'com_ui_workflow_search_nodes' });
  fireEvent.change(search, { target: { value: 'code' } });
  fireEvent.change(search, { target: { value: 'python' } });
  fireEvent.click(screen.getByTestId('workflow-add-python-'));
  expect(props.onAdd).toHaveBeenCalledWith('python', undefined, undefined);
  expect(screen.getByRole('textbox', { name: 'com_ui_workflow_search_nodes' })).toBe(search);
  expect(search.value).toBe('python');
});

test('Escape from a narrow-screen library closes only that library and does not close node configuration', () => {
  const { container } = setup();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workflow_add_node' }));
  const close = screen.getByRole('button', { name: 'com_ui_close' });
  jest.spyOn(close, 'getClientRects').mockReturnValue([{ width: 32 }]);
  const closeConfiguration = jest.fn();
  document.addEventListener('keydown', closeConfiguration);
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'com_ui_workflow_search_nodes' }), { key: 'Escape' });
  expect(container.querySelector('.rateweave-canvas').dataset.libraryOpen).toBe('false');
  expect(closeConfiguration).not.toHaveBeenCalled();
  document.removeEventListener('keydown', closeConfiguration);
});

test('writable node keyboard movement and graph history continue to dispatch normally', () => {
  const { props } = setup();
  const node = screen.getByTestId('workflow-node-if');
  fireEvent.keyDown(node, { key: 'ArrowRight' });
  expect(props.onMove).toHaveBeenCalledWith('if', { x: 56, y: 40 });
  fireEvent.keyDown(node, { key: 'z', ctrlKey: true });
  expect(props.onUndo).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(node, { key: 'z', ctrlKey: true, shiftKey: true });
  expect(props.onRedo).toHaveBeenCalledTimes(1);
});

test('the shared node menu dispatches pointer actions and protects the final output', () => {
  const { props } = setup();
  fireEvent.keyDown(screen.getByRole('button', { name: 'com_ui_workflow_node_menu{"0":"地区"}' }), { key: 'Enter' });
  fireEvent.click(screen.getByRole('menuitem', { name: 'com_ui_workflow_duplicate_node' }));
  expect(props.onDuplicate).toHaveBeenCalledWith('if');
  fireEvent.keyDown(screen.getByRole('button', { name: 'com_ui_workflow_node_menu{"0":"输出"}' }), { key: 'Enter' });
  expect(screen.getByRole('menuitem', { name: 'com_ui_workflow_remove_node' }).hasAttribute('data-disabled')).toBe(true);
  expect(props.onRemove).not.toHaveBeenCalled();
});

test('forward curves leave the source to the right; backward connections arc above both nodes', () => {
  expect(connectionPath({ x: 100, y: 80 }, { x: 300, y: 160 })).toBe(
    'M 100 80 C 200 80, 200 160, 300 160',
  );
  expect(connectionPath({ x: 300, y: 160 }, { x: 100, y: 80 })).toBe(
    'M 300 160 C 400 -40, 0 -40, 100 80',
  );
  expect(cardWidth).toBe(232);
  expect(cardHeight).toBe(164);
});

test('opening a graph starts at 100% despite saved zoom, while manual zoom survives edits until re-entry', () => {
  const fixture = setup();
  fixture.unmount();
  const props = {
    ...fixture.props,
    viewportKey: 'default-zoom-regression',
    definition: {
      ...fixture.props.definition,
      viewport: { x: 60, y: 90, zoom: 0.6 },
    },
  };
  const storageKey = `rateweave-viewport:${props.viewportKey}`;
  localStorage.setItem(storageKey, JSON.stringify({ x: 40, y: 80, zoom: 0.4 }));
  const view = render(<Canvas {...props} />);
  expect(screen.getByRole('button', { name: 'com_ui_workflow_zoom_reset' }).textContent).toBe('100%');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workflow_zoom_out' }));
  view.rerender(<Canvas {...props} definition={{ ...props.definition }} />);
  expect(screen.getByRole('button', { name: 'com_ui_workflow_zoom_reset' }).textContent).toBe('90%');
  view.unmount();
  render(<Canvas {...props} />);
  expect(screen.getByRole('button', { name: 'com_ui_workflow_zoom_reset' }).textContent).toBe('100%');
  localStorage.removeItem(storageKey);
});

test('inline forms resize the canvas, preserve text on collapse, and isolate editor keyboard shortcuts', () => {
  const oldObserver = global.ResizeObserver;
  const callbacks = [];
  global.ResizeObserver = class { constructor(callback) { callbacks.push(callback); } observe() {} disconnect() {} };
  const remove = jest.fn(), undo = jest.fn();
  const node = {id:'form',name:'Form',type:'llm',position:{x:40,y:40},inputs:{},config:{prompt:''}};
  function Fixture() {
    const [expanded, setExpanded] = React.useState('form');
    const target = {id:'target',name:'Target',type:'output',position:{x:500,y:40},inputs:{},config:{format:'combined'}};
    return <Canvas definition={{schemaVersion:1,nodes:[node,target],edges:[{source:'form',target:'target'}]}}
      selectedId="form" expandedId={expanded} onCollapse={()=>setExpanded(undefined)}
      onSelect={()=>{}} onExpand={()=>setExpanded('form')} onMove={()=>{}} onAdd={()=>{}}
      onRemove={remove} onUndo={undo} onRun={()=>{}}
      renderConfiguration={()=> <label>Prompt buffer<input aria-label="Prompt buffer" defaultValue="" /></label>} />;
  }
  const view = render(<Fixture />);
  const card = screen.getByTestId('workflow-node-form').closest('article');
  Object.defineProperties(card,{offsetWidth:{get:()=>360},offsetHeight:{get:()=>1000}});
  act(()=>callbacks[callbacks.length-1]());
  expect(screen.getByRole('group',{name:'com_ui_workflow_canvas'}).style.height).toBe('1220px');
  expect(view.container.querySelector('.rateweave-edge-line').getAttribute('d')).toBe('M 426 74 C 474 74, 420 74, 468 74');
  const input = screen.getByRole('textbox',{name:'Prompt buffer'});
  fireEvent.change(input,{target:{value:'unsaved buffer'}});
  fireEvent.keyDown(input,{key:'Delete'});
  fireEvent.keyDown(input,{key:'z',ctrlKey:true});
  expect(remove).not.toHaveBeenCalled(); expect(undo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'com_ui_workflow_collapse_node{"0":"Form"}'}));
  expect(card.querySelector('[data-workflow-config]').hidden).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'com_ui_workflow_expand_node{"0":"Form"}'}));
  expect(screen.getByRole('textbox',{name:'Prompt buffer'}).value).toBe('unsaved buffer');
  view.unmount(); global.ResizeObserver = oldObserver;
});
