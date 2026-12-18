const { test, expect, afterEach } = require('@jest/globals');
require('jest-canvas-mock');
const echarts = require('../../src/components/Messages/Content/RateChart/runtime').default;
const { buildRateChartOption } = require('../../src/components/Messages/Content/RateChart/option');
const charts = [];
afterEach(() => {
  charts.splice(0).forEach((chart) => chart.dispose());
  document.body.replaceChildren();
});

function mount(spec, width = 360) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  const chart = echarts.init(element, null, { width, height: 250 });
  charts.push(chart);
  chart.setOption(buildRateChartOption(spec, false));
  return chart;
}
const spec = {
  type: 'line',
  title: 'Hourly fixture',
  xAxis: { name: 'Time', data: Array.from({ length: 24 }, (_, i) => `${i}:00`), unit: '' },
  yAxis: { name: 'Concentration', unit: 'μg/m³' },
  series: [{ name: 'PM2.5', data: Array.from({ length: 24 }, (_, i) => (i === 6 ? null : i)) }],
};
test('phone charts reduce visual markers and labels while preserving every value and missing-data gap', () => {
  const chart = mount(spec);
  let option = chart.getOption();
  expect(option.series[0].showSymbol).toBe(false);
  expect(option.series[0].data).toEqual(spec.series[0].data);
  expect(option.series[0].connectNulls).toBe(false);
  expect(option.xAxis[0].data).toEqual(spec.xAxis.data);
  expect(option.xAxis[0].axisLabel.interval).toBeGreaterThan(0);
  expect(option.tooltip[0].trigger).toBe('axis');
  expect(option.tooltip[0].confine).toBe(true);
  chart.resize({ width: 760 });
  option = chart.getOption();
  expect(option.series[0].showSymbol).toBe(true);
  expect(option.xAxis[0].axisLabel.interval).toBe('auto');
  expect(option.grid[0].left).toBe(24);
  chart.resize({ width: 320 });
  expect(chart.getOption().series[0].showSymbol).toBe(false);
  expect(chart.getOption().series[0].data).toEqual(spec.series[0].data);
});
test('short series keep their markers and mobile bar/scatter charts preserve all observations', () => {
  const short = {
    ...spec,
    xAxis: { ...spec.xAxis, data: ['A', 'B'] },
    series: [{ name: 'Short', data: [2, null] }],
  };
  expect(mount(short).getOption().series[0].showSymbol).toBe(true);
  expect(mount({ ...short, type: 'bar' }).getOption().series[0].data).toEqual([2, null]);
  const scatter = mount({
    type: 'scatter',
    title: 'Points',
    xAxis: { name: 'x', unit: '' },
    yAxis: { name: 'y', unit: '' },
    series: [
      {
        name: 'A',
        data: [
          [1, 2],
          [3, 4],
        ],
      },
    ],
  });
  expect(scatter.getOption().series[0].symbolSize).toBe(6);
  scatter.resize({ width: 760 });
  expect(scatter.getOption().series[0].symbolSize).toBe(9);
  expect(scatter.getOption().series[0].data).toEqual([
    [1, 2],
    [3, 4],
  ]);
});
