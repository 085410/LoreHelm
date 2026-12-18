import sharp from 'sharp';
import * as echarts from 'echarts';
import { createHash } from 'node:crypto';
import {
  buildRateChartOption,
  formatPollutants,
  parseRateChartSpec,
} from '@lorehelm/data-provider';
import type { BarSeriesOption, EChartsOption, LineSeriesOption } from 'echarts';
import type { RateChartSpec } from '@lorehelm/data-provider';
import type { SandboxFile } from './contract';

export type ReportChart = { source: string; path: string; sha256: string };
type ChartAppearance = 'standard' | 'report';
const digest = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex');
const WIDTH = 960;
const HEIGHT = 304;

const LINE_COLORS = ['#409F8A', '#3B82B8', '#CA8E50', '#8875AF', '#499FAE', '#B87580'];
const BAR_COLORS = ['#E9B48B', '#9CCCB9', '#9EBEDB', '#C3B2D8', '#9BCBD0', '#D7A9B0'];
type Extremum = { value: number; position: number };
type Extrema = { minimum: Extremum; maximum: Extremum };

function reportAxisUnit(name: string, unit: string): string {
  if (/AQI|空气质量指数|分指数/i.test(name)) return '';
  if (['无量纲', 'dimensionless', '1', '—', '-'].includes(unit.trim())) return '';
  if (!['', '源口径', '未提供', '未声明', '未知'].includes(unit.trim())) return unit;
  if (/编号|编码|序号|日期|时间|时次|率|占比|同比|环比|比值|天数|小时数|ratio|percent/i.test(name))
    return '';
  const label = name
    .replace(/[₀-₉]/g, (digit) => String('₀₁₂₃₄₅₆₇₈₉'.indexOf(digit)))
    .replace(/．/g, '.');
  const mass = /(?:^|[^A-Za-z0-9])(?:PM\s*(?:2\.5|10)|SO2|NO2|O3)(?![A-Za-z0-9])/i.test(label);
  const co = /(?:^|[^A-Za-z0-9])CO(?![A-Za-z0-9])/i.test(label);
  if (mass && !co) return 'μg/m³';
  if (co && !mass) return 'mg/m³';
  return unit;
}

/** Print-only decoration; source values, nulls, chart types and shared chat options stay intact. */
export function buildReportChartOption(spec: RateChartSpec): EChartsOption {
  const printed =
    spec.type === 'pie' || spec.type === 'windRose' || spec.type === 'radar'
      ? spec
      : {
          ...spec,
          yAxis: { ...spec.yAxis, unit: reportAxisUnit(spec.yAxis.name, spec.yAxis.unit) },
        };
  const option = buildRateChartOption(printed, false);
  if (spec.type !== 'line' && spec.type !== 'bar') return option;
  const yAxis = Array.isArray(option.yAxis) ? option.yAxis[0] : option.yAxis;
  const extrema = spec.series.map((entry) =>
    entry.data.reduce<Extrema | undefined>((range, value, position) => {
      if (value === null) return range;
      const point = { value, position };
      if (!range) return { minimum: point, maximum: point };
      return {
        minimum: value < range.minimum.value ? point : range.minimum,
        maximum: value > range.maximum.value ? point : range.maximum,
      };
    }, undefined),
  );
  const bounds = extrema.reduce<{ minimum: number; maximum: number } | undefined>(
    (range, entry) => {
      if (!entry) return range;
      return {
        minimum: Math.min(range?.minimum ?? Infinity, entry.minimum.value),
        maximum: Math.max(range?.maximum ?? -Infinity, entry.maximum.value),
      };
    },
    undefined,
  );
  const series = spec.series.map((entry, index): LineSeriesOption | BarSeriesOption => {
    const { minimum, maximum } = extrema[index] ?? {};
    const markPoint: LineSeriesOption['markPoint'] =
      minimum && maximum && minimum.value !== maximum.value
        ? {
            symbol: 'circle',
            symbolSize: 7,
            data: [minimum, maximum].map((point, kind) => ({
              name: kind ? 'max' : 'min',
              coord: [point.position, point.value],
              value: point.value,
              itemStyle: {
                color: kind ? '#C16C2D' : '#2778B5',
                borderColor: '#ffffff',
                borderWidth: 1,
              },
              label: {
                show: spec.type === 'bar' && spec.series.length <= 2,
                formatter: String(point.value),
                position: 'top',
                distance: 6,
                color: kind ? '#A85820' : '#216899',
                fontSize: 12,
                fontWeight: 'bold',
              },
            })),
          }
        : undefined;
    const common = { name: formatPollutants(entry.name), data: entry.data.slice(), markPoint };
    const color = LINE_COLORS[index % LINE_COLORS.length];
    if (spec.type === 'line')
      return {
        ...common,
        type: 'line',
        smooth: true,
        connectNulls: false,
        showSymbol: entry.data.length <= 30,
        symbol: 'circle',
        symbolSize: 5,
        lineStyle: { color, type: 'dashed', width: 2 },
        itemStyle: { color, borderColor: '#ffffff', borderWidth: 1 },
        markLine:
          index === 0 && bounds && bounds.minimum !== bounds.maximum
            ? {
                symbol: ['none', 'none'],
                data: [bounds.minimum, bounds.maximum].map((value, kind) => ({
                  yAxis: value,
                  lineStyle: {
                    color: kind ? '#C16C2D' : '#2778B5',
                    type: 'dashed',
                    width: 1.2,
                    opacity: 0.75,
                  },
                  label: {
                    show: true,
                    formatter: String(value),
                    position: 'insideEndTop',
                    color: kind ? '#A85820' : '#216899',
                    fontSize: 12,
                    fontWeight: 'bold',
                  },
                })),
              }
            : undefined,
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: color + '35' },
              { offset: 1, color: color + '03' },
            ],
          },
        },
      };
    return {
      ...common,
      type: 'bar',
      barMaxWidth: 26,
      itemStyle: { color: BAR_COLORS[index % BAR_COLORS.length], borderRadius: 3 },
    };
  });
  return {
    ...option,
    color: spec.type === 'line' ? LINE_COLORS : BAR_COLORS,
    yAxis: { ...yAxis, splitLine: { lineStyle: { color: '#DCE8EA', type: 'dashed' } } },
    series,
  };
}

export function renderRateChartSvg(source: string, appearance: ChartAppearance = 'report'): string {
  if (Buffer.byteLength(source) > 256 * 1024) throw new Error('REPORT_CHART_SIZE_LIMIT');
  const spec = parseRateChartSpec(source);
  if (!spec) throw new Error('REPORT_CHART_INVALID');
  const size = { width: WIDTH, height: HEIGHT };
  if (spec.type === 'radar') {
    size.width = 560;
    size.height = 480;
  }
  if (spec.type === 'windRose') {
    size.width = 496;
    size.height = spec.series.length === 1 && !spec.calm ? 432 : 496;
  }
  const chart = echarts.init(null, undefined, {
    renderer: 'svg',
    ssr: true,
    ...size,
  });
  try {
    const option =
      appearance === 'report' ? buildReportChartOption(spec) : buildRateChartOption(spec, false);
    if (spec.type === 'windRose') {
      const angle = Array.isArray(option.angleAxis) ? option.angleAxis[0] : option.angleAxis;
      const radius = Array.isArray(option.radiusAxis) ? option.radiusAxis[0] : option.radiusAxis;
      const legend = Array.isArray(option.legend) ? option.legend[0] : option.legend;
      if (angle?.type === 'category')
        option.angleAxis = { ...angle, axisLabel: { ...angle.axisLabel, fontSize: 14 } };
      if (radius?.type === 'value')
        option.radiusAxis = { ...radius, axisLabel: { ...radius.axisLabel, fontSize: 14 } };
      option.legend = {
        ...legend,
        type: 'plain',
        textStyle: { ...legend?.textStyle, fontSize: 14 },
      };
    }
    if (spec.type === 'radar') {
      const legend = Array.isArray(option.legend) ? option.legend[0] : option.legend;
      const radar = Array.isArray(option.radar) ? option.radar[0] : option.radar;
      option.legend = {
        ...legend,
        type: 'plain',
        textStyle: { ...legend?.textStyle, fontSize: 14 },
      };
      option.radar = { ...radar, axisName: { ...radar?.axisName, fontSize: 14, lineHeight: 18 } };
    }
    chart.setOption({
      ...option,
      animation: false,
      backgroundColor: '#ffffff',
      textStyle: { color: '#171717', fontFamily: 'Noto Sans CJK SC, Noto Sans, sans-serif' },
    });
    const svg = chart.renderToSVGString();
    if (Buffer.byteLength(svg) > 4 * 1024 * 1024) throw new Error('REPORT_CHART_SIZE_LIMIT');
    return svg;
  } finally {
    chart.dispose();
  }
}

export async function renderRateChart(
  source: string,
  appearance: ChartAppearance = 'report',
): Promise<Buffer> {
  return sharp(Buffer.from(renderRateChartSvg(source, appearance)), {
    density: 216,
    limitInputPixels: 12000000,
  })
    .png()
    .toBuffer();
}

export async function skillReportCharts(
  report: { markdown?: string; preserveCharts: boolean },
  inputs: SandboxFile[],
  appearance: ChartAppearance = 'report',
): Promise<{ charts: ReportChart[]; files: SandboxFile[] }> {
  let markdown = report.markdown;
  if (!markdown || (report.preserveCharts && !/^\s*```ratechart\s*$/m.test(markdown))) {
    const snapshot = inputs.find((file) => file.path === 'presentation.json');
    if (snapshot) {
      const bytes = Buffer.from(snapshot.bytes, 'base64');
      if (bytes.length > 300 * 1024 || digest(bytes) !== snapshot.sha256)
        throw new Error('REPORT_PRESENTATION_INVALID');
      const packet: { schema?: string; markdown?: string } = JSON.parse(bytes.toString());
      if (packet.schema !== 'LOREHELM_PRESENTATION_V1' || typeof packet.markdown !== 'string')
        throw new Error('REPORT_PRESENTATION_INVALID');
      markdown = packet.markdown;
    }
  }
  const charts: ReportChart[] = [];
  const files: SandboxFile[] = [];
  const seen = new Set<string>();
  for (const match of (markdown ?? '').matchAll(
    /^\s*```ratechart\s*\r?\n([\s\S]*?)^\s*```\s*$/gm,
  )) {
    const source = match[1].replace(/\r\n/g, '\n').trim();
    const id = digest(source);
    if (seen.has(id)) continue;
    if (seen.size >= 8) throw new Error('REPORT_CHART_COUNT_LIMIT');
    seen.add(id);
    const bytes = await renderRateChart(source, appearance);
    if (bytes.length > 4 * 1024 * 1024) throw new Error('REPORT_CHART_SIZE_LIMIT');
    const path = `charts/${id}.png`;
    const sha256 = digest(bytes);
    charts.push({ source: id, path, sha256 });
    files.push({ path, sha256, bytes: bytes.toString('base64') });
  }
  return { charts, files };
}
