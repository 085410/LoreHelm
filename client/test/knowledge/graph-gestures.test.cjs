const React = require('react');
const { test, expect, jest: testJest, afterEach } = require('@jest/globals');
const { cleanup, fireEvent, render } = require('@testing-library/react');

testJest.mock('../../src/components/RemoteKnowledge/graph.css', () => ({}));
testJest.mock('@lorehelm/client', () => ({ Button: 'button' }));
testJest.mock('~/hooks', () => ({ useLocalize: () => (key) => key }));

const Graph = require('../../src/components/RemoteKnowledge/Graph').default;

const nodes = ['a', 'b', 'c'].map((slug) => ({
  slug,
  title: slug,
  page_type: 'entity',
  link_count: 2,
}));
const edges = [
  { source: 'a', target: 'b' },
  { source: 'c', target: 'a' },
];

afterEach(cleanup);

test.each(['mouse', 'touch'])(
  '%s drag moves the page and its links without opening it, then a tap opens it once',
  (pointerType) => {
    window.ResizeObserver = class {
      observe() {}
      disconnect() {}
    };
    window.CSS = { ...window.CSS, escape: (slug) => slug };
    const onSelect = testJest.fn();
    const { container } = render(React.createElement(Graph, { nodes, edges, onSelect }));
    const group = container.querySelector('[data-wiki-node="a"]');
    group.setPointerCapture = testJest.fn();
    const outgoing = container.querySelector('line[data-source="a"]');
    const incoming = container.querySelector('line[data-target="a"]');
    const root = group.parentElement;
    const original = group.getAttribute('transform');
    const camera = root.getAttribute('transform');
    const originalEnd = incoming.getAttribute('x2');
    const x1 = Number(outgoing.getAttribute('x1'));
    function pointer(type, clientX) {
      const event = new MouseEvent(type, { bubbles: true, clientX, clientY: 100, button: 0 });
      Object.assign(event, { pointerId: 1, pointerType, isPrimary: true });
      fireEvent(group, event);
    }
    pointer('pointerdown', 100);
    pointer('pointermove', 170);
    pointer('pointerup', 170);
    fireEvent.click(group, { detail: 1 });
    expect(group.getAttribute('transform')).not.toBe(original);
    expect(Number(outgoing.getAttribute('x1')) - x1).toBeCloseTo(70 / 1.4);
    expect(incoming.getAttribute('x2')).not.toBe(originalEnd);
    expect(root.getAttribute('transform')).toBe(camera);
    expect(onSelect).not.toHaveBeenCalled();

    const pinned = group.getAttribute('transform');
    pointer('pointerdown', 170);
    pointer('pointermove', 220);
    pointer('pointercancel', 220);
    expect(group.getAttribute('transform')).toBe(pinned);
    expect(onSelect).not.toHaveBeenCalled();

    pointer('pointerdown', 170);
    pointer('pointerup', 171);
    fireEvent.click(group, { detail: 1 });
    expect(group.getAttribute('transform')).toBe(pinned);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('a');
  },
);
