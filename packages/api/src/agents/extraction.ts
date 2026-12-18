import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ResultJson, ResultObject } from './normalization';
import type { SourceStatistic, StatisticKind } from './statistics';
import { MAX_RESULT_JSON_BYTES, parseResultJson, decimalIdentity } from './normalization';
import { businessToolOutcome, toolResultRecordCount } from './outcome';

export type StatisticOrigin = {
  method:
    | 'STRUCTURED'
    | 'JSON'
    | 'EMBEDDED_JSON'
    | 'JSON_FENCE'
    | 'MARKDOWN_LIST'
    | 'MARKDOWN_TABLE';
  block: number;
  path?: string;
  offset?: number;
  toolCallId?: string;
};
export type StatisticIssue =
  | 'FORMAT_UNSUPPORTED'
  | 'PARSE_FAILED'
  | 'CONFLICT'
  | 'SEMANTICS_UNCONFIRMED'
  | 'BUSINESS_FAILED'
  | 'EMPTY';
export type ExtractedStatistics = {
  facts: SourceStatistic[];
  issues: StatisticIssue[];
  gaps: string[];
};
type Container = { value: ResultObject | ResultJson[]; source: string; origin: StatisticOrigin };
const aliases: Array<[string, RegExp]> = [
  ['PM2.5', /^(?:pm2[.]?5|细颗粒物)$/i],
  ['PM10', /^(?:pm10|可吸入颗粒物)$/i],
  ['SO2', /^(?:so2|二氧化硫)$/i],
  ['NO2', /^(?:no2|二氧化氮)$/i],
  ['O3', /^(?:o3|臭氧)$/i],
  ['CO', /^(?:co|一氧化碳)$/i],
  ['COMPOSITE_INDEX', /^(?:ati|综合指数|综合污染指数)$/i],
  ['GOOD_RATE', /^(?:rate|优良率(?:rate)?)$/i],
];
export const cleanStatisticText = (value: string): string =>
  value
    .replace(/<\/?(?:sub|sup)>/gi, '')
    .normalize('NFKC')
    .replace(/[*`]/g, '')
    .trim();
export function statisticMetric(value: string): string {
  const text = cleanStatisticText(value).replace(/\s|浓度|浓度值|本期|均值|平均值/g, '');
  return aliases.find(([, pattern]) => pattern.test(text))?.[0] ?? text.toLowerCase();
}
export function queryStatisticMetrics(query: string): string[] {
  const text = cleanStatisticText(query);
  const matches =
    text.match(
      /PM2[.]?5|PM10|SO2|NO2|O3|\bCO\b|优良率|综合(?:污染)?指数|细颗粒物|二氧化硫|二氧化氮|臭氧|一氧化碳/gi,
    ) ?? [];
  return [...new Set(matches.map(statisticMetric))];
}

/** Candidate extraction is separate from the strict JSON parser and never repairs invalid JSON. */
export function statisticContainers(result: CallToolResult): {
  containers: Container[];
  issues: StatisticIssue[];
} {
  const containers: Container[] = [];
  const issues: StatisticIssue[] = [];
  const texts = result.content.flatMap((part, block) =>
    part.type === 'text' ? [{ text: part.text, block }] : [],
  );
  const total = texts.reduce((size, part) => size + Buffer.byteLength(part.text), 0);
  if (total > MAX_RESULT_JSON_BYTES) return { containers, issues: ['PARSE_FAILED'] };
  if (result.structuredContent) {
    const source = JSON.stringify(result.structuredContent);
    const value = parseResultJson(source);
    if (value)
      containers.push({ value, source, origin: { method: 'STRUCTURED', block: -1, path: '$' } });
    else issues.push('PARSE_FAILED');
  }
  for (const { text, block } of texts) {
    const direct = parseResultJson(text);
    if (direct) {
      containers.push({
        value: direct,
        source: text,
        origin: { method: 'JSON', block, path: '$', offset: 0 },
      });
      continue;
    }
    const fences = [...text.matchAll(/```json[ \t]*\r?\n([\s\S]*?)```/gi)].slice(0, 16);
    for (const match of fences) {
      const prefix = text.slice(0, match.index).split('\n').slice(-3).join('\n');
      if (/(?:示例|example|sample|字段说明|接口说明|schema)\s*[:：]?\s*$/i.test(prefix.trim()))
        continue;
      const value = parseResultJson(match[1]);
      if (value)
        containers.push({
          value,
          source: match[1],
          origin: {
            method: 'JSON_FENCE',
            block,
            path: '$',
            offset: (match.index ?? 0) + match[0].indexOf(match[1]),
          },
        });
      else issues.push('PARSE_FAILED');
    }
    if (fences.length) continue;
    let candidates = 0,
      consumedUntil = 0;
    const starts = text.matchAll(/(?:^|\n)[ \t]*([{[])/g);
    for (const match of starts) {
      if (++candidates > 16) break;
      const start = (match.index ?? 0) + match[0].lastIndexOf(match[1]);
      if (start < consumedUntil) continue;
      const prefix = text.slice(0, start).split('\n').slice(-3).join('\n');
      if (/(?:示例|example|sample|字段说明|接口说明|schema)\s*[:：]?\s*$/i.test(prefix.trim()))
        continue;
      let depth = 0,
        quoted = false,
        escaped = false,
        end = start;
      for (; end < text.length; end++) {
        const char = text[end];
        if (quoted) {
          if (escaped) escaped = false;
          else if (char === '\\') escaped = true;
          else if (char === '"') quoted = false;
        } else if (char === '"') quoted = true;
        else if (char === '[' || char === '{') depth++;
        else if ((char === ']' || char === '}') && --depth === 0) {
          end++;
          break;
        }
        if (depth > 64) break;
      }
      consumedUntil = end;
      const source = text.slice(start, end);
      const value = parseResultJson(source);
      if (value)
        containers.push({
          value,
          source,
          origin: { method: 'EMBEDDED_JSON', block, path: '$', offset: start },
        });
      else issues.push('PARSE_FAILED');
    }
    if (/^\s*[{[]/.test(text) && !containers.some((item) => item.origin.block === block))
      issues.push('PARSE_FAILED');
  }
  return { containers, issues: [...new Set(issues)] };
}

function scalar(value: ResultJson | undefined): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return;
  const text = value.trim();
  return /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?(?:\s*[%％]|\s+(?:μg|µg|ug|mg|g)\s*\/\s*m[³3]|\s*(?:小时|天|次))?$/.test(
    text,
  )
    ? text
    : undefined;
}

/** Preserve numeric wire lexemes after strict validation, including decimal scale and exponent. */
function jsonLexemes(source: string, selectedPaths: Set<string>): Map<string, string> {
  const values = new Map<string, string>();
  const tokenizer =
    /\s*("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}[\]:,])/gy;
  let token = tokenizer.exec(source)?.[1];
  const take = () => {
    const current = token;
    token = tokenizer.exec(source)?.[1];
    return current;
  };
  const read = (path: string): void => {
    const current = take();
    if (current === '{') {
      while (token !== '}') {
        const key = JSON.parse(take()!) as string;
        take();
        read(`${path}[${JSON.stringify(key)}]`);
        if (token !== ',') break;
        take();
      }
      take();
    } else if (current === '[') {
      let element = 0;
      while (token !== ']') {
        read(`${path}[${element++}]`);
        if (token !== ',') break;
        take();
      }
      take();
    } else if (selectedPaths.has(path) && current?.startsWith('"'))
      values.set(path, JSON.parse(current) as string);
    else if (selectedPaths.has(path) && current && /^-?\d/.test(current)) values.set(path, current);
  };
  read('$');
  return values;
}
const contextField =
  /^(?:city|region|station|site|period|time|date|start|end|unit|城市|地区|站点|时段|统计期|时间|单位)$/i;
const keyContext = (row: ResultObject): string =>
  Object.entries(row)
    .flatMap(([key, value]) =>
      contextField.test(key) && (typeof value === 'string' || typeof value === 'number')
        ? [`${key}: ${value}`]
        : [],
    )
    .join(' · ');
function contextKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^(?:city|region|城市|地区)$/, 'region')
    .replace(/^(?:station|site|站点)$/, 'station')
    .replace(/^(?:period|统计期|时段)$/, 'period')
    .replace(/^(?:unit|单位)$/, 'unit');
}
export function contextIdentity(value = ''): string {
  return value
    .split(' · ')
    .map((part) => {
      const pair = part.match(/^([^:：]+)[:：]\s*(.*)$/);
      return pair ? `${contextKey(pair[1])}:${pair[2]}` : part;
    })
    .filter((part) => !/^(?:metric|指标):/.test(part))
    .sort()
    .join(' · ');
}
const statisticFields: Array<[StatisticKind, RegExp]> = [
  ['MEAN', /(?:^|[_\s])(?:mean|avg|average|均值|平均值)(?:$|[_\s])/i],
  ['VARIANCE', /(?:^|[_\s])(?:variance|方差)(?:$|[_\s])/i],
  ['STDDEV', /(?:^|[_\s])(?:stddev|标准差)(?:$|[_\s])/i],
];
const usable = (text: string) => !/(?:示例|example|sample|字段说明|接口说明|示意)/i.test(text);
const role = (label: string): 'CURRENT' | 'COMPARISON' | 'CHANGE' | undefined => {
  if (/同比|环比|yoy|mom|(?:rate|change)$/i.test(label) && !/year/i.test(label)) return 'CHANGE';
  if (/上年|去年|同期|上期|比较期|year|previous|prior/i.test(label)) return 'COMPARISON';
  if (/本期|本年|当前|current|value/i.test(label)) return 'CURRENT';
};
const relation = (label: string): 'YOY' | 'MOM' | undefined => {
  if (/同比|上年|去年|year|yoy/i.test(label)) return 'YOY';
  if (/环比|上期|mom|previousperiod/i.test(label)) return 'MOM';
};

export function valueIdentity(value: string): string {
  const match = value.match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(.*)$/);
  return match
    ? `${decimalIdentity(match[1].replace(/^\+/, ''))}${match[2].trim().normalize('NFKC')}`
    : value;
}

function markdownTableCells(line: string): string[] {
  const cells = line.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'));
  if (line.startsWith('|')) cells.shift();
  if (cells.at(-1) === '' && line.endsWith('|')) cells.pop();
  return cells;
}

export function extractStatistics(result: CallToolResult): ExtractedStatistics {
  const parsed = statisticContainers(result);
  const facts: SourceStatistic[] = [];
  const gaps: string[] = [];
  const issues = [...parsed.issues];
  let recognized = parsed.containers.length > 0;
  const outcome = businessToolOutcome(result);
  if (result.isError || outcome.status === 'FAILED')
    return { facts, issues: ['BUSINESS_FAILED'], gaps };
  if (!result.content.length && !result.structuredContent)
    return { facts, issues: ['EMPTY'], gaps };
  const add = (
    metric: string,
    label: string,
    value: ResultJson | undefined,
    kind: StatisticKind,
    origin: StatisticOrigin,
    context: string,
    valueRole: SourceStatistic['role'] = 'STATISTIC',
  ) => {
    const exact = scalar(value);
    if (exact == null || !metric || !usable(label)) return;
    facts.push({
      kind,
      metric: statisticMetric(metric),
      label,
      value: exact,
      context: context || undefined,
      role: valueRole,
      origin,
    });
  };
  const walk = (value: ResultJson, origin: StatisticOrigin, inherited = '', depth = 0): void => {
    if (depth > 64 || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach((item, index) =>
        walk(item, { ...origin, path: `${origin.path}[${index}]` }, inherited, depth + 1),
      );
      return;
    }
    const metadata =
      value.metadata && typeof value.metadata === 'object' && !Array.isArray(value.metadata)
        ? value.metadata
        : {};
    const context = [inherited, keyContext(metadata), keyContext(value)]
      .filter(Boolean)
      .join(' · ');
    const declaredMetric = [value.metric, value['指标']].find(
      (item): item is string => typeof item === 'string',
    );
    for (const [key, item] of Object.entries(value)) {
      const itemOrigin = { ...origin, path: `${origin.path}[${JSON.stringify(key)}]` };
      if (/^(?:examples?|schema|description|说明|示例)$/i.test(key)) continue;
      if (typeof item === 'object' && item) {
        walk(item, itemOrigin, context, depth + 1);
        continue;
      }
      const statistic = statisticFields.find(([, pattern]) => pattern.test(key));
      if (statistic) {
        const metric =
          declaredMetric ?? key.replace(statistic[1], '').replace(/^[_\s]+|[_\s]+$/g, '');
        if (!metric && scalar(item) != null) issues.push('SEMANTICS_UNCONFIRMED');
        if (metric)
          add(
            metric,
            key,
            item,
            statistic[0],
            itemOrigin,
            [context, declaredMetric ? `metric: ${declaredMetric}` : undefined]
              .filter(Boolean)
              .join(' · '),
          );
      }
      const kind = relation(key);
      if (!kind || role(key) !== 'CHANGE') continue;
      const metric =
        declaredMetric ??
        key.replace(
          /(?:同比(?:变化|增幅|变化率)?|环比(?:变化|增幅|变化率)?|[_ -]?(?:yoy|mom)(?:change|rate)?)/gi,
          '',
        );
      if (!metric || (statisticMetric(metric) === statisticMetric(key) && !declaredMetric)) {
        if (scalar(item) != null) issues.push('SEMANTICS_UNCONFIRMED');
        continue;
      }
      add(
        metric,
        `${metric} · ${kind === 'YOY' ? '同比变化' : '环比变化'}`,
        item,
        kind,
        itemOrigin,
        context,
        'CHANGE',
      );
      for (const [field, fieldValue] of Object.entries(value)) {
        const fieldRole = role(field);
        if (fieldRole === 'CHANGE' || (relation(field) && relation(field) !== kind)) continue;
        const base = field.replace(
          /(?:[_ -]?(?:year|previous|prior|current|value)|本期|本年|上年同期|去年同期|上期)/gi,
          '',
        );
        if (
          !(declaredMetric ? fieldRole != null : statisticMetric(base) === statisticMetric(metric))
        )
          continue;
        add(
          metric,
          `${metric} · ${fieldRole === 'COMPARISON' ? '比较期' : '本期'}`,
          fieldValue,
          kind,
          { ...origin, path: `${origin.path}[${JSON.stringify(field)}]` },
          context,
          fieldRole ?? 'CURRENT',
        );
      }
    }
    for (const [key, item] of Object.entries(value)) {
      if (role(key) === 'COMPARISON' && relation(key)) {
        const pairKind = relation(key)!;
        const metric =
          declaredMetric ??
          key.replace(
            /(?:[_ -]?(?:previous|prior)?year|上年同期|去年同期|previousperiod|上期)/gi,
            '',
          );
        const currentField = declaredMetric
          ? ['current', 'value', '本期', '本年'].find((field) => Object.hasOwn(value, field))
          : metric;
        if (metric && currentField && Object.hasOwn(value, currentField)) {
          add(
            metric,
            `${metric} · 本期`,
            value[currentField],
            pairKind,
            { ...origin, path: `${origin.path}[${JSON.stringify(currentField)}]` },
            context,
            'CURRENT',
          );
          add(
            metric,
            `${metric} · 比较期`,
            item,
            pairKind,
            { ...origin, path: `${origin.path}[${JSON.stringify(key)}]` },
            context,
            'COMPARISON',
          );
        }
      }
      if (!/Rate$/i.test(key) || /^(?:rate)$/i.test(key)) continue;
      const metric = key.replace(/Rate$/i, '');
      const previousKey = `${metric}Year`;
      if (!Object.hasOwn(value, previousKey)) continue;
      add(
        metric,
        `${metric} · 同比变化`,
        item,
        'YOY',
        { ...origin, path: `${origin.path}[${JSON.stringify(key)}]` },
        context,
        'CHANGE',
      );
      add(
        metric,
        `${metric} · 本期`,
        value[metric],
        'YOY',
        { ...origin, path: `${origin.path}[${JSON.stringify(metric)}]` },
        context,
        'CURRENT',
      );
      add(
        metric,
        `${metric} · 上年同期`,
        value[previousKey],
        'YOY',
        { ...origin, path: `${origin.path}[${JSON.stringify(previousKey)}]` },
        context,
        'COMPARISON',
      );
    }
    if (Object.hasOwn(value, 'RateYear') && Object.hasOwn(value, 'RRate')) {
      add(
        '优良率',
        '优良率 · 本期',
        value.Rate,
        'YOY',
        { ...origin, path: `${origin.path}["Rate"]` },
        context,
        'CURRENT',
      );
      add(
        '优良率',
        '优良率 · 上年同期',
        value.RateYear,
        'YOY',
        { ...origin, path: `${origin.path}["RateYear"]` },
        context,
        'COMPARISON',
      );
      add(
        '优良率',
        '优良率 · 同比变化',
        value.RRate,
        'YOY',
        { ...origin, path: `${origin.path}["RRate"]` },
        context,
        'CHANGE',
      );
    }
  };
  for (const container of parsed.containers) walk(container.value, container.origin);
  for (let block = 0; block < result.content.length; block++) {
    const part = result.content[block];
    if (part.type !== 'text' || parsed.containers.some((item) => item.origin.block === block))
      continue;
    if (Buffer.byteLength(part.text) > MAX_RESULT_JSON_BYTES) continue;
    let context = '',
      offset = 0,
      headers: string[] = [],
      example = false;
    const contextValues = new Map<string, string>();
    const globalContext = new Map<string, string>();
    const lines = part.text.split('\n');
    for (const [lineIndex, raw] of lines.entries()) {
      const line = cleanStatisticText(raw);
      const lineOffset = offset;
      offset += raw.length + 1;
      if (/^#{1,6}\s/.test(line)) {
        example = !usable(line);
        headers = [];
      }
      if (!usable(line)) example = true;
      if (example) continue;
      if (/^(?:#{1,6}\s*)?(?:地区|城市|站点|统计期|时段|时间|单位)\s*[:：]/.test(line)) {
        headers = [];
        const pair = line.replace(/^#{1,6}\s*/, '').match(/^([^:：]+)[:：]\s*(.*)$/)!;
        const key = contextKey(pair[1]);
        if (
          key === 'region' &&
          contextValues.has('region') &&
          contextValues.get('region') !== `${pair[1]}: ${pair[2]}`
        ) {
          contextValues.clear();
          for (const [field, value] of globalContext) contextValues.set(field, value);
        }
        if (!contextValues.has('region') && key !== 'region')
          globalContext.set(key, `${pair[1]}: ${pair[2]}`);
        contextValues.set(key, `${pair[1]}: ${pair[2]}`);
        context = [...contextValues.values()].join(' · ');
        continue;
      }
      if (line.includes('|')) {
        const cells = markdownTableCells(line);
        const divider = markdownTableCells(cleanStatisticText(lines[lineIndex + 1] ?? ''));
        if (
          cells.length >= 2 &&
          divider.length === cells.length &&
          divider.every((cell) => /^:?-+:?$/.test(cell))
        ) {
          headers = cells.some((cell) => /^(?:指标|metric)$/i.test(cell)) ? cells : [];
          recognized ||= headers.length > 0;
          continue;
        }
        if (headers.length && cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
        if (!headers.length || cells.length !== headers.length) {
          headers = [];
          continue;
        }
        const metricIndex = headers.findIndex((cell) => /^(?:指标|metric)$/i.test(cell));
        const metric = cells[metricIndex];
        const rowContext = [
          context,
          ...headers.flatMap((header, index) =>
            contextField.test(header) ? [`${header}: ${cells[index]}`] : [],
          ),
        ]
          .filter(Boolean)
          .join(' · ');
        const kinds = [...new Set(headers.map(relation).filter((kind) => kind != null))];
        for (let index = 0; index < cells.length; index++) {
          const valueRole = role(headers[index]);
          if (valueRole) {
            for (const kind of kinds) {
              const declaredRelation = relation(headers[index]);
              if (declaredRelation && declaredRelation !== kind) continue;
              // An unlabeled comparison period cannot satisfy two different comparisons.
              if (valueRole !== 'CURRENT' && !declaredRelation && kinds.length !== 1) continue;
              add(
                metric,
                `${metric} · ${headers[index]}`,
                cells[index],
                kind,
                { method: 'MARKDOWN_TABLE', block, offset: lineOffset, path: `column.${index}` },
                rowContext,
                valueRole,
              );
            }
          } else if (/^(?:均值|平均值|mean|average)$/i.test(headers[index]))
            add(
              metric,
              `${metric} · ${headers[index]}`,
              cells[index],
              'MEAN',
              { method: 'MARKDOWN_TABLE', block, offset: lineOffset, path: `column.${index}` },
              rowContext,
            );
        }
        continue;
      }
      headers = [];
      const bullet = raw.match(/^\s*[-+*•]\s+(.+)$/);
      const item =
        bullet && cleanStatisticText(bullet[1]).match(/^([^:：\n]{1,100})\s*[:：]\s*(.+)$/);
      if (!item) continue;
      recognized ||= scalar(item[2].split(/[，,；;]/)[0]) != null;
      const metric = item[1].trim();
      const fields = item[2].split(/[，,；;]/);
      const kind = fields.map(relation).find(Boolean);
      if (kind) {
        add(
          metric,
          `${metric} · 本期`,
          fields[0],
          kind,
          { method: 'MARKDOWN_LIST', block, offset: lineOffset },
          context,
          'CURRENT',
        );
        for (const field of fields.slice(1)) {
          const pair = field.match(/^\s*([^:：]{1,100})[:：]\s*(.*?)\s*$/);
          if (!pair) continue;
          const valueRole = role(pair[1]);
          if (!valueRole || (relation(pair[1]) && relation(pair[1]) !== kind)) continue;
          add(
            metric,
            `${metric} · ${pair[1]}`,
            pair[2],
            kind,
            { method: 'MARKDOWN_LIST', block, offset: lineOffset, path: pair[1] },
            context,
            valueRole,
          );
        }
      } else if (/(?:均值|平均值)$/.test(metric)) {
        add(
          metric.replace(/均值|平均值/g, ''),
          metric,
          fields[0],
          'MEAN',
          { method: 'MARKDOWN_LIST', block, offset: lineOffset },
          context,
        );
      }
    }
  }
  const exactFacts = new Map<string, SourceStatistic[]>();
  for (const fact of facts) {
    const origin = fact.origin;
    if (!origin?.path || origin.method.startsWith('MARKDOWN')) continue;
    const key = JSON.stringify([origin.method, origin.block, origin.offset]);
    const group = exactFacts.get(key) ?? [];
    group.push(fact);
    exactFacts.set(key, group);
  }
  for (const container of parsed.containers) {
    const group = exactFacts.get(
      JSON.stringify([container.origin.method, container.origin.block, container.origin.offset]),
    );
    if (!group?.length) continue;
    const lexemes = jsonLexemes(container.source, new Set(group.map((fact) => fact.origin!.path!)));
    for (const fact of group) fact.value = scalar(lexemes.get(fact.origin!.path!)) ?? fact.value;
  }
  const unique = new Map<string, SourceStatistic>();
  for (const fact of facts) {
    const key = JSON.stringify([
      fact.metric,
      fact.kind,
      fact.role,
      contextIdentity(fact.context),
      valueIdentity(fact.value),
    ]);
    const prior = unique.get(key);
    if (
      !prior ||
      (prior.origin?.method.startsWith('MARKDOWN') && !fact.origin?.method.startsWith('MARKDOWN'))
    )
      unique.set(key, fact);
  }
  const values = [...unique.values()];
  const groups = new Map<string, SourceStatistic[]>();
  for (const fact of values) {
    const key = JSON.stringify([fact.metric, fact.kind, fact.role, contextIdentity(fact.context)]);
    const group = groups.get(key) ?? [];
    group.push(fact);
    groups.set(key, group);
    const metadata = contextIdentity(fact.context);
    if (!/(?:region|station):/.test(metadata)) gaps.push(`${fact.metric}: 地区未声明`);
    if (!/(?:period|time|date|start|end|时间):/.test(metadata))
      gaps.push(`${fact.metric}: 时段未声明`);
    if (!/unit:/.test(metadata) && !/[%％]|(?:μg|µg|ug|mg|g)\s*\/\s*m[³3]/.test(fact.value))
      gaps.push(`${fact.metric}: 单位未声明`);
  }
  for (const group of groups.values()) {
    if (new Set(group.map((fact) => valueIdentity(fact.value))).size <= 1) continue;
    issues.push('CONFLICT');
    for (const fact of group) fact.conflict = true;
  }
  const emptyContainers =
    parsed.containers.length > 0 &&
    parsed.containers.every(
      ({ source }) => toolResultRecordCount({ content: [{ type: 'text', text: source }] }) === 0,
    );
  if (
    !values.length &&
    (outcome.status === 'NO_DATA' ||
      emptyContainers ||
      result.content.every((part) => part.type === 'text' && !part.text.trim()))
  )
    issues.push('EMPTY');
  if (!values.length && !issues.length && !recognized) issues.push('FORMAT_UNSUPPORTED');
  return { facts: values, issues: [...new Set(issues)], gaps: [...new Set(gaps)] };
}
