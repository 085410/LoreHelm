import {
  RATE_CHART_MAX_POINTS,
  RATE_CHART_MAX_SERIES,
  RateChartSchema,
} from '@lorehelm/data-provider';
import type { RateChartSpec } from '@lorehelm/data-provider';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { hourlyTextRecords } from './timeseries';
import { requestsDiurnalAverage } from './presentation';
import { parseResultJson, resultRecords } from './normalization';
import type { ResultJson, ResultObject } from './normalization';

const object = (value: ResultJson | undefined): ResultObject | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
const text = (value: unknown, fallback = '', length = 120): string =>
  (typeof value === 'string' ? value.trim().slice(0, length) : '') || fallback;

function numeric(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const match =
    /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(?:%|[µμu]g\/m[³3]|mg\/m[³3])?\s*$/i.exec(
      value,
    );
  return match && Number.isFinite(Number(match[1])) ? Number(match[1]) : null;
}

function seriesUnit(value: ResultJson | undefined): string {
  if (typeof value !== 'string' || numeric(value) === null) return '';
  return /(%|[µμu]g\/m[³3]|mg\/m[³3])\s*$/i.exec(value)?.[1] ?? '';
}

/** Repair ordinary model charts while keeping the shared renderer's schema strict. */
export function repairCartesianChart(source: string): RateChartSpec[] {
  const chart = object(parseResultJson(source));
  const type = chart?.type;
  if (!chart || (type !== 'line' && type !== 'bar') || !Array.isArray(chart.series)) return [];
  const x = object(chart.xAxis);
  const y = object(chart.yAxis);
  const axis = Array.isArray(x?.data) ? x.data : [];
  const series = chart.series.flatMap((value, i) => {
    const item = object(value);
    if (!Array.isArray(item?.data)) return [];
    return [{ name: text(item.name, `系列 ${i + 1}`), data: item.data.map(numeric) }];
  });
  const length = series.reduce((max, item) => Math.max(max, item.data.length), axis.length);
  return cartesianCharts({
    type,
    title: text(chart.title, '数据图表', 270),
    xName: text(x?.name, '项目'),
    yName: text(y?.name, '数值'),
    unit: text(y?.unit, '', 64),
    labels: Array.from({ length }, (_, i) => {
      const label = axis[i];
      return typeof label === 'number' ? label : text(label, String(i + 1), 500);
    }),
    series,
  });
}

function cartesianCharts(input: {
  type: 'line' | 'bar';
  title: string;
  xName: string;
  yName: string;
  unit: string;
  labels: (string | number)[];
  series: { name: string; data: (number | null)[] }[];
}): RateChartSpec[] {
  const { type, title, xName, yName, unit, labels, series } = input;
  const specs: RateChartSpec[] = [];
  for (let start = 0; start < labels.length; start += RATE_CHART_MAX_POINTS) {
    const axis = labels.slice(start, start + RATE_CHART_MAX_POINTS);
    for (let index = 0; index < series.length; index += RATE_CHART_MAX_SERIES) {
      const subset = series.slice(index, index + RATE_CHART_MAX_SERIES).map((item) => ({
        name: item.name,
        data: axis.map((_, offset) => item.data[start + offset] ?? null),
      }));
      if (!subset.some((item) => item.data.some((value) => value !== null))) continue;
      const split = labels.length > RATE_CHART_MAX_POINTS || series.length > RATE_CHART_MAX_SERIES;
      const parsed = RateChartSchema.safeParse({
        type,
        title: split
          ? `${title}（${start + 1}–${start + axis.length}，${index / RATE_CHART_MAX_SERIES + 1}组）`
          : title,
        xAxis: { name: xName, data: axis },
        yAxis: { name: yName, unit },
        series: subset,
      });
      if (parsed.success) specs.push(parsed.data);
    }
  }
  return specs;
}

type ChartRows = {
  metadata?: ResultObject;
  columns: ResultObject[];
  pages: Map<string, ResultObject[]>;
};
const receipts = new WeakMap<object, Map<string, ChartRows>>();
const pageArgument =
  /^(?:page|pageIndex|pageNo|pageNum|pageNumber|pageSize|cursor|offset|limit|skip|nextToken|maxRows)$/i;

/** Retain chartable rows independently of the model context and source-table pagination. */
export function rememberChartResult(
  scope: object,
  source: string,
  args: Record<string, unknown>,
  result: CallToolResult,
): void {
  const pages = receipts.get(scope) ?? new Map<string, ChartRows>();
  const entries = Object.entries(args).sort(([a], [b]) => a.localeCompare(b));
  const filters = entries.filter(([key]) => !pageArgument.test(key));
  const page = JSON.stringify(entries.filter(([key]) => pageArgument.test(key)));
  const parts = result.content.flatMap((part) => (part.type === 'text' ? [part.text] : []));
  if (result.structuredContent) parts.push(JSON.stringify(result.structuredContent));
  for (const part of new Set(parts)) {
    const value = parseResultJson(part);
    const root = object(value);
    const data = object(root?.data) ?? root;
    const table = resultRecords(value ?? null) ?? resultRecords(data ?? null);
    const rows = table?.rows ?? hourlyTextRecords(part);
    if (!rows?.length) continue;
    const columns = Array.isArray(data?.columns)
      ? data.columns.map(object).filter((column) => column !== undefined)
      : [];
    const metadata = object(data?.metadata) ?? object(root?.metadata);
    const key = JSON.stringify([source, filters, table?.key, Object.keys(rows[0]).sort()]);
    const previous = pages.get(key);
    if (previous) previous.pages.set(page, rows);
    else pages.set(key, { columns, metadata, pages: new Map([[page, rows]]) });
  }
  if (pages.size) receipts.set(scope, pages);
}

const normalize = (value: string): string =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[.\s_-]/g, '');
const timeField =
  /^(?:querytime|sdatetime|time|timestamp|datetime|observedat|date|datatime|monitortime|时间|日期|监测时间)$/i;
const labelField =
  /^(?:stationname|sstationname|stnname|sitename|cityname|provincename|objectname|city|site|name|label|对象|名称|站点|城市|省份|污染物)$/i;
const ignoredField =
  /(?:id|code|rank|iaqi|latitude|longitude|flag|type|status|level|grade|indexnum|order)$|^(?:rownum|index|is|longitude|latitude)|编号|经度|纬度/i;
const metricsHint = /^(pm25|pm10|so2|no2|o3|co)(?:(?:one)?hour|mean|avg|c)?$/i;

export function chartRequested(query: string): boolean {
  return /图表|画图|绘图|作图|柱状|折线|趋势|曲线|饼图|散点|日变化|可视化|雷达图|玫瑰图|\b(?:chart|plot|trend|graph)\b/i.test(
    query,
  );
}

export function fallbackCharts(scope: object, query: string): RateChartSpec[] {
  const charts: RateChartSpec[] = [];
  const needle = normalize(query);
  const diurnal = requestsDiurnalAverage(query);
  for (const { pages, metadata, columns } of receipts.get(scope)?.values() ?? []) {
    const rows = [...pages.values()].flat();
    const keys = [...new Set(rows.flatMap(Object.keys))];
    const time =
      typeof metadata?.timeField === 'string' && keys.includes(metadata.timeField)
        ? metadata.timeField
        : keys.find(
            (key) =>
              timeField.test(normalize(key)) &&
              rows.some(
                (row) =>
                  typeof row[key] === 'string' &&
                  /\d{2}:\d{2}|\d{4}[-/]\d/.test(row[key] as string),
              ),
          );
    const name = keys.find(
      (key) =>
        labelField.test(normalize(key)) &&
        rows.some((row) => typeof row[key] === 'string' && numeric(row[key]) === null),
    );
    const candidateKeys = keys.filter(
      (key) =>
        key !== time &&
        key !== name &&
        !ignoredField.test(key) &&
        rows.some((row) => numeric(row[key]) !== null),
    );
    const descriptors = new Map(
      columns.flatMap((column) =>
        typeof column.column === 'string' ? [[column.column, column] as const] : [],
      ),
    );
    const mentioned = candidateKeys.filter((key) => {
      const label = normalize(text(descriptors.get(key)?.label));
      const normalized = normalize(key);
      const pollutant = metricsHint.exec(normalized)?.[1];
      return (
        (normalized.length > 1 && needle.includes(normalized)) ||
        (label.length > 1 && needle.includes(label)) ||
        Boolean(pollutant && needle.includes(pollutant))
      );
    });
    const declared = Array.isArray(metadata?.metricFields) ? metadata.metricFields : [];
    const declaredMetrics = candidateKeys.filter((key) => declared.includes(key));
    const metrics = mentioned.length
      ? mentioned
      : declaredMetrics.length
        ? declaredMetrics
        : candidateKeys;
    const byUnit = new Map<string, string[]>();
    for (const key of metrics) {
      const unit = text(
        descriptors.get(key)?.unit ??
          object(metadata?.units)?.[key] ??
          object(rows[0]?.units)?.[key] ??
          rows[0]?.unit ??
          seriesUnit(rows.find((row) => seriesUnit(row[key]))?.[key]),
        '',
        64,
      );
      const group = byUnit.get(unit) ?? [];
      group.push(key);
      byUnit.set(unit, group);
    }
    const groups = new Map<string, ResultObject[]>();
    for (const row of rows) {
      const label = time && name ? text(row[name]) : '';
      const group = groups.get(label) ?? [];
      group.push(row);
      groups.set(label, group);
    }
    for (const [label, group] of groups) {
      const points = time
        ? group
            .filter((row) => row[time] != null)
            .sort((a, b) => {
              const left = String(a[time]);
              const right = String(b[time]);
              return Date.parse(left) - Date.parse(right) || left.localeCompare(right);
            })
        : group;
      const hourly = Boolean(
        diurnal && time && points.some((row) => /\d{2}:\d{2}/.test(String(row[time]))),
      );
      const buckets = new Map<string, ResultObject[]>();
      const hours = Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, '0')}:00`);
      if (hourly && time)
        for (const row of points) {
          const hour = /(?:T|\s|^)(\d{2}):\d{2}/.exec(String(row[time]))?.[1];
          if (hour == null) continue;
          const key = `${hour}:00`;
          const bucket = buckets.get(key) ?? [];
          bucket.push(row);
          buckets.set(key, bucket);
        }
      const labels = hourly
        ? hours
        : points.map((row, i) =>
            text(time ? row[time] : name ? row[name] : undefined, String(i + 1), 500),
          );
      for (const [unit, keys] of byUnit) {
        const series = keys.map((key) => ({
          name: text(descriptors.get(key)?.label, key.slice(0, 120)),
          data: hourly
            ? hours.map((hour) => {
                const values = (buckets.get(hour) ?? [])
                  .map((row) => numeric(row[key]))
                  .filter((value) => value !== null);
                return values.length
                  ? values.reduce((sum, value) => sum + value, 0) / values.length
                  : null;
              })
            : points.map((row) => numeric(row[key])),
        }));
        const metric = series.map((item) => item.name).join(' / ');
        const title = `${label ? `${label} ` : ''}${metric} ${hourly ? '平均日变化（按已取得记录）' : '已取得数据'}`;
        charts.push(
          ...cartesianCharts({
            type: /柱状|条形|\bbar\b/i.test(query) || !time ? 'bar' : 'line',
            title: title.length <= 270 ? title : `${title.slice(0, 255)}…（已取得数据）`,
            xName: time ? '时间' : '项目',
            yName: text(metric, '数值'),
            unit,
            labels,
            series,
          }),
        );
      }
    }
  }
  return charts;
}

export function chartFences(charts: readonly RateChartSpec[]): string {
  return charts.map((chart) => `\`\`\`ratechart\n${JSON.stringify(chart)}\n\`\`\``).join('\n\n');
}
