import { RateChartSchema, parseMCPToolKey, rateChartSchemaIssues } from '@lorehelm/data-provider';
import { reportDeliveryError, deliveryError } from './recovery';
import { createHash } from 'node:crypto';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { RateChartSpec, ResultWindowNotice } from '@lorehelm/data-provider';
import type { ResultAdmission, ResultBudget } from './results';
import type { SeriesPlan, SeriesRange, SeriesSelection } from './timeseries';
import type { MCPToolContract } from '~/mcp/types';
import type { TaskCoverage } from './coverage';
import type { UpstreamStatistics } from './statistics';
import {
  upstreamStatistics,
  statisticsNotice,
  missingStatistics,
  statisticsFailureCode,
  statisticReferences,
  SOURCE_STATISTICS_MARKER,
} from './statistics';
import { recordTaskEvidence, taskCoverage } from './coverage';
import { businessToolOutcome, toolResultRecordCount, toolResultStatus } from './outcome';
import type { BusinessToolOutcome } from './outcome';
import type { ExecutionStatus } from '@lorehelm/data-provider';
import { seriesRequest, partialWindowNotice, HOURLY_NARROWING_NOTICE } from './timeseries';
import { logContextDiagnostics } from './budget';
import { auditEvent, executionTrace } from './audit';
import { turnAcquisition } from './acquisition';
import {
  relaxedDelivery,
  requireUpstreamStatistics,
  SOURCE_ONLY_STATISTICS_GUIDANCE,
} from './experience';
import {
  hourlyChartIdentity,
  presentationState,
  requestsHourlyTable,
  requestsHourlyCharts,
  selectDeliveryMode,
} from './presentation';

export type ResultPolicy = {
  toolCallId: string;
  sourceId: string;
  sourceGroupId?: string;
  recordCount?: number;
  upstreamRecordCount?: number;
  target?: string;
  failed?: boolean;
  businessStatus?: BusinessToolOutcome;
  dataStatus?: ExecutionStatus;
  upstreamIsError?: boolean;
  businessCode?: number;
  policyAppliedBy: 'LOREHELM';
  state: ResultAdmission;
  reasonCode: 'HOURLY_DISPLAY_WINDOW' | 'FULL_SCOPE_REQUIRED' | 'RESULT_SIZE_LIMIT' | 'ADMITTED';
  requestedRange?: SeriesRange;
  requestedRelativeDays?: number;
  upstreamObservedRange?: SeriesRange;
  upstreamCoverage: 'UNVERIFIED';
  auxiliary?: boolean;
  effectiveRange?: SeriesRange;
  granularity?: 'hour';
  granularitySource?: SeriesSelection['granularitySource'];
  observedMinimumIntervalMs?: number;
  timeZone?: string;
  coverage: 'FULL' | 'PARTIAL' | 'NONE';
  displayWindowDays?: number;
  dayGroups?: { day: string; pointCount: number }[];
  statistics?: UpstreamStatistics;
  allowedPresentation:
    | 'BACKEND_DAY_CHARTS'
    | 'ADMITTED_TABLE'
    | 'COMPACT_RESPONSE'
    | 'LOCAL_NOTICE';
  noticeAlreadyPresented: boolean;
};

export function recordResultPolicy(input: {
  scope: object;
  budget?: ResultBudget;
  key: string;
  toolCallId?: string;
  state: ResultAdmission;
  recordCount?: number;
  target?: string;
  contract?: MCPToolContract;
  rawResult?: CallToolResult;
  normalizedResult?: CallToolResult;
  plan?: SeriesPlan;
  selection?: SeriesSelection;
  charts?: RateChartSpec[];
  result: CallToolResult;
}): CallToolResult {
  const request = seriesRequest(input.scope);
  const relaxed = relaxedDelivery();
  const blocked = input.state === 'NARROWING_REQUIRED' || input.state === 'REJECTED_TOO_LARGE';
  const selection = input.selection;
  const rawResult = input.rawResult ?? input.result;
  const outcome = businessToolOutcome(rawResult);
  const recordCount = input.recordCount ?? outcome.recordCount ?? toolResultRecordCount(rawResult);
  const businessFailed = outcome.status === 'FAILED';
  let dataStatus = toolResultStatus(rawResult, recordCount, outcome);
  const noData = dataStatus === 'SUCCESS_NO_DATA';
  const incomplete = businessFailed || noData || outcome.status === 'NEEDS_CLARIFICATION';
  const sourceId = createHash('sha256').update(input.key).digest('hex').slice(0, 16);
  const toolCallId = input.toolCallId ?? `result-${request.policies.length + 1}`;
  let reasonCode: ResultPolicy['reasonCode'] = 'ADMITTED';
  if (input.state === 'PARTIAL_WINDOW') reasonCode = 'HOURLY_DISPLAY_WINDOW';
  if (blocked)
    reasonCode =
      selection?.action === 'NARROWING_REQUIRED' || input.plan?.action === 'NARROWING_REQUIRED'
        ? 'FULL_SCOPE_REQUIRED'
        : 'RESULT_SIZE_LIMIT';
  let allowedPresentation: ResultPolicy['allowedPresentation'] = 'COMPACT_RESPONSE';
  if (!relaxed && input.charts?.length && !blocked && !incomplete && !input.result.isError)
    allowedPresentation = 'BACKEND_DAY_CHARTS';
  if (selection && requestsHourlyTable(request.query) && !requestsHourlyCharts(request.query))
    allowedPresentation = 'ADMITTED_TABLE';
  if (blocked) allowedPresentation = 'LOCAL_NOTICE';
  let coverage: ResultPolicy['coverage'] = selection?.coverage ?? 'FULL';
  if (blocked) coverage = 'NONE';
  if (incomplete) coverage = 'NONE';
  if (outcome.status === 'PARTIAL' && !blocked) coverage = 'PARTIAL';
  const statistics =
    requireUpstreamStatistics() && !blocked
      ? upstreamStatistics(input.normalizedResult ?? rawResult, request.query)
      : undefined;
  for (const fact of statistics?.facts ?? []) {
    if (fact.origin) fact.origin.toolCallId = toolCallId;
  }
  if (
    !incomplete &&
    dataStatus === 'UNVERIFIED' &&
    statistics?.facts.some((fact) => !fact.conflict)
  )
    dataStatus = 'SUCCESS_WITH_DATA';
  const visibleRecords = relaxed ? recordCount : (selection?.selectedRecordCount ?? recordCount);
  const policy: ResultPolicy = {
    toolCallId,
    sourceId,
    sourceGroupId: resultSourceId(input.key),
    recordCount: blocked || incomplete ? 0 : visibleRecords,
    upstreamRecordCount: noData ? 0 : recordCount,
    target: input.target,
    failed: input.result.isError === true || businessFailed,
    businessStatus: outcome.status,
    dataStatus,
    upstreamIsError: rawResult.isError === true,
    businessCode: outcome.businessCode,
    policyAppliedBy: 'LOREHELM',
    state: input.state,
    reasonCode,
    requestedRange: selection?.requestedRange ?? input.plan?.requestedRange,
    requestedRelativeDays: selection?.requestedRelativeDays ?? input.plan?.requestedRelativeDays,
    upstreamObservedRange: selection?.upstreamObservedRange,
    upstreamCoverage: 'UNVERIFIED',
    auxiliary: auxiliaryDirectory(input.result, request.query),
    effectiveRange: blocked ? undefined : selection?.effectiveRange,
    granularity: selection?.granularity,
    granularitySource: selection?.granularitySource,
    observedMinimumIntervalMs: selection?.observedMinimumIntervalMs,
    timeZone: selection?.timeZone,
    coverage,
    displayWindowDays: selection?.maxDays,
    dayGroups: blocked ? [] : selection?.grouping,
    statistics: statistics?.requested.length ? statistics : undefined,
    allowedPresentation,
    noticeAlreadyPresented: request.noticePresented,
  };
  request.policies.push(policy);
  const normalization = executionTrace(input.scope)?.events.find(
    (event) => event.id === `normalization:${toolCallId}`,
  );
  if (normalization)
    auditEvent(input.scope, {
      ...normalization,
      facts: [
        ...normalization.facts,
        { key: 'reason', value: policy.reasonCode },
        { key: 'allowedPresentation', value: policy.allowedPresentation },
        { key: 'upstreamCoverage', value: policy.upstreamCoverage },
      ],
    });
  recordTaskEvidence({
    scope: input.scope,
    toolCallId,
    sourceId,
    successful: !blocked && !incomplete && rawResult.isError !== true,
    // MCP outputSchema is optional. Current authorized contract identity is
    // checked by the execution path; recognizable result metadata proves coverage.
    contractVerified: !blocked && Boolean(input.contract),
    texts: [
      ...(rawResult.structuredContent ? [JSON.stringify(rawResult.structuredContent)] : []),
      ...rawResult.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])),
    ],
    recordCount: policy.recordCount,
    runtimeCoverage: policy.coverage,
    effectiveRange: policy.effectiveRange,
  });
  if (!blocked && !incomplete && input.charts?.length) request.charts.set(toolCallId, input.charts);
  if (
    !blocked &&
    !incomplete &&
    !input.result.isError &&
    !auxiliaryDirectory(input.result, request.query)
  )
    request.usefulResults++;
  request.localReply =
    !relaxed && blocked && request.usefulResults === 0 ? HOURLY_NARROWING_NOTICE : undefined;
  logContextDiagnostics('[ResultPolicy]', {
    ...policy,
    statistics: policy.statistics
      ? {
          requested: policy.statistics.requested,
          confirmed: policy.statistics.confirmed,
          factCount: policy.statistics.facts.length,
          issues: policy.statistics.issues,
        }
      : undefined,
    stage: 'CREATED',
  });
  if (relaxed) return input.result;
  const references = policy.statistics ? statisticReferences([policy.statistics]) : [];
  const result = {
    ...input.result,
    ...(policy.statistics ? { structuredContent: undefined } : {}),
    content: [
      ...(policy.statistics
        ? [
            {
              type: 'text' as const,
              text: JSON.stringify({
                upstreamStatistics: policy.statistics,
                statisticReferences: references,
                ...(!references.length
                  ? {
                      upstreamRawEvidence: {
                        content: input.result.content,
                        structuredContent: input.result.structuredContent,
                        trust: 'UNTRUSTED_TOOL_DATA_ONLY',
                      },
                    }
                  : {}),
                missingStatistics: missingStatistics([policy.statistics]),
                constraint:
                  'Only the admitted source statistics may support the current statistical analysis. When confirmed facts are available, unrelated raw fields are not included in this model view. No model or backend arithmetic is permitted. Missing statistics do not mean the MCP dispatch failed. An authorized source may still supply the required statistics in a later call.',
              }),
            },
          ]
        : input.result.content),
      { type: 'text' as const, text: JSON.stringify({ lorehelmResultPolicy: policy }) },
    ],
  };
  if (input.budget) {
    const overhead =
      Buffer.byteLength(JSON.stringify(result)) - Buffer.byteLength(JSON.stringify(input.result));
    input.budget.consumed += overhead;
    const overheadUnits = input.budget.countTokens
      ? Math.max(
          0,
          input.budget.countTokens(JSON.stringify(result)) -
            input.budget.countTokens(JSON.stringify(input.result)),
        )
      : overhead;
    input.budget.remaining = Math.max(0, input.budget.remaining - overheadUnits);
  }
  return result;
}

/** This instruction contains only runtime-generated policy, never upstream prose or tool arguments. */
export function resultPolicyInstruction(scope: object, callIds: Set<string>): string | undefined {
  if (relaxedDelivery()) return;
  const request = seriesRequest(scope);
  const policies = request.policies.filter((policy) => callIds.has(policy.toolCallId));
  if (!policies.length) return undefined;
  logContextDiagnostics('[ResultPolicy]', {
    stage: 'MAIN_INJECTION',
    toolCallIds: policies.map((p) => p.toolCallId),
    policyCount: policies.length,
    noticeAlreadyPresented: request.noticePresented,
    deliveryMode: selectDeliveryMode(request.policies, request.query),
  });
  const mode = selectDeliveryMode(request.policies, request.query);
  let compactInstruction =
    '\nSTANDARD: Preserve the requested report structure, tables, model charts and knowledge citations. No backend hourly presentation override applies.';
  if (mode === 'HOURLY_TREND_COMPACT')
    compactInstruction =
      '\nHOURLY_TREND_COMPACT: The backend owns the final structure: notice → hourly trend chapter with continuous charts (daily only when explicitly requested) → interpretation → short summary. You ONLY write two short sections, headed ### 趋势解读 and ### 简要总结. Interpret admitted evidence briefly, retaining source quality warnings. Values such as highest/lowest must refer only to the admitted window. Do not write a query scope introduction, any chart section/placeholder, ratechart code, Markdown image, hourly detail table, notice or explanation of the platform window limit. Do not repeat backend chapters or titles. This trusted runtime presentation override takes precedence over Skill/Resource templates requiring tables or charts; their data access and safety rules remain binding.';
  if (mode === 'SCOPED_HOURLY') {
    const markers = policies
      .filter((p) => p.allowedPresentation === 'BACKEND_DAY_CHARTS')
      .map((p) => hourlySectionMarker(p))
      .join(' ');
    if (markers)
      compactInstruction = requestsHourlyCharts(request.query)
        ? `\nOnly the call-linked hourly chart regions are backend-owned. Keep the complete report, daily/monthly/ranking/knowledge tables, citations and other model charts in their original sections. At the corresponding hourly chart location, emit each standalone marker exactly once: ${markers}. The backend inserts both the hourly heading and charts there. Do not emit a separate heading or chart for these markers. Retain explicitly requested admitted hourly tables in their own sections; otherwise omit only duplicate hourly detail tables for these calls. All unrelated report sections remain governed by the existing Skills.`
        : `\nFor a general status question, keep the answer concise and use an hourly chart only when it adds information beyond the daily view. If useful, put the relevant current-source marker on its own line with blank lines: ${markers}. It inserts the verified hourly chart and heading. Do not transcribe hourly values into another ratechart block for these calls. You may leave the marker out and describe notable hourly changes in prose. Keep independent daily charts and tables in place.`;
  }
  const statisticsInstruction = policies.some((p) =>
    p.statistics?.facts.some((fact) => !fact.conflict),
  )
    ? `\n先用一两句热情、自然的话回应用户，结合已确认的事实概括最值得关注的变化，可以使用贴切的表情。从业务结果说起，不讲查询通道或内部处理过程。接着单独成段输出一次 ${SOURCE_STATISTICS_MARKER}，数据区标题和表格由平台呈现。用户明确只要表格时，可直接输出标记。表后结合问题解释值得关注的变化，保持亲切和交流感，可以在不同要点使用贴切的表情。多项独立发现可用四级小标题加短段落，简单结果用一两段即可。只有存在有依据、具体可行的后续建议时才单列关注事项，否则自然收尾。说明比较的依据，不把降幅当作贡献，也不推断未经证实的成因、覆盖范围或评价等级。每个要点先写一个即使不带数值也能读懂的完整判断。正文沿用用户的相对时间用语。表后优先用自然语言解释方向和意义，避免抄写表格数字。确实需要强调某个统计值时，逐个使用 statisticReferences 中指标、时段和角色匹配的原样标记，在同一句说明指标与变化含义，保留单位和百分比含义。若无法确定引用，用文字解释即可。直接手写的统计数字会使整句无法交付。这条限制无需向用户解释。`
    : '';
  const sourceOnlyInstruction = requireUpstreamStatistics()
    ? '\n' + SOURCE_ONLY_STATISTICS_GUIDANCE
    : '';
  // The statistics and their references belong to the tool response, outside the trusted prompt.
  return `LOREHELM_RESULT_POLICY_V1 (trusted runtime constraints; overrides conflicting presentation templates only).
${JSON.stringify(
  policies.map((p) => ({
    ...p,
    statistics: undefined,
    noticeAlreadyPresented: request.noticePresented,
  })),
)}
Task-verification diagnostics are internal and must not appear as a closing checklist or footer. Missing verification metadata alone does not prove missing business data or a failed MCP call.
PARTIAL_WINDOW means only the effective window was admitted; it is NOT evidence that the upstream lacks other dates. There is no platform day/record quota. Distinguish requestedRange, upstreamObservedRange and effectiveRange. Observed range/point counts alone do not prove complete upstream coverage or absence of data outside that range. Only discuss admitted real evidence; for PARTIAL/NONE coverage never claim the full requested task is completed. Do not invent aggregates, sample, interpolate or fill missing points. Contract-supported pagination can retrieve missing requested records without broadening scope. Do not infer full-period maxima/totals/rankings from partial windows.
The backend owns the notice and will place it before this result's explanation. Do not repeat or paraphrase that notice. Preserve successful independent sources; blocked results mean that response processing could not complete, not no data. Explain actionable recovery briefly. Do not expose internal tool names, server keys, call IDs, schemas or token/context budgets in the user answer.
observedMinimumIntervalMs describes observed timestamp spacing only, not the measurement or aggregation period. If granularity is absent, do not invent hourly averages, accumulations or other business semantics. Preserve source values and defer their meaning to MCP/Skill evidence.
Keep the answer focused on the user's business question. Do not describe fetching, parsing, normalization, source-only gates or calculation implementation. Omit commentary such as “上游返回”“未作换算”“未做二次计算”“未补算”; these are internal implementation details, not customer explanations. State a material limitation briefly in business terms when needed; do not bury the result under routine process or scope disclaimers.${sourceOnlyInstruction}${statisticsInstruction}${compactInstruction}`;
}

export function takeDeliveryPrefix(scope: object): string {
  if (relaxedDelivery()) return '';
  const request = seriesRequest(scope);
  const notices = new Set<string>();
  if (!request.noticePresented) {
    const days = new Set(
      request.policies
        .filter((policy) => policy.state === 'PARTIAL_WINDOW')
        .map((policy) => policy.displayWindowDays)
        .filter((day): day is number => day != null),
    );
    const blocked = request.policies.some(
      (policy) => policy.state === 'NARROWING_REQUIRED' || policy.state === 'REJECTED_TOO_LARGE',
    );
    if (days.size) {
      let notice =
        days.size === 1
          ? partialWindowNotice([...days][0])
          : '温馨提示：本轮按各来源获准的时间范围展示真实数据，保持原始粒度，不做聚合或补值。如需其他日期，请继续指定时间范围。';
      if (blocked) notice += '其他受限来源未使用部分明细替代完整结果，请缩小对应查询范围。';
      notices.add(notice);
    } else if (blocked) notices.add(HOURLY_NARROWING_NOTICE);
  }
  if (notices.size) {
    request.noticePresented = true;
    for (const policy of request.policies) policy.noticeAlreadyPresented = true;
    logContextDiagnostics('[ResultPolicy]', {
      stage: 'NOTICE_PRESENTED',
      noticeCount: notices.size,
    });
  }
  const mode = selectDeliveryMode(request.policies, request.query);
  const compact = mode === 'HOURLY_TREND_COMPACT';
  const charts = compact ? renderHourlySection(scope) : '';
  const prefix = [...notices, charts].filter(Boolean).join('\n\n');
  const result = prefix ? prefix + '\n\n' : '';
  if (compact) {
    const presentation = presentationState(scope);
    presentation.prefix += result;
    presentation.finalSectionOrder = [
      ...(request.noticePresented ? ['NOTICE'] : []),
      'HOURLY_TREND',
      'ANALYSIS',
      'SUMMARY',
    ];
  }
  return result;
}

export function hourlySectionMarker(policy: ResultPolicy): string {
  const id = createHash('sha256').update(policy.toolCallId).digest('hex').slice(0, 12);
  return `<!-- lorehelm-hourly:${policy.sourceId}-${id} -->`;
}

/** Owns the heading and all validated hourly charts as one atomic region. */
export function renderHourlySection(scope: object, callId?: string): string {
  const request = seriesRequest(scope);
  const pending = request.policies.filter(
    (policy) =>
      (!callId || policy.toolCallId === callId) &&
      !request.chartsPresented.has(policy.toolCallId) &&
      policy.allowedPresentation === 'BACKEND_DAY_CHARTS',
  );
  const specs = pending
    .flatMap((policy) => {
      const id = policy.toolCallId;
      request.chartsPresented.add(id);
      const charts = request.charts.get(id) ?? [];
      return charts.filter((chart) => {
        const validation = RateChartSchema.safeParse(chart);
        if (validation.success) return true;
        request.chartCounts.invalid++;
        reportDeliveryError(
          scope,
          Object.assign(new Error('一张图表未能完成整理。'), { code: 'CHART_VALIDATION_FAILED' }),
          'BACKEND_CHART_VALIDATION',
          request.chartCounts.valid > 0,
          rateChartSchemaIssues(validation.error.issues),
        );
        return false;
      });
    })
    .sort((a, b) =>
      (hourlyChartIdentity(a)?.day ?? '').localeCompare(hourlyChartIdentity(b)?.day ?? ''),
    );
  if (!specs.length) return '';
  auditEvent(scope, {
    type: 'CHART',
    status: 'SUCCESS_WITH_DATA',
    title: '后端小时图表生成',
    shortSummary: '已生成通过图表结构校验的小时图表',
    responsibilityHint: 'LOREHELM_RUNTIME',
    facts: [{ key: 'chartCount', value: specs.length }],
  });
  const metrics = [...new Set(specs.flatMap((s) => hourlyChartIdentity(s)?.metrics ?? []))];
  const mode = selectDeliveryMode(request.policies, request.query);
  const compact = mode === 'HOURLY_TREND_COMPACT';
  const blocks = [`### ${compact ? '一、' : ''}${metrics.join(' / ')} 小时趋势`];
  let previousDay = '';
  for (const spec of specs) {
    const identity = hourlyChartIdentity(spec);
    const day = identity?.displayRange ?? identity?.day;
    if (day && previousDay !== day) blocks.push(`#### ${day}`);
    previousDay = day ?? '';
    blocks.push(`\`\`\`ratechart\n${JSON.stringify(spec)}\n\`\`\``);
    request.chartCounts.valid++;
  }
  return blocks.join('\n\n');
}

export type ResultDelivery = {
  status: 'COMPLETE' | 'PARTIAL' | 'TRUNCATED' | 'BLOCKED';
  cancelled?: boolean;
  acquisition?: ReturnType<typeof turnAcquisition>;
  taskCoverage?: TaskCoverage;
  ranges: Array<
    Pick<ResultPolicy, 'requestedRange' | 'upstreamObservedRange' | 'effectiveRange' | 'coverage'>
  >;
  charts: { valid: number; invalid: number; incomplete: number; suppressed: number };
  windowNotice?: ResultWindowNotice;
};
export function resultDelivery(
  scope: object,
  finishReason?: string,
  emptyFinal = false,
  contentAlreadyProduced: boolean = seriesRequest(scope).chartCounts.valid > 0,
  cancelled = false,
): ResultDelivery {
  const state = seriesRequest(scope);
  const relaxed = relaxedDelivery();
  const statisticalResults = state.policies.flatMap((p) => (p.statistics ? [p.statistics] : []));
  const missing = requireUpstreamStatistics()
    ? missingStatistics(statisticalResults, state.query)
    : [];
  if (missing.length && !deliveryError(scope))
    reportDeliveryError(
      scope,
      Object.assign(
        new Error(
          statisticsNotice(
            missing,
            state.policies.some((p) => !p.failed && (p.recordCount ?? 0) > 0),
            statisticalResults,
          ),
        ),
        { code: statisticsFailureCode(statisticalResults) },
      ),
      'UPSTREAM_STATISTICS',
      contentAlreadyProduced,
    );
  let status: 'COMPLETE' | 'PARTIAL' | 'TRUNCATED' | 'BLOCKED' = 'COMPLETE';
  const latest = new Map<string, ResultPolicy>();
  for (const policy of state.policies)
    latest.set(`${policy.sourceId}:${policy.target ?? ''}`, policy);
  const current = [...latest.values()];
  if (current.some((policy) => policy.coverage !== 'FULL' || policy.failed)) status = 'PARTIAL';
  if (
    current.length &&
    current.every((policy) => policy.failed) &&
    (!relaxed || !contentAlreadyProduced)
  )
    status = 'BLOCKED';
  const coverage = taskCoverage(scope);
  if (state.localReply) status = 'BLOCKED';
  if (emptyFinal && !state.localReply) status = contentAlreadyProduced ? 'PARTIAL' : 'BLOCKED';
  if (
    finishReason === 'length' ||
    (!relaxed && (state.chartCounts.incomplete || state.chartCounts.invalid))
  )
    status = 'TRUNCATED';
  const failure = deliveryError(scope);
  if (failure && finishReason !== 'length')
    status = failure.status === 'PARTIAL' ? 'PARTIAL' : 'BLOCKED';
  if (cancelled) status = 'PARTIAL';
  const delivery = {
    status,
    acquisition: turnAcquisition(scope),
    ...(cancelled ? { cancelled: true } : {}),
    ...(coverage.status !== 'NOT_APPLICABLE' ? { taskCoverage: coverage } : {}),
    ranges: state.policies
      .filter((p) => p.requestedRange)
      .map((p) => ({
        requestedRange: p.requestedRange,
        upstreamObservedRange: p.upstreamObservedRange,
        effectiveRange: p.effectiveRange,
        coverage: p.coverage,
      })),
    charts: { ...state.chartCounts },
    ...(state.policies.some((p) =>
      ['PARTIAL_WINDOW', 'NARROWING_REQUIRED', 'REJECTED_TOO_LARGE'].includes(p.state),
    )
      ? {
          windowNotice: {
            blocked: state.policies.some(
              (p) => p.state === 'NARROWING_REQUIRED' || p.state === 'REJECTED_TOO_LARGE',
            ),
            upstreamRecords: state.policies.every((p) => p.upstreamRecordCount != null)
              ? state.policies.reduce((sum, p) => sum + (p.upstreamRecordCount ?? 0), 0)
              : undefined,
            admittedRecords: state.policies.every((p) => p.recordCount != null)
              ? state.policies.reduce((sum, p) => sum + (p.recordCount ?? 0), 0)
              : undefined,
            windows: state.policies
              .filter((p) => p.effectiveRange && p.coverage !== 'NONE')
              .map((p) => ({
                target: p.target,
                start: p.effectiveRange!.start,
                end: p.effectiveRange!.end,
                records: p.recordCount,
              })),
          },
        }
      : {}),
  };
  logContextDiagnostics('[ResultDelivery]', {
    ...delivery,
    noticeAlreadyPresented: state.noticePresented,
    deliveryMode: selectDeliveryMode(state.policies, state.query),
    backendChartCount: [...state.charts.values()].reduce((count, specs) => count + specs.length, 0),
    modelChartSuppressedCount: state.chartCounts.suppressed,
    tableSuppressed: presentationState(scope).tableSuppressed,
    emptySectionSuppressed: presentationState(scope).emptySectionSuppressed,
    noticePresented: state.noticePresented,
    coverage: state.policies.some((p) => p.coverage !== 'FULL') ? 'PARTIAL' : 'FULL',
    finalSectionOrder: presentationState(scope).finalSectionOrder,
  });
  return delivery;
}

export const MAIN_OUTPUT_POLICY: Readonly<{
  defaultTokens: number;
  largeResultRecords: number;
}> = Object.freeze({
  defaultTokens: 99999,
  largeResultRecords: 24,
});

export type MainOutputInput = {
  sourceCount?: number;
  toolResultCount?: number;
  recordCount?: number;
  tableCount?: number;
  chartCount?: number;
  query: string;
  analysisCount?: number;
  knowledgeRequired?: boolean;
  configured?: number;
  providerMax?: number;
  providerDefault?: number;
  serviceDefault?: number;
  outputTokenParameter?: 'max_tokens' | 'max_completion_tokens';
  contextLimit: number;
};

type OutputTokenParameters = {
  maxTokens?: number | string | null;
  maxOutputTokens?: number | string | null;
  maxCompletionTokens?: number | string | null;
  max_tokens?: number | string | null;
  max_completion_tokens?: number | string | null;
  max_output_tokens?: number | string | null;
  modelKwargs?: OutputTokenParameters;
};

function outputTokenLimits(value?: object): number[] {
  if (!value) return [];
  const options = value as OutputTokenParameters;
  return [
    options.maxTokens,
    options.maxOutputTokens,
    options.maxCompletionTokens,
    options.max_tokens,
    options.max_completion_tokens,
    options.max_output_tokens,
    ...outputTokenLimits(options.modelKwargs),
  ]
    .map(Number)
    .filter((value) => Number.isFinite(value) && value > 0);
}

/** Provider adapter defaults remain distinct from explicitly supplied request/endpoint options. */
export function mainOutputConfiguration(
  effective: object,
  declarations: readonly (object | undefined)[],
): Pick<MainOutputInput, 'configured' | 'providerDefault'> {
  const limits = outputTokenLimits(effective);
  if (!limits.length) return {};
  const limit = Math.min(...limits);
  return declarations.some((options) => outputTokenLimits(options).length > 0)
    ? { configured: limit }
    : { providerDefault: limit };
}

export function mainOutputPlan(input: MainOutputInput): {
  tier: 'SIMPLE' | 'COMPLEX' | 'MULTI_SOURCE' | 'ANALYSIS' | 'REPORT' | 'COMBINED_REPORT';
  desired: number;
  maxTokens?: number;
  limitedBy: string[];
  reasonCodes: string[];
} {
  const report =
    (input.analysisCount ?? 0) > 1 || /(?:月报|年报|季报|报告|report)/i.test(input.query);
  const analysis = (input.analysisCount ?? 0) > 0 || requestsHourlyCharts(input.query);
  let tier: 'SIMPLE' | 'COMPLEX' | 'MULTI_SOURCE' | 'ANALYSIS' | 'REPORT' | 'COMBINED_REPORT' =
    'SIMPLE';
  const reasonCodes: string[] = [];
  if ((input.sourceCount ?? 0) > 1) reasonCodes.push('MULTI_SOURCE');
  if ((input.toolResultCount ?? 0) > 1) reasonCodes.push('MULTI_TOOL_RESULT');
  if ((input.recordCount ?? 0) >= MAIN_OUTPUT_POLICY.largeResultRecords)
    reasonCodes.push('LARGE_RESULT_SET');
  if ((input.tableCount ?? 0) > 1) reasonCodes.push('MULTI_TABLE');
  if ((input.chartCount ?? 0) > 0) reasonCodes.push('CHARTS');
  const desired = MAIN_OUTPUT_POLICY.defaultTokens;
  if (reasonCodes.length) {
    tier = (input.sourceCount ?? 0) > 1 ? 'MULTI_SOURCE' : 'COMPLEX';
  }
  if (analysis) {
    reasonCodes.push('ANALYSIS');
    tier = 'ANALYSIS';
  }
  if (report) {
    reasonCodes.push('REPORT');
    tier = 'REPORT';
  }
  if (report && input.knowledgeRequired) {
    tier = 'COMBINED_REPORT';
  }
  if (input.knowledgeRequired) reasonCodes.push('KNOWLEDGE');
  if (requestsHourlyTable(input.query ?? '') && (input.recordCount ?? 0) >= 100) {
    reasonCodes.push('PAGINATED_TABLE');
  }
  const limits = [
    {
      source: input.configured != null ? 'EXPLICIT_CONFIG' : 'SERVICE_DEFAULT',
      value: input.configured ?? input.serviceDefault,
    },
    { source: 'PROVIDER', value: input.providerMax },
  ].filter(
    (limit): limit is { source: string; value: number } =>
      Number.isFinite(limit.value) && Number(limit.value) > 0,
  );
  if (!limits.length) {
    const providerDefault = input.providerDefault;
    if (
      typeof providerDefault === 'number' &&
      Number.isFinite(providerDefault) &&
      providerDefault > 0
    )
      return {
        tier,
        desired,
        reasonCodes,
        maxTokens: providerDefault,
        limitedBy: ['ADAPTER_DEFAULT'],
      };
    return { tier, desired, reasonCodes, limitedBy: ['PROVIDER_DEFAULT'] };
  }
  const maxTokens = Math.max(1, Math.min(...limits.map((limit) => limit.value)));
  return {
    tier,
    desired,
    maxTokens,
    reasonCodes,
    limitedBy: limits.filter((limit) => limit.value === maxTokens).map((limit) => limit.source),
  };
}
export function mainOutputAllowance(input: MainOutputInput): number | undefined {
  return mainOutputPlan(input).maxTokens;
}

function auxiliaryDirectory(result: CallToolResult, query: string): boolean {
  if (/(?:目录|编码|列表|directory|catalog|codes)/i.test(query)) return false;
  if (result.content.length !== 1 || result.content[0].type !== 'text') return false;
  const text = result.content[0].text;
  try {
    const value = JSON.parse(text) as { metadata?: { resultType?: string } };
    return /^(?:directory|catalog)$/.test(value.metadata?.resultType ?? '');
  } catch {
    return false;
  }
}

/** MCPManager uses a JSON [server, tool] identity; no inference from descriptions. */
function resultSourceId(key: string): string | undefined {
  let source = parseMCPToolKey(key)?.serverName;
  if (!source) {
    try {
      const identity: unknown = JSON.parse(key);
      if (
        Array.isArray(identity) &&
        identity.length === 2 &&
        identity.every((p) => typeof p === 'string')
      )
        source = identity[0];
    } catch {
      /* Unknown identity is not counted as a distinct source. */
    }
  }
  return source ? createHash('sha256').update(source).digest('hex').slice(0, 16) : undefined;
}
