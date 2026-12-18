jest.mock('@langchain/mistralai', () => ({}));
import {
  statisticReferences,
  statisticsNarrative,
  upstreamStatistics,
} from '../../src/agents/statistics';
import { seriesRequest } from '../../src/agents/timeseries';
import { invokeGuardedTool } from '../../src/agents/results';
import { finalizeDelivery } from '../../src/agents/finalization';
import { recoverOutput } from '../../src/agents/output';
import { startExecutionTrace, finishExecutionTrace } from '../../src/agents/audit';
import { resultPolicyInstruction } from '../../src/agents/delivery';

beforeEach(() => {
  jest.replaceProperty(process, 'env', {
    ...process.env,
    LOREHELM_REQUIRE_UPSTREAM_STATISTICS: 'true',
  });
});
afterEach(() => jest.restoreAllMocks());

const query = '合成区域 PM2.5 与去年同比';
const source = {
  content: [
    {
      type: 'text' as const,
      text: '地区：合成甲区\n- PM₂.₅ 浓度：28.20，上年同期：31.90，同比变化：-11.6%',
    },
  ],
  isError: false,
};
const textOf = (parts: readonly { type: string; text?: unknown }[]): string =>
  parts
    .flatMap((part) => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : []))
    .join('\n');

test('ordinary qualitative analysis containing 一点 and subscript metric names is retained', () => {
  const analysis =
    '从改善方向一致这一点看，PM₂.₅ 与 PM₁₀ 的变化值得结合颗粒物治理背景理解。\n\n但不能仅凭同比对比认定具体治理措施的贡献。';
  const result = statisticsNarrative(analysis);
  expect(result.text).toBe(analysis);
  expect(result.rejected).toBe(false);
});

test('a relative date annotation does not erase the takeaway or admit other literal numbers', () => {
  const result = statisticsNarrative(
    '截至昨日（2026-11-05），整体空气质量好于上年同期。优良率同比上升999%。',
  );
  expect(result.text).toBe('截至昨日，整体空气质量好于上年同期。');
  expect(result.rejectedUnits).toBe(1);
});

test('one unsupported figure does not erase independent analysis sentences or list items', () => {
  const result = statisticsNarrative(
    '- 综合指数与优良率方向一致。\n- 本地计算均值为999。\n- 具体成因还需结合气象与排放证据。',
  );
  expect(result.text).toContain('综合指数与优良率方向一致');
  expect(result.text).toContain('具体成因还需结合气象与排放证据');
  expect(result.text).not.toContain('999');
  expect(result.rejectedUnits).toBe(1);
});

test('references retain the original metric, role, scope and exact value without calculations', () => {
  const evidence = upstreamStatistics(source, query);
  const before = JSON.stringify(evidence);
  const reference = statisticReferences([evidence]).find(({ fact }) => fact.role === 'CHANGE')!;
  const result = statisticsNarrative(
    `结合${reference.token}看，颗粒物情况较去年同期改善。\n\n这一点仍需与气象背景区分，不能直接认定原因。`,
    [evidence],
  );
  expect(reference.fact.context).toContain('合成甲区');
  expect(reference.fact.role).toBe('CHANGE');
  expect(result.text).not.toContain('合成甲区');
  expect(result.text).toContain('-11.6%');
  expect(result.text).not.toContain('[[stat:');
  expect(result.resolvedReferences).toBe(1);
  expect(result.rejected).toBe(false);
  expect(JSON.stringify(evidence)).toBe(before);
});

test('a statistic reference on its own does not become a detached number in a list', () => {
  const evidence = upstreamStatistics(source, query);
  const { token } = statisticReferences([evidence]).find(({ fact }) => fact.role === 'CHANGE')!;
  const result = statisticsNarrative(
    `- 颗粒物浓度同比改善。\n- ${token}\n- PM2.5 同比变化为 ${token}。`,
    [evidence],
  );
  expect(result.text).toBe('- 颗粒物浓度同比改善。\n- PM2.5 同比变化为 **-11.6%**。');
  expect(result.resolvedReferences).toBe(1);
});

test.each(['[[stat:unknown]]', '[[stat:incomplete', '[[stat:aaaaaaaaaaaaaaaa]]'])(
  'unknown or malformed references cannot leak into visible analysis: %s',
  (token) => {
    const result = statisticsNarrative(`本期结果为${token}。\n还需结合业务背景理解。`, [
      upstreamStatistics(source, query),
    ]);
    expect(result.text).not.toContain('[[stat:');
    expect(result.text).toContain('还需结合业务背景理解');
    expect(result.rejectedReferences).toBe(1);
  },
);

test('literal numbers cannot borrow a known value from another metric or scope', () => {
  const evidence = upstreamStatistics(source, query);
  expect(statisticsNarrative('CO同比变化为-11.6%。', [evidence]).text).toBe('');
  const other = upstreamStatistics(
    {
      content: [
        {
          type: 'text',
          text: '地区：合成乙区\n- PM₂.₅ 浓度：28.20，上年同期：31.90，同比变化：-11.6%',
        },
      ],
    },
    query,
  );
  const first = statisticReferences([evidence]).find(({ fact }) => fact.role === 'CHANGE')!;
  const second = statisticReferences([other]).find(({ fact }) => fact.role === 'CHANGE')!;
  expect(first.token).not.toBe(second.token);
  const result = statisticsNarrative(`${second.token}值得关注。`, [evidence, other]);
  expect(second.fact.context).toContain('合成乙区');
  expect(result.resolvedReferences).toBe(1);
  expect(result.text).toContain('**-11.6%**');
});

test('a conflicting result revokes previously available references while other analysis survives', () => {
  const evidence = upstreamStatistics(source, query);
  const reference = statisticReferences([evidence]).find(({ fact }) => fact.role === 'CHANGE')!;
  const conflict = upstreamStatistics(
    {
      content: [
        {
          type: 'text',
          text: '地区：合成甲区\n- PM₂.₅ 浓度：29.20，上年同期：31.90，同比变化：-7.6%',
        },
      ],
    },
    query,
  );
  const result = statisticsNarrative(`本次变化是${reference.token}。\n\n需要先确认结果口径。`, [
    evidence,
    conflict,
  ]);
  expect(result.rejectedReferences).toBe(1);
  expect(result.text).not.toContain('-11.6%');
  expect(result.text).toContain('需要先确认结果口径');
});

test('partial statistics retain grounded explanations and recovery without inventing missing statistics', async () => {
  const scope = {};
  seriesRequest(scope).query = query + '以及均值';
  const admitted = await invokeGuardedTool({
    scope,
    key: JSON.stringify(['synthetic', 'stats']),
    toolCallId: 'source-call',
    args: {},
    invoke: async () => source,
  });
  const envelope = JSON.parse(
    admitted.content.find(
      (part) => part.type === 'text' && part.text.includes('statisticReferences'),
    )!.text!,
  );
  expect(envelope.statisticReferences).toHaveLength(3);
  const reference = statisticReferences(
    seriesRequest(scope).policies.flatMap((policy) =>
      policy.statistics ? [policy.statistics] : [],
    ),
  ).find(({ fact }) => fact.role === 'CHANGE')!;
  const raw = `先查看已取得的对比结果。\n\n### 结果解读\n\n${reference.token}支持颗粒物同比改善的判断。\n\n这并不能单独证明某项措施的效果，需结合气象与排放背景。`;
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: raw }],
    finishReason: 'stop',
  });
  const text = textOf(final.completion);
  expect(text).toContain('仍有部分信息待补充');
  expect(text).toContain('支持颗粒物同比改善的判断');
  expect(text).toContain('气象与排放背景');
  expect(text).toContain('-11.6%');
  expect(text).not.toContain('[[stat:');
  expect(textOf(recoverOutput(final.completion, scope))).toBe(text);
  expect(final.failure).toBeDefined();
});

test('partial results retain substantive analysis even when it is the only paragraph', async () => {
  const scope = {};
  seriesRequest(scope).query = query + '以及均值';
  await invokeGuardedTool({
    scope,
    key: 'synthetic-partial',
    toolCallId: 'single-paragraph',
    args: {},
    invoke: async () => source,
  });
  const analysis = '颗粒物同比改善，但不能仅凭这些变化认定具体治理措施的贡献。';
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: analysis }],
    finishReason: 'stop',
  });
  const text = textOf(final.completion);
  expect(text).toContain(analysis);
  expect(text.indexOf(analysis)).toBeGreaterThan(text.indexOf('### 数据对比'));
  expect(text.match(/### 数据对比/g)).toHaveLength(1);
  expect(textOf(recoverOutput(final.completion, scope))).toBe(text);
});

test('admitted facts restrict the model view while the independent audit retains the source response', async () => {
  const scope = {};
  seriesRequest(scope).query = query;
  startExecutionTrace(scope, { messageId: 'synthetic-boundary' });
  const raw = {
    ...source,
    content: [
      {
        type: 'text' as const,
        text: source.content[0].text + '\n- CO 浓度：0.97，上年同期：1.00，同比变化：-3.0%',
      },
    ],
  };
  const before = JSON.stringify(raw);
  const admitted = await invokeGuardedTool({
    scope,
    key: 'synthetic-boundary',
    toolCallId: 'boundary-call',
    args: {},
    invoke: async () => raw,
  });
  const envelope = JSON.parse(admitted.content.find((part) => part.type === 'text')!.text!);
  expect(envelope.upstreamRawEvidence).toBeUndefined();
  expect(envelope.upstreamStatistics.facts).toHaveLength(3);
  expect(
    envelope.upstreamStatistics.facts.every((fact: { metric: string }) => fact.metric === 'PM2.5'),
  ).toBe(true);
  expect(JSON.stringify(admitted)).not.toContain('0.97');
  const trace = finishExecutionTrace(scope, 'COMPLETED');
  const upstream = trace?.events.find(
    (event) => event.toolCallId === 'boundary-call' && event.type === 'TOOL',
  )?.toolExecution?.upstream;
  expect(upstream?.complete).toBe(true);
  expect(upstream?.text).toContain('CO 浓度');
  expect(upstream?.text).toContain('0.97');
  expect(JSON.stringify(raw)).toBe(before);
});

test('an unsupported response keeps admitted original content available to the model without inventing statistics', async () => {
  const scope = {};
  seriesRequest(scope).query = query;
  const raw = { content: [{ type: 'text' as const, text: '本次返回：待确认格式的业务说明。' }] };
  const admitted = await invokeGuardedTool({
    scope,
    key: 'synthetic-unsupported',
    toolCallId: 'unsupported-call',
    args: {},
    invoke: async () => raw,
  });
  const envelope = JSON.parse(admitted.content.find((part) => part.type === 'text')!.text!);
  expect(envelope.statisticReferences).toEqual([]);
  expect(envelope.upstreamRawEvidence.content).toEqual(raw.content);
  expect(envelope.upstreamStatistics.facts).toEqual([]);
});

test.each([
  'opening',
  'filtered-opening',
  'headed-analysis',
  'existing-title',
  'following-context',
  'table-only',
  'middle',
  'ending',
  'repeated',
  'partial',
])(
  'a source-table marker respects the model composition once, with recovery: %s',
  async (position) => {
    const scope = {};
    seriesRequest(scope).query = query + (position === 'partial' ? '以及均值' : '');
    await invokeGuardedTool({
      scope,
      key: 'synthetic-position',
      toolCallId: 'position-call',
      args: {},
      invoke: async () => source,
    });
    const marker = '[[source_statistics]]';
    const before = '颗粒物同比改善，具体成因仍需结合业务背景。';
    const after = '变化方向值得关注，但不能直接认定某项措施的贡献。';
    const examples: Record<string, string> = {
      opening: `${marker}\n\n${before}\n\n${after}`,
      'filtered-opening': `本期同比为999%。\n\n${marker}\n\n${before}\n\n${after}`,
      'headed-analysis': `${marker}\n\n### 主要观察\n\n${after}`,
      'existing-title': `### 数据对比\n\n${before}\n\n同期口径一致。\n\n${marker}\n\n${after}`,
      'following-context': `### 分析范围\n\n${before}\n\n${marker}\n\n${after}`,
      'table-only': marker,
      ending: `${before}\n\n${marker}`,
      repeated: `${before}\n\n${marker}\n\n### 应移除的空章节\n\n${marker}\n\n### 结果解读\n\n${after}`,
    };
    const raw = examples[position] ?? `${before}\n\n${marker}\n\n${after}`;
    const final = finalizeDelivery({
      scope,
      parts: [{ type: 'text', text: raw }],
      finishReason: 'stop',
    });
    const text = textOf(final.completion);
    expect(text.match(/\| 指标 \|/g)).toHaveLength(1);
    expect(text).not.toContain(marker);
    expect(text).not.toContain('### 统计结果');
    expect(text).not.toContain('应移除的空章节');
    if (position === 'table-only') expect(text.startsWith('| 指标 |')).toBe(true);
    else if (position === 'headed-analysis') {
      expect(text.startsWith('### 数据对比\n\n查询结果整理好了')).toBe(true);
      expect(text.indexOf('### 主要观察')).toBeGreaterThan(text.indexOf('-11.6%'));
    } else if (position === 'following-context') {
      expect(text.startsWith(`### 分析范围\n\n${before}\n\n### 数据对比`)).toBe(true);
    } else expect(text.startsWith(`### 数据对比\n\n${before}`)).toBe(true);
    expect(text.match(/### 数据对比/g) ?? []).toHaveLength(position === 'table-only' ? 0 : 1);
    if (position !== 'ending' && position !== 'table-only')
      expect(text.indexOf(after)).toBeGreaterThan(text.indexOf('-11.6%'));
    expect(text).not.toContain('999');
    if (position === 'partial') {
      expect(text).toContain('仍有部分信息待补充');
      expect(final.failure).toBeDefined();
    } else expect(final.failure).toBeUndefined();
    expect(
      finalizeDelivery({ scope, parts: final.completion, finishReason: 'stop' }).completion,
    ).toEqual(final.completion);
    expect(textOf(recoverOutput(final.completion, scope))).toBe(text);
  },
);

test.each(['ordinary result', 'unrecognized statistics', 'source statistics'])(
  'only source statistics receive the insertion and reference instructions: %s',
  async (kind) => {
    const scope = {};
    seriesRequest(scope).query = kind === 'ordinary result' ? '长沙PM25最近一周情况？' : query;
    await invokeGuardedTool({
      scope,
      key: 'synthetic-policy',
      toolCallId: 'policy-call',
      args: {},
      invoke: async () =>
        kind === 'source statistics'
          ? source
          : { content: [{ type: 'text', text: '{"records":[{"PM25":28.2}]}' }] },
    });
    const instruction = resultPolicyInstruction(scope, new Set(['policy-call']));
    expect(instruction).toBeDefined();
    expect(instruction?.includes('[[source_statistics]]')).toBe(kind === 'source statistics');
    expect(instruction?.includes('statisticReferences')).toBe(kind === 'source statistics');
    expect(instruction).not.toContain('28.20');
    expect(instruction).not.toContain('合成甲区');
  },
);

test.each(['> [[source_statistics]]', '`[[source_statistics]]`', '[示例]([[source_statistics]])'])(
  'an example marker is not interpreted as a table position: %s',
  async (example) => {
    const scope = {};
    seriesRequest(scope).query = query;
    await invokeGuardedTool({
      scope,
      key: 'synthetic-marker-example',
      toolCallId: 'example-call',
      args: {},
      invoke: async () => source,
    });
    const final = finalizeDelivery({
      scope,
      parts: [{ type: 'text', text: example }],
      finishReason: 'stop',
    });
    expect(textOf(final.completion)).toContain('### 数据对比');
    expect(textOf(final.completion).match(/\| 指标 \|/g)).toHaveLength(1);
  },
);

test('a marker cannot make missing statistics become a successful table', () => {
  const scope = {};
  seriesRequest(scope).query = query;
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: '已经查好了。\n\n[[source_statistics]]' }],
    finishReason: 'stop',
  });
  const text = textOf(final.completion);
  expect(text).toContain('暂未取得本次统计结果');
  expect(text).not.toContain('[[source_statistics]]');
  expect(text).not.toContain('| 指标 |');
  expect(text).not.toContain('已经查好了');
  expect(final.failure).toBeDefined();
});
