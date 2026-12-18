import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { buildRateChartOption, WIND_DIRECTIONS } from '@lorehelm/data-provider';
import {
  buildReportChartOption,
  renderRateChart,
  renderRateChartSvg,
  skillReportCharts,
} from '../../src/sandbox/charts';
import type { RateChartSpec } from '@lorehelm/data-provider';

const spec: RateChartSpec = {
  type: 'line',
  title: '原生图表 O3',
  xAxis: { name: '日期', data: ['10-13', '10-14', '10-15'] },
  yAxis: { name: '浓度', unit: 'μg/m³' },
  series: [
    { name: 'O3', data: [126, 157, 70] },
    { name: 'PM2.5', data: [45, null, 91] },
  ],
};
const source = JSON.stringify(spec);
const fence = (value: string): string => '```ratechart\n' + value + '\n```';
const digest = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

test('wind rose exports the same polar frequencies as chat without applying Cartesian print decorations', async () => {
  const wind: RateChartSpec = {
    type: 'windRose',
    title: '风向频数',
    directions: [...WIND_DIRECTIONS],
    unit: '次',
    series: [{ name: '观测', data: [0, 1, 2, 3, 0, 0, 0, null, 0, 0, 0, 0, 0, 0, 5, 6] }],
    calm: { value: 4, threshold: 0.5 },
  };
  expect(JSON.stringify(buildReportChartOption(wind))).toBe(
    JSON.stringify(buildRateChartOption(wind, false)),
  );
  const source = JSON.stringify(wind);
  const svg = renderRateChartSvg(source);
  expect(svg).toContain('静风');
  expect(svg).toContain('NNW');
  expect(svg).not.toContain('<script');
  const bytes = await renderRateChart(source);
  expect(await sharp(bytes).metadata()).toMatchObject({ format: 'png', width: 1488, height: 1488 });
  const result = await skillReportCharts({ markdown: fence(source), preserveCharts: true }, []);
  expect(result.charts[0].source).toBe(digest(source));
  expect(result.files[0].sha256).toBe(digest(Buffer.from(result.files[0].bytes, 'base64')));
  const compact = { ...wind, calm: undefined };
  const panel = await renderRateChart(JSON.stringify(compact));
  expect(await sharp(panel).metadata()).toMatchObject({ width: 1488, height: 1296 });
});

test('standard template export retains shared native paths, palette, labels and gaps', async () => {
  const option = buildRateChartOption(spec, false);
  expect(option.series).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ smooth: true, connectNulls: false, data: [126, 157, 70] }),
      expect.objectContaining({ data: [45, null, 91] }),
    ]),
  );
  const svg = renderRateChartSvg(source, 'standard');
  expect(svg).toContain('O₃');
  expect(svg).toContain('PM₂.₅');
  expect(svg).toContain('stroke="#2563eb"');
  expect(svg).toMatch(/d="[^"]*C[^"]*"/);
  expect(svg).not.toContain('<script');
  const bytes = await renderRateChart(source, 'standard');
  expect(await sharp(bytes).metadata()).toMatchObject({ format: 'png', width: 2880, height: 912 });
});

test('report print styling preserves exact points and null gaps while marking actual extrema', () => {
  const original = JSON.stringify(spec);
  const option = buildReportChartOption(spec);
  expect(option.series).toEqual([
    expect.objectContaining({
      type: 'line',
      data: [126, 157, 70],
      connectNulls: false,
      lineStyle: expect.objectContaining({ type: 'dashed' }),
      areaStyle: expect.any(Object),
      markPoint: expect.objectContaining({
        data: [
          expect.objectContaining({ coord: [2, 70], value: 70 }),
          expect.objectContaining({ coord: [1, 157], value: 157 }),
        ],
      }),
      markLine: expect.objectContaining({
        data: [expect.objectContaining({ yAxis: 45 }), expect.objectContaining({ yAxis: 157 })],
      }),
    }),
    expect.objectContaining({ type: 'line', data: [45, null, 91] }),
  ]);
  expect(JSON.stringify(spec)).toBe(original);
  const svg = renderRateChartSvg(source);
  expect(svg).toContain('stroke-dasharray');
  expect(svg).not.toContain('最小');
  expect(svg).not.toContain('最大');
  expect(svg).toContain('linearGradient');
});

test('bar print styling keeps bar geometry and marks zero, negative values and first tied extremum', () => {
  const option = buildReportChartOption({
    ...spec,
    type: 'bar',
    series: [{ name: '实测', data: [0, -2, -2] }],
  });
  expect(option.series).toEqual([
    expect.objectContaining({
      type: 'bar',
      data: [0, -2, -2],
      itemStyle: expect.objectContaining({ color: '#E9B48B' }),
      markPoint: expect.objectContaining({
        data: [
          expect.objectContaining({
            coord: [1, -2],
            value: -2,
            label: expect.objectContaining({ formatter: '-2', position: 'top' }),
          }),
          expect.objectContaining({
            coord: [0, 0],
            value: 0,
            label: expect.objectContaining({ formatter: '0', position: 'top' }),
          }),
        ],
      }),
    }),
  ]);
  for (const data of [
    [null, null, null],
    [7, 7, 7],
    [null, 0, null],
  ]) {
    const empty = buildReportChartOption({ ...spec, series: [{ name: '无变化', data }] });
    expect(empty.series).toEqual([expect.objectContaining({ markPoint: undefined, data })]);
  }
});

test('report print axes prefer explicit units and apply agreed pollutant defaults without changing source data', () => {
  for (const [name, unit, expected] of [
    ['PM2.5', '', 'μg/m³'],
    ['PM10', '源口径', 'μg/m³'],
    ['CO', '', 'mg/m³'],
    ['PM2.5', 'mg/m³', 'mg/m³'],
    ['AQI', '源口径', 'AQI'],
    ['AQI', '无量纲', 'AQI'],
    ['PM2.5 超标率', '', 'PM₂.₅ 超标率'],
  ]) {
    const input = { ...spec, yAxis: { name, unit } };
    const before = JSON.stringify(input);
    expect(buildReportChartOption(input).yAxis).toMatchObject({ name: expected });
    expect(JSON.stringify(input)).toBe(before);
  }
});

test('uses the authenticated presentation snapshot when preserving original figures and deduplicates bytes', async () => {
  const markdown = fence(source) + '\n\n' + fence(source);
  const bytes = Buffer.from(JSON.stringify({ schema: 'LOREHELM_PRESENTATION_V1', markdown }));
  const result = await skillReportCharts({ markdown: '# Corrected prose', preserveCharts: true }, [
    { path: 'presentation.json', bytes: bytes.toString('base64'), sha256: digest(bytes) },
  ]);
  expect(result.charts).toHaveLength(1);
  expect(result.files).toHaveLength(1);
  expect(result.charts[0].source).toBe(digest(source));
  expect(result.files[0].sha256).toBe(digest(Buffer.from(result.files[0].bytes, 'base64')));
  expect(result.files[0].path).toBe(`charts/${digest(source)}.png`);
  expect(await skillReportCharts({ markdown: '# No chart', preserveCharts: false }, [])).toEqual({
    charts: [],
    files: [],
  });
});

test('explicit new chart data takes precedence; invalid schemas and active options fail', async () => {
  const next = JSON.stringify({ ...spec, series: [{ name: 'New', data: [1, 2, 3] }] });
  const result = await skillReportCharts({ markdown: fence(next), preserveCharts: true }, []);
  expect(result.charts[0].source).toBe(digest(next));
  expect(() => renderRateChartSvg(JSON.stringify({ ...spec, toolbox: { feature: {} } }))).toThrow(
    'REPORT_CHART_INVALID',
  );
  await expect(
    skillReportCharts({ markdown: fence('{}'), preserveCharts: true }, []),
  ).rejects.toThrow('REPORT_CHART_INVALID');
  expect(() => renderRateChartSvg(' '.repeat(256 * 1024 + 1))).toThrow('REPORT_CHART_SIZE_LIMIT');
});

test('rejects tampered presentation bytes and limits the number of native exports', async () => {
  await expect(
    skillReportCharts({ preserveCharts: true }, [
      {
        path: 'presentation.json',
        bytes: Buffer.from('{}').toString('base64'),
        sha256: '0'.repeat(64),
      },
    ]),
  ).rejects.toThrow('REPORT_PRESENTATION_INVALID');
  const markdown = Array.from({ length: 9 }, (_, index) =>
    fence(JSON.stringify({ ...spec, title: `Chart ${index}` })),
  ).join('\n\n');
  await expect(skillReportCharts({ markdown, preserveCharts: false }, [])).rejects.toThrow(
    'REPORT_CHART_COUNT_LIMIT',
  );
  const escaped = renderRateChartSvg(
    JSON.stringify({ ...spec, xAxis: { ...spec.xAxis, data: ['<script>bad</script>', 'b', 'c'] } }),
  );
  expect(escaped).not.toContain('<script>');
  expect(escaped).toContain('&lt;script&gt;');
});

test.each(['bar', 'pie', 'scatter'] as const)(
  'native %s rendering is not restricted to one report or Skill',
  async (type) => {
    const chart = (() => {
      if (type === 'pie')
        return {
          type,
          title: '分类',
          series: [{ name: '来源', data: [{ name: '甲', value: 7 }] }],
        };
      if (type === 'scatter')
        return {
          type,
          title: '分布',
          xAxis: { name: 'X', unit: '' },
          yAxis: { name: 'Y', unit: '' },
          series: [
            {
              name: '记录',
              data: [
                [1, 2],
                [3, 4],
              ],
            },
          ],
        };
      return { ...spec, type };
    })();
    expect(await sharp(await renderRateChart(JSON.stringify(chart))).metadata()).toMatchObject({
      format: 'png',
    });
  },
);

test('radar print shares explicit scales, units, reference line and absent polygon with chat', async () => {
  const radar: RateChartSpec = {
    type: 'radar',
    title: '特征雷达',
    basis: '历史基准 = 1',
    indicators: ['SO2', 'NO2', 'CO', 'PM2.5', '粗颗粒物'].map((name) => ({
      name,
      unit: '无量纲',
      max: 2,
    })),
    series: [
      { name: '实测', role: 'observation', data: [0, 1, 1.5, 1, 1] },
      { name: '基准', role: 'reference', data: [1, 1, 1, 1, 1] },
      { name: '缺测', role: 'observation', data: [1, null, 1, 1, 1] },
    ],
  };
  expect(JSON.stringify(buildReportChartOption(radar))).toBe(
    JSON.stringify(buildRateChartOption(radar, false)),
  );
  const svg = renderRateChartSvg(JSON.stringify(radar));
  expect(svg).toContain('PM₂.₅');
  expect(svg).toContain('无量纲');
  expect(svg).toContain('stroke-dasharray');
  const image = await renderRateChart(JSON.stringify(radar));
  expect(await sharp(image).metadata()).toMatchObject({ width: 1680, height: 1440 });
});
