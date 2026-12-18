jest.mock('@langchain/mistralai', () => ({}));
import { AIMessageChunk } from '@librechat/agents/langchain/messages';
import { createContentAggregator, getChatModelClass, Providers } from '@librechat/agents';
import type { EventHandler, MessageDeltaEvent } from '@librechat/agents';
import { parseRateChartSpec } from '@lorehelm/data-provider';
import { finalizeOutput, guardOutputHandlers, recoverOutput } from '../../src/agents/output';
import {
  mainOutputPlan,
  resultPolicyInstruction,
  resultDelivery,
  hourlySectionMarker,
} from '../../src/agents/delivery';
import { invokeGuardedTool } from '../../src/agents/results';
import { seriesRequest } from '../../src/agents/timeseries';
import { selectDeliveryMode, objectDisplayName } from '../../src/agents/presentation';
import { installInvocationGuard } from '../../src/agents/invocation';
import { deliveryError } from '../../src/agents/recovery';

// User-provided historical sequence; all other values below are synthetic, labelled test evidence.
const daily = [
  7, 6, 9, 12, 17, 18, 20, 24, 24, 16, 6, 5, 4, 9, 21, 26, 22, 20, 19, 24, 27, 23, 22, 12, 9, 8, 14,
  20, 26, 22, 14,
];
const dates = daily.map((_, i) => `2026-08-${String(i + 1).padStart(2, '0')}`);
const evidence = {
  monthly: { PM25: 16, PM10: 29, SO2: 7, NO2: 18, CO: 0.7, O3: 120 },
  official: { goodDays: 28, totalDays: 31, compositeIndex: 2.5 },
  standard: {
    document: 'fixture-GB3095',
    page: 6,
    table: '1',
    daily: 50,
    annual: 25,
    rule: '日平均和年平均分别对应不同统计时段，不能用一个月结果代替年平均评价。',
  },
};
const query =
  '生成长沙市2026年8月空气质量月报，整理实际可获取的月度指标；重点分析PM2.5逐日趋势并绘制折线图，同时依据GB3095—2026说明PM2.5日平均和年平均限值口径。请列出逐日表。';
const spec = {
  type: 'line',
  title: '长沙市 PM2.5 逐日趋势（2026-08）',
  xAxis: { name: '日期', data: dates },
  yAxis: { name: 'PM2.5', unit: 'μg/m³' },
  series: [{ name: 'PM2.5', data: daily }],
};
const chart = (value: object) => '```ratechart\n' + JSON.stringify(value) + '\n```';
const dailyTable =
  '| 日期 | PM2.5 |\n| --- | --- |\n' +
  dates.map((date, i) => `| ${date} | ${daily[i]} |`).join('\n');
const golden = `### 一、月报概览\n\n长沙市2026年8月，统计数据来自 fixture 官方结果。\n\n### 二、六项污染物\n\n| 指标 | 月度值 |\n| --- | --- |\n${Object.entries(
  evidence.monthly,
)
  .map(([metric, value]) => `| ${metric} | ${value} |`)
  .join(
    '\n',
  )}\n\n### 三、优良情况\n\n${evidence.official.goodDays}/${evidence.official.totalDays}天。\n\n### 四、综合指数\n\n${evidence.official.compositeIndex}\n\n### 五、逐日数据\n\n${dailyTable}\n\n### 六、PM2.5逐日趋势折线图\n\n${chart(spec)}\n\n### 七、趋势解读\n\n本月已有31天实际日序列。\n\n### 八、GB3095说明\n\n| 口径 | 限值 |\n| --- | --- |\n| 日平均 | ${evidence.standard.daily} |\n| 年平均 | ${evidence.standard.annual} |\n\n${evidence.standard.rule} [知识来源：表1，第6页](#fixture-GB3095)\n\n### 九、总结\n\n以上依据业务数据与标准证据分别说明。`;
const textOf = (parts: Array<{ text?: unknown }>) =>
  parts.map((p) => (typeof p.text === 'string' ? p.text : '')).join('');
const chartsOf = (text: string) =>
  [...text.matchAll(/```ratechart\n([^`]+)\n```/g)].map((m) => parseRateChartSpec(m[1]));
async function hourly(q: string, scope: object = {}) {
  seriesRequest(scope).query = q;
  await invokeGuardedTool({
    scope,
    key: 'fixture-source',
    toolCallId: 'hour-call',
    args: {},
    invoke: async () => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            metadata: {
              granularity: 'hour',
              timeField: 'time',
              metricFields: ['PM25', 'O3'],
              entityFields: ['city'],
            },
            records: Array.from({ length: /7天|一周/.test(q) ? 168 : 68 }, (_, i) => ({
              time: new Date(Date.UTC(2026, 8, 21, i)).toISOString(),
              city: '测试市‐测试市',
              PM25: i,
              O3: i + 10,
              units: { PM25: 'μg/m³', O3: 'μg/m³' },
            })),
          }),
        },
      ],
    }),
  });
  return scope;
}
async function stream(scope: object, answer: string | (() => Promise<string>), finish = 'stop') {
  const { aggregateContent, contentParts } = createContentAggregator();
  aggregateContent({
    event: 'on_run_step',
    data: {
      id: 'step',
      index: 2,
      type: 'message_creation',
      stepDetails: { type: 'message_creation', message_creation: { message_id: 'same-id' } },
    },
  });
  const wire: string[] = [];
  const original: EventHandler = {
    handle(event, data) {
      const delta = data as MessageDeltaEvent;
      for (const p of delta.delta?.content ?? [])
        if ('text' in p && typeof p.text === 'string') wire.push(p.text);
      aggregateContent({ event, data } as Parameters<typeof aggregateContent>[0]);
    },
  };
  const handlers = guardOutputHandlers({ on_message_delta: original }, scope)!;
  if (typeof answer === 'function') {
    aggregateContent({
      event: 'on_run_step',
      data: {
        id: 'before-query',
        index: 0,
        type: 'message_creation',
        stepDetails: { type: 'message_creation', message_creation: { message_id: 'same-id' } },
      },
    });
    const text = '我先看看这一周的日变化。🔎\n\n';
    await handlers.on_message_delta.handle('on_message_delta', {
      id: 'before-query',
      delta: { content: [{ type: 'text', text }] },
    });
    await handlers.on_chat_model_end.handle('on_chat_model_end', {
      output: new AIMessageChunk({
        content: text,
        tool_calls: [{ id: 'hour-call', name: 'hourly', args: {} }],
        response_metadata: { finish_reason: 'tool_calls' },
      }),
    });
  }
  const raw = typeof answer === 'string' ? answer : await answer();
  for (let i = 0; i < raw.length; i += 17)
    await handlers.on_message_delta.handle('on_message_delta', {
      id: 'step',
      delta: { content: [{ type: 'text', text: raw.slice(i, i + 17) }] },
    });
  await handlers.on_chat_model_end.handle('on_chat_model_end', {
    output: new AIMessageChunk({ content: raw, response_metadata: { finish_reason: finish } }),
  });
  const saved = finalizeOutput(contentParts, scope, finish);
  return { wire: wire.join(''), saved: textOf(saved), parts: saved };
}

describe('report delivery golden regression', () => {
  test('complete raw monthly Main survives Delivery byte-for-byte with 31 rows, 31 chart points, RAG and summary', async () => {
    const scope = {};
    seriesRequest(scope).query = query;
    await invokeGuardedTool({
      scope,
      key: 'official-fixture',
      toolCallId: 'monthly',
      args: {},
      invoke: async () => ({ content: [{ type: 'text', text: JSON.stringify(evidence) }] }),
    });
    const policy = resultPolicyInstruction(scope, new Set(['monthly']))!;
    expect(policy).toContain('STANDARD: Preserve');
    expect(policy).not.toContain('You ONLY');
    expect(policy).not.toContain('Otherwise trends');
    const saved = textOf(finalizeOutput([{ type: 'text', text: golden }], scope, 'stop'));
    expect(saved).toBe(golden);
    expect(saved).toContain(dailyTable);
    const c = chartsOf(saved)[0];
    expect(c?.type === 'line' && c.series[0].data).toEqual(daily);
    expect(saved.indexOf('### 六、')).toBeLessThan(saved.indexOf('```ratechart'));
    expect(resultDelivery(scope).status).toBe('COMPLETE');
    const streamed = await stream({}, golden);
    expect(streamed.wire).toBe(golden);
    expect(streamed.saved).toBe(golden);
    expect(textOf(finalizeOutput(streamed.parts, {}, 'stop'))).toBe(golden);
  });
  test.each(['正式排名', '逐日序列', '知识限值'])('%s large tables remain transparent', (label) => {
    const rows =
      '| 对象 | 值 |\n| --- | --- |\n' +
      Array.from({ length: 80 }, (_, i) => `| ${i} | ${i} |`).join('\n');
    const raw = `### ${label}\n\n${rows}\n\n### 说明\n真实来源。`;
    expect(textOf(finalizeOutput([{ type: 'text', text: raw }], {}, 'stop'))).toBe(raw);
  });
  test.each([3, 7])(
    'FULL %i days share chart-owned sections, exact points and stream/final snapshot',
    async (days) => {
      const scope = await hourly(`最近${days}天PM2.5和O3小时趋势`);
      const state = seriesRequest(scope);
      const duplicates = [...state.charts.values()].flat().map(chart).join('\n\n');
      const table =
        '| 时间 | PM2.5 |\n| --- | --- |\n' +
        Array.from({ length: 24 }, (_, i) => `| ${i}:00 | ${i} |`).join('\n');
      const raw = `### 小时明细\n${table}\n\n### 小时变化折线图\n如下图：\n\n${duplicates}\n\n### 趋势解读\n真实小时波动。\n\n### 总结\n仅依据所示日期。`;
      const result = await stream(scope, raw);
      expect(result.saved).toBe(result.wire);
      expect(chartsOf(result.saved)).toHaveLength(1);
      expect(result.saved.indexOf('### 一、')).toBeLessThan(result.saved.indexOf('```ratechart'));
      expect(result.saved).not.toMatch(/\| 时间|小时变化折线图|如下图/);
      expect(result.saved.match(/温馨提示：/g)?.length ?? 0).toBe(0);
      expect(resultPolicyInstruction(scope, new Set(['hour-call']))).toContain(
        'HOURLY_TREND_COMPACT',
      );
      expect(state.policies[0].upstreamCoverage).toBe('UNVERIFIED');
      const again = finalizeOutput(result.parts, scope, 'stop');
      expect(textOf(again)).toBe(result.saved);
      expect(resultDelivery(scope).charts.suppressed).toBe(1);
      for (const c of chartsOf(result.saved)) expect(c?.title).not.toContain('测试市‐测试市');
    },
  );
  test('mixed report owns only its marked hourly region; model monthly chart/table/RAG stay in place', async () => {
    const scope = await hourly(query + '另外提供最近3天PM2.5小时趋势');
    expect(selectDeliveryMode(seriesRequest(scope).policies, seriesRequest(scope).query)).toBe(
      'SCOPED_HOURLY',
    );
    const marker = hourlySectionMarker(seriesRequest(scope).policies[0]);
    const raw = golden.replace('### 七、趋势解读', `${marker}\n\n### 七、趋势解读`);
    const result = await stream(scope, raw);
    expect(result.saved).toBe(result.wire);
    expect(result.saved).toContain(dailyTable);
    expect(result.saved).toContain(chart(spec));
    expect(result.saved).toContain('知识来源：表1');
    expect(chartsOf(result.saved)).toHaveLength(2);
    expect(result.saved).not.toContain(marker);
    expect(result.saved.indexOf(chart(spec))).toBeLessThan(result.saved.indexOf('小时趋势'));
    expect(result.saved.indexOf('小时趋势')).toBeLessThan(result.saved.indexOf('### 七、'));
    expect(resultPolicyInstruction(scope, new Set(['hour-call']))).not.toContain('You ONLY');
  });
  test.each([true, false])(
    'a weekly status query can use the admitted hourly chart without forcing it, marker=%s',
    async (includeHourly) => {
      const scope = await hourly('测试市 PM25 最近一周情况？');
      const policy = seriesRequest(scope).policies[0];
      const marker = hourlySectionMarker(policy);
      expect(resultPolicyInstruction(scope, new Set(['hour-call']))).toContain(marker);
      const dailyAnswer = '这周的走势先看逐日变化。📈\n\n' + chart(spec);
      const raw =
        dailyAnswer +
        (includeHourly ? `\n\n${marker}\n\n${marker}` : '') +
        '\n\n小时波动见正文解读。';
      const result = await stream(scope, raw);
      expect(result.saved).toBe(result.wire);
      expect(result.saved).not.toContain(marker);
      expect(chartsOf(result.saved)).toHaveLength(includeHourly ? 2 : 1);
      expect(chartsOf(result.saved)[0]).toEqual(spec);
      if (includeHourly) {
        const hourlyChart = chartsOf(result.saved)[1];
        expect(hourlyChart?.type === 'line' && hourlyChart.xAxis.data).toHaveLength(168);
        expect(hourlyChart?.type === 'line' && hourlyChart.series[0].data).toEqual(
          Array.from({ length: 168 }, (_, index) => index),
        );
      } else {
        expect(result.saved).toBe(raw);
      }
      expect(textOf(recoverOutput(result.parts, scope))).toBe(result.saved);
      expect(resultDelivery(scope).status).toBe('COMPLETE');
    },
  );
  test('scoped hourly output preserves the visible acknowledgement after the tool step', async () => {
    const scope = {};
    const q = '测试市 PM25 最近一周情况？';
    seriesRequest(scope).query = q;
    const result = await stream(scope, async () => {
      await hourly(q, scope);
      const marker = hourlySectionMarker(seriesRequest(scope).policies[0]);
      return `小时变化值得一看。📈\n\n${marker}`;
    });
    expect(result.saved).toBe(result.wire);
    expect(result.saved).toMatch(/^我先看看这一周的日变化。🔎/u);
    expect(chartsOf(result.saved)).toHaveLength(1);
    expect(textOf(recoverOutput(result.parts, scope))).toBe(result.saved);
  });
  test('table plus charts retains table and scoped charts; table-only and single point stay STANDARD', async () => {
    const scope = await hourly('最近3天PM2.5小时趋势，表格和图都要');
    const marker = hourlySectionMarker(seriesRequest(scope).policies[0]);
    const table = '| 时间 | PM2.5 |\n| --- | --- |\n| 00:00 | 1 |';
    const result = textOf(
      finalizeOutput([{ type: 'text', text: `### 小时表格\n\n${table}\n\n${marker}` }], scope),
    );
    expect(result).toContain(table);
    expect(chartsOf(result)).toHaveLength(1);
    const only = await hourly('最近3天PM2.5小时明细，用表格，不画图');
    expect(seriesRequest(only).charts.size).toBe(0);
    expect(textOf(finalizeOutput([{ type: 'text', text: table }], only))).toBe(table);
    expect(textOf(finalizeOutput([{ type: 'text', text: '单点为1。' }], {}))).toBe('单点为1。');
  });
  test('only exact owned duplicates removed; other object/range/source charts survive with their chapter', async () => {
    const scope = await hourly('月报附最近3天PM2.5小时趋势');
    const owned = [...seriesRequest(scope).charts.values()].flat();
    const other = { ...owned[0], title: '另一对象的小时趋势' };
    const raw = `### 重复小时图\n\n如下图：\n\n${chart(owned[0])}\n\n### 其他对象\n\n${chart(other)}\n\n### 日趋势\n\n${chart(spec)}\n\n重要说明。`;
    const result = textOf(finalizeOutput([{ type: 'text', text: raw }], scope));
    expect(result).not.toContain('### 重复小时图');
    expect(result).not.toContain('如下图：');
    expect(result).toContain(`### 其他对象\n\n${chart(other)}`);
    expect(result).toContain(chart(spec));
    expect(result).toContain('重要说明。');
    expect(chartsOf(result)).toHaveLength(3);
  });
  test('unicode duplicate display label only removes identical levels', () => {
    expect(objectDisplayName('📜 **测试市‐测试市**')).toBe('测试市');
    expect(objectDisplayName('测试市‐甲站')).toBe('测试市‐甲站');
  });
  test.each([
    ['当前值', 0, false, 393216],
    ['趋势', 1, false, 393216],
    ['综合报告', 2, false, 393216],
    ['综合报告与知识', 2, true, 393216],
  ] as const)(
    'actual provider output and context reserve agree for %s',
    (q, count, knowledge, expected) => {
      const plan = mainOutputPlan({
        query: q,
        analysisCount: count,
        knowledgeRequired: knowledge,
        contextLimit: 1048576,
        providerMax: 393216,
      });
      const Model = getChatModelClass(Providers.DEEPSEEK);
      const model = new Model({
        model: 'deepseek-flash',
        apiKey: 'fixture',
        maxTokens: plan.maxTokens,
      });
      const params = (
        model as unknown as { invocationParams: (v: object) => { max_tokens?: number } }
      ).invocationParams({});
      expect(params.max_tokens).toBe(expected);
      const context: Parameters<typeof installInvocationGuard>[0] = {
        getToolsForBinding: () => [],
        clientOptions: { maxTokens: plan.maxTokens },
      };
      installInvocationGuard(context, 1048576, {});
      expect(context.pruneMessages!({ messages: [] }).contextBudget).toBe(
        1048576 - Math.min(expected, 4096) - 4096 - 2048,
      );
    },
  );
  test('explicit administrator and provider lower output limits win; chart enablement alone changes nothing', () => {
    const input = { query, analysisCount: 2, knowledgeRequired: true, contextLimit: 1048576 };
    expect(mainOutputPlan({ ...input, configured: 6000 }).maxTokens).toBe(6000);
    expect(mainOutputPlan({ ...input, providerMax: 7000 }).maxTokens).toBe(7000);
    expect(mainOutputPlan({ query: '你好', contextLimit: 1048576 }).tier).toBe('SIMPLE');
  });
  test('length never claims full monthly delivery or nonexistent retained charts; repeat final is idempotent', () => {
    const scope = {};
    const raw = golden.slice(0, golden.indexOf('| 2026-08-11'));
    const first = finalizeOutput([{ type: 'text', text: raw }], scope, 'length');
    expect(deliveryError(scope)?.reason).toBe('OUTPUT_LIMIT');
    expect(textOf(first)).not.toContain('不代表完整交付');
    expect(textOf(first)).not.toContain('已保留图表');
    expect(finalizeOutput(first, scope, 'length')).toEqual(first);
    expect(resultDelivery(scope, 'length').status).toBe('TRUNCATED');
  });
  test('length in second chart keeps first chart, streams the same final notice, and never produces a Bug card', async () => {
    const scope = {};
    const raw =
      '### 有效日趋势\n\n' +
      chart(spec) +
      '\n\n### 后续图表\n\n```ratechart\n{"type":"line","series":';
    const result = await stream(scope, raw, 'length');
    expect(result.wire).toBe(result.saved);
    expect(chartsOf(result.saved)).toHaveLength(1);
    expect(deliveryError(scope)?.reason).toBe('OUTPUT_LIMIT');
    expect(result.saved).not.toContain('部分内容尚未完成');
    expect(result.saved).not.toContain('"series":\n');
    expect(resultDelivery(scope, 'length').status).toBe('TRUNCATED');
    expect(finalizeOutput(result.parts, scope, 'length')).toEqual(result.parts);
  });
  test('one invalid model chart leaves its valid siblings and report data intact', async () => {
    const scope = {};
    const raw =
      golden +
      '\n\n' +
      chart({ type: 'line' }) +
      '\n\n' +
      chart({ ...spec, title: '第二张合法图' });
    const result = await stream(scope, raw);
    expect(result.wire).toBe(result.saved);
    expect(chartsOf(result.saved)).toHaveLength(2);
    expect(result.saved).toContain(dailyTable);
    expect(result.saved).toContain('知识来源：表1');
  });
  test('same numbers from ambiguous sources are not suppressed as a duplicate', async () => {
    const scope = await hourly('月报附最近3天PM2.5小时趋势');
    const state = seriesRequest(scope);
    const charts = state.charts.get('hour-call')!;
    state.charts.set('independent-source', charts);
    state.policies.push({
      ...state.policies[0],
      toolCallId: 'independent-source',
      sourceId: 'different',
    });
    const raw = '### 另一来源对照\n\n' + chart(charts[0]);
    const result = textOf(finalizeOutput([{ type: 'text', text: raw }], scope));
    expect(result).toContain(raw);
    expect(resultDelivery(scope).charts.suppressed).toBe(0);
  });
  test('text titles do not authorize classifying an undeclared result as an auxiliary directory', async () => {
    const scope = await hourly('最近3天PM2.5小时趋势');
    await invokeGuardedTool({
      scope,
      key: 'directory',
      toolCallId: 'directory',
      args: {},
      invoke: async () => ({
        content: [{ type: 'text', text: '站点编码列表\n测试市（编码：fixture-code）' }],
      }),
    });
    expect(seriesRequest(scope).policies[1].auxiliary).toBe(false);
    expect(selectDeliveryMode(seriesRequest(scope).policies, seriesRequest(scope).query)).toBe(
      'SCOPED_HOURLY',
    );
  });
  test('Unicode metric typography and harmless chart display options do not defeat exact-data deduplication', async () => {
    const scope = await hourly('最近3天PM2.5和O3小时趋势');
    const owned = [...seriesRequest(scope).charts.values()].flat();
    const model = owned.map((c) => ({
      ...c,
      series: c.series.map((s) => ({ ...s, name: s.name === 'O3' ? 'O₃' : s.name })),
    }));
    const result = textOf(
      finalizeOutput(
        [{ type: 'text', text: model.map(chart).join('\n\n') + '\n\n### 趋势解读\n实际数据。' }],
        scope,
      ),
    );
    expect(chartsOf(result)).toHaveLength(1);
    expect(resultDelivery(scope).charts.suppressed).toBe(1);
  });
  test('duplicated scoped markers are consumed once without leaking internal markers', async () => {
    const scope = await hourly('月报附最近3天PM2.5小时趋势');
    const marker = hourlySectionMarker(seriesRequest(scope).policies[0]);
    const result = textOf(
      finalizeOutput([{ type: 'text', text: golden + '\n\n' + marker + '\n\n' + marker }], scope),
    );
    expect(chartsOf(result)).toHaveLength(2);
    expect(result).not.toContain('lorehelm-hourly:');
  });
});
