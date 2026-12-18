const React = require('react');
const { render, cleanup } = require('@testing-library/react');
const { test, expect, afterEach } = require('@jest/globals');
const Markdown = require('react-markdown').default;
const { rehypeChartGroups } = require('../../src/components/Chat/Messages/Content/charts');
const {
  splitMarkdownIntoBlocks,
} = require('../../src/components/Chat/Messages/Content/splitMarkdown');
const { parseRateChartSpec } = require('@lorehelm/data-provider');

const rose = (title) => ({
  type: 'windRose',
  title,
  directions: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'],
  unit: '次',
  series: [{ name: '观测', data: [3, 1, 0, 0, 0, 0, 1, 4] }],
});
const fence = (spec) => '```ratechart\n' + JSON.stringify(spec) + '\n```';
const components = {
  pre: ({ children }) => children,
  code: ({ children }) =>
    React.createElement('figure', null, parseRateChartSpec(String(children))?.title ?? 'invalid'),
};
afterEach(cleanup);

test.each([2, 3, 4, 6])(
  'adjacent %i wind roses become one responsive group in their source order',
  (count) => {
    const content =
      'Before\n\n' +
      Array.from({ length: count }, (_, i) => fence(rose('Panel ' + i))).join('\n\n') +
      '\n\nAfter';
    const { container } = render(
      React.createElement(Markdown, { rehypePlugins: [rehypeChartGroups], components }, content),
    );
    const group = container.querySelector('.lorehelm-windrose-grid');
    expect(group.dataset.wideColumns).toBe(count % 3 === 0 ? '3' : '2');
    expect([...group.querySelectorAll('figure')].map((el) => el.textContent)).toEqual(
      Array.from({ length: count }, (_, i) => 'Panel ' + i),
    );
    expect(container.firstChild.textContent).toBe('Before');
    expect(container.lastChild.textContent).toBe('After');
  },
);

test.each([
  'Explanation',
  '### New section',
  fence({ ...rose('Other'), type: 'pie' }),
  '```ratechart\n{\n```',
])('prose, headings and other/invalid charts prevent grouping: %s', (separator) => {
  const content = fence(rose('A')) + '\n\n' + separator + '\n\n' + fence(rose('B'));
  const { container } = render(
    React.createElement(Markdown, { rehypePlugins: [rehypeChartGroups], components }, content),
  );
  expect(container.querySelector('.lorehelm-windrose-group')).toBeNull();
});

test('streaming block splits keep adjacent completed roses together and retain runnable code indices', () => {
  const content =
    '```python\nprint(1)\n```\n\n' +
    fence(rose('A')) +
    '\n\n' +
    fence(rose('B')) +
    '\n\nExplanation\n\n```python\nprint(2)\n```';
  const blocks = splitMarkdownIntoBlocks(content);
  expect(blocks).toHaveLength(4);
  expect(blocks[1].raw).toBe(fence(rose('A')) + '\n\n' + fence(rose('B')));
  expect(blocks.map((block) => block.codeBlockCount)).toEqual([1, 0, 0, 1]);
  const incomplete = splitMarkdownIntoBlocks(
    fence(rose('A')) + '\n\n```ratechart\n{"type":"windRose"',
  );
  expect(incomplete).toHaveLength(2);
});

test('adjacent radars survive streaming splits and share the responsive circular grid; prose ends a group', () => {
  const radar = (title) => ({ type: 'radar', title, basis: 'Prior mean = 1', indicators: ['a','b','c'].map((name) => ({ name, unit: '', max: 2 })), series: [{ name: 'Observed', data: [1,1,1] }] });
  const content = fence(radar('Morning')) + '\n\n' + fence(radar('Evening')) + '\n\nInterpretation\n\n' + fence(radar('Separate'));
  const blocks = splitMarkdownIntoBlocks(content);
  expect(blocks[0].raw).toContain('Morning'); expect(blocks[0].raw).toContain('Evening');
  const { container } = render(React.createElement(Markdown, { rehypePlugins: [rehypeChartGroups], components }, content));
  expect(container.querySelector('.lorehelm-windrose-grid').querySelectorAll('figure')).toHaveLength(2);
  expect(container.querySelectorAll('figure')).toHaveLength(3);
});
