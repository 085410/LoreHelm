import { RateChartSchema } from '@lorehelm/data-provider';
import { createHash } from 'node:crypto';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { RateChartSpec } from '@lorehelm/data-provider';
import type { ResultJson, ResultObject } from './normalization';
import { resultRecords } from './normalization';
import {
  markdownBlocks,
  requestsDiurnalAverage,
  requestsHourlyCharts,
  requestsRadarOnly,
} from './presentation';
import {
  extractStatistics,
  statisticContainers,
  statisticMetric,
  queryStatisticMetrics,
  contextIdentity,
  valueIdentity,
} from './extraction';
import type { StatisticOrigin, StatisticIssue } from './extraction';

export type StatisticKind =
  | 'DIURNAL_MEAN'
  | 'MEAN'
  | 'VARIANCE'
  | 'STDDEV'
  | 'RATIO'
  | 'DIFFERENCE'
  | 'SUM'
  | 'MEDIAN'
  | 'EXTREMA'
  | 'YOY'
  | 'MOM'
  | 'OTHER';
export type SourceStatistic = {
  kind: StatisticKind;
  label: string;
  value: string;
  context?: string;
  metric?: string;
  role?: 'CURRENT' | 'COMPARISON' | 'CHANGE' | 'STATISTIC';
  origin?: StatisticOrigin;
  conflict?: boolean;
};
export type UpstreamStatistics = {
  requested: StatisticKind[];
  confirmed: StatisticKind[];
  facts: SourceStatistic[];
  charts: RateChartSpec[];
  provenance: string[];
  requestedMetrics: string[];
  issues?: StatisticIssue[];
  gaps?: string[];
};
export const SOURCE_STATISTICS_MARKER: string = '[[source_statistics]]';
const definitions: Array<{ kind: StatisticKind; request: RegExp; field: RegExp; label: string }> = [
  {
    kind: 'YOY',
    request: /同比|year.over.year|\byoy\b/i,
    field: /^(?:yoy|同比|同比变化)$/i,
    label: '同比变化',
  },
  {
    kind: 'MOM',
    request: /环比|month.over.month|\bmom\b/i,
    field: /^(?:mom|环比|环比变化)$/i,
    label: '环比变化',
  },
  {
    kind: 'MEAN',
    request: /平均|均值|\b(?:mean|average)\b/i,
    field: /^(?:mean|avg|average|均值|平均值|平均浓度)$/i,
    label: '均值',
  },
  { kind: 'VARIANCE', request: /方差|\bvariance\b/i, field: /^(?:variance|方差)$/i, label: '方差' },
  {
    kind: 'STDDEV',
    request: /标准差|\b(?:stddev|standard deviation)\b/i,
    field: /^(?:stddev|standardDeviation|标准差)$/i,
    label: '标准差',
  },
  {
    kind: 'RATIO',
    request: /比值|占比|比例|\bratio\b/i,
    field: /^(?:ratio|比值|占比|比例)$/i,
    label: '比值或占比',
  },
  {
    kind: 'DIFFERENCE',
    request: /差值|峰谷差|\bdifference\b/i,
    field: /^(?:difference|差值|峰谷差)$/i,
    label: '差值',
  },
  {
    kind: 'SUM',
    request: /总和|合计|求和|\bsum\b/i,
    field: /^(?:sum|total|总和|合计)$/i,
    label: '合计',
  },
  { kind: 'MEDIAN', request: /中位数|\bmedian\b/i, field: /^(?:median|中位数)$/i, label: '中位数' },
  {
    kind: 'EXTREMA',
    request: /峰值|谷值|最高值|最低值|\b(?:peak|trough|maximum|minimum)\b/i,
    field: /^(?:peak|trough|maximum|minimum|max|min|峰值|谷值|最高值|最低值)$/i,
    label: '峰谷结果',
  },
];
const normalize = (value: string): string =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_-]/g, '');
const object = (value: ResultJson | undefined): ResultObject | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
const numeric = (value: ResultJson | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const plain = (value: string, limit = 160): string =>
  value.replace(/[|`<>\r\n]/g, ' ').slice(0, limit);
const stringValue = (value: ResultJson | undefined): string | undefined =>
  typeof value === 'string' ? value : undefined;
function mentionsMetric(query: string, metric: string): boolean {
  const escaped = normalize(metric).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i').test(
    query.normalize('NFKC').toLowerCase().replace(/[_-]/g, ''),
  );
}
export function requestedStatistics(query: string): StatisticKind[] {
  const diurnal = requestsDiurnalAverage(query);
  const clauses = query
    .split(/[，,。；;\n]/)
    // A declared radar baseline belongs to the fixed receipt-based data.radar
    // calculation. Independent statistical requests keep the source-only gate.
    .filter(
      (clause) =>
        !(
          requestsRadarOnly(query) &&
          /基准|参考组成|归一化|标准化|baseline|normali[sz]/i.test(clause) &&
          !/同比|环比|方差|标准差|中位数|峰值|谷值|总和|合计|percentile|variance|stddev|median|\byoy\b|\bmom\b/i.test(
            clause,
          )
        ),
    )
    .filter((clause) => !/^(?:不要|无需|不计算|不做|do not|without)\s*/i.test(clause.trim()))
    .filter(
      (clause) =>
        !/(?:含义|定义|限值|标准|什么是|什么意思|如何计算|怎么算)/.test(clause) ||
        /(?:计算|求|查询|获取|返回|绘制).{0,30}(?:平均|均值|方差|比值|标准差|日变化)/.test(clause),
    );
  const requested = [
    ...(diurnal ? ['DIURNAL_MEAN' as const] : []),
    ...definitions.flatMap((d) =>
      !(d.kind === 'MEAN' && diurnal) && clauses.some((c) => d.request.test(c)) ? [d.kind] : [],
    ),
  ];
  if (
    !requested.length &&
    clauses.some((clause) =>
      /计算|运算|换算|协方差|变异系数|相关系数|百分位|同比|环比|calculate|covariance|percentile/i.test(
        clause,
      ),
    )
  )
    requested.push('OTHER');
  return requested;
}
export function statisticLabel(kind: StatisticKind): string {
  if (kind === 'OTHER') return '所需派生统计';
  return kind === 'DIURNAL_MEAN'
    ? '按同一时次跨日期平均的日变化统计'
    : definitions.find((d) => d.kind === kind)!.label;
}

/** Only explicit numeric result fields or declared aggregation results establish statistics, never tool names or prose. */
export function upstreamStatistics(result: CallToolResult, query: string): UpstreamStatistics {
  const requested = requestedStatistics(query);
  const evidence: UpstreamStatistics = {
    requested,
    confirmed: [],
    facts: [],
    charts: [],
    provenance: [],
    requestedMetrics: [],
  };
  if (!requested.length) return evidence;
  const extracted = extractStatistics(result);
  if (extracted.issues.includes('BUSINESS_FAILED') || extracted.issues.includes('EMPTY')) {
    evidence.issues = extracted.issues;
    return evidence;
  }
  const containers = statisticContainers(result);
  const confirmed = new Set<StatisticKind>();
  const seen = new Set<string>();
  const payloads = new Set<string>();
  for (const { value: source, origin } of containers.containers) {
    const identity = JSON.stringify(source);
    if (payloads.has(identity)) continue;
    payloads.add(identity);
    const root = object(source);
    const rows = resultRecords(source)?.rows ?? (root ? [root] : []);
    const selectedRows = new Set<object>(rows);
    const rowPaths = new WeakMap<object, string>();
    const locate = (value: ResultJson, path: string, depth = 0): void => {
      if (!value || typeof value !== 'object' || depth > 64) return;
      if (selectedRows.has(value)) rowPaths.set(value, path);
      for (const [key, child] of Object.entries(value))
        locate(
          child,
          Array.isArray(value) ? `${path}[${key}]` : `${path}[${JSON.stringify(key)}]`,
          depth + 1,
        );
    };
    locate(source, '$');
    const fieldOrigin = (row: ResultObject, key: string): StatisticOrigin => ({
      ...origin,
      path: `${rowPaths.get(row) ?? '$'}[${JSON.stringify(key)}]`,
    });
    const metadata = object(root?.metadata);
    const aggregation = object(metadata?.aggregation);
    const operation =
      stringValue(aggregation?.operation) ?? stringValue(metadata?.aggregation) ?? '';
    const dimensions = aggregation?.groupBy ?? metadata?.groupBy;
    const groups = Array.isArray(dimensions) ? dimensions : [dimensions];
    const hourGrouping =
      groups.some(
        (v) => typeof v === 'string' && /^(?:hourOfDay|hour_of_day|时次|小时)$/i.test(v),
      ) &&
      !groups.some(
        (v) =>
          typeof v === 'string' && /date|day|timestamp|日期|天/i.test(v.replace(/hourOfDay/gi, '')),
      );
    const mean = /^(?:mean|average|avg|均值|平均)$/i.test(operation);
    const metrics = Array.isArray(metadata?.metricFields)
      ? metadata.metricFields.filter((v): v is string => typeof v === 'string')
      : [];
    const selected = metrics.filter((field) => mentionsMetric(query, field));
    const metricFields = selected;
    evidence.requestedMetrics.push(...selected.map(normalize));
    if (metadata) {
      const provenance = Object.fromEntries(
        Object.entries(metadata).filter(([key]) =>
          /^(?:aggregation|groupBy|timeZone|timezone|units|sourceRange|requestedRange|sampleCount|missingCount|coverage|period|timeBasis)$/i.test(
            key,
          ),
        ),
      );
      if (Object.keys(provenance).length)
        evidence.provenance.push(JSON.stringify(provenance).slice(0, 4000));
    }
    const hourField =
      stringValue(aggregation?.hourField) ?? stringValue(metadata?.hourField) ?? 'hour';
    if (
      requested.includes('DIURNAL_MEAN') &&
      mean &&
      hourGrouping &&
      metricFields.length &&
      rows.length > 0 &&
      rows.length <= 24
    ) {
      const hours = rows.map((row) => row[hourField]);
      const unique = new Set(hours);
      if (
        unique.size === hours.length &&
        hours.every((h) => typeof h === 'number' && Number.isInteger(h) && h >= 0 && h < 24)
      ) {
        for (const metric of metricFields) {
          if (
            !rows.every((row) => row[metric] === null || numeric(row[metric])) ||
            !rows.some((row) => numeric(row[metric]))
          )
            continue;
          confirmed.add('DIURNAL_MEAN');
          const values = new Map(rows.map((row) => [row[hourField] as number, row]));
          for (const [hour, row] of values)
            evidence.facts.push({
              kind: 'DIURNAL_MEAN',
              label: metric,
              metric: normalize(metric),
              context: `${String(hour).padStart(2, '0')}:00${numeric(row.sampleCount) ? ` · 样本数: ${row.sampleCount}` : ''}`,
              value: row[metric] === null ? '缺测（上游返回）' : String(row[metric]),
              origin: fieldOrigin(row, metric),
            });
          const units = object(metadata?.units);
          const chart = RateChartSchema.safeParse({
            type: 'line',
            title: `${metric} 平均日变化`,
            xAxis: {
              name: '时次',
              data: Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`),
            },
            yAxis: {
              name: metric,
              unit: typeof units?.[metric] === 'string' ? units[metric] : undefined,
            },
            series: [
              {
                name: metric,
                data: Array.from(
                  { length: 24 },
                  (_, hour) => (values.get(hour)?.[metric] as number | null | undefined) ?? null,
                ),
              },
            ],
          });
          if (chart.success && requestsHourlyCharts(query)) evidence.charts.push(chart.data);
        }
      }
    }
    for (const row of rows) {
      const context = Object.entries(row)
        .filter(
          ([key, value]) =>
            /^(?:time|date|hour|peakHour|peakTime|troughHour|troughTime|maximumHour|maximumTime|minimumHour|minimumTime|period|station|site|city|metric|sampleCount|missingCount|unit|时间|时次|指标|有效样本数|缺测数)$/i.test(
              key,
            ) &&
            (typeof value === 'string' || typeof value === 'number'),
        )
        .map(([key, value]) => `${plain(key)}: ${plain(String(value))}`)
        .join(' · ');
      for (const [key, value] of Object.entries(row)) {
        if (!numeric(value)) continue;
        const kind = definitions.find(
          (d) =>
            d.kind !== 'YOY' &&
            d.kind !== 'MOM' &&
            requested.includes(d.kind) &&
            (d.field.test(key) || key.split(/[_\s]/).some((part) => d.field.test(part))),
        )?.kind;
        const declared = definitions.find(
          (d) =>
            requested.includes(d.kind) &&
            d.kind !== 'EXTREMA' &&
            d.field.test(operation) &&
            metricFields.includes(key),
        )?.kind;
        const statistic = kind ?? declared;
        if (!statistic) continue;
        const definition = definitions.find((d) => d.kind === statistic)!;
        const metric = key
          .split(/[_\s]/)
          .filter((part) => !definition.field.test(part))
          .join('');
        const contextMetric = stringValue(row.metric) ?? stringValue(row['指标']);
        if (metric && !mentionsMetric(query, metric)) continue;
        if (contextMetric && !mentionsMetric(query, contextMetric)) continue;
        if (metrics.length && !metricFields.length) continue;
        const identity = JSON.stringify([statistic, key, context, value]);
        if (seen.has(identity)) continue;
        seen.add(identity);
        const temporalExtremum =
          statistic === 'EXTREMA' && /时段|时刻|几点|小时|hour|time/i.test(query);
        const sourceClock = Object.entries(row).some(
          ([field, value]) =>
            /^(?:peak|trough|maximum|minimum|max|min)(?:Hour|Time)$/i.test(field) &&
            (numeric(value) ||
              (typeof value === 'string' && /^\d{2}:\d{2}|^\d{4}-\d{2}-\d{2}[ T]/.test(value))),
        );
        if ((metric || contextMetric || metricFields.length) && (!temporalExtremum || sourceClock))
          confirmed.add(statistic);
        evidence.facts.push({
          kind: statistic,
          label: plain(key),
          metric: normalize(contextMetric ?? metric),
          value: String(value),
          origin: fieldOrigin(row, key),
          ...(context ? { context } : {}),
        });
      }
    }
  }
  const requestedMetrics = queryStatisticMetrics(query);
  const compatible = extracted.facts.filter(
    (fact) =>
      requested.includes(fact.kind) &&
      (!requestedMetrics.length || requestedMetrics.includes(fact.metric ?? '')),
  );
  const factKey = (fact: SourceStatistic) =>
    JSON.stringify([
      fact.kind,
      statisticMetric(fact.metric ?? ''),
      fact.label,
      contextIdentity(fact.context),
    ]);
  const compatibleKeys = new Set(compatible.map(factKey));
  evidence.facts = evidence.facts.filter((fact) => !compatibleKeys.has(factKey(fact)));
  evidence.facts.push(...compatible);
  for (const metric of requestedMetrics)
    if (!evidence.requestedMetrics.some((existing) => statisticMetric(existing) === metric))
      evidence.requestedMetrics.push(metric);
  evidence.issues = extracted.issues;
  evidence.gaps = extracted.gaps;
  for (const fact of compatible) {
    if (!fact.conflict && (fact.role === 'CHANGE' || fact.role === 'STATISTIC'))
      confirmed.add(fact.kind);
  }
  evidence.confirmed = [...confirmed];
  return evidence;
}

/** Detect contradictory evidence across text blocks AND independent calls without merging scopes. */
function statisticsFacts(results: UpstreamStatistics[]): SourceStatistic[] {
  const facts = results.flatMap((result) => result.facts.map((fact) => ({ ...fact })));
  const groups = new Map<string, SourceStatistic[]>();
  for (const fact of facts) {
    const key = JSON.stringify([
      statisticMetric(fact.metric ?? ''),
      fact.kind,
      ['YOY', 'MOM'].includes(fact.kind) ? fact.role : fact.label,
      contextIdentity(fact.context),
    ]);
    const group = groups.get(key) ?? [];
    group.push(fact);
    groups.set(key, group);
  }
  for (const group of groups.values())
    if (new Set(group.map((fact) => valueIdentity(fact.value))).size > 1)
      for (const fact of group) fact.conflict = true;
  const conflictedComparisons = new Set(
    facts
      .filter((fact) => fact.conflict && ['YOY', 'MOM'].includes(fact.kind))
      .map((fact) =>
        JSON.stringify([
          statisticMetric(fact.metric ?? ''),
          fact.kind,
          contextIdentity(fact.context),
        ]),
      ),
  );
  for (const fact of facts)
    if (
      fact.role === 'CHANGE' &&
      conflictedComparisons.has(
        JSON.stringify([
          statisticMetric(fact.metric ?? ''),
          fact.kind,
          contextIdentity(fact.context),
        ]),
      )
    )
      fact.conflict = true;
  return facts;
}

export function missingStatistics(results: UpstreamStatistics[], query = ''): StatisticKind[] {
  const confirmed = new Set(results.flatMap((r) => r.confirmed));
  const metrics = [...new Set(results.flatMap((r) => r.requestedMetrics))];
  const facts = statisticsFacts(results);
  return [
    ...new Set([...requestedStatistics(query), ...results.flatMap((r) => r.requested)]),
  ].filter(
    (kind) =>
      !confirmed.has(kind) ||
      facts.some((fact) => fact.kind === kind && fact.conflict) ||
      (['DIURNAL_MEAN', 'MEAN', 'VARIANCE', 'STDDEV', 'MEDIAN', 'YOY', 'MOM'].includes(kind) &&
        metrics.some(
          (metric) =>
            !facts.some(
              (fact) =>
                fact.kind === kind &&
                !fact.conflict &&
                statisticMetric(fact.metric ?? '') === statisticMetric(metric) &&
                (!['YOY', 'MOM'].includes(kind) || fact.role === 'CHANGE'),
            ),
        )),
  );
}
export function statisticsFailureCode(results: UpstreamStatistics[]): string {
  if (!results.length) return 'STATISTICS_NOT_QUERIED';
  const issues = results.flatMap((result) => result.issues ?? []);
  if (issues.includes('BUSINESS_FAILED')) return 'UPSTREAM_BUSINESS_FAILED';
  if (issues.includes('EMPTY') && !results.some((result) => result.facts.length))
    return 'UPSTREAM_STATISTICS_EMPTY';
  if (issues.includes('CONFLICT') || statisticsFacts(results).some((fact) => fact.conflict))
    return 'STATISTICS_EVIDENCE_CONFLICT';
  if (issues.includes('PARSE_FAILED') || issues.includes('FORMAT_UNSUPPORTED'))
    return 'STATISTICS_FORMAT_UNCONFIRMED';
  if (issues.includes('SEMANTICS_UNCONFIRMED')) return 'STATISTICS_SEMANTICS_UNCONFIRMED';
  if (results.some((result) => result.facts.length)) return 'STATISTICS_PARTIAL';
  return 'UPSTREAM_STATISTICS_MISSING';
}
export function statisticsNotice(
  missing: StatisticKind[],
  hasSource = true,
  results: UpstreamStatistics[] = [],
): string {
  const code = statisticsFailureCode(results);
  if (code === 'STATISTICS_NOT_QUERIED' && !hasSource)
    return '暂未取得本次统计结果，请确认查询范围和所需指标。';
  if (code === 'STATISTICS_FORMAT_UNCONFIRMED')
    return `部分结果暂时无法完整整理，${missing.map(statisticLabel).join('、')}尚待确认。已确认的内容已保留，您可以先查看。`;
  if (code === 'STATISTICS_EVIDENCE_CONFLICT')
    return `${missing.map(statisticLabel).join('、')}存在不一致的数据，暂未作结论；其他已确认结果仍可查看。`;
  if (code === 'STATISTICS_SEMANTICS_UNCONFIRMED')
    return `已取得相关数据，但${missing.map(statisticLabel).join('、')}的指标或统计口径尚待确认。已确认的结果仍可查看。`;
  if (code === 'STATISTICS_PARTIAL')
    return `已为您展示可确认的统计结果，${missing.map(statisticLabel).join('、')}仍有部分信息待补充。`;
  if (code === 'UPSTREAM_BUSINESS_FAILED')
    return `本次统计查询暂未成功，尚无法提供${missing.map(statisticLabel).join('、')}。已取得的有效结果已保留，您可以稍后重试。`;
  if (code === 'UPSTREAM_STATISTICS_EMPTY')
    return `本次查询范围内暂无${missing.map(statisticLabel).join('、')}结果，您可以调整时间或范围后再试。`;
  return `目前还缺少${missing.map(statisticLabel).join('、')}结果，暂无法完成这部分分析。${hasSource ? '已取得的明细仍可查看。' : '您可以补充查询范围或稍后再试。'}`;
}

function statisticsDetails(results: UpstreamStatistics[]): string[] {
  const details: string[] = [];
  for (const raw of new Set(results.flatMap((result) => result.provenance))) {
    try {
      const metadata = object(JSON.parse(raw) as ResultJson);
      if (!metadata) continue;
      const range = object(metadata.sourceRange) ?? object(metadata.requestedRange);
      const parts = [
        typeof metadata.period === 'string' ? `统计时段：${metadata.period}` : '',
        range && typeof range.start === 'string' && typeof range.end === 'string'
          ? `${metadata.sourceRange ? '数据时段' : '查询时段'}：${range.start} — ${range.end}`
          : '',
        typeof (metadata.timeZone ?? metadata.timezone) === 'string'
          ? `时区：${metadata.timeZone ?? metadata.timezone}`
          : '',
      ];
      const units = object(metadata.units);
      if (units)
        parts.push(
          Object.entries(units)
            .flatMap(([metric, unit]) => (typeof unit === 'string' ? [`${metric}：${unit}`] : []))
            .join('；'),
        );
      const detail = parts
        .filter(Boolean)
        .map((part) => plain(part, 4000))
        .join(' · ');
      if (detail) details.push(`> ${detail}`);
    } catch {
      // Raw provenance remains in the diagnostic evidence, not customer-facing JSON.
    }
  }
  return details;
}
export function renderSourceStatistics(results: UpstreamStatistics[]): string {
  const facts = [
    ...new Map(
      statisticsFacts(results)
        .filter((fact) => !fact.conflict)
        .map((fact) => [
          JSON.stringify([fact.kind, fact.metric, fact.role, fact.context, fact.value]),
          fact,
        ]),
    ).values(),
  ];
  const charts = results.flatMap((r) => r.charts);
  if (!facts.length) return '';
  const comparisons = new Map<
    string,
    {
      kind: StatisticKind;
      label: string;
      context?: string;
      values: Partial<Record<NonNullable<SourceStatistic['role']>, string>>;
    }
  >();
  const scalarFacts = facts.filter((fact) => {
    if (!['YOY', 'MOM'].includes(fact.kind) || !fact.role) return true;
    const key = JSON.stringify([fact.kind, fact.metric, fact.context]);
    const row = comparisons.get(key) ?? {
      kind: fact.kind,
      label: fact.label.split(' · ')[0],
      context: fact.context,
      values: {},
    };
    row.values[fact.role] = fact.value;
    comparisons.set(key, row);
    return false;
  });
  const comparisonTables = (['YOY', 'MOM'] as const).flatMap((kind) => {
    const rows = [...comparisons.values()].filter((row) => row.kind === kind);
    if (!rows.length) return [];
    const hasContext = rows.some((row) => Boolean(row.context));
    return [
      [
        `| 指标 | 本期 | ${kind === 'YOY' ? '上年同期' : '上期'} | ${kind === 'YOY' ? '同比变化' : '环比变化'} |${hasContext ? ' 统计范围 |' : ''}`,
        `| --- | --- | --- | --- |${hasContext ? ' --- |' : ''}`,
        ...rows.map(
          (row) =>
            `| ${plain(row.label)} | ${plain(row.values.CURRENT ?? '—')} | ${plain(row.values.COMPARISON ?? '—')} | ${plain(row.values.CHANGE ?? '—')} |${hasContext ? ` ${plain(row.context ?? '—')} |` : ''}`,
        ),
      ].join('\n'),
    ];
  });
  const hasScalarContext = scalarFacts.some((fact) => Boolean(fact.context));
  return [
    comparisonTables.length ? '### 数据对比' : '### 统计结果',
    ...charts.map((chart) => `\`\`\`ratechart\n${JSON.stringify(chart)}\n\`\`\``),
    ...comparisonTables,
    ...(scalarFacts.length
      ? [
          [
            `| 指标 |${hasScalarContext ? ' 统计范围 |' : ''} 数值 |`,
            `| --- |${hasScalarContext ? ' --- |' : ''} --- |`,
            ...scalarFacts.map(
              (fact) =>
                `| ${plain(fact.label)} |${hasScalarContext ? ` ${plain(fact.context ?? '—')} |` : ''} ${plain(fact.value, 500)} |`,
            ),
          ].join('\n'),
        ]
      : []),
    ...statisticsDetails(results),
  ].join('\n\n');
}

function statisticHeading(text: string): string {
  return text.replace(
    /^(\s*#{1,6}\s+)(?:[一二三四五六七八九十百]+[、．.]|\d+[、．.)]|[（(](?:[一二三四五六七八九十百]+|\d+)[）)])\s*/,
    '$1',
  );
}

export function statisticReferences(
  results: UpstreamStatistics[],
): Array<{ token: string; fact: SourceStatistic }> {
  return [
    ...new Map(
      statisticsFacts(results)
        .filter((fact) => !fact.conflict)
        .map((fact) => {
          const identity = createHash('sha256')
            .update(JSON.stringify(fact))
            .digest('hex')
            .slice(0, 16);
          const token = `[[stat:${identity}]]`;
          return [token, { token, fact }] as const;
        }),
    ).values(),
  ];
}

function referenceText(fact: SourceStatistic): string {
  return `**${plain(fact.value, 500).replace(/([\\[\]*_])/g, '\\$1')}**`;
}

/** The source owns numeric presentation; suppressed model supplements are not transport failures. */
export function statisticsNarrative(
  text: string,
  results: UpstreamStatistics[] = [],
): {
  text: string;
  rejected: boolean;
  rejectedUnits: number;
  removedBlocks: number;
  resolvedReferences: number;
  rejectedReferences: number;
} {
  const canonical = renderSourceStatistics(results);
  const modelText = canonical ? text.replaceAll(canonical, '') : text;
  let rejected = modelText !== text;
  let rejectedUnits = 0;
  let removedBlocks = 0;
  let resolvedReferences = 0;
  let rejectedReferences = 0;
  const references = new Map(statisticReferences(results).map(({ token, fact }) => [token, fact]));
  const kept = markdownBlocks(modelText).flatMap((sourceBlock) => {
    const emphasizedTitle =
      sourceBlock.type === 'prose' ? /^(\*\*|__)([^\r\n]+)\1$/.exec(sourceBlock.text.trim()) : null;
    const block = emphasizedTitle
      ? { ...sourceBlock, type: 'heading' as const, text: `### ${emphasizedTitle[2]}` }
      : sourceBlock;
    if (block.type !== 'prose' && block.type !== 'heading') {
      removedBlocks++;
      rejected = true;
      return [];
    }
    const units =
      block.type === 'heading'
        ? [statisticHeading(block.text)]
        : block.text
            // Keep the relative date and drop its redundant numeric annotation.
            .replace(
              /^((?:截至|截止到?)?(?:今日|今天|昨日|昨天))\s*[（(]\d{4}-\d{2}-\d{2}[）)]/,
              '$1',
            )
            .split(/(?<=[。！？!?])|(?<=\n)(?=\s*(?:[-*+]\s+|\d+[.)、]\s+))/);
    const retained: string[] = [];
    for (const unit of units) {
      if (!unit.trim()) {
        retained.push(unit);
        continue;
      }
      let invalidReferences = 0;
      let referenceCount = 0;
      const withoutReferences = unit.replace(/\[\[stat:[^\]\r\n]{1,128}\]\]/gi, (token) => {
        if (references.has(token)) referenceCount++;
        else invalidReferences++;
        return '';
      });
      if (withoutReferences.toLowerCase().includes('[[stat:')) invalidReferences++;
      const detachedReference = referenceCount > 0 && !/\p{L}/u.test(withoutReferences);
      const content = withoutReferences
        .normalize('NFKC')
        .replace(/[*_`]/g, '')
        .replace(/^\s*#{1,6}\s*/gm, '')
        .replace(/^[一二三四五六七八九十]+[、.．]\s*/, '')
        .replace(/\b(?:NO2|SO2|O3|PM2\.5|PM10|CO2)\b/gi, '')
        .replace(/(?:μg|mg)\/m[³3]/g, '')
        .replace(/\[\d+\]/g, '')
        .replace(/^\s*(?:[-*+]\s+)?\d+[.)、]\s*/gm, '');
      const numericClaim =
        /\d|[零一二三四五六七八九十百千万亿两]+点[零一二三四五六七八九]+(?=[，,。；;！？!?、\s]|$)|百分之[零一二三四五六七八九十百千万亿两]+|[零一二三四五六七八九十百千万亿两]+(?:倍|成)(?=[，,。；;！？!?、\s]|$)/.test(
          content,
        );
      const limitation =
        /^(?:\s|[-*>])*\s*(?:无法确认|尚不能|不能确定|不代表|若|如果|假如|一般而言|一般来说|是否)/.test(
          content,
        ) && !/(?:本次|本月|实际|该曲线|本曲线|数据).{0,12}(?:呈|显示|具有|出现)/.test(content);
      const unreferencedStatistic =
        !referenceCount &&
        !limitation &&
        /最高|最低|峰值|谷值|呈.{0,3}双峰|均值.{0,8}(?:为|是|等于)|方差.{0,8}(?:为|是|等于)|比值.{0,8}(?:为|是|等于)|(?:mean|variance|ratio)\s+(?:is|equals)|maximum|minimum|peak|trough/i.test(
          content,
        );
      if (
        numericClaim ||
        invalidReferences ||
        detachedReference ||
        unreferencedStatistic ||
        /`{3}|~{3}/.test(unit)
      ) {
        rejected = true;
        rejectedUnits++;
        rejectedReferences += invalidReferences;
        continue;
      }
      resolvedReferences += referenceCount;
      retained.push(
        unit.replace(/\[\[stat:[^\]\r\n]{1,128}\]\]/g, (token) =>
          referenceText(references.get(token)!),
        ),
      );
    }
    const retainedText = retained.join('').trim();
    return retainedText ? [{ ...block, text: retainedText }] : [];
  });
  const visible: string[] = [];
  const headings: typeof kept = [];
  for (const block of kept) {
    if (block.type === 'heading') {
      const level = block.text.match(/^\s*#+/)?.[0].trim().length ?? 1;
      while (
        headings.length &&
        (headings
          .at(-1)!
          .text.match(/^\s*#+/)?.[0]
          .trim().length ?? 1) >= level
      )
        headings.pop();
      headings.push({
        ...block,
        text: statisticHeading(block.text),
      });
      continue;
    }
    visible.push(...headings.map((heading) => heading.text), block.text);
    headings.length = 0;
  }
  return {
    text: visible.join('\n\n'),
    rejected,
    rejectedUnits,
    removedBlocks,
    resolvedReferences,
    rejectedReferences,
  };
}
