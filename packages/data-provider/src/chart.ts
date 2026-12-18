import type { EChartsOption, PieSeriesOption } from 'echarts';
import type {
  RateBarChartSpec,
  RateChartSpec,
  RateLineChartSpec,
  RatePieChartSpec,
  RateScatterChartSpec,
  RateWindRoseChartSpec,
  RateRadarChartSpec,
} from './ratechart';
import { formatPollutants } from './pollutants';

type RateChartTheme = {
  axis: string;
  border: string;
  palette: string[];
  secondary: string;
  splitLine: string;
  text: string;
  tooltipBackground: string;
};

const LIGHT_THEME: RateChartTheme = {
  axis: '#737373',
  border: '#e5e7eb',
  palette: ['#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#dc2626'],
  secondary: '#525252',
  splitLine: '#e5e7eb',
  text: '#171717',
  tooltipBackground: '#ffffff',
};

const DARK_THEME: RateChartTheme = {
  axis: '#a3a3a3',
  border: '#525252',
  palette: ['#60a5fa', '#4ade80', '#fbbf24', '#a78bfa', '#22d3ee', '#f87171'],
  secondary: '#d4d4d4',
  splitLine: '#404040',
  text: '#fafafa',
  tooltipBackground: '#262626',
};

const horizontalAxisName = ({ name, unit }: { name: string; unit: string }): string =>
  formatPollutants(unit ? `${name}（${unit}）` : name);

const verticalAxisName = ({ name, unit }: { name: string; unit: string }): string =>
  formatPollutants(unit || name);

type CartesianLayoutSource = {
  series: ReadonlyArray<{ name: string }>;
  xAxis: { name: string };
  yAxis: { name: string; unit: string };
};

const cartesianGrid = (spec: CartesianLayoutSource) => {
  const hasLegend = spec.series.length > 1;
  const hasXAxisName = spec.xAxis.name.trim().length > 0;
  const hasYAxisName = Boolean(spec.yAxis.unit || spec.yAxis.name);

  return {
    left: hasYAxisName ? 24 : 16,
    right: 20,
    top: Math.max(hasLegend ? 56 : 24, hasYAxisName ? 30 : 24),
    bottom: hasXAxisName ? 44 : 22,
    containLabel: true,
  };
};

const pieData = (
  series: RatePieChartSpec['series'][number],
): NonNullable<PieSeriesOption['data']> =>
  series.data.map((item) => ({
    name: formatPollutants(item.name),
    value: item.value,
  })) as NonNullable<PieSeriesOption['data']>;

const commonOption = (theme: RateChartTheme, legendNames: string[]): EChartsOption => ({
  aria: {
    enabled: true,
  },
  animationDuration: 300,
  backgroundColor: 'transparent',
  color: theme.palette,
  textStyle: {
    color: theme.text,
    fontFamily: 'inherit',
  },
  legend: {
    show: legendNames.length > 1,
    data: legendNames.map(formatPollutants),
    top: 6,
    left: 'center',
    width: '90%',
    type: 'scroll',
    itemGap: 20,
    textStyle: {
      color: theme.secondary,
    },
  },
});

const cartesianOption = (
  spec: RateLineChartSpec | RateBarChartSpec,
  theme: RateChartTheme,
): EChartsOption => ({
  ...commonOption(
    theme,
    spec.series.map((series) => series.name),
  ),
  grid: cartesianGrid(spec),
  tooltip: {
    trigger: 'axis',
    confine: true,
    backgroundColor: theme.tooltipBackground,
    borderColor: theme.border,
    borderWidth: 1,
    padding: [8, 10],
    extraCssText: 'border-radius: 10px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);',
    textStyle: {
      color: theme.text,
    },
  },
  xAxis: {
    type: 'category',
    name: formatPollutants(spec.xAxis.name),
    data: spec.xAxis.data.map((value) =>
      typeof value === 'string' ? formatPollutants(value) : value,
    ),
    boundaryGap: spec.type === 'bar',
    nameLocation: 'middle',
    nameGap: 28,
    nameTextStyle: {
      color: theme.secondary,
    },
    axisLabel: {
      color: theme.axis,
      hideOverlap: true,
    },
    axisLine: {
      lineStyle: {
        color: theme.axis,
      },
    },
    axisTick: {
      lineStyle: {
        color: theme.axis,
      },
    },
  },
  yAxis: {
    type: 'value',
    name: verticalAxisName(spec.yAxis),
    nameLocation: 'end',
    nameGap: 12,
    nameRotate: 0,
    nameTextStyle: {
      color: theme.secondary,
      align: 'left',
      verticalAlign: 'bottom',
    },
    axisLabel: {
      color: theme.axis,
      hideOverlap: true,
    },
    axisLine: {
      show: true,
      lineStyle: {
        color: theme.axis,
      },
    },
    splitLine: {
      lineStyle: {
        color: theme.splitLine,
      },
    },
  },
  series: spec.series.map((series) => ({
    name: formatPollutants(series.name),
    type: spec.type,
    data: series.data.slice(),
    ...(spec.type === 'line'
      ? {
          smooth: true,
          connectNulls: false,
          showSymbol: series.data.length <= 30,
        }
      : {}),
  })),
});

const pieOption = (spec: RatePieChartSpec, theme: RateChartTheme): EChartsOption => ({
  ...commonOption(
    theme,
    spec.series.flatMap((series) => series.data.map((item) => item.name)),
  ),
  tooltip: {
    trigger: 'item',
    confine: true,
    backgroundColor: theme.tooltipBackground,
    borderColor: theme.border,
    borderWidth: 1,
    padding: [8, 10],
    extraCssText: 'border-radius: 10px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);',
    textStyle: {
      color: theme.text,
    },
  },
  series: spec.series.map((series) => ({
    name: formatPollutants(series.name),
    type: 'pie',
    radius: spec.series.length > 1 ? ['28%', '62%'] : ['36%', '68%'],
    center: ['50%', '58%'],
    avoidLabelOverlap: true,
    label: {
      color: theme.secondary,
    },
    labelLine: {
      lineStyle: {
        color: theme.axis,
      },
    },
    data: pieData(series),
  })),
});

const scatterOption = (spec: RateScatterChartSpec, theme: RateChartTheme): EChartsOption => ({
  ...commonOption(
    theme,
    spec.series.map((series) => series.name),
  ),
  grid: cartesianGrid(spec),
  tooltip: {
    trigger: 'item',
    confine: true,
    backgroundColor: theme.tooltipBackground,
    borderColor: theme.border,
    borderWidth: 1,
    padding: [8, 10],
    extraCssText: 'border-radius: 10px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12);',
    textStyle: {
      color: theme.text,
    },
  },
  xAxis: {
    type: 'value',
    name: horizontalAxisName(spec.xAxis),
    nameLocation: 'middle',
    nameGap: 28,
    nameTextStyle: {
      color: theme.secondary,
    },
    axisLabel: {
      color: theme.axis,
      hideOverlap: true,
    },
    axisLine: {
      show: true,
      lineStyle: {
        color: theme.axis,
      },
    },
    splitLine: {
      lineStyle: {
        color: theme.splitLine,
      },
    },
  },
  yAxis: {
    type: 'value',
    name: verticalAxisName(spec.yAxis),
    nameLocation: 'end',
    nameGap: 12,
    nameRotate: 0,
    nameTextStyle: {
      color: theme.secondary,
      align: 'left',
      verticalAlign: 'bottom',
    },
    axisLabel: {
      color: theme.axis,
      hideOverlap: true,
    },
    axisLine: {
      show: true,
      lineStyle: {
        color: theme.axis,
      },
    },
    splitLine: {
      lineStyle: {
        color: theme.splitLine,
      },
    },
  },
  series: spec.series.map((series) => ({
    name: formatPollutants(series.name),
    type: 'scatter',
    symbolSize: 9,
    data: series.data.map((point) => point.slice()),
  })),
});

const windRoseOption = (spec: RateWindRoseChartSpec, theme: RateChartTheme): EChartsOption => ({
  ...commonOption(
    theme,
    spec.series.map((series) => series.name),
  ),
  polar: { center: ['50%', '52%'], radius: ['11%', '72%'] },
  angleAxis: {
    type: 'category',
    data: spec.directions.slice(),
    startAngle: 90,
    clockwise: true,
    boundaryGap: false,
    axisLabel: {
      interval: 0,
      color: theme.secondary,
      margin: 12,
      formatter: (value: string) =>
        ['N', 'E', 'S', 'W'].includes(value) ? `{cardinal|${value}}` : value,
      rich: { cardinal: { color: theme.text, fontSize: 13, fontWeight: 'bold' } },
    },
    axisLine: { lineStyle: { color: theme.axis } },
    axisTick: { show: false },
    splitLine: { show: true, lineStyle: { color: theme.splitLine, opacity: 0.65 } },
  },
  radiusAxis: {
    type: 'value',
    min: 0,
    z: 3,
    axisLabel: {
      color: theme.axis,
      formatter: `{value}${spec.unit}`,
      margin: -24,
      showMinLabel: false,
      backgroundColor: theme.tooltipBackground,
      padding: [1, 3],
      borderRadius: 3,
      fontSize: 11,
    },
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine: { lineStyle: { color: theme.splitLine, type: 'dashed', opacity: 0.35 } },
  },
  tooltip: {
    trigger: 'axis',
    confine: true,
    renderMode: 'richText',
    backgroundColor: theme.tooltipBackground,
    borderColor: theme.border,
    textStyle: { color: theme.text },
    valueFormatter: (value) => `${value}${spec.unit}`,
    axisPointer: { type: 'shadow' },
  },
  graphic: [
    {
      type: 'text' as const,
      left: 'center',
      top: '50.5%',
      silent: true,
      style: { text: '来向', fill: theme.secondary, fontSize: 11 },
    },
    ...(spec.calm
      ? [
          {
            type: 'text' as const,
            left: 'center',
            top: '92%',
            style: {
              text: `静风（< ${spec.calm.threshold} m/s）：${spec.calm.value}${spec.unit}`,
              fill: theme.secondary,
              fontSize: 12,
            },
          },
        ]
      : []),
  ],
  series: spec.series.map((series, index) => ({
    name: series.name,
    type: 'bar',
    coordinateSystem: 'polar',
    stack: 'wind',
    data: series.data.slice(),
    barCategoryGap: '8%',
    itemStyle: {
      color: {
        type: 'linear',
        x: 0,
        y: 0,
        x2: 0,
        y2: 1,
        colorStops: [
          { offset: 0, color: theme.palette[index % theme.palette.length] + 'ED' },
          { offset: 1, color: theme.palette[index % theme.palette.length] + 'A6' },
        ],
      },
      borderColor: theme.tooltipBackground,
      borderWidth: 1,
    },
    emphasis: { focus: 'series' },
  })),
});

const radarOption = (spec: RateRadarChartSpec, theme: RateChartTheme): EChartsOption => ({
  ...commonOption(
    theme,
    spec.series.map((entry) => entry.name),
  ),
  legend: {
    type: 'scroll',
    bottom: 8,
    left: 'center',
    width: '94%',
    itemGap: 12,
    textStyle: { color: theme.secondary, fontSize: 11 },
  },
  radar: {
    center: ['50%', '46%'],
    radius: '60%',
    startAngle: 90,
    splitNumber: 4,
    indicator: spec.indicators.map((axis) => ({
      name: formatPollutants(axis.name) + (axis.unit ? `\n${axis.unit}` : '') + `\n0–${axis.max}`,
      min: 0,
      max: axis.max,
    })),
    axisName: { color: theme.secondary, fontSize: 11, lineHeight: 15 },
    axisNameGap: 8,
    axisLine: { lineStyle: { color: theme.splitLine } },
    splitLine: { lineStyle: { color: theme.splitLine, type: 'dashed' } },
    splitArea: { areaStyle: { color: [theme.palette[0] + '04', theme.palette[0] + '0A'] } },
  },
  tooltip: {
    trigger: 'item',
    confine: true,
    renderMode: 'richText',
    backgroundColor: theme.tooltipBackground,
    borderColor: theme.border,
    textStyle: { color: theme.text },
    formatter: (params) => {
      const item = Array.isArray(params) ? params[0] : params;
      const entry = spec.series[item.seriesIndex ?? 0];
      return [
        entry.name,
        ...spec.indicators.map(
          (axis, index) =>
            `${formatPollutants(axis.name)}：${entry.data[index] === null ? '缺测' : entry.data[index]}${axis.unit ? ' ' + axis.unit : ''}`,
        ),
      ].join('\n');
    },
  },
  // An incomplete polygon would be read as a zero or an interpolated value. Omit its
  // geometry entirely and leave the original nulls in the contract and visible note.
  series: spec.series.map((entry, index) => ({
    type: 'radar',
    name: formatPollutants(entry.name),
    symbol: entry.role === 'reference' ? 'none' : 'circle',
    symbolSize: 5,
    lineStyle: {
      width: entry.role === 'reference' ? 1.5 : 2.4,
      type: entry.role === 'reference' ? 'dashed' : 'solid',
    },
    itemStyle: { color: theme.palette[index % theme.palette.length] },
    areaStyle: { opacity: entry.role === 'reference' ? 0 : 0.12 },
    data: entry.data.includes(null)
      ? []
      : [{ name: formatPollutants(entry.name), value: entry.data as number[] }],
    emphasis: { focus: 'series' },
  })),
});

export const buildRateChartOption = (spec: RateChartSpec, darkMode: boolean): EChartsOption => {
  const theme = darkMode ? DARK_THEME : LIGHT_THEME;

  if (spec.type === 'pie') {
    return pieOption(spec, theme);
  }
  if (spec.type === 'scatter') {
    return scatterOption(spec, theme);
  }
  if (spec.type === 'windRose') return windRoseOption(spec, theme);
  if (spec.type === 'radar') return radarOption(spec, theme);
  return cartesianOption(spec, theme);
};
