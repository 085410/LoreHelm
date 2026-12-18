const React = require('react');
const { render, screen, cleanup } = require('@testing-library/react');
const { test, expect, afterEach } = require('@jest/globals');
const ReactMarkdown = require('react-markdown').default;
const remarkGfm = require('remark-gfm').default;
const {
  sourceReference,
  wikiLinkSlug,
  wikiMarkdown,
} = require('../../src/components/RemoteKnowledge/markdown');

afterEach(cleanup);

test('Chinese hierarchical Wiki links round-trip into the same remote page identity', () => {
  const slug = 'entity/环境空气质量';
  const content = `参见 [[${slug}|环境空气质量]] 和 [[concept/pm-25]]。`;
  const transformed = wikiMarkdown(content);
  const hrefs = [...transformed.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1]);
  expect(hrefs.map(wikiLinkSlug)).toEqual([slug, 'concept/pm-25']);
  render(React.createElement(ReactMarkdown, { children: transformed }));
  expect(screen.getByRole('link', { name: '环境空气质量' }).getAttribute('href')).toBe(hrefs[0]);
  expect(screen.getByRole('link', { name: 'pm 25' })).not.toBeNull();
});

test('Wiki aliases inside a GFM table preserve column count, numbers, and units', () => {
  const content = '| 指标 | 数值 | 单位 |\n|---|---:|---|\n| [[entity/氯仿|氯仿]] | 102 | μg/m³ |';
  render(
    React.createElement(ReactMarkdown, {
      children: wikiMarkdown(content),
      remarkPlugins: [remarkGfm],
    }),
  );
  expect(screen.getAllByRole('columnheader')).toHaveLength(3);
  expect(screen.getAllByRole('cell')).toHaveLength(3);
  expect(screen.getByRole('link', { name: '氯仿' })).not.toBeNull();
  expect(screen.getByRole('cell', { name: '102' })).not.toBeNull();
  expect(screen.getByRole('cell', { name: 'μg/m³' })).not.toBeNull();
});

test.each(['```', '~~~~'])(
  'preserves code examples in %s fences and inline code without turning them into navigation',
  (fence) => {
    const content = [
      '示例 `[[entity/code|code]]`。',
      `${fence}text`,
      '[[entity/code|code]]',
      fence,
      '实际链接 [[entity/real|实际页面]]。',
    ].join('\n');
    const transformed = wikiMarkdown(content);
    expect(transformed).toContain('`[[entity/code|code]]`');
    expect(transformed).toContain(`${fence}text\n[[entity/code|code]]\n${fence}`);
    expect(transformed).toContain('[实际页面](#wiki/entity%2Freal)');
  },
);

test.each([
  '../other',
  'entity/../other',
  'entity/%2e%2e/other',
  'entity/%252e%252e/other',
  '//example.test/other',
  'entity\\other',
  'entity/other?secret=value',
  'entity/other#fragment',
  'entity/\u0000other',
])('rejects unsafe page routing for %j', (slug) => {
  expect(wikiLinkSlug(`#wiki/${encodeURIComponent(slug)}`)).toBeUndefined();
  expect(wikiMarkdown(`[[${slug}|页面]]`)).not.toContain('](#wiki/');
});

test.each([undefined, 'https://example.test/page', '#ordinary-anchor', '#wiki/%ZZ', '#wiki/'])(
  'never treats external or malformed URLs as internal Wiki navigation: %j',
  (href) => expect(wikiLinkSlug(href)).toBeUndefined(),
);

test('keeps source document identity separate from titles containing pipes', () => {
  expect(sourceReference('document-id | title | continued')).toEqual({
    id: 'document-id',
    title: 'title | continued',
  });
  expect(sourceReference(' document-id ')).toEqual({ id: 'document-id', title: '' });
});
