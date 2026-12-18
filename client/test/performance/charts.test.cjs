/** @jest-environment node */
const { test, expect } = require('@jest/globals');
const echarts = require('../../src/components/Messages/Content/RateChart/runtime').default;
const { buildRateChartOption } = require('../../src/components/Messages/Content/RateChart/option');
const { RateChartSchema, WIND_DIRECTIONS } = require('@lorehelm/data-provider');
const { SVGRenderer } = require('echarts/renderers');

echarts.use(SVGRenderer);

const wind = {
  type: 'windRose',
  title: 'Wind frequency',
  directions: [...WIND_DIRECTIONS],
  unit: '%',
  series: [
    { name: '0.5–2 m/s', data: [5, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, null] },
    { name: '2–4 m/s', data: [10, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  ],
  calm: { value: 4, threshold: 0.5 },
};

test.each([false, true])(
  'wind rose renders native stacked polar sectors, north up, east right, dark=%s',
  (dark) => {
    expect(RateChartSchema.safeParse(wind).success).toBe(true);
    const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 800, height: 448 });
    try {
      chart.setOption({ ...buildRateChartOption(wind, dark), animation: false });
      const svg = chart.renderToSVGString();
      expect(svg).toContain('静风');
      expect(svg).toContain('0.5–2 m/s');
      const north = chart.getModel().getSeriesByIndex(0).getData().getItemLayout(0);
      const east = chart.getModel().getSeriesByIndex(0).getData().getItemLayout(4);
      expect(Math.sin((north.startAngle + north.endAngle) / 2)).toBeCloseTo(-1, 6);
      expect(Math.cos((east.startAngle + east.endAngle) / 2)).toBeCloseTo(1, 6);
      const outer = chart.getModel().getSeriesByIndex(1).getData().getItemLayout(0);
      expect(outer.r0).toBeCloseTo(north.r, 6);
      expect(chart.getOption().series[0].data).toEqual(wind.series[0].data);
      expect(chart.getOption().aria.enabled).toBe(true);
      expect(chart.getOption().tooltip[0].renderMode).toBe('richText');
    } finally {
      chart.dispose();
    }
  },
);

test('wind rose validates compass ordering, lengths, nonnegative frequencies, integer counts and total percentage', () => {
  const invalid = [
    { ...wind, directions: [...wind.directions].reverse() },
    { ...wind, directions: wind.directions.slice(1) },
    { ...wind, series: [{ name: 'bad', data: [1] }] },
    { ...wind, series: [{ name: 'bad', data: Array(16).fill(-1) }] },
    { ...wind, series: [{ name: 'bad', data: Array(16).fill(8) }] },
    { ...wind, unit: '次', series: [{ name: 'bad', data: Array(16).fill(0.5) }] },
    { ...wind, formatter: 'unsafe' },
    { ...wind, calm: { value: -1, threshold: 0.5 } },
  ];
  for (const spec of invalid) expect(RateChartSchema.safeParse(spec).success).toBe(false);
  expect(
    RateChartSchema.safeParse({
      ...wind,
      directions: wind.directions.filter((_, i) => i % 2 === 0),
      series: wind.series.map((s) => ({ ...s, data: s.data.filter((_, i) => i % 2 === 0) })),
    }).success,
  ).toBe(true);
});

const cartesian = {
  title: 'Concentrations',
  xAxis: { name: 'Time', data: ['Monday', 'Tuesday'], unit: '' },
  yAxis: { name: 'Concentration', unit: 'ppm' },
  series: [
    { name: 'Sensor A', data: [12, 24] },
    { name: 'Sensor B', data: [8, 18] },
  ],
};

test('pollutant axes, legend and tooltip series labels render with subscripts without altering data', () => {
  const spec = {
    ...cartesian,
    type: 'bar',
    xAxis: { name: '污染物', unit: '', data: ['PM2.5', 'PM10'] },
    yAxis: { name: 'SO2', unit: '' },
    series: [
      { name: 'NO2', data: [8, 13] },
      { name: 'O3', data: [138, 120] },
    ],
  };
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 800, height: 320 });
  try {
    chart.setOption({ ...buildRateChartOption(spec, false), animation: false });
    const svg = chart.renderToSVGString();
    for (const label of ['PM₂.₅', 'PM₁₀', 'SO₂', 'NO₂', 'O₃']) expect(svg).toContain(label);
    expect(chart.getOption().series[0].name).toBe('NO₂');
    expect(chart.getOption().series[0].data).toEqual([8, 13]);
    expect(spec.series[0].name).toBe('NO2');
  } finally {
    chart.dispose();
  }
});

test.each([
  { ...cartesian, type: 'line' },
  { ...cartesian, type: 'bar' },
  {
    title: 'Share',
    type: 'pie',
    series: [
      {
        name: 'Sources',
        data: [
          { name: 'Sensor A', value: 12 },
          { name: 'Sensor B', value: 24 },
        ],
      },
    ],
  },
  {
    ...cartesian,
    type: 'scatter',
    xAxis: { name: 'Time', unit: 'hours' },
    series: [
      {
        name: 'Sensor A',
        data: [
          [1, 12],
          [2, 24],
        ],
      },
      {
        name: 'Sensor B',
        data: [
          [1, 8],
          [2, 18],
        ],
      },
    ],
  },
])('the modular runtime renders $type charts with axes, legends and accessibility', (spec) => {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 800, height: 320 });
  try {
    chart.setOption({ ...buildRateChartOption(spec, false), animation: false });
    const svg = chart.renderToSVGString();
    expect(svg).toContain('<svg');
    expect(svg).toContain('<path');
    expect(svg).toContain('Sensor A');
    expect(svg).toContain('Sensor B');
    expect(chart.getOption().aria.enabled).toBe(true);
    if (spec.type !== 'pie') {
      expect(svg).toContain('Time');
      expect(svg).toContain('ppm');
    }
  } finally {
    chart.dispose();
  }
});

const radar = {
  type: 'radar', title: 'Hourly composition', basis: 'Prior-month mean = 1',
  indicators: ['SO2', 'NO2', 'CO', 'PM2.5', 'Coarse'].map((name) => ({ name, unit: '无量纲', max: 2 })),
  series: [
    { name: 'Observed', role: 'observation', data: [0, 1.2, 0.8, 1.4, 1.1] },
    { name: 'Baseline', role: 'reference', data: [1, 1, 1, 1, 1] },
    { name: 'Missing', role: 'observation', data: [1, null, 1, 1, 1] },
  ],
};
test.each([false, true])('native radar registers on modular runtime and never draws null as zero, dark=%s', (dark) => {
  expect(RateChartSchema.safeParse(radar).success).toBe(true);
  const original = JSON.stringify(radar);
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 560, height: 480 });
  try {
    const option = buildRateChartOption(radar, dark);
    chart.setOption({ ...option, animation: false });
    const svg = chart.renderToSVGString();
    for (const label of ['SO₂', 'NO₂', 'PM₂.₅', '无量纲', 'Baseline']) expect(svg).toContain(label);
    expect(chart.getOption().series[0].data[0].value).toEqual(radar.series[0].data);
    expect(chart.getOption().series[1].lineStyle.type).toBe('dashed');
    expect(chart.getOption().series[2].data).toEqual([]);
    expect(option.tooltip.formatter({ seriesIndex: 2 })).toContain('NO₂：缺测');
    expect(JSON.stringify(radar)).toBe(original);
  } finally { chart.dispose(); }
});
test('radar rejects bad lengths, duplicate axes, negative/nonfinite values, clipped maxima and executable options', () => {
  for (const invalid of [
    { ...radar, basis: ' ' }, { ...radar, indicators: radar.indicators.slice(0, 2) },
    { ...radar, indicators: Array(5).fill(radar.indicators[0]) },
    { ...radar, series: [{ name: 'bad', data: [1,2,3] }] },
    ...[-1, Infinity, NaN, 3, '1'].map((v) => ({ ...radar, series: [{ name: 'bad', data: [v,1,1,1,1] }] })),
    { ...radar, formatter: 'code' },
  ]) expect(RateChartSchema.safeParse(invalid).success).toBe(false);
});
