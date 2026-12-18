import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { Hash } from 'node:crypto';
import {
  ContentTypes,
  RateChartSchema,
  parseRateChartSpec,
  inspectRateChartSpec,
  rateChartIssue,
} from '@lorehelm/data-provider';
import { filterMalformedContentParts } from '~/utils/content';
import { reportDeliveryError, deliveryError } from './recovery';
import { logContextDiagnostics } from './budget';
import { OpeningOutputBuffer } from './narration';
import {
  requestedStatistics,
  missingStatistics,
  statisticsNotice,
  renderSourceStatistics,
  statisticsNarrative,
  statisticsFailureCode,
  SOURCE_STATISTICS_MARKER,
} from './statistics';
import { auditEvent } from './audit';
import { relaxedDelivery, requireUpstreamStatistics } from './experience';
import { chartFences, chartRequested, fallbackCharts, repairCartesianChart } from './chartFallback';
import {
  ToolProtocolOutputBuffer,
  protocolExamplesAllowed,
  guardToolProtocolParts,
  recordToolProtocolRejection,
} from './protocol';
import type { EventHandler, MessageDeltaEvent, ModelEndData, RunConfig } from '@librechat/agents';
import { seriesRequest, EMPTY_FINAL_NOTICE } from './timeseries';
import { takeDeliveryPrefix, renderHourlySection, hourlySectionMarker } from './delivery';
import type { RateChartSpec, RateChartIssue } from '@lorehelm/data-provider';
import {
  allowsHourlyCharts,
  compactModelSections,
  presentationState,
  selectDeliveryMode,
  markdownBlocks,
  hourlyChartIdentity,
  requestsHourlyCharts,
} from './presentation';

export const INCOMPLETE_OUTPUT_NOTICE =
  '部分内容尚未完成生成，以上为已生成的有效内容，不代表完整交付。';
export const OUTPUT_LIMIT_NOTICE =
  '模型服务已达到本次回答的生成上限，分析尚未完整完成。已取得的明细、文字和有效图表会保留；你可以继续指定未完成的部分，或切换支持更长回答的模型后重试。';

const streamReceipts = new WeakMap<object, Hash>();
function appendReceipt(scope: object, text: string): void {
  const receipt = streamReceipts.get(scope) ?? createHash('sha256');
  receipt.update(text);
  streamReceipts.set(scope, receipt);
}
function recordOutputLimit(scope: object, finishReason?: string): void {
  if (relaxedDelivery()) return;
  const counts = seriesRequest(scope).chartCounts;
  if (finishReason === 'length' && !deliveryError(scope))
    reportDeliveryError(
      scope,
      new Error(OUTPUT_LIMIT_NOTICE),
      'MODEL_OUTPUT_LIMIT',
      counts.valid > 0,
    );
}
export function deliveryContentDiagnostics(
  parts: readonly ({ type?: string; text?: unknown } | null | undefined)[],
): {
  textBytes: number;
  textDigest: string;
  tableCount: number;
  chartCount: number;
  sectionCount: number;
} {
  const text = parts
    .flatMap((p) => (p?.type === 'text' && typeof p.text === 'string' ? [p.text] : []))
    .join('');
  const blocks = markdownBlocks(text);
  return {
    textBytes: Buffer.byteLength(text),
    textDigest: createHash('sha256').update(text).digest('hex'),
    tableCount: blocks.filter((b) => b.type === 'table').length,
    chartCount: blocks.filter(
      (b) => b.type === 'fence' && /^\s*(?:`{3,}|~{3,})ratechart/.test(b.text),
    ).length,
    sectionCount: blocks.filter((b) => b.type === 'heading').length,
  };
}

/** Buffers fenced blocks only. No incomplete ratechart JSON is emitted into the renderer. */
export class ChartOutputBuffer {
  private pending = '';
  private fence?: {
    marker: string;
    chart: boolean;
    body: string;
    opening: string;
    oversized: boolean;
  };

  readonly counts = { valid: 0, invalid: 0, incomplete: 0, suppressed: 0 };
  readonly issues: RateChartIssue[] = [];

  private closing(line: string): boolean {
    const close = line.trim();
    const marker = this.fence?.marker;
    return Boolean(
      marker &&
        close.length >= marker.length &&
        [...close].every((character) => character === marker[0]),
    );
  }

  private addIssues(issues: RateChartIssue[]): void {
    const chartIndex =
      this.counts.valid + this.counts.invalid + this.counts.incomplete + this.counts.suppressed + 1;
    this.issues.push(
      ...issues.slice(0, Math.max(0, 12 - this.issues.length)).map((issue) => ({
        ...issue,
        chartIndex,
      })),
    );
  }

  /** A complete closing fence ends a content part; an unfinished chart continues into the next. */
  flushClosedFence(): string {
    return this.fence && this.closing(this.pending) ? this.push('', true) : '';
  }

  constructor(private readonly suppressCharts: (spec: RateChartSpec) => boolean = () => false) {}

  private finishChart(fence: NonNullable<ChartOutputBuffer['fence']>, closing?: string): string {
    if (fence.oversized) {
      this.addIssues([rateChartIssue('SIZE_LIMIT')]);
      this.counts.invalid++;
      return '';
    }
    let body = fence.body;
    let validation = inspectRateChartSpec(body);
    if (validation.issues[0]?.code === 'INVALID_JSON') {
      // Skip quoted strings so a comma in a label or title is never treated as syntax.
      body = body.replace(
        /"(?:\\[\s\S]|[^"\\])*"|,(\s*[}\]])/g,
        (match, end: string | undefined) => end ?? match,
      );
      if (body !== fence.body) validation = inspectRateChartSpec(body);
    }
    const spec = validation.spec;
    const emptyCartesian =
      relaxedDelivery() &&
      (spec?.type === 'line' || spec?.type === 'bar') &&
      !spec.series.some((series) => series.data.some((point) => point !== null));
    if (!spec || emptyCartesian) {
      const repaired = relaxedDelivery() ? repairCartesianChart(body) : [];
      if (repaired.length) {
        this.counts.valid += repaired.length;
        return `${chartFences(repaired)}\n`;
      }
      this.addIssues(
        closing && !emptyCartesian
          ? validation.issues
          : [rateChartIssue(emptyCartesian ? 'EMPTY_FIELD' : 'INCOMPLETE_BLOCK')],
      );
      if (closing) this.counts.invalid++;
      else this.counts.incomplete++;
      return '';
    }
    if (this.suppressCharts(spec)) {
      this.counts.suppressed++;
      return '';
    }
    this.counts.valid++;
    if (closing && body === fence.body && fence.opening.includes('ratechart'))
      return fence.opening + fence.body + closing;
    return `${fence.marker}ratechart\n${body.trim()}\n${fence.marker}\n`;
  }

  push(text: string, final = false): string {
    this.pending += text;
    let output = '';
    while (this.pending) {
      const newline = this.pending.indexOf('\n');
      if (newline < 0 && !final) {
        if (!this.fence && !/^ {0,3}[`~]/.test(this.pending)) {
          output += this.pending;
          this.pending = '';
        }
        break;
      }
      const line = newline < 0 ? this.pending : this.pending.slice(0, newline + 1);
      this.pending = newline < 0 ? '' : this.pending.slice(newline + 1);
      const open = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/.exec(line);
      const chart = open?.[2].trim().toLowerCase() === 'ratechart';
      if (this.fence) {
        const fence = this.fence;
        if (this.closing(line)) {
          output += fence.chart ? this.finishChart(fence, line) : fence.opening + fence.body + line;
          this.fence = undefined;
          continue;
        }
        // A new chart opening cannot be part of a chart's JSON payload.
        if (fence.chart && chart) {
          output += this.finishChart(fence);
        } else {
          if (!fence.oversized) {
            fence.body += line;
            if (fence.chart && Buffer.byteLength(fence.body) > 1024 * 1024) {
              fence.body = '';
              fence.oversized = true;
            }
          }
          continue;
        }
      }
      if (open) {
        this.fence = {
          marker: open[1],
          chart,
          body: '',
          opening: line,
          oversized: false,
        };
      } else output += line;
    }
    if (final && this.fence) {
      output += this.fence.chart
        ? this.finishChart(this.fence)
        : this.fence.opening + this.fence.body;
      this.fence = undefined;
    }
    return output;
  }
}

const contentEnvelope = z.object({ type: z.nativeEnum(ContentTypes) }).passthrough();

/** SDK step indices may be sparse. Densify only the final snapshot, never the live aggregator. */
export function normalizeOutputParts<T extends { type?: string }>(
  parts: readonly (T | null | undefined)[],
  scope: object,
): Array<T & { type: string }> {
  const valid: Array<T & { type: string }> = [];
  let emptySlots = 0,
    invalidBlocks = 0;
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (part == null) {
      emptySlots++;
      continue;
    }
    if (!contentEnvelope.safeParse(part).success) {
      invalidBlocks++;
      continue;
    }
    if (part.type === 'text' && (!('text' in part) || typeof part.text !== 'string')) {
      invalidBlocks++;
      continue;
    }
    if (!filterMalformedContentParts([part]).length) {
      invalidBlocks++;
      continue;
    }
    valid.push(part as T & { type: string });
  }
  if (emptySlots || invalidBlocks)
    logContextDiagnostics('[ResultDeliveryNormalization]', {
      emptySlots,
      invalidBlocks,
      retainedBlocks: valid.length,
    });
  if (invalidBlocks)
    reportDeliveryError(
      scope,
      new Error('部分结果内容格式不完整。'),
      'CONTENT_NORMALIZATION',
      hasDeliveredContent(valid),
    );
  return valid;
}
export function hasDeliveredContent(parts: readonly { type: string; text?: unknown }[]): boolean {
  return parts.some(
    (part) =>
      part.type === 'text' &&
      typeof part.text === 'string' &&
      Boolean(part.text.trim()) &&
      part.text.trim() !== INCOMPLETE_OUTPUT_NOTICE &&
      part.text.trim() !== EMPTY_FINAL_NOTICE,
  );
}

function hasStreamedScopedAnswer(
  scope: object,
  parts: readonly { type: string; text?: unknown }[],
  rendered?: string,
): boolean {
  const { policies, query } = seriesRequest(scope);
  return (
    rendered !== undefined &&
    !statisticsDelivery(scope) &&
    selectDeliveryMode(policies, query) === 'SCOPED_HOURLY' &&
    parts.findLast((part) => part.type === 'text')?.text === rendered
  );
}

/** Last-resort recovery keeps verified text/charts and restores missing backend charts without duplicating them. */
export function recoverOutput<T extends { type: string; text?: unknown }>(
  parts: readonly (T | null | undefined)[],
  scope: object,
): Array<T | { type: 'text'; text: string }> {
  const valid = normalizeOutputParts(parts, scope);
  const output: Array<T | { type: 'text'; text: string }> = [];
  const existingCharts = new Set<string>();
  const presentation = presentationState(scope);
  const rendered = statisticsDelivery(scope)
    ? assembleStatistics(
        scope,
        presentation.captured ??
          valid
            .flatMap((part) =>
              part.type === 'text' && typeof part.text === 'string' ? [part.text] : [],
            )
            .join('\n\n'),
      )
    : presentation.rendered;
  const candidates = guardToolProtocolParts(
    rendered && !hasStreamedScopedAnswer(scope, valid, rendered)
      ? [...valid.filter((part) => part.type !== 'text'), { type: 'text' as const, text: rendered }]
      : valid,
    scope,
  );
  for (const part of candidates) {
    if (part.type !== 'text' || typeof part.text !== 'string') {
      output.push(part);
      continue;
    }
    const buffer = new ChartOutputBuffer();
    const text = buffer.push(part.text, true);
    for (const match of text.matchAll(/^ {0,3}`{3}ratechart\s*\n([\s\S]*?)\n`{3}/gm)) {
      const spec = parseRateChartSpec(match[1]);
      if (spec) existingCharts.add(JSON.stringify(spec));
    }
    if (text.trim()) output.push({ ...part, text });
  }
  const request = seriesRequest(scope);
  if (relaxedDelivery()) {
    const fallback = availableChartOutput(scope, existingCharts.size);
    if (fallback) output.push({ type: 'text', text: fallback });
  }
  for (const [id, charts] of request.charts) {
    if (!requestsHourlyCharts(request.query) && !request.chartsPresented.has(id)) continue;
    for (const chart of charts) {
      const validation = RateChartSchema.safeParse(chart);
      const spec = validation.success ? validation.data : null;
      if (!spec || existingCharts.has(JSON.stringify(spec))) continue;
      existingCharts.add(JSON.stringify(spec));
      const identity = hourlyChartIdentity(chart);
      output.push({
        type: 'text',
        text: `\n\n### 小时趋势\n\n${identity?.day ? `#### ${identity.day}\n\n` : ''}\`\`\`ratechart\n${JSON.stringify(spec)}\n\`\`\``,
      });
    }
  }
  seriesRequest(scope).chartCounts.valid = Math.max(
    seriesRequest(scope).chartCounts.valid,
    existingCharts.size,
  );
  deliveryError(scope, hasDeliveredContent(output));
  return output;
}

const modelCharts = new WeakMap<object, ChartOutputBuffer['counts']>();
const chartIssues = new WeakMap<object, RateChartIssue[]>();
function recordModelCharts(
  scope: object,
  counts: ChartOutputBuffer['counts'],
  issues: RateChartIssue[] = [],
): void {
  const presentation = presentationState(scope);
  const state = seriesRequest(scope);
  const previous = modelCharts.get(scope);
  for (const key of ['valid', 'invalid', 'incomplete', 'suppressed'] as const)
    state.chartCounts[key] =
      Math.max(0, state.chartCounts[key] - (previous?.[key] ?? 0)) + counts[key];
  modelCharts.set(scope, { ...counts });
  chartIssues.set(scope, issues.slice(0, 12));
  presentation.modelChartCount =
    counts.valid + counts.invalid + counts.incomplete + counts.suppressed;
  presentation.modelChartsObserved = true;
}
function compactDelivery(scope: object): boolean {
  if (relaxedDelivery()) return false;
  const state = seriesRequest(scope);
  return (
    statisticsDelivery(scope) || selectDeliveryMode(state.policies, state.query) !== 'STANDARD'
  );
}
function assembleCompact(scope: object, raw: string): string {
  const state = seriesRequest(scope);
  const presentation = presentationState(scope);
  const buffer = new ChartOutputBuffer((spec) => Boolean(backendDuplicate(scope, spec)));
  const cleaned = compactModelSections(
    buffer.push(raw, true),
    state.policies.some((p) => p.coverage !== 'FULL'),
  );
  recordModelCharts(scope, buffer.counts, buffer.issues);
  presentation.tableSuppressed += cleaned.tableSuppressed;
  presentation.emptySectionSuppressed += cleaned.emptySectionSuppressed;
  takeDeliveryPrefix(scope);
  presentation.rendered = presentation.prefix + cleaned.text;
  return presentation.rendered;
}

/** Exact data + compatible identity, with a unique source owner. Similar titles are never enough. */
function backendDuplicate(scope: object, model: RateChartSpec): string | undefined {
  const matches = new Set<string>();
  for (const [id, charts] of seriesRequest(scope).charts) {
    for (const chart of charts) {
      if (
        !RateChartSchema.safeParse(chart).success ||
        model.type !== 'line' ||
        chart.type !== 'line'
      )
        continue;
      const identity = hourlyChartIdentity(chart);
      const exact = JSON.stringify(model) === JSON.stringify(chart);
      const identified =
        identity &&
        model.title?.includes(identity.day) &&
        (!identity.objectName || model.title.includes(identity.objectName));
      if (!exact && !identified) continue;
      const normalize = (label: string | undefined): string =>
        (label ?? '').normalize('NFKC').trim();
      const ticks = (labels: Array<string | number>): Array<string | number> =>
        labels.map((label) =>
          typeof label === 'string'
            ? normalize(label).replace(/^(\d{2}:\d{2}):00(?:\.000)?$/, '$1')
            : label,
        );
      const sameAxis =
        JSON.stringify(ticks(model.xAxis.data)) === JSON.stringify(ticks(chart.xAxis.data));
      const sameUnit = normalize(model.yAxis.unit) === normalize(chart.yAxis.unit);
      const sameSeries =
        model.series.length > 0 &&
        model.series.every((series) =>
          chart.series.some(
            (owned) =>
              normalize(series.name) === normalize(owned.name) &&
              JSON.stringify(series.data) === JSON.stringify(owned.data),
          ),
        );
      if (sameAxis && sameUnit && sameSeries) matches.add(id);
    }
  }
  if (matches.size !== 1) return undefined;
  const callId = [...matches][0];
  logContextDiagnostics('[ResultDeliverySuppression]', {
    toolCallId: callId,
    reason: 'VALIDATED_BACKEND_EQUIVALENT',
  });
  return callId;
}

function assembleScoped(scope: object, raw: string): string {
  const request = seriesRequest(scope),
    presentation = presentationState(scope);
  const prefix = takeDeliveryPrefix(scope);
  const buffer = new ChartOutputBuffer();
  const valid = buffer.push(raw, true);
  const blocks = markdownBlocks(valid);
  const required = requestsHourlyCharts(request.query);
  const prose = new Set(blocks.filter((block) => block.type === 'prose').map((b) => b.text.trim()));
  const removed = new Set<number>();
  const affectedHeadings = new Set<number>();
  const sections = new Map<string, string>();
  const markers = new Set<string>();
  const placedCalls = new Set<string>();
  for (const policy of request.policies) {
    if (policy.allowedPresentation !== 'BACKEND_DAY_CHARTS') continue;
    const marker = hourlySectionMarker(policy);
    if (!required && !prose.has(marker)) continue;
    markers.add(marker);
    const section = renderHourlySection(scope, policy.toolCallId);
    if (section) {
      sections.set(marker, section);
      placedCalls.add(policy.toolCallId);
    }
  }
  if (!required && !markers.size) {
    recordModelCharts(scope, buffer.counts, buffer.issues);
    presentation.rendered = prefix + valid;
    return presentation.rendered;
  }
  let heading = -1;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.type === 'heading') heading = i;
    if (
      block.type === 'prose' &&
      markers.has(block.text.trim()) &&
      !sections.has(block.text.trim())
    ) {
      removed.add(i);
      continue;
    }
    if (block.type === 'prose' && sections.has(block.text.trim())) {
      const marker = block.text.trim();
      block.text = sections.get(marker)!;
      sections.delete(marker);
      continue;
    }
    if (block.type !== 'fence' || !/^\s*(`{3,}|~{3,})ratechart\s*\n/i.test(block.text)) continue;
    const spec = parseRateChartSpec(block.text.split('\n').slice(1, -1).join('\n'));
    const callId = spec && backendDuplicate(scope, spec);
    if (!callId || !placedCalls.has(callId)) continue;
    removed.add(i);
    buffer.counts.valid--;
    buffer.counts.suppressed++;
    if (heading >= 0) affectedHeadings.add(heading);
    if (
      blocks[i - 1]?.type === 'prose' &&
      /^(?:如下图|图表如下)[：:。]?$/.test(blocks[i - 1].text.trim())
    )
      removed.add(i - 1);
  }
  for (let index = blocks.length - 1; index >= 0; index--) {
    if (blocks[index].type !== 'heading') continue;
    const level = /^\s*(#+)/.exec(blocks[index].text)?.[1].length ?? 6;
    let end = index + 1;
    while (end < blocks.length) {
      const nextLevel =
        blocks[end].type === 'heading' ? /^\s*(#+)/.exec(blocks[end].text)?.[1].length : undefined;
      if (nextLevel && nextLevel <= level) break;
      end++;
    }
    const affected =
      affectedHeadings.has(index) ||
      blocks.slice(index + 1, end).some((_b, offset) => removed.has(index + 1 + offset));
    if (
      affected &&
      blocks.slice(index + 1, end).every((_block, offset) => removed.has(index + 1 + offset))
    ) {
      removed.add(index);
      presentation.emptySectionSuppressed++;
    }
  }
  const text = blocks
    .filter((_block, index) => !removed.has(index))
    .map((block) => block.text)
    .join('\n\n');
  presentation.finalSectionOrder = blocks
    .filter((block, index) => block.type === 'heading' && !removed.has(index))
    .map((block) => block.label ?? '');
  presentation.rendered = prefix + [text, ...sections.values()].filter(Boolean).join('\n\n');
  recordModelCharts(scope, buffer.counts, buffer.issues);
  return presentation.rendered;
}
function statisticsDelivery(scope: object): boolean {
  return requireUpstreamStatistics() && requestedStatistics(seriesRequest(scope).query).length > 0;
}

function availableChartOutput(
  scope: object,
  visibleCharts: number,
  attemptedChart = false,
  streamed = false,
): string {
  const state = seriesRequest(scope);
  if (
    visibleCharts ||
    !allowsHourlyCharts(state.query) ||
    (!attemptedChart && !chartRequested(state.query))
  )
    return '';
  const charts = fallbackCharts(scope, state.query);
  if (!charts.length) return '';
  if (streamed) {
    recordModelCharts(
      scope,
      { ...(modelCharts.get(scope) ?? state.chartCounts), valid: charts.length },
      chartIssues.get(scope),
    );
  } else {
    state.chartCounts.valid = charts.length;
  }
  return `\n\n${chartFences(charts)}\n`;
}
function statisticsOpening(text: string): boolean {
  return !/^(?:>\s*|[-+*]\s+|\d+[.)]\s+)/.test(text.trim());
}
const statisticsIntroduction = '查询结果整理好了，一起来看看各项指标的变化吧 📊';
function positionStatistics(
  text: string,
  sourceHeading: string,
  source: string,
): string | undefined {
  const blocks = markdownBlocks(text);
  const visible: string[] = [];
  const headings: string[] = [];
  let placed = false;
  let currentHeading: string | undefined;
  for (const [index, block] of blocks.entries()) {
    if (block.type === 'prose' && block.text.trim() === SOURCE_STATISTICS_MARKER) {
      if (placed) continue;
      const next = visible.length
        ? -1
        : blocks.findIndex(
            (candidate, offset) =>
              offset > index && candidate.text.trim() !== SOURCE_STATISTICS_MARKER,
          );
      const title = headings.length ? headings : [sourceHeading];
      const opening = visible.length === 1 ? blocks[0] : blocks[next];
      // Keep a short opening with its data table without moving text out of a later section.
      if (opening?.type === 'prose' && statisticsOpening(opening.text)) {
        if (visible.length) visible.pop();
        else blocks.splice(next, 1);
        visible.push(...title, opening.text);
      } else if (
        headings.length ||
        ((visible.length || next >= 0) && currentHeading !== sourceHeading)
      ) {
        visible.push(...title);
        if (next >= 0 && visible.length === title.length) visible.push(statisticsIntroduction);
      }
      placed = true;
      visible.push(source);
      headings.length = 0;
      continue;
    }
    if (block.type === 'heading') {
      const level = block.text.match(/^\s*#+/)?.[0].trim().length ?? 1;
      while (
        headings.length &&
        (headings
          .at(-1)!
          .match(/^\s*#+/)?.[0]
          .trim().length ?? 1) >= level
      )
        headings.pop();
      headings.push(block.text);
      continue;
    }
    visible.push(...headings, block.text);
    currentHeading = headings.at(-1) ?? currentHeading;
    headings.length = 0;
  }
  return placed ? visible.join('\n\n') : undefined;
}
function assembleStatistics(scope: object, raw: string): string {
  const state = seriesRequest(scope);
  const presentation = presentationState(scope);
  if (raw.trim() && presentation.captured == null) presentation.captured = raw;
  const results = state.policies.flatMap((p) => (p.statistics ? [p.statistics] : []));
  const missing = missingStatistics(results, state.query);
  const source = renderSourceStatistics(results);
  const sourceHeading = source.split('\n\n', 1)[0];
  const sourceBody = source.slice(sourceHeading.length).trimStart();
  const narrative = statisticsNarrative(raw, results);
  const narrativeBlocks = markdownBlocks(narrative.text);
  const blocks =
    narrativeBlocks[0]?.text === sourceHeading ? narrativeBlocks.slice(1) : narrativeBlocks;
  const [opening, ...sections] = blocks;
  const introduction =
    opening?.type === 'prose' && statisticsOpening(opening.text) ? opening.text : '';
  const explanation = (introduction ? sections : blocks)
    .map((section) => section.text)
    .join('\n\n');
  const hasSource = state.policies.some((p) => !p.failed && (p.recordCount ?? 0) > 0);
  const rawCharts = requestsHourlyCharts(state.query)
    ? [...state.charts.values()].flat().filter((chart) => RateChartSchema.safeParse(chart).success)
    : [];
  const rawSection = rawCharts.length
    ? [
        '### 已取得的原始小时趋势（不是统计结果）',
        ...rawCharts.map((chart) => `\`\`\`ratechart\n${JSON.stringify(chart)}\n\`\`\``),
      ].join('\n\n')
    : '';
  const sourceSection = [
    missing.length ? statisticsNotice(missing, hasSource, results) : '',
    sourceBody,
    rawSection,
  ]
    .filter(Boolean)
    .join('\n\n');
  const text = (
    (source ? positionStatistics(narrative.text, sourceHeading, sourceSection) : undefined) ??
    [
      sourceHeading,
      source ? introduction || (explanation ? statisticsIntroduction : '') : '',
      sourceSection,
      missing.length && !source ? '' : explanation,
    ]
      .filter(Boolean)
      .join('\n\n')
  )
    .replaceAll(SOURCE_STATISTICS_MARKER, '')
    .trim();
  if (missing.length && !deliveryError(scope)) {
    const failure = reportDeliveryError(
      scope,
      Object.assign(new Error(statisticsNotice(missing, hasSource, results)), {
        code: statisticsFailureCode(results),
      }),
      'UPSTREAM_STATISTICS',
      Boolean(source),
    );
    auditEvent(scope, {
      type: 'CHART',
      title: '统计结果整理',
      status: 'PARTIAL',
      shortSummary: statisticsNotice(missing, hasSource, results),
      responsibilityHint: 'LOREHELM_RUNTIME',
      facts: [
        { key: 'errorReference', value: failure.errorReference },
        { key: 'missingStatistics', value: missing.join(',') },
        { key: 'statisticsStatus', value: statisticsFailureCode(results) },
        {
          key: 'evidenceIssues',
          value: results.flatMap((result) => result.issues ?? []).join(','),
        },
        {
          key: 'evidenceGaps',
          value: [...new Set(results.flatMap((result) => result.gaps ?? []))]
            .join(';')
            .slice(0, 2000),
        },
        { key: 'backendComputed', value: false },
        { key: 'toolReplayed', value: false },
      ],
    });
  }
  logContextDiagnostics('[StatisticsNarrative]', {
    action: 'SOURCE_GROUNDED_ANALYSIS',
    sourceFactCount: results.reduce((count, result) => count + result.facts.length, 0),
    inputChars: raw.length,
    retainedChars: narrative.text.length,
    rejectedUnits: narrative.rejectedUnits,
    removedBlocks: narrative.removedBlocks,
    resolvedReferences: narrative.resolvedReferences,
    rejectedReferences: narrative.rejectedReferences,
    backendComputed: false,
  });
  state.chartCounts.valid =
    rawCharts.length + results.reduce((count, result) => count + result.charts.length, 0);
  presentationState(scope).rendered = text;
  return text;
}
function assembleControlled(scope: object, raw: string): string {
  if (statisticsDelivery(scope)) return assembleStatistics(scope, raw);
  const request = seriesRequest(scope);
  const mode = selectDeliveryMode(request.policies, request.query);
  if (mode === 'STANDARD') {
    const buffer = new ChartOutputBuffer();
    const text = buffer.push(raw, true);
    recordModelCharts(scope, buffer.counts, buffer.issues);
    presentationState(scope).rendered = text;
    return text;
  }
  return mode === 'SCOPED_HOURLY' ? assembleScoped(scope, raw) : assembleCompact(scope, raw);
}

type HandlerArgs = Parameters<EventHandler['handle']>;
/** Wraps existing aggregator/SSE handlers; message IDs, tools, reasoning and billing stay unchanged. */
export function guardOutputHandlers(
  handlers: RunConfig['customHandlers'],
  scope?: object,
): RunConfig['customHandlers'] {
  if (!handlers || !scope || !handlers.on_message_delta) return handlers;
  const original = handlers.on_message_delta;
  const relaxed = relaxedDelivery();
  let openingPresented = false;
  const openingNumbers = new Set<string>();
  const admitOpening = (opening: string): boolean => {
    if (relaxed) return true;
    const numbers = opening.match(/\d+(?:\.\d+)?/g) ?? [];
    if (!openingPresented || numbers.some((number) => !openingNumbers.has(number))) {
      for (const number of numbers) openingNumbers.add(number);
      openingPresented = true;
      return true;
    }
    logContextDiagnostics('[ResponseContinuity]', {
      stage: 'OPENING_SUPPRESSED',
      reason: 'REPEATED_ROUTINE_PREAMBLE',
    });
    return false;
  };
  const active = new Map<
    string,
    {
      buffer: ChartOutputBuffer;
      opening: OpeningOutputBuffer;
      protocol: ToolProtocolOutputBuffer;
      args: HandlerArgs;
      compact: boolean;
      raw: string;
    }
  >();
  return {
    ...handlers,
    on_message_delta: {
      handle: async (...args: HandlerArgs) => {
        const data = args[1] as MessageDeltaEvent;
        if (!data.delta?.content) return original.handle(...args);
        const content = normalizeOutputParts(data.delta.content, scope);
        if (!content.some((part) => part.type === 'text' && 'text' in part && part.text))
          return original.handle(
            args[0],
            { ...data, delta: { ...data.delta, content } },
            args[2],
            args[3],
          );
        let stream = active.get(data.id);
        if (!stream) {
          stream = {
            buffer: new ChartOutputBuffer(),
            opening: new OpeningOutputBuffer(admitOpening),
            protocol: new ToolProtocolOutputBuffer(protocolExamplesAllowed(scope)),
            args,
            compact: compactDelivery(scope),
            raw: '',
          };
          if (stream.compact) {
            presentationState(scope).captured = '';
            presentationState(scope).rendered = undefined;
          }
          active.set(data.id, stream);
        }
        for (const part of content) {
          if (
            typeof part !== 'object' ||
            part.type !== 'text' ||
            !('text' in part) ||
            typeof part.text !== 'string'
          ) {
            await original.handle(
              args[0],
              { ...data, delta: { ...data.delta, content: [part] } },
              args[2],
              args[3],
            );
            continue;
          }
          const protocolText = stream.protocol.push(part.text);
          if (stream.protocol.rejected)
            recordToolProtocolRejection(
              scope,
              stream.protocol.rejected,
              Boolean(stream.raw.trim()),
            );
          if (stream.compact) {
            stream.raw += protocolText;
            presentationState(scope).captured = stream.raw;
            continue;
          }
          const admitted = relaxed ? protocolText : stream.opening.push(protocolText);
          if (!admitted) continue;
          let prefix = '';
          try {
            prefix = takeDeliveryPrefix(scope);
          } catch (error) {
            reportDeliveryError(scope, error, 'STREAM_PREFIX', Boolean(part.text.trim()));
          }
          const text = prefix + stream.buffer.push(admitted);
          if (text) {
            appendReceipt(scope, text);
            await original.handle(
              args[0],
              { ...data, delta: { ...data.delta, content: [{ type: 'text', text }] } },
              args[2],
              args[3],
            );
          }
        }
      },
    },
    on_chat_model_end: {
      handle: async (...args: HandlerArgs) => {
        const modelEnd = args[1] as ModelEndData;
        const hasCalls = Boolean(modelEnd?.output?.tool_calls?.length);
        const finishReason = modelEnd?.output?.response_metadata?.finish_reason as
          | string
          | undefined;
        const finalCounts = { valid: 0, invalid: 0, incomplete: 0, suppressed: 0 };
        const finalIssues: RateChartIssue[] = [];
        let standardFinal = false;
        let lastStream: [string, HandlerArgs] | undefined;
        // Buffered pre-tool deltas can arrive after their model-end event. Only the
        // latest text step can own the turn's backend-assembled compact answer.
        const compactId = [...active].findLast(([, stream]) => stream.compact)?.[0];
        for (const [id, stream] of active) {
          const protocolTail = stream.protocol.push('', true);
          if (stream.protocol.rejected)
            recordToolProtocolRejection(
              scope,
              stream.protocol.rejected,
              Boolean(stream.raw.trim()),
            );
          if (stream.compact) {
            stream.raw += protocolTail;
            if (hasCalls) {
              presentationState(scope).captured = undefined;
              continue;
            }
            if (id !== compactId || !stream.raw.trim()) continue;
            presentationState(scope).captured = stream.raw;
            let text: string;
            try {
              text = assembleControlled(scope, stream.raw);
            } catch (error) {
              reportDeliveryError(scope, error, 'STREAM_ASSEMBLY', Boolean(stream.raw.trim()));
              text = recoverOutput([{ type: 'text', text: stream.raw }], scope)
                .map((part) => part.text ?? '')
                .join('');
              presentationState(scope).rendered = text;
            }
            recordOutputLimit(scope, finishReason);
            presentationState(scope).rendered = text;
            appendReceipt(scope, text);
            await original.handle(
              'on_message_delta',
              { id, delta: { content: [{ type: 'text', text }] } },
              stream.args[2],
              stream.args[3],
            );
            continue;
          }
          const openingTail = relaxed ? protocolTail : stream.opening.push(protocolTail, true);
          const tail =
            (openingTail ? takeDeliveryPrefix(scope) : '') + stream.buffer.push(openingTail, true);
          if (!hasCalls) {
            standardFinal = true;
            lastStream = [id, stream.args];
            const offset = Object.values(finalCounts).reduce((sum, count) => sum + count, 0);
            finalIssues.push(
              ...stream.buffer.issues.map((issue) => ({
                ...issue,
                chartIndex: (issue.chartIndex ?? 1) + offset,
              })),
            );
            for (const key of ['valid', 'invalid', 'incomplete', 'suppressed'] as const)
              finalCounts[key] += stream.buffer.counts[key];
            recordOutputLimit(scope, finishReason);
          } else if (stream.buffer.issues.length)
            logContextDiagnostics('[ChartValidation]', {
              stage: 'INTERMEDIATE',
              chartIssueCodes: stream.buffer.issues.map((issue) => issue.code).join(','),
              chartIssuePaths: stream.buffer.issues.map((issue) => issue.path).join(','),
            });
          if (tail) {
            appendReceipt(scope, tail);
            await original.handle(
              'on_message_delta',
              { id, delta: { content: [{ type: 'text', text: tail }] } },
              stream.args[2],
              stream.args[3],
            );
          }
        }
        if (standardFinal) recordModelCharts(scope, finalCounts, finalIssues);
        if (relaxed && lastStream) {
          const text = availableChartOutput(
            scope,
            finalCounts.valid,
            Boolean(finalIssues.length),
            true,
          );
          if (text) {
            const [id, args] = lastStream;
            appendReceipt(scope, text);
            await original.handle(
              'on_message_delta',
              { id, delta: { content: [{ type: 'text', text }] } },
              args[2],
              args[3],
            );
          }
        }
        active.clear();
        await handlers.on_chat_model_end?.handle(...args);
      },
    },
  };
}

/** Also validates non-streamed content. The original provider diagnostics remain separate. */
function assembleOutput<T extends { type: string; text?: unknown }>(
  parts: readonly T[],
  scope: object,
  finishReason?: string,
  emptyFinal = false,
): Array<T | { type: 'text'; text: string }> {
  const state = seriesRequest(scope);
  if (compactDelivery(scope)) {
    const presentation = presentationState(scope);
    const streamed = presentation.rendered;
    const raw =
      presentation.captured ??
      parts
        .filter((p) => p.type === 'text')
        .map((p) => p.text ?? '')
        .join('');
    let text = streamed ?? assembleControlled(scope, raw);
    recordOutputLimit(scope, finishReason);
    if (emptyFinal && finishReason !== 'length' && !text.includes(EMPTY_FINAL_NOTICE))
      text += `\n\n${EMPTY_FINAL_NOTICE}`;
    if (hasStreamedScopedAnswer(scope, parts, streamed)) {
      // The stream already replaced the chart region. Keep earlier visible text and its position.
      const last = parts.findLastIndex((part) => part.type === 'text');
      return parts.map((part, index) => (index === last ? { ...part, text } : part));
    }
    // Final content uses the same message and tool/reasoning parts, not a second answer or branch.
    return [...parts.filter((part) => part.type !== 'text'), { type: 'text', text }];
  }
  const output: Array<T | { type: 'text'; text: string }> = [];
  if (state.localReply && parts.some((p) => p.type === 'text' && p.text === state.localReply))
    state.noticePresented = true;
  const prefix = takeDeliveryPrefix(scope);
  if (prefix) output.push({ type: 'text', text: prefix });
  const observeModel = !presentationState(scope).modelChartsObserved;
  const counts = { valid: 0, invalid: 0, incomplete: 0, suppressed: 0 };
  const issues: RateChartIssue[] = [];
  let buffer = new ChartOutputBuffer();
  const flush = () => {
    const tail = buffer.push('', true);
    if (tail) output.push({ type: 'text', text: tail });
    const offset = Object.values(counts).reduce((sum, count) => sum + count, 0);
    issues.push(
      ...buffer.issues.map((issue) => ({
        ...issue,
        chartIndex: (issue.chartIndex ?? 1) + offset,
      })),
    );
    for (const key of ['valid', 'invalid', 'incomplete', 'suppressed'] as const)
      counts[key] += buffer.counts[key];
    buffer = new ChartOutputBuffer();
  };
  for (const part of parts) {
    if (part.type !== 'text' || !('text' in part) || typeof part.text !== 'string') {
      flush();
      output.push(part);
      continue;
    }
    const text = buffer.push(part.text) + buffer.flushClosedFence();
    if (text) output.push({ ...part, text });
  }
  flush();
  if (observeModel) recordModelCharts(scope, counts, issues);
  else {
    const previous = modelCharts.get(scope) ?? counts;
    recordModelCharts(
      scope,
      {
        valid: Math.max(previous.valid, counts.valid),
        invalid: Math.max(previous.invalid, counts.invalid),
        incomplete: Math.max(previous.incomplete, counts.incomplete),
        suppressed: Math.max(previous.suppressed, counts.suppressed),
      },
      [...(chartIssues.get(scope) ?? []), ...issues],
    );
  }
  recordOutputLimit(scope, finishReason);
  if (relaxedDelivery()) {
    const text = availableChartOutput(
      scope,
      counts.valid,
      Boolean(issues.length || chartIssues.get(scope)?.length),
    );
    if (text) output.push({ type: 'text', text });
  }
  if (
    emptyFinal &&
    finishReason !== 'length' &&
    (!relaxedDelivery() || !hasDeliveredContent(output)) &&
    !output.some((part) => typeof part.text === 'string' && part.text.includes(EMPTY_FINAL_NOTICE))
  )
    output.push({ type: 'text', text: `\n\n${EMPTY_FINAL_NOTICE}` });
  return output;
}

const finalized = new WeakMap<
  object,
  { input: string; output: string; parts: Array<{ type: string; text?: unknown }> }
>();

/** Errors here must never replace already-generated content with an all-or-nothing generation failure. */
export function finalizeOutput<T extends { type: string; text?: unknown }>(
  parts: readonly (T | null | undefined)[],
  scope: object,
  finishReason?: string,
  emptyFinal = false,
): Array<T | { type: 'text'; text: string }> {
  const key = JSON.stringify([parts, finishReason, emptyFinal]);
  const cached = finalized.get(scope);
  if (cached && (cached.input === key || cached.output === key))
    return cached.parts as Array<T | { type: 'text'; text: string }>;
  const valid = guardToolProtocolParts(normalizeOutputParts(parts, scope), scope);
  try {
    const output = assembleOutput(valid, scope, finishReason, emptyFinal);
    if (
      !relaxedDelivery() &&
      (seriesRequest(scope).chartCounts.invalid || seriesRequest(scope).chartCounts.incomplete) &&
      !deliveryError(scope)
    )
      reportDeliveryError(
        scope,
        Object.assign(new Error('部分图表未通过结构校验。已保留可用正文和有效图表。'), {
          code: 'CHART_VALIDATION_FAILED',
        }),
        'MODEL_CHART_VALIDATION',
        hasDeliveredContent(output),
        chartIssues.get(scope),
      );
    deliveryError(scope, hasDeliveredContent(output));
    const before = deliveryContentDiagnostics(valid),
      after = deliveryContentDiagnostics(output);
    const streamed = streamReceipts.get(scope);
    const streamDigest = streamed?.copy().digest('hex');
    const mode = selectDeliveryMode(seriesRequest(scope).policies, seriesRequest(scope).query);
    if (mode !== 'HOURLY_TREND_COMPACT')
      presentationState(scope).finalSectionOrder = markdownBlocks(
        output.flatMap((p) => (typeof p.text === 'string' ? [p.text] : [])).join(''),
      )
        .filter((b) => b.type === 'heading')
        .map((b) => b.label ?? '');
    logContextDiagnostics('[ResultDeliveryContent]', {
      stage: 'FINAL_ASSEMBLED',
      deliveryMode: mode,
      before,
      after,
      streamDigest,
      streamMatchesFinal:
        streamDigest === undefined ? undefined : streamDigest === after.textDigest,
      finishReason,
    });
    finalized.set(scope, {
      input: key,
      output: JSON.stringify([output, finishReason, emptyFinal]),
      parts: output,
    });
    return output;
  } catch (error) {
    reportDeliveryError(scope, error, 'OUTPUT_FINALIZATION', hasDeliveredContent(valid));
    return recoverOutput(valid, scope);
  }
}
