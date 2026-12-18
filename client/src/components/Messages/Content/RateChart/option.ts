import { buildRateChartOption as buildSharedOption } from '@lorehelm/data-provider';
import type { EChartsOption } from 'echarts';
import type { RateChartSpec } from './schema';

/** Adapt the display to the chart container; the data and PDF options stay unchanged. */
export function buildRateChartOption(spec: RateChartSpec, darkMode: boolean): EChartsOption {
  const base = buildSharedOption(spec, darkMode);
  if (spec.type !== 'line' && spec.type !== 'bar' && spec.type !== 'scatter') return base;

  return {
    ...base,
    media: [
      {
        query: { maxWidth: 480 },
        option: {
          grid: { left: 8, right: 12, containLabel: true },
          legend: { itemWidth: 14, itemHeight: 8, itemGap: 12, textStyle: { fontSize: 11 } },
          xAxis: {
            nameTextStyle: { fontSize: 11 },
            axisLabel: {
              fontSize: 10,
              hideOverlap: true,
              ...(spec.type !== 'scatter'
                ? {
                    interval: Math.max(0, Math.ceil(spec.xAxis.data.length / 4) - 1),
                  }
                : {}),
            },
          },
          yAxis: {
            splitNumber: 4,
            nameTextStyle: { fontSize: 10 },
            axisLabel: { fontSize: 10 },
          },
          series: spec.series.map((entry) => ({
            ...(spec.type === 'line' ? { showSymbol: entry.data.length <= 8 } : {}),
            ...(spec.type === 'scatter' ? { symbolSize: 6 } : {}),
          })),
        },
      },
      // Restore every responsive override when the same chart grows back to tablet/desktop size.
      {
        option: {
          grid: base.grid,
          legend: { itemWidth: 25, itemHeight: 14, itemGap: 20, textStyle: { fontSize: 12 } },
          xAxis: {
            nameTextStyle: { fontSize: 12 },
            axisLabel: {
              fontSize: 12,
              ...(spec.type !== 'scatter' ? { interval: 'auto' } : {}),
            },
          },
          yAxis: {
            splitNumber: 5,
            nameTextStyle: { fontSize: 12 },
            axisLabel: { fontSize: 12 },
          },
          series: spec.series.map((entry) => ({
            ...(spec.type === 'line' ? { showSymbol: entry.data.length <= 30 } : {}),
            ...(spec.type === 'scatter' ? { symbolSize: 9 } : {}),
          })),
        },
      },
    ],
  };
}
