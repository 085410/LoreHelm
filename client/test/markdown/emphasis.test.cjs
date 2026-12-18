const React = require('react');
const { render, cleanup } = require('@testing-library/react');
const ReactMarkdown = require('react-markdown').default;
const { afterEach, describe, test, expect } = require('@jest/globals');
const {
  normalizeMarkdownEmphasis,
  remarkCjkEmphasis,
} = require('../../src/components/Chat/Messages/Content/emphasis');
const {
  splitMarkdownIntoBlocks,
} = require('../../src/components/Chat/Messages/Content/splitMarkdown');

afterEach(cleanup);
const display = (content) =>
  React.createElement(
    ReactMarkdown,
    { remarkPlugins: [remarkCjkEmphasis] },
    normalizeMarkdownEmphasis(content),
  );
describe('Markdown emphasis', () => {
  test.each([
    ['22:00 达 **135（98）**为窗口峰值', '135（98）'],
    ['22:00 达 **135（98） **为窗口峰值', '135（98）'],
    ['22:00 达 ** 135（98） **为窗口峰值', '135（98）'],
    ['22:00 达 **135 (98) **为窗口峰值', '135 (98)'],
    ['窗口内呈现**两段颗粒物高值、白天回落 **的形态', '两段颗粒物高值、白天回落'],
  ])('numeric and padded bold from report text renders without markers: %s', (raw, expected) => {
    const original = render(React.createElement(ReactMarkdown, null, raw));
    expect(original.container.textContent).toContain('**');
    original.unmount();
    const { container } = render(display(raw));
    expect(container.querySelector('strong')?.textContent).toBe(expected);
    expect(container.textContent).not.toContain('**');
    expect(normalizeMarkdownEmphasis(raw)).toBe(raw);
    expect(splitMarkdownIntoBlocks(raw)[0].raw).toBe(raw);
  });

  test('the complete list item preserves other bold spans and all numeric facts', () => {
    const raw = '- **傍晚至夜间段**：19:00 AQI 101（PM2.5 61）**重新进入轻度污染**，20:00 111（72），**21:00 跃升至 132（95）**，22:00 达 **135（98） **为窗口峰值；23:00 130（92）、17日00:00 128（90）。';
    const { container } = render(display(raw));
    expect([...container.querySelectorAll('strong')].map((e) => e.textContent)).toEqual([
      '傍晚至夜间段',
      '重新进入轻度污染',
      '21:00 跃升至 132（95）',
      '135（98）',
    ]);
    expect(container.textContent).not.toContain('**');
    expect(container.textContent).toContain('23:00 130（92）、17日00:00 128（90）');
    expect(splitMarkdownIntoBlocks(raw)[0].raw).toBe(raw);
  });

  test('numeric bold repairs cumulative stream updates, including padded closing delimiters', () => {
    const chunks = ['22:00 达 **135', '（98） ', '*', '*为窗口峰值'];
    const view = render(display(''));
    let accumulated = '';
    for (const chunk of chunks) {
      accumulated += chunk;
      view.rerender(display(accumulated));
    }
    expect(view.container.querySelector('strong').textContent).toBe('135（98）');
    expect(view.container.textContent).toBe('22:00 达 135（98） 为窗口峰值');
    expect(normalizeMarkdownEmphasis(accumulated)).toBe(accumulated);
  });

  test.each([
    '`**135（98） **为`',
    '```text\n**135（98） **为\n```',
    '[**135（98） **为](https://example.test)',
    '\\*\\*135（98） \\*\\*为',
    'https://example.test/**135（98）**为',
    '2 ** 3 ** 4',
  ])('numeric compatibility leaves protected and ambiguous literal text alone: %s', (raw) => {
    const { container } = render(display(raw));
    expect(container.querySelector('strong')).toBeNull();
    expect(container.textContent).toContain('**');
    expect(normalizeMarkdownEmphasis(raw)).toBe(raw);
  });
  test.each([
    ['**03:00 AQI 103（PM2.5 63，PM10 98）**为唯一超百小时', '03:00 AQI 103（PM2.5 63，PM10 98）'],
    ['呈典型**"凌晨高值 + 白天低值 + 夜间回升"**日变化形态', '"凌晨高值 + 白天低值 + 夜间回升"'],
  ])(
    'persisted hotspot emphasis renders as strong without visible markers: %s',
    (raw, expected) => {
      const { container } = render(display(raw));
      expect(container.querySelector('strong')?.textContent).toBe(expected);
      expect(container.textContent).not.toContain('**');
      expect(normalizeMarkdownEmphasis(raw)).toBe(raw);
      expect(
        splitMarkdownIntoBlocks(raw)
          .map((block) => block.raw)
          .join(''),
      ).toBe(raw);
    },
  );

  test('balanced metric emphasis inside protected code, links and escaped text stays literal', () => {
    const raw =
      '`**03:00 AQI 103（PM2.5 63）**为`\n\n[**03:00 AQI 103（PM2.5 63）**为](https://example.test)\n\n\\*\\*凌晨高值 + 白天低值\\*\\*日变化';
    const { container } = render(display(raw));
    expect(container.querySelectorAll('strong')).toHaveLength(0);
    expect(container.querySelector('code').textContent).toContain('**');
    expect(container.querySelector('a').textContent).toContain('**');
  });

  test('hotspot emphasis remains correct when closing markers arrive in later stream chunks', () => {
    const chunks = ['**03:00 AQI 103（PM2.5 63，PM10 98）', '*', '*为唯一超百小时'];
    const view = render(display(''));
    let accumulated = '';
    for (const chunk of chunks) {
      accumulated += chunk;
      view.rerender(display(accumulated));
    }
    expect(view.container.querySelector('strong').textContent).toBe(
      '03:00 AQI 103（PM2.5 63，PM10 98）',
    );
    expect(view.container.textContent).not.toContain('**');
  });
  test('reproduces persisted CJK punctuation root cause and renders both balanced spans as strong', () => {
    const raw = '平均时间涵盖**年平均**和**日平均（24小时平均）**等，两者定义';
    const original = render(React.createElement(ReactMarkdown, null, raw));
    expect(original.container.querySelectorAll('strong')).toHaveLength(1);
    original.unmount();
    const { container } = render(display(raw));
    expect([...container.querySelectorAll('strong')].map((e) => e.textContent)).toEqual([
      '年平均',
      '日平均（24小时平均）',
    ]);
    expect(normalizeMarkdownEmphasis(raw)).toBe(raw);
    expect(container.textContent).not.toContain('*');
  });
  test.each(['*文本**', '**文本*', '*文本*\\*', '\\**文本*', '*日平均（24小时平均）**'])(
    'conservative malformed marker repair: %s',
    (raw) => {
      const { container } = render(display(raw));
      expect(container.querySelector('strong')).not.toBeNull();
      expect(container.textContent).not.toContain('*');
    },
  );
  test.each([
    '**加粗**',
    '*斜体*',
    '`*foo**`',
    '`*文本**`',
    '```md\n*文本**\n```',
    '[*文本**](https://example.test/path)',
    '<https://example.test/*文本**>',
    'https://example.test/*文本**',
    'www.example.test/*文本**',
    '2 * 3',
    '2 \\* 3',
    '$$a * 文本**$$',
    '业务编号 A*123',
    '***强调***',
    '\\*普通业务星号\\*',
  ])('protected syntax remains byte-identical: %s', (raw) =>
    expect(normalizeMarkdownEmphasis(raw)).toBe(raw),
  );
  test('normal bold and italic and inline code retain their actual DOM semantics', () => {
    const { container } = render(display('**加粗** 和 *斜体* 与 `*文本**`'));
    expect(container.querySelector('strong').textContent).toBe('加粗');
    expect(container.querySelector('em').textContent).toBe('斜体');
    expect(container.querySelector('code').textContent).toBe('*文本**');
  });
  test('balanced link labels and escaped literals are not reparsed by the CJK plugin', () => {
    const raw =
      '[**日平均（24小时平均）**等](https://example.test)\n\n\\*\\*日平均（24小时平均）\\*\\*等';
    const { container } = render(display(raw));
    expect(container.querySelector('a').getAttribute('href')).toBe('https://example.test');
    expect(container.querySelectorAll('strong')).toHaveLength(0);
  });
  test('streaming re-renders accumulated content; final block slices retain correct emphasis', () => {
    const chunks = ['**日平均', '（24小时平均）**', '等'];
    let accumulated = '';
    const view = render(display(''));
    for (const chunk of chunks) {
      accumulated += chunk;
      view.rerender(display(accumulated));
    }
    expect(accumulated).toBe('**日平均（24小时平均）**等');
    expect(view.container.querySelector('strong').textContent).toBe('日平均（24小时平均）');
    expect(view.container.textContent).toBe('日平均（24小时平均）等');
    expect(splitMarkdownIntoBlocks(normalizeMarkdownEmphasis(accumulated))[0].raw).toBe(
      accumulated,
    );
  });
  test('CJK fallback never repairs emphasis-shaped text inside a plain URL', () => {
    const raw = 'https://example.test/**日平均（均值）**等';
    const { container } = render(display(raw));
    expect(container.querySelector('strong')).toBeNull();
    expect(container.textContent).toBe(raw);
  });
});
