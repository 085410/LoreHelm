import type { RateChartSpec } from '@lorehelm/data-provider';
import type { ResultPolicy } from './delivery';

export type DeliveryMode = 'STANDARD' | 'HOURLY_TREND_COMPACT' | 'SCOPED_HOURLY';
export type HourlyChartIdentity = {
  day: string;
  displayRange?: string;
  objectName: string;
  metrics: string[];
};
const identities = new WeakMap<RateChartSpec, HourlyChartIdentity>();
export function identifyHourlyChart(chart: RateChartSpec, identity: HourlyChartIdentity): void {
  identities.set(chart, identity);
}
export function hourlyChartIdentity(chart: RateChartSpec): HourlyChartIdentity | undefined {
  return identities.get(chart);
}

/** Display labels only; grouping identities, raw evidence and values remain unchanged. */
export function objectDisplayName(value: string): string {
  const clean = value
    .normalize('NFKC')
    .replace(/[*`#[\]<>\r\n]|\p{Extended_Pictographic}|\uFE0F/gu, '')
    .trim();
  const parts = clean.split(/\s*[-‐‑‒—–|｜]\s*/).filter(Boolean);
  if (parts.length > 1 && parts.every((part) => part === parts[0])) return parts[0].slice(0, 80);
  return clean.slice(0, 80);
}

export function requestsDiurnalAverage(query: string): boolean {
  return query
    .split(/[。；;\n]/)
    .some(
      (clause) =>
        !/(?:不要|不做|无需|不计算|不是).{0,8}(?:平均日变化|日变化平均|同小时平均|diurnal)/i.test(
          clause,
        ) &&
        /(?:平均.{0,40}日变化|日变化.{0,40}(?:平均|均值)|(?:同一?时次|同一?小时|各小时).{0,12}(?:跨日|跨月|平均|均值)|(?:mean|average).{0,30}diurnal|diurnal.{0,30}(?:mean|average))/i.test(
          clause,
        ),
    );
}

export function requestsHourlyTable(query: string): boolean {
  return query
    .split(/[，,。；;！？!?]/)
    .some(
      (clause) =>
        !/(?:不需要|不要|无需|不必|不用).{0,6}(?:表格|明细|列出|table)|\b(?:no|without)\s+(?:table|details)/i.test(
          clause,
        ) &&
        /(?:表格|明细表|展示明细|(?:给我|展示|列出|提供|显示).{0,8}(?:每小时|逐时|小时)(?:数据|明细|记录)|\b(?:table|hourly details|list every hour)\b)/i.test(
          clause,
        ),
    );
}
export function allowsHourlyCharts(query: string): boolean {
  return !/(?:不要|不需要|无需|不画|不用).{0,4}(?:图|chart)|\bno charts?\b/i.test(query);
}

export function requestsHourlyCharts(query: string): boolean {
  if (requestsRadarOnly(query)) return false;
  return (
    allowsHourlyCharts(query) && /(?:趋势|图表|折线|曲线|对比图|日变化图|trend|chart)/i.test(query)
  );
}

export function requestsRadarOnly(query: string): boolean {
  return (
    /雷达图|\bradar\b/i.test(query) &&
    !/趋势|折线|曲线|日变化图|\btrend\b|\bline chart\b/i.test(query)
  );
}

/** Coverage and ownership are independent. Mixed reports never enter the whole-answer override. */
export function selectDeliveryMode(policies: ResultPolicy[], query: string): DeliveryMode {
  const owned = policies.filter((p) => p.allowedPresentation === 'BACKEND_DAY_CHARTS');
  if (!owned.length || !allowsHourlyCharts(query)) return 'STANDARD';
  if (!requestsHourlyCharts(query)) return 'SCOPED_HOURLY';
  const mixed =
    /(?:月报|年报|季报|报告|report|逐日|日序列|月度统计|排名|标准|法规)/i.test(query) ||
    policies.some(
      (p) => !p.auxiliary && p.allowedPresentation === 'COMPACT_RESPONSE' && !p.granularity,
    );
  return mixed || requestsHourlyTable(query) ? 'SCOPED_HOURLY' : 'HOURLY_TREND_COMPACT';
}

type PresentationState = {
  prefix: string;
  captured?: string;
  rendered?: string;
  tableSuppressed: number;
  emptySectionSuppressed: number;
  finalSectionOrder: string[];
  modelChartCount: number;
  modelChartsObserved: boolean;
};
const presentations = new WeakMap<object, PresentationState>();
export function presentationState(scope: object): PresentationState {
  let state = presentations.get(scope);
  if (!state) {
    state = {
      prefix: '',
      tableSuppressed: 0,
      emptySectionSuppressed: 0,
      finalSectionOrder: [],
      modelChartCount: 0,
      modelChartsObserved: false,
    };
    presentations.set(scope, state);
  }
  return state;
}

type MarkdownBlock = {
  type: 'heading' | 'table' | 'fence' | 'prose';
  text: string;
  label?: string;
};
const heading = /^ {0,3}#{1,6}\s+(.+?)\s*#*$/;
const fence = /^ {0,3}(`{3,}|~{3,})/;
const tableDivider = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;

/** A conservative block lexer: fences and GFM table runs stay atomic, never global text replacements. */
export function markdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: MarkdownBlock[] = [];
  for (let i = 0; i < lines.length; ) {
    if (!lines[i].trim()) {
      i++;
      continue;
    }
    const title = heading.exec(lines[i]);
    if (title) {
      blocks.push({ type: 'heading', text: lines[i++], label: title[1] });
      continue;
    }
    const opening = fence.exec(lines[i]);
    if (opening) {
      const content = [lines[i++]];
      while (i < lines.length) {
        const line = lines[i++];
        content.push(line);
        if (
          line.trim().length >= opening[1].length &&
          [...line.trim()].every((c) => c === opening[1][0])
        )
          break;
      }
      blocks.push({ type: 'fence', text: content.join('\n') });
      continue;
    }
    if (lines[i].includes('|') && tableDivider.test(lines[i + 1] ?? '')) {
      const content = [lines[i++], lines[i++]];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim())
        content.push(lines[i++]);
      blocks.push({ type: 'table', text: content.join('\n') });
      continue;
    }
    const content = [lines[i++]];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !heading.test(lines[i]) &&
      !fence.test(lines[i]) &&
      !tableDivider.test(lines[i + 1] ?? '')
    )
      content.push(lines[i++]);
    blocks.push({ type: 'prose', text: content.join('\n') });
  }
  return blocks;
}
function hourlyDetailTable(text: string): boolean {
  const lines = text.split('\n');
  const cells = lines[0].split('|').map((cell) => cell.trim().replace(/[*_]/g, ''));
  const column = cells.findIndex((cell) => /(?:时间|时刻|小时|time|hour)/i.test(cell));
  if (column < 0) return false;
  return (
    lines
      .slice(2)
      .filter((line) =>
        /(?:\d{1,2}:\d{2}|\d{1,2}\s*(?:时|点|h\b))/i.test(line.split('|')[column] ?? ''),
      ).length >= 4
  );
}

/** Only called for backend-owned hourly delivery. Ordinary Markdown never enters this stage. */
export function compactModelSections(
  markdown: string,
  partial = true,
): {
  text: string;
  tableSuppressed: number;
  emptySectionSuppressed: number;
} {
  const analysis: string[] = [],
    summary: string[] = [];
  let target = analysis;
  let tableSuppressed = 0,
    emptySectionSuppressed = 0;
  let pendingHeading = false,
    sectionHasContent = false;
  for (const block of markdownBlocks(markdown)) {
    if (block.type === 'heading') {
      if (pendingHeading && !sectionHasContent) emptySectionSuppressed++;
      pendingHeading = true;
      sectionHasContent = false;
      target = /(?:总结|结论|summary|conclusion)/i.test(block.label ?? '') ? summary : analysis;
      continue;
    }
    if (block.type === 'table' && hourlyDetailTable(block.text)) {
      tableSuppressed++;
      continue;
    }
    if (block.type === 'prose' && /^(?:如下图[：:。]?|图表如下[：:。]?)$/.test(block.text.trim()))
      continue;
    if (block.type === 'prose' && /^(?:\*\*)?温馨提示[:：]/.test(block.text)) continue;
    // Presentation artifacts are not analysis. Code examples and non-hourly comparison tables survive.
    if (
      block.type === 'prose' &&
      /^(?:!\[|<img\b|\[(?:图表|chart)\]|此处插入图表)/i.test(block.text.trim())
    )
      continue;
    target.push(block.text);
    sectionHasContent = true;
  }
  if (pendingHeading && !sectionHasContent) emptySectionSuppressed++;
  return {
    text: `### 二、趋势解读\n\n${analysis.join('\n\n') || '趋势解读尚未完成生成。'}\n\n### 三、简要总结\n\n${summary.join('\n\n') || (partial ? '本轮仅展示获准窗口内的实际小时数据，不代表原请求全部完成。' : '以上图表使用本轮实际返回的小时数据；实际覆盖范围以图中时间为准。')}`,
    tableSuppressed,
    emptySectionSuppressed,
  };
}
