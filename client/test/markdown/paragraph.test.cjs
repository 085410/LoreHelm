const React = require('react');
const { render, cleanup } = require('@testing-library/react');
const Paragraph = require('../../src/components/Chat/Messages/Content/Paragraph').default;
const { afterEach, expect, test } = require('@jest/globals');

const text = (value) => ({ type: 'text', value });
const strong = (value) => ({
  type: 'element',
  tagName: 'strong',
  properties: {},
  children: [text(value)],
});
const node = (children) => ({ type: 'element', tagName: 'p', properties: {}, children });
afterEach(cleanup);

test.each(['【一、武汉市 PM2.5 数据】', '【三、长沙市与武汉市趋势折线图】'])(
  'standalone %s is a block section at the content edge',
  (title) => {
    const { container } = render(
      React.createElement(
        Paragraph,
        { node: node([text('  '), strong(title), text('\n')]) },
        React.createElement('strong', null, title),
      ),
    );
    expect(container.querySelector('p').className).toBe('lorehelm-business-section-heading');
    expect(container.querySelector('p > strong').textContent).toBe(title);
  },
);

test.each([
  [node([strong('普通粗体')]), '普通粗体'],
  [node([text('正文'), strong('【行内粗体】')]), '正文【行内粗体】'],
  [node([strong('【第一段】'), strong('【第二段】')]), '两段'],
  [node([strong('【未完成的流式标题')]), '未完成'],
])('ordinary and incomplete bold keeps the existing paragraph layout', (ast, content) => {
  const { container } = render(React.createElement(Paragraph, { node: ast }, content));
  expect(container.querySelector('p').className).toBe('mb-2 whitespace-pre-wrap');
  expect(container.textContent).toBe(content);
});
