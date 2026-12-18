import fs from 'node:fs';
import path from 'node:path';
import { marked } from 'marked';
import { parseRateChartSpec, buildRateChartOption } from '@lorehelm/data-provider';
import type { IntegrationBlock } from '@lorehelm/data-provider';
import { projectContent, streamText } from '../../src/integrations/content';

test('synthetic radar fixture retains its exact verified spec, ECharts data, baselines and missing values', () => {
  const source = fs.readFileSync(
    path.resolve(__dirname, '../../../../client/test/history/fixtures/synthetic-radar.md'),
    'utf8',
  );
  const specs = marked
    .lexer(source)
    .filter((token) => token.type === 'code' && token.lang === 'ratechart')
    .map((token) => parseRateChartSpec('text' in token ? token.text : ''));
  const result = projectContent(source);
  const charts = result.blocks.filter(
    (block): block is Extract<IntegrationBlock, { type: 'chart' }> => block.type === 'chart',
  );
  expect(charts).toHaveLength(3);
  charts.forEach((chart, i) => {
    expect(chart.spec).toEqual(specs[i]);
    expect(chart.option).toEqual(
      JSON.parse(JSON.stringify(buildRateChartOption(specs[i]!, false))),
    );
    expect(JSON.stringify(chart.option)).not.toContain('function');
  });
  expect(charts[0].spec.type).toBe('radar');
  expect(result.reply).toContain('不能认定');
  expect(result.reply).not.toContain('```ratechart');
  expect(result.blocks.filter((block) => block.type === 'table')).toHaveLength(2);
});

test('line output preserves original nulls and values, and chart JSON never leaks into streaming text', () => {
  const spec = {
    type: 'line',
    title: '逐小时 PM₂.₅',
    xAxis: { name: '时间', data: ['00:00', '01:00'] },
    yAxis: { name: '浓度', unit: 'μg/m³' },
    series: [{ name: 'PM₂.₅', data: [12.3456, null] }],
  };
  const text = `开场\n\n\`\`\`ratechart\n${JSON.stringify(spec)}\n\`\`\`\n\n结束`;
  const chart = projectContent(text).blocks.find((block) => block.type === 'chart');
  expect(chart?.type === 'chart' && chart.spec).toEqual(spec);
  for (let index = text.indexOf('```ratechart') + 13; index < text.length; index++)
    expect(streamText(text.slice(0, index))).not.toContain('12.3456');
  expect(streamText(text)).toContain('结束');
});

test('wind-rose frequencies remain original JSON with no synthesized sectors or observations', () => {
  const spec = {
    type: 'windRose',
    title: '协议合成夹具',
    directions: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'],
    unit: '次',
    series: [{ name: '合成回归数据', data: [1, null, 3, 0, 2, 5, 1, 2] }],
  };
  const chart = projectContent('```ratechart\n' + JSON.stringify(spec) + '\n```').blocks.find(
    (block) => block.type === 'chart',
  );
  expect(chart?.type === 'chart' && chart.spec).toEqual(spec);
});
