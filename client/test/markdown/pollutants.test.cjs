const React = require('react');
const ReactMarkdown = require('react-markdown').default;
const remarkGfm = require('remark-gfm').default;
const supersub = require('remark-supersub').default;
const remarkMath = require('remark-math').default;
const rehypeKatex = require('rehype-katex').default;
const { render, cleanup } = require('@testing-library/react');
const { afterEach, test, expect } = require('@jest/globals');
const { rehypeChatTypography } = require('../../src/components/Chat/Messages/Content/typography');
const { formatPollutants } = require('../../src/utils/pollutants');
const Paragraph = require('../../src/components/Chat/Messages/Content/Paragraph').default;
const PollutantText = require('../../src/components/Chat/Messages/Content/PollutantText').default;
const {
  splitMarkdownIntoBlocks,
} = require('../../src/components/Chat/Messages/Content/splitMarkdown');

afterEach(cleanup);
const display = (content) =>
  React.createElement(
    ReactMarkdown,
    {
      remarkPlugins: [supersub, [remarkGfm, { singleTilde: false }], remarkMath],
      rehypePlugins: [rehypeKatex, rehypeChatTypography],
      components: { p: Paragraph },
    },
    content,
  );
const subscripts = (container) =>
  [...container.querySelectorAll('sub')].map((node) => node.textContent);

test('snapshot prose and table headings/cells use subscripts without changing readings or units', () => {
  const content =
    '**主要因子：** PM2.5 31 μg/m³、PM10 48 μg/m³、O3 138 μg/m³、NO2 8 μg/m³、SO2 13 μg/m³、CO 0.6 mg/m³\n\n| PM2.5 | PM10 | 首要污染物 |\n| --- | --- | --- |\n| 31 | 48 | PM2.5 |';
  const { container } = render(display(content));
  expect(subscripts(container)).toEqual(['2.5', '10', '3', '2', '2', '2.5', '10', '2.5']);
  expect(container.querySelector('p').textContent).toContain('CO 0.6 mg/m³');
  expect(container.querySelector('strong').textContent).toBe('主要因子：');
  expect([...container.querySelectorAll('td')].map((cell) => cell.textContent)).toEqual([
    '31',
    '48',
    'PM2.5',
  ]);
  expect(content).toContain('PM2.5 31 μg/m³');
});

test('Unicode, case and space variants share the same display and do not nest existing subscripts', () => {
  const { container } = render(
    display('PM₂.₅、pm 10、SO₂、no2、O₃、CO2、NH3、CH4、H2S、N2O、NOx、SOₓ、SO~2~'),
  );
  expect(subscripts(container)).toEqual([
    '2.5',
    '10',
    '2',
    '2',
    '3',
    '2',
    '3',
    '4',
    '2',
    '2',
    'x',
    'x',
    '2',
  ]);
  expect(container.querySelector('sub sub')).toBeNull();
  expect(formatPollutants('PM2.5、PM10、NO2、SO2、O3、CO 0.6 mg/m³')).toBe(
    'PM₂.₅、PM₁₀、NO₂、SO₂、O₃、CO 0.6 mg/m³',
  );
});

test('code, math, URLs and identifiers retain their literal source; readable link labels format', () => {
  const { container } = render(
    display(
      '`PM2.5 SO2`\n\n```json\n{"PM10": 48}\n```\n\n$\\mathrm{SO2}$\n\nhttps://example.test/PM10\n\n[PM2.5报告](https://example.test/PM2.5?q=SO2)\n\nPM100 PM2.50 PM10.5 sensor_PM10 NO20 SS431099 AQI 48 10:00',
    ),
  );
  expect(
    [...container.querySelectorAll('code:not(.language-math)')].map((code) =>
      code.textContent.trim(),
    ),
  ).toEqual(['PM2.5 SO2', '{"PM10": 48}']);
  expect(container.querySelector('.katex sub')).toBeNull();
  expect(container.querySelectorAll('a')[0].textContent).toBe('https://example.test/PM10');
  expect(container.querySelectorAll('a')[1].getAttribute('href')).toBe(
    'https://example.test/PM2.5?q=SO2',
  );
  expect(subscripts(container)).toEqual(['2.5']);
  expect(container.textContent).toContain(
    'PM100 PM2.50 PM10.5 sensor_PM10 NO20 SS431099 AQI 48 10:00',
  );
});

test('business section titles retain their heading layout and subscript children', () => {
  const { container } = render(display('**【一、PM2.5 与 SO2 数据】**'));
  expect(container.querySelector('p').className).toBe('lorehelm-business-section-heading');
  expect(subscripts(container)).toEqual(['2.5', '2']);
});

test('Markdown hard breaks create one visual break even in pre-wrapped paragraphs', () => {
  const { container } = render(
    display('**最新时次：** 14:00  \n**AQI：** 48  \n**主要因子：** PM2.5 31 μg/m³'),
  );
  expect(container.querySelectorAll('br')).toHaveLength(2);
  for (const br of container.querySelectorAll('br'))
    expect(br.nextSibling.textContent).not.toMatch(/^\n/);
  expect(subscripts(container)).toEqual(['2.5']);
});

test('cumulative streaming and historical block rendering converge to identical output', () => {
  const content =
    '今日PM2.5浓度为31 μg/m³，SO2为13 μg/m³。\n\n| PM10 | O3 |\n| --- | --- |\n| 48 | 138 |';
  const view = render(display(''));
  for (let length = 1; length <= content.length; length++)
    view.rerender(display(content.slice(0, length)));
  const streamed = view.container.innerHTML;
  view.unmount();
  const persisted = render(display(content));
  expect(persisted.container.innerHTML).toBe(streamed);
  persisted.unmount();
  const blocks = splitMarkdownIntoBlocks(content);
  expect(blocks.map((block) => block.raw)).toEqual([
    '今日PM2.5浓度为31 μg/m³，SO2为13 μg/m³。',
    '| PM10 | O3 |\n| --- | --- |\n| 48 | 138 |',
  ]);
  const blocked = render(
    React.createElement(
      React.Fragment,
      null,
      blocks.map((block, index) =>
        React.createElement(React.Fragment, { key: index }, display(block.raw)),
      ),
    ),
  );
  expect(blocked.container.innerHTML).toBe(streamed.replace(/>\n</g, '><'));
});

test('plain text table cells escape HTML and apply the same formula rules', () => {
  const { container } = render(
    React.createElement(PollutantText, null, '<source> PM2.5 31、SO2 13'),
  );
  expect(container.textContent).toBe('<source> PM2.5 31、SO2 13');
  expect(container.querySelector('source')).toBeNull();
  expect(subscripts(container)).toEqual(['2.5', '2']);
});
