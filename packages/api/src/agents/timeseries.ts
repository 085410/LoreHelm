import { RATE_CHART_MAX_POINTS, RateChartSchema } from '@lorehelm/data-provider';
import {
  allowsHourlyCharts,
  identifyHourlyChart,
  objectDisplayName,
  requestsDiurnalAverage,
  requestsHourlyCharts,
  requestsHourlyTable,
  requestsRadarOnly,
} from './presentation';
import { parseResultJson, resultRecords } from './normalization';
import { timestampHasZone, timestampInstant } from './clock';
import type { RateChartSpec } from '@lorehelm/data-provider';
import type { ResultPolicy } from './delivery';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { MCPToolContract } from '~/mcp/types';
import type { BusinessSkillTaskContext } from '../businessSkills/runtime/continuation';

export function partialWindowNotice(_days: number): string {
  return '部分来源仅返回了当前可确认的数据。已保留原始时间与数值；以下分析仅覆盖实际取得的记录，不代表整个请求时段。';
}
export const HOURLY_PARTIAL_NOTICE: string = partialWindowNotice(0);
export const HOURLY_NARROWING_NOTICE =
  '这次有部分明细未能完成读取或整理。已取得的有效结果会保留，这不代表数据源没有记录。请稍后重试，或分段查询；本次不会用部分数据替代完整范围的结论。';
export const EMPTY_FINAL_NOTICE = '本轮未收到可用的模型回答，请重试。';

type Value = null | boolean | number | string | Value[] | { [key: string]: Value };
type Fields = { [key: string]: Value };
export type SeriesRange = { start: string; end: string };
type SeriesTimeIntent = {
  query: string;
  allowRecentWindow: boolean;
  fullScopeRequired?: boolean;
  singleDayRequired?: boolean;
};
type HourlyChartGrouping = 'continuous' | 'day';
export type SeriesPlan = {
  argumentTimeZone?: string;
  requestedRange?: SeriesRange;
  requestedRelativeDays?: number;
  effectiveRange?: SeriesRange;
  coverage: 'FULL' | 'PARTIAL';
  action: 'PASS' | 'NARROWING_REQUIRED';
};
type SeriesGrain = {
  granularity?: 'hour';
  granularitySource:
    | 'UPSTREAM_METADATA'
    | 'TOOL_CONTRACT'
    | 'UPSTREAM_TEXT'
    | 'TIMESTAMP_OBSERVATION';
  observedMinimumIntervalMs?: number;
};
export type SeriesSelection = SeriesPlan &
  SeriesGrain & {
    upstreamObservedRange: SeriesRange;
    timeZone: string;
    recordCount: number;
    selectedRecordCount: number;
    projectedFieldCount: number;
    grouping: { day: string; pointCount: number }[];
    maxDays: number;
    maxPointsPerObject: number;
  };
export type SeriesRequest = {
  query: string;
  timeIntent?: SeriesTimeIntent;
  localReply?: string;
  policies: ResultPolicy[];
  charts: Map<string, RateChartSpec[]>;
  noticePresented: boolean;
  chartsPresented: Set<string>;
  chartCounts: { valid: number; invalid: number; incomplete: number; suppressed: number };
  usefulResults: number;
};
const requests = new WeakMap<object, SeriesRequest>();
export function seriesRequest(scope: object): SeriesRequest {
  let request = requests.get(scope);
  if (!request) {
    request = {
      query: '',
      policies: [],
      charts: new Map(),
      noticePresented: false,
      chartsPresented: new Set(),
      chartCounts: { valid: 0, invalid: 0, incomplete: 0, suppressed: 0 },
      usefulResults: 0,
    };
    requests.set(scope, request);
  }
  return request;
}
export class ToolPresentationStop extends Error {
  constructor() {
    super(HOURLY_NARROWING_NOTICE);
    this.name = 'ToolPresentationStop';
  }
}
export function assertToolPresentationCanContinue(scope?: object): void {
  if (scope && seriesRequest(scope).localReply) throw new ToolPresentationStop();
}
export function hourlyRestriction(): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({ status: 'NARROWING_REQUIRED', message: HOURLY_NARROWING_NOTICE }),
      },
    ],
  };
}
const timestamp = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/;
const normalize = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_.-]/g, '');
const fields = (value: unknown): Fields | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : undefined;
function dateKey(value: string): string | undefined {
  if (!timestamp.test(value) || !Number.isFinite(Date.parse(value))) return undefined;
  const day = value.slice(0, 10);
  return new Date(`${day}T00:00:00Z`).toISOString().startsWith(day) ? day : undefined;
}
const requiresFullScope = (query: string): boolean =>
  /(?:完整|全部|所有).{0,8}(?:明细|记录|数据)|(?:全年|半年|季度|全周期|全范围|全时段|总量|总和|累计|最大值|最小值|最高值|最低值|峰值|合计|排名|排行|同比|环比)|\b(?:all records|complete details|maximum|minimum|total|ranking|year.over.year|whole year|full year|quarter)\b/i.test(
    query,
  );
function latestIntent(query: string): boolean {
  if (requiresFullScope(query)) return false;
  return (
    /(?:最近|最新|最后|近)\s*(?:\d+|[一二三四五六七八九十两]+)?\s*(?:天|日|小时)|\b(?:last|latest|past)\s+\d+\s+(?:days?|hours?)\b/i.test(
      query,
    ) && !/(?:不要|不是|并非|不取).{0,8}(?:最近|最新|最后)/.test(query)
  );
}
/** Only the active, restored task supplies inheritance; newer time conditions replace older ones. */
export function resolveSeriesTimeIntent(
  query: string,
  task?: BusinessSkillTaskContext,
): SeriesTimeIntent | undefined {
  if (!task) return undefined;
  const fragments = [task.rootTask, ...task.refinements.map((item) => item.text), query];
  const timeCondition =
    /(?:最近|最新|最后|近)\s*(?:\d+|[一二三四五六七八九十两]+)?\s*(?:天|日|小时)|\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,4}\s*(?:年|月|日|号|天|小时)|今天|昨天|前天|明天|本周|上周|本月|上月|今年|去年|全年|半年|季度|当前|目前|现在|不限时间|全部时间|\b(?:last|latest|past|today|yesterday|tomorrow|since|until|year|month|week|days?|hours?)\b/i;
  const selected = fragments.findLast((fragment) => timeCondition.test(fragment)) ?? query;
  return {
    query: selected,
    allowRecentWindow: latestIntent(selected) && !fragments.some(requiresFullScope),
    fullScopeRequired: fragments.some(requiresFullScope),
    singleDayRequired:
      /(?:只查|仅查)\s*(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}月\d{1,2}[日号])/.test(selected) &&
      (selected.match(/\d{4}-\d{1,2}-\d{1,2}|\d{1,2}月\d{1,2}[日号]/g)?.length ?? 0) === 1,
  };
}
function requestedRelativeDays(query: string): number | undefined {
  const match =
    /(?:最近|最新|最后|近)\s*(\d+)\s*(?:天|日)|\b(?:last|latest|past)\s+(\d+)\s+days?\b/i.exec(
      query,
    );
  return match ? Number(match[1] ?? match[2]) : undefined;
}
function rangeArguments(
  args: Record<string, unknown>,
  contract?: MCPToolContract,
):
  | {
      range: SeriesRange;
      startKey: string;
    }
  | undefined {
  const properties = fields(contract?.inputSchema.properties);
  const keys = Object.keys(args).filter(
    (key) => !properties || fields(properties[key])?.type === 'string',
  );
  const start = keys.filter((key) => /^(?:begin|start|from)(?:time|date)?$/.test(normalize(key)));
  const end = keys.filter((key) => /^(?:end|to)(?:time|date)?$/.test(normalize(key)));
  if (start.length !== 1 || end.length !== 1) return undefined;
  const a = args[start[0]],
    b = args[end[0]];
  if (typeof a !== 'string' || typeof b !== 'string' || !dateKey(a) || !dateKey(b) || a > b)
    return undefined;
  return { range: { start: a, end: b }, startKey: start[0] };
}
function declaredGrain(value: unknown): 'hour' | 'other' | undefined {
  if (value === 'hour' || value === 'hourly' || value === 'PT1H') return 'hour';
  if (typeof value === 'string' && /^(?:day|daily|month|monthly|snapshot|year|yearly)$/.test(value))
    return 'other';
  return undefined;
}
function contractGrain(contract?: MCPToolContract): 'hour' | 'other' | undefined {
  const properties = fields(contract?.outputSchema?.properties);
  const metadata = fields(fields(properties?.metadata)?.properties);
  const field = fields(metadata?.granularity ?? properties?.granularity);
  return declaredGrain(
    field?.const ??
      (Array.isArray(field?.enum) && field.enum.length === 1 ? field.enum[0] : undefined),
  );
}
/** Preserve the user's actual tool parameters; context estimates never rewrite business scope. */
export function planHourlyCall(input: {
  args: Record<string, unknown>;
  contract?: MCPToolContract;
  query: string;
  timeIntent?: SeriesTimeIntent;
  timeZone?: string;
}): { args: Record<string, unknown>; plan: SeriesPlan } {
  const range = rangeArguments(input.args, input.contract)?.range;
  return {
    args: input.args,
    plan: {
      coverage: 'FULL',
      action: 'PASS',
      requestedRange: range,
      effectiveRange: range,
      ...(input.timeZone ? { argumentTimeZone: input.timeZone } : {}),
    },
  };
}

export function resolveSeriesPresentationQuery(
  query: string,
  task?: BusinessSkillTaskContext,
): string {
  if (!task) return query;
  const fragments = [task.rootTask, ...task.refinements.map((item) => item.text), query];
  const format =
    /表格|明细表|展示明细|趋势|图表|折线|曲线|日变化|每小时|逐时|diurnal|hourly|table|chart|trend/i;
  const inherited = fragments.findLast((fragment) => format.test(fragment));
  return inherited && inherited !== query ? `${inherited}\n${query}` : query;
}
type SeriesRow = { time: string; entity: string; objectName: string; fields: Fields; raw?: string };
type ParsedSeries = SeriesGrain & {
  sourceTimeZone?: string;
  canSelect: boolean;
  rows: SeriesRow[];
  metricFields: Set<string>;
  units?: Fields;
  render: (rows: SeriesRow[], omitted: Set<string>) => string;
};
function observedHourly(records: Fields[], timeKey: string, entityFields: string[]): boolean {
  const objects = new Map<string, Set<number>>();
  for (const row of records) {
    const key = JSON.stringify(entityFields.map((field) => row[field]));
    const times = objects.get(key) ?? new Set<number>();
    times.add(Date.parse(row[timeKey] as string));
    objects.set(key, times);
  }
  let hourlyInterval = false;
  for (const values of objects.values()) {
    const times = [...values].sort((a, b) => a - b);
    for (let i = 1; i < times.length; i++) {
      const interval = times[i] - times[i - 1];
      if (interval % 3_600_000 !== 0) return false;
      if (interval === 3_600_000) hourlyInterval = true;
    }
  }
  return hourlyInterval;
}
function parseJsonSeries(text: string, contract?: MCPToolContract): ParsedSeries | undefined {
  let parsed: Value;
  let canSelect: boolean;
  try {
    parsed = JSON.parse(text);
    canSelect =
      JSON.stringify(parsed) ===
      text.replace(/("(?:[^"\\]|\\.)*")|\s+/g, (_match, quoted: string) => quoted ?? '');
  } catch {
    return undefined;
  }
  const root = fields(parsed);
  const metadata = fields(root?.metadata) ?? root;
  if (
    typeof metadata?.resultType === 'string' &&
    /snapshot|ranking|average|statistics|aggregate/i.test(metadata.resultType)
  )
    return undefined;
  const returnedGrain = declaredGrain(metadata?.granularity);
  const grain = returnedGrain ?? contractGrain(contract);
  if (grain === 'other') return undefined;
  const table = resultRecords(parsed);
  if (!table?.rows.length) return undefined;
  const { key, rows: records } = table;
  const declaredTime = metadata?.timeField;
  const timeKeys =
    typeof declaredTime === 'string'
      ? [declaredTime]
      : Object.keys(records[0]).filter((key) =>
          /^(?:querytime|time|timestamp|datetime|observedat)$/.test(normalize(key)),
        );
  if (timeKeys.length !== 1) return undefined;
  const entityFields = Array.isArray(metadata?.entityFields)
    ? metadata.entityFields.filter((v): v is string => typeof v === 'string')
    : Object.keys(records[0]).filter(
        (key) =>
          /(?:id|code|name|station|site|object|level)$/.test(normalize(key)) &&
          (typeof records[0][key] === 'string' || typeof records[0][key] === 'number'),
      );
  if (
    records.some(
      (row) => typeof row[timeKeys[0]] !== 'string' || !dateKey(row[timeKeys[0]] as string),
    )
  )
    return undefined;
  if (new Set(records.map((row) => row[timeKeys[0]])).size < 2) return undefined;
  if (
    grain !== 'hour' &&
    (!parseResultJson(text) || !observedHourly(records, timeKeys[0], entityFields))
  )
    return undefined;
  const metrics = Array.isArray(metadata?.metricFields)
    ? metadata.metricFields.filter((v): v is string => typeof v === 'string')
    : [];
  let granularitySource: SeriesGrain['granularitySource'] = 'TIMESTAMP_OBSERVATION';
  if (grain === 'hour') granularitySource = 'TOOL_CONTRACT';
  if (returnedGrain === 'hour') granularitySource = 'UPSTREAM_METADATA';
  return {
    canSelect,
    sourceTimeZone: [metadata?.timeZone, metadata?.timezone].find(
      (value): value is string => typeof value === 'string',
    ),
    granularity: grain === 'hour' ? 'hour' : undefined,
    granularitySource,
    observedMinimumIntervalMs: grain === 'hour' ? undefined : 3_600_000,
    rows: records.map((row) => ({
      time: (row[timeKeys[0]] as string).replace(/([T ]\d{2}:\d{2})$/, '$1:00'),
      entity: JSON.stringify(entityFields.map((key) => row[key])),
      objectName: objectDisplayName(
        [
          ...new Set(
            entityFields
              .filter((key) => !/(?:id|code|level)$/i.test(key))
              .map((key) => row[key])
              .filter((value): value is string => typeof value === 'string'),
          ),
        ].join(' / '),
      ),
      fields: row,
    })),
    metricFields: new Set(
      metrics.filter((key) => !entityFields.includes(key) && key !== timeKeys[0]),
    ),
    units: fields(metadata?.units),
    render: (rows, omitted) => {
      if (!canSelect) return text;
      const values = rows.map((row) =>
        Object.fromEntries(Object.entries(row.fields).filter(([key]) => !omitted.has(key))),
      );
      if (!key || !root) return JSON.stringify(values);
      const sourceMetadata = fields(root.metadata);
      const projectedMetadata =
        sourceMetadata && Array.isArray(sourceMetadata.metricFields)
          ? {
              ...sourceMetadata,
              metricFields: sourceMetadata.metricFields.filter(
                (field) => typeof field !== 'string' || !omitted.has(field),
              ),
            }
          : sourceMetadata;
      return JSON.stringify({
        ...root,
        ...(projectedMetadata ? { metadata: projectedMetadata } : {}),
        [key]: values,
      });
    },
  };
}
function parseTextSeries(text: string): ParsedSeries | undefined {
  const matches = [
    ...text.matchAll(
      /^([^\p{L}\p{N}\n]*)(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})?)[ \t]*$/gmu,
    ),
  ];
  if (matches.length < 2) return undefined;
  const prefix = text.slice(0, matches[0].index);
  // A time-stamped snapshot or daily sequence must not be inferred to be hourly from its name.
  if (
    !/(?:小时|逐时|\bhourly\b)/i.test(prefix) ||
    /(?:日平均|逐日|\bdaily\b|\bsnapshot\b)/i.test(prefix)
  )
    return undefined;
  const header = prefix.trim().split('\n')[0];
  const objectLabel =
    /(?:对象|站点|城市)[:：]([^\n]+)/.exec(prefix)?.[1] ??
    /[|｜]([^|｜\n]+)$/.exec(header)?.[1] ??
    '';
  const objectName = objectDisplayName(objectLabel);
  const rows: SeriesRow[] = [];
  let canSelect = true;
  for (let i = 0; i < matches.length; i++) {
    const time = matches[i][2];
    if (!dateKey(time)) return undefined;
    const raw = text.slice(matches[i].index, matches[i + 1]?.index ?? text.length);
    const body = raw.slice(matches[i][0].length).trim();
    const values: Fields = {};
    for (const line of body.split('\n').filter((line) => line.trim())) {
      const pair = /^[-*] ([^:：\n]+)[:：](.*)$/.exec(line);
      if (!pair || Object.hasOwn(values, pair[1])) {
        canSelect = false;
        continue;
      }
      values[pair[1]] = pair[2];
    }
    if (!Object.keys(values).length) return undefined;
    rows.push({ time, entity: prefix, objectName, fields: values, raw });
  }
  const times = [...new Set(rows.map((row) => Date.parse(row.time)))].sort((a, b) => a - b);
  if (!times.slice(1).some((time, i) => time - times[i] === 3_600_000)) return undefined;
  const metrics = Object.keys(rows[0].fields).filter(
    (key) =>
      /^[A-Z]{1,3}\d*(?:\.\d+)?$/.test(key.normalize('NFKC')) &&
      rows.some(
        (row) => typeof row.fields[key] === 'string' && /g\/m[³3]/.test(row.fields[key] as string),
      ) &&
      rows.every(
        (row) =>
          typeof row.fields[key] === 'string' &&
          /^(?:\s*-?\d+(?:\.\d+)?\s*(?:[μµuｍm]?g|mg|ng)\/m[³3]\s*|\s*|\s*(?:--?|—|N\/A|null)\s*)$/i.test(
            row.fields[key] as string,
          ),
      ),
  );
  return {
    canSelect,
    granularity: 'hour',
    granularitySource: 'UPSTREAM_TEXT',
    rows,
    metricFields: new Set(metrics),
    render: (selected, omitted) => {
      if (!canSelect) return text;
      return (
        prefix +
        selected
          .map((row) =>
            (row.raw ?? '')
              .split('\n')
              .filter((line) => {
                const pair = /^[-*] ([^:：\n]+)[:：]/.exec(line);
                return !pair || !omitted.has(pair[1]);
              })
              .join('\n'),
          )
          .join('')
      );
    },
  };
}
function projectedFields(series: ParsedSeries, query: string): Set<string> {
  if (!series.canSelect) return new Set();
  if (
    /(?:(?:所有|全部).{0,4}(?:指标|污染物|要素|因子)|整体|综合|主要污染物|空气质量|不只|不仅|不限|其他指标|\bAQI\b|\ball\s+(?:metrics|pollutants)\b)/i.test(
      query,
    )
  )
    return new Set();
  const normalized = normalize(query);
  const mentioned = [...series.metricFields].filter((key) => {
    const token = normalize(key);
    const at = normalized.indexOf(token);
    return (
      at >= 0 &&
      !/[a-z0-9]/i.test(normalized[at - 1] ?? '') &&
      !/[a-z0-9]/i.test(normalized[at + token.length] ?? '')
    );
  });
  if (!mentioned.length) return new Set();
  const incompleteList = mentioned.some((key) => {
    const tail = normalized.slice(normalized.indexOf(normalize(key)) + normalize(key).length);
    const connector = /^(?:\+|、|和|与|以及|and)/i.exec(tail);
    if (!connector || /关系|影响|原因|机制|关联|relationship|effect/i.test(tail)) return false;
    const next = tail.slice(connector[0].length);
    return !mentioned.some((metric) => next.startsWith(normalize(metric)));
  });
  if (incompleteList) return new Set();
  return new Set([...series.metricFields].filter((key) => !mentioned.includes(key)));
}

/** Timestamp cadence supports display limits; it never declares the business meaning of values. */
/** Plain text rows retain source strings, including units; no numeric coercion or invented cells. */
export function hourlyTextRecords(text: string): Record<string, string>[] | undefined {
  const series = parseTextSeries(text);
  if (!series?.canSelect) return;
  return series.rows.map((row) => ({
    时间: row.time,
    ...(row.objectName ? { 对象: row.objectName } : {}),
    ...row.fields,
  })) as Record<string, string>[];
}

export function selectHourlyResult(input: {
  result: CallToolResult;
  query: string;
  timeIntent?: SeriesTimeIntent;
  args?: Record<string, unknown>;
  contract?: MCPToolContract;
  plan?: SeriesPlan;
  chartGrouping?: HourlyChartGrouping;
  maxPoints?: number;
  preserveResult?: boolean;
}): { result: CallToolResult; selection?: SeriesSelection; charts?: RateChartSpec[] } {
  const { result } = input;
  if (result.isError || result.content.length !== 1 || result.content[0].type !== 'text')
    return { result };
  const part = result.content[0];
  const series = parseJsonSeries(part.text, input.contract) ?? parseTextSeries(part.text);
  if (!series) return { result };
  const ordered = series.rows.map((row) => row.time).sort();
  const returned = { start: ordered[0], end: ordered[ordered.length - 1] };
  const requested =
    input.plan?.requestedRange ??
    rangeArguments(input.args ?? {}, input.contract)?.range ??
    returned;
  const timeQuery = input.timeIntent?.query ?? input.query;
  const argumentZone = input.plan?.argumentTimeZone;
  const sourceZoned =
    series.rows.every((row) => timestampHasZone(row.time)) || Boolean(series.sourceTimeZone);
  const requestZoned =
    (timestampHasZone(requested.start) && timestampHasZone(requested.end)) || Boolean(argumentZone);
  const startInstant = timestampInstant(requested.start, argumentZone);
  const endInstant = timestampInstant(requested.end, argumentZone);
  const comparable =
    sourceZoned === requestZoned && Number.isFinite(startInstant) && Number.isFinite(endInstant);
  const selected = comparable
    ? series.rows.filter((row) => {
        const instant = timestampInstant(row.time, series.sourceTimeZone);
        return instant >= startInstant && instant <= endInstant;
      })
    : series.rows;
  const action: SeriesPlan['action'] = 'PASS';
  const coverage: SeriesPlan['coverage'] = comparable
    ? (input.plan?.coverage ?? 'FULL')
    : 'PARTIAL';
  const counts = new Map<string, number>();
  const groups = new Map<string, number>();
  for (const row of selected) {
    counts.set(row.entity, (counts.get(row.entity) ?? 0) + 1);
    groups.set(row.time.slice(0, 10), (groups.get(row.time.slice(0, 10)) ?? 0) + 1);
  }
  const omitted = projectedFields(series, input.query);
  const selectedTimes = selected.map((row) => row.time).sort();
  const selection: SeriesSelection = {
    action,
    coverage,
    granularity: series.granularity,
    granularitySource: series.granularitySource,
    observedMinimumIntervalMs: series.observedMinimumIntervalMs,
    upstreamObservedRange: returned,
    timeZone: ordered.every((time) => time.endsWith('Z')) ? 'UTC' : 'SOURCE_LOCAL_UNSPECIFIED',
    requestedRange: requested,
    requestedRelativeDays: requestedRelativeDays(timeQuery),
    effectiveRange: selectedTimes.length
      ? { start: selectedTimes[0], end: selectedTimes[selectedTimes.length - 1] }
      : undefined,
    recordCount: series.rows.length,
    selectedRecordCount: action === 'PASS' ? selected.length : 0,
    projectedFieldCount: omitted.size,
    grouping:
      action === 'PASS'
        ? [...groups]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([day, pointCount]) => ({ day, pointCount }))
        : [],
    maxDays: groups.size,
    maxPointsPerObject: [...counts.values()].reduce(
      (maximum, count) => Math.max(maximum, count),
      0,
    ),
  };
  if (input.preserveResult) return { result, selection };
  if (
    result.structuredContent &&
    JSON.stringify(result.structuredContent) !==
      part.text.replace(/("(?:[^"\\]|\\.)*")|\s+/g, (_match, quoted: string) => quoted ?? '')
  ) {
    return {
      result: hourlyRestriction(),
      selection: {
        ...selection,
        action: 'NARROWING_REQUIRED',
        selectedRecordCount: 0,
        effectiveRange: undefined,
        grouping: [],
      },
    };
  }
  const evidence = series.render(selected, omitted);
  const offerChart =
    allowsHourlyCharts(input.query) &&
    !requestsRadarOnly(input.query) &&
    !requestsDiurnalAverage(input.query) &&
    (!requestsHourlyTable(input.query) || requestsHourlyCharts(input.query));
  const charts = offerChart
    ? hourlyCharts(series, selected, omitted, input.query, input.chartGrouping)
    : [];
  return {
    result: {
      ...result,
      // Structured content must not retain an unfiltered duplicate of the original result.
      structuredContent: undefined,
      content: [{ ...part, text: JSON.stringify({ presentation: selection, evidence }) }],
    },
    selection,
    charts,
  };
}
export const HOURLY_PRESENTATION_PROTOCOL = `Preserve every returned hourly point within the requested range; there is no platform day/record quota. Respect runtime presentation.coverage/requestedRange/effectiveRange. PARTIAL covers only the effective window, never the full requested interval. Use every actual hourly record in that window without averaging, interpolation, zero-filling or sampling. The continuous-hourly-trend rules here do not force line charts when the user requests radar only. Raw continuous trends are not a substitute for requested mean diurnal profiles. Continuous hourly event windows stay on one RateChart line chart per object and compatible unit, including across midnight; use full source datetime labels or clear date boundaries. presentation.grouping records observed dates, not a requirement to split charts. Split by natural day only when the user explicitly asks for separate daily charts or daily comparison, or the caller explicitly declares day grouping. Use a title in the existing schema. Missing hours stay missing. Do not invent a tool's granularity from its name. If a source fails, describe the actual missing evidence and preserve other successful sources. Contract-supported pagination may retrieve the requested range without broadening it.`;

function metricData(
  series: ParsedSeries,
  rows: SeriesRow[],
  omitted: Set<string>,
): Array<{ name: string; unit: string; values: Array<number | null> }> | undefined {
  if (!series.canSelect) return;
  const data: Array<{ name: string; unit: string; values: Array<number | null> }> = [];
  for (const key of series.metricFields) {
    if (omitted.has(key)) continue;
    if (/[`<>\r\n]/.test(key)) return;
    const values: Array<number | null> = [];
    const units = new Set<string>();
    for (const row of rows) {
      const value = row.fields[key];
      const unit = fields(row.fields.units)?.[key] ?? row.fields.unit ?? series.units?.[key];
      if (typeof unit === 'string' && /[`<>|\r\n]/.test(unit)) return;
      if (typeof unit === 'string' && unit.trim()) units.add(unit);
      if (
        value == null ||
        (typeof value === 'string' && /^(?:\s*|\s*(?:--?|—|N\/A|null)\s*)$/i.test(value))
      ) {
        values.push(null);
        continue;
      }
      if (typeof value === 'number' && Number.isFinite(value)) {
        values.push(value);
        continue;
      }
      if (typeof value !== 'string') return;
      const match = /^\s*(-?\d+(?:\.\d+)?)\s*([μµuｍm]?g\/m[³3]|mg\/m[³3]|ng\/m[³3])\s*$/.exec(
        value,
      );
      if (!match || match[1].replace(/[^0-9]/g, '').length > 15) return;
      values.push(Number(match[1]));
      units.add(match[2]);
    }
    if (units.size !== 1) return;
    data.push({ name: key.normalize('NFKC'), unit: [...units][0], values });
  }
  return data.length ? data : undefined;
}

function hourlyChartGrouping(query: string, explicit?: HourlyChartGrouping): HourlyChartGrouping {
  if (explicit) return explicit;
  const daily = query
    .split(/[，,。；;！？!?]/)
    .some(
      (clause) =>
        !/(?:不要|无需|不必|不用|不按|不需要|不拆).{0,8}(?:天|日|daily|day)/i.test(clause) &&
        /(?:按(?:自然)?[日天].{0,8}(?:分别|分开|展示|绘制|比较|对比)|(?:逐日|每日|日级).{0,6}(?:分别|展示|比较|对比)|\b(?:daily comparison|separate daily charts|one chart per day|(?:group|split|separate).{0,15}(?:natural day|by day))\b)/i.test(
          clause,
        ),
    );
  return daily ? 'day' : 'continuous';
}

/** Numeric chart serialization is allowed only when every retained metric has a proven unit/value. */
function hourlyCharts(
  series: ParsedSeries,
  rows: SeriesRow[],
  omitted: Set<string>,
  query: string,
  explicitGrouping?: HourlyChartGrouping,
): RateChartSpec[] {
  if (!series.canSelect) return [];
  const daily = hourlyChartGrouping(query, explicitGrouping) === 'day';
  const groups = new Map<string, SeriesRow[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.entity, daily ? row.time.slice(0, 10) : '']);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const charts: RateChartSpec[] = [];
  for (const group of [...groups.values()].sort(
    (a, b) =>
      a[0].time.slice(0, 10).localeCompare(b[0].time.slice(0, 10)) ||
      a[0].entity.localeCompare(b[0].entity),
  )) {
    group.sort((a, b) => a.time.localeCompare(b.time));
    if (new Set(group.map((row) => row.time)).size !== group.length) return [];
    const byUnit = new Map<string, { name: string; data: (number | null)[] }[]>();
    const data = metricData(series, group, omitted);
    if (!data) return [];
    for (const { name, unit, values } of data) {
      byUnit.set(unit, [...(byUnit.get(unit) ?? []), { name, data: values }]);
    }
    for (let start = 0; start < group.length; start += RATE_CHART_MAX_POINTS - 1) {
      const points = group.slice(start, start + RATE_CHART_MAX_POINTS);
      for (const [unit, fullData] of byUnit) {
        const data = fullData.map((metric) => ({
          ...metric,
          data: metric.data.slice(start, start + RATE_CHART_MAX_POINTS),
        }));
        const day = points[0].time.slice(0, 10);
        const endDay = points[points.length - 1].time.slice(0, 10);
        const crossesMidnight = day !== endDay;
        const windowLabel = crossesMidnight
          ? `${points[0].time} — ${points[points.length - 1].time}`
          : day;
        const objectName = points[0].objectName;
        const metrics = data.map((item) => item.name);
        const parsed = RateChartSchema.safeParse({
          type: 'line',
          title: `${objectName ? objectName + ' ' : ''}${metrics.join(' / ')} 小时趋势（${windowLabel}）`,
          xAxis: {
            name: '时间（来源时间）',
            data: points.map((row) => (crossesMidnight ? row.time : row.time.slice(11))),
          },
          yAxis: { name: data.map((item) => item.name).join(' / '), unit },
          series: data,
        });
        if (!parsed.success) return [];
        identifyHourlyChart(parsed.data, {
          day,
          displayRange: crossesMidnight ? `${day} — ${endDay}` : day,
          objectName,
          metrics,
        });
        charts.push(parsed.data);
      }
      if (start + RATE_CHART_MAX_POINTS >= group.length) break;
    }
  }
  return charts;
}
