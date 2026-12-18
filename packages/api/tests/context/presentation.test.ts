jest.mock('@langchain/mistralai', () => ({}));
import { createContentAggregator } from '@librechat/agents';
import { AIMessageChunk } from '@librechat/agents/langchain/messages';
import type { EventHandler, MessageDeltaEvent } from '@librechat/agents';
import { parseRateChartSpec } from '@lorehelm/data-provider';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import * as budget from '../../src/agents/budget';
import { invokeGuardedTool } from '../../src/agents/results';
import { seriesRequest } from '../../src/agents/timeseries';
import { resultDelivery, resultPolicyInstruction } from '../../src/agents/delivery';
import { finalizeOutput, guardOutputHandlers } from '../../src/agents/output';
import {
  compactModelSections,
  presentationState,
  selectDeliveryMode,
} from '../../src/agents/presentation';
import {
  parseBusinessSkillTask,
  renderBusinessSkillTask,
} from '../../src/businessSkills/runtime/continuation';

const query = '查询测试市最近7天PM2.5的小时变化，只使用实际小时数据，不计算日均，并展示小时趋势。';
const rows = Array.from({ length: 168 }, (_, i) => ({
  QueryTime: new Date(Date.UTC(2026, 8, 20, 19 + i)).toISOString(),
  cityName: '测试市',
  cityCode: 'private-city-code',
  'PM2.5': i + 0.5,
  O3: i + 20,
  CO: i + 1,
  units: { 'PM2.5': 'μg/m³', O3: 'μg/m³', CO: 'mg/m³' },
}));
const wrap = (text: string): CallToolResult => ({ content: [{ type: 'text', text }] });
const jsonResult = (records = rows): CallToolResult =>
  wrap(
    JSON.stringify({
      metadata: {
        granularity: 'hour',
        timeField: 'QueryTime',
        metricFields: ['PM2.5', 'O3', 'CO'],
        entityFields: ['cityName', 'cityCode'],
      },
      records,
    }),
  );
async function prepare(q = query, result = jsonResult()) {
  const scope = {};
  seriesRequest(scope).query = q;
  await invokeGuardedTool({
    scope,
    key: 'private-mcp',
    toolCallId: 'hourly-call',
    args: {},
    invoke: async () => result,
  });
  return scope;
}
const table =
  '| 时间 | PM2.5 |\n| --- | --- |\n' +
  rows
    .slice(-67)
    .map((r) => `| ${r.QueryTime} | ${r['PM2.5']} |`)
    .join('\n');
const chart =
  '```ratechart\n' +
  JSON.stringify({
    type: 'line',
    title: '模型重复图',
    xAxis: { name: '小时', data: ['00:00', '01:00'] },
    yAxis: { name: 'PM2.5', unit: 'μg/m³' },
    series: [{ name: 'PM2.5', data: [1, 2] }],
  }) +
  '\n```';
const noncompliant = `温馨提示：重复提示\n\n### 一、小时明细\n\n${table}\n\n### 二、小时趋势折线图\n\n${chart}\n\n${chart}\n\n${chart}\n\n### 三、趋势解读\n\n获准窗口内有小时波动。保留原始质量警告。\n\n### 四、总结\n\n仅分析本轮获准范围。`;
const finalText = (scope: object, raw: string) =>
  finalizeOutput([{ type: 'text', text: raw }], scope, 'stop')
    .map((p) => p.text ?? '')
    .join('');
const parseCharts = (text: string) =>
  [...text.matchAll(/```ratechart\n([^`]+)\n```/g)].map((m) => parseRateChartSpec(m[1]));

describe('compact hourly delivery', () => {
  test('explicit daily presentation has ordered chapters and suppresses all three model charts', async () => {
    const log = jest.spyOn(budget, 'logContextDiagnostics');
    const scope = await prepare(query + '请按自然日分别展示。');
    const duplicated = [...seriesRequest(scope).charts.values()]
      .flat()
      .map((spec) => '```ratechart\n' + JSON.stringify(spec) + '\n```');
    let duplicateIndex = 0;
    const actualNoncompliant = noncompliant.replace(
      /```ratechart\n[^`]+\n```/g,
      () => duplicated[duplicateIndex++],
    );
    const text = finalText(scope, actualNoncompliant);
    const charts = parseCharts(text);
    expect(charts).toHaveLength(8);
    expect(charts.every(Boolean)).toBe(true);
    expect(text).not.toContain('温馨提示：');
    expect(text).not.toMatch(/小时明细|小时趋势折线图|模型重复图|\| 时间|重复提示/);
    expect(text).toContain('保留原始质量警告');
    const order = [
      '### 一、PM2.5 小时趋势',
      '#### 2026-09-20',
      '```ratechart',
      '#### 2026-09-26',
      '#### 2026-09-27',
      '### 二、趋势解读',
      '### 三、简要总结',
    ];
    const indexes = order.map((part) => text.indexOf(part));
    expect(indexes.every((index) => index >= 0)).toBe(true);
    expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
    expect(text.match(/^### /gm)).toHaveLength(3);
    expect(charts.map((spec) => spec?.type === 'line' && spec.xAxis.data.length)).toEqual([
      5, 24, 24, 24, 24, 24, 24, 19,
    ]);
    expect(charts.flatMap((spec) => (spec?.type === 'line' ? spec.series[0].data : []))).toEqual(
      rows.map((r) => r['PM2.5']),
    );
    expect(resultDelivery(scope, 'stop')).toMatchObject({
      status: 'COMPLETE',
      charts: { valid: 8, invalid: 0, incomplete: 0, suppressed: 3 },
    });
    expect(log).toHaveBeenLastCalledWith(
      '[ResultDelivery]',
      expect.objectContaining({
        deliveryMode: 'HOURLY_TREND_COMPACT',
        backendChartCount: 8,
        modelChartSuppressedCount: 3,
        tableSuppressed: 1,
        emptySectionSuppressed: 2,
        noticePresented: false,
        coverage: 'FULL',
        finalSectionOrder: ['HOURLY_TREND', 'ANALYSIS', 'SUMMARY'],
      }),
    );
    log.mockRestore();
  });
  test('compact runtime override reaches the call-linked Main instruction without changing stored Skills', async () => {
    const scope = await prepare();
    const instruction = resultPolicyInstruction(scope, new Set(['hourly-call']));
    expect(instruction).toContain('HOURLY_TREND_COMPACT');
    expect(instruction).toContain('You ONLY write two short sections');
    expect(instruction).toContain('Do not write a query scope introduction');
    expect(instruction).toContain('Skill/Resource templates');
    expect(instruction).not.toContain('private-mcp');
    expect(resultPolicyInstruction(scope, new Set(['unrelated-call']))).toBeUndefined();
  });
  test('MCP template is not a chart title; object metadata is normalized and duplicate city label removed', async () => {
    const source =
      '📜 **历史小时空气质量｜测试市-测试市**\n\n' +
      rows
        .map((r) => `${r.QueryTime.replace('.000Z', 'Z')}\n- PM₂.₅：${r['PM2.5']} μg/m³\n\n`)
        .join('');
    const scope = await prepare(query, wrap(source));
    const titles = parseCharts(finalText(scope, '### 趋势解读\n存在小时变化。')).map(
      (spec) => spec?.title,
    );
    expect(titles).toEqual([
      '测试市 PM2.5 小时趋势（2026-09-20T19:00:00Z — 2026-09-27T18:00:00Z）',
    ]);
    expect(JSON.stringify(titles)).not.toMatch(/历史小时空气质量|📜|\*\*|测试市-测试市|private/);
  });
  test('JSON titles use display name rather than object code; unknown display names remain anonymous', async () => {
    const scope = await prepare();
    expect(seriesRequest(scope).charts.get('hourly-call')?.[0].title).toBe(
      '测试市 PM2.5 小时趋势（2026-09-20T19:00:00.000Z — 2026-09-27T18:00:00.000Z）',
    );
    const anonymous = await prepare(query, jsonResult(rows.map((r) => ({ ...r, cityName: '' }))));
    expect(seriesRequest(anonymous).charts.get('hourly-call')?.[0].title).toBe(
      'PM2.5 小时趋势（2026-09-20T19:00:00.000Z — 2026-09-27T18:00:00.000Z）',
    );
  });
  test.each([
    '最近3天PM2.5小时明细，用表格展示',
    '最近7天PM2.5小时明细，展示明细，不要图',
    '最近7天PM2.5小时明细，列出每小时数据，不画图',
  ])('explicit detail request %s retains the admitted table and avoids compact mode', async (q) => {
    const scope = await prepare(q, jsonResult(q.includes('3天') ? rows.slice(-67) : rows));
    expect(selectDeliveryMode(seriesRequest(scope).policies, q)).toBe('STANDARD');
    expect(seriesRequest(scope).charts.size).toBe(0);
    expect(finalText(scope, table)).toContain(table);
  });
  test('single point stays standard; full three-day trend shares backend chapters without partial notice', async () => {
    const scope = await prepare('查09-25 10点的PM2.5', jsonResult(rows.slice(0, 1)));
    expect(finalText(scope, '**实际单值**')).toBe('**实际单值**');
    const full = await prepare('最近3天PM2.5小时趋势', jsonResult(rows.slice(-67)));
    expect(seriesRequest(full).policies[0].state).not.toBe('PARTIAL_WINDOW');
    expect(selectDeliveryMode(seriesRequest(full).policies, seriesRequest(full).query)).toBe(
      'HOURLY_TREND_COMPACT',
    );
    const text = finalText(full, '普通趋势正文');
    expect(text).toContain('### 二、趋势解读');
    expect(text).not.toContain('温馨提示');
    expect(text).not.toContain('不代表原请求全部完成');
  });
  test('PM2.5 and O3 share one continuous chart; incompatible units stay separate', async () => {
    const scope = await prepare('最近7天PM2.5和O3小时趋势');
    const charts = parseCharts(finalText(scope, '仅分析获准范围。'));
    expect(charts).toHaveLength(1);
    for (const metric of ['PM2.5', 'O3'] as const) {
      expect(
        charts.flatMap((spec) =>
          spec?.type === 'line' ? spec.series.find((s) => s.name === metric)!.data : [],
        ),
      ).toEqual(rows.map((r) => r[metric]));
    }
    const mixed = await prepare('最近7天PM2.5和CO小时趋势');
    const split = parseCharts(finalText(mixed, '单位不同，分图展示。'));
    expect(split).toHaveLength(2);
    expect(split.every((spec) => spec?.type === 'line' && spec.series.length === 1)).toBe(true);
  });
  test('stream and persistence share the exact compact assembly, message identity and once-only charts/notices', async () => {
    const scope = await prepare();
    const actualNoncompliant = noncompliant.replace(
      /```ratechart\n[^`]+\n```/g,
      (() => {
        const charts = [...seriesRequest(scope).charts.values()].flat();
        let i = 0;
        return () => '```ratechart\n' + JSON.stringify(charts[i++ % charts.length]) + '\n```';
      })(),
    );
    const { aggregateContent, contentParts } = createContentAggregator();
    aggregateContent({
      event: 'on_run_step',
      data: {
        id: 'step',
        index: 0,
        type: 'message_creation',
        stepDetails: { type: 'message_creation', message_creation: { message_id: 'same-message' } },
      },
    });
    const wire: string[] = [];
    const original: EventHandler = {
      handle(event, data) {
        const delta = data as MessageDeltaEvent;
        expect(delta.id).toBe('step');
        for (const part of delta.delta?.content ?? [])
          if ('text' in part && typeof part.text === 'string') wire.push(part.text);
        aggregateContent({ event, data } as Parameters<typeof aggregateContent>[0]);
      },
    };
    const handlers = guardOutputHandlers({ on_message_delta: original }, scope)!;
    for (let i = 0; i < actualNoncompliant.length; i += 13)
      await handlers.on_message_delta.handle('on_message_delta', {
        id: 'step',
        delta: { content: [{ type: 'text', text: actualNoncompliant.slice(i, i + 13) }] },
      });
    expect(wire).toEqual([]);
    await handlers.on_chat_model_end.handle('on_chat_model_end', {
      output: new AIMessageChunk({
        content: actualNoncompliant,
        response_metadata: { finish_reason: 'stop' },
      }),
    });
    const persisted = finalizeOutput(contentParts, scope, 'stop');
    const saved = persisted.map((p) => ('text' in p ? (p.text ?? '') : '')).join('');
    expect(saved).toBe(wire.join(''));
    expect(saved).not.toContain('| 时间');
    expect(parseCharts(saved)).toHaveLength(1);
    expect(saved).not.toContain('温馨提示：');
    expect(presentationState(scope).tableSuppressed).toBe(1);
    expect(resultDelivery(scope).charts.suppressed).toBe(3);
    expect(JSON.stringify(finalizeOutput(persisted, scope, 'stop'))).toBe(
      JSON.stringify(persisted),
    );
  });
  test('intermediate tool-calling Main does not emit a second compact answer', async () => {
    const scope = await prepare();
    const wire: string[] = [];
    const original: EventHandler = {
      handle(_event, data) {
        for (const part of (data as MessageDeltaEvent).delta?.content ?? [])
          if ('text' in part && typeof part.text === 'string') wire.push(part.text);
      },
    };
    const handlers = guardOutputHandlers({ on_message_delta: original }, scope)!;
    await handlers.on_message_delta.handle('on_message_delta', {
      id: 'intermediate',
      delta: { content: [{ type: 'text', text: '准备继续合法工具调用。' }] },
    });
    await handlers.on_chat_model_end.handle('on_chat_model_end', {
      output: new AIMessageChunk({
        content: '',
        tool_calls: [{ id: 'other', name: 'legal', args: {} }],
      }),
    });
    expect(wire).toEqual([]);
    await handlers.on_message_delta.handle('on_message_delta', {
      id: 'final',
      delta: {
        content: [
          { type: 'text', text: '### 趋势解读\n保留多个来源的有效事实。\n### 总结\n仅获准范围。' },
        ],
      },
    });
    await handlers.on_chat_model_end.handle('on_chat_model_end', {
      output: new AIMessageChunk('done'),
    });
    expect(wire.join('').match(/### 一、/g)).toHaveLength(1);
    expect(wire.join('')).not.toContain('准备继续');
  });
  test('missing day or hour stays missing and a negative table preference keeps compact mode', async () => {
    const source = rows.filter(
      (r) => !r.QueryTime.startsWith('2026-09-26') && r.QueryTime !== '2026-09-25T10:00:00.000Z',
    );
    const scope = await prepare(query + '不要表格，只要趋势。', jsonResult(source));
    const text = finalText(scope, '### 趋势解读\n仅分析实际已有小时。');
    expect(selectDeliveryMode(seriesRequest(scope).policies, seriesRequest(scope).query)).toBe(
      'HOURLY_TREND_COMPACT',
    );
    expect(text).not.toContain('#### 2026-09-26');
    const charts = parseCharts(text);
    expect(charts).toHaveLength(1);
    expect(charts.map((spec) => spec?.type === 'line' && spec.xAxis.data.length)).toEqual([143]);
    expect(charts.flatMap((spec) => (spec?.type === 'line' ? spec.series[0].data : []))).toEqual(
      source.map((r) => r['PM2.5']),
    );
  });
  test('length with duplicate incomplete model chart retains backend charts and partial ranges', async () => {
    const scope = await prepare();
    const parts = finalizeOutput(
      [
        {
          type: 'text',
          text: '### 趋势解读\n已生成部分分析。\n### 重点图表\n```ratechart\n{"type":',
        },
      ],
      scope,
      'length',
    );
    const text = parts.map((p) => p.text ?? '').join('');
    expect(parseCharts(text)).toHaveLength(1);
    expect(text).not.toContain('重点图表');
    expect(text).not.toContain('部分内容尚未完成');
    expect(resultDelivery(scope, 'length')).toMatchObject({
      status: 'TRUNCATED',
      ranges: [expect.objectContaining({ coverage: 'FULL' })],
    });
  });
  test('task memory retains the complete original and delivered seven-day interval', async () => {
    const scope = await prepare();
    finalText(scope, '### 趋势解读\n仅分析当前数据。');
    const task = parseBusinessSkillTask(
      renderBusinessSkillTask({
        rootTask: query,
        startedAt: '2026-09-27',
        refinements: [],
        delivery: resultDelivery(scope, 'stop'),
      }),
    );
    expect(task?.rootTask).toBe(query);
    expect(task?.delivery?.status).toBe('COMPLETE');
    expect(task?.delivery?.ranges[0]).toMatchObject({
      requestedRange: { start: rows[0].QueryTime },
      effectiveRange: { start: rows[0].QueryTime },
      coverage: 'FULL',
    });
    expect(JSON.stringify(task)).not.toContain('series');
  });
  test('block cleanup preserves code examples, quality notes, links and non-hourly comparison tables', () => {
    const ordinary =
      '```text\n### 重点图表\n| 时间 | PM2.5 |\n```\n\n| 指标 | 状态 |\n| --- | --- |\n| PM2.5 | 有效 |\n\n质量警告 [来源](https://example.com)。';
    expect(compactModelSections(ordinary).text).toContain(ordinary);
    expect(
      compactModelSections('### 重点图表\n\n![重复图](https://example.com)\n\n### 趋势解读\n事实。')
        .emptySectionSuppressed,
    ).toBe(1);
  });
});
