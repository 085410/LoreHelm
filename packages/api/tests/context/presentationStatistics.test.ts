jest.mock('@langchain/mistralai', () => ({}));
import {
  renderSourceStatistics,
  statisticsNarrative,
  statisticsNotice,
  upstreamStatistics,
} from '../../src/agents/statistics';

const source = {
  content: [
    { type: 'text' as const, text: '- PM₂.₅ 浓度：28.20，上年同期：31.90，同比变化：-11.6%' },
  ],
  isError: false,
};
const query = '截止到昨日，空气质量与去年同比';

test('customer statistics contain the original values and a short title, without implementation copy or an entirely empty scope column', () => {
  const evidence = upstreamStatistics(source, query);
  const before = JSON.stringify(evidence);
  const text = renderSourceStatistics([evidence]);
  expect(text).toContain('### 数据对比');
  expect(text).toContain('| PM2.5 浓度 | 28.20 | 31.90 | -11.6% |');
  expect(text).not.toMatch(/MCP|上游|二次|补算|未声明|统计范围|来源范围/);
  expect(JSON.stringify(evidence)).toBe(before);
});

test('known scope is retained while a missing scope in another row remains an honest dash', () => {
  const first = upstreamStatistics(
    {
      content: [
        {
          type: 'text',
          text: '地区：合成测试区\n- PM25：28.20，上年同期：31.90，同比变化：-11.6%',
        },
      ],
    },
    query,
  );
  const second = upstreamStatistics(
    { content: [{ type: 'text', text: '- CO：0.97，上年同期：1.00，同比变化：-3.0%' }] },
    query,
  );
  const text = renderSourceStatistics([first, second]);
  expect(text).toContain('统计范围');
  expect(text).toContain('合成测试区');
  expect(text).toContain('| CO | 0.97 | 1.00 | -3.0% | — |');
  expect(text).not.toContain('未声明');
});

test.each(['四、', '4.', '（四）', '(4)'])(
  'surviving supplementary headings lose orphan section numbers: %s',
  (prefix) => {
    const raw = `### 一、数据明细\n\n本期数值为999。\n\n### ${prefix}小结\n\n您可以继续查看各城市的明细。`;
    const result = statisticsNarrative(raw);
    expect(result.text).toBe('### 小结\n\n您可以继续查看各城市的明细。');
    expect(result.rejected).toBe(true);
  },
);

test('numeric claims remain withheld and ordinary heading text is preserved', () => {
  expect(statisticsNarrative('### 最高均值999\n\n需要更多资料。').text).toBe('需要更多资料。');
  expect(statisticsNarrative('### 空气质量说明\n\n继续查看明细。').text).toContain(
    '### 空气质量说明',
  );
});

test.each(['**', '__'])(
  'standalone emphasis titles follow heading cleanup instead of leaving an empty section: %s',
  (marker) => {
    const raw = `已整理好相关指标，请看下表。\n\n${marker}各项污染物${marker}\n\n均值为999。\n\n${marker}四、小结${marker}\n\n您可以按城市继续查看明细。`;
    const narrative = statisticsNarrative(raw);
    expect(narrative.text).toBe(
      '已整理好相关指标，请看下表。\n\n### 小结\n\n您可以按城市继续查看明细。',
    );
    expect(narrative.rejected).toBe(true);
  },
);

test.each([
  'PARSE_FAILED',
  'SEMANTICS_UNCONFIRMED',
  'CONFLICT',
  'BUSINESS_FAILED',
  'EMPTY',
] as const)(
  'customer notices preserve the limitation without exposing implementation details: %s',
  (issue) => {
    const evidence = upstreamStatistics(source, query);
    evidence.facts = [];
    evidence.issues = [issue];
    const text = statisticsNotice(['YOY'], true, [evidence]);
    expect(text).toContain('同比');
    expect(text).not.toMatch(/MCP|上游|后端|二次|补算|重放|统计语义/);
  },
);
